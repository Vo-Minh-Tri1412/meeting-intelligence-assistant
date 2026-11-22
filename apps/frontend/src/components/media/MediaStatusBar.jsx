import { Download, RefreshCw } from "lucide-react";
import { useT } from "../../i18n/I18nProvider";
import { t as i18nT } from "../../i18n/I18nProvider";

const PROCESSING_LABELS = {
  queued: "Queued for processing…",
  preparing: "Extracting audio track…",
  uploading: "Uploading…",
  transcribing: "Running ASR transcription…",
  analyzing: "Running Gemini analysis…",
};

/**
 * MediaStatusBar — bottom status bar for the uploaded media player.
 *
 * @param {{ status: string, progress?: number, onReanalyze?: () => void, onRetry?: () => void }} props
 */
export default function MediaStatusBar({ status, progress, onReanalyze, onRetry, resultsUrl, asrComplete, assistantStatus, onRetryAnalysis }) {
  const t = useT();
  const processing = status in PROCESSING_LABELS;

  return (
    <div className="shrink-0 border-t border-base-300 bg-neutral px-3 py-2 text-neutral-content" aria-live="polite">
      <div className="flex items-center gap-2">
        <span
          className={[
            "h-2.5 w-2.5 shrink-0 rounded-full",
            status === "ready" ? "bg-success" : status === "failed" ? "bg-error" : "bg-warning",
          ].join(" ")}
          aria-hidden
        />
        <span className="flex-1 text-xs font-medium">
          {asrComplete && <>ASR Complete · </>}
          {status === "ready" && (assistantStatus === "failed" ? "AI Analysis Failed" : i18nT("Processing complete"))}
          {status === "failed" && (asrComplete ? "AI Analysis Failed" : <>{i18nT("Processing failed")} · ASR BLOCKED</>)}
          {processing && (
            <>
              {i18nT(PROCESSING_LABELS[status])} {progress != null && <span className="tabular-nums">{Math.round(progress)}%</span>}
            </>
          )}
        </span>

        {processing && <span className="loading loading-spinner loading-xs text-warning" aria-hidden />}
        {onRetryAnalysis && !processing && asrComplete && (assistantStatus === "failed" || status === "failed") && (
          <button type="button" className="btn btn-sm btn-warning" onClick={onRetryAnalysis}>Retry AI Analysis</button>
        )}
        {resultsUrl && ["ready","failed"].includes(status) && (
          <a className="btn btn-sm btn-primary" href={resultsUrl}>
            <Download size={15} aria-hidden /> Download Results (.zip)
          </a>
        )}

        {status === "ready" && onReanalyze && (
          <button
            type="button"
            onClick={onReanalyze}
            className="btn btn-xs rounded-full border-0 bg-call-control text-white hover:bg-primary-400/40"
          >
            <RefreshCw size={12} aria-hidden /> {t("Re-analyze")}
          </button>
        )}
        {status === "failed" && !asrComplete && onRetry && (
          <button type="button" onClick={onRetry} className="btn btn-xs rounded-full border-0 bg-error text-white hover:brightness-110">
            <RefreshCw size={12} aria-hidden /> {t("Retry")}
          </button>
        )}
      </div>

      {processing && (
        <progress className="progress progress-warning mt-1.5 h-1 w-full" value={progress} max={100} aria-label={t("Processing progress")} />
      )}
    </div>
  );
}
