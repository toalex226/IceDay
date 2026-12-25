'use strict';

/*
 * 封面缩略图：把大尺寸封面（含 webp）缩小成 220px 宽的 jpg 缓存到 data/thumbs/。
 * 列表只加载缩略图，避免同屏近百张大图同时解码造成卡顿。
 * 在 Electron 主进程用 nativeImage 生成；纯 node 环境下优雅降级（不生成，仍用原图）。
 */
const fs = require('fs');
const path = require('path');

const THUMBS_DIR = path.join(__dirname, '..', 'data', 'thumbs');
const THUMB_WIDTH = 220;

let nativeImage = null;
function getNativeImage() {
  if (nativeImage) return nativeImage;
  try {
    const e = require('electron');
    if (e && e.nativeImage && typeof e.nativeImage.createFromPath === 'function') nativeImage = e.nativeImage;
  } catch (_) { /* 纯 node 环境：不支持生成，保持原图 */ }
  return nativeImage;
}

function ensureDir() { try { fs.mkdirSync(THUMBS_DIR, { recursive: true }); } catch (_) {} }

/** 作品 id 是安全 hex，仍做一次白名单过滤避免路径穿越。 */
function thumbPath(id) {
  return path.join(THUMBS_DIR, String(id).replace(/[^a-zA-Z0-9_-]/g, '_') + '.jpg');
}

/** 缩略图对应的源文件指纹（路径 + 大小 + 修改时间），用来判断缓存是否还跟得上封面。 */
function thumbMetaPath(id) {
  return path.join(THUMBS_DIR, String(id).replace(/[^a-zA-Z0-9_-]/g, '_') + '.meta');
}
function readThumbMeta(id) {
  try { return JSON.parse(fs.readFileSync(thumbMetaPath(id), 'utf8')); } catch (_) { return null; }
}
function writeThumbMeta(id, src) {
  try {
    const st = fs.statSync(src);
    ensureDir();
    fs.writeFileSync(thumbMetaPath(id), JSON.stringify({
      src: path.resolve(src), size: st.size, mtimeMs: Math.round(st.mtimeMs)
    }));
  } catch (_) { /* 写 meta 失败只影响下次校验，不影响封面显示 */ }
}
/** 缩略图缓存是否仍对应当前源封面。
 *  用户可能在本地删掉/替换封面页：只看缩略图文件存在会永远返回旧图，
 *  所以这里比对 meta 里的源路径 + 大小 + 修改时间。
 *  没有 meta 的老缓存无法证明还对应这张封面（删了旧封面页后，新第一页的
 *  文件时间可能比旧缩略图还早），一律判失效，等前端按当前封面重新回填。 */
function thumbFresh(id, src) {
  let sp;
  try { fs.statSync(thumbPath(id)); sp = fs.statSync(src); } catch (_) { return false; }
  const meta = readThumbMeta(id);
  if (!meta || !meta.src) return false;
  return path.resolve(meta.src) === path.resolve(src) && sp.size === meta.size && Math.round(sp.mtimeMs) === meta.mtimeMs;
}

function hasThumb(id) {
  if (!id) return false;
  try { return fs.existsSync(thumbPath(id)); } catch (_) { return false; }
}

/** 作废作品（或合集）的缩略图缓存：删掉 .jpg 与对应的 .meta。
 *  封面换成另一页后，/thumb 只判缓存文件存在就会继续返回旧图，所以换封面时必须调用这里。 */
function dropThumb(id) {
  if (!id) return false;
  let removed = false;
  for (const file of [thumbPath(id), thumbMetaPath(id)]) {
    try { if (fs.existsSync(file)) { fs.unlinkSync(file); removed = true; } } catch (_) {}
  }
  return removed;
}

/** 列表封面地址：已有缩略图则走 /thumb，否则回退原图。 */
function thumbUrl(id) {
  return hasThumb(id) ? '/thumb?id=' + encodeURIComponent(id) : '';
}

/** 同步生成单张缩略图（在后台分批任务里调用）。成功返回 true。 */
function makeThumb(comic) {
  if (!comic || !comic.id || !comic.cover || !comic.path) return false;
  const ni = getNativeImage();
  if (!ni) return false;
  const dst = thumbPath(comic.id);
  try {
    if (fs.existsSync(dst) && thumbFresh(comic.id, comic.cover)) return true;
    if (!fs.existsSync(comic.cover)) return false;
    ensureDir();
    const img = ni.createFromPath(comic.cover);
    if (!img || (typeof img.isEmpty === 'function' && img.isEmpty())) return false;
    const small = img.resize({ width: THUMB_WIDTH });
    const buf = typeof small.toJPEG === 'function' ? small.toJPEG(74) : null;
    if (!buf || !buf.length) return false;
    fs.writeFileSync(dst, buf);
    writeThumbMeta(comic.id, comic.cover);
    return true;
  } catch (_) { return false; }
}

/* 后台生成队列：每次事件循环只解码一张，再让出主线程。
 * nativeImage 解码/缩放是同步操作，一次连做 3 张大图会形成明显长任务；
 * 单张穿插既能持续补缓存，也不会把输入、滚动和 API 一起卡住。
 * 浏览到的作品进高优队列插队先生成，其余启动后逐步补齐。 */
const pending = new Map();
const priority = new Map();
let timer = null;

function schedule() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    let next = priority.entries().next();
    if (!next.done) priority.delete(next.value[0]);
    else {
      next = pending.entries().next();
      if (!next.done) pending.delete(next.value[0]);
    }
    if (!next.done) makeThumb(next.value[1]);
    if (priority.size || pending.size) schedule();
  }, 30);
  if (timer.unref) timer.unref();
}

function queueThumbs(comics, urgent = false) {
  const q = urgent ? priority : pending;
  for (const c of comics || []) {
    if (!c || !c.id || !c.cover || hasThumb(c.id)) continue;
    if (urgent) pending.delete(c.id); // 提到高优队列后删掉低优副本，避免同图重复解码
    else if (priority.has(c.id)) continue;
    q.set(c.id, c);
  }
  if (q.size) schedule();
}

/** 缩略图缓存占用统计：{ dir, count, bytes }。count 只数封面 jpg，bytes 含同目录 jpg/meta。 */
function cacheStats() {
  let count = 0, bytes = 0;
  try {
    for (const name of fs.readdirSync(THUMBS_DIR)) {
      if (!/\.(jpg|meta)$/.test(name)) continue;
      if (name.endsWith('.jpg')) count++;
      try { bytes += fs.statSync(path.join(THUMBS_DIR, name)).size; } catch (_) {}
    }
  } catch (_) {}
  return { dir: THUMBS_DIR, count, bytes };
}

/** 清空缩略图缓存（只删 data/thumbs 下自己的 jpg/meta，写入中的 .tmp 与其他文件保留）。返回实际删除文件数。 */
function clearCache() {
  let removed = 0;
  try {
    for (const name of fs.readdirSync(THUMBS_DIR)) {
      if (!/\.(jpg|meta)$/.test(name)) continue;
      try { fs.unlinkSync(path.join(THUMBS_DIR, name)); removed++; } catch (_) {}
    }
  } catch (_) {}
  return removed;
}

module.exports = { THUMBS_DIR, thumbPath, hasThumb, thumbUrl, makeThumb, queueThumbs, thumbFresh, writeThumbMeta, readThumbMeta, dropThumb, cacheStats, clearCache };
