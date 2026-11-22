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
  let requestId = 0;
  let closed = false;

  function stop(active) {
    if (worker !== active) return;
    worker = null;
    nextStart = Date.now() + RESTART_DELAY_MS;
    clearTimeout(active.startupTimer);
    active.lines.close();
    active.child.kill();
    for (const finish of active.pending.values()) finish({ reason: "error" });
  }

  function start() {
    if (closed || worker || !bundle || Date.now() < nextStart) return;
    const child = spawn(python, ["-m", "meeting_intelligence.ml.worker", path.resolve(projectRoot, bundle)], {
      cwd: projectRoot, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
    });
    const active = {
      child, lines: createInterface({ input: child.stdout }), pending: new Map(),
      version: null, qualified: false, startupTimer: setTimeout(() => stop(active), STARTUP_MS),
    };
    worker = active;
    child.once("error", () => stop(active));
    child.once("close", () => stop(active));
    child.stdin.on("error", () => stop(active));
    child.stdout.on("error", () => stop(active));
    active.lines.on("line", (line) => {
      try {
        const message = JSON.parse(line);
        if (!active.version) {
          if (message.ready !== true || !/^[a-f0-9]{12}$/.test(message.version)) return stop(active);
          active.version = message.version;
          active.qualified = message.qualified === true;
          clearTimeout(active.startupTimer);
          return;
        }
        active.pending.get(message.id)?.(message.error ? { reason: "error" } : { decision: message.decision });
      } catch {
        stop(active);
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
        const timer = setTimeout(() => {
          finish({ reason: "timeout" });
          stop(active);
        }, timeoutMs);
        function finish(result) {
          clearTimeout(timer);
          active.pending.delete(id);
          resolve({ ...result, version: active.version, qualified: active.qualified });
        }
        active.pending.set(id, finish);
        active.child.stdin.write(`${JSON.stringify({ ...input, id })}\n`, (error) => {
          if (error) stop(active);
        });
      });
    },
    close() {
      closed = true;
      if (worker) stop(worker);
    },
  };
}
