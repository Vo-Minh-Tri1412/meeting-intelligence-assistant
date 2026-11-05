import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePrefersReducedMotion } from "./useMediaQuery";

/** Vị trí dòng cuối cùng có start_ms <= timeMs (tìm nhị phân); -1 nếu chưa tới dòng đầu. */
export function findActiveLineIndex(lines, timeMs) {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].start_ms <= timeMs) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * Đồng bộ transcript với thời gian phát: tìm dòng đang phát và tự cuộn nó vào giữa.
 * Người dùng tự cuộn → dừng tự cuộn cho tới khi gọi `resumeFollowing`.
 */
export function useTranscriptSync(lines, currentTimeMs) {
  const containerRef = useRef(null);
  const lineEls = useRef(new Map());
  const [following, setFollowing] = useState(true);
  const reducedMotion = usePrefersReducedMotion();

  const activeIndex = useMemo(() => findActiveLineIndex(lines, currentTimeMs), [lines, currentTimeMs]);
  const activeId = activeIndex >= 0 ? lines[activeIndex].id : null;

  const scrollToActive = useCallback(() => {
    const box = containerRef.current;
    const el = activeId ? lineEls.current.get(activeId) : null;
    if (!box || !el) return;
    const top = el.offsetTop - box.clientHeight / 2 + el.offsetHeight / 2;
    box.scrollTo({ top: Math.max(0, top), behavior: reducedMotion ? "auto" : "smooth" });
  }, [activeId, reducedMotion]);

  useEffect(() => {
    if (following) scrollToActive();
  }, [following, scrollToActive]);

  const registerLine = useCallback(
    (id) => (el) => {
      if (el) lineEls.current.set(id, el);
      else lineEls.current.delete(id);
    },
    []
  );

  const pauseFollowing = useCallback(() => setFollowing(false), []);
  const resumeFollowing = useCallback(() => {
    setFollowing(true);
    scrollToActive();
  }, [scrollToActive]);

  return { containerRef, registerLine, activeIndex, activeId, following, pauseFollowing, resumeFollowing };
}
