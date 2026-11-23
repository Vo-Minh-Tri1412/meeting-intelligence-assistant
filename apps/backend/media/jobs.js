import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const BUSY = new Set(["queued", "preparing", "transcribing", "analyzing"]);

/** Kill a worker and its children (ffmpeg); on Windows child.kill() leaves grandchildren running. */
function defaultKillTree(child) {
  if (process.platform === "win32" && child.pid) {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" })
      .once("error", () => child.kill());
  } else child.kill("SIGKILL");
}
export class MediaError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** One worker at a time; disk snapshots survive page reloads and Node restarts. */
export class MediaJobs {
  constructor({ root, launch = spawn, maxPending = 4, killTree = defaultKillTree }) {
    this.project = path.resolve(root);
    this.root = path.join(this.project, "runtime", "media");
    fs.mkdirSync(this.root, { recursive: true });
    this.launch = launch;
    this.killTree = killTree;
    this.maxPending = maxPending;
    this.queue = [];
    this.pending = new Set();
    this.active = false;
    this.running = null; // { id, child, done }
    this.cancelled = new Set();
  }
  /** Stop queued or running work for a media item; resolves once its worker has exited. */
  async cancel(id) {
    const queued = this.queue.findIndex((job) => job.id === id);
    if (queued >= 0) { this.queue.splice(queued, 1); this.pending.delete(id); }
    if (this.running?.id === id) {
      this.cancelled.add(id);
      const { child, done } = this.running;
      try { this.killTree(child); } catch { /* already exited */ }
      await done;
    }
  }
  /** Remove a media directory, retrying while Windows still holds files of a just-killed worker. */
  async removeWhenFree(id, { attempts = 10, delayMs = 300 } = {}) {
    for (let attempt = 1; ; attempt++) {
      try { this.remove(id); return; }
      catch (error) {
        if (attempt >= attempts || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code)) throw error;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  directory(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new MediaError(404, "Media not found.");
    const directory = path.join(this.root, id);
    if (path.dirname(directory) !== this.root) throw new MediaError(400, "Invalid media ID.");
    return directory;
  }
  read(id, name) {
    try { return JSON.parse(fs.readFileSync(path.join(this.directory(id), name), "utf8")); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }
  write(id, name, value) {
    const target = path.join(this.directory(id), name);
    fs.writeFileSync(target + ".tmp", JSON.stringify(value));
    fs.renameSync(target + ".tmp", target);
  }
  remove(id) {
    const directory = this.directory(id);
    if (fs.existsSync(directory)) {
      if (path.dirname(fs.realpathSync(directory)) !== fs.realpathSync(this.root)) {
        throw new MediaError(400, "Media directory escaped its runtime root.");
      }
      fs.rmSync(directory, { recursive: true });
    }
  }
  assertAvailable(id) {
    if (id && this.pending.has(id)) throw new MediaError(409, "Media is currently being processed.");
    if (this.pending.size >= this.maxPending) throw new MediaError(429, "Processing queue is full. Please try again shortly.");
  }
  enqueue(id, analysisOnly = false) {
    this.assertAvailable(id);
    this.pending.add(id);
    this.write(id, "status.json", { ...this.read(id, "status.json"), status: "queued", pid: null });
    this.queue.push({ id, analysisOnly });
    this.pump();
  }
  pump() {
    if (this.active || !this.queue.length) return;
    const { id, analysisOnly } = this.queue.shift();
    this.active = true;
    const directory = this.directory(id);
    const venvDir = process.env.MULTITRACK_RUNTIME_VENV || path.join(this.project, ".venv");
    const venvPy = path.join(venvDir, process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
    const python = process.env.MEDIA_PYTHON_EXECUTABLE || (
      fs.existsSync(venvPy)
        ? venvPy
        : (process.env.MULTITRACK_PY_LAUNCHER || (process.platform === "win32" ? "py" : "python3"))
    );
    const pyPath = ["apps/api/src", "packages/audio/src", "packages/contracts/src", "packages/intelligence/src"]
      .map((p) => path.join(this.project, p))
      .concat(process.env.PYTHONPATH ? [process.env.PYTHONPATH] : [])
      .join(path.delimiter);
    const args = ["-m", "meeting_api.media_job", "--job-dir", directory];
    if (analysisOnly) args.push("--analysis-only");
    const log = fs.openSync(path.join(directory, "worker.log"), "a");
    let finished = false, resolveDone;
    const done = new Promise((resolve) => { resolveDone = resolve; });
    const finish = (code) => {
      if (finished) return;
      finished = true;
      // A cancelled (deleted) item has no status to report; its directory is about to go.
      if (!this.cancelled.delete(id)) {
        try {
          const state = this.read(id, "status.json");
          if (code !== 0 || state?.status !== "ready") this.write(id, "status.json", {
            ...state, status: "failed",
            errorMessage: state?.errorMessage || "Worker exited before completion. Check the Python/ASR environment and retry.",
          });
        } catch { /* directory removed meanwhile */ }
      }
      this.pending.delete(id);
      this.active = false;
      this.running = null;
      resolveDone();
      this.pump();
    };
    try {
      const child = this.launch(python, args, {
        cwd: this.project, windowsHide: true, stdio: ["ignore", log, log],
        env: { ...process.env, MIA_PROJECT_ROOT: this.project, PYTHONPATH: pyPath, PYTHONUNBUFFERED: "1" },
      });
      this.running = { id, child, done };
      child.once("error", () => finish(1));
      child.once("close", finish);
    } catch { finish(1); }
    finally { fs.closeSync(log); }
  }
  state(id) {
    let state = this.read(id, "status.json") || { status: "failed" };
    if (BUSY.has(state.status) && !this.pending.has(id)) {
      let alive = false;
      if (state.pid) { try { process.kill(state.pid, 0); alive = true; } catch { /* interrupted worker */ } }
      if (!alive) {
        state = { ...state, status: "failed", errorMessage: "Processing was interrupted by a server restart. You can retry." };
        this.write(id, "status.json", state);
      }
    }
    return state;
  }
  playbackFile(document, state = this.state(document.id)) {
    const directory = this.directory(document.id);
    if (state.status === "ready" && (state.kind || document.kind) === "audio") {
      const wav = path.join(directory, "audio.wav");
      if (fs.statSync(wav, { throwIfNoEntry: false })?.size > 44) return wav;
    }
    const indexed = path.join(directory, "playback.webm");
    return fs.existsSync(indexed) ? indexed : path.join(directory, document.sourceFile);
  }

  view(document, includeResult = true, options = {}) {
    const state = this.state(document.id);
    const result = this.read(document.id, "result.json");
    const playbackPath = this.playbackFile(document, state);
    const playback = fs.statSync(playbackPath, { throwIfNoEntry: false });
    const viewerEmail = options?.viewerEmail ? String(options.viewerEmail).trim().toLowerCase() : "";
    const ownerLower = String(document.ownerEmail || "").trim().toLowerCase();
    const isHost = options?.isHost !== undefined
      ? Boolean(options.isHost)
      : (!viewerEmail || !ownerLower || viewerEmail === ownerLower);
    return {
      id: document.id, title: document.title, uploadedAt: document.uploadedAt,
      sizeBytes: document.sizeBytes, kind: state.kind || document.kind,
      durationSec: state.durationSec || document.durationSec || 0,
      status: state.status, errorMessage: state.errorMessage,
      src: `/media/${document.id}/content${playback ? `?v=${Math.trunc(playback.mtimeMs)}${path.basename(playbackPath)==="audio.wav" ? "-wav" : ""}` : ""}`, profile: document.profile,
      projectId: document.projectId || null,
      meetId: document.meetId || null,
      isHost,
      canApproveProposals: isHost,
      hostLabel: isHost ? "You (Host)" : (document.ownerEmail || "Meeting Host"),
      meetingStartedAt: document.meetingStartedAt || null,
      expectedSpeakers: result?.expected_speakers ?? document.expectedSpeakers ?? null,
      speakerAttributionMode: result?.speaker_attribution_mode || document.speakerAttributionMode || "unspecified",
      participants: result?.participants || document.participants || [],
      agendaNote: document.agendaNote || null,
      speakerTrackCount: (document.speakerTracks || []).length,
      assistantStatus: result?.assistant_status || "not_requested",
      assistantResponse: includeResult ? result?.assistant_response : undefined,
      assistantError: result?.assistant_error,
      thoughtSummary: includeResult ? (result?.thought_summary || null) : undefined,
      proposalBatch: includeResult ? (result?.proposal_batch || null) : undefined,
      proposalCount: result?.proposal_batch?.proposals?.length || 0,
      segmentCount: result?.transcripts?.length || 0,
      transcript: includeResult ? (result?.transcripts || []).map((segment) => ({
        ...segment, id: segment.segment_id, speaker: segment.speaker_id || "Unknown speaker",
      })) : undefined,
      proposals: includeResult ? (result?.proposal_batch?.proposals || []) : [],
      questions: includeResult ? (result?.proposal_batch?.questions || []) : [],
      history: [],
    };
  }
}
