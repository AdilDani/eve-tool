// Generates assets/icon.png (256x256) for the installer and the window: a
// ringed planet, drawn as raw pixels so the project needs no image library.
// Run with `node tools/make-icon.js`; `npm run build` does it first.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 256;
const px = Buffer.alloc(SIZE * SIZE * 4);

function blend(x, y, [r, g, b], a) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE || a <= 0) return;
  const i = (y * SIZE + x) * 4;
  const da = px[i + 3] / 255;
  const oa = a + da * (1 - a);
  for (const [k, c] of [[0, r], [1, g], [2, b]]) px[i + k] = Math.round((c * a + px[i + k] * da * (1 - a)) / (oa || 1));
  px[i + 3] = Math.round(oa * 255);
}

const cx = SIZE / 2;
const cy = SIZE / 2;
// Background: rounded square, deep space blue.
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const r = 44;
    const dx = Math.max(r - x, x - (SIZE - 1 - r), 0);
    const dy = Math.max(r - y, y - (SIZE - 1 - r), 0);
    const d = Math.sqrt(dx * dx + dy * dy);
    blend(x, y, [12, 16, 21], Math.min(1, Math.max(0, r - d + 0.5)));
  }
}
// Ring behind and in front of the planet: an ellipse tilted by -20 degrees.
const tilt = (-20 * Math.PI) / 180;
function ring(front) {
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const u = dx * Math.cos(tilt) + dy * Math.sin(tilt);
      const v = -dx * Math.sin(tilt) + dy * Math.cos(tilt);
      const e = Math.sqrt((u / 108) ** 2 + (v / 30) ** 2);
      const a = Math.max(0, 1 - Math.abs(e - 1) * 7);
      if (a > 0 && (v > 0) === front) blend(x, y, [224, 170, 82], a);
    }
  }
}
ring(false);
// Planet: shaded sphere.
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const dx = (x - cx) / 62;
    const dy = (y - cy) / 62;
    const d2 = dx * dx + dy * dy;
    if (d2 > 1.02) continue;
    const z = Math.sqrt(Math.max(0, 1 - d2));
    const light = Math.max(0.18, -0.55 * dx - 0.6 * dy + 0.58 * z);
    const edge = Math.min(1, Math.max(0, (1.02 - d2) * 25));
    blend(x, y, [Math.round(60 * light + 20), Math.round(150 * light + 30), Math.round(230 * light + 25)], edge);
  }
}
ring(true);

// PNG: one IDAT, filter byte 0 per row.
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8;
ihdr[9] = 6;
const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
for (let y = 0; y < SIZE; y++) px.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
const out = path.join(__dirname, '..', 'assets', 'icon.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png);
console.log(`Wrote ${out}`);
