import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import TopBar from "../components/shell/TopBar";
import SplitLayout, { PanelToggleButton } from "../layouts/SplitLayout";
import MediaPlayer from "../components/media/MediaPlayer";
import MediaAnalysisPanel from "../components/media/MediaAnalysisPanel";
import StatusBadge from "../components/common/StatusBadge";
import { useMediaPlayer } from "../hooks/useMediaPlayer";
import { findActiveLineIndex } from "../hooks/useTranscriptSync";
import { getMedia, retryMedia, mediaError } from "../service/mediaApi";

const BUSY = new Set(["queued", "preparing", "transcribing", "analyzing"]);

export default function MediaPlayerPage() {
  const { mediaId } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialTab = searchParams.get("tab") === "analysis" ? "analysis" : "transcript";
  const [media, setMedia] = useState(null);
  const [error, setError] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  const [generation, setGeneration] = useState(0);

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

  return (
    <div className="flex h-full flex-col bg-base-200">
      <TopBar
        variant="room"
        title={media?.title || "Uploaded recording"}
        onBack={() => navigate("/workspace?view=uploads")}
        meta={
          media && (
            <div className="flex items-center gap-2">
              <StatusBadge status={media.status} />
              {media.isHost === false && (
                <span className="hidden rounded-full border border-primary/25 bg-primary/15 px-2.5 py-0.5 text-[11px] font-semibold text-primary-200 sm:inline-block">
                  Shared by {media.hostLabel || "Host"} · View-only
                </span>
              )}
            </div>
          )
        }
        actions={<PanelToggleButton open={panelOpen} onClick={() => setPanelOpen(true)} />}
      />
      {error && (
        <div role="alert" className="flex items-center justify-between gap-3 bg-error/10 p-3 text-sm text-error">
          <span>{error}</span>
          <div className="flex gap-2">
            <button className="btn btn-sm" onClick={() => navigate("/login")}>Sign in</button>
            <button className="btn btn-sm" onClick={() => setGeneration((value) => value + 1)}>Reload</button>
          </div>
        </div>
      )}
      {!media ? (
        <p className="p-6 text-sm text-base-content/70">
          {error ? "Please sign in with the account that owns this recording, or return to your workspace." : "Loading recording from server…"}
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
    </div>
  );
}
