import { spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";

const STARTUP_MS = 30000;
const RESTART_DELAY_MS = 3000;
const MAX_PENDING = 8;

export function createRouterWorker({ projectRoot, bundle, executable, timeoutMs = 1000 }) {
  const python = path.resolve(projectRoot, executable || (
    process.platform === "win32" ? ".venv-ml/Scripts/python.exe" : ".venv-ml/bin/python"
  ));
  let worker = null;
  let nextStart = 0;
  let restartTimer;
  let requestId = 0;
  let closed = false;

  function stop(active, reason) {
    if (worker !== active) return;
    worker = null;
    nextStart = Date.now() + RESTART_DELAY_MS;
    clearTimeout(active.startupTimer);
    clearTimeout(active.stallTimer);
    active.lines.close();
    active.child.kill();
    for (const finish of active.pending.values()) finish({ reason: "error" });
    if (!closed) {
      console.warn(`[live-router] worker stopped (${reason})`);
      if (active.version) {
        restartTimer = setTimeout(start, RESTART_DELAY_MS);
        restartTimer.unref();
      }
    }
  }

  function start() {
    if (closed || worker || !bundle || Date.now() < nextStart) return;
    clearTimeout(restartTimer);
    const child = spawn(python, ["-m", "meeting_intelligence.ml.worker", path.resolve(projectRoot, bundle)], {
      cwd: projectRoot, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
    });
    const active = {
      child, lines: createInterface({ input: child.stdout }), pending: new Map(),
      version: null, qualified: false, stallTimer: null,
      startupTimer: setTimeout(() => stop(active, "startup_timeout"), STARTUP_MS),
    };
    worker = active;
    child.once("error", () => stop(active, "spawn_error"));
    child.once("close", () => stop(active, active.version ? "worker_exit" : "startup_exit"));
    child.stdin.on("error", () => stop(active, "pipe_error"));
    child.stdout.on("error", () => stop(active, "pipe_error"));
    active.lines.on("line", (line) => {
      try {
        const message = JSON.parse(line);
        if (!active.version) {
          if (message.ready !== true || !/^[a-f0-9]{12}$/.test(message.version)) {
            return stop(active, "invalid_handshake");
          }
          active.version = message.version;
          active.qualified = message.qualified === true;
          clearTimeout(active.startupTimer);
          console.info(`[live-router] ready version=${active.version} qualified=${active.qualified}`);
          return;
        }
        const finish = active.pending.get(message.id);
        if (!finish) return;
        if (message.reason === "no_features") finish({ reason: "no_features" });
        else finish(message.error ? { reason: "error" } : { decision: message.decision });
        if (active.pending.size) active.stallTimer?.refresh();
        else {
          clearTimeout(active.stallTimer);
          active.stallTimer = null;
        }
      } catch {
        stop(active, "invalid_response");
      }
    });
  }

  start();
  return {
    predict(input) {
      start();
      const active = worker;
      if (!active?.version || active.pending.size >= MAX_PENDING || active.child.stdin.writableNeedDrain) {
        return Promise.resolve({ reason: "unavailable" });
      }
      return new Promise((resolve) => {
        const id = ++requestId;
        const resultMetadata = { version: active.version, qualified: active.qualified };
        const timer = setTimeout(() => {
          // Keep timed-out requests in the pending limit until the worker replies.
          // Recycle the worker only if it stops making progress.
          resolve({ reason: "timeout", ...resultMetadata });
          active.stallTimer ??= setTimeout(() => stop(active, "prediction_stalled"), timeoutMs * 2);
        }, timeoutMs);
        function finish(result) {
          clearTimeout(timer);
          active.pending.delete(id);
          resolve({ ...result, ...resultMetadata });
        }
        active.pending.set(id, finish);
        active.child.stdin.write(`${JSON.stringify({ ...input, id })}\n`, (error) => {
          if (error) stop(active, "pipe_error");
        });
      });
    },
    close() {
      closed = true;
      clearTimeout(restartTimer);
      if (worker) stop(worker);
    },
  };
}
