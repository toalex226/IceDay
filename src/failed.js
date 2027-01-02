'use strict';

/**
 * 批量抓取失败件管理（虚拟分类，不移动文件）。
 * 抓取失败的作品只打上 inFailed 标记，归到左侧「抓取失败库」这一栏；
 * 文件夹仍留在它原来的书库位置，评分/书评/进度/封面一概不动。
 * 另落盘一份可查看的失败名单（data/抓取失败名单.txt）。
 * 旧版本曾把失败件物理移入 failed/，这里保留兼容：还原时会把它们搬回原书库。
 */
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { nowISO, isUnder, APP_ROOT } = require('./util');
const { collectPages } = require('./scanner');
const { uniqueDest, moveFolderSync: moveFolder } = require('./fsmove');
const { hasProcessedCounterpart, isUnprocessedShell } = require('./failed-counterpart'); const { hasFetchPluginEnabled } = require('./fetch-gate');

const FAILED_DIR = path.join(APP_ROOT, 'failed'); // 旧版本物理失败目录，仅用于兼容还原
const LIST_FILE = path.join(APP_ROOT, 'data', '抓取失败名单.txt');
const FOLDER_NAME = '抓取失败库';

function inFailedDir(p) {
  return !!p && isUnder(p, FAILED_DIR);
}

/** 仅当所属书库根可访问、而作品文件夹已不在时才算缺失；外置盘/根离线一律不认（避免误清）。 */
function isMissingFolder(c) {
  if (!c || !c.path || !c.folderRoot) return false;
  try {
    if (!fs.existsSync(c.folderRoot) || !fs.statSync(c.folderRoot).isDirectory()) return false;
    return !fs.existsSync(c.path);
  } catch (_) { return false; }
}

/** 失败库可见口径：未失联且目录仍在（三处统一，保证徽标/列表/名单一致）。 */
function failedVisible(c) {
  return !!c && c.inFailed && !c.lost && !isMissingFolder(c);
}

/** 该作品是否带有需要保留的用户数据（收藏/书评/进度/阅读记录/书签/收藏夹归属）。 */
function hasUserData(c) {
  if (!c) return false;
  if (c.favorite || c.progress || c.lastRead || c.collectionId) return true;
  if ((c.reviews || []).length) return true;
  const id = String(c.id);
  return (store.bookmarks || []).some(b => String(b && b.comicId) === id);
}

/** 启动/刷新自愈：目录已不存在、却挂在失败库里的记录按用户数据分流。
 *  无用户数据 → 直接移除记录；有用户数据 → 清失败标记并转失联保留（设置页可处理）。
 *  返回 { removed, lost }；目录仍存在的正常失败件不动。 */
function pruneMissing() {
  const removeIds = new Set();
  let lost = 0;
  for (const c of store.comics) {
    if (!c || !c.inFailed || c.lost) continue;
    if (!isMissingFolder(c)) continue;
    const keep = hasUserData(c);
    clearFailedFlag(c);
    if (keep) { c.lost = true; c.lostAt = nowISO(); lost++; }
    else removeIds.add(c.id);
  }
  if (!removeIds.size && !lost) return { removed: 0, lost: 0 };
  if (removeIds.size) store.data.comics = store.comics.filter(c => !removeIds.has(c.id));
  store.save();
  writeFailureList();
  return { removed: removeIds.size, lost };
}

/**
 * 旧版本把失败件物理移进了 failed/。这里把它们搬回原书库原位置，
 * 但保留 inFailed 标记——它们仍归在左栏「抓取失败库」里，只是文件回到原处。
 * 幂等：搬完后路径不再落在 failed/，下次启动不会重复处理。
 */
function relocateLegacyFailed() {
  let back = 0;
  for (const c of store.comics.filter(x => x.inFailed && inFailedDir(x.path))) {
    try {
      const src = c.path;
      if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) continue;
      const orig = c.failedOriginalPath || '';
      const parent = (orig && fs.existsSync(path.dirname(orig))) ? path.dirname(orig)
        : (c.failedOriginalRoot && fs.existsSync(c.failedOriginalRoot) ? c.failedOriginalRoot : '');
      if (!parent) continue;
      const dest = uniqueDest(path.join(parent, path.basename(orig || src)));
      moveFolder(src, dest);
      const fresh = collectPages(dest);
      c.path = dest; c.folderPath = dest; c.folderName = path.basename(dest); c.folderRoot = parent;
      if (fresh.pages.length) { c.cover = fresh.pages[0]; c.pageCount = fresh.pages.length; c.chapters = fresh.chapters; }
      back++;
    } catch (e) { console.error('旧失败件搬回原位失败', c.id, e.message); }
  }
  if (back) store.save();
  return back;
}

/** 启动初始化：失败库是虚拟分类，不再登记为实体书库；只保证名单文件存在。 */
function ensureFolder() {
  // 清掉旧版本写进去的 failed/ 书库条目（作品文件夹本身不动）。
  const before = store.data.folders.length;
  store.data.folders = store.data.folders.filter(f => !f.isFailed);
  if (store.data.folders.length !== before) store.save();
  relocateLegacyFailed();
  // 目录已被外部删除的失败件不再挂在失败库（无数据移除、有数据转失联）。
  try { pruneMissing(); } catch (e) { console.error('清理失效失败件出错', e.message); }
  // 启动即保证名单文件存在（用户删掉后重启也会重建）。
  writeFailureList();
}

/** 生成人类可读的失败名单（每次失败/还原后重写，始终反映当前失败库）。 */
function writeFailureList() {
  fs.mkdirSync(path.dirname(LIST_FILE), { recursive: true });
  const items = store.comics.filter(failedVisible);
  const lines = [
    'IceDay 批量抓取失败名单',
    '========================',
    '生成时间：' + nowISO(),
    '失败作品共 ' + items.length + ' 部（文件仍在原书库，未移动）。',
    '可在软件左侧「' + FOLDER_NAME + '」里查看、重试，或点「移出失败栏」。',
    ''
  ];
  items.forEach((c, i) => {
    lines.push(`${i + 1}. ${c.title || c.folderName || '(未命名)'}`);
    lines.push('   禁漫号  ：' + (c.code || '—'));
    lines.push('   失败原因：' + userFailReason(c.failedReason));
    lines.push('   失败时间：' + (c.failedAt || '—'));
    lines.push('   所在位置：' + (c.path || '—'));
    lines.push('   文件夹  ：' + (c.folderName || path.basename(c.path || '') || '—'));
    lines.push('');
  });
  fs.writeFileSync(LIST_FILE, lines.join('\n'), 'utf8');
  return LIST_FILE;
}

/** 批量抓取失败后调用：只打标记归到虚拟失败栏，文件夹留在原处。
 *  opts.deferred = true 时不立刻落盘/重写名单 —— 批量抓取一部一部失败，逐部写 3MB 的
 *  library.json 会明显拖慢进度；交给调用方在 flush / 收尾时统一写一次。 */
function markFailed(ids, reason, opts = {}) {
  const wanted = new Set((ids || []).map(String));
  const marked = [], failed = [];
  for (const c of store.comics.filter(x => wanted.has(String(x.id)))) {
    try {
      // 用户主动移出、已有隐形检测标记或库内已有已处理正主的副本，不再自动标回失败库。
      if (c.failedDismissed || c.failChecked === true) continue;
      if (isUnprocessedShell(c) && hasProcessedCounterpart(store, c)) continue;
      c.inFailed = true;
      c.failedReason = userFailReason(reason);
      c.failedAt = nowISO();
      c.failedOriginalPath = c.path || '';
      c.failedOriginalRoot = c.folderRoot || path.dirname(c.path || '');
      marked.push({ id: c.id, title: c.title, code: c.code, path: c.path, reason: c.failedReason });
    } catch (e) {
      failed.push({ id: c.id, title: c.title, error: e.message });
    }
  }
  if (marked.length && !opts.deferred) { store.save(); writeFailureList(); }
  return { marked, failed, listFile: LIST_FILE };
}

/** 清除单部作品的失败标记（抓取成功/确认绑定后调用）。返回是否真的清过。 */
function clearFailedFlag(comic) {
  if (!comic || !comic.inFailed) return false;
  delete comic.inFailed;
  delete comic.failedReason;
  delete comic.failedAt;
  delete comic.failedOriginalPath;
  delete comic.failedOriginalRoot;
  return true;
}

/** 未抓取判定：新入库（或历史遗留）的本地空壳没有任何抓取结果、也没有任何标签/作者/人物/原作。 */
function isUnfetchedLocal(comic) {
  if (!comic || comic.isBundle || comic.lost || comic.inDuplicates || comic.inFailed || comic.inBundleId || comic.failedDismissed || comic.failChecked === true) return false;
  if (isMissingFolder(comic) || !isUnprocessedShell(comic) || hasProcessedCounterpart(store, comic)) return false;
  return true;
}

/** 失败原因统一对用户显示短句（幂等）。 */
function userFailReason(reason) {
  const s = String(reason || '').trim();
  if (!s) return '未抓取到作品，可能需要登录';
  if (/没有禁漫号|缺少禁漫号|无禁漫号|无编号/.test(s)) return '没有禁漫号，未抓取作品';
  if (/在线抓取未开启|默认启用在线元数据|未开启自动抓取/.test(s)) return '未开启自动抓取（请在设置→额外设置→自动抓取中开启）';
  if (/扩展未连接|桥接未连接|扩展桥接/.test(s)) return '抓取扩展未连接（请在正常浏览器打开 IceDay 抓取扩展桥接页）';
  if (/网络|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|socket hang up|fetch failed|请求超时|超时|不可达|没拿到成品页|HTTP\s*403|HTTP\s*429|HTTP\s*5\d\d|Cloudflare|验证|被拦截|熔断|跳过抓取|未进行抓取|未再联网/i.test(s)) return '网络错误';
  return '未抓取到作品，可能需要登录';
}

function unfetchedReason(comic, opts = {}) {
  const note = String(comic.ehNote || '').trim();
  const tail = note ? `（${note}）` : '';
  let raw;
  if (opts.legacy) raw = '未抓取：历史入库时没有获取到元数据';
  else if (opts.onlineDisabled) raw = '未抓取：本次联网已熔断，未进行抓取';
  else if (!opts.onlineAllowed) raw = opts.bridgeOffline
    ? '未抓取：抓取扩展未连接，未进行抓取'
    : '未抓取：在线抓取未开启，未获取元数据';
  else if (!String(comic.code || '').trim()) raw = '未抓取：没有禁漫号，无法按禁漫号抓取';
  else raw = '抓取失败：没有获取到作品元数据';
  return userFailReason(raw + tail);
}

/** 至少启用一个抓取插件时，未抓到任何元数据的作品才归入抓取失败库；未装抓取插件则正常入库。 */
function markUnfetched(comic, opts = {}) {
  if ((opts.requirePlugin !== false && !hasFetchPluginEnabled()) || !isUnfetchedLocal(comic)) return '';
  const reason = unfetchedReason(comic, opts);
  comic.inFailed = true;
  comic.failedReason = reason;
  comic.failedAt = nowISO();
  comic.failedOriginalPath = comic.path || '';
  comic.failedOriginalRoot = comic.folderRoot || path.dirname(comic.path || '');
  return reason;
}

/** 启动时把历史遗留的「本地空壳」补进失败库（未启用抓取插件时跳过，不误伤纯本地书库）。 */
function markLegacyUnfetched() {
  if (!hasFetchPluginEnabled()) return 0;
  let marked = 0;
  for (const c of store.comics) if (markUnfetched(c, { legacy: true })) marked++;
  const dupIds = store.comics.filter(c => c && c.inFailed && !c.failedDismissed && hasProcessedCounterpart(store, c)).map(c => c.id);
  if (dupIds.length) restoreFailed(dupIds, { dismiss: true });
  if (marked) { store.save(); writeFailureList(); }
  return marked;
}

/** 还原落点：优先原书库根（子目录还在就放回子目录），否则退回第一个普通书库。 */
function restoreParentFor(c) {
  const roots = store.folders.filter(f => !f.isDuplicates && !f.isFailed && !isUnder(f.path, FAILED_DIR) && fs.existsSync(f.path)).map(f => f.path);
  const orig = c.failedOriginalPath || '';
  const origParent = orig ? path.dirname(orig) : '';
  if (origParent && fs.existsSync(origParent) && roots.some(r => isUnder(origParent, r))) return origParent;
  const savedRoot = c.failedOriginalRoot || '';
  if (savedRoot && fs.existsSync(savedRoot) && roots.some(r => isUnder(savedRoot, r))) return savedRoot;
  return roots[0] || '';
}

/** 把失败件放回原书库（保留评分/书评/进度/封面），并从名单里移除。
 *  opts.dismiss=true 表示用户手动「移出失败栏」：同时记下忽略标记，
 *  之后启动自愈、批量抓取待抓取、markFailed 都不会再把它自动归入失败库。
 *  内部清标记（失败库重抓、撤销误标、页面导入、合集成员）不传该参数，保持原语义。 */
function restoreFailed(ids, opts = {}) {
  const wanted = new Set((ids || []).map(String));
  const restored = [], failed = [];
  for (const c of store.comics.filter(x => x.inFailed && wanted.has(String(x.id)))) {
    try {
      const src = c.path;
      // 新版只是打了标记：文件从来没动过，这里只清标记。
      // 旧版曾物理移进 failed/：仍按原位置搬回，兼容历史数据。
      if (src && inFailedDir(src)) {
        if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new Error('失败库里的文件夹已不存在');
        const parent = restoreParentFor(c);
        if (!parent) throw new Error('原书库已不存在，请先重新添加书库');
        const dest = uniqueDest(path.join(parent, path.basename(c.failedOriginalPath || src)));
        moveFolder(src, dest);
        const fresh = collectPages(dest);
        c.path = dest; c.folderPath = dest; c.folderName = path.basename(dest); c.folderRoot = parent;
        if (fresh.pages.length) { c.cover = fresh.pages[0]; c.pageCount = fresh.pages.length; c.chapters = fresh.chapters; }
      }
      delete c.inFailed; delete c.failedReason; delete c.failedAt;
      delete c.failedOriginalPath; delete c.failedOriginalRoot;
      c.failChecked = true;
      if (opts.dismiss) { c.failedDismissed = true; c.failedDismissedAt = nowISO(); }
      restored.push({ id: c.id, title: c.title, path: c.path || '', root: c.folderRoot || '' });
    } catch (e) {
      failed.push({ id: c.id, title: c.title, error: e.message });
    }
  }
  if (restored.length) { store.save(); writeFailureList(); }
  return { restored, failed, listFile: LIST_FILE };
}

function listFailed() {
  // 已移入回收站的作品（lost + recycledPath）不再出现在失败库：
  // 旧逻辑只认 inFailed，导致这类作品一处挂在两地，且文件夹已移走、封面读不到 → 空白页。
  const items = store.comics.filter(failedVisible).map(c => ({
    id: c.id, title: c.title || c.folderName || '', code: c.code || '', folderName: c.folderName || '',
    path: c.path || '', folderRoot: c.folderRoot || '', pageCount: c.pageCount || 0,
    coverUrl: c.cover ? '/thumb?id=' + encodeURIComponent(c.id) : '',
    reason: userFailReason(c.failedReason), failedAt: c.failedAt || '',
    originalPath: c.failedOriginalPath || ''
  }));
  items.sort((a, b) => String(b.failedAt).localeCompare(String(a.failedAt)));
  return { items, count: items.length, listFile: LIST_FILE };
}

function failedStatus() {
  return { count: store.comics.filter(failedVisible).length, listFile: LIST_FILE };
}

module.exports = { FAILED_DIR, LIST_FILE, FOLDER_NAME, inFailedDir, ensureFolder, writeFailureList, markFailed, clearFailedFlag, markUnfetched, markLegacyUnfetched, restoreFailed, listFailed, failedStatus, isMissingFolder, pruneMissing, userFailReason };
