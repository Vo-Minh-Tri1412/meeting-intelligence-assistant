import { useCallback, useEffect, useRef, useState } from "react";

const TICK_MS = 200;

/**
 * Mô phỏng tiến trình tải file lên.
 * status: "idle" | "uploading" | "done" | "error"
 * TODO: nối API thật — upload multipart lên Team 3 Workspace
 */
export function useUploadSimulation() {
  const [state, setState] = useState({ status: "idle", progress: 0, error: null });
  const timerRef = useRef(null);

  const stop = useCallback(() => {
    clearInterval(timerRef.current);
    timerRef.current = null;
  }, []);

  useEffect(() => stop, [stop]);

  const start = useCallback(() => {
    stop();
    setState({ status: "uploading", progress: 0, error: null });
    timerRef.current = setInterval(() => {
      if (!navigator.onLine) {
        stop();
        setState((s) => ({ ...s, status: "error", error: "Mất kết nối mạng. Kiểm tra kết nối rồi thử lại." }));
        return;
      }
      setState((s) => {
        const progress = Math.min(100, s.progress + 6 + Math.random() * 10);
        if (progress >= 100) {
          stop();
          return { status: "done", progress: 100, error: null };
        }
        return { ...s, progress };
      });
    }, TICK_MS);
  }, [stop]);

  const reset = useCallback(() => {
    stop();
    setState({ status: "idle", progress: 0, error: null });
  }, [stop]);

  return { ...state, start, reset };
}
