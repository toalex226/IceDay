'use strict';

/*
 * 封面缩略图缓存：176px 宽 WebP，存 data/thumbs/<id>.webp。
 * 生成在渲染进程完成（封面解码后画布导出 WebP，POST /api/thumb 回填），主进程不做同步图片解码。
 * 源封面指纹（路径 + 大小 + 修改时间）合并存在 data/thumbs/index.json，
 * 不再为每张图建一个 .meta 小文件（3389 个 4KB 簇的碎片开销比内容本身大二十倍）。
 */
const fs = require('fs');
const path = require('path');

const THUMBS_DIR = path.join(require('./root').APP_ROOT, 'data', 'thumbs');
const THUMB_WIDTH = 176;
const INDEX_FILE = path.join(THUMBS_DIR, 'index.json');

/** 作品 id 是安全 hex，仍做一次白名单过滤避免路径穿越。 */
function safeId(id) { return String(id).replace(/[^a-zA-Z0-9_-]/g, '_'); }
function thumbPath(id) { return path.join(THUMBS_DIR, safeId(id) + '.webp'); }
/** 旧版 JPEG 缓存与 .meta 路径：仅用于清理/作废时一并扫掉，不再写入。 */
function legacyThumbPath(id) { return path.join(THUMBS_DIR, safeId(id) + '.jpg'); }
function legacyMetaPath(id) { return path.join(THUMBS_DIR, safeId(id) + '.meta'); }

let indexCache = null;
let indexDirty = false;
let indexTimer = null;

function loadIndex() {
  if (indexCache) return indexCache;
  try {
    const raw = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
    indexCache = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  } catch (_) { indexCache = {}; }
  return indexCache;
}
/** 把内存索引原子写盘（先写 .tmp 再 rename）；失败只影响下次指纹校验，不影响封面显示。 */
function flushIndex() {
  if (indexTimer) { clearTimeout(indexTimer); indexTimer = null; }
  if (!indexDirty || !indexCache) return;
  indexDirty = false;
  try {
    fs.mkdirSync(THUMBS_DIR, { recursive: true });
    const tmp = INDEX_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(indexCache));
    fs.renameSync(tmp, INDEX_FILE);
  } catch (_) { /* 写索引失败只会让后续按旧指纹重建 */ }
}
function saveIndexSoon() {
  indexDirty = true;
  if (indexTimer) return;
  indexTimer = setTimeout(() => { indexTimer = null; flushIndex(); }, 250);
  if (indexTimer.unref) indexTimer.unref();
}
process.on('exit', () => { try { flushIndex(); } catch (_) {} });

function readThumbMeta(id) {
  const idx = loadIndex();
  return idx[safeId(id)] || null;
}
function writeThumbMeta(id, src) {
  try {
    const st = fs.statSync(src);
    const idx = loadIndex();
    idx[safeId(id)] = { src: path.resolve(src), size: st.size, mtimeMs: Math.round(st.mtimeMs) };
    saveIndexSoon();
  } catch (_) { /* 写指纹失败只影响下次校验，不影响封面显示 */ }
}

/** 缩略图缓存是否仍对应当前源封面：同路径或换盘/搬库后「作品目录名/文件名 + 大小 + 修改时间」一致即复用免重建。 */
function thumbFresh(id, src) {
  let sp;
  try { fs.statSync(thumbPath(id)); sp = fs.statSync(src); } catch (_) { return false; }
  const meta = readThumbMeta(id);
  if (!meta || !meta.src || sp.size !== meta.size || Math.round(sp.mtimeMs) !== meta.mtimeMs) return false;
  if (path.resolve(meta.src) === path.resolve(src)) return true;
  const tail = p => path.basename(path.dirname(p)).toLowerCase() + '/' + path.basename(p).toLowerCase();
  return tail(meta.src) === tail(src);
}

function hasThumb(id) {
  if (!id) return false;
  try { return fs.existsSync(thumbPath(id)); } catch (_) { return false; }
}

/** 作废作品（或合集）的缩略图缓存：删掉 .webp 与旧版 .jpg/.meta，并清掉索引记录。
 *  封面换成另一页后，/thumb 只判缓存文件存在就会继续返回旧图，所以换封面时必须调用这里。 */
function dropThumb(id) {
  if (!id) return false;
  let removed = false;
  for (const file of [thumbPath(id), legacyThumbPath(id), legacyMetaPath(id)]) {
    try { if (fs.existsSync(file)) { fs.unlinkSync(file); removed = true; } } catch (_) {}
  }
  const idx = loadIndex();
  const key = safeId(id);
  if (Object.hasOwn(idx, key)) {
    delete idx[key];
    saveIndexSoon();
    removed = true;
  }
  return removed;
}

/** 列表封面地址：已有缩略图则走 /thumb，否则回退原图。 */
function thumbUrl(id) {
  return hasThumb(id) ? '/thumb?id=' + encodeURIComponent(id) : '';
}

/** 缩略图缓存占用统计：{ dir, count, bytes }。count 只数 webp，bytes 含同目录索引与遗留旧缓存。 */
function cacheStats() {
  let count = 0, bytes = 0;
  try {
    for (const name of fs.readdirSync(THUMBS_DIR)) {
      if (!/\.(webp|jpg|meta|json)$/.test(name)) continue;
      if (name.endsWith('.webp')) count++;
      try { bytes += fs.statSync(path.join(THUMBS_DIR, name)).size; } catch (_) {}
    }
  } catch (_) {}
  return { dir: THUMBS_DIR, count, bytes };
}

/** 清空缩略图缓存（只删 data/thumbs 下自己的 webp/jpg/meta/index.json，写入中的 .tmp 与其他文件保留）
 *  并重置内存索引。返回实际删除文件数。 */
function clearCache() {
  let removed = 0;
  try {
    for (const name of fs.readdirSync(THUMBS_DIR)) {
      if (!/\.(webp|jpg|meta|json)$/.test(name)) continue;
      try { fs.unlinkSync(path.join(THUMBS_DIR, name)); removed++; } catch (_) {}
    }
  } catch (_) {}
  if (indexTimer) { clearTimeout(indexTimer); indexTimer = null; }
  indexCache = {};
  indexDirty = false;
  return removed;
}

/** 失效缩略图统计：works 列表里已不存在的作品 id 残留的 webp/jpg/meta（按 safeId 比对）。
 *  bytes 含这些残留的 .meta 文件；index.json 单独由 clearOrphans 清理键。 */
function orphanStats(validIds) {
  const valid = new Set();
  for (const id of (validIds || [])) valid.add(safeId(id));
  let count = 0, webp = 0, bytes = 0;
  let names = [];
  try { names = fs.readdirSync(THUMBS_DIR); } catch (_) { return { count: 0, webp: 0, bytes: 0 }; }
  for (const name of names) {
    if (name === 'index.json') continue;
    const m = name.match(/^(.+)\.(webp|jpg|meta)$/);
    if (!m || valid.has(m[1])) continue;
    if (m[2] === 'webp') webp++;
    if (m[2] !== 'meta') count++;
    try { bytes += fs.statSync(path.join(THUMBS_DIR, name)).size; } catch (_) {}
  }
  return { count, webp, bytes };
}

/** 清理失效缩略图文件并同步删除 index.json 中对应键；返回删掉的文件数。 */
function clearOrphans(validIds) {
  const valid = new Set();
  for (const id of (validIds || [])) valid.add(safeId(id));
  let removed = 0;
  const idx = loadIndex();
  let idxChanged = false;
  try {
    for (const name of fs.readdirSync(THUMBS_DIR)) {
      if (name === 'index.json') continue;
      const m = name.match(/^(.+)\.(webp|jpg|meta)$/);
      if (!m || valid.has(m[1])) continue;
      try { fs.unlinkSync(path.join(THUMBS_DIR, name)); removed++; } catch (_) {}
      if (Object.hasOwn(idx, m[1])) { delete idx[m[1]]; idxChanged = true; }
    }
  } catch (_) {}
  for (const k of Object.keys(idx)) {
    if (!valid.has(k)) { delete idx[k]; idxChanged = true; }
  }
  if (idxChanged) { indexDirty = true; flushIndex(); }
  return removed;
}

module.exports = { THUMBS_DIR, THUMB_WIDTH, thumbPath, hasThumb, thumbUrl, thumbFresh, writeThumbMeta, readThumbMeta, dropThumb, cacheStats, clearCache, orphanStats, clearOrphans, flushIndex };
