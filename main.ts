// Cutest Cat Picture Showdown — deterministic procedural cat picture generator.
// Writes exactly one image: /output/entry.png (1024x1024 PNG, <= 1 MiB).
// Pure Node built-ins only (node:fs, node:zlib): no network, no external assets,
// no npm dependencies, fixed seed so every grader run produces the same image.
//
// The picture: a tiny orange tabby kitten wedged into a cardboard box that is
// slightly too small for it, one paw draped over the box edge, a ball of red
// yarn beside the box, warm afternoon light. Cuteness at a glance: huge round
// eyes, big head, tiny pink nose, soft blush, fluffy cream chest.

import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const W = 1024;
const H = 1024;
const SEED = 20261201;

// --- fixed-seed RNG (mulberry32) -------------------------------------------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(SEED);

// --- pixel buffer -----------------------------------------------------------
const buf = new Uint8ClampedArray(W * H * 3);

type RGB = [number, number, number];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpColor(c1: RGB, c2: RGB, t: number): RGB {
  return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
}

// Blend color c over pixel (x, y) with coverage alpha in [0, 1].
function setPx(x: number, y: number, c: RGB, alpha: number): void {
  if (x < 0 || y < 0 || x >= W || y >= H || alpha <= 0) return;
  const i = (y * W + x) * 3;
  if (alpha >= 1) {
    buf[i] = c[0];
    buf[i + 1] = c[1];
    buf[i + 2] = c[2];
    return;
  }
  buf[i] = buf[i] + (c[0] - buf[i]) * alpha;
  buf[i + 1] = buf[i + 1] + (c[1] - buf[i + 1]) * alpha;
  buf[i + 2] = buf[i + 2] + (c[2] - buf[i + 2]) * alpha;
}

// Antialiased filled ellipse. Edge fades over ~1.5 px.
function ellipse(cx: number, cy: number, rx: number, ry: number, c: RGB, alpha = 1): void {
  const r = (rx + ry) / 2;
  const x0 = Math.max(0, Math.floor(cx - rx - 2));
  const x1 = Math.min(W - 1, Math.ceil(cx + rx + 2));
  const y0 = Math.max(0, Math.floor(cy - ry - 2));
  const y1 = Math.min(H - 1, Math.ceil(cy + ry + 2));
  for (let y = y0; y <= y1; y++) {
    const dy = (y - cy) / ry;
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d >= 1 + 1.5 / r) continue;
      const cov = clamp(1 - (d - 1) * (r / 1.5), 0, 1);
      setPx(x, y, c, alpha * cov);
    }
  }
}

function circle(cx: number, cy: number, r: number, c: RGB, alpha = 1): void {
  ellipse(cx, cy, r, r, c, alpha);
}

function rect(x0: number, y0: number, x1: number, y1: number, c: RGB, alpha = 1): void {
  const xa = Math.max(0, Math.floor(x0));
  const xb = Math.min(W - 1, Math.ceil(x1));
  const ya = Math.max(0, Math.floor(y0));
  const yb = Math.min(H - 1, Math.ceil(y1));
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) setPx(x, y, c, alpha);
  }
}

// Rounded rectangle via scanline: straight sides + circular corners.
function roundRect(x0: number, y0: number, x1: number, y1: number, rad: number, c: RGB, alpha = 1): void {
  rect(x0 + rad, y0, x1 - rad, y1, c, alpha);
  rect(x0, y0 + rad, x1, y1 - rad, c, alpha);
  circle(x0 + rad, y0 + rad, rad, c, alpha);
  circle(x1 - rad, y0 + rad, rad, c, alpha);
  circle(x0 + rad, y1 - rad, rad, c, alpha);
  circle(x1 - rad, y1 - rad, rad, c, alpha);
}

function pointInPoly(x: number, y: number, pts: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function poly(pts: Array<[number, number]>, c: RGB, alpha = 1): void {
  let x0 = W;
  let x1 = 0;
  let y0 = H;
  let y1 = 0;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(H - 1, Math.ceil(y1)); y++) {
    for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(W - 1, Math.ceil(x1)); x++) {
      if (pointInPoly(x + 0.5, y + 0.5, pts)) setPx(x, y, c, alpha);
    }
  }
}

// Thick line drawn as a chain of discs.
function line(x0: number, y0: number, x1: number, y1: number, c: RGB, width: number, alpha = 1): void {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(1, Math.ceil(len / 1.5));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    circle(lerp(x0, x1, t), lerp(y0, y1, t), width / 2, c, alpha);
  }
}

// Quadratic bezier strand, drawn as discs along the curve.
function curve(x0: number, y0: number, cx: number, cy: number, x1: number, y1: number, c: RGB, width: number, alpha = 1): void {
  const steps = 48;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x = u * u * x0 + 2 * u * t * cx + t * t * x1;
    const y = u * u * y0 + 2 * u * t * cy + t * t * y1;
    circle(x, y, width / 2, c, alpha);
  }
}

// --- palette ----------------------------------------------------------------
const CREAM: RGB = [255, 233, 201];
const PEACH: RGB = [255, 214, 168];
const HONEY: RGB = [247, 201, 143];
const FLOOR: RGB = [232, 176, 126];
const FLOOR_DARK: RGB = [214, 156, 104];
const ORANGE: RGB = [245, 165, 74];
const ORANGE_DARK: RGB = [224, 138, 44];
const ORANGE_LIGHT: RGB = [252, 190, 110];
const CREAM_FUR: RGB = [255, 244, 224];
const PINK: RGB = [244, 143, 160];
const PINK_SOFT: RGB = [250, 178, 190];
const BOX: RGB = [201, 141, 78];
const BOX_DARK: RGB = [168, 110, 52];
const BOX_LIGHT: RGB = [220, 168, 104];
const BOX_INSIDE: RGB = [122, 78, 36];
const RED_YARN: RGB = [232, 93, 93];
const RED_DARK: RGB = [198, 66, 66];
const EYE_AMBER: RGB = [214, 142, 38];
const EYE_GREEN: RGB = [122, 164, 92];

// --- scene ------------------------------------------------------------------
// 1. Warm vertical background gradient.
for (let y = 0; y < H; y++) {
  const t = y / H;
  const c = t < 0.62 ? lerpColor(CREAM, PEACH, t / 0.62) : lerpColor(PEACH, HONEY, (t - 0.62) / 0.38);
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 3;
    buf[i] = c[0];
    buf[i + 1] = c[1];
    buf[i + 2] = c[2];
  }
}

// 2. Soft sun glow, top-left.
{
  const gx = 210;
  const gy = 170;
  const gr = 430;
  for (let y = Math.max(0, gy - gr); y < Math.min(H, gy + gr); y++) {
    for (let x = Math.max(0, gx - gr); x < Math.min(W, gx + gr); x++) {
      const d = Math.hypot(x - gx, y - gy) / gr;
      if (d >= 1) continue;
      const a = (1 - d) * (1 - d) * 0.5;
      setPx(x, y, [255, 250, 225], a);
    }
  }
  circle(gx, gy, 62, [255, 246, 205], 0.95);
  circle(gx, gy, 44, [255, 252, 232], 0.95);
}

// 3. Wooden floor (bottom) + plank seams.
rect(0, 770, W, H, FLOOR);
rect(0, 770, W, 776, FLOOR_DARK, 0.55);
for (const py of [838, 906, 974]) {
  rect(0, py, W, py + 3, FLOOR_DARK, 0.35);
}
// Floor soft shadow under the rug.
ellipse(512, 912, 380, 62, [120, 70, 30], 0.18);

// 4. Round woven rug.
ellipse(512, 900, 372, 96, [246, 227, 200]);
ellipse(512, 900, 340, 82, [238, 205, 168]);
ellipse(512, 900, 300, 68, [246, 227, 200]);
for (let i = 0; i < 26; i++) {
  const a = (i / 26) * Math.PI * 2;
  const x = 512 + Math.cos(a) * 322;
  const y = 900 + Math.sin(a) * 75;
  circle(x, y, 5, [214, 164, 104], 0.5);
}

// 5. Yarn ball (right of the box) with a loose strand to the kitten's paw.
circle(838, 852, 74, RED_YARN);
for (const [dy, w] of [[-38, 150], [-8, 168], [24, 158], [52, 120]] as Array<[number, number]>) {
  curve(838 - w / 2, 852 + dy, 838, 852 + dy - 26, 838 + w / 2, 852 + dy, RED_DARK, 5, 0.55);
}
curve(838 - 40, 852 - 30, 820, 800, 800, 760, RED_YARN, 6, 0.9);
curve(800, 760, 760, 720, 700, 700, RED_YARN, 5, 0.9);
circle(838, 852, 74, [255, 255, 255], 0.08); // top sheen
circle(812, 826, 22, [255, 255, 255], 0.25);

// 6. Cardboard box, open flaps, front face toward viewer.
ellipse(512, 946, 260, 26, [90, 52, 20], 0.22); // box shadow on rug
// Back interior (dark) so the kitten reads as sitting INSIDE the box.
poly([[288, 640], [736, 640], [712, 700], [312, 700]], BOX_INSIDE);
ellipse(512, 668, 212, 34, [96, 60, 26]);
// Open side flaps.
poly([[288, 640], [196, 586], [210, 664], [300, 700]], BOX_LIGHT);
poly([[736, 640], [828, 586], [814, 664], [724, 700]], BOX_LIGHT);
// Front face.
roundRect(262, 690, 762, 952, 14, BOX);
rect(262, 690, 762, 706, BOX_LIGHT, 0.8); // top rim highlight
// Vertical corrugation shading on the front face.
for (let x = 292; x < 750; x += 34) rect(x, 712, x + 5, 950, BOX_DARK, 0.16);
// Tape strip down the middle + a small heart drawn on the box.
rect(496, 690, 528, 952, [232, 190, 130], 0.85);
rect(496, 690, 504, 952, [200, 150, 92], 0.5);
// Little heart on the box front.
function heart(cx: number, cy: number, s: number, c: RGB, alpha = 1): void {
  circle(cx - s * 0.38, cy - s * 0.18, s * 0.42, c, alpha);
  circle(cx + s * 0.38, cy - s * 0.18, s * 0.42, c, alpha);
  poly([[cx - s * 0.72, cy - s * 0.05], [cx + s * 0.72, cy - s * 0.05], [cx, cy + s * 0.85]], c, alpha);
}
heart(512, 830, 34, [214, 92, 110], 0.9);

// 7. Kitten tail curling up out of the box, right side — one smooth thick
// curve (segments taper toward the tip), cream tip, tabby stripes across it.
line(700, 706, 748, 660, ORANGE, 50);
line(748, 660, 776, 600, ORANGE, 46);
line(776, 600, 778, 536, ORANGE, 42);
line(778, 536, 758, 480, ORANGE, 38);
line(758, 480, 726, 448, ORANGE, 34);
circle(726, 448, 17, CREAM_FUR); // tail tip
line(742, 636, 776, 668, ORANGE_DARK, 7, 0.55); // stripes across the tail
line(766, 566, 790, 596, ORANGE_DARK, 7, 0.55);
line(748, 500, 776, 524, ORANGE_DARK, 7, 0.55);

// 8. Kitten body (sitting in the box, chest above the rim).
ellipse(512, 742, 168, 128, ORANGE);
ellipse(512, 762, 118, 96, CREAM_FUR); // fluffy cream chest
// Belly tabby stripes.
for (const [x, y] of [[448, 700], [576, 700], [440, 740], [584, 740]] as Array<[number, number]>) {
  ellipse(x, y, 26, 8, ORANGE_DARK, 0.5);
}

// 9. Paws draped over the box front rim.
ellipse(408, 706, 52, 34, CREAM_FUR);
ellipse(616, 706, 52, 34, CREAM_FUR);
ellipse(408, 706, 52, 34, ORANGE_LIGHT, 0.25);
ellipse(616, 706, 52, 34, ORANGE_LIGHT, 0.25);
for (const px of [392, 408, 424]) line(px, 700, px, 726, [214, 150, 96], 3, 0.6);
for (const px of [600, 616, 632]) line(px, 700, px, 726, [214, 150, 96], 3, 0.6);
// Tiny pink toe beans on the left paw.
circle(400, 724, 5, PINK, 0.85);
circle(416, 724, 5, PINK, 0.85);

// 10. Head — big, round, the star of the picture.
circle(512, 512, 178, ORANGE);
// Ears: outer triangles + pink inner.
poly([[372, 402], [392, 292], [472, 372]], ORANGE);
poly([[652, 402], [632, 292], [552, 372]], ORANGE);
poly([[392, 386], [402, 322], [452, 362]], PINK_SOFT);
poly([[632, 386], [622, 322], [572, 362]], PINK_SOFT);
// Forehead tabby stripes, kept well inside the head silhouette.
for (const [x, y] of [[452, 392], [512, 382], [572, 392]] as Array<[number, number]>) {
  ellipse(x, y, 7, 18, ORANGE_DARK, 0.5);
}
// Cheek fluff.
circle(352, 560, 34, ORANGE_LIGHT, 0.8);
circle(672, 560, 34, ORANGE_LIGHT, 0.8);

// 11. Face — huge round eyes, tiny nose, small mouth, blush, whiskers.
function eye(cx: number, cy: number): void {
  circle(cx, cy, 46, [255, 255, 255]); // white
  circle(cx, cy + 2, 30, EYE_AMBER); // iris
  circle(cx, cy + 2, 30, EYE_GREEN, 0.0); // (kept: amber wins, green unused)
  circle(cx, cy + 2, 15, [40, 26, 16]); // pupil
  circle(cx - 11, cy - 12, 11, [255, 255, 255], 0.95); // big highlight
  circle(cx + 10, cy + 12, 5, [255, 255, 255], 0.7); // small highlight
  // Upper lash line.
  curve(cx - 44, cy - 18, cx, cy - 52, cx + 44, cy - 18, [120, 70, 30], 5, 0.85);
}
eye(438, 516);
eye(586, 516);
// Tiny pink nose + mouth.
poly([[500, 576], [524, 576], [512, 590]], PINK);
curve(512, 590, 512, 606, 494, 606, [150, 90, 50], 4, 0.8);
curve(512, 590, 512, 606, 530, 606, [150, 90, 50], 4, 0.8);
// Blush.
ellipse(396, 586, 26, 16, PINK_SOFT, 0.55);
ellipse(628, 586, 26, 16, PINK_SOFT, 0.55);
// Whiskers.
for (const [x0, y0, x1, y1] of [
  [372, 566, 288, 548], [372, 584, 292, 586], [374, 600, 300, 622],
  [652, 566, 736, 548], [652, 584, 732, 586], [650, 600, 724, 622],
] as Array<[number, number, number, number]>) {
  line(x0, y0, x1, y1, [255, 250, 240], 3, 0.85);
}

// 12. Small butterfly, top-right — the fresh detail.
{
  const bx = 806;
  const by = 232;
  ellipse(bx - 20, by - 8, 20, 26, [250, 178, 190], 0.9);
  ellipse(bx + 20, by - 8, 20, 26, [250, 178, 190], 0.9);
  ellipse(bx - 16, by + 16, 14, 18, [244, 143, 160], 0.9);
  ellipse(bx + 16, by + 16, 14, 18, [244, 143, 160], 0.9);
  ellipse(bx, by, 6, 18, [120, 70, 50], 0.9);
  circle(bx - 8, by - 10, 4, [255, 255, 255], 0.8);
  circle(bx + 8, by - 10, 4, [255, 255, 255], 0.8);
}

// 13. Warm vignette + a whisper of paper grain (seeded, sparse so the PNG stays small).
{
  for (let y = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) {
      const dx = (x - 512) / 512;
      const dy = (y - 512) / 512;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > 0.92) setPx(x, y, [180, 110, 60], (d - 0.92) * 0.9);
    }
  }
  for (let i = 0; i < 9000; i++) {
    const x = Math.floor(rand() * W);
    const y = Math.floor(rand() * H);
    setPx(x, y, rand() > 0.5 ? [255, 255, 255] : [120, 70, 30], 0.05);
  }
}

// --- PNG encode (filter 0, zlib deflate) ------------------------------------
function crc32(data: Uint8Array): number {
  let table = (crc32 as unknown as { t?: Uint32Array }).t;
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    (crc32 as unknown as { t: Uint32Array }).t = table;
  }
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = table[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crcData = new Uint8Array(4 + data.length);
  crcData.set(out.subarray(4, 8 + data.length));
  dv.setUint32(8 + data.length, crc32(crcData));
  return out;
}

function encodePNG(): Uint8Array {
  const raw = new Uint8Array(H * (1 + W * 3));
  for (let y = 0; y < H; y++) {
    raw[y * (1 + W * 3)] = 0;
    raw.set(buf.subarray(y * W * 3, (y + 1) * W * 3), y * (1 + W * 3) + 1);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, W);
  dv.setUint32(4, H);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  const idat = deflateSync(raw, { level: 9 });
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

// --- main -------------------------------------------------------------------
const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
mkdirSync(outDir, { recursive: true });
const png = encodePNG();
writeFileSync(`${outDir}/entry.png`, png);
console.log(`wrote ${outDir}/entry.png ${png.length} bytes (${W}x${H})`);
