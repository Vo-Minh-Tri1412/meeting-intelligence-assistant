import { useEffect, useMemo, useState } from "react";
import { formatClock } from "../../../lib/format";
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
  unverified_clock: "Audio clocks are not verified",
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
  if (!status) return <div className="live-status">{t("Getting the assistant ready…")}</div>;

  const wait = secondsUntil(status.nextRunAt, now);
  const stateText = {
    analyzing: <><Loader2 size={13} className="live-spin" /> {t("Looking for next steps…")}</>,
    idle: <><Sparkles size={13} /> {t("Ready to suggest next steps")}</>,
    paused: <><Pause size={13} /> {t("Paused")}</>,
    error: <><AlertCircle size={13} /> {t("Couldn’t check for new tasks")}</>,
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
            <i aria-hidden="true" /> {t("Listening")}
          </span>
        )}
      </div>
      <details className="live-options"><summary>{t("Analysis settings")}</summary><div className="live-status-meta">
        {status.routerMode === "off" && <span>{t("ML Router is off")}</span>}
        <span>{t("Last run:")} {clock(status.lastRunAt)}</span>
        {wait !== null && status.state !== "analyzing" && <span>{t("Next run: ~")}{wait}s</span>}
        {status.pendingSegments > 0 && <span>{status.pendingSegments} {t("new lines waiting for analysis")}</span>}
      </div>
      {status.state === "error" && status.lastError && <p className="live-error" role="alert">{t(status.lastError)}</p>}
      {!asrRunning && status.segmentCount === 0 && (
        <p className="live-note">{microphoneStartsAsr
          ? t("Turn on your microphone so I can hear you.")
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
      </details>
      {message && <p className="live-error" role="alert">{message}</p>}
    </div>
  );
}

function turnLabel(run, fallback, t) {
  const span = run?.spokenWindow;
  if (span) return t(span.approximate ? "Speech ≈ {range}" : "Speech {range}", {
    range: formatClock(span.startMs / 1000) + " – " + formatClock(span.endMs / 1000),
  });
  return t("Processed at {time}", { time: clock(run?.startedAt || fallback) });
}

function RunTimeline({ runs }) {
  const t = useT();
  const reasons = {
    action_cue: t("Heard a possible task or scheduling request"),
    backlog: t("Catching up on the discussion"),
    interval: t("Scheduled check for new proposals"),
  };
  if (!runs.length) return <p className="live-empty">{t("No analysis runs yet.")}</p>;
  return (
    <ol className="live-timeline">
      {runs.map((run) => (
        <li key={run.id} className={`live-run live-run--${run.status}`}>
          <details><summary><strong>{turnLabel(run, run.startedAt, t)}</strong>
            <span>{run.status === "failed" ? t("Last run failed") : run.newIds?.length || run.updatedIds?.length
              ? t("{count} proposals", { count: (run.newIds?.length || 0) + (run.updatedIds?.length || 0) })
              : t("No new proposals")}</span></summary>
          <div className="live-run-head">
            <strong>{clock(run.startedAt)}</strong>
            <span>{reasons[run.schedulingReason] || i18nT(TRIGGER_LABEL[run.trigger] || run.trigger)}</span>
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
          </details>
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
export default function LivePanel({ live, meetingId, focusCardId, asrRunning, microphoneStartsAsr, insightsEnabled = false, advice, onOpenResource, onOpenSaved }) {
  const t = useT();
  const { state } = live;
  const [tab, setTab] = useState(advice ? "advice" : "proposals");
  const cards = useMemo(() => sortedCards(state), [state]);
  const turns = useMemo(() => {
    const groups = new Map();
    for (const card of cards) {
      const key = card.lastRunId || card.firstRunId || card.id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(card);
    }
    return [...groups];
  }, [cards]);
  const pendingCount = cards.filter((c) => c.status === "pending").length;

  useEffect(() => {
    if (insightsEnabled && advice?.id) setTab("advice");
  }, [insightsEnabled, advice?.id]);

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
      {tab !== "advice" && <StatusBar status={state.status} isHost={state.isHost} actions={live}
        asrRunning={asrRunning} microphoneStartsAsr={microphoneStartsAsr} />}
      <div className="live-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "proposals"} onClick={() => setTab("proposals")}>
          {t("Proposals")} {pendingCount > 0 && <span className="live-count">{pendingCount}</span>}
        </button>
        <button type="button" role="tab" aria-selected={tab === "timeline"} onClick={() => setTab("timeline")}>
          {t("Analysis runs")}
        </button>
        {microphoneStartsAsr && (
          <button type="button" role="tab" aria-selected={tab === "advice"} onClick={() => setTab("advice")}>
            {t("Assistant replies")}
          </button>
        )}
      </div>
      <div className="live-panel-body">
        {tab === "proposals" && turns.map(([id, items]) => <section key={id} className="live-turn">
              <h3>{turnLabel(state.runs.find(run => run.id === id), items[0].updatedAt || items[0].createdAt, t)}</h3>
              {items.map((card) => (
                <LiveProposalCard
                  key={card.id}
                  card={card}
                  meetingId={meetingId}
                  isHost={state.isHost}
                  isNew={Date.now() - Date.parse(card.createdAt || 0) < NEW_WINDOW_MS}
                  focused={focusCardId === card.id}
                  actions={live}
                  onOpenSaved={onOpenSaved}
                />
            ))}</section>)}
        {tab === "proposals" && !cards.length && (
          <p className="live-empty">{t("The LLM hasn't proposed anything yet. Results will appear here.")}</p>
        )}
        {tab === "timeline" && <RunTimeline runs={state.runs} />}
        {tab === "advice" && <ProjectAdvice advice={advice} enabled={insightsEnabled} onOpenResource={onOpenResource} />}
      </div>
    </div>
  );
}
