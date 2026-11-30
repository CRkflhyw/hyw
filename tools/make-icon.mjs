/**
 * 生成桌面版的图标（electron/icon.png，512×512）。
 *
 * Linux 的 AppImage 必须有图标才打得出来，Windows 那边用的是 electron-builder 的默认图标，
 * 这里顺手画一个不那么像「原生 Electron」的：深色底 + 一条白色判定线 + 三根音符条，
 * 用的就是游戏里那三种颜色。纯手写 PNG 编码，不引依赖。
 *
 *   node tools/make-icon.mjs
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SIZE = 512;
const RADIUS = 96;

/** 游戏里用的颜色：青（点按）、黄（拖曳）、粉（滑动） */
const NOTES = [
  { color: [10, 195, 255], x: 96, y: 196, w: 150 },
  { color: [240, 237, 105], x: 216, y: 246, w: 170 },
  { color: [254, 67, 101], x: 130, y: 296, w: 130 },
];

const pixels = new Uint8Array(SIZE * SIZE * 4);

const distanceToRoundedRect = (x, y) => {
  // 到圆角矩形边界的距离：>0 在外，<=0 在内
  const half = SIZE / 2;
  const dx = Math.abs(x - half) - (half - RADIUS);
  const dy = Math.abs(y - half) - (half - RADIUS);
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  return outside + Math.min(Math.max(dx, dy), 0) - RADIUS;
};

const set = (x, y, [r, g, b], alpha = 1) => {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
  const feather = distanceToRoundedRect(x + 0.5, y + 0.5);
  // 边缘 1 像素做个羽化，不然圆角会有锯齿
  const mask = Math.min(1, Math.max(0, -feather));
  const i = (y * SIZE + x) * 4;
  const a = mask * alpha;
  // 直接覆盖（图标里的元素都不透明，除了圆角羽化）
  pixels[i] = Math.round(r * a + pixels[i] * (1 - a));
  pixels[i + 1] = Math.round(g * a + pixels[i + 1] * (1 - a));
  pixels[i + 2] = Math.round(b * a + pixels[i + 2] * (1 - a));
  pixels[i + 3] = Math.max(pixels[i + 3], Math.round(255 * a));
};

const fillRect = (x0, y0, w, h, color) => {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) set(x, y, color);
};

// 底：从 #0b0d12 到 #182031 的竖向渐变
for (let y = 0; y < SIZE; y++) {
  const t = y / (SIZE - 1);
  const color = [
    Math.round(11 + (24 - 11) * t),
    Math.round(13 + (32 - 13) * t),
    Math.round(18 + (49 - 18) * t),
  ];
  for (let x = 0; x < SIZE; x++) set(x, y, color);
}

// 音符条：先画一条稍亮的描边，再填色，做出「白色外框 + 中间色带」的感觉
for (const note of NOTES) {
  fillRect(note.x - 5, note.y - 5, note.w + 10, 38, [232, 240, 252]);
  fillRect(note.x, note.y, note.w, 28, note.color);
}

// 判定线
fillRect(56, 372, SIZE - 112, 8, [236, 244, 255]);

// —————————————— 手写 PNG 编码 ——————————————

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // 每通道 8 位
ihdr[9] = 6; // RGBA
// 10~12：压缩/滤波/交错方式，都是 0

// 每行前面加一个滤波类型字节（0 = 不用滤波）
const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0;
  Buffer.from(pixels.buffer, y * SIZE * 4, SIZE * 4).copy(raw, y * (SIZE * 4 + 1) + 1);
}

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'electron', 'icon.png');
writeFileSync(out, png);
console.log(`已生成 ${out}（${SIZE}×${SIZE}，${(png.length / 1024).toFixed(1)} KB）`);
