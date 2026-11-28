import { ActionError } from "../actions/routes.js";

/** Share the Python worker budget across HTTP transcript runs and in-room AI. */
export function createInferenceQueue(run, { concurrency = 3, capacity = 12, waitMs = 10_000 } = {}) {
  const waiting = [];
  let running = 0;

  function pump() {
    while (running < concurrency && waiting.length) {
      const job = waiting.shift();
      clearTimeout(job.timeout);
      running++;
      Promise.resolve().then(() => {
        job.onStart?.(Math.round(performance.now() - job.enqueuedAt));
        return run(job.payload);
      }).then(job.resolve, job.reject).finally(() => {
        running--;
        pump();
      });
    }
  }

  return (payload, onStart) => new Promise((resolve, reject) => {
    if (waiting.length >= capacity) {
      reject(new ActionError(503, "The AI queue is full. Please try again."));
      return;
    }
    const job = { payload, resolve, reject, onStart, enqueuedAt: performance.now() };
    job.timeout = setTimeout(() => {
      const index = waiting.indexOf(job);
      if (index === -1) return;
      waiting.splice(index, 1);
      reject(new ActionError(503, "The AI queue is busy. Please try again."));
    }, waitMs);
    waiting.push(job);
    pump();
  });
}
