import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { applyProposal, actionsError } from "../service/actionsApi";
import { applyPayloadFromCard, initialLiveState, isLiveApprovalConflict, liveReducer } from "../components/meeting/live/liveState.js";

const ACK_TIMEOUT_MS = 15000;
const ANALYZE_TIMEOUT_MS = 170000;

/**
 * Live LLM proposals for one meeting. Must be called after the effect that sets
 * socketRef.current (same pattern as useLiveAudio).
 */
export function useLiveProposals(socketRef, meetingId, enabled = true) {
  const [state, dispatch] = useReducer(liveReducer, initialLiveState);
  const activeSocket = useRef(null);

  const sync = useCallback(() => {
    const socket = activeSocket.current || socketRef.current;
    if (!socket?.connected) return;
    socket.timeout(ACK_TIMEOUT_MS).emit("live:sync", { meetingId }, (err, res) => {
      if (!err && res?.ok) dispatch({ type: "sync", ...res });
    });
  }, [socketRef, meetingId]);

  useEffect(() => {
    const socket = socketRef.current;
    if (!enabled || !socket) return undefined;
    activeSocket.current = socket;
    const mine = (payload) => payload?.meetingId === meetingId;
    const onStatus = (status) => mine(status) && dispatch({ type: "status", status });
    const onProposals = (payload) => mine(payload) && dispatch({ type: "proposals", changes: payload.changes, receivedAt: Date.now() });
    const onRun = (run) => mine(run) && dispatch({ type: "run", run });
    const onCard = (payload) => mine(payload) && dispatch({ type: "card", card: payload.card, receivedAt: Date.now() });

    socket.on("meeting:joined", sync);
    socket.on("live:status", onStatus);
    socket.on("live:proposals", onProposals);
    socket.on("live:run", onRun);
    socket.on("live:proposal-status", onCard);
    if (socket.connected) sync();
    return () => {
      socket.off("meeting:joined", sync);
      socket.off("live:status", onStatus);
      socket.off("live:proposals", onProposals);
      socket.off("live:run", onRun);
      socket.off("live:proposal-status", onCard);
      activeSocket.current = null;
    };
  }, [socketRef, meetingId, enabled, sync]);

  const call = useCallback((event, payload = {}, timeoutMs = ACK_TIMEOUT_MS) => new Promise((resolve) => {
    const socket = activeSocket.current;
    if (!socket?.connected) {
      resolve({ ok: false, message: "Lost connection to the meeting server." });
      return;
    }
    socket.timeout(timeoutMs).emit(event, { meetingId, ...payload }, (err, res) => {
      resolve(err ? { ok: false, message: "The server didn't respond. Try again later." } : res || { ok: false });
    });
  }), [meetingId]);

  const markApplied = useCallback((id) => call("live:applied", { id }), [call]);

  /** Apply with the LLM's values. Returns {ok, conflicts?, message?}. */
  const quickApply = useCallback(async (card, { allowOverlap = false } = {}) => {
    try {
      await applyProposal(applyPayloadFromCard(card, meetingId, { allowOverlap }));
    } catch (err) {
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.code === "EVENT_OVERLAP") {
        return { ok: false, conflicts: data.conflicts || [], message: data.msg };
      }
      if (isLiveApprovalConflict(err)) sync();
      return { ok: false, message: actionsError(err) };
    }
    return markApplied(card.id);
  }, [markApplied, meetingId, sync]);

  const actions = useMemo(() => ({
    sync,
    setAuto: (auto) => call("live:settings", { auto }),
    setIntervalMs: (intervalMs) => call("live:settings", { intervalMs }),
    analyzeNow: () => call("live:analyze-now", {}, ANALYZE_TIMEOUT_MS),
    dismiss: (id) => call("live:dismiss", { id }),
    restore: (id) => call("live:restore", { id }),
    markApplied,
    quickApply,
    markSeen: () => dispatch({ type: "seen" }),
    closeToast: (key) => dispatch({ type: "closeToast", key }),
  }), [call, markApplied, quickApply, sync]);

  return useMemo(() => ({ state, ...actions }), [state, actions]);
}
