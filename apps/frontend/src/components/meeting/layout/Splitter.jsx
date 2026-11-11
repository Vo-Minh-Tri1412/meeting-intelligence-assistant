import { useRef } from "react";
import { clampPct } from "./layoutActions.js";

/**
 * Draggable divider. `toPct(rect, event)` converts the pointer position inside
 * containerRef's box into the size percentage being controlled.
 * onDrag fires continuously; onCommit once on release (persist there).
 */
export default function Splitter({
  axis, containerRef, toPct, value, min, max, onDrag, onCommit, label, onDraggingChange, keyDir = 1,
}) {
  const dragging = useRef(false);
  const last = useRef(value);

  const move = (event) => {
    if (!dragging.current || !containerRef.current) return;
    const pct = clampPct(toPct(containerRef.current.getBoundingClientRect(), event), min, max);
    last.current = pct;
    onDrag(pct);
  };

  const stop = (event) => {
    if (!dragging.current) return;
    dragging.current = false;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    document.body.classList.remove("mt-resizing", `mt-resizing-${axis}`);
    onDraggingChange?.(false);
    onCommit(last.current);
  };

  const start = (event) => {
    if (event.button !== 0) return;
    dragging.current = true;
    last.current = value;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    document.body.classList.add("mt-resizing", `mt-resizing-${axis}`);
    onDraggingChange?.(true);
  };

  const onKeyDown = (event) => {
    const keys = axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    // keyDir = +1 when moving the divider left/up makes `value` bigger, -1 otherwise.
    const delta = (event.key === keys[0] ? 2 : -2) * keyDir;
    onCommit(clampPct(value + delta, min, max));
  };

  return (
    <div
      role="separator"
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className={`mt-splitter mt-splitter--${axis}`}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={onKeyDown}
    >
      <span />
    </div>
  );
}
