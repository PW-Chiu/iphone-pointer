// 產生主畫面圖示（不需任何繪圖套件）：深色底 + 發光的雷射光點
// 用法：node tools/make-icons.js
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, pixel) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b] = pixel(x, y);
      const i = y * (size * 3 + 1) + 1 + x * 3;
      raw[i] = r; raw[i + 1] = g; raw[i + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
const smooth = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

function icon(size) {
  const SS = 3; // 超取樣，邊緣平滑
  return png(size, (px, py) => {
    let R = 0, G = 0, B = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const x = (px + (sx + 0.5) / SS) / size - 0.5;
      const y = (py + (sy + 0.5) / SS) / size - 0.5;
      const d = Math.hypot(x, y);
      // 背景：深藍黑，帶一點中心亮
      let r = 14 + 10 * (1 - d), g = 16 + 8 * (1 - d), b = 24 + 14 * (1 - d);
      // 外光暈
      const glow = Math.exp(-((d / 0.2) ** 2)) * 0.85;
      r += (255 - r) * glow; g += (40 - g) * glow * 0.9; b += (60 - b) * glow * 0.9;
      // 紅色光點
      const core = 1 - smooth(0.095, 0.11, d);
      r += (255 - r) * core; g += (50 - g) * core; b += (70 - b) * core;
      // 白色亮心
      const hot = 1 - smooth(0.035, 0.05, d);
      r += (255 - r) * hot; g += (246 - g) * hot; b += (240 - b) * hot;
      R += r; G += g; B += b;
    }
    const n = SS * SS;
    return [clamp(R / n), clamp(G / n), clamp(B / n)];
  });
}

fs.mkdirSync(OUT, { recursive: true });
for (const s of [180, 192, 512]) {
  fs.writeFileSync(path.join(OUT, `icon-${s}.png`), icon(s));
  console.log('icons/icon-' + s + '.png');
}
