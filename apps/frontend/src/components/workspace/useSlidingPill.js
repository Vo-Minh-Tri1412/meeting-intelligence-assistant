import { useLayoutEffect, useRef } from "react";

/**
 * Segmented control helper: keeps one `.seg-pill` element (a direct child of the
 * container) sized and positioned behind the container's `button.active`, so the
 * highlight slides when the active button changes. The first placement after the
 * container mounts jumps; later ones animate via the `seg-ready` class.
 */
export default function useSlidingPill(deps) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const box = ref.current;
    const pill = box?.querySelector(":scope > .seg-pill");
    if (!box || !pill) return undefined;
    const place = () => {
      const active = box.querySelector(":scope > button.active");
      if (!active) { pill.style.opacity = "0"; return; }
      pill.style.opacity = "1";
      pill.style.width = `${active.offsetWidth}px`;
      pill.style.height = `${active.offsetHeight}px`;
      pill.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
    };
    place();
    const enable = requestAnimationFrame(() => box.classList.add("seg-ready"));
    const observer = new ResizeObserver(place);
    observer.observe(box);
    box.querySelectorAll(":scope > button").forEach((b) => observer.observe(b));
    return () => { cancelAnimationFrame(enable); observer.disconnect(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return ref;
}
