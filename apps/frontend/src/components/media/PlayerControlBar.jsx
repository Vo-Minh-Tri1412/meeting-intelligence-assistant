import {
  Captions, Maximize, Minimize, Pause, Play, RotateCcw, RotateCw, Volume1, Volume2, VolumeX,
} from "lucide-react";
import { PLAYBACK_RATES } from "../../hooks/useMediaPlayer";
import { formatClock } from "../../lib/format";
import { useT } from "../../i18n/I18nProvider";
import { t as i18nT } from "../../i18n/I18nProvider";

const ROUND_BTN =
  "btn btn-circle h-11 w-11 min-h-0 border-0 text-white transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-primary-300";
const IDLE = "bg-call-control hover:bg-primary-400/40";
const ACTIVE = "bg-primary text-primary-content hover:bg-primary-400";

/**
 * PlayerControlBar — playback control bar for uploaded video and audio recordings.
 *
 * @param {{
 *   player: ReturnType<import("../../hooks/useMediaPlayer").useMediaPlayer>,
 *   isVideo: boolean, showCaptions: boolean, onToggleCaptions: () => void, disabled?: boolean,
 * }} props
 */
export default function PlayerControlBar({ player, isVideo, showCaptions, onToggleCaptions, disabled = false }) {
  const t = useT();
  const { playing, currentTime, duration, rate, volume, muted, isFullscreen } = player;
  const VolumeIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  return (
    <div className="mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-2 rounded-3xl bg-call-surface px-3 py-2 shadow-lg sm:rounded-full">
      <button
        type="button"
        onClick={() => player.skip(-10)}
        disabled={disabled}
        aria-label={t("Rewind 10 seconds")}
        title={t("Rewind 10 seconds (J)")}
        className={`${ROUND_BTN} ${IDLE}`}
      >
        <RotateCcw size={18} strokeWidth={1.75} aria-hidden />
      </button>

      <button
        type="button"
        onClick={player.toggle}
        disabled={disabled}
        aria-label={playing ? i18nT("Pause") : i18nT("Play")}
        title={i18nT("{value} (Space)", { value: playing ? "Pause" : "Play" })}
        className={`${ROUND_BTN} h-12 w-12 bg-primary hover:bg-primary-400`}
      >
        {playing ? <Pause size={22} fill="currentColor" aria-hidden /> : <Play size={22} fill="currentColor" className="ml-0.5" aria-hidden />}
      </button>

      <button
        type="button"
        onClick={() => player.skip(10)}
        disabled={disabled}
        aria-label={t("Forward 10 seconds")}
        title={t("Forward 10 seconds (L)")}
        className={`${ROUND_BTN} ${IDLE}`}
      >
        <RotateCw size={18} strokeWidth={1.75} aria-hidden />
      </button>

      <span className="px-1 text-sm tabular-nums text-neutral-content" aria-live="off">
        {formatClock(currentTime)} <span className="text-neutral-content/50">/ {formatClock(duration)}</span>
      </span>

      <div className="h-7 w-px bg-white/10" aria-hidden />

      <div className="dropdown dropdown-top dropdown-end">
        <div
          tabIndex={disabled ? -1 : 0}
          role="button"
          aria-label={i18nT("Playback speed {rate}x", { rate })}
          aria-haspopup="listbox"
          title={t("Playback speed ( , . )")}
          className="btn h-11 min-h-0 rounded-full border-0 bg-call-control px-4 text-sm tabular-nums text-white hover:bg-primary-400/40 focus-visible:ring-2 focus-visible:ring-primary-300"
        >
          {Number.isInteger(rate) ? rate.toFixed(1) : rate}×
        </div>
        <ul tabIndex={0} role="listbox" aria-label={t("Select playback speed")} className="menu dropdown-content z-30 mb-2 w-28 rounded-box bg-base-100 p-1 text-base-content shadow-lg">
          {PLAYBACK_RATES.map((r) => (
            <li key={r} role="none">
              <button
                type="button"
                role="option"
                aria-selected={r === rate}
                onClick={() => player.setRate(r)}
                className={`tabular-nums ${r === rate ? "active" : ""}`}
              >
                {r}×
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div className="group flex items-center rounded-full bg-call-control">
        <button
          type="button"
          onClick={player.toggleMute}
          aria-label={muted ? i18nT("Unmute") : i18nT("Mute")}
          title={t("Mute / unmute (M)")}
          className={`${ROUND_BTN} bg-transparent hover:bg-primary-400/40`}
        >
          <VolumeIcon size={18} strokeWidth={1.75} aria-hidden />
        </button>
        <div className="w-0 overflow-hidden transition-[width] duration-150 group-focus-within:w-24 group-hover:w-24 motion-reduce:transition-none">
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            onChange={(e) => player.setVolume(Number(e.target.value))}
            aria-label={t("Volume")}
            className="range range-xs mx-2 w-20 [--range-shdw:theme(colors.primary.300)]"
          />
        </div>
      </div>

      {isVideo && (
        <>
          <button
            type="button"
            onClick={onToggleCaptions}
            aria-pressed={showCaptions}
            aria-label={showCaptions ? i18nT("Hide captions") : i18nT("Show captions")}
            title={t("Transcript captions")}
            className={`${ROUND_BTN} ${showCaptions ? ACTIVE : IDLE}`}
          >
            <Captions size={18} strokeWidth={1.75} aria-hidden />
          </button>
          <button
            type="button"
            onClick={player.toggleFullscreen}
            aria-label={isFullscreen ? i18nT("Exit fullscreen") : i18nT("Enter fullscreen")}
            title={t("Fullscreen (F)")}
            className={`${ROUND_BTN} ${IDLE}`}
          >
            {isFullscreen ? <Minimize size={18} strokeWidth={1.75} aria-hidden /> : <Maximize size={18} strokeWidth={1.75} aria-hidden />}
          </button>
        </>
      )}
    </div>
  );
}
