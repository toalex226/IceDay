/* IceDay 后端 · services/media.js
 * 媒体服务：/media 原图（阅读降采样）与 /thumb 缩略图、系统文件选择对话框。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const store = require('../store');
const { normalizePath, isImage } = require('../util');
const { sameWork } = require('../work-identity');
const { thumbPath, dropThumb } = require('../thumbs');
const readerPages = require('../reader-pages');
const { isAllowed } = require('../media-roots');
const { healStaleCover } = require('../bundle-cover');
const { publicComic, coverFingerprint } = require('./read-models');
const { fileUrl } = require('./file-url');
const { effectiveCoverOf } = require('../recycle-path');

function previewEntry(e, batchConflict) {
  const conflict = batchConflict || store.comics.find(c => !c.lost && (c.id === e.id || sameWork(e, c)));
  return {
    id: e.id, title: e.title, code: e.code, folderName: e.folderName,
    pageCount: e.pageCount, coverUrl: fileUrl(e.cover), bracketTags: e.bracketTags,
    conflict: conflict ? { id: conflict.id, title: conflict.title, folderName: conflict.folderName, inBatch: !!batchConflict } : null
  };
}

/* ---------------- 媒体服务与文件选择 ---------------- */
/** 使用 Electron 的系统原生文件/文件夹选择对话框（仅在桌面客户端中可用）。 */
async function pickDialog(kind) {
  let el;
  try { el = require('electron'); } catch (_) { return { error: '系统文件夹选择器仅在桌面客户端可用' }; }
  if (!el.dialog) return { error: '系统文件夹选择器仅在桌面客户端可用' };
  const opts = kind === 'folder'
    ? { title: '选择本地书库文件夹', buttonLabel: '选择文件夹', properties: ['openDirectory'] }
    : kind === 'image'
      ? {
          title: '选择软件背景图片', buttonLabel: '用作背景', properties: ['openFile'],
          filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'] }, { name: '所有文件', extensions: ['*'] }]
        }
      : {
          title: '打开本地文件', buttonLabel: '打开', properties: ['openFile'],
          filters: [{ name: '漫画文件', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'cbz', 'cbr', 'cb7', 'epub', 'zip'] }, { name: '所有文件', extensions: ['*'] }]
        };
  const win = el.BrowserWindow?.getAllWindows?.()[0];
  const r = win ? await el.dialog.showOpenDialog(win, opts) : await el.dialog.showOpenDialog(opts);
  if (r.canceled || !r.filePaths?.length) return { canceled: true, path: '' };
  return { canceled: false, path: r.filePaths[0], dir: path.dirname(r.filePaths[0]) };
}

const MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif', '.jfif': 'image/jpeg'
};

function serveMedia(res, u, req) {
  const abs = normalizePath(u.searchParams.get('p') || '');
  let srcStat;
  try { if (!abs || !isImage(abs) || !isAllowed(abs)) throw 0; srcStat = fs.statSync(abs); if (!srcStat.isFile()) throw 0; }
  catch (_) { res.writeHead(404); return res.end('Not found'); }
  // 阅读器请求（read=1）：巨型图片走降采样缓存（内置内存 LRU 免重复读图头）；普通请求返回原图。
  let file = abs, stat = srcStat;
  let type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
  if (u.searchParams.get('read') === '1') {
    try {
      const alt = readerPages.readerPageVariant(abs, store.settings.readerPageQuality);
      if (alt) { file = alt; type = 'image/jpeg'; stat = fs.statSync(alt); }
    } catch (_) { file = abs; stat = srcStat; }
  }
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  // 带 v 指纹且与源文件一致时允许长期强缓存（0ms 命中）；无 v 仍走 no-cache + ETag 保证替换立刻生效。
  const v = thumbVersionOf(u);
  const srcVer = Math.round(srcStat.mtimeMs).toString(36) + '-' + srcStat.size.toString(36);
  const headers = { 'Content-Type': type, 'Cache-Control': (v && v === srcVer) ? 'public, max-age=31536000, immutable' : 'no-cache', 'ETag': etag };
  if (req && req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
  headers['Content-Length'] = stat.size;
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
}

/** 缩略图 v 指纹白名单：与 publicComic 的 coverFingerprint 形态一致（36 进制 mtime-size），防超长/非法参数。 */
function thumbVersionOf(u) {
  const v = String(u.searchParams.get('v') || '');
  return /^[a-z0-9-]{1,64}$/i.test(v) ? v : '';
}

/** 缩略图缓存文件头校验：必须是以 RIFF....WEBP 开头的非空 WebP，损坏缓存不能进强缓存。 */
function isWebpFile(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(12);
    const n = fs.readSync(fd, head, 0, 12, 0);
    fs.closeSync(fd);
    return n === 12
      && head.toString('ascii', 0, 4) === 'RIFF'
      && head.toString('ascii', 8, 12) === 'WEBP';
  } catch (_) { return false; }
}

/** 缩略图：封面就是目录第一页图片；已有健康缩略图缓存直接复用（不再按 meta 路径/大小/时间判过期，
 *  避免目录改名后把旧缓存一律判失效而回退大图）；没有缓存或缓存损坏则回退当前封面原图，由前端回填。 */
function serveThumb(res, u, req) {
  const id = String(u.searchParams.get('id') || '');
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) { res.writeHead(404); return res.end('Not found'); }
  let c = store.comic(id);
  // 即使缩略图缓存文件还在，也必须先校验源封面：
  // 用户删掉/替换本地封面页后，缓存不失效就会一直显示旧图。
  healStaleCover(c);
  // 回收站条目的封面已随文件夹移到 delete/，统一用 effectiveCoverOf 取当前有效封面。
  const cover = c ? effectiveCoverOf(c) : '';
  const src = (c && cover && fs.existsSync(cover) && isImage(cover) && isAllowed(cover)) ? cover : '';
  const fp = thumbPath(id);
  if (!src) {
    // 当前封面文件已不存在（且目录里找不到替代图）：旧缩略图作废，不再显示已删掉的那张。
    dropThumb(id);
    res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end('Not found');
  }
  let file, type, fromThumb = false, cacheBroken = false;
  if (fs.existsSync(fp)) {
    let usable = false;
    try {
      // 只排除 0 字节/非 WebP 的损坏缓存；健康缓存一律直接当封面用。
      const healthy = fs.statSync(fp).size > 0 && isWebpFile(fp);
      if (healthy) usable = true;
      else cacheBroken = true;
    } catch (_) { cacheBroken = true; }
    if (usable) { file = fp; type = 'image/webp'; fromThumb = true; }
    else {
      // 缓存损坏：丢弃后本次走原图回退，不进强缓存。
      try { fs.unlinkSync(fp); } catch (_) {}
    }
  }
  if (!file) { file = src; type = MIME[path.extname(src).toLowerCase()] || 'application/octet-stream'; }
  let stat;
  try { stat = fs.statSync(file); } catch (_) { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end('Not found'); }
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  // 只有「命中新鲜缩略图缓存 + URL 带合法 v 且与当前封面指纹一致」才允许长期强缓存：
  // 封面变化 → 指纹变化 → URL 变化，旧 URL 不会命中新内容；无 v / 非法 v / 回退原图一律 no-cache 协商，
  // 发现 0 字节/损坏缓存本次回退用 no-store。
  const v = thumbVersionOf(u);
  const immutable = fromThumb && !!v && coverFingerprint(src) === v;
  const headers = {
    'Content-Type': type,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : (cacheBroken ? 'no-store' : 'no-cache'),
    'ETag': etag
  };
  if (req && req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
  headers['Content-Length'] = stat.size;
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
}

module.exports = {
  previewEntry, pickDialog, MIME, serveMedia, thumbVersionOf, isWebpFile, serveThumb
};
