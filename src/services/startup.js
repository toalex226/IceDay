/* IceDay 后端 · services/startup.js
 * 启动自愈与旧数据迁移：原先在 require('./api-shared') 时隐式写盘，
 * 现在由 server.start() 调用 startup.initOnce() 显式触发（require 模块本身不再写盘）。
 */
'use strict';
const fs = require('fs');
const store = require('../store');
const { isAppDir, isUnder } = require('../util');
const { isReservedAppPath, DEL_DIR } = require('../app-paths');
const { ensureFolder, adoptOrphans } = require('../duplicate-review-link');
const { ensureFolder: ensureFailedFolder, markLegacyUnfetched, writeFailureList } = require('../failed');
const { refreshBundleSnapshots } = require('./bundles-service'); const { syncBundleAltTitles } = require('../bundle-alt-title');

/**
 * 启动自愈：历史版本可能把软件根目录登记为书库，从而把 data/、public/、
 * duplicates/ 等程序目录当成漫画收录（全选删除会移走程序文件，非常危险）。
 * 这里移除这类书库与记录，只动数据、绝不动磁盘文件。
 */
function sanitizeAppRoot() {
  let changed = false;
  const badFolders = store.folders.filter(f => !f.isDuplicates && !f.isFailed && isReservedAppPath(f.path));
  if (badFolders.length) {
    store.data.folders = store.folders.filter(f => !badFolders.includes(f));
    changed = true;
  }
  // 位于软件目录内的记录只可能是误判（程序目录被当漫画）；检视库真作品与
  // 回收站失联记录保留。注意 path 恰好等于 duplicates/ 的那条也要清掉。
  const badComics = store.comics.filter(c => {
    if (c.inDuplicates || c.inFailed || c.lost) return false;
    const p = c.path || c.folderRoot || '';
    return isAppDir(p) && !isUnder(p, DEL_DIR);
  });
  if (badComics.length) {
    const ids = new Set(badComics.map(c => c.id));
    store.data.comics = store.comics.filter(c => !ids.has(c.id));
    changed = true;
  }
  // 失联但磁盘上已不存在、且没有任何用户数据的记录：直接移除，让"消失的作品"真正消失。
  // 否则这些隐藏记录仍会被算进书库徽标/总数（例如已清空的 cangku 仍显示 8 部）。
  // 有评分/书评/收藏/进度/书签的仍保留，可在设置页手动清理，避免误丢用户数据。
  const bookmarked = new Set(store.bookmarks.map(b => String(b.comicId)));
  // 有 recycledPath 的是真回收站条目（实体文件夹仍在 delete/），绝不能当失联记录清掉。
  const orphanIds = new Set(store.comics.filter(c => c.lost && !c.inDuplicates && !c.recycledPath && (!c.path || !fs.existsSync(c.path)))
    .filter(c => !(c.reviews || []).length && !c.favorite && !c.progress && !bookmarked.has(String(c.id)))
    .map(c => c.id));
  if (orphanIds.size) {
    store.data.comics = store.comics.filter(c => !orphanIds.has(c.id));
    changed = true;
  }
  if (changed) { store.save(); console.log(`[自愈] 已移除 ${badFolders.length} 个程序目录书库、${badComics.length} 条误判漫画记录、清理 ${orphanIds.size} 条无数据的失联记录`); }
}

// 缩略图缓存由前端回填：/thumb 缺缓存时流式回退原图，前端把已解码的图在画布上缩到
// 176px 宽并导出 WebP 后 POST /api/thumb 写入缓存。主进程不做任何同步图片解码（旧队列是加载卡顿的主因）。
function initialize() {
  try { sanitizeAppRoot(); ensureFolder(); ensureFailedFolder(); adoptOrphans(); } catch (e) { console.error('检视库初始化失败', e.message); }
  try {
    const n = markLegacyUnfetched();
    if (n) console.log(`[IceDay] 已把 ${n} 部从未抓取过元数据的作品归入「抓取失败库」`);
  } catch (e) { console.error('历史未抓取作品归类失败', e.message); }
  try {
    const ghosts = store.comics.filter(c => c.inFailed && c.lost);
    if (ghosts.length) {
      for (const c of ghosts) {
        delete c.inFailed; delete c.failedReason; delete c.failedAt;
        delete c.failedOriginalPath; delete c.failedOriginalRoot;
      }
      store.save();
      try { writeFailureList(); } catch (_) {}
      console.log(`[IceDay] 已把 ${ghosts.length} 部已进回收站的作品从「抓取失败库」摘除`);
    }
  } catch (e) { console.error('失败库残留清理失败', e.message); }
  try {
    const purged = store.purgeIgnoredAll();
    if (purged.removed) {
      refreshBundleSnapshots();
      store.save();
      console.log(`[IceDay] 已按无效标签库清理 ${purged.comics} 部作品共 ${purged.removed} 条同名标签`);
    }
  } catch (e) { console.error('无效标签库启动清理失败', e.message); }
  try { const n = syncBundleAltTitles(store); if (n) { store.save(); console.log(`[IceDay] 已为 ${n} 个合集自动补副名字`); } } catch (e) { console.error('合集副名字补齐失败', e.message); }
}

let initialized = false;
function initOnce() {
  if (initialized) return;
  initialized = true;
  initialize();
  // 进程退出前把节流中的进度写入磁盘，避免丢失最近的阅读位置。
  process.on('exit', () => { try { store.flushSave(); } catch (_) {} });
}

module.exports = { sanitizeAppRoot, initialize, initOnce };
