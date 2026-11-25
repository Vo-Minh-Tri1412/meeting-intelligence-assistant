import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import gsap from "gsap";
import {
  AlertCircle, Bell, BellOff, Loader2, Pause, Play, Sparkles, Zap,
} from "lucide-react";
import LiveProposalCard from "./LiveProposalCard.jsx";
import { secondsUntil, sortedCards } from "./liveState.js";
import { useT } from "../../../i18n/I18nProvider";
import ProjectAdvice from "./ProjectAdvice.jsx";
import { t as i18nT } from "../../../i18n/I18nProvider";

const INTERVALS = [
  { ms: 30000, label: "30 seconds" },
  { ms: 60000, label: "1 minute" },
  { ms: 120000, label: "2 minutes" },
];

const NEW_WINDOW_MS = 2 * 60 * 1000;
const TRIGGER_LABEL = { auto: "Automatic", manual: "Manual", phrase: "Voice phrase" };
const ROUTER_FALLBACK_LABEL = {
  unavailable: "Router unavailable",
  error: "Router failed",
  timeout: "Router timed out",
  invalid_decision: "Invalid router decision",
  unqualified: "Router still in evaluation",
};

function clock(iso) {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? new Date(t).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—";
}

function useNow(active) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function StatusBar({ status, isHost, actions, asrRunning, microphoneStartsAsr }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const now = useNow(Boolean(status?.nextRunAt));
  if (!status) return <div className="live-status">{t("Connecting to the LLM assistant…")}</div>;

  const wait = secondsUntil(status.nextRunAt, now);
  const stateText = {
    analyzing: <><Loader2 size={13} className="live-spin" /> {t("Analyzing…")}</>,
    idle: <><Sparkles size={13} /> {t("Watching")}</>,
    paused: <><Pause size={13} /> {t("Paused")}</>,
    error: <><AlertCircle size={13} /> {t("Last run failed")}</>,
  }[status.state];

  const act = async (fn) => {
    setBusy(true);
    setMessage("");
    const res = await fn();
    setBusy(false);
    if (!res?.ok) setMessage(res?.message ? i18nT(res.message) : i18nT("That didn't work."));
  };

  return (
    <div className="live-status">
      <div className="live-status-heading">
        <div className={`live-state live-state--${status.state}`} role="status">{stateText}</div>
        {asrRunning && (
          <span className="live-asr-indicator">
            <i aria-hidden="true" /> {t("ASR live")}
          </span>
        )}
      </div>
      <div className="live-status-meta">
        <span>{t("Last run:")} {clock(status.lastRunAt)}</span>
        {wait !== null && status.state !== "analyzing" && <span>{t("Next run: ~")}{wait}s</span>}
        {status.pendingSegments > 0 && <span>{status.pendingSegments} {t("new lines waiting for analysis")}</span>}
      </div>
      {status.state === "error" && status.lastError && <p className="live-error" role="alert">{t(status.lastError)}</p>}
      {!asrRunning && status.segmentCount === 0 && (
        <p className="live-note">{microphoneStartsAsr
          ? t("Turn on your microphone to start the transcript.")
          : t("Turn on “Start ASR” to give the LLM a transcript to analyze.")}</p>
      )}
      {isHost && (
        <div className="live-controls">
          <button type="button" className="live-btn" disabled={busy}
            onClick={() => act(() => actions.setAuto(!status.auto))}
            title={status.auto ? i18nT("Pause automatic analysis") : i18nT("Turn on automatic analysis")}>
            {status.auto ? <Pause size={13} /> : <Play size={13} />} {status.auto ? i18nT("Pause") : i18nT("Automatic")}
          </button>
          <select value={status.intervalMs} disabled={busy} aria-label={t("Analysis interval")}
            onChange={(e) => act(() => actions.setIntervalMs(Number(e.target.value)))}>
            {INTERVALS.map((i) => <option key={i.ms} value={i.ms}>{t("Every {interval}", { interval: t(i.label) })}</option>)}
          </select>
          <button type="button" className="live-btn live-btn--primary"
            disabled={busy || status.state === "analyzing"} onClick={() => act(actions.analyzeNow)}>
            <Zap size={13} /> {t("Analyze now")}
          </button>
        </div>
      )}
      {message && <p className="live-error" role="alert">{message}</p>}
    </div>
  );
}

function RunTimeline({ runs, onSeekSegment }) {
  const t = useT();
  if (!runs.length) return <p className="live-empty">{t("No analysis runs yet.")}</p>;
  return (
    <ol className="live-timeline">
      {runs.map((run) => (
        <li key={run.id} className={`live-run live-run--${run.status}`}>
          <div className="live-run-head">
            <strong>{clock(run.startedAt)}</strong>
            <span>{i18nT(TRIGGER_LABEL[run.trigger] || run.trigger)}</span>
            <span>{run.segmentCount} {t("lines")}</span>
            {run.profile && <span>{run.profile}</span>}
          </div>
          {run.routerDecision && (
            <p className="live-note">
              {run.routerMode === "observe" ? t("Router observed {decision}", { decision: run.routerDecision })
                : t("Router selected {decision}", { decision: run.routerDecision })}
              {run.routerLatencyMs != null && ` · ${run.routerLatencyMs} ms`}
            </p>
          )}
          {run.routerFallback && (
            <p className="live-note">
              {t("Using the configured profile ({reason}).", { reason: t(ROUTER_FALLBACK_LABEL[run.routerFallback]) })}
            </p>
          )}
          {run.status === "skipped" && <p className="live-note">{t("Router skipped this analysis.")}</p>}
          {run.status === "failed" ? (
            <p className="live-error">{t(run.error)}</p>
          ) : run.status === "ok" && (
            <>
              <p className="live-run-counts">
                {run.newIds?.length || 0} {t("new proposals ·")} {run.updatedIds?.length || 0} {t("updated")}
              </p>
              {run.summary && <p className="live-run-summary">{run.summary}</p>}
              {run.questions?.length > 0 && (
                <ul className="live-run-questions">{run.questions.map((q) => <li key={q}>{q}</li>)}</ul>
              )}
              {run.technicalSuggestions?.length > 0 && (
                <section className="live-technical-suggestions" aria-label={t("Technical suggestions")}>
                  <strong>{t("Technical suggestions")}</strong>
                  <ul>
                    {run.technicalSuggestions.map((suggestion) => (
                      <li key={`${suggestion.runbook_id}-${suggestion.segment_id}`}>
                        <p>{suggestion.observation}</p>
                        <p>{suggestion.next_step}</p>
                        <small>{suggestion.runbook_title}</small>{" "}
                        <button type="button" className="live-btn"
                          onClick={() => onSeekSegment?.(suggestion.segment_id)}>
                          {t("View transcript evidence")}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </li>
      ))}
    </ol>
  );
}

/** Sound on/off button shown in the LLM panel header. */
export function SoundToggle({ soundOn, onToggle }) {
  return (
    <button type="button" onClick={onToggle} aria-label={soundOn ? i18nT("Mute chime") : i18nT("Unmute chime")}
      title={soundOn ? i18nT("Mute chime") : i18nT("Unmute chime")}>
      {soundOn ? <Bell size={15} /> : <BellOff size={15} />}
    </button>
  );
}

/** LLM panel content (status, host controls, proposals, run timeline). Framed by MeetingLayout. */
export default function LivePanel({ live, meetingId, onSeekSegment, focusCardId, asrRunning, microphoneStartsAsr, insightsEnabled = false, advice, coaching, referenceNotes = [] }) {
  const t = useT();
  const { state } = live;
  const [tab, setTab] = useState(advice ? "advice" : "proposals");
  const cardsRef = useRef(null);
  const animatedCards = useRef(new Set());
  const cards = useMemo(() => sortedCards(state), [state]);
  const pendingCount = cards.filter((c) => c.status === "pending").length;

  useEffect(() => {
    if (insightsEnabled && advice?.id) setTab("advice");
  }, [insightsEnabled, advice?.id]);

  useLayoutEffect(() => {
    if (tab !== "proposals" || !cardsRef.current) return;
    const newCards = cards
      .filter((card) => !animatedCards.current.has(card.id))
      .map((card) => cardsRef.current.querySelector(`[data-card-id="${CSS.escape(card.id)}"]`))
      .filter(Boolean);
    if (!newCards.length) return;
    newCards.forEach((card) => animatedCards.current.add(card.dataset.cardId));
    gsap.fromTo(newCards, { opacity: 0, y: -12, scale: 0.96 }, {
      opacity: 1, y: 0, scale: 1, duration: 0.42, stagger: 0.06,
      ease: "power2.out", clearProps: "transform",
    });
  }, [cards, tab]);

  useEffect(() => {
    if (!focusCardId) return undefined;
    setTab("proposals");
    const timer = window.setTimeout(() => {
      document.querySelector(`.live-panel [data-card-id="${CSS.escape(focusCardId)}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [focusCardId]);

  return (
    <div className="live-panel">
      <StatusBar status={state.status} isHost={state.isHost} actions={live} asrRunning={asrRunning} microphoneStartsAsr={microphoneStartsAsr} />
      {coaching && (
        <aside className="meeting-insight">
          <h3>{t("Suggested follow-up")}</h3>
          <p>{coaching.text}</p>
          <button type="button" className="live-btn" onClick={() => onSeekSegment?.(coaching.sourceId)}>
            {t("Show in transcript")}
          </button>
        </aside>
      )}
      {referenceNotes.length > 0 && (
        <aside className="meeting-insight">
          <h3>{t("Relevant project notes")}</h3>
          <ul>{referenceNotes.map((note) => <li key={note}>{note}</li>)}</ul>
        </aside>
      )}
      <div className="live-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "proposals"} onClick={() => setTab("proposals")}>
          {t("Proposals")} {pendingCount > 0 && <span className="live-count">{pendingCount}</span>}
        </button>
        <button type="button" role="tab" aria-selected={tab === "timeline"} onClick={() => setTab("timeline")}>
          {t("History")}
        </button>
        {microphoneStartsAsr && (
          <button type="button" role="tab" aria-selected={tab === "advice"} onClick={() => setTab("advice")}>
            {t("Project advice")}
          </button>
        )}
      </div>
      <div ref={cardsRef} className="live-panel-body">
        {tab === "proposals" && (
          <AnimatePresence initial={false} mode="popLayout">
            {cards.map((card) => (
              <motion.div
                key={card.id}
                layout
                initial={{ opacity: 0, y: -10, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96 }}
                transition={{ type: "spring", stiffness: 420, damping: 32 }}
              >
                <LiveProposalCard
                  card={card}
                  meetingId={meetingId}
                  isHost={state.isHost}
                  isNew={Date.now() - Date.parse(card.createdAt || 0) < NEW_WINDOW_MS}
                  focused={focusCardId === card.id}
                  actions={live}
                  onSeekSegment={onSeekSegment}
                />
              </motion.div>
            ))}
          </AnimatePresence>
        )}
        {tab === "proposals" && !cards.length && (
          <p className="live-empty">{t("The LLM hasn't proposed anything yet. Results will appear here.")}</p>
        )}
        {tab === "timeline" && <RunTimeline runs={state.runs} onSeekSegment={onSeekSegment} />}
        {tab === "advice" && <ProjectAdvice advice={advice} enabled={insightsEnabled} />}
      </div>
    </div>
  );
}
