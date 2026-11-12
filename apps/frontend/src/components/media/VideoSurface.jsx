import { Film, Play } from "lucide-react";
import { useT } from "../../i18n/I18nProvider";

/**
 * VideoSurface — 16:9 video container with play overlay and caption rendering.
 *
 * @param {{
 *   src?: string | null, mediaRef: (el: HTMLVideoElement | null) => void,
 *   title: string, playing: boolean, onToggle: () => void,
 *   captionText?: string, showCaptions?: boolean, overlay?: React.ReactNode,
 * }} props
 */
export default function VideoSurface({ src, mediaRef, title, playing, onToggle, captionText, showCaptions, overlay }) {
  const t = useT();
  return (
    <div className="relative aspect-video max-h-full w-full max-w-5xl overflow-hidden rounded-2xl bg-call-surface">
      {src ? (
        <video ref={mediaRef} src={src} preload="metadata" playsInline className="h-full w-full object-contain" onClick={onToggle} />
      ) : (
        <div className="h-full w-full" onClick={onToggle} aria-hidden>
          <div className="absolute left-4 top-4 flex max-w-[80%] items-start gap-2 rounded-lg bg-black/30 px-3 py-1.5 text-neutral-content">
            <Film size={16} strokeWidth={1.75} className="mt-0.5 shrink-0 text-primary-300" />
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{title}</span>
              <span className="block text-xs text-neutral-content/60">{t("Source file unavailable")}</span>
            </span>
          </div>
        </div>
      )}

      {!playing && !overlay && (
        <button
          type="button"
          onClick={onToggle}
          aria-label={t("Play video")}
          className="btn btn-circle absolute left-1/2 top-1/2 h-16 w-16 -translate-x-1/2 -translate-y-1/2 border-0 bg-primary/90 text-white shadow-lg hover:bg-primary-400"
        >
          <Play size={28} fill="currentColor" className="ml-1" aria-hidden />
        </button>
      )}

      {showCaptions && captionText && (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-6">
          <p className="max-w-2xl rounded-lg bg-black/70 px-3 py-1 text-center text-sm text-white sm:text-base">{captionText}</p>
        </div>
      )}

      {overlay}
    </div>
  );
}
