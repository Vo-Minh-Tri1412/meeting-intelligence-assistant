import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const BUSY = new Set(["queued", "preparing", "transcribing", "analyzing"]);
export class MediaError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** One worker at a time; disk snapshots survive page reloads and Node restarts. */
export class MediaJobs {
  constructor({ root, launch = spawn, maxPending = 4 }) {
    this.project = path.resolve(root);
    this.root = path.join(this.project, "runtime", "media");
    fs.mkdirSync(this.root, { recursive: true });
    this.launch = launch;
    this.maxPending = maxPending;
    this.queue = [];
    this.pending = new Set();
    this.active = false;
  }
  directory(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new MediaError(404, "Không tìm thấy media.");
    const directory = path.join(this.root, id);
    if (path.dirname(directory) !== this.root) throw new MediaError(400, "Mã media không hợp lệ.");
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
    if (id && this.pending.has(id)) throw new MediaError(409, "Media đang được xử lý.");
    if (this.pending.size >= this.maxPending) throw new MediaError(429, "Hàng xử lý đang đầy. Hãy thử lại sau.");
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
    const python = process.env.MEDIA_PYTHON_EXECUTABLE || path.join(this.project,
      process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python");
    const args = ["-m", "meeting_api.media_job", "--job-dir", directory];
    if (analysisOnly) args.push("--analysis-only");
    const log = fs.openSync(path.join(directory, "worker.log"), "a");
    let finished = false;
    const finish = (code) => {
      if (finished) return;
      finished = true;
      const state = this.read(id, "status.json");
      if (code !== 0 || state?.status !== "ready") this.write(id, "status.json", {
        ...state, status: "failed",
        errorMessage: state?.errorMessage || "Worker chưa xử lý xong. Kiểm tra môi trường Python/ASR rồi thử lại.",
      });
      this.pending.delete(id);
      this.active = false;
      this.pump();
    };
    try {
      const child = this.launch(python, args, {
        cwd: this.project, windowsHide: true, stdio: ["ignore", log, log],
        env: { ...process.env, MIA_PROJECT_ROOT: this.project, PYTHONUNBUFFERED: "1" },
      });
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
        state = { ...state, status: "failed", errorMessage: "Lượt xử lý bị gián đoạn khi khởi động lại. Bạn có thể thử lại." };
        this.write(id, "status.json", state);
      }
    }
    return state;
  }
  view(document, includeResult = true) {
    const state = this.state(document.id);
    const result = this.read(document.id, "result.json");
    return {
      id: document.id, title: document.title, uploadedAt: document.uploadedAt,
      sizeBytes: document.sizeBytes, kind: state.kind || document.kind,
      durationSec: state.durationSec || document.durationSec || 0,
      status: state.status, errorMessage: state.errorMessage,
      src: `/media/${document.id}/content`, profile: document.profile,
      assistantStatus: result?.assistant_status || "not_requested",
      assistantResponse: includeResult ? result?.assistant_response : undefined,
      assistantError: result?.assistant_error, segmentCount: result?.transcripts?.length || 0,
      transcript: includeResult ? (result?.transcripts || []).map((segment) => ({
        ...segment, id: segment.segment_id, speaker: segment.speaker_id || "Chưa xác định người nói",
      })) : undefined,
      proposals: [], history: [],
    };
  }
}
