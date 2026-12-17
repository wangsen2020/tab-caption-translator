import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function renderIconPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const half = size / 2;
  const rCorner = size * 0.22;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4;
      const dx = Math.max(0, Math.abs(x - half + 0.5) - (half - rCorner));
      const dy = Math.max(0, Math.abs(y - half + 0.5) - (half - rCorner));
      const inBox = dx * dx + dy * dy <= rCorner * rCorner;
      if (!inBox) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      const t = (x + y) / (2 * size);
      let r = Math.round(13 + 18 * t);
      let g = Math.round(118 + 68 * t);
      let b = Math.round(140 + 100 * t);

      // Draw symmetric stylized sound bars + subtitle baseline
      const nx = x / size;
      const ny = y / size;
      const bars = [
        [0.24, 0.34, 0.58],
        [0.37, 0.24, 0.64],
        [0.50, 0.18, 0.64],
        [0.63, 0.26, 0.64],
        [0.76, 0.34, 0.58]
      ];
      let isGlyph = false;
      for (const [cx, yMin, yMax] of bars) {
        if (Math.abs(nx - cx) <= 0.036 && ny >= yMin && ny <= yMax) {
          isGlyph = true;
          break;
        }
      }
      // Subtitle bar at bottom
      if (ny >= 0.72 && ny <= 0.80 && nx >= 0.22 && nx <= 0.78) {
        isGlyph = true;
      }

      if (isGlyph) {
        r = 248;
        g = 250;
        b = 252;
      }

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  const idat = zlib.deflateSync(raw);

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

export function ensureIcons(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  for (const s of [16, 48, 128]) {
    fs.writeFileSync(path.join(outDir, `icon${s}.png`), renderIconPng(s));
  }
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  ensureIcons(path.resolve('assets/icons'));
}
