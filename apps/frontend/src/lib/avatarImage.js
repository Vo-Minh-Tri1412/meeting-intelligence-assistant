// Avatar helpers: crop maths, the most common colour inside the crop circle, and the final resize.
// The maths and colour helpers are pure (unit-tested); the canvas parts run in the browser.

export const AVATAR_SIZE = 256;
const MAX_DATA_URL_CHARS = 260 * 1024; // backend accepts ~300 kB JSON bodies for avatars

const toHex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
export const rgbToHex = ([r, g, b]) => `#${toHex(r)}${toHex(g)}${toHex(b)}`;
export function hexToRgb(hex) {
  const n = parseInt(String(hex || "#000000").replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Most frequent colour of RGBA pixel data. Colours are grouped into 4-bit-per-channel buckets
 * (so slightly different shades count together); the result is the average of the biggest bucket.
 * Transparent pixels are ignored. Returns "#rrggbb", or null when there is nothing opaque.
 */
export function dominantColor(pixels) {
  const buckets = new Map();
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const r = pixels[i]; const g = pixels[i + 1]; const b = pixels[i + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bucket = buckets.get(key) || { n: 0, r: 0, g: 0, b: 0 };
    bucket.n += 1; bucket.r += r; bucket.g += g; bucket.b += b;
    buckets.set(key, bucket);
  }
  let best = null;
  for (const bucket of buckets.values()) if (!best || bucket.n > best.n) best = bucket;
  return best ? rgbToHex([best.r / best.n, best.g / best.n, best.b / best.n]) : null;
}

/** Relative luminance (0 dark … 1 light), used to pick readable text on a colour. */
export function luminance(hex) {
  const lin = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  const [r, g, b] = hexToRgb(hex).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Mix a colour toward black (amount > 0) or white (amount < 0). */
export function shade(hex, amount) {
  const target = amount >= 0 ? 0 : 255;
  const a = Math.abs(amount);
  return rgbToHex(hexToRgb(hex).map((c) => c + (target - c) * a));
}

// ---- Crop editor maths (pure) --------------------------------------------------
// The editor shows the picture under a circle of diameter `circle` (px). The picture is scaled so it
// always covers the circle (`coverScale`), times the user's zoom; `offset` moves its centre.

/** Picture size once rotated by a multiple of 90°. */
export const rotatedSize = (w, h, rotation) => ((((rotation % 360) + 360) % 360) % 180 === 0 ? [w, h] : [h, w]);

/** Scale at zoom 1: the shorter side of the (rotated) picture exactly fills the circle. */
export function coverScale(w, h, rotation, circle) {
  const [rw, rh] = rotatedSize(w, h, rotation);
  return circle / Math.max(1, Math.min(rw, rh));
}

/** Keep the circle fully covered: clamp the picture-centre offset for this scale. */
export function clampOffset({ x, y }, w, h, rotation, scale, circle) {
  const [rw, rh] = rotatedSize(w, h, rotation);
  const maxX = Math.max(0, (rw * scale - circle) / 2);
  const maxY = Math.max(0, (rh * scale - circle) / 2);
  return { x: Math.min(maxX, Math.max(-maxX, x)), y: Math.min(maxY, Math.max(-maxY, y)) };
}

/** Make pixels outside the inscribed circle transparent (so the colour only counts what is shown). */
export function maskOutsideCircle(pixels, size) {
  const r = size / 2;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const dx = px + 0.5 - r;
      const dy = py + 0.5 - r;
      if (dx * dx + dy * dy > r * r) pixels[(py * size + px) * 4 + 3] = 0;
    }
  }
  return pixels;
}

export function loadImageFile(file) {
  if (!file || !/^image\//.test(file.type)) return Promise.reject(new Error("Choose an image file."));
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) { URL.revokeObjectURL(url); reject(new Error("That file is not a picture we can read.")); return; }
      resolve({ img, url });
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That file is not a picture we can read.")); };
    img.src = url;
  });
}

/** Draw the area inside the circle onto a square canvas of `size` px. */
function drawCrop(img, { zoom, offset, rotation, circle }, size) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  const k = size / circle;
  const scale = coverScale(img.naturalWidth, img.naturalHeight, rotation, circle) * zoom;
  ctx.translate(size / 2 + offset.x * k, size / 2 + offset.y * k);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(scale * k, scale * k);
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
  return canvas;
}

/** Most common colour of what the circle currently shows. */
export function cropColor(img, crop) {
  const size = 48;
  const ctx = drawCrop(img, crop, size).getContext("2d");
  const pixels = maskOutsideCircle(ctx.getImageData(0, 0, size, size).data, size);
  return dominantColor(pixels) || "#8b83ed";
}

/**
 * The cropped avatar as a small data URL (WebP, JPEG fallback, compressed until it fits the upload
 * limit) plus the most common colour inside the circle.
 */
export function renderCrop(img, crop) {
  const canvas = drawCrop(img, crop, AVATAR_SIZE);
  const webp = canvas.toDataURL("image/webp", 0.9).startsWith("data:image/webp");
  const type = webp ? "image/webp" : "image/jpeg";
  let quality = 0.9;
  let dataUrl = canvas.toDataURL(type, quality);
  while (dataUrl.length > MAX_DATA_URL_CHARS && quality > 0.4) {
    quality -= 0.1;
    dataUrl = canvas.toDataURL(type, quality);
  }
  if (dataUrl.length > MAX_DATA_URL_CHARS) throw new Error("The picture is too large.");
  return { dataUrl, color: cropColor(img, crop) };
}

/** Tell every open view (menu, sidebar, directory) that the signed-in user's profile changed. */
export const PROFILE_EVENT = "mia:profile-updated";
export const announceProfile = (detail) => window.dispatchEvent(new CustomEvent(PROFILE_EVENT, { detail }));
