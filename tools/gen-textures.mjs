// Generates the game's original textures as PNGs (no dependencies, no image files).
//
// Each texture is 256 x 256 at one texel per map unit (the Quake convention, so
// TrenchBroom shows them at the size the game draws them), tiling seamlessly.
// Alongside the colour image, each gets a normal map (surface detail that catches
// the light: grout, mortar, rivets, scratches) in public/assets/normals/, outside
// the texture folder so it doesn't show up in TrenchBroom's texture browser.
//
// Real art can replace these files later without touching code.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";

const OUT = resolve(import.meta.dirname, "../public/assets/textures/base");
const NORMALS = resolve(import.meta.dirname, "../public/assets/normals/base");
const SIZE = 256;

function png(width, height, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// Deterministic hash noise in [0, 1) for integer points.
const hash = (x, y, seed) => {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 0x100000000;
};

/** Smooth value noise that tiles every `period` cells, in [0, 1). */
function valueNoise(x, y, cell, seed) {
  const period = SIZE / cell;
  const fx = x / cell;
  const fy = y / cell;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const s = (t) => t * t * (3 - 2 * t);
  const at = (i, j) => hash(((i % period) + period) % period, ((j % period) + period) % period, seed);
  const a = at(x0, y0);
  const b = at(x0 + 1, y0);
  const c = at(x0, y0 + 1);
  const d = at(x0 + 1, y0 + 1);
  return a + (b - a) * s(tx) + (c - a) * s(ty) + (a - b - c + d) * s(tx) * s(ty);
}

/** Layered noise (large blotches plus finer grain), in about [0, 1). */
const fbm = (x, y, seed, cells = [64, 32, 16, 8, 4]) => {
  let total = 0;
  let weight = 0;
  cells.forEach((cell, i) => {
    const w = 1 / (i + 1);
    total += valueNoise(x, y, cell, seed + i * 17) * w;
    weight += w;
  });
  return total / weight;
};

const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
const mix = (a, b, t) => a.map((c, i) => c + (b[i] - c) * t);

/**
 * Writes a texture: `fn(x, y)` returns { color: [r, g, b], height } (height 0..1,
 * higher sticks out). `bump` is how strongly the height shows in the normal map.
 */
function make(name, fn, bump = 2) {
  const color = Buffer.alloc(SIZE * SIZE * 4);
  const heights = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const { color: c, height } = fn(x, y);
      const i = y * SIZE + x;
      color[i * 4] = clamp(c[0]);
      color[i * 4 + 1] = clamp(c[1]);
      color[i * 4 + 2] = clamp(c[2]);
      color[i * 4 + 3] = 255;
      heights[i] = height;
    }
  }
  writeFileSync(resolve(OUT, `${name}.png`), png(SIZE, SIZE, color));
  // Normal map from the height field (wrapping, so it tiles too).
  const normal = Buffer.alloc(SIZE * SIZE * 4);
  const h = (x, y) => heights[((y + SIZE) % SIZE) * SIZE + ((x + SIZE) % SIZE)];
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const dx = (h(x + 1, y) - h(x - 1, y)) * bump;
      const dy = (h(x, y + 1) - h(x, y - 1)) * bump;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * SIZE + x) * 4;
      normal[i] = clamp(((-dx / len) * 0.5 + 0.5) * 255);
      normal[i + 1] = clamp(((dy / len) * 0.5 + 0.5) * 255);
      normal[i + 2] = clamp(((1 / len) * 0.5 + 0.5) * 255);
      normal[i + 3] = 255;
    }
  }
  writeFileSync(resolve(NORMALS, `${name}.png`), png(SIZE, SIZE, normal));
}

/** Small flat image (editor-only textures), 64 x 64. */
function makeFlat(name, pixel) {
  const size = 64;
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [r, g, b, a = 255] = pixel(x, y);
      const i = (y * size + x) * 4;
      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
      buf[i + 3] = a;
    }
  }
  writeFileSync(resolve(OUT, `${name}.png`), png(size, size, buf));
}

mkdirSync(OUT, { recursive: true });
mkdirSync(NORMALS, { recursive: true });

/** Distance in from the nearest grid line, for cells `w` x `h`, offset by `ox`. */
const fromEdge = (x, y, w, h, ox = 0) => {
  const lx = (((x + ox) % w) + w) % w;
  const ly = ((y % h) + h) % h;
  return Math.min(lx, w - 1 - lx, ly, h - 1 - ly);
};

// Floor: 64-unit concrete tiles, each a slightly different shade, worn and speckled, with recessed grout.
make(
  "floor",
  (x, y) => {
    const tile = hash(Math.floor(x / 64), Math.floor(y / 64), 11);
    const edge = fromEdge(x, y, 64, 64);
    const grout = edge < 1.5;
    const grain = fbm(x, y, 1);
    const speck = hash(x, y, 2) > 0.985 ? -18 : 0;
    const stain = Math.max(0, fbm(x, y, 3, [128, 64]) - 0.55) * 70;
    const base = 96 + (tile - 0.5) * 14 + (grain - 0.5) * 22 + speck - stain;
    const color = grout ? [48, 50, 54] : [base, base + 3, base + 7];
    const bevel = Math.min(1, edge / 4);
    return { color, height: grout ? 0 : 0.6 + bevel * 0.4 + (grain - 0.5) * 0.15 };
  },
  2.5,
);

// Ceiling: 128-unit dark panels with seams and a rivet at each corner.
make(
  "ceiling",
  (x, y) => {
    const edge = fromEdge(x, y, 128, 128);
    const seam = edge < 2;
    const lx = x % 128;
    const ly = y % 128;
    const rivet = [8, 119].some((rx) => [8, 119].some((ry) => Math.hypot(lx - rx, ly - ry) < 3));
    const grain = fbm(x, y, 4);
    const v = 60 + (grain - 0.5) * 14 + (hash(Math.floor(x / 128), Math.floor(y / 128), 5) - 0.5) * 8;
    const color = seam ? [28, 30, 34] : rivet ? [90, 92, 98] : [v, v + 2, v + 8];
    return { color, height: seam ? 0 : rivet ? 1 : 0.5 + Math.min(1, edge / 6) * 0.2 + grain * 0.08 };
  },
  2,
);

// Wall: staggered slate-blue blocks (32 x 16), rough faces, recessed mortar.
make(
  "wall",
  (x, y) => {
    const row = Math.floor(y / 16);
    const ox = (row % 2) * 16;
    const edge = fromEdge(x, y, 32, 16, ox);
    const mortar = edge < 1.2;
    const block = hash(Math.floor((x + ox) / 32), row, 6);
    const rough = fbm(x, y, 7, [16, 8, 4, 2]);
    const v = (block - 0.5) * 16 + (rough - 0.5) * 26;
    const color = mortar ? [40, 43, 52] : [78 + v, 86 + v, 104 + v];
    return { color, height: mortar ? 0 : 0.55 + Math.min(1, edge / 3) * 0.3 + (rough - 0.5) * 0.3 };
  },
  3,
);

// Trim: warm orange metal in 64-unit bands, darker ribs at each edge, scuffed and lightly streaked.
make(
  "trim",
  (x, y) => {
    const band = y % 64;
    const rib = band < 4 || band >= 60;
    const streak = fbm(x * 0.15, y * 3, 8, [32, 16, 8]);
    const scuff = Math.max(0, fbm(x, y, 9, [32, 16]) - 0.6) * 90;
    const v = (streak - 0.5) * 20 - scuff;
    const color = rib ? [150 + v * 0.5, 80 + v * 0.3, 28] : [190 + v, 116 + v * 0.7, 52 + v * 0.3];
    const plate = x % 128 < 1.5; // a seam between plates every 128
    return { color: plate ? [120, 66, 24] : color, height: plate ? 0.2 : rib ? 0.8 : 0.5 + (streak - 0.5) * 0.1 };
  },
  2,
);

// Portal panel: bright, clean 32-unit panels with a fine seam: clearly different from other walls.
make(
  "portal_panel",
  (x, y) => {
    const edge = fromEdge(x, y, 32, 32);
    const seam = edge < 1;
    const grain = fbm(x, y, 10, [16, 8]);
    const v = 228 + (grain - 0.5) * 6 + (hash(Math.floor(x / 32), Math.floor(y / 32), 12) - 0.5) * 6;
    const color = seam ? [168, 176, 186] : [v, v + 4, v + 8];
    return { color, height: seam ? 0 : 0.6 + Math.min(1, edge / 3) * 0.4 };
  },
  1.5,
);

// Editor-only textures (never drawn in game).
makeFlat("clip", (x, y) => (((x + y) >> 3) % 2 ? [160, 40, 160, 160] : [90, 20, 90, 160]));
makeFlat("nodraw", (x, y) => (((x + y) >> 3) % 2 ? [220, 200, 40] : [30, 30, 30]));

console.log(`textures written to ${OUT}, normal maps to ${NORMALS}`);
