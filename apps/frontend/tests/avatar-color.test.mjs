import test from "node:test";
import assert from "node:assert/strict";
import {
  clampOffset, coverScale, dominantColor, luminance, maskOutsideCircle, rotatedSize, shade,
} from "../src/lib/avatarImage.js";

test("crop: the picture always covers the circle, rotation swaps sides", () => {
  assert.deepEqual(rotatedSize(400, 200, 90), [200, 400]);
  assert.deepEqual(rotatedSize(400, 200, 180), [400, 200]);
  // 400×200 under a 200px circle: the short side (200) fills it at zoom 1.
  assert.equal(coverScale(400, 200, 0, 200), 1);
  assert.equal(coverScale(800, 400, 90, 200), 0.5);
  // At scale 1 the picture is 400 wide: it may move ±100px sideways but not vertically.
  assert.deepEqual(clampOffset({ x: 500, y: 40 }, 400, 200, 0, 1, 200), { x: 100, y: 0 });
  // Zoom 2 → 800×400: ±300px sideways, ±100px vertically.
  assert.deepEqual(clampOffset({ x: -500, y: -40 }, 400, 200, 0, 2, 200), { x: -300, y: -40 });
  assert.deepEqual(clampOffset({ x: 0, y: -500 }, 400, 200, 0, 2, 200), { x: 0, y: -100 });
  // Rotated 90°, the long side is vertical.
  assert.deepEqual(clampOffset({ x: 50, y: 500 }, 400, 200, 90, 1, 200), { x: 0, y: 100 });
});

test("crop colour only counts what the circle shows", () => {
  // 4×4 picture: corners blue (outside the circle), the middle pink.
  const size = 4;
  const pixels = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const corner = (x === 0 || x === 3) && (y === 0 || y === 3);
      const edge = x === 0 || x === 3 || y === 0 || y === 3;
      const rgb = corner || edge ? [40, 60, 200] : [240, 196, 216];
      pixels.set([...rgb, 255], (y * size + x) * 4);
    }
  }
  assert.equal(dominantColor(pixels), "#283cc8", "without the mask the blue border wins");
  maskOutsideCircle(pixels, size);
  assert.equal(pixels[3], 0, "corner is outside the circle");
  assert.equal(pixels[(1 * size + 1) * 4 + 3], 255, "inner pixel is kept");
});

const px = (rgba, count) => Array.from({ length: count }, () => rgba).flat();

test("dominantColor picks the most common colour and ignores transparent pixels", () => {
  const pixels = Uint8ClampedArray.from([
    ...px([240, 196, 216, 255], 60), // pink background (most)
    ...px([40, 60, 200, 255], 30), // blue
    ...px([0, 0, 0, 0], 200), // transparent, ignored
  ]);
  assert.equal(dominantColor(pixels), "#f0c4d8");
});

test("near shades count as one colour", () => {
  const pixels = Uint8ClampedArray.from([
    ...px([200, 30, 30, 255], 20), ...px([205, 28, 31, 255], 20), // two reds, same bucket
    ...px([30, 200, 30, 255], 30), // green
  ]);
  assert.match(dominantColor(pixels), /^#c[89a-f]/);
});

test("fully transparent images have no colour; shade/luminance helpers", () => {
  assert.equal(dominantColor(new Uint8ClampedArray(16)), null);
  assert.ok(luminance("#ffffff") > 0.9 && luminance("#000000") < 0.01);
  assert.equal(shade("#ffffff", 0.5), "#808080");
  assert.equal(shade("#000000", -1), "#ffffff");
});
