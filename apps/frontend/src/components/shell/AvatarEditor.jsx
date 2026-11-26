import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, ImagePlus, Image as ImageIcon, Loader2, RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import { listRecentAvatarsApiCall, recentAvatarSrc } from "../../service/apiCalls";
import { clampOffset, coverScale, cropColor, loadImageFile } from "../../lib/avatarImage";
import { useI18n } from "../../i18n/I18nProvider";

const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const CIRCLE_RATIO = 0.84; // circle diameter / stage width

/** Step 1: upload a new picture (click or drop) or pick one of your last 6 uploads. */
export function AvatarPicker({ hasAvatar, busyId, onFile, onRecent, onBack }) {
  const { t } = useI18n();
  const fileRef = useRef(null);
  const [recent, setRecent] = useState(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    let alive = true;
    listRecentAvatarsApiCall().then((rows) => alive && setRecent(rows)).catch(() => alive && setRecent([]));
    return () => { alive = false; };
  }, []);

  const take = (file) => { if (file) onFile(file); };
  // The newest entry is always the picture in use (uploads and re-uses move to the front).
  const currentRecentId = hasAvatar ? recent?.[0]?.id : null;

  return (
    <div className="avatar-step">
      <header className="avatar-step-head">
        <button type="button" className="avatar-step-back" onClick={onBack} aria-label={t("Back")}><ArrowLeft size={17} /></button>
        <h3>{t("Change picture")}</h3>
      </header>

      <button type="button" className={`avatar-upload-tile ${dragging ? "is-dragging" : ""}`}
        onClick={() => fileRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); take(e.dataTransfer.files?.[0]); }}>
        <span className="avatar-upload-icon"><ImagePlus size={26} /></span>
        <strong>{t("Upload image")}</strong>
        <small>{t("Click or drop a picture · PNG, JPG, WebP")}</small>
      </button>
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden
        onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; take(file); }} />

      <div className="avatar-recent">
        <p className="avatar-recent-title">{t("Recent avatars")}</p>
        <p className="avatar-recent-hint">{t("Your last 6 uploads. Click one to use it again.")}</p>
        {recent === null ? (
          <div className="avatar-recent-row">{Array.from({ length: 3 }, (_, i) => <span key={i} className="avatar-recent-skeleton" />)}</div>
        ) : recent.length ? (
          <div className="avatar-recent-row">
            {recent.map((item) => (
              <button key={item.id} type="button" className={`avatar-recent-item ${item.id === currentRecentId ? "is-current" : ""}`}
                style={{ "--recent-color": item.color || "transparent" }}
                disabled={Boolean(busyId)} onClick={() => onRecent(item)}
                title={item.id === currentRecentId ? t("Current picture") : t("Use this picture")}>
                <img src={recentAvatarSrc(item.id)} alt="" draggable="false" />
                {busyId === item.id && <span className="avatar-recent-busy"><Loader2 size={18} className="animate-spin" /></span>}
                {item.id === currentRecentId && <span className="avatar-recent-check"><Check size={12} strokeWidth={3} /></span>}
              </button>
            ))}
          </div>
        ) : (
          <p className="avatar-recent-empty">{t("Pictures you upload will appear here.")}</p>
        )}
      </div>
    </div>
  );
}

/**
 * Step 2: choose what the circle shows. Drag to move, slider / wheel to zoom, button to rotate.
 * The colour swatch follows the most common colour inside the circle.
 */
export function AvatarCropper({ file, saving, onCancel, onApply }) {
  const { t } = useI18n();
  const stageRef = useRef(null);
  const dragRef = useRef(null);
  const [dragging, setDragging] = useState(false);
  const [image, setImage] = useState(null); // { img, url }
  const [error, setError] = useState("");
  const [stage, setStage] = useState(320);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState({ x: 0, y: 0 });

  useEffect(() => {
    let alive = true;
    let loaded = null;
    loadImageFile(file).then((result) => { loaded = result; if (alive) setImage(result); else URL.revokeObjectURL(result.url); })
      .catch((e) => alive && setError(t(e.message)));
    return () => { alive = false; if (loaded) URL.revokeObjectURL(loaded.url); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const measure = () => setStage(el.clientWidth || 320);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [image]);

  const circle = Math.round(stage * CIRCLE_RATIO);
  const w = image?.img.naturalWidth || 1;
  const h = image?.img.naturalHeight || 1;
  const scale = coverScale(w, h, rotation, circle) * zoom;
  const clamp = useCallback((next, z = zoom, r = rotation) => clampOffset(next, w, h, r, coverScale(w, h, r, circle) * z, circle),
    [w, h, circle, zoom, rotation]);

  // Keep the picture covering the circle when zoom / rotation / size change.
  useEffect(() => { setOffset((o) => clamp(o)); }, [clamp]);

  // Swatch: most common colour inside the circle, always for the current crop (a 48px sample is cheap).
  // Apply saves exactly this colour.
  const color = useMemo(
    () => (image ? cropColor(image.img, { zoom, offset, rotation, circle }) : ""),
    [image, zoom, offset, rotation, circle],
  );

  const onPointerDown = (e) => {
    if (!image) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, y: e.clientY, start: offset };
    setDragging(true);
  };
  const onPointerMove = (e) => {
    const drag = dragRef.current;
    if (!drag) return;
    setOffset(clamp({ x: drag.start.x + e.clientX - drag.x, y: drag.start.y + e.clientY - drag.y }));
  };
  const endDrag = () => { dragRef.current = null; setDragging(false); };
  const setZoomClamped = (value) => setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value)));
  const onWheel = (e) => { if (image) setZoomClamped(zoom - e.deltaY * 0.0015); };
  const onKeyDown = (e) => {
    const step = e.shiftKey ? 20 : 6;
    const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[e.key]) { e.preventDefault(); setOffset((o) => clamp({ x: o.x + moves[e.key][0], y: o.y + moves[e.key][1] })); }
    if (e.key === "+" || e.key === "=") setZoomClamped(zoom + 0.1);
    if (e.key === "-") setZoomClamped(zoom - 0.1);
  };

  return (
    <div className="avatar-step">
      <header className="avatar-step-head">
        <button type="button" className="avatar-step-back" onClick={onCancel} aria-label={t("Back")} disabled={saving}><ArrowLeft size={17} /></button>
        <h3>{t("Edit image")}</h3>
      </header>

      <div ref={stageRef} className={`avatar-crop-stage ${dragging ? "is-dragging" : ""}`}
        style={{ "--crop-circle": `${circle}px` }}
        tabIndex={0} role="application" aria-label={t("Drag to choose what your avatar shows")}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}
        onWheel={onWheel} onKeyDown={onKeyDown}>
        {image ? (
          <img src={image.url} alt="" draggable="false" className="avatar-crop-image"
            style={{ width: w, height: h, transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px) rotate(${rotation}deg) scale(${scale})` }} />
        ) : !error && <Loader2 className="avatar-crop-loading animate-spin" size={26} />}
        <span className="avatar-crop-ring" aria-hidden="true" />
        {error && <p className="avatar-crop-error">{error}</p>}
      </div>

      <div className="avatar-crop-controls">
        <button type="button" className="avatar-crop-icon" onClick={() => setZoomClamped(zoom - 0.25)} aria-label={t("Zoom out")}><ZoomOut size={16} /></button>
        <ImageIcon size={14} className="avatar-crop-small" aria-hidden="true" />
        <input type="range" min={MIN_ZOOM} max={MAX_ZOOM} step={0.01} value={zoom} aria-label={t("Zoom")}
          style={{ "--fill": `${((zoom - MIN_ZOOM) / (MAX_ZOOM - MIN_ZOOM)) * 100}%` }}
          onChange={(e) => setZoomClamped(Number(e.target.value))} />
        <ImageIcon size={20} aria-hidden="true" />
        <button type="button" className="avatar-crop-icon" onClick={() => setZoomClamped(zoom + 0.25)} aria-label={t("Zoom in")}><ZoomIn size={16} /></button>
        <button type="button" className="avatar-crop-icon" onClick={() => setRotation((r) => (r + 90) % 360)} aria-label={t("Rotate")} title={t("Rotate")}>
          <RotateCw size={16} />
        </button>
      </div>

      <div className="avatar-crop-footer">
        <span className="avatar-crop-color">
          <span className="avatar-crop-swatch" style={{ background: color || "transparent" }} />
          {t("Background color")}
        </span>
        <div className="avatar-crop-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel} disabled={saving}>{t("Cancel")}</button>
          <button type="button" className="btn btn-primary btn-sm" disabled={!image || saving}
            onClick={() => onApply({ img: image.img, crop: { zoom, offset, rotation, circle }, color })}>
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} {t("Apply")}
          </button>
        </div>
      </div>
    </div>
  );
}
