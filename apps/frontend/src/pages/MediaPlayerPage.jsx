import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import TopBar from "../components/shell/TopBar";
import SplitLayout, { PanelToggleButton } from "../layouts/SplitLayout";
import MediaPlayer from "../components/media/MediaPlayer";
import MediaAnalysisPanel from "../components/media/MediaAnalysisPanel";
import MediaStatusBar from "../components/media/MediaStatusBar";
import StatusBadge from "../components/common/StatusBadge";
import { useMediaPlayer } from "../hooks/useMediaPlayer";
import { findActiveLineIndex } from "../hooks/useTranscriptSync";
import { Trash2 } from "lucide-react";
import { getMedia, retryMedia, mediaError, mediaResultsUrl, trashMedia, restoreMedia } from "../service/mediaApi";
import { emitMediaTrash, trashLabel } from "../service/mediaTrash";
import { showUndo } from "../service/undoBus";
import { useT } from "../i18n/I18nProvider";
import { t as i18nT } from "../i18n/I18nProvider";

const BUSY = new Set(["queued", "preparing", "transcribing", "analyzing"]);

export default function MediaPlayerPage() {
  const t = useT();
  const { mediaId } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialTab = searchParams.get("tab") === "analysis" ? "analysis" : "transcript";
  const [media, setMedia] = useState(null);
  const [error, setError] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let cancelled = false, timer;
    setError("");
    const load = async () => {
      try {
        const result = await getMedia(mediaId);
        if (cancelled) return;
        setMedia(result);
        setError("");
        if (BUSY.has(result.status)) timer = setTimeout(load, 2000);
      } catch (requestError) {
        if (!cancelled) setError(mediaError(requestError));
      }
    };
    load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [mediaId, generation]);

  const player = useMediaPlayer({
    src: media?.src,
    duration: media?.durationSec || 0,
    enableShortcuts: Boolean(media),
    allowFullscreen: media?.kind === "video",
  });

  const captionText = useMemo(() => {
    const lines = media?.transcript || [];
    const line = lines[findActiveLineIndex(lines, player.currentTime * 1000)];
    return line && player.currentTime * 1000 < line.end_ms ? line.text : "";
  }, [media?.transcript, player.currentTime]);

  const restart = useCallback(async (options) => {
    try {
      setError("");
      setMedia(await retryMedia(mediaId, options));
      setGeneration((value) => value + 1);
    } catch (requestError) {
      setError(mediaError(requestError));
    }
  }, [mediaId]);

  const remove = async () => {
    if (!media || deleting) return;
    setDeleting(true);
    try {
      player.pause();
      const result = await trashMedia([media.id]);
      const ids = [media.id];
      showUndo({
        label: trashLabel([media.title]),
        durationMs: result.undoWindowMs,
        restoredLabel: "Media restored.",
        undo: async () => { await restoreMedia(ids); emitMediaTrash("restored", { ids }); },
      });
      navigate("/workspace?view=uploads");
    } catch (requestError) {
      setError(mediaError(requestError));
      setDeleting(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-base-200">
      <TopBar
        variant="room"
        title={media?.title || i18nT("Uploaded recording")}
        onBack={() => navigate("/workspace?view=uploads")}
        meta={
          media && (
            <div className="flex items-center gap-2">
              <StatusBadge status={media.status} />
              {media.isHost === false && (
                <span className="hidden rounded-full border border-primary/25 bg-primary/15 px-2.5 py-0.5 text-[11px] font-semibold text-primary-200 sm:inline-block">
                  {t("Shared by")} {media.hostLabel || i18nT("Host")} {t("· View-only")}
                </span>
              )}
            </div>
          )
        }
        actions={
          <div className="flex items-center gap-2">
            {media && media.isHost !== false && (
              <button type="button" className="btn btn-ghost btn-sm text-error" onClick={remove} disabled={deleting}
                title={t("Delete this recording (can be undone for a few seconds)")}>
                <Trash2 size={16} /> <span className="hidden sm:inline">{deleting ? i18nT("Deleting…") : i18nT("Delete")}</span>
              </button>
            )}
            <PanelToggleButton open={panelOpen} onClick={() => setPanelOpen(true)} />
          </div>
        }
      />
      {error && (
        <div role="alert" className="flex items-center justify-between gap-3 bg-error/10 p-3 text-sm text-error">
          <span>{error}</span>
          <div className="flex gap-2">
            <button className="btn btn-sm" onClick={() => navigate("/login")}>{t("Sign in")}</button>
            <button className="btn btn-sm" onClick={() => setGeneration((value) => value + 1)}>{t("Reload")}</button>
          </div>
        </div>
      )}
      {!media ? (
        <p className="p-6 text-sm text-base-content/70">
          {error ? i18nT("Please sign in with the account that owns this recording, or return to your workspace.") : i18nT("Loading recording from server…")}
        </p>
      ) : (
        <div className="min-h-0 flex-1">
          <SplitLayout
            drawerOpen={panelOpen}
            onDrawerOpenChange={setPanelOpen}
            left={<MediaPlayer media={media} player={player} captionText={captionText} />}
            right={
              <MediaAnalysisPanel
                media={media}
                initialTab={initialTab}
                currentTimeMs={player.currentTime * 1000}
                onSeek={player.seek}
                onRetry={() => restart({})}
                onAnalyze={(options) => restart({ analysisOnly: true, ...options })}
                onMediaUpdated={setMedia}
              />
            }
          />
        </div>
      )}
      {media && <MediaStatusBar status={media.status}
        asrComplete={Boolean(media.transcript?.length)} assistantStatus={media.assistantStatus}
        onRetryAnalysis={media.isHost ? ()=>restart({analysisOnly:true,profile:media.profile || 'deep'}) : undefined}
        onRetry={media.isHost ? ()=>restart({}) : undefined}
        resultsUrl={media.isHost ? mediaResultsUrl(media.id) : undefined} />}
    </div>
  );
}
