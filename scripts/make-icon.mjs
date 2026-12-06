// Generates build/icon.ico (the Windows application / installer icon) from the ANDW mark drawn in
// src/renderer/components/Logo.tsx (viewBox 24×24: a rounded square with an "A" of two strokes and a bar).
// PROVISIONAL icon: docs/14_ADR.md lists the official icon as an open decision. The mark is ANDW's own
// artwork (MIT, like the rest of the project); no third-party image is used.
//
// Pure Node (no dependencies): each size is rasterised with 8×8 supersampling, encoded as PNG (zlib), and
// the PNGs are packed into one .ico (PNG-compressed entries, supported since Windows Vista).
// Usage: node scripts/make-icon.mjs [output path]   (default build/icon.ico). Deterministic for a given Node.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const OUT = path.resolve(process.argv[2] ?? 'build/icon.ico');
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const SS = 8; // supersampling per axis
// Light theme tokens (src/renderer/styles/tokens.css): --andw-accent / --andw-on-accent.
const BG = [0x1b, 0x6f, 0x8a];
const FG = [0xff, 0xff, 0xff];
// Geometry of LogoMark (viewBox units).
const RECT = { x: 1.5, y: 1.5, w: 21, h: 21, r: 6.5 };
const STROKE = 2.2;
const SEGMENTS = [
  [7.2, 17.2, 12, 6.6],
  [12, 6.6, 16.8, 17.2],
  [9.3, 13.1, 14.7, 13.1],
];

function insideRoundedRect(x, y) {
  const { x: rx, y: ry, w, h, r } = RECT;
  if (x < rx || y < ry || x > rx + w || y > ry + h) return false;
  const cx = Math.min(Math.max(x, rx + r), rx + w - r);
  const cy = Math.min(Math.max(y, ry + r), ry + h - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function distToSegment(px, py, [x1, y1, x2, y2]) {
  const dx = x2 - x1; const dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** RGBA pixels of one size (straight alpha). */
function render(size) {
  const px = Buffer.alloc(size * size * 4);
  const scale = 24 / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let cover = 0; let stroke = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const ux = (x + (sx + 0.5) / SS) * scale;
          const uy = (y + (sy + 0.5) / SS) * scale;
          if (!insideRoundedRect(ux, uy)) continue;
          cover++;
          if (SEGMENTS.some((s) => distToSegment(ux, uy, s) <= STROKE / 2)) stroke++;
        }
      }
      const i = (y * size + x) * 4;
      if (cover === 0) continue;
      const f = stroke / cover; // the strokes lie fully inside the square
      for (let c = 0; c < 3; c++) px[i + c] = Math.round(BG[c] * (1 - f) + FG[c] * f);
      px[i + 3] = Math.round((cover / (SS * SS)) * 255);
    }
  }
  return px;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8-bit RGBA, no interlace
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const images = SIZES.map((s) => ({ size: s, data: png(s, render(s)) }));
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4);
let offset = 6 + 16 * images.length;
const entries = images.map(({ size, data }) => {
  const e = Buffer.alloc(16);
  e[0] = size >= 256 ? 0 : size; e[1] = size >= 256 ? 0 : size; // 0 means 256
  e[2] = 0; e[3] = 0;
  e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(data.length, 8); e.writeUInt32LE(offset, 12);
  offset += data.length;
  return e;
});
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, Buffer.concat([header, ...entries, ...images.map((i) => i.data)]));
console.log(`wrote ${path.relative(process.cwd(), OUT)}: ${SIZES.join(', ')} px`);
