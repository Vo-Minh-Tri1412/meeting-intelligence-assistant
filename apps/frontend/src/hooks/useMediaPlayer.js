import { useCallback, useEffect, useRef, useState } from "react";
import { clampSeek, effectiveDuration, sameMedia } from "./mediaSource.js";

export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

const TICK_MS = 250;

/** Không bắt phím tắt khi người dùng đang gõ hoặc điều khiển phần tử khác. */
function isTypingTarget(target) {
  return Boolean(
    target?.closest?.(
      'input, textarea, select, [contenteditable="true"], [role="separator"], [role="slider"]'
    )
  );
}

/**
 * Trạng thái trình phát video/audio.
 * - Có `src`: điều khiển phần tử <video>/<audio> thật (gắn qua `mediaRef`).
 * - Không có `src`: chạy đồng hồ mô phỏng theo `duration` để xem trước UI với dữ liệu mock.
 *
 * Phím tắt (khi `enableShortcuts`): Space/K phát–dừng, ←/→ ±5s (Shift ±10s), J/L ∓10s,
 * M tắt tiếng, F toàn màn hình, `,` `.` đổi tốc độ.
 */
export function useMediaPlayer({ src = null, duration: fallbackDuration = 0, enableShortcuts = true, allowFullscreen = true } = {}) {
  const [mediaEl, setMediaEl] = useState(null);
  const containerRef = useRef(null);
  const timeRef = useRef(0);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(fallbackDuration);
  const [rate, setRateState] = useState(1);
  const [volume, setVolumeState] = useState(1);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [error, setError] = useState(null);

  const simulated = !src;
  const playingRef = useRef(false);
  const prevSrcRef = useRef(src);
  // Position to restore after the same recording switches to a better file (raw → indexed WebM).
  const resumeRef = useRef(null);

  // Đổi nguồn → đặt lại trạng thái, trừ khi chỉ là bản tốt hơn của cùng bản ghi (giữ vị trí + tiếp tục phát)
  useEffect(() => {
    const previous = prevSrcRef.current;
    prevSrcRef.current = src;
    if (previous !== src && sameMedia(previous, src)) {
      resumeRef.current = { time: timeRef.current, play: playingRef.current };
      return;
    }
    resumeRef.current = null;
    timeRef.current = 0;
    setCurrentTime(0);
    setPlaying(false);
    setError(null);
  }, [src]);

  useEffect(() => {
    setDuration(effectiveDuration(simulated ? NaN : mediaEl?.duration, fallbackDuration));
  }, [src, simulated, fallbackDuration, mediaEl]);

  // Gắn sự kiện của phần tử media thật
  useEffect(() => {
    if (simulated || !mediaEl) return undefined;
    const onTime = () => {
      if (resumeRef.current) return; // the new file still reports 0 until the position is restored
      timeRef.current = mediaEl.currentTime;
      setCurrentTime(mediaEl.currentTime);
    };
    const onMeta = () => {
      setDuration((current) => effectiveDuration(mediaEl.duration, current));
      const resume = resumeRef.current;
      if (!resume) return;
      resumeRef.current = null;
      mediaEl.currentTime = clampSeek(resume.time, mediaEl.duration);
      if (resume.play) mediaEl.play().catch(() => setError("play"));
    };
    const onPlay = () => { setError(null); playingRef.current = true; setPlaying(true); };
    const onPause = () => {
      // Loading a new src pauses the element; that is not the user pausing.
      if (resumeRef.current) return;
      playingRef.current = false; setPlaying(false);
    };
    const onError = () => {
      resumeRef.current = null;
      onPause();
      setError("decode");
    };
    mediaEl.addEventListener("timeupdate", onTime);
    mediaEl.addEventListener("loadedmetadata", onMeta);
    mediaEl.addEventListener("durationchange", onMeta);
    mediaEl.addEventListener("playing", onPlay);
    mediaEl.addEventListener("pause", onPause);
    mediaEl.addEventListener("ended", onPause);
    mediaEl.addEventListener("error", onError);
    onMeta();
    return () => {
      mediaEl.removeEventListener("timeupdate", onTime);
      mediaEl.removeEventListener("loadedmetadata", onMeta);
      mediaEl.removeEventListener("durationchange", onMeta);
      mediaEl.removeEventListener("playing", onPlay);
      mediaEl.removeEventListener("pause", onPause);
      mediaEl.removeEventListener("ended", onPause);
      mediaEl.removeEventListener("error", onError);
    };
  }, [simulated, mediaEl]);

  // Đồng hồ mô phỏng khi chưa có file thật
  useEffect(() => {
    if (!simulated || !playing) return undefined;
    let last = performance.now();
    const id = setInterval(() => {
      const now = performance.now();
      let next = timeRef.current + ((now - last) / 1000) * rate;
      last = now;
      if (next >= duration) {
        next = duration;
        setPlaying(false);
      }
      timeRef.current = next;
      setCurrentTime(next);
    }, TICK_MS);
    return () => clearInterval(id);
  }, [simulated, playing, rate, duration]);

  // Theo dõi toàn màn hình
  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === containerRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const seek = useCallback(
    (seconds, { play: shouldPlay = false } = {}) => {
      const t = clampSeek(seconds, duration);
      resumeRef.current = null;
      timeRef.current = t;
      setCurrentTime(t);
      if (!simulated && mediaEl) mediaEl.currentTime = t;
      if (shouldPlay) {
        if (simulated) setPlaying(true);
        else mediaEl?.play().catch(() => setError("play"));
      }
    },
    [duration, simulated, mediaEl]
  );

  const play = useCallback(() => {
    if (simulated) {
      if (timeRef.current >= duration) {
        timeRef.current = 0;
        setCurrentTime(0);
      }
      setPlaying(true);
    } else {
      mediaEl?.play().catch(() => setError("play"));
    }
  }, [simulated, duration, mediaEl]);

  const pause = useCallback(() => {
    if (simulated) setPlaying(false);
    else mediaEl?.pause();
  }, [simulated, mediaEl]);

  const toggle = useCallback(() => (playing ? pause() : play()), [playing, play, pause]);

  const skip = useCallback((delta) => seek(timeRef.current + delta), [seek]);

  const setRate = useCallback(
    (value) => {
      setRateState(value);
      if (mediaEl) mediaEl.playbackRate = value;
    },
    [mediaEl]
  );

  const stepRate = useCallback(
    (direction) => {
      const index = PLAYBACK_RATES.indexOf(rate);
      const next = PLAYBACK_RATES[Math.max(0, Math.min(PLAYBACK_RATES.length - 1, index + direction))];
      setRate(next);
    },
    [rate, setRate]
  );

  const setVolume = useCallback(
    (value) => {
      setVolumeState(value);
      setMuted(value === 0);
      if (mediaEl) {
        mediaEl.volume = value;
        mediaEl.muted = value === 0;
      }
    },
    [mediaEl]
  );

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      if (mediaEl) mediaEl.muted = !prev;
      return !prev;
    });
  }, [mediaEl]);

  const toggleFullscreen = useCallback(() => {
    if (!allowFullscreen) return;
    if (document.fullscreenElement) document.exitFullscreen?.();
    else containerRef.current?.requestFullscreen?.();
  }, [allowFullscreen]);

  // Phím tắt
  useEffect(() => {
    if (!enableShortcuts) return undefined;
    const onKeyDown = (e) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTypingTarget(e.target) || document.querySelector("dialog[open]")) return;
      const key = e.key.toLowerCase();
      const onButton = Boolean(e.target?.closest?.("button, a, summary"));
      switch (key) {
        case " ":
        case "k":
          if (key === " " && onButton) return; // để nút đang focus tự xử lý
          e.preventDefault();
          toggle();
          break;
        case "arrowleft":
          e.preventDefault();
          skip(e.shiftKey ? -10 : -5);
          break;
        case "arrowright":
          e.preventDefault();
          skip(e.shiftKey ? 10 : 5);
          break;
        case "j":
          skip(-10);
          break;
        case "l":
          skip(10);
          break;
        case "m":
          toggleMute();
          break;
        case "f":
          toggleFullscreen();
          break;
        case ",":
          stepRate(-1);
          break;
        case ".":
          stepRate(1);
          break;
        default:
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enableShortcuts, toggle, skip, toggleMute, toggleFullscreen, stepRate]);

  return {
    mediaRef: setMediaEl,
    containerRef,
    simulated,
    playing,
    currentTime,
    duration,
    rate,
    volume,
    muted,
    isFullscreen,
    error,
    play,
    pause,
    toggle,
    seek,
    skip,
    setRate,
    setVolume,
    toggleMute,
    toggleFullscreen,
  };
}
