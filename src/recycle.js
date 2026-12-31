'use strict';

/** 应用内回收站：把漫画文件夹移动到项目根目录下的 delete/，
 *  作品记录（评分、书评、标签等）保留，仅标记为「关联漫画已失联」。
 *  回收站视图可还原作品，或彻底清空（删除文件夹 + 移除记录）。 */

const fs = require('fs');
const path = require('path');
const store = require('./store');
const { nowISO, naturalCompare, isAppDir, isUnder } = require('./util');
const { collectPages } = require('./scanner');
const { uniqueDest, moveFolderSync: moveFolder } = require('./fsmove');
const { detachByIds } = require('./bundles');

const APP_ROOT = path.join(__dirname, '..');
const { RECYCLE_DIR } = require('./recycle-path');
const DELETE_DIR = RECYCLE_DIR; // 回收站目录常量唯一权威在 recycle-path.js
const DUP_DIR = path.join(APP_ROOT, 'duplicates');
const FAILED_DIR = path.join(APP_ROOT, 'failed');
/** 程序目录绝不能被移动/删除；回收站、检视库、失败库里的漫画除外。 */
function isReservedAppPath(p) {
  return isAppDir(p) && !isUnder(p, DELETE_DIR) && !isUnder(p, DUP_DIR) && !isUnder(p, FAILED_DIR);
}

function underRoot(src, root) {
  return src.toLowerCase().startsWith(root.toLowerCase() + path.sep);
}
function inRoot(p, root) {
  return p.toLowerCase() === root.toLowerCase() || underRoot(p, root);
}
/** 只允许操作 delete/ 直属条目，避免路径越界。 */
function inDeleteDir(p) {
  return !!p && path.dirname(p).toLowerCase() === DELETE_DIR.toLowerCase();
}

/** 把指定 id 的作品移入回收站。返回 { recycled, dropped, failed, deleteDir, bundles }。
 *  本地文件夹已不存在（书库缺失）时不报错，直接移除软件内记录。
 *  传合集 id：连同合集内全部成员作品一起移入回收站，最后移除合集记录本身（bundles 为被移除合集标题）。 */
function recycleIds(ids) {
  fs.mkdirSync(DELETE_DIR, { recursive: true });
  const roots = store.folders.map(f => f.path);
  const recycled = [], dropped = [], failed = [];
  const changed = [], toDrop = [];
  const bundleIds = [], bundles = [], bundleMembers = new Map();
  let clearedFailed = false;
  // 合集没有自己的磁盘文件夹：删除合集 = 展开为全部成员 id 逐个走成员回收，合集记录最后统一移除。
  const targets = [], seen = new Set();
  for (const raw of ids) {
    const id = String(raw);
    if (seen.has(id)) continue;
    const c = store.comic(id);
    if (c && c.isBundle) {
      seen.add(id);
      bundleIds.push(c.id);
      bundles.push(c.title);
      const mids = Array.isArray(c.bundleIds) ? c.bundleIds.map(String) : [];
      bundleMembers.set(c.id, mids);
      for (const m of mids) {
        if (seen.has(m)) continue;
        seen.add(m);
        targets.push(m);
      }
      continue;
    }
    seen.add(id);
    targets.push(id);
  }
  for (const id of targets) {
    const c = store.comic(String(id));
    if (!c) { failed.push({ id, title: '', error: '记录不存在' }); continue; }
    if (c.lost) continue;
    const src = c.path;
    try {
      if (!src || !fs.existsSync(src) || !fs.statSync(src).isDirectory()) {
        // 文件夹已不存在：没有可移动的内容，直接移除记录（磁盘本就没有文件）
        toDrop.push(c.id); dropped.push(c.title);
        continue;
      }
      if (isReservedAppPath(src)) throw new Error('这是软件程序目录，不能删除');
      if (!roots.some(r => underRoot(src, r))) throw new Error('路径不在已添加的书库内');
      if (underRoot(src, DELETE_DIR)) throw new Error('已在回收站中');
      const dest = uniqueDest(path.join(DELETE_DIR, path.basename(src)));
      moveFolder(src, dest);
      c.recycledPath = dest;
      c.recycledAt = nowISO();
      c.lost = true;
      c.favorite = false;
      delete c.collectionId;
      // 抓取失败件移入回收站后，一并从失败库摘除：否则作品一处挂在两地，
      // 失败库里还会留一张文件夹已移走、封面读不到的空白卡片。
      if (c.inFailed) clearedFailed = true;
      delete c.inFailed; delete c.failedReason; delete c.failedAt;
      delete c.failedOriginalPath; delete c.failedOriginalRoot;
      changed.push(c);
      recycled.push(c.title);
    } catch (e) {
      failed.push({ id: c.id, title: c.title, error: e.message });
    }
  }
  if (changed.length) {
    // 被移入回收站的合集成员从分册里摘掉（记录本身保留，还原时再手动加回合集）。
    store.detachBundleMembers(changed.map(c => c.id));
    store.save();
    // 有失败件被摘除时同步重写失败名单，避免名单文件里残留已进回收站的作品。
    if (clearedFailed) {
      try { require('./failed').writeFailureList(); } catch (_) {}
    }
  }
  if (toDrop.length) store.removeComics(toDrop);
  // 合集记录最后移除：成员已逐部移入回收站（移入失败/已失联的成员随合集摘出 inBundleId，回到书库显示）。
  if (bundleIds.length) store.removeComics(bundleIds);
  // 被删合集的所有成员（含已移入回收站/移入失败/已失联的）都不再指向这份合集：
  // 成员剩 <2 部时合集壳会在 detachBundleMembers 里提前自动解散，所以这里按展开时的成员表再清一次，
  // 复用 bundles.js 的权威实现，不在本模块手写 inBundleId。
  let detached = false;
  for (const [bid, mids] of bundleMembers) if (detachByIds(store, mids, bid)) detached = true;
  if (detached) store.save();
  return { recycled, dropped, failed, deleteDir: DELETE_DIR, moved: changed.length, removed: toDrop.length, bundles };
}

const ORPHAN = 'orphan:';
function orphanId(name) { return ORPHAN + encodeURIComponent(name); }
function orphanName(id) {
  try { return decodeURIComponent(id.slice(ORPHAN.length)); } catch (_) { return ''; }
}

/** 回收站条目：真正移入 delete/ 的记录 + delete/ 中没有对应记录的孤儿文件夹。
 *  仅因文件夹从书库消失而产生的 lost 记录不是回收站内容（磁盘上没有文件、也无法还原），
 *  由设置页「失联作品」单独处理，避免空书库被算成回收站里有作品。 */
function listRecycle() {
  fs.mkdirSync(DELETE_DIR, { recursive: true });
  const items = [], claimed = new Set();
  for (const c of store.comics.filter(x => x.lost && x.recycledPath)) {
    const dest = c.recycledPath || '';
    const folderExists = !!(dest && inDeleteDir(dest) && fs.existsSync(dest));
    if (folderExists) claimed.add(path.basename(dest).toLowerCase());
    items.push({
      id: c.id, title: c.title, code: c.code || '', folderName: c.folderName || '',
      recycledAt: c.recycledAt || '', recycledPath: dest, originalPath: c.path || '',
      folderExists, orphan: false, pageCount: c.pageCount || 0,
      reviews: (c.reviews || []).length
    });
  }
  let dirs = [];
  try { dirs = fs.readdirSync(DELETE_DIR, { withFileTypes: true }); } catch (_) {}
  for (const e of dirs) {
    if (e.name.startsWith('.') || claimed.has(e.name.toLowerCase())) continue;
    items.push({
      id: orphanId(e.name), title: e.name, code: '', folderName: e.name,
      recycledAt: '', recycledPath: path.join(DELETE_DIR, e.name), originalPath: '',
      folderExists: true, orphan: true, pageCount: 0, reviews: 0
    });
  }
  items.sort((a, b) => (b.recycledAt || '').localeCompare(a.recycledAt || '') || naturalCompare(a.title, b.title));
  return { items, count: items.length, deleteDir: DELETE_DIR };
}

/** 还原：文件夹移回原书库路径，重新扫描页面并清除失联标记，保留评分书评。 */
function restoreIds(ids) {
  const roots = store.folders.map(f => f.path);
  const restored = [], failed = [], changed = [];
  for (const id of ids.map(String)) {
    if (id.startsWith(ORPHAN)) {
      failed.push({ id, title: orphanName(id), error: '没有对应的作品记录，请把文件夹移回书库后重新添加' });
      continue;
    }
    const c = store.comic(id);
    if (!c || !c.lost) { failed.push({ id, title: c?.title || '', error: '作品不在回收站中' }); continue; }
    const src = c.recycledPath;
    try {
      if (!inDeleteDir(src) || !fs.existsSync(src)) throw new Error('回收站里的文件夹已不存在');
      // 优先放回原目录；原书库被移除或目录不存在时，退回该书库根目录或任一已添加书库
      const name = path.basename(c.path || src);
      const origParent = path.dirname(c.path || '');
      const candidates = [origParent, c.folderRoot || '', ...roots];
      const parent = candidates.find(p => p && fs.existsSync(p) && roots.some(r => inRoot(p, r)) && !inRoot(p, DELETE_DIR));
      if (!parent) throw new Error('原书库已不存在，请先重新添加该书库');
      const dest = uniqueDest(path.join(parent, name));
      moveFolder(src, dest);
      const { pages, chapters } = collectPages(dest);
      c.path = dest;
      c.folderPath = dest;
      c.folderName = path.basename(dest);
      c.folderRoot = parent;
      c.cover = pages[0] || '';
      c.pageCount = pages.length;
      c.chapters = chapters;
      delete c.lost; delete c.recycledPath; delete c.recycledAt;
      changed.push(c);
      restored.push(c.title);
    } catch (e) {
      failed.push({ id, title: c.title, error: e.message });
    }
  }
  if (changed.length) store.save();
  return { restored, failed, moved: changed.length };
}

/** 彻底删除：删除 delete/ 里的文件夹并移除对应记录（评分书评一并移除）。
 *  ids 为空表示清空回收站（含没有记录的孤儿文件夹）。 */
function purgeIds(ids) {
  const list = ids && ids.length ? ids.map(String) : null;
  const all = listRecycle().items;
  const chosen = list ? all.filter(x => list.includes(x.id)) : all;
  const purged = [], failed = [], toRemove = [];
  if (list) for (const id of list) {
    if (!all.some(x => x.id === id)) failed.push({ id, title: '', error: '条目不存在' });
  }
  for (const item of chosen) {
    try {
      if (item.folderExists && inDeleteDir(item.recycledPath)) {
        fs.rmSync(item.recycledPath, { recursive: true, force: true });
      }
      if (!item.orphan) toRemove.push(item.id);
      purged.push(item.title);
    } catch (e) {
      failed.push({ id: item.id, title: item.title, error: e.message });
    }
  }
  if (toRemove.length) store.removeComics(toRemove);
  return { purged, failed, removed: purged.length };
}

module.exports = { DELETE_DIR, recycleIds, listRecycle, restoreIds, purgeIds };
