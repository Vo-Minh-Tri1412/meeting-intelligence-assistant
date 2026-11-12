import { useRef, useState } from "react";
import { formatClock } from "../../lib/format";
import { useT } from "../../i18n/I18nProvider";
import { t as i18nT } from "../../i18n/I18nProvider";

/**
 * SeekBar — timeline scrubber with optional evidence markers.
 *
 * @param {{
 *   currentTime: number, duration: number,
 *   onSeek: (seconds: number, opts?: { play?: boolean }) => void,
 *   markers?: Array<{ id: string, timeSec: number, label: string }>,
 *   disabled?: boolean,
 * }} props
 */
export default function SeekBar({ currentTime, duration, onSeek, markers = [], disabled = false }) {
  const t = useT();
  const trackRef = useRef(null);
  const [dragging, setDragging] = useState(false);
  const pct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  const timeFromPointer = (clientX) => {
    const rect = trackRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * duration;
  };

  const handlePointerDown = (e) => {
    if (disabled || !duration) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    onSeek(timeFromPointer(e.clientX));
  };

  const handlePointerMove = (e) => {
    if (dragging) onSeek(timeFromPointer(e.clientX));
  };

  const handlePointerUp = () => setDragging(false);

  const handleKeyDown = (e) => {
    const steps = { ArrowLeft: -5, ArrowRight: 5, ArrowDown: -5, ArrowUp: 5, PageDown: -60, PageUp: 60 };
    if (e.key in steps) {
      e.preventDefault();
      onSeek(currentTime + steps[e.key]);
    } else if (e.key === "Home") {
      e.preventDefault();
      onSeek(0);
    } else if (e.key === "End") {
      e.preventDefault();
      onSeek(duration);
    }
  };

  return (
    <div
      ref={trackRef}
      className={`group relative h-6 touch-none select-none ${disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <div
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={t("Seek bar")}
        aria-disabled={disabled}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(currentTime)}
        aria-valuetext={`${formatClock(currentTime)} of ${formatClock(duration)}`}
        onKeyDown={handleKeyDown}
        className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-white/20 outline-none transition-[height] duration-150 group-hover:h-2 focus-visible:ring-2 focus-visible:ring-primary-300 focus-visible:ring-offset-2 focus-visible:ring-offset-call-bg"
      >
        <div className="h-full rounded-full bg-primary-300" style={{ width: `${pct}%` }} />
        <div
          className={`absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow transition-transform duration-150 ${
            dragging ? "scale-125" : "scale-100 group-hover:scale-110"
          }`}
          style={{ left: `${pct}%` }}
        />
      </div>

      {duration > 0 &&
        markers.map((m) => (
          <button
            key={m.id}
            type="button"
            data-tip={m.label}
            aria-label={i18nT("Evidence \"{label}\" at {formatClock}", { label: m.label, formatClock: formatClock(m.timeSec) })}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onSeek(m.timeSec, { play: true })}
            disabled={disabled}
            className="tooltip tooltip-top absolute top-1/2 z-10 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-warning ring-2 ring-call-bg outline-none hover:scale-125 focus-visible:ring-primary-300"
            style={{ left: `${Math.min(100, (m.timeSec / duration) * 100)}%` }}
          />
        ))}
    </div>
  );
}
