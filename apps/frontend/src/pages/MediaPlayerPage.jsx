import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { AlertTriangle, FileQuestion, RefreshCw, Upload } from "lucide-react";
import TopBar from "../components/shell/TopBar";
import SplitLayout, { PanelToggleButton } from "../layouts/SplitLayout";
import MediaPlayer from "../components/media/MediaPlayer";
import AIAssistantPanel from "../components/ai/AIAssistantPanel";
import StatusBadge, { PROCESSING_STATUSES } from "../components/common/StatusBadge";
import EmptyState from "../components/common/EmptyState";
import UploadModal from "../components/modals/UploadModal";
import { useMediaPlayer } from "../hooks/useMediaPlayer";
import { findActiveLineIndex } from "../hooks/useTranscriptSync";
import { fetchMedia } from "../mock/mockApi";
import { getMediaDetail } from "../mock/mediaMock";
import { formatDateTime } from "../lib/format";

const NEXT_STATUS = { uploading: "transcribing", transcribing: "analyzing", analyzing: "ready" };
const PROGRESS_TICK_MS = 600;

/** Media vừa tải lên từ UploadModal (truyền qua location.state). */
function buildUploadedMedia(upload) {
  return {
    ...upload,
    durationSec: 0,
    status: "transcribing",
    progress: 0,
    ...getMediaDetail(upload.id),
  };
}

/** Khung xương khi đang tải trang. */
function PlayerSkeleton() {
  return (
    <div className="flex h-full gap-3 bg-call-bg p-4" aria-busy="true" aria-label="Đang tải">
      <div className="flex flex-1 flex-col gap-3">
        <div className="flex-1 animate-pulse rounded-2xl bg-call-surface motion-reduce:animate-none" />
        <div className="h-2 animate-pulse rounded-full bg-call-surface motion-reduce:animate-none" />
        <div className="mx-auto h-14 w-80 max-w-full animate-pulse rounded-full bg-call-surface motion-reduce:animate-none" />
      </div>
      <div className="hidden w-[30%] min-w-[320px] animate-pulse rounded-2xl bg-base-100/10 motion-reduce:animate-none lg:block" />
    </div>
  );
}

/** Trang phát video/audio (/media/:mediaId) + AI Panel mode="media". */
export default function MediaPlayerPage() {
  const { mediaId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [state, setState] = useState({ loading: true, media: null });
  const [uploadOpen, setUploadOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);

  const uploadState = location.state?.upload;

  // Tải media (mock)
  useEffect(() => {
    let cancelled = false;
    if (uploadState?.id === mediaId) {
      setState({ loading: false, media: buildUploadedMedia(uploadState) });
      return undefined;
    }
    setState({ loading: true, media: null });
    fetchMedia(mediaId).then((media) => {
      if (!cancelled) setState({ loading: false, media });
    });
    return () => {
      cancelled = true;
    };
  }, [mediaId, uploadState]);

  const media = state.media;
  const status = media?.status;

  // Mô phỏng tiến trình xử lý: uploading → transcribing → analyzing → ready
  // TODO: nối API thật — nhận tiến trình qua WebSocket
  useEffect(() => {
    if (!PROCESSING_STATUSES.includes(status)) return undefined;
    const id = setInterval(() => {
      setState((s) => {
        if (!s.media) return s;
        const progress = s.media.progress + 4 + Math.random() * 6;
        if (progress < 100) return { ...s, media: { ...s.media, progress } };
        const next = NEXT_STATUS[s.media.status];
        return { ...s, media: { ...s.media, status: next, progress: next === "ready" ? 100 : 0 } };
      });
    }, PROGRESS_TICK_MS);
    return () => clearInterval(id);
  }, [status]);

  const player = useMediaPlayer({
    src: media?.src ?? null,
    duration: media?.durationSec ?? 0,
    enableShortcuts: Boolean(media) && status !== "failed" && status !== "uploading",
    allowFullscreen: media?.kind === "video",
  });

  const isReady = status === "ready";
  const transcript = useMemo(() => (isReady ? media.transcript : []), [isReady, media]);

  const captionText = useMemo(() => {
    const index = findActiveLineIndex(transcript, player.currentTime * 1000);
    const line = transcript[index];
    return line && player.currentTime * 1000 < line.end_ms ? line.text : "";
  }, [transcript, player.currentTime]);

  const markers = useMemo(
    () =>
      isReady
        ? media.proposals
            .filter((p) => p.evidenceMs != null)
            .map((p) => ({ id: p.id, timeSec: p.evidenceMs / 1000, label: p.title }))
        : [],
    [isReady, media]
  );

  const restartProcessing = useCallback((fromStatus) => {
    setState((s) => (s.media ? { ...s, media: { ...s.media, status: fromStatus, progress: 0, errorMessage: undefined } } : s));
  }, []);

  const goBack = () => navigate("/history?tab=uploads");

  // --- Đang tải / không tìm thấy ---
  if (state.loading) {
    return (
      <div className="flex h-full flex-col">
        <TopBar variant="room" title="Đang tải…" onBack={goBack} />
        <div className="min-h-0 flex-1">
          <PlayerSkeleton />
        </div>
      </div>
    );
  }

  if (!media) {
    return (
      <div className="flex h-full flex-col bg-base-200">
        <TopBar variant="room" title="Không tìm thấy" onBack={goBack} />
        <EmptyState
          icon={FileQuestion}
          title="Không tìm thấy video/audio"
          description={`Không có tệp nào với mã “${mediaId}”. Có thể tệp đã bị xoá hoặc đường liên kết không đúng.`}
          action={
            <Link to="/history?tab=uploads" className="btn btn-primary btn-sm rounded-full hover:bg-primary-400">
              Về Lịch sử họp
            </Link>
          }
        />
      </div>
    );
  }

  // --- Lớp phủ trên khung phát ---
  const failed = status === "failed" || Boolean(player.error);
  let overlay = null;
  if (failed) {
    overlay = (
      <div className="absolute inset-0 grid place-items-center bg-call-bg/90 p-4" role="alert">
        <div className="max-w-sm rounded-2xl bg-base-100 p-5 text-center text-base-content shadow-lg">
          <AlertTriangle size={32} className="mx-auto mb-2 text-error" aria-hidden />
          <p className="font-semibold">Không phát được tệp này</p>
          <p className="mt-1 text-sm text-base-content/60">
            {media.errorMessage ?? "Lỗi giải mã hoặc định dạng không hỗ trợ."}
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {status === "failed" && (
              <button type="button" onClick={() => restartProcessing("uploading")} className="btn btn-primary btn-sm rounded-full">
                <RefreshCw size={14} aria-hidden /> Thử lại
              </button>
            )}
            <button type="button" onClick={() => setUploadOpen(true)} className="btn btn-outline btn-primary btn-sm rounded-full">
              <Upload size={14} aria-hidden /> Tải file khác
            </button>
          </div>
        </div>
      </div>
    );
  } else if (status === "uploading") {
    overlay = (
      <div className="absolute inset-0 grid place-items-center bg-call-bg/80 p-4" aria-live="polite">
        <div className="w-64 text-center text-neutral-content">
          <p className="mb-2 text-sm font-medium">Đang tải lên… {Math.round(media.progress)}%</p>
          <progress className="progress progress-info w-full" value={media.progress} max={100} aria-label="Tiến trình tải lên" />
          <p className="mt-2 text-xs text-neutral-content/60">Trình phát sẽ dùng được khi tải lên xong.</p>
        </div>
      </div>
    );
  }

  const meta = (
    <>
      <span>{media.kind === "video" ? "Video" : "Audio"}</span>
      <span>· Tải lên {formatDateTime(media.uploadedAt)}</span>
      <StatusBadge status={status} progress={PROCESSING_STATUSES.includes(status) ? media.progress : undefined} />
    </>
  );

  return (
    <div className="flex h-full flex-col bg-base-200">
      <TopBar
        variant="room"
        title={media.title}
        meta={meta}
        onBack={goBack}
        actions={<PanelToggleButton open={panelOpen} onClick={() => setPanelOpen(true)} />}
      />
      <div className="min-h-0 flex-1">
        <SplitLayout
          drawerOpen={panelOpen}
          onDrawerOpenChange={setPanelOpen}
          left={
            <MediaPlayer
              media={media}
              player={player}
              captionText={captionText}
              markers={markers}
              overlay={overlay}
              controlsDisabled={failed || status === "uploading"}
            />
          }
          right={
            <AIAssistantPanel
              key={media.id}
              mode="media"
              transcript={transcript}
              proposals={media.proposals}
              history={media.history}
              currentTimeMs={player.currentTime * 1000}
              onSeek={player.seek}
              mediaStatus={status}
              mediaProgress={media.progress}
              onReanalyze={() => restartProcessing("analyzing")}
              onRetry={() => restartProcessing("uploading")}
            />
          }
        />
      </div>
      <UploadModal open={uploadOpen} onClose={() => setUploadOpen(false)} />
    </div>
  );
}
