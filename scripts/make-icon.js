'use strict';
/**
 * 生成 build/app.ico —— 运行时合成，不依赖任何图片资源
 * 设计：深色圆角方块 + 居中的绿色圆点（16px 下仍可辨识）
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE_LIST = [16, 24, 32, 48, 64, 128, 256];
const BG = [31, 35, 40];
const FG = [30, 123, 69];

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function inRoundRect(x, y, size, radiusRatio) {
  const hw = size / 2;
  const r = size * radiusRatio;
  const dx = Math.abs(x);
  const dy = Math.abs(y);
  if (dx > hw || dy > hw) return false;
  if (dx <= hw - r || dy <= hw - r) return true;
  const cx = hw - r;
  const cy = hw - r;
  return (dx - cx) * (dx - cx) + (dy - cy) * (dy - cy) <= r * r;
}

function renderPng(size) {
  const SS = 4;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const dotR = size * 0.26;

  let p = 0;
  for (let y = 0; y < size; y++) {
    raw[p++] = 0;
    for (let x = 0; x < size; x++) {
      let inside = 0;
      let dot = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS - size / 2;
          const py = y + (sy + 0.5) / SS - size / 2;
          if (inRoundRect(px, py, size, 0.22)) {
            inside++;
            if (px * px + py * py <= dotR * dotR) dot++;
          }
        }
      }
      const total = SS * SS;
      const a = Math.round((inside / total) * 255);
      const mix = inside ? dot / inside : 0;
      raw[p++] = Math.round(BG[0] * (1 - mix) + FG[0] * mix);
      raw[p++] = Math.round(BG[1] * (1 - mix) + FG[1] * mix);
      raw[p++] = Math.round(BG[2] * (1 - mix) + FG[2] * mix);
      raw[p++] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIco(sizes) {
  const images = sizes.map(s => ({ size: s, data: renderPng(s) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  let offset = 6 + images.length * 16;
  const dir = Buffer.alloc(images.length * 16);
  images.forEach((img, i) => {
    const o = i * 16;
    dir[o] = img.size >= 256 ? 0 : img.size;
    dir[o + 1] = img.size >= 256 ? 0 : img.size;
    dir[o + 2] = 0;
    dir[o + 3] = 0;
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(img.data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += img.data.length;
  });

  return Buffer.concat([header, dir, ...images.map(i => i.data)]);
}

const outDir = path.join(__dirname, '..', 'build');
fs.mkdirSync(outDir, { recursive: true });
const icoPath = path.join(outDir, 'app.ico');
fs.writeFileSync(icoPath, buildIco(SIZE_LIST));
fs.writeFileSync(path.join(outDir, 'icon-256.png'), renderPng(256));
console.log('图标已生成:', icoPath, '大小', fs.statSync(icoPath).size, 'bytes');
