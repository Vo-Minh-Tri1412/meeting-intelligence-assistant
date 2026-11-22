import { useState } from "react";
import VideoSurface from "./VideoSurface";
import AudioWaveform from "./AudioWaveform";
import SeekBar from "./SeekBar";
import PlayerControlBar from "./PlayerControlBar";

/**
 * MediaPlayer — cột trái trang phát: khung video / sóng âm + thanh tua + khay điều khiển.
 *
 * @param {{
 *   media: { title: string, kind: "video" | "audio", src?: string | null, waveform?: number[] },
 *   player: ReturnType<import("../../hooks/useMediaPlayer").useMediaPlayer>,
 *   captionText?: string,
 *   markers?: Array<{ id: string, timeSec: number, label: string }>,
 *   overlay?: React.ReactNode,     // lớp phủ (vd đang tải lên / lỗi)
 *   controlsDisabled?: boolean,
 * }} props
 */
export default function MediaPlayer({ media, player, captionText, markers = [], overlay, controlsDisabled = false }) {
  const [showCaptions, setShowCaptions] = useState(true);
  const isVideo = media.kind === "video";

  return (
    <div ref={player.containerRef} className="flex h-full flex-col gap-3 bg-call-bg p-3 sm:p-4">
      <div className="flex min-h-0 flex-1 items-center justify-center">
        {isVideo ? (
          <VideoSurface
            src={media.src}
            mediaRef={player.mediaRef}
            title={media.title}
            playing={player.playing}
            onToggle={controlsDisabled ? undefined : player.toggle}
            captionText={captionText}
            showCaptions={showCaptions}
            overlay={overlay}
          />
        ) : (
          <AudioWaveform
            src={media.src}
            mediaRef={player.mediaRef}
            title={media.title}
            waveform={media.waveform}
            currentTime={player.currentTime}
            duration={player.duration}
            onSeek={controlsDisabled ? () => {} : player.seek}
            overlay={overlay}
          />
        )}
      </div>

      <div className="mx-auto w-full max-w-5xl shrink-0 space-y-2">
        {player.error && <p role="alert" className="text-sm text-white">Audio/video could not start. Reload this page and try Play again.</p>}
        <SeekBar
          currentTime={player.currentTime}
          duration={player.duration}
          onSeek={player.seek}
          markers={markers}
          disabled={controlsDisabled}
        />
        <PlayerControlBar
          player={player}
          isVideo={isVideo}
          showCaptions={showCaptions}
          onToggleCaptions={() => setShowCaptions((v) => !v)}
          disabled={controlsDisabled}
        />
      </div>
    </div>
  );
}
