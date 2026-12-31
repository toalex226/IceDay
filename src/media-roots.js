/* IceDay 后端 · media-roots.js（叶子模块）
 * 媒体访问白名单：书库根目录 + 预览根目录 + 已登记作品路径（按数据版本重建缓存）。
 */
'use strict';
const path = require('path');
const store = require('./store');
const { inRecycleDir } = require('./recycle-path');

const previewRoots = new Set();
let allowCache = { rev: -1, previewSize: -1, roots: [] };
function allowedRoots() {
  const previewSize = previewRoots.size;
  if (allowCache.rev === store.revision && allowCache.previewSize === previewSize) return allowCache.roots;
  const base = [];
  for (const f of store.folders) if (f.path) base.push(f.path.toLowerCase());
  for (const r of previewRoots) base.push(String(r).toLowerCase());
  const under = (p, r) => p === r || p.startsWith(r + path.sep) || p.startsWith(r + '/');
  const set = new Set(base);
  // 个别作品可能由「打开文件」直接加入、不在书库根下，单独补上（绝大多数都命中 base，跳过）
  // 回收站条目（文件夹在 delete/ 下）单独放行其 recycledPath：只认 delete/ 直属目录，绝不把整个回收站开成白名单。
  for (const c of store.comics) {
    if (c.lost && c.recycledPath && inRecycleDir(c.recycledPath)) { set.add(c.recycledPath.toLowerCase()); continue; }
    if (!c.path) continue;
    const p = c.path.toLowerCase();
    if (!base.some(r => under(p, r))) set.add(p);
  }
  const roots = [...set];
  allowCache = { rev: store.revision, previewSize, roots };
  return roots;
}
function isAllowed(abs) {
  const lower = abs.toLowerCase();
  return allowedRoots().some(r => lower === r || lower.startsWith(r + path.sep) || lower.startsWith(r + '/'));
}

module.exports = { previewRoots, allowCache, allowedRoots, isAllowed };
