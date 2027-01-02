'use strict';

/*
 * 阅读器大图降采样缓存。
 *
 * 有些作品的单页是 4000×3000 甚至 7500×10000 的巨型 PNG（单张 60MB，解码后占 300MB 内存），
 * 浏览器每翻一页都要下载、解码整张原图，直接造成翻页卡顿、内存飙升。
 *
 * 这里在阅读器请求页面时（/media?p=...&read=1）检查原图尺寸：
 * - 长边不超过当前档位上限：直接返回原图，不做任何处理；
 * - 超过上限：用 Electron 主进程的 nativeImage 缩到上限内、转成 JPEG 缓存到
 *   data/page-cache/<sha1(路径)>.jpg，之后同一页秒开。缓存以源文件路径+大小+修改时间校验，
 *   换图/删图后自动重建；用户可随时在设置里清空。
 *
 * 原文件永远不被修改。纯 Node（浏览器模式）没有 nativeImage 时自动退回原图。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CACHE_DIR = path.join(require('./root').APP_ROOT, 'data', 'page-cache');
const VARIANT_MEM_MAX = 1200;
const variantMem = new Map(); // mode|key -> { size, mtimeMs, dst }（免重复读图头与 .meta）
function rememberVariant(mk, size, mtimeMs, dst) {
  variantMem.delete(mk); variantMem.set(mk, { size, mtimeMs, dst });
  if (variantMem.size > VARIANT_MEM_MAX) variantMem.delete(variantMem.keys().next().value);
}

// 阅读画质档位：maxEdge = 缩放后的长边上限（像素），quality = JPEG 质量。
const QUALITY_MODES = {
  auto: { maxEdge: 3000, quality: 88, label: '自动（推荐）' },
  high: { maxEdge: 4000, quality: 92, label: '极致清晰' },
  original: null
};

function modeOf(setting) {
  return Object.prototype.hasOwnProperty.call(QUALITY_MODES, String(setting || '')) ? String(setting) : 'auto';
}

let nativeImage;
let nativeImageLoaded = false;
function getNativeImage() {
  if (nativeImageLoaded) return nativeImage;
  nativeImageLoaded = true;
  try {
    const e = require('electron');
    if (e && e.nativeImage && typeof e.nativeImage.createFromPath === 'function') nativeImage = e.nativeImage;
  } catch (_) { /* 纯 node / 浏览器模式：不支持生成，退回原图 */ }
  return nativeImage;
}

function ensureDir() { try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch (_) {} }

function keyOf(abs) {
  const norm = process.platform === 'win32' ? path.resolve(abs).toLowerCase() : path.resolve(abs);
  return crypto.createHash('sha1').update(norm).digest('hex');
}
function cachePath(abs) { return path.join(CACHE_DIR, keyOf(abs) + '.jpg'); }
function metaPath(abs) { return path.join(CACHE_DIR, keyOf(abs) + '.meta'); }

/**
 * 只读图片头部得到宽高，不解码整张图（解码一张 7500×10000 的 PNG 要几百毫秒、几百 MB 内存）。
 * 支持 PNG / JPEG / WebP / GIF / BMP；读不出时返回 null，调用方回退原图。
 */
function imageSize(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(64);
    const n = fs.readSync(fd, head, 0, 64, 0);
    if (n >= 24 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
      return { w: head.readUInt32BE(16), h: head.readUInt32BE(20) };
    }
    if (n >= 10 && head.toString('ascii', 0, 3) === 'GIF') {
      return { w: head.readUInt16LE(6), h: head.readUInt16LE(8) };
    }
    if (n >= 26 && head[0] === 0x42 && head[1] === 0x4d) {
      return { w: Math.abs(head.readInt32LE(18)), h: Math.abs(head.readInt32LE(22)) };
    }
    if (n >= 30 && head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP') {
      const kind = head.toString('ascii', 12, 16);
      if (kind === 'VP8 ') {
        return { w: head.readUInt16LE(26) & 0x3fff, h: head.readUInt16LE(28) & 0x3fff };
      }
      if (kind === 'VP8L') {
        const bits = head.readUInt32LE(21);
        return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
      }
      if (kind === 'VP8X') {
        const w = head[24] | (head[25] << 8) | (head[26] << 16);
        const h = head[27] | (head[28] << 8) | (head[29] << 16);
        return { w: w + 1, h: h + 1 };
      }
    }
    if (n >= 4 && head[0] === 0xff && head[1] === 0xd8) {
      // JPEG：顺序扫描 SOF 段。EXIF 可能很长，按 512KB 分块续读。
      let buf = head, off = 2;
      const CHUNK = 512 * 1024, LIMIT = 8 * 1024 * 1024;
      let total = n;
      while (true) {
        while (off + 9 <= buf.length) {
          if (buf[off] !== 0xff) { off++; continue; }
          const marker = buf[off + 1];
          if (marker === 0xd8 || marker === 0xff) { off++; continue; }
          if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { off += 2; continue; }
          const len = buf.readUInt16BE(off + 2);
          const isSOF = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
            || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
          if (isSOF) return { w: buf.readUInt16BE(off + 7), h: buf.readUInt16BE(off + 5) };
          if (marker === 0xda || marker === 0xd9) return null; // 进入扫描数据还没找到 SOF
          off += 2 + len;
        }
        if (total >= LIMIT) return null;
        const more = Buffer.alloc(CHUNK);
        const k = fs.readSync(fd, more, 0, CHUNK, total);
        if (!k) return null;
        buf = Buffer.concat([buf, more.subarray(0, k)]);
        total += k;
      }
    }
  } catch (_) { /* 损坏/不支持的文件 */ } finally {
    try { if (fd !== undefined) fs.closeSync(fd); } catch (_) {}
  }
  return null;
}

function readMeta(abs) {
  try { return JSON.parse(fs.readFileSync(metaPath(abs), 'utf8')); } catch (_) { return null; }
}

/** 缓存是否仍对应这一份源文件 + 当前档位。 */
function fresh(abs, st, cfg) {
  try {
    if (!fs.existsSync(cachePath(abs))) return false;
    const m = readMeta(abs);
    if (!m) return false;
    return path.resolve(m.src) === path.resolve(abs)
      && m.size === st.size
      && Math.round(m.mtimeMs) === Math.round(st.mtimeMs)
      && m.maxEdge === cfg.maxEdge && m.quality === cfg.quality;
  } catch (_) { return false; }
}

function readerPageVariant(abs, setting) {
  const mode = modeOf(setting), cfg = QUALITY_MODES[mode];
  if (!cfg) return null;
  let st; try { st = fs.statSync(abs); } catch (_) { return null; }
  const mtimeMs = Math.round(st.mtimeMs), mk = mode + '|' + keyOf(abs);
  const hit = variantMem.get(mk);
  if (hit && hit.size === st.size && hit.mtimeMs === mtimeMs && (hit.dst === null || fs.existsSync(hit.dst))) {
    variantMem.delete(mk); variantMem.set(mk, hit); return hit.dst;
  }
  const dims = imageSize(abs);
  if (!dims || !dims.w || !dims.h) return null;
  const longEdge = Math.max(dims.w, dims.h);
  if (longEdge <= cfg.maxEdge) { rememberVariant(mk, st.size, mtimeMs, null); return null; }
  if (fresh(abs, st, cfg)) { const dst = cachePath(abs); rememberVariant(mk, st.size, mtimeMs, dst); return dst; }
  const ni = getNativeImage();
  if (!ni) return null;
  try {
    const img = ni.createFromPath(abs);
    if (!img || (typeof img.isEmpty === 'function' && img.isEmpty())) return null;
    const ratio = cfg.maxEdge / longEdge;
    const w = Math.max(1, Math.round(dims.w * ratio)), h = Math.max(1, Math.round(dims.h * ratio));
    const buf = img.resize({ width: w, height: h, quality: 'best' }).toJPEG?.(cfg.quality);
    if (!buf || !buf.length) return null;
    ensureDir();
    const dst = cachePath(abs), tmp = dst + '.tmp.' + process.pid;
    fs.writeFileSync(tmp, buf); fs.renameSync(tmp, dst);
    const mtmp = metaPath(abs) + '.tmp.' + process.pid;
    fs.writeFileSync(mtmp, JSON.stringify({ src: path.resolve(abs), size: st.size, mtimeMs, w, h, maxEdge: cfg.maxEdge, quality: cfg.quality, createdAt: new Date().toISOString() }));
    fs.renameSync(mtmp, metaPath(abs));
    rememberVariant(mk, st.size, mtimeMs, dst);
    return dst;
  } catch (_) { return null; }
}

/** 阅读缓存占用统计：{ dir, count, bytes }。 */
function cacheStats() {
  let count = 0, bytes = 0;
  try {
    for (const name of fs.readdirSync(CACHE_DIR)) {
      if (!/\.(jpg|meta)$/.test(name)) continue;
      if (name.endsWith('.jpg')) count++;
      try { bytes += fs.statSync(path.join(CACHE_DIR, name)).size; } catch (_) {}
    }
  } catch (_) {}
  return { dir: CACHE_DIR, count, bytes };
}

/** 清空阅读缓存（只删 data/page-cache 下自己的 jpg/meta）。 */
function clearCache() {
  variantMem.clear(); let removed = 0;
  try {
    for (const name of fs.readdirSync(CACHE_DIR)) {
      if (!/\.(jpg|meta)$/.test(name)) continue;
      try { fs.unlinkSync(path.join(CACHE_DIR, name)); removed++; } catch (_) {}
    }
  } catch (_) {}
  return removed;
}

/** 缓存是否不再对应当前源文件：meta 缺失/损坏，或源文件被删除、大小或修改时间变化。
 *  与 fresh() 共用同一份 meta 字段口径；这里不限制档位（换档产生的其它档位缓存不算垃圾）。 */
function keyStale(key) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, key + '.meta'), 'utf8'));
    if (!m || !m.src) return true;
    const st = fs.statSync(m.src);
    return st.size !== m.size || Math.round(st.mtimeMs) !== Math.round(m.mtimeMs);
  } catch (_) { return true; }
}
function staleKeys() {
  let names = [];
  try { names = fs.readdirSync(CACHE_DIR); } catch (_) { return []; }
  const keys = new Set();
  for (const n of names) {
    if (n.endsWith('.jpg')) keys.add(n.slice(0, -4));
    else if (n.endsWith('.meta')) keys.add(n.slice(0, -5));
  }
  return [...keys].filter(keyStale);
}
/** 失效页面缓存统计：源文件已删除/改名的页按 jpg 张数计，bytes 含 jpg 与对应 meta。 */
function staleStats() {
  let count = 0, bytes = 0;
  for (const key of staleKeys()) {
    const jpg = path.join(CACHE_DIR, key + '.jpg');
    const meta = path.join(CACHE_DIR, key + '.meta');
    try { if (fs.existsSync(jpg)) { count++; bytes += fs.statSync(jpg).size; } } catch (_) {}
    try { bytes += fs.statSync(meta).size; } catch (_) {}
  }
  return { count, bytes };
}

/** 清理失效页面缓存（jpg + meta），返回删掉的文件数。 */
function clearStale() {
  variantMem.clear(); let removed = 0;
  for (const key of staleKeys()) {
    for (const suffix of ['.jpg', '.meta']) {
      try {
        const fp = path.join(CACHE_DIR, key + suffix);
        if (fs.existsSync(fp)) { fs.unlinkSync(fp); removed++; }
      } catch (_) {}
    }
  }
  return removed;
}

module.exports = { QUALITY_MODES, modeOf, imageSize, readerPageVariant, cacheStats, clearCache, staleStats, clearStale, CACHE_DIR };
