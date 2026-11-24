import { useEffect, useState } from "react";

const EMPTY = { enabled: false, recap: null, advice: null, adviceVersion: 0, autoOpenRecap: false };

export function useLiveMeetingInsights(socketRef, meetingId, joinVersion) {
  const [state, setState] = useState(EMPTY);

  useEffect(() => {
    const socket = socketRef.current;
    if (!joinVersion || !socket) return undefined;
    let active = true;
    let retry;
    const onRecap = ({ meetingId: id, recap }) => {
      if (id !== meetingId) return;
      setState((current) => recap.version > (current.recap?.version ?? 0)
        ? { ...current, enabled: true, recap } : current);
    };
    const onAdvice = ({ meetingId: id, advice, adviceVersion = advice?.version ?? 0 }) => {
      if (id !== meetingId) return;
      setState((current) => adviceVersion > current.adviceVersion
        ? { ...current, enabled: true, advice, adviceVersion } : current);
    };
    const sync = (allowRetry) => {
      if (!socket.connected) return;
      socket.timeout(5000).emit("live:insights:sync", { meetingId }, (error, reply) => {
        if (!active) return;
        if (error || !reply?.ok) {
          if (allowRetry) retry = window.setTimeout(() => sync(false), 2000);
          return;
        }
        if (!reply.enabled) {
          setState(EMPTY);
          return;
        }
        setState((current) => {
          const recap = (reply.recap?.version ?? 0) >= (current.recap?.version ?? 0) ? reply.recap : current.recap;
          const hasLatestAdvice = reply.adviceVersion >= current.adviceVersion;
          return {
            enabled: true,
            recap,
            advice: hasLatestAdvice ? reply.advice : current.advice,
            adviceVersion: hasLatestAdvice ? reply.adviceVersion : current.adviceVersion,
            autoOpenRecap: joinVersion === 1 && reply.lateJoin && Boolean(recap),
          };
        });
      });
    };

    socket.on("live:recap", onRecap);
    socket.on("live:project-advice", onAdvice);
    sync(true);
    return () => {
      active = false;
      window.clearTimeout(retry);
      socket.off("live:recap", onRecap);
      socket.off("live:project-advice", onAdvice);
    };
  }, [socketRef, meetingId, joinVersion]);

  return state;
}
