import { Headphones } from "lucide-react";

/**
 * AudioWaveform — khung audio: icon tai nghe, tên file, sóng âm tĩnh + con trỏ phát.
 * Bấm vào sóng âm để tua. Sóng âm vẽ từ mảng biên độ mock (0..1).
 *
 * @param {{
 *   src?: string | null, mediaRef: (el: HTMLAudioElement | null) => void,
 *   title: string, waveform: number[], currentTime: number, duration: number,
 *   onSeek: (seconds: number) => void, overlay?: React.ReactNode,
 * }} props
 */
export default function AudioWaveform({ src, mediaRef, title, waveform = [], currentTime, duration, onSeek, overlay }) {
  const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;
  const barWidth = 3;
  const width = waveform.length * barWidth;

  const handleClick = (e) => {
    if (!duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    onSeek(((e.clientX - rect.left) / rect.width) * duration);
  };

  return (
    <div className="relative flex aspect-video max-h-full w-full max-w-5xl flex-col items-center justify-center gap-4 overflow-hidden rounded-2xl bg-call-surface px-6">
      {src && <audio ref={mediaRef} src={src} preload="metadata" />}

      <span className="grid h-20 w-20 place-items-center rounded-full bg-call-control text-primary-300">
        <Headphones size={40} strokeWidth={1.5} aria-hidden />
      </span>
      <p className="max-w-full truncate text-center font-medium text-neutral-content">{title}</p>

      {waveform.length > 0 && (
        <div className="relative w-full max-w-3xl cursor-pointer" onClick={handleClick} aria-hidden>
          <svg viewBox={`0 0 ${width} 100`} preserveAspectRatio="none" className="h-16 w-full sm:h-24">
            {waveform.map((amp, i) => {
              const h = Math.max(4, amp * 92);
              const played = (i + 0.5) / waveform.length <= progress;
              return (
                <rect
                  key={i}
                  x={i * barWidth}
                  y={(100 - h) / 2}
                  width={barWidth - 1}
                  height={h}
                  rx={1}
                  className={played ? "fill-primary-300" : "fill-white/25"}
                />
              );
            })}
          </svg>
          <div className="pointer-events-none absolute inset-y-0 w-0.5 rounded-full bg-white" style={{ left: `${progress * 100}%` }} />
        </div>
      )}

      {overlay}
    </div>
  );
}
