'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const store = require('./store');
const { scanRoot, browseFolders, collectPages, parseFolderName, repairTitle, loadScanIndex } = require('./scanner');
const { comicFromEntry, applyMetadata, enrich, fetchOnline, testJmLogin, parse18ComicHtml, parseMetadataHtml, isSiteName, guessAlbumId } = require('./metadata');
const { sendJson, readBody, normalizePath, uniq, splitBilingualTitle, nowISO, idFrom, isImage, APP_ROOT, isAppDir, isUnder } = require('./util');
const { recycleIds, listRecycle, restoreIds, purgeIds, DELETE_DIR } = require('./recycle');
const { sameWork, sequelInfo, isSequelPair, findDuplicates, moveDuplicates, listDuplicates, restoreDuplicates, deleteDuplicates, replaceKeeper, ensureFolder, adoptOrphans, compareDuplicate, healDuplicates, duplicateStatus, DUPLICATES_DIR } = require('./duplicates');
const { FAILED_DIR, LIST_FILE: FAILED_LIST_FILE, inFailedDir, ensureFolder: ensureFailedFolder, writeFailureList, markFailed, restoreFailed, listFailed, failedStatus } = require('./failed');
const { HABITS, HABIT_IDS } = require('./habits');
const { recommend } = require('./recommend');
const { thumbPath, THUMBS_DIR } = require('./thumbs');
const { applyProxy, detectSystemProxy, detectProxyAuto, normalize: normalizeProxy, probe: probeProxy } = require('./proxy');
const archive = require('./archive');
const pluginManager = require('./plugin-manager');

const previewRoots = new Set();
const DUP_DIR = path.join(APP_ROOT, 'duplicates');
const DEL_DIR = path.join(APP_ROOT, 'delete');

/** 软件安装目录内的程序/缓存目录绝不是漫画；duplicates/ 与 delete/ 里才是真作品。 */
function isReservedAppPath(p) {
  return isAppDir(p) && !isUnder(p, DUP_DIR) && !isUnder(p, DEL_DIR) && !isUnder(p, FAILED_DIR);
}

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
    .filter(c => !c.rating && !(c.reviews || []).length && !c.favorite && !c.progress && !bookmarked.has(String(c.id)))
    .map(c => c.id));
  if (orphanIds.size) {
    store.data.comics = store.comics.filter(c => !orphanIds.has(c.id));
    changed = true;
  }
  if (changed) { store.save(); console.log(`[自愈] 已移除 ${badFolders.length} 个程序目录书库、${badComics.length} 条误判漫画记录、清理 ${orphanIds.size} 条无数据的失联记录`); }
}

// 启动时先自愈，再确保检视库已注册为书库，并认领 duplicates/ 里尚无记录的旧文件夹。
try { sanitizeAppRoot(); ensureFolder(); ensureFailedFolder(); adoptOrphans(); } catch (e) { console.error('检视库初始化失败', e.message); }

// 进程退出前把节流中的进度写入磁盘，避免丢失最近的阅读位置。
process.on('exit', () => { try { store.flushSave(); } catch (_) {} });

// 缩略图缓存由前端回填：/thumb 缺缓存时流式回退原图，前端把已解码的图在画布上缩到
// 220px 后 POST /api/thumb 写入缓存。主进程不做任何同步图片解码（旧队列是加载卡顿的主因）。

/**
 * bootstrap 派生数据缓存：facets / 书库计数 / 收藏夹计数 / 书签快照只在数据版本变化时重算。
 * 磁盘实时项（书库是否存在、回收站数量、缺失书库数）每次请求重新读取，保证刷新后立刻反映。
 */
let bootCache = { rev: -1, payload: null };
/** 下发到前端的设置：禁漫账号密码绝不出后端，只回「是否已设置」。 */
function publicSettings() {
  const s = Object.assign({}, store.settings);
  s.jmPassSet = !!(store.settings.jmUser && store.settings.jmPass);
  delete s.jmPass;
  // 和谐模式的密码与密保答案只留在本机校验，不下发前端；只回状态与展示用配置。
  s.harmonyPassSet = !!store.settings.harmonyPass;
  s.harmonySecuritySet = (store.settings.harmonySecurityAnswers || []).some(x => String(x || '').trim());
  delete s.harmonyPass;
  delete s.harmonySecurityAnswers;
  return s;
}

/**
 * 背景分为内容区 / 左侧导航 / 顶栏三个独立区域。
 * 图片固定存在 data/ 下，文件名只由后端生成；区域参数不在白名单时一律按内容区处理。
 */
const BG_AREAS = {
  content: { mode: 'appBgMode', color: 'appBgColor', image: 'appBgImage', fit: 'appBgFit', pos: 'appBgPos',
    edge: 'appBgEdge', edgeColor: 'appBgEdgeColor', edgeBlur: 'appBgEdgeBlur', file: 'app-background', fallback: '#f4f6fa' },
  nav: { mode: 'navBgMode', color: 'navBgColor', image: 'navBgImage', fit: 'navBgFit', pos: 'navBgPos',
    edge: 'navBgEdge', edgeColor: 'navBgEdgeColor', edgeBlur: 'navBgEdgeBlur', file: 'nav-background', fallback: '#edf0f6' },
  top: { mode: 'topBgMode', color: 'topBgColor', image: 'topBgImage', fit: 'topBgFit', pos: 'topBgPos',
    edge: 'topBgEdge', edgeColor: 'topBgEdgeColor', edgeBlur: 'topBgEdgeBlur', file: 'top-background', fallback: '#ffffff' }
};
/** 背景图片适配方式与对齐位置白名单；不在白名单的值一律回退到 cover / center。 */
const BG_FITS = new Set(['cover', 'contain', 'fill', 'tile']);
const BG_POSITIONS = new Set(['center', 'top', 'bottom', 'left', 'right']);
/** 完整显示时留边过渡方式：模糊延展 / 纯色填充。 */
const BG_EDGES = new Set(['blur', 'color']);
const BG_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.jfif', '.png', '.webp', '.gif', '.bmp', '.avif']);
/* 窗口大小只分两档：大窗口维持原有密度，小窗口减少每行/每页数量换取更大的封面。
 * 前端的 --cols / pageCapacity 与这里的 /api/home 行容量都由同一组数值派生，保证前后端一致。 */
const WINDOW_PRESETS = { large: { perRow: 8, rows: 12 }, small: { perRow: 4, rows: 8 } };
function windowKey() { return store.settings.windowSize === 'small' ? 'small' : 'large'; }
function windowPerRow() { return WINDOW_PRESETS[windowKey()].perRow; }
const BG_MIME_EXT = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp',
  'image/gif': '.gif', 'image/bmp': '.bmp', 'image/avif': '.avif'
};
function bgExtOk(ext) { return BG_IMAGE_EXTS.has(String(ext || '').toLowerCase()); }
function bgAreaName(value) { return Object.hasOwn(BG_AREAS, String(value || '')) ? String(value) : 'content'; }
/** 读取原始二进制请求体（背景图片上传用）；超过 limit 立即拒绝并断开，防止内存被大文件打爆。 */
function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('too-large')); try { req.destroy(); } catch (_) {} return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
/**
 * 背景图片缓存（历史记录）：每次上传的图片都复制进 data/bg-history/，用唯一 id 命名，
 * 索引单独存 index.json；设置里只保存 id，不再引用用户本地原路径，也不再换一张就覆盖旧图。
 * 原文件删除 / 改名 / 软件重启都不影响已保存的背景；用户可在设置页按需清除历史缓存。
 */
const BG_HISTORY_DIR = path.join(APP_ROOT, 'data', 'bg-history');
const BG_HISTORY_INDEX = path.join(BG_HISTORY_DIR, 'index.json');
const BG_ID_RE = /^[a-f0-9]{16}$/;
function bgHistoryRead() {
  try {
    const j = JSON.parse(fs.readFileSync(BG_HISTORY_INDEX, 'utf8'));
    return { items: (Array.isArray(j.items) ? j.items : [])
      .filter(x => x && BG_ID_RE.test(String(x.id)) && bgExtOk(x.ext))
      .map(x => ({ id: String(x.id), name: String(x.name || '').slice(0, 120), ext: String(x.ext).toLowerCase(),
        size: Number(x.size) || 0, addedAt: String(x.addedAt || '') })) };
  } catch (_) { return { items: [] }; }
}
function bgHistoryWrite(data) {
  fs.mkdirSync(BG_HISTORY_DIR, { recursive: true });
  const tmp = BG_HISTORY_INDEX + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, BG_HISTORY_INDEX);
}
function bgHistoryFile(item) {
  const fp = path.join(BG_HISTORY_DIR, String(item.id) + String(item.ext));
  return isUnder(fp, BG_HISTORY_DIR) ? fp : '';
}
function bgHistoryFind(id) {
  return bgHistoryRead().items.find(x => x.id === String(id || '')) || null;
}
/** 下发设置页的历史列表：附带每个区域正在使用哪条，供前端标注与「只清未使用」。 */
function bgHistoryPayload() {
  const { items } = bgHistoryRead();
  const used = {};
  for (const [area, cfg] of Object.entries(BG_AREAS)) {
    const v = String(store.settings[cfg.image] || '');
    if (BG_ID_RE.test(v)) (used[v] = used[v] || []).push(area);
  }
  return {
    items: items.map(x => Object.assign({}, x, { usedBy: used[x.id] || [] }))
      .sort((a, b) => String(b.addedAt).localeCompare(String(a.addedAt))),
    count: items.length,
    bytes: items.reduce((n, x) => n + x.size, 0),
    dir: BG_HISTORY_DIR
  };
}
function bgHistoryAdd(buf, ext, name) {
  const item = { id: crypto.randomBytes(8).toString('hex'), name: String(name || '未命名图片').slice(0, 120),
    ext: String(ext).toLowerCase(), size: buf.length, addedAt: new Date().toISOString() };
  fs.mkdirSync(BG_HISTORY_DIR, { recursive: true });
  const fp = bgHistoryFile(item), tmp = fp + '.tmp';
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, fp);
  const data = bgHistoryRead();
  data.items.push(item);
  bgHistoryWrite(data);
  return item;
}
/** 删除历史条目：磁盘文件与索引同步清理；正在使用的区域切回默认，避免留下指向空文件的设置。 */
function bgHistoryRemove(ids) {
  const set = new Set(ids.map(String));
  if (!set.size) return { removed: 0, released: [] };
  const data = bgHistoryRead();
  const keep = [], removedIds = [];
  for (const it of data.items) {
    if (!set.has(it.id)) { keep.push(it); continue; }
    const fp = bgHistoryFile(it);
    if (fp) { try { fs.unlinkSync(fp); } catch (_) {} }
    removedIds.push(it.id);
  }
  bgHistoryWrite({ items: keep });
  const released = [];
  for (const [area, cfg] of Object.entries(BG_AREAS)) {
    if (!removedIds.includes(String(store.settings[cfg.image] || ''))) continue;
    store.settings[cfg.image] = '';
    if (store.settings[cfg.mode] === 'image') store.settings[cfg.mode] = 'default';
    released.push(area);
  }
  if (released.length) store.save();
  return { removed: removedIds.length, released };
}
/** 旧版本把当前背景存成 data/<area>-background.<ext>，换图即覆盖。启动时迁移进历史缓存，避免用户现有背景丢失。 */
function migrateLegacyBg() {
  let changed = false;
  for (const [area, cfg] of Object.entries(BG_AREAS)) {
    const name = String(store.settings[cfg.image] || '');
    if (!new RegExp('^' + cfg.file + '\\.[a-z0-9]{3,5}$', 'i').test(name)) continue;
    const fp = path.join(APP_ROOT, 'data', name);
    if (!fs.existsSync(fp)) continue;
    try {
      const item = bgHistoryAdd(fs.readFileSync(fp), path.extname(name).toLowerCase(), name);
      store.settings[cfg.image] = item.id;
      changed = true;
      try { fs.unlinkSync(fp); } catch (_) {}
    } catch (e) { console.error('[背景迁移失败]', name, e.message); }
  }
  if (changed) store.save();
}
function bgImagePath(area = 'content') {
  const cfg = BG_AREAS[bgAreaName(area)];
  const name = String(store.settings[cfg.image] || '');
  if (BG_ID_RE.test(name)) {
    const item = bgHistoryFind(name);
    const fp = item ? bgHistoryFile(item) : '';
    return fp && fs.existsSync(fp) ? fp : '';
  }
  // 兼容尚未迁移的旧文件名（正常启动会自动迁移，这里只作兜底）。
  if (!new RegExp('^' + cfg.file + '\\.[a-z0-9]{3,5}$', 'i').test(name)) return '';
  const fp = path.join(APP_ROOT, 'data', name);
  return isUnder(fp, path.join(APP_ROOT, 'data')) ? fp : '';
}
// 旧版单文件背景迁进历史缓存。必须放在 BG_AREAS / BG_HISTORY_DIR 等常量初始化之后，
// 否则模块顶层调用会撞上 const 的暂时性死区（TDZ）。
try { migrateLegacyBg(); } catch (e) { console.error('背景缓存迁移失败', e.message); }
/** 旧版 5 档分辨率收敛成「大 / 小窗口」两档：720p / 900p 归小窗口，其余归大窗口。 */
function migrateWindowSize() {
  if (store.settings.windowSize) return;
  const r = String(store.settings.resolution || '');
  store.settings.windowSize = (r === '720p' || r === '900p') ? 'small' : 'large';
  store.settings.perRow = WINDOW_PRESETS[store.settings.windowSize].perRow;
  delete store.settings.resolution;
  store.save();
}
try { migrateWindowSize(); } catch (e) { console.error('窗口档位迁移失败', e.message); }

/** 和谐模式密码归一化：pin 只留 4–12 位数字；gesture 留 4–9 个不重复的 1–9 序列。非法返回空串。 */
function normalizeHarmonyPass(raw, type) {
  const v = String(raw ?? '').trim();
  if (type === 'gesture') {
    const seq = v.split(/[-\s,，、]+/).filter(Boolean);
    if (seq.length < 4 || seq.length > 9 || seq.some(x => !/^[1-9]$/.test(x))) return '';
    if (new Set(seq).size !== seq.length) return '';
    return seq.join('-');
  }
  return /^\d{4,12}$/.test(v) ? v : '';
}

function bootstrapPayload() {
  const rev = store.revision;
  if (!bootCache.payload || bootCache.rev !== rev) {
    bootCache = {
      rev,
      payload: {
        folders: store.folders.map(f => ({
          ...f,
          name: f.name || path.basename(f.path),
          level: f.level || 2,
          count: store.comics.filter(c => !c.lost && !c.inBundleId && !c.inFailed && inFolder(c, f.path)).length
        })),
        collections: collectionsPayload(),
        shelfTags: store.shelfTags,
        pinTags: store.data.pinTags || [],
        ignoredTags: store.ignoredTags,
        facets: store.facets(),
        user: store.data.user,
        readerThemes: store.data.readerThemes,
        bookmarks: bookmarksPayload(),
        readerHabits: HABITS
      }
    };
  }
  const p = bootCache.payload;
  // 每个书库只 stat 一次；此前 exists / missingFolders / stats 会重复访问同一批路径。
  const folderExists = p.folders.map(f => fs.existsSync(f.path));
  let failedCount = 0, dupCount = 0;
  for (const c of store.comics) { if (c.inFailed) failedCount++; if (c.inDuplicates) dupCount++; }
  return {
    ...p,
    // 设置不缓存：禁漫密码只留在后端，前端只拿到「是否已设置」，每轮现算。
    settings: publicSettings(),
    folders: p.folders.map((f, i) => ({ ...f, exists: folderExists[i] })),
    stats: { ...store.stats(DELETE_DIR), recycleCount: listRecycle().count,
      failedCount,
      // 与「重复检视库」列表（listDuplicates）保持一致：失联的重复件也在列表里，徽标就不能漏算。
      dupCount,
      missingFolders: folderExists.reduce((n, ok) => n + (ok ? 0 : 1), 0) }
  };
}

/**
 * 抓取结果落库：先合并字段，再立刻按「无效标签库」清理这一部作品。
 * 所有抓取入口（批量重抓、单部抓取、压缩包导入、HTML/剪贴板导入）都走这里，
 * 保证抓回来的无效标签当场删掉；全局 ignoredTags 会在后续每次写回时继续拦截。
 */
function applyFetched(comic, meta, source, options = { replaceLists: true }) {
  applyMetadata(comic, meta, source, options);
  const removed = store.stripIgnoredFrom(comic);
  // 批量插件通过 onIgnored 自己记数；主程序里不再保留批量抓取状态。
  if (removed && typeof options.onIgnored === 'function') options.onIgnored(removed);
  return comic;
}

/**
 * 展示用作品名：只留作品名本身，不把「_禁漫号」带进界面。
 * 抓取结果里站点标题可能自带编号或括号标签，先按文件夹名规则修一遍，再剥掉末尾编号。
 */
function displayTitleOf(title, code) {
  const raw = String(title || '').replace(/\s+/g, ' ').trim();
  if (!raw || isSiteName(raw)) return '';
  const c = String(code || '').trim();
  let t = repairTitle(raw, '') || raw;
  if (c) {
    // 只剥末尾的编号后缀，避免误伤标题里的数字（repairTitle 只看文件夹名，这里按实际禁漫号再兜一层）。
    const re = new RegExp('[\\s_\\-—·]*' + c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'i');
    t = t.replace(re, '');
  }
  return String(t || '').replace(/^[\s_\-—·,.、|]+|[\s_\-—·,.、|]+$/g, '').trim();
}

/** 用户约定的入库命名：作品名_禁漫号；已有后缀时不重复追加。 */
function titledFolderName(title, code) {
  const t = String(title || '').trim();
  const c = String(code || '').trim();
  if (!t) return archive.safeFolderName(c);
  if (!c || t.endsWith('_' + c)) return archive.safeFolderName(t);
  // 留足编号后缀的位置，避免安全化后超过 Windows 常用 120 字文件夹名限制。
  const base = t.length > 110 ? t.slice(0, 110).trim() : t;
  return archive.safeFolderName(base + '_' + c);
}

/**
 * 抓取成功后把本地文件夹重命名为「作品名_禁漫号」（用户要求：抓到的必正确，可覆盖原命名）。
 * 只改磁盘目录名与该 comic 的派生字段，id 保持不变（书签/合集/书评都按 id 引用）。
 * 改名失败只记日志、不影响已经抓取成功的元数据。
 */
function renameComicFolderToTitle(c, title) {
  const name = titledFolderName(title, c.code);
  // 合集成员也要能改名：合集记录按 id 引用成员，磁盘目录改名不会打断引用。
  // 之前跳过 inBundleId 的作品，导致误编成 1496/1497 的压缩包作品永远停在纯数字目录名。
  if (!name || !c.path || c.lost || isReservedAppPath(c.path)) return false;
  const cur = path.basename(c.path);
  if (cur === name) return false; // 已经是作品名，不动
  if (!fs.existsSync(c.path) || !fs.statSync(c.path).isDirectory()) return false;
  const dest = archive.uniqueDest(path.join(path.dirname(c.path), name));
  if (dest === c.path) return false;
  try {
    archive.moveFolder(c.path, dest);
    const { pages, chapters } = collectPages(dest);
    c.path = dest; c.folderPath = dest; c.folderName = path.basename(dest);
    // folderRoot 不变（同一父目录），id 不变（引用稳定性）。
    if (pages.length) { c.cover = pages[0]; c.pageCount = pages.length; c.chapters = chapters; }
    c.renamedFrom = cur;
    // 文件夹改名/换路径后，「这份重复已经处理过」的旧结论不再适用：清掉标记，
    // 下次检测重复时按新路径重新比对。否则改名出来的副本会被永久跳过，再也不进检视库。
    delete c.duplicateHandled;
    return true;
  } catch (e) {
    console.error('重命名文件夹失败（元数据已保存）', c.id, e.message);
    return false;
  }
}

/**
 * 用户明确选择：压缩包解压完成并入库后，原包直接删除（不进回收站、不提示去向）。
 * 抓取成功与否不影响删除——只要禁漫号还在，失败件也能在失败库重抓补名。
 * 只有未解压、无禁漫号、重复跳过或解压失败时才保留原包，避免误删用户下载。
 * 删除失败不阻断入库，只记在结果里供诊断。
 */
function deleteImportedArchive(a) {
  if (!a || !a.path) return false;
  try {
    fs.unlinkSync(a.path);
    return true;
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('删除原压缩包失败', a.name || a.path, e.message);
    return false;
  }
}

/**
 * 把单个压缩包解压 → 按禁漫号抓取 → 重命名文件夹 → 入库 → 删除原包。
 * 全自动执行（用户已确认）：抓到就用作品名做文件夹名并写回元数据；抓不到就解压后
 * 归入失败库/待抓取列表，文件夹保留可检索的禁漫号，重抓成功时再改名。
 * 返回 { ok, status, title, folder, reason, archiveDeleted }，不抛异常。
 */
async function importArchive(a, root, settings, skipDuplicates) {
  const result = { name: a.name, code: a.code, ok: false, status: '', title: '', folder: '', reason: '', archiveDeleted: false };
  let imported = false;
  if (!a.code) {
    result.status = 'nocode';
    result.reason = '压缩包名里没有禁漫号，跳过抓取';
    return result;
  }
  // 已入库（同一 code 且目录仍在书库内）：不重复解压，避免同名作品堆积。
  const dup = store.comics.find(c => !c.lost && c.code === a.code && isUnder(c.path || '', root));
  if (dup) {
    result.status = 'duplicate';
    result.reason = '书库中已有同禁漫号作品，跳过';
    result.folder = dup.path;
    return result;
  }

  // 解压先落到系统临时目录，杜绝压缩包内 ../ 路径穿越直接写进书库。
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-unzip-'));
  try {
    await archive.extractArchive(a.path, tmp);
    const comicRoot = archive.findComicFolder(tmp);
    if (!comicRoot) throw new Error('压缩包里没有找到漫画图片');

    // 抓取元数据：失败不阻断，走「解压 + 归入失败库」分支。
    let remote = null, fetchErr = '';
    try {
      remote = await fetchOnline(a.code, settings, { strict: true, force: true });
      if (!remote) throw new Error('未解析到作品信息');
    } catch (e) { fetchErr = e.message || '抓取失败'; }

    // 目标文件夹名：抓到用「作品名_禁漫号」（必正确，可覆盖原名）；抓不到沿用压缩包名。
    const folderName = remote && remote.title
      ? titledFolderName(remote.title, a.code)
      : archive.safeFolderName(path.basename(a.name).replace(archive.ARCHIVE_RE, '')) || a.name.replace(archive.ARCHIVE_RE, '');
    const dest = archive.uniqueDest(path.join(a.dir, folderName));
    archive.moveFolder(comicRoot, dest);
    result.folder = dest;

    // 用解压后的真实文件夹构造入库记录（章节、页数、封面都来自磁盘事实）。
    const { pages, chapters } = collectPages(dest);
    if (!pages.length) throw new Error('解压后没有可读取的图片');
    const entry = {
      id: idFrom(dest.toLowerCase()), path: dest, folderName: path.basename(dest),
      title: folderName, code: a.code, bracketTags: [],
      cover: pages[0], pageCount: pages.length, pages, chapters
    };
    let comic;
    const lost = store.comics.find(c => c.lost && (c.id === entry.id || sameWork(entry, c)));
    if (lost) {
      comic = lost;
      delete lost.lost; delete lost.recycledPath; delete lost.recycledAt;
    } else {
      const existing = store.comics.find(c => !c.lost && (c.id === entry.id || sameWork(entry, c)));
      if (existing && skipDuplicates) {
        result.status = 'duplicate';
        result.reason = '书库中已有同名作品，跳过';
        return result;
      }
      comic = comicFromEntry(entry);
    }
    if (remote) {
      applyFetched(comic, remote, 'online', { replaceLists: true });
      comic.title = remote.title || folderName; // 用户明确：抓到的作品名覆盖原命名
      if (remote.publishDate) comic.publishDate = remote.publishDate;
      if (remote.code) comic.code = remote.code;
      comic.metaFetchedAt = nowISO();
      result.title = comic.title;
    }
    comic.path = dest; comic.folderPath = dest; comic.folderName = path.basename(dest);
    comic.folderRoot = root; comic.cover = pages[0]; comic.pageCount = pages.length; comic.chapters = chapters;
    comic.archiveImported = true; // 标记来自压缩包，失败库重抓成功时要重命名文件夹
    store.upsertComic(comic);
    imported = true; // 已解压且已入库，原包可以安全删除

    if (remote) {
      result.ok = true; result.status = 'ok';
    } else {
      // 抓不到：解压完成、作品已入库，一律归入失败库。
      // 以前这里按「错误像不像网络问题」分流，网络/403/超时类就悄悄留在书库当成功件，
      // 结果解压来的作品绕过了失败库 —— 用户根本看不出它其实没抓到。
      // 现在一律标失败：网络/站点类失败在原因里点明，联网后到失败栏一键重抓即可。
      const transient = /网络|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|socket hang up|fetch failed|请求超时|不可达|HTTP 403|HTTP 429|HTTP 5\d\d|被拦截|Cloudflare|验证/i.test(fetchErr || '');
      const reason = (fetchErr || '按禁漫号抓取失败，已先解压')
        + (transient ? '（网络/站点暂时不可用，可稍后到「抓取失败库」一键重抓）' : '');
      markFailed([comic.id], reason);
      result.status = 'failed';
      result.reason = reason;
    }
    return result;
  } catch (e) {
    result.status = 'error';
    result.reason = e.message || '解压失败';
    return result;
  } finally {
    // 无论抓取成功、失败还是临时失败，只要作品已经从压缩包解压并入库，原包一律删除。
    // 放在 finally 里：即使后续 markFailed 出错，也不会因为异常把已入库的原包留下来。
    if (imported) result.archiveDeleted = deleteImportedArchive(a);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  }
}

/** 禁漫天堂页面用专用选择器，其他页面走通用解析。 */
function parseMetadataAny(html, code) {
  return /album_photo_cover|data-type\s*=\s*["'](?:tags?|author|actor|works?)["']|id=["'](?:book-name|intro-block)["']/i.test(html || '')
    ? parse18ComicHtml(html, code) : parseMetadataHtml(html, code);
}

/* ---------------- 剪贴板导入：不依赖联网的可靠抓取通道 ---------------- */
/**
 * 直接读系统剪贴板。后端服务跑在 Electron 主进程里（desktop/main.js 直接 require server.js），
 * 所以用主进程的 clipboard 读，不需要渲染进程权限、不需要 IPC、也不弹授权框。
 * 纯 Node（命令行/测试）读不到时返回空，由前端把 HTML 放进请求体传进来。
 */
function readClipboardHtml() {
  try {
    if (!process.versions.electron) return '';
    const { clipboard } = require('electron');
    const rich = clipboard.readHTML ? String(clipboard.readHTML() || '') : '';
    if (rich && rich.length > 200) return rich;
    const txt = clipboard.readText ? String(clipboard.readText() || '') : '';
    if (txt && /<html|<div|data-type=|album_photo_cover|<a\b/i.test(txt)) return txt;
  } catch (_) { /* 非 Electron 或剪贴板不可用 */ }
  return '';
}

const CLIP_CHALLENGE_RE = /Just a moment|cf-challenge|challenge-platform|cf-browser-verification|Attention Required|403 Forbidden|Verifying you are human|正在验证|安全检查/i;
const normCode = s => String(s || '').trim().replace(/^JM/i, '').replace(/^0+/, '');

/** 给前端展示「这次到底抓到了什么」的字段摘要。 */
function clipMetaBrief(meta) {
  return {
    title: meta.title || '', albumId: meta.albumId || meta.code || '',
    tags: meta.tags || [], authors: meta.authors || [], characters: meta.characters || [], works: meta.works || [],
    description: String(meta.description || '').slice(0, 400),
    publishDate: meta.publishDate || '', uploader: meta.uploader || ''
  };
}

/**
 * 把剪贴板里的作品页 HTML 解析成元数据，自动认出是哪部作品并写回本地库。
 * 匹配顺序：指定作品（详情页）→ 禁漫号 → 标题精确匹配；全程做同号校验防串名。
 */
function importFromClipboard(body) {
  const html = String(body.html || readClipboardHtml() || '').trim();
  if (!html) return { ok: false, reason: 'empty', error: '剪贴板里没有页面内容：请先在浏览器打开作品详情页，按 Ctrl+A 后 Ctrl+C 复制整页，再切回软件按快捷键' };
  if (html.length < 300) return { ok: false, reason: 'too_short', error: '剪贴板内容太短，不像作品页面（请复制整页，而不是只选中一小段文字）' };
  if (CLIP_CHALLENGE_RE.test(html.slice(0, 6000))) {
    return { ok: false, reason: 'challenge', error: '剪贴板里是 Cloudflare 验证页，请在浏览器里等作品内容真正加载出来后再复制' };
  }

  const albumId = guessAlbumId(html);
  let meta;
  try { meta = parseMetadataAny(html, albumId); }
  catch (e) {
    // 剪贴板可能只是页面片段（没有封面 / 详情页结构标记），严格校验会误判。
    // 只要页面里带禁漫的 data-type 区块，就宽松解析一次；同号校验在下面照常做，不放水。
    try {
      meta = /data-type\s*=\s*["'](?:tags?|author|actor|works?)["']|album_photo_cover/i.test(html)
        ? parse18ComicHtml(html, albumId, { lenient: true }) : null;
    } catch (_) { meta = null; }
    if (!meta) return { ok: false, reason: 'parse', error: '解析页面失败：' + (e.message || '页面结构无法识别') };
  }
  if (!meta.title && !(meta.tags || []).length && !(meta.characters || []).length) {
    return { ok: false, reason: 'no_fields', error: '这个页面里没解析出作品信息（可能是列表页/登录页），请复制作品详情页本身', meta: clipMetaBrief(meta) };
  }

  let comic = null, matchedBy = '';
  const targetId = String(body.targetId || '');
  if (targetId) {
    const t = store.comic(targetId);
    if (!t) return { ok: false, reason: 'target_missing', error: '指定的作品不存在' };
    const tcode = normCode(t.code);
    if (albumId && tcode && tcode !== albumId) {
      return { ok: false, reason: 'mismatch', error: `页面是禁漫号 ${albumId} 的作品，但当前作品是 ${tcode}，为避免串名已停止导入。请复制与当前作品一致的页面`, albumId, targetCode: tcode, meta: clipMetaBrief(meta) };
    }
    comic = t; matchedBy = albumId ? '当前作品（同号已核对）' : '当前作品';
  }
  if (!comic && albumId) {
    const hits = store.comics.filter(c => !c.lost && !c.inDuplicates && normCode(c.code) === albumId);
    if (hits.length === 1) { comic = hits[0]; matchedBy = '禁漫号'; }
    else if (hits.length > 1) {
      return { ok: false, reason: 'ambiguous', error: `库里有 ${hits.length} 部作品的禁漫号都是 ${albumId}，请打开对应作品的详情页再导入`, albumId, meta: clipMetaBrief(meta) };
    }
  }
  if (!comic && meta.title) {
    const flat = s => String(s || '').replace(/\s+/g, '').toLowerCase();
    const hits = store.comics.filter(c => !c.lost && !c.inDuplicates && flat(c.title) === flat(meta.title));
    if (hits.length === 1) { comic = hits[0]; matchedBy = '标题'; }
  }
  if (!comic) {
    return { ok: false, reason: 'no_match', albumId, meta: clipMetaBrief(meta),
      error: `库里没有找到这部作品${albumId ? '（禁漫号 ' + albumId + '）' : ''}${meta.title ? '「' + meta.title + '」' : ''}。请先打开对应作品的详情页再导入，或确认复制的是该作品的页面` };
  }
  const ccode = normCode(comic.code);
  if (albumId && ccode && ccode !== albumId) {
    return { ok: false, reason: 'mismatch', error: `页面是禁漫号 ${albumId}，库里这部是 ${ccode}，为避免串名已停止导入`, albumId, targetCode: ccode, meta: clipMetaBrief(meta) };
  }

  // 之前被误判进失败库的，导入成功即移出（虚拟分类，文件从未移动）。
  const clearedFailed = !!comic.inFailed;
  if (clearedFailed) restoreFailed([comic.id]);
  applyFetched(comic, meta, 'html', { replaceLists: true });
  if (meta.publishDate) comic.publishDate = meta.publishDate;
  comic.metaFetchedAt = nowISO(); // 之后批量抓取会跳过这部，不再重复联网
  store.upsertComic(comic);
  store.save();

  return {
    ok: true, matchedBy, albumId, clearedFailed,
    comic: publicComic(comic, true), meta: clipMetaBrief(meta),
    counts: { tags: (meta.tags || []).length, authors: (meta.authors || []).length,
      characters: (meta.characters || []).length, works: (meta.works || []).length }
  };
}

/** 整行对齐的页区间：每页只取完整的行，尾部不足一行的余数单独送到下一页。 */
function alignedRanges(total, cols, limit) {
  const rows = Math.max(1, Math.floor(limit / cols)), out = [];
  let off = 0;
  while (off < total) {
    const remain = total - off;
    // 剩余量一页装得下就整页返回，别再把零头推到多出来的半空页（合集只有 18 部时却只显示 16 部）。
    const take = remain <= limit ? remain : Math.min(rows, Math.floor(remain / cols)) * cols;
    out.push([off, off + take]); off += take;
  }
  return out.length ? out : [[0, 0]];
}

/** 作品是否属于某个书库根目录。 */
function collectionsPayload() {
  return store.collections.map(c => ({ ...c, count: store.comics.filter(x => !x.lost && !x.inBundleId && !x.inFailed && x.favorite && (x.collectionId || 'default') === c.id).length }));
}

function inFolder(c, root) {
  const p = (c.folderRoot || path.dirname(c.path || '') || '').toLowerCase();
  const r = root.toLowerCase();
  return p === r || p.startsWith(r + path.sep) || (c.path || '').toLowerCase().startsWith(r + path.sep);
}

/* ---------------- 书库导航：层级 / 显示名 / 属性 / 位置 ---------------- */
function folderEntry(p) {
  const key = String(p || '').toLowerCase();
  return store.folders.find(f => f.path.toLowerCase() === key) || null;
}

/** 迭代统计文件夹占用空间（不跟随符号链接，文件过多时提前返回并标注）。 */
function folderStats(root) {
  const out = { bytes: 0, files: 0, dirs: 0, truncated: false, error: '' };
  const stack = [root];
  let scanned = 0;
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (e) { out.error = out.error || e.message; continue; }
    for (const en of entries) {
      if (++scanned > 300000) { out.truncated = true; return out; }
      const fp = path.join(dir, en.name);
      if (en.isSymbolicLink()) continue;
      if (en.isDirectory()) {
        out.dirs++;
        stack.push(fp);
      } else if (en.isFile()) {
        out.files++;
        try { out.bytes += fs.statSync(fp).size; } catch (_) { /* 权限问题跳过 */ }
      }
    }
  }
  return out;
}

function moveFolderOnDisk(src, dest) {
  try { fs.renameSync(src, dest); }
  catch (e) {
    if (!['EXDEV', 'EPERM', 'EACCES'].includes(e.code)) throw e;
    fs.cpSync(src, dest, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

function uniqueFolderDest(base) {
  let dest = base, i = 2;
  while (fs.existsSync(dest)) { dest = base + ' (' + i + ')'; i++; }
  return dest;
}

/** 阅读历史保留数量：只认有限数，钳到 1–500；负数/0/超大数/NaN 都不会越界。前后端同规则。 */
function clampHistoryLimit(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(1, Math.min(500, Math.round(n))) : 50;
}
/** 和谐豁免集合按数据版本复用，避免列表里每部作品都重新 split/trim/建 Set。 */
let harmonyKeysCache = { rev: -1, keys: new Set() };
function harmonyKeys() {
  if (harmonyKeysCache.rev !== store.revision) {
    harmonyKeysCache = {
      rev: store.revision,
      keys: new Set((store.settings.harmonyExemptTags || []).map(x => String(x || '').trim().toLowerCase()).filter(Boolean))
    };
  }
  return harmonyKeysCache.keys;
}
/** 和谐模式豁免：任一四类元数据字段命中 exemptTags 就不模糊（合集按成员并集判断）。 */
function isHarmonyExempt(c) {
  const keys = harmonyKeys();
  if (!keys.size || !c) return false;
  const o = store.withBundleTags(c);
  for (const f of ['tags', 'authors', 'characters', 'works']) {
    for (const v of (Array.isArray(o[f]) ? o[f] : [])) {
      if (keys.has(String(v).trim().toLowerCase())) return true;
    }
  }
  return false;
}

function publicComic(c, withPages = false) {
  // 合集的标签/作者/登场人物/作品继承自全部成员（并集），普通作品原样返回。
  const o = Object.assign({}, store.withBundleTags(c));
  o.harmonyExempt = isHarmonyExempt(c);
  delete o.pages;
  // 双语名只在输出时派生：中文名当主标题，日文原名另给一行副标题，磁盘 title 保持原样。
  const bilingual = splitBilingualTitle(o.title);
  o.title = bilingual.title;
  // 也认记录里显式存的日文原名（将来别的入口写入时同样显示、同样能搜）。
  o.altTitle = bilingual.altTitle || String(c.altTitle || '');
  // 只有双语作品才回传完整原名（tooltip 用），普通作品不多带一个重复字段。
  if (bilingual.altTitle) o.fullTitle = String(c.title || '');
  // 历史数据里 description 常被抓成「上傳者：xxx」一行，展示层一律剥掉，不再显示。
  if (typeof o.description === 'string') {
    o.description = o.description.split('\n').map(x => x.replace(/\s+/g, ' ').trim())
      .filter(x => x && !/^\s*(上傳者|上传者|uploader)\s*[:：]?/i.test(x)).join('\n');
  }
  o.lost = !!c.lost;
  // 一律走 /thumb：有缓存直接读 220px jpg，没有则按需实时生成（首次一张，之后永久缓存）。
  // 避免列表同屏近百张时直接解码原始大图。
  o.coverUrl = (!c.lost && c.cover) ? '/thumb?id=' + encodeURIComponent(c.id) : '';
  if (withPages) o.pageUrls = c.lost ? [] : (collectPages(c.path).pages || []).map(fileUrl);
  // 合集：把成员封面一起回给前端做堆叠效果（第一话在最前，后面逐张露出边缘）。
  // 只在成员有效时取前 5 张，避免 20 部合集每次列表都生成几十个缩略图 URL。
  if (c.isBundle && Array.isArray(c.bundleIds)) {
    o.bundleCovers = c.bundleIds.slice(0, 5).map(id => {
      const m = store.comic(id);
      return m && !m.lost && m.cover ? '/thumb?id=' + encodeURIComponent(id) : '';
    }).filter(Boolean);
    o.bundleCount = c.bundleIds.length;
  }
  return o;
}

/* ---------------- 合集（用户手动把多部作品整合成一部） ----------------
 * 合集是一条 isBundle=true 的虚拟作品记录，成员作品原样保留、只在列表里隐藏
 * （inBundleId 指向合集 id）。不移动、不复制、不删任何磁盘文件；解散即恢复。 */
let visibleCache = { rev: -1, list: [] };
function visibleComics() {
  // 合集成员不再单独出现在书库/首页/统计里；合集本身仍然是一「部」作品。
  // 已归入「抓取失败库」的作品也从书库移出，只在左栏失败栏里出现（不然会同时挂在两处）。
  // 已标重复（检视库）的作品同理：只在检视库出现，不再泄漏到书库/首页显示成空卡。
  if (visibleCache.rev !== store.revision) {
    visibleCache = { rev: store.revision, list: store.comics.filter(c => !c.inBundleId && !c.inFailed && !c.inDuplicates) };
  }
  return visibleCache.list;
}
function bundleMembers(bundle) {
  if (!bundle || !bundle.isBundle || !Array.isArray(bundle.bundleIds)) return [];
  return bundle.bundleIds.map(id => store.comic(id)).filter(Boolean);
}
/** 把成员标签并集写进合集记录做快照。展示/搜索/筛选仍以 store.withBundleTags 的实时派生为准。 */
function snapshotBundleMeta(bundle) {
  const u = store.withBundleTags(bundle);
  for (const k of ['tags', 'authors', 'characters', 'works']) bundle[k] = u[k];
}
/** 无效标签库变动会改到成员字段，顺手把磁盘里的合集标签快照也同步一遍。 */
function refreshBundleSnapshots() {
  for (const c of store.comics) if (c.isBundle) snapshotBundleMeta(c);
}
/** 建/改合集时把其中的抓取失败件移出失败库（只是虚拟分类，文件一动不动）。
 *  理由：合集本身就是「这一部作品的多个版本」，标签从成员并集继承，
 *  成员不必各自再抓一份完整元数据；留在失败库里反而会让同一份作品同时挂在两处。 */
function releaseFailedMembers(ids) {
  const failedIds = (ids || []).filter(id => { const c = store.comic(id); return c && c.inFailed; });
  if (!failedIds.length) return 0;
  try { return restoreFailed(failedIds).restored.length; }
  catch (e) { console.error('合集成员移出失败库失败', e.message); return 0; }
}
function validateBundleIds(ids, exceptId = '') {
  const clean = (Array.isArray(ids) ? ids : []).map(String);
  if (clean.length < 2) throw new Error('合集至少需要 2 部作品');
  if (clean.length > 100) throw new Error('一个合集最多 100 部作品');
  if (new Set(clean).size !== clean.length) throw new Error('同一部作品不能重复加入合集');
  for (const id of clean) {
    const c = store.comic(id);
    if (!c) throw new Error('作品不存在：' + id);
    if (c.lost) throw new Error('失联作品不能加入合集：' + c.title);
    // 抓取失败库里的作品允许直接建合集：合集代表「这一部作品」，标签/作者/登场人物/作品
    // 都从成员并集继承，成员不必各自再抓一份完整元数据；加入时会把它们移出失败库（见 releaseFailedMembers）。
    if (c.inDuplicates) throw new Error('检视库里的重复作品不能加入合集：' + c.title);
    if (c.isBundle) throw new Error('合集不能再套合集');
    if (c.inBundleId && c.inBundleId !== exceptId) throw new Error('「' + c.title + '」已在其他合集里，请先解散原合集');
  }
  // 同一个磁盘目录可能因为「扫描 + 压缩包导入」留下多条记录。加入合集时一并纳入，
  // 否则正主进了合集、影子还留在书库和最近添加里，看起来就像「移进合集却还在显示」。
  const paths = new Set(clean.map(id => String(store.comic(id)?.path || '').toLowerCase()).filter(Boolean));
  for (const c of store.comics) {
    if (c.lost || c.isBundle || c.inDuplicates || clean.includes(c.id)) continue;
    if (c.inBundleId && c.inBundleId !== exceptId) continue;
    if (paths.has(String(c.path || '').toLowerCase())) clean.push(c.id);
  }
  if (clean.length > 100) throw new Error('一个合集最多 100 部作品（含同一目录的重复记录）');
  return clean;
}
function createBundle(body) {
  const ids = validateBundleIds(body.ids);
  const first = store.comic(ids[0]);
  const title = String(body.title || '').trim() || (first.title || '未命名合集') + '（合集）';
  if (title.length > 120) throw new Error('合集名称不能超过 120 个字符');
  const bundle = {
    id: idFrom('bundle:' + nowISO() + ':' + Math.random()),
    title, isBundle: true, bundleIds: ids,
    // 封面沿用第一话的缓存键：/thumb?id=<合集id> 由前端堆叠渲染，这里不单独存图。
    cover: first.cover || '', pageCount: ids.reduce((n, id) => n + (store.comic(id)?.pageCount || 0), 0),
    addedAt: nowISO(), metaSource: 'bundle', favorite: false, tags: [], authors: [], characters: [], works: []
  };
  store.data.comics.push(bundle);
  for (const id of ids) store.comic(id).inBundleId = bundle.id;
  snapshotBundleMeta(bundle); // 标签/作者/登场人物/作品 = 成员并集
  const released = releaseFailedMembers(ids);
  store.save();
  return { bundle, released };
}
function editBundle(bundle, body) {
  const ids = validateBundleIds(body.ids, bundle.id);
  const title = String(body.title || '').trim();
  if (!title) throw new Error('合集名称不能为空');
  if (title.length > 120) throw new Error('合集名称不能超过 120 个字符');
  const oldIds = [...(bundle.bundleIds || [])];
  for (const id of oldIds) { const m = store.comic(id); if (m && m.inBundleId === bundle.id) delete m.inBundleId; }
  bundle.bundleIds = ids;
  bundle.title = title;
  const first = store.comic(ids[0]);
  bundle.cover = first?.cover || '';
  bundle.pageCount = ids.reduce((n, id) => n + (store.comic(id)?.pageCount || 0), 0);
  for (const id of ids) store.comic(id).inBundleId = bundle.id;
  snapshotBundleMeta(bundle); // 成员变动后同步标签并集
  const released = releaseFailedMembers(ids);
  store.save();
  return { bundle, released };
}
function dissolveBundle(bundle) {
  const ids = [...(bundle.bundleIds || [])];
  for (const id of ids) { const m = store.comic(id); if (m && m.inBundleId === bundle.id) delete m.inBundleId; }
  store.removeComic(bundle.id);
  // removeComic 会 save 一次，这里成员标记在其之前已改好，落盘即生效。
  return ids.length;
}

function fileUrl(abs) {
  return abs ? '/media?p=' + encodeURIComponent(abs) : '';
}

/** 文件夹名安全清洗：去掉 Windows 非法字符、控制字符、首尾空格与点，防止路径穿越。 */
function sanitizeFolderName(s) {
  return String(s ?? '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 180).trim();
}

/**
 * 比对弹窗里「编辑作品信息」：把改动真正落到磁盘文件夹名上。
 *  - 只改同目录下的文件夹名，保留 comic.id（避免书签/duplicateOf 等引用断裂）；
 *  - 以 parseFolderName(新名) 的结果回填 title/code，保证刷新后解析一致，
 *    既不会被改回旧名，也不会因 id 变化被误判失联或重复新建；
 *  - 同步 originalPath 的 basename，让检视库还原/回收站还原仍用新名字。
 */
function editComicInfo(c, body) {
  if (!c || c.lost || c.recycledPath) throw new Error('该作品已失联或已在回收站，无法编辑');
  const oldPath = c.path;
  if (!oldPath || !fs.existsSync(oldPath) || !fs.statSync(oldPath).isDirectory()) throw new Error('该作品的文件夹不存在，无法重命名');
  if (isReservedAppPath(oldPath)) throw new Error('这是软件程序目录，不能修改');

  // 防呆：从比对弹窗发起时，只允许编辑本次比对的正主或移出件。
  const dup = body.dupId ? store.comic(String(body.dupId)) : null;
  if (dup && dup.inDuplicates && c.id !== dup.id && c.id !== dup.duplicateOf) {
    throw new Error('只能编辑本次比对的正主或移出件');
  }

  const folderName = sanitizeFolderName(body.folderName);
  if (!folderName) throw new Error('文件夹名不能为空');
  const parent = path.dirname(oldPath);
  const dest = path.join(parent, folderName);
  const renamed = path.resolve(dest).toLowerCase() !== path.resolve(oldPath).toLowerCase();
  if (renamed && fs.existsSync(dest)) throw new Error('目标文件夹名已存在，请换一个（同名会冲突）');

  // 抓取来的元数据（可选）：补齐标签/作者/简介等，但不覆盖用户确认的作品名。
  // 空数组一律不传，避免把用户已有的标签/作者清掉（replaceLists 会整体替换）。
  if (body.meta && typeof body.meta === 'object') {
    const meta = { description: String(body.meta.description || ''), uploader: String(body.meta.uploader || '') };
    for (const k of ['tags', 'authors', 'characters', 'works']) {
      if (Array.isArray(body.meta[k]) && body.meta[k].length) meta[k] = body.meta[k].map(String);
    }
    applyFetched(c, meta, 'online', { replaceLists: true });
    c.metaFetchedAt = nowISO();
    if (body.meta.publishDate) c.publishDate = String(body.meta.publishDate);
  }

  if (renamed) {
    try { fs.renameSync(oldPath, dest); }
    catch (e) { throw new Error('重命名文件夹失败：' + (e.message || '文件被占用或无权限')); }
    const { pages, chapters } = collectPages(dest);
    c.path = dest; c.folderPath = dest; c.folderName = folderName;
    if (pages.length) { c.cover = pages[0]; c.pageCount = pages.length; c.chapters = chapters; }
    if (c.originalPath) c.originalPath = path.join(path.dirname(c.originalPath), folderName);
  }

  // 以文件夹名为准：作品名/禁漫号与磁盘保持一致，刷新后不会被解析结果覆盖。
  const parsed = parseFolderName(folderName);
  c.title = parsed.title || String(body.title || c.title || '').trim() || c.title;
  c.code = parsed.code || String(body.code || c.code || '').trim();
  c.metaSource = 'manual'; c.metaUpdatedAt = nowISO();
  store.save();
  return { comic: publicComic(c), renamed, folderName, title: c.title, code: c.code };
}

/**
 * 搜索归一化：NFKC 把全角问号/英数字/半角片假名折成统一写法，再去掉标点与符号
 * （「」、？/?、・、_、[] 等），折叠空白并小写。
 * 同一系列的分册标题常混用全角「？」与半角「?」、有无引号、有无副标题，
 * 逐字包含匹配会把「搜索完整标题」变成只命中其中一部，所以两边都要归一化。
 */
function normSearch(v) {
  return String(v ?? '').normalize('NFKC').toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, '').replace(/\s+/g, ' ').trim();
}

// 搜索原文归一化是长库查询的主要 CPU 开销：同一部作品只在数据版本变化后重算。
let searchCache = { rev: -1, values: new Map() };
function searchHay(c) {
  if (searchCache.rev !== store.revision) searchCache = { rev: store.revision, values: new Map() };
  const cacheKey = c.id || c; // 正常记录用 id；测试/临时对象没有 id 时按对象身份区分
  if (searchCache.values.has(cacheKey)) return searchCache.values.get(cacheKey);
  // 双语标题：中文主名和日文原名分别进检索池，两个名字都能搜到；
  // 用空格隔开而不是整串归一，避免归一化去掉竖线后产生跨段误命中。
  const bilingual = splitBilingualTitle(c.title);
  const hay = normSearch([bilingual.title, bilingual.altTitle, c.altTitle,
    c.folderName, c.code, c.description, c.uploader,
    ...(c.tags || []), ...(c.authors || []), ...(c.characters || []), ...(c.works || [])].join(' '));
  searchCache.values.set(cacheKey, hay);
  return hay;
}
function queryTerms(q) {
  // 纯标点关键词归一化后会变空，此时退回字面匹配，别突然放开成全库。
  return (normSearch(q) || String(q ?? '').toLowerCase().trim()).split(' ').filter(Boolean);
}
function matchQuery(c, q, terms = null) {
  if (!q) return true;
  const hay = searchHay(c);
  return (terms || queryTerms(q)).every(w => hay.includes(w));
}

function sortComics(list, sort) {
  const a = [...list];
  // 历史数据里个别记录可能缺 title/addedAt，排序前统一转字符串，避免 localeCompare 抛错整页加载失败。
  const str = v => String(v ?? '');
  switch (sort) {
    case 'title': return a.sort((x, y) => str(x.title).localeCompare(str(y.title), 'zh'));
    case 'rating': return a.sort((x, y) => (y.rating || 0) - (x.rating || 0) || str(y.addedAt).localeCompare(str(x.addedAt)));
    case 'pages': return a.sort((x, y) => (y.pageCount || 0) - (x.pageCount || 0));
    case 'views': return a.sort((x, y) => (y.views || 0) - (x.views || 0));
    case 'random': {
      // Fisher–Yates：sort(() => Math.random() - 0.5) 的比较器不一致，分布明显偏向原顺序，
      // 「换一批」容易反复出现同一批前排作品。洗牌才是等概率排列。
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const t = a[i]; a[i] = a[j]; a[j] = t;
      }
      return a;
    }
    case 'oldest': return a.sort((x, y) => str(x.addedAt).localeCompare(str(y.addedAt)));
    default: return a.sort((x, y) => str(y.addedAt).localeCompare(str(x.addedAt)));
  }
}

/** 列表过滤+排序结果按「数据版本 + 过滤条件」缓存，翻页不再对 2500+ 条重排。
 *  分页参数不进 key：这里返回的是全量有序结果，切片在调用处做。 */
let queryCache = { rev: -1, key: '', list: null };
function queryKey(params) {
  return ['q', 'tag', 'tagField', 'author', 'favorite', 'collection', 'folder', 'tagMode', 'sort']
    .map(k => k + '=' + (params.get(k) || '')).join('&');
}
/** tagField 白名单：只允许按作品自身的元数据字段过滤，避免任意字段被拼进来。 */
const TAG_FIELD_KEYS = { tags: 'tags', characters: 'characters', works: 'works', authors: 'authors', shelfTags: 'shelfTags' };
function queryComics(params) {
  const sort = params.get('sort') || 'added';
  const key = queryKey(params);
  if (sort !== 'random' && queryCache.list && queryCache.rev === store.revision && queryCache.key === key) {
    return queryCache.list;
  }
  const q = params.get('q') || '';
  const tag = params.get('tag') || '';
  // 失联作品默认隐藏（文件夹已从磁盘消失，等待恢复或清理）；回收站/书签视图各自单独取，不受影响。
  // 合集成员也隐藏：整合成一部后书库只显示合集，成员本身仍可经合集详情访问。
  // 但「带搜索词或标签筛选」时要把抓取失败库的作品也纳入：这是找记录，用户搜一个明明还在盘上的
  // 禁漫号、或点标签云里的标签，却得到空结果，会以为文件丢了。浏览（无任何筛选）仍按
  // visibleComics() 隐藏失败件，避免同一部作品同时挂在书库和失败栏。
  // 检视库（已标重复）的作品无论是否带搜索词都不进书库列表：它们只在左栏「重复检视库」里出现，
  // 否则纯影子记录（无文件夹无封面）会泄漏到书库显示成「无封面」空卡。
  //
  // 但左栏「重复检视库」本身是个真实文件夹，前端点它就是 view=folder&folder=<duplicates 目录>。
  // 这里必须按「这个 folder 就是检视库」放行 inDuplicates 记录，否则点进去一部都不显示
  // （列表把 inDuplicates 全排除了，等于自己把自己清空）。
  const folderParamRaw = params.get('folder') || '';
  const dupFolder = !!folderParamRaw && (store.folders || []).some(f => f.isDuplicates
    && String(f.path || '').toLowerCase() === folderParamRaw.toLowerCase());
  const pool = dupFolder
    ? store.comics.filter(c => c.inDuplicates)
    : ((q || tag) ? store.comics.filter(c => !c.inBundleId && !c.inDuplicates) : visibleComics());
  // 检视库不按 lost 过滤：失联的重复件也要能被看到并处理（listDuplicates 也是全量列出的）。
  let list = (dupFolder ? pool : pool.filter(c => !c.lost))
    // 合集的标签来自成员并集：搜索与标签筛选都要能看到这些继承来的标签。
    .map(c => store.withBundleTags(c));
  const author = params.get('author') || '';
  const fav = params.get('favorite');
  const collection = params.get('collection') || '';
  const folder = params.get('folder') || '';
  const tagMode = params.get('tagMode') || 'comic';
  const tagField = params.get('tagField') || '';
  if (q) {
    const terms = queryTerms(q); // 关键词也只归一化一次，不再对每部作品重复处理
    list = list.filter(c => matchQuery(c, q, terms));
  }
  if (collection) list = list.filter(c => c.favorite && (c.collectionId || 'default') === collection);
  if (folder && !dupFolder) list = list.filter(c => inFolder(c, folder));
  if (tag) {
    // 默认按分类标签；tagField 指定时查对应字段（登场人物 / 作品 / 作者 / 书架标签）。
    // tagMode=shelf 是旧入口，保持兼容。
    const fieldKey = TAG_FIELD_KEYS[tagField] || (tagMode === 'shelf' ? 'shelfTags' : 'tags');
    const needle = tag.toLowerCase();
    list = list.filter(c => (c[fieldKey] || []).some(t => String(t).toLowerCase() === needle));
  }
  if (author) list = list.filter(c => (c.authors || []).some(a => a.toLowerCase() === author.toLowerCase()));
  if (fav === 'true' || fav === '1') list = list.filter(c => c.favorite);
  const out = sortComics(list, sort);
  if (sort !== 'random') queryCache = { rev: store.revision, key, list: out };
  return out;
}

/** 书签列表：按添加时间倒序，附带作品快照用于书签栏展示（失联/无记录也能显示）。 */
function bookmarksPayload() {
  return [...store.bookmarks].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).map(b => {
    const c = store.comic(b.comicId);
    return { ...b, comic: c ? { id: c.id, title: c.title, coverUrl: publicComic(c).coverUrl, pageCount: c.pageCount, lost: !!c.lost } : null };
  });
}

function previewEntry(e, batchConflict) {
  const conflict = batchConflict || store.comics.find(c => !c.lost && (c.id === e.id || sameWork(e, c)));
  return {
    id: e.id, title: e.title, code: e.code, folderName: e.folderName,
    pageCount: e.pageCount, coverUrl: fileUrl(e.cover), bracketTags: e.bracketTags,
    conflict: conflict ? { id: conflict.id, title: conflict.title, folderName: conflict.folderName, inBatch: !!batchConflict } : null
  };
}

async function handle(req, res, u) {
  const p = u.pathname;
  const method = req.method.toUpperCase();
  // 背景图片上传走原始二进制请求体（不受 JSON 8MB 限制，也不做 JSON.parse）；
  // 其余接口保持原来的 JSON 解析。
  const rawBgUpload = p === '/api/settings/bg-image' && method === 'POST'
    && /^(image\/|application\/octet-stream)/i.test(String(req.headers['content-type'] || ''));
  const body = (method === 'POST' || method === 'PATCH' || method === 'PUT') && !rawBgUpload ? await readBody(req) : {};

  /* ---------------- 额外功能插件包 ---------------- */
  if (p === '/api/plugins' && method === 'GET') {
    return sendJson(res, 200, pluginManager.status());
  }
  if (p === '/api/plugins/extra-fetch/install' && method === 'POST') {
    try { return sendJson(res, 200, await pluginManager.install()); }
    catch (e) { return sendJson(res, 502, { error: e.message || '插件安装失败' }); }
  }
  if (p === '/api/plugins/extra-fetch' && method === 'DELETE') {
    try { return sendJson(res, 200, pluginManager.uninstall()); }
    catch (e) { return sendJson(res, 500, { error: e.message || '插件删除失败' }); }
  }
  if (p === '/api/plugins/extra-fetch/asset' && method === 'GET') {
    const name = String(u.searchParams.get('file') || '');
    const buf = pluginManager.asset(name);
    if (!buf) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': name.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8',
      'Content-Length': buf.length, 'Cache-Control': 'no-cache'
    });
    return res.end(buf);
  }
  // 批量抓取 / 失败重抓接口由插件提供：没装插件就明确 404，不再有隐藏入口。
  if (p.startsWith('/api/metadata/batch-') || p === '/api/failed/retry') {
    const plugin = pluginManager.handler();
    if (!plugin || typeof plugin.handle !== 'function') {
      return sendJson(res, 404, { error: '批量抓取 / 自动抓取插件未安装，请在「额外设置」里安装插件包' });
    }
    const out = await plugin.handle(req, res, u, body);
    if (out) return out;
  }

  if (p === '/api/bootstrap' && method === 'GET') {
    return sendJson(res, 200, bootstrapPayload());
  }

  // 关闭阅读器时调用：把节流中的进度立即落盘。
  if (p === '/api/flush' && method === 'POST') {
    const wasDirty = store._dirty;
    store.flushSave();
    return sendJson(res, 200, { flushed: !!wasDirty });
  }

  // 前端回填缩略图：/thumb 缺缓存时流式回退原图，前端用已解码的图在画布上缩到 220px 后传回。
  // 生成放在渲染进程（浏览器图像解码天然异步），主进程不再被 nativeImage 同步解码卡住。
  if (p === '/api/thumb' && method === 'POST') {
    const id = String(body.id || '');
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || !store.comic(id)) return sendJson(res, 404, { error: '作品不存在' });
    const m = /^data:image\/jpeg;base64,(.+)$/s.exec(String(body.jpeg || ''));
    if (!m) return sendJson(res, 400, { error: '只接受 jpeg dataURL' });
    let buf;
    try { buf = Buffer.from(m[1], 'base64'); } catch (_) { buf = null; }
    // 220px 封面正常只有几十 KB；超半 MB 或不是 JPEG 魔数的一律拒绝。
    if (!buf || buf.length < 128 || buf.length > 512 * 1024 || buf[0] !== 0xFF || buf[1] !== 0xD8) {
      return sendJson(res, 400, { error: '图片数据无效' });
    }
    const fp = thumbPath(id);
    if (!fs.existsSync(fp)) { // 已有缓存直接复用：幂等，重复回填无副作用
      try {
        fs.mkdirSync(THUMBS_DIR, { recursive: true });
        const tmp = fp + '.tmp';
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, fp);
      } catch (e) { return sendJson(res, 500, { error: '写入缩略图失败：' + e.message }); }
    }
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/reader-themes' && method === 'GET') {
    return sendJson(res, 200, { themes: store.data.readerThemes });
  }
  if (p === '/api/reader-themes' && method === 'POST') {
    const name = String(body.name || '').trim();
    const color = String(body.color || '').trim();
    if (!name) return sendJson(res, 400, { error: '方案名称不能为空' });
    if (!/^#[0-9a-f]{6}$/i.test(color)) return sendJson(res, 400, { error: '颜色格式不正确' });
    let t = store.data.readerThemes.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (t) t.color = color;
    else {
      t = { id: idFrom('reader-theme:' + name + ':' + nowISO() + Math.random()), name, color, createdAt: nowISO() };
      store.data.readerThemes.push(t);
    }
    store.save();
    return sendJson(res, 200, { themes: store.data.readerThemes, theme: t });
  }
  if (p === '/api/reader-themes' && method === 'DELETE') {
    const id = String(u.searchParams.get('id') || '');
    const before = store.data.readerThemes.length;
    store.data.readerThemes = store.data.readerThemes.filter(x => x.id !== id);
    if (store.settings.readerThemeId === id) store.settings.readerThemeId = '';
    if (store.data.readerThemes.length !== before) store.save();
    return sendJson(res, 200, { themes: store.data.readerThemes });
  }
  if (p === '/api/reader-themes/apply' && method === 'POST') {
    const t = store.data.readerThemes.find(x => x.id === String(body.id || ''));
    if (!t) return sendJson(res, 404, { error: '方案不存在' });
    Object.assign(store.settings, { readerBg: t.color, readerBgEnabled: true, readerThemeId: t.id });
    store.save();
    return sendJson(res, 200, { settings: publicSettings(), themes: store.data.readerThemes });
  }

  if (p === '/api/comics' && method === 'GET') {
    const list = queryComics(u.searchParams);
    const total = list.length;
    // 搜索命中里有多少部属于「抓取失败库」：前端据此提示，避免用户以为这些记录丢了。
    const failedCount = list.filter(c => c.inFailed).length;
    // 不传 page 时保持原来的全量返回；传 page 时按 limit 切片，页码自动钳制到有效范围
    const rawPage = u.searchParams.get('page');
    if (rawPage === null) return sendJson(res, 200, { total, failedCount, items: list.map(c => publicComic(c)) });
    const limit = Math.max(1, Math.min(500, Number(u.searchParams.get('limit')) || 100));
    const rawCols = u.searchParams.get('cols');
    const cols = rawCols === null ? 0 : Math.max(1, Math.min(limit, Number(rawCols) || 0));
    const ranges = cols ? alignedRanges(total, cols, limit) : null;
    const pages = ranges ? ranges.length : Math.max(1, Math.ceil(total / limit));
    const nPage = Number(rawPage);
    const page = Math.max(1, Math.min(Number.isFinite(nPage) ? Math.floor(nPage) || 1 : 1, pages));
    const [from, to] = ranges ? ranges[page - 1] : [(page - 1) * limit, page * limit];
    const pageItems = list.slice(from, to);
    // 缺缓存的封面由前端解码后回填（POST /api/thumb），后端不再排队生成。
    return sendJson(res, 200, {
      total, failedCount, page, pages, limit,
      items: pageItems.map(c => publicComic(c))
    });
  }

  if (p === '/api/home' && method === 'GET') {
    const all = visibleComics().filter(c => !c.lost);
    const take = windowPerRow();
    // 高分榜 / 收藏 / 随机推荐各一行；最近添加默认四行，前端「查看更多」每次加两行，
    // 由 recent/random 参数按行数要数据，避免一次把整个书库下发给首页。
    const want = (key, fallback) => {
      const raw = Number(u.searchParams.get(key));
      return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
    };
    const recentTake = Math.min(all.length, Math.max(take, want('recent', take * 4)));
    const randomTake = Math.min(all.length, Math.max(1, want('random', take)));
    // 高分榜只认「已发表书评」的评分：只点星星没发表书评、或书评被删掉，都不该继续留在榜上。
    const byAdded = sortComics(all, 'added'); // 最近添加与收藏共用一次排序，不再对同一库排两遍
    const topRated = sortComics(all.filter(c => c.rating > 0 && (c.reviews || []).length > 0), 'rating').slice(0, take).map(c => publicComic(c));
    const newlyAdded = byAdded.slice(0, recentTake).map(c => publicComic(c));
    const favorites = byAdded.filter(c => c.favorite).slice(0, take).map(c => publicComic(c));
    const random = (() => {
      const pool = (u.searchParams.get('pool') || '').split(',').filter(Boolean);
      const picked = pool.length ? pool.map(id => store.comic(id)).filter(c => c && !c.lost) : sortComics(all, 'random').slice(0, randomTake);
      return picked.slice(0, randomTake).map(c => publicComic(c));
    })();
    // 首页封面（含合集前 5 张成员封面）缺缓存时同样由前端解码后回填，后端不再排队生成，
    // 主进程保持空闲，滚动加载不再被同步解码打断。
    return sendJson(res, 200, {
      recentTotal: all.length, // 「最近添加」还能再展开多少，前端据此决定是否显示「查看更多」
      topRated, newlyAdded, favorites, random
    });
  }

  /* 个人中心编辑资料：只允许改名字 / 头像 / 个性签名三项，其余用户数据不开放写入。
     头像由前端裁成 256px 正方形 JPEG 的 dataURL 后随库文件一起持久化，不依赖本地图片路径。 */
  if (p === '/api/profile' && method === 'POST') {
    const name = String(body.name ?? '').trim().slice(0, 40);
    const signature = String(body.signature ?? '').trim().slice(0, 120);
    const avatar = String(body.avatar ?? '').trim();
    if (!name) return sendJson(res, 400, { error: '名字不能为空' });
    if (avatar && !/^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(avatar))
      return sendJson(res, 400, { error: '头像格式无效' });
    if (avatar.length > 600 * 1024) return sendJson(res, 400, { error: '头像图片过大' });
    store.data.user = { ...(store.data.user || {}), name, avatar, signature };
    store.save();
    return sendJson(res, 200, { user: store.data.user });
  }

  if (p === '/api/profile' && method === 'GET') {
    const all = visibleComics().filter(c => !c.lost);
    const reviews = [];
    // 书评是用户数据，失联作品的也保留展示；但数字统计一律按可见作品计算。
    for (const c of store.comics) for (const r of c.reviews || []) reviews.push({ ...r, comic: publicComic(c) });
    reviews.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return sendJson(res, 200, {
      user: store.data.user,
      favorites: sortComics(all.filter(c => c.favorite), 'added').map(c => publicComic(c)),
      reviews,
      stats: {
        comics: all.length,
        favorites: all.filter(c => c.favorite).length,
        reviews: reviews.length,
        avgRating: (() => { const r = all.filter(c => c.rating > 0 && (c.reviews || []).length); return r.length ? +(r.reduce((s, c) => s + c.rating, 0) / r.length).toFixed(1) : 0; })()
      }
    });
  }

  /* ---------- 合集：创建 / 编辑 / 解散 / 成员 / 候选 ---------- */
  if (p === '/api/bundles' && method === 'POST') {
    try {
      const { bundle: b, released } = createBundle(body);
      return sendJson(res, 200, {
        bundle: publicComic(b, true),
        message: `已把 ${b.bundleIds.length} 部作品整合成合集` + (released ? `，其中 ${released} 部已移出抓取失败库` : '')
      });
    } catch (e) { return sendJson(res, 400, { error: e.message }); }
  }
  if (p === '/api/bundles/edit' && method === 'POST') {
    const b = store.comic(String(body.id || ''));
    if (!b || !b.isBundle) return sendJson(res, 404, { error: '合集不存在' });
    try {
      const { bundle: edited, released } = editBundle(b, body);
      return sendJson(res, 200, {
        bundle: publicComic(edited, true),
        message: '合集已更新' + (released ? `，其中 ${released} 部已移出抓取失败库` : '')
      });
    } catch (e) { return sendJson(res, 400, { error: e.message }); }
  }
  if (p === '/api/bundles/dissolve' && method === 'POST') {
    const b = store.comic(String(body.id || ''));
    if (!b || !b.isBundle) return sendJson(res, 404, { error: '合集不存在' });
    const n = dissolveBundle(b);
    return sendJson(res, 200, { removed: n, title: b.title, message: `已解散合集，${n} 部作品已回到书库` });
  }
  const bundleMembersRoute = p.match(/^\/api\/bundles\/([^/]+)\/members$/);
  if (bundleMembersRoute && method === 'GET') {
    const b = store.comic(decodeURIComponent(bundleMembersRoute[1]));
    if (!b || !b.isBundle) return sendJson(res, 404, { error: '合集不存在' });
    return sendJson(res, 200, {
      total: (b.bundleIds || []).length,
      items: bundleMembers(b).map((m, i) => ({ ...publicComic(m), order: i + 1 }))
    });
  }
  if (p === '/api/bundles/candidates' && method === 'GET') {
    // 制作/编辑合集时的候选：排除失联、合集本身、已在其他合集的作品、以及当前作品本体（self）；支持标题/禁漫号搜索。
    const q = (u.searchParams.get('q') || '').trim().toLowerCase();
    const exceptId = u.searchParams.get('except') || '';
    const selfId = u.searchParams.get('self') || '';
    const limit = Math.max(1, Math.min(200, Number(u.searchParams.get('limit')) || 80));
    // 检视库里的重复件不该进合集：它同时带 inDuplicates，加入后会既在检视库又在合集，状态错乱。
    // 抓取失败件则允许选：合集代表整部作品、标签从成员并集继承，加入时会自动移出失败库。
    let list = store.comics.filter(c => !c.lost && !c.inDuplicates && !c.isBundle && c.id !== selfId && (!c.inBundleId || c.inBundleId === exceptId));
    if (q) list = list.filter(c => matchQuery(c, q));
    list = sortComics(list, 'added').slice(0, limit);
    return sendJson(res, 200, { total: list.length, items: list.map(c => publicComic(c)) });
  }

  if (p === '/api/comics/move' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const col = store.collection(String(body.collectionId || ''));
    if (!col) return sendJson(res, 400, { error: '目标收藏夹不存在' });
    const titles = [], failed = [];
    for (const id of ids) {
      const c = store.comic(id);
      if (!c || !c.favorite || c.lost) { failed.push({ id, title: c?.title || '', error: '作品未收藏或已失联' }); continue; }
      c.collectionId = col.id; titles.push(c.title);
    }
    if (titles.length) store.save();
    return sendJson(res, 200, { moved: titles.length, titles, failed, collectionId: col.id });
  }

  const rec = p.match(/^\/api\/comics\/([^/]+)\/recommendations$/);
  if (rec && method === 'GET') {
    const c = store.comic(decodeURIComponent(rec[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    // 只跟可见作品互相推荐：合集与成员都不该出现在推荐池里，避免点推荐串到合集成员。
    // 池子里的合集也要套上继承来的标签，合集之间才能互相算相似。
    const pool = visibleComics().map(x => store.withBundleTags(x));
    // 合集自身的标签就是各分册标签的并集（withBundleTags 已派生好），直接拿来算相似。
    const ownTags = c.isBundle ? store.withBundleTags(c).tags : undefined;
    let matches = recommend(c, pool, ownTags);
    const limit = Math.max(1, Math.min(200, Number(u.searchParams.get('limit')) || 100));
    // 目标作品一个分类标签都没有（或书库里没人跟它撞标签）时，按用户要求退化为随机推荐，
    // 不再只甩一句「暂无相似」。随机结果仍只取可见作品、排除自身，交给前端按批号继续洗牌。
    const fallback = matches.length === 0;
    if (fallback) {
      const rest = pool.filter(x => x.id !== c.id && !x.lost);
      for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = rest[i]; rest[i] = rest[j]; rest[j] = tmp;
      }
      matches = rest.slice(0, limit).map(comic => ({
        comic, sharedCount: 0, sharedTags: [], similarity: 0
      }));
    }
    return sendJson(res, 200, {
      total: matches.length,
      fallback,
      items: matches.slice(0, limit).map(m => ({
        ...publicComic(m.comic), sharedCount: m.sharedCount, sharedTags: m.sharedTags,
        similarity: Number(m.similarity.toFixed(4)), fallback
      }))
    });
  }

  const detail = p.match(/^\/api\/comics\/([^/]+)$/);
  if (detail && method === 'GET') {
    const c = store.comic(decodeURIComponent(detail[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const out = publicComic(c, true);
    // 成员详情里回传所属合集，便于显示「返回合集」；合集详情回传分册清单。
    if (c.inBundleId) {
      const b = store.comic(c.inBundleId);
      if (b) out.bundleInfo = { id: b.id, title: splitBilingualTitle(b.title).title, order: (b.bundleIds || []).indexOf(c.id) + 1, total: (b.bundleIds || []).length };
    }
    if (c.isBundle) out.bundleItems = bundleMembers(c).map((m, i) => ({
      ...publicComic(m), order: i + 1, pages: m.pageCount || 0
    }));
    return sendJson(res, 200, out);
  }

  if (detail && method === 'DELETE') {
    const c = store.comic(decodeURIComponent(detail[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const removed = store.removeComic(c.id);
    return sendJson(res, 200, { removed, title: c.title });
  }

  if (p === '/api/comics/batch-delete' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const titles = ids.map(id => store.comic(id)).filter(Boolean).map(c => c.title);
    const removed = store.removeComics(ids);
    return sendJson(res, 200, { removed, titles });
  }

  if (p === '/api/comics/unfavorite' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const titles = [];
    for (const id of ids) {
      const c = store.comic(id);
      if (c && c.favorite) { c.favorite = false; delete c.collectionId; titles.push(c.title); }
    }
    if (titles.length) store.save();
    return sendJson(res, 200, { unfavorited: titles.length, titles });
  }

  if (p === '/api/comics/recycle' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    return sendJson(res, 200, recycleIds(ids));
  }

  if (p === '/api/bookmarks' && method === 'GET') {
    return sendJson(res, 200, { items: bookmarksPayload() });
  }
  if (p === '/api/bookmarks' && method === 'POST') {
    const reason = String(body.reason ?? '').trim().slice(0, 500);
    // 带 id 只改原因；否则按「作品 + 页码」新增或覆盖，保证同一页只有一个书签
    if (body.id) {
      const b = store.bookmarks.find(x => x.id === String(body.id));
      if (!b) return sendJson(res, 404, { error: '书签不存在' });
      b.reason = reason; b.updatedAt = nowISO();
      store.save();
      return sendJson(res, 200, { items: bookmarksPayload(), bookmark: b });
    }
    const comicId = String(body.comicId || ''), page = Number(body.page);
    const c = store.comic(comicId);
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    if (c.lost) return sendJson(res, 400, { error: '失联作品无法添加书签' });
    if (!Number.isInteger(page) || page < 0 || page >= c.pageCount) return sendJson(res, 400, { error: '页码超出范围' });
    let b = store.bookmarks.find(x => x.comicId === comicId && x.page === page);
    if (b) { b.reason = reason; b.updatedAt = nowISO(); }
    else {
      b = { id: idFrom('bookmark:' + comicId + ':' + page), comicId, page, reason, createdAt: nowISO() };
      store.bookmarks.push(b);
    }
    store.save();
    return sendJson(res, 200, { items: bookmarksPayload(), bookmark: b });
  }
  if (p === '/api/bookmarks' && method === 'DELETE') {
    const id = String(u.searchParams.get('id') || '');
    const before = store.bookmarks.length;
    store.data.bookmarks = store.bookmarks.filter(x => x.id !== id);
    if (store.bookmarks.length !== before) store.save();
    return sendJson(res, 200, { items: bookmarksPayload(), removed: before - store.bookmarks.length });
  }

  if (p === '/api/recycle' && method === 'GET') {
    return sendJson(res, 200, listRecycle());
  }
  if (p === '/api/recycle/restore' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    return sendJson(res, 200, restoreIds(ids));
  }
  if (p === '/api/recycle/purge' && method === 'POST') {
    const ids = Array.isArray(body.ids) && body.ids.length ? body.ids.map(String) : null;
    return sendJson(res, 200, purgeIds(ids));
  }

  const action = p.match(/^\/api\/comics\/([^/]+)\/(rate|review|favorite|like|meta|bundleMeta|progress|cover|refresh|shelfTag|habit|fetch-metadata)$/);
  if (action && method === 'POST') {
    const c = store.comic(decodeURIComponent(action[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const what = action[2];
    let codeNote = ''; // 站点改号等需要告诉用户的一句话
    let renamedFolder = false; // 磁盘文件夹是否真的换了名字（编辑改名 / 抓取tag 一键改名）
    let renameNote = ''; // 一键改名成功后给用户看的提示
    let authNote = '';   // 本次抓取是否带登录态（登录后站点才给部分字段）
    // 阅读进度：翻页时高频触发。只改内存 + 节流写盘，且跳过 collectPages（不扫描几百页目录），
    // 避免每翻一页就同步写 3.1MB 并遍历磁盘——这是书库大时阅读卡顿的主因。
    if (what === 'bundleMeta') {
      // 合集标签是成员并集，所以任何修改都要落到每一部分册上：
      // add = 没有的补上；remove = 有的都删掉；rename = 旧值换新值，没有旧值的也补上新值。
      if (!c.isBundle) return sendJson(res, 400, { error: '只有合集支持此操作' });
      const field = String(body.field || 'tags').trim();
      if (!['tags', 'authors', 'characters', 'works'].includes(field)) return sendJson(res, 400, { error: '字段类型无效' });
      const members = bundleMembers(c);
      if (!members.length) return sendJson(res, 400, { error: '合集里没有可修改的作品' });
      const clean = x => String(x ?? '').trim();
      const key = x => clean(x).toLowerCase();
      const op = String(body.op || '');
      const label = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' }[field];
      const touch = (m, arr) => {
        m[field] = uniq(arr.map(clean).filter(Boolean).filter(x => !store.isIgnoredTag(field, x)));
      };
      const unexclude = (m, name) => {
        if (!m.excludedMeta?.[field]) return;
        m.excludedMeta[field] = m.excludedMeta[field].filter(x => key(x) !== key(name));
        if (!m.excludedMeta[field].length) delete m.excludedMeta[field];
      };
      const exclude = (m, name) => {
        m.excludedMeta = m.excludedMeta || {};
        m.excludedMeta[field] = uniq([...(m.excludedMeta[field] || []), clean(name)]);
      };
      let changed = 0;
      if (op === 'add') {
        const v = clean(body.value);
        if (!v) return sendJson(res, 400, { error: label + '不能为空' });
        if (v.length > 60) return sendJson(res, 400, { error: label + '过长（最多 60 字）' });
        if (store.isIgnoredTag(field, v)) return sendJson(res, 400, { error: `「${v}」已设为无效标签，不能添加` });
        for (const m of members) {
          const arr = Array.isArray(m[field]) ? m[field] : [];
          if (arr.some(x => key(x) === key(v))) continue;
          touch(m, [...arr, v]); unexclude(m, v); store.upsertComic(m); changed++;
        }
      } else if (op === 'remove') {
        const v = clean(body.value);
        if (!v) return sendJson(res, 400, { error: label + '不能为空' });
        for (const m of members) {
          const arr = Array.isArray(m[field]) ? m[field] : [];
          if (!arr.some(x => key(x) === key(v))) continue;
          touch(m, arr.filter(x => key(x) !== key(v))); exclude(m, v); store.upsertComic(m); changed++;
        }
      } else if (op === 'rename') {
        const from = clean(body.from), to = clean(body.to);
        if (!from || !to) return sendJson(res, 400, { error: '原名称和新名称都不能为空' });
        if (to.length > 60) return sendJson(res, 400, { error: label + '过长（最多 60 字）' });
        if (store.isIgnoredTag(field, to)) return sendJson(res, 400, { error: `「${to}」已设为无效标签，不能改名成它` });
        if (key(from) === key(to)) return sendJson(res, 400, { error: '新旧名称相同，无需修改' });
        for (const m of members) {
          const arr = Array.isArray(m[field]) ? m[field] : [];
          const out = [], seen = new Set();
          for (const x of arr) {
            const k = key(x);
            const v = k === key(from) || k === key(to) ? to : clean(x);
            if (!v || seen.has(v.toLowerCase())) continue;
            seen.add(v.toLowerCase()); out.push(v);
          }
          if (!seen.has(key(to))) out.push(to); // 没有旧值的分册也补上新值
          touch(m, out); unexclude(m, to); store.upsertComic(m); changed++;
        }
      } else if (op === 'set') {
        // 详情编辑模式的整字段保存：合集标签是成员并集，把用户填的完整清单写进每一部分册。
        // 不再存在的旧值登记排除（抓取不写回），新填的值解除排除；无效标签直接忽略。
        if (!Array.isArray(body.values)) return sendJson(res, 400, { error: 'values 必须是数组' });
        const seen = new Set(), next = [];
        for (const raw of body.values) {
          const v = clean(raw);
          if (!v || seen.has(key(v))) continue;
          if (v.length > 60) return sendJson(res, 400, { error: label + '过长（最多 60 字）' });
          if (store.isIgnoredTag(field, v)) continue;
          seen.add(key(v)); next.push(v);
        }
        for (const m of members) {
          const old = Array.isArray(m[field]) ? m[field] : [];
          if (old.length === next.length && old.every((x, i) => key(x) === key(next[i]))) continue;
          for (const x of old) if (!seen.has(key(x))) exclude(m, x);
          for (const x of next) unexclude(m, x);
          touch(m, next); store.upsertComic(m); changed++;
        }
      } else return sendJson(res, 400, { error: '未知操作' });
      snapshotBundleMeta(c);
      store.upsertComic(c);
      return sendJson(res, 200, { ok: true, members: members.length, changed, comic: publicComic(c, true) });
    }
    if (what === 'cover') {
      // 封面方向（旋转 + 左右镜像）与编辑模式调整的宽度都按作品记住，所有展示封面处统一套用。
      const r = Number(body.rotate);
      c.coverRotate = [0, 90, 180, 270].includes(r) ? r : (c.coverRotate || 0);
      if ('mirror' in body) c.coverMirror = !!body.mirror;
      if ('width' in body) {
        const w = Number(body.width);
        if (body.width === null || !Number.isFinite(w) || w <= 0) delete c.coverW;
        else c.coverW = Math.round(Math.max(160, Math.min(1200, w)));
      }
      c.coverUpdatedAt = nowISO();
      store.save();
      return sendJson(res, 200, { ok: true, rotate: c.coverRotate, mirror: !!c.coverMirror, width: c.coverW || 0 });
    }
    if (what === 'progress') {
      if (body.clear === true) {
        // 详情页「清空进度」：连上次阅读时间一起清掉，回到从未读过的状态。
        c.progress = 0;
        c.lastRead = null;
      } else {
        c.progress = Math.max(0, Number(body.page) || 0);
        c.lastRead = nowISO();
      }
      store.saveSoon();
      return sendJson(res, 200, { ok: true, progress: c.progress });
    }
    if (what === 'rate') {
      c.rating = Math.max(0, Math.min(5, Number(body.score) || 0));
    } else if (what === 'review') {
      const text = String(body.text || '').trim();
      if (!text) return sendJson(res, 400, { error: '书评不能为空' });
      c.reviews = c.reviews || [];
      // 前端已去掉星级：新书评不再继承旧评分，score 缺省为 0。
      c.reviews.unshift({ id: idFrom(nowISO() + Math.random()), text, score: Math.max(0, Math.min(5, Number(body.score) || 0)), createdAt: nowISO() });
      if (body.score) c.rating = Math.max(0, Math.min(5, Number(body.score)));
    } else if (what === 'favorite') {
      const on = body.value === undefined ? !c.favorite : !!body.value;
      if (on && c.lost) return sendJson(res, 400, { error: '失联作品无法收藏' });
      c.favorite = on;
      if (on) {
        const want = String(body.collectionId || c.collectionId || 'default');
        c.collectionId = store.collection(want) ? want : 'default';
      } else delete c.collectionId;
    } else if (what === 'like') {
      c.liked = body.value === undefined ? !c.liked : !!body.value;
    } else if (what === 'meta') {
      // 用户手工删除的标签/作者/人物/作品要记住：之后自动抓取不再把这些值写回来。
      // 登记的是「删掉的差集」，用户重新手工加回的项会从排除清单里移除。
      if (Array.isArray(body.excludedMeta) || body.excludedMeta === null) c.excludedMeta = {};
      for (const k of ['tags', 'authors', 'characters', 'works']) {
        if (!Array.isArray(body[k])) continue;
        const raw = uniq(body[k].map(String));
        // 无效标签在任何写入口都不能重新出现；被拦下的值继续留在排除表里。
        const droppedIgnored = raw.filter(x => store.isIgnoredTag(k, x));
        const next = raw.filter(x => !store.isIgnoredTag(k, x));
        const before = c[k] || [];
        if (body.excludedMeta !== null) {
          const ex = new Set([...(c.excludedMeta?.[k] || []), ...before.filter(x => !next.includes(x))]);
          // 手工加回来的项解除排除，否则下次抓取仍会被挡住。
          for (const x of next) ex.delete(x);
          for (const x of droppedIgnored) ex.add(x);
          if (ex.size) { c.excludedMeta = c.excludedMeta || {}; c.excludedMeta[k] = [...ex]; }
          else if (c.excludedMeta) delete c.excludedMeta[k];
        } else if (droppedIgnored.length) {
          const ex = new Set([...(c.excludedMeta?.[k] || []), ...droppedIgnored]);
          c.excludedMeta = c.excludedMeta || {};
          c.excludedMeta[k] = [...ex];
        }
        c[k] = next;
      }
      for (const k of ['code', 'description', 'uploader']) if (k in body) c[k] = String(body[k] || '');
      if ('title' in body) {
        const t = String(body.title || '').trim();
        // 详情编辑模式带 renameFolder：作品名必填，并同步重命名磁盘文件夹（ID 不变）。
        // 其他调用方仍走原来的「只改元数据」语义，不受影响。
        if (body.renameFolder && !t) return sendJson(res, 400, { error: '作品名不能为空' });
        c.title = t || c.title;
        if (body.renameFolder && t && !c.isBundle) {
          renamedFolder = renameComicFolderToTitle(c, t);
          // 显示只用作品名；「作品名_禁漫号」只作为磁盘文件夹名。
          if (renamedFolder) c.title = displayTitleOf(t, c.code) || t;
        }
      }
      if (c.excludedMeta && !Object.keys(c.excludedMeta).length) delete c.excludedMeta;
      c.metaSource = 'manual'; c.metaUpdatedAt = nowISO();
    } else if (what === 'refresh') {
      const { pages, chapters } = collectPages(c.path);
      if (pages.length) { c.cover = pages[0]; c.pageCount = pages.length; c.chapters = chapters; }
    } else if (what === 'fetch-metadata') {
      if (!c.code) return sendJson(res, 400, { error: '请先填写禁漫号' });
      let remote;
      try {
        remote = await fetchOnline(c.code, store.settings, { strict: true, force: true, retry: true });
      } catch (e) {
        return sendJson(res, 400, { error: '抓取失败：' + (e.message || '网络不可达或被网站拦截') });
      }
      if (!remote) return sendJson(res, 400, { error: '抓取失败：未解析到作品信息' });
      // 明确点击抓取时，用网站的分类标签/作者/人物覆盖旧的文件夹伪标签。
      applyFetched(c, remote, 'online', { replaceLists: true });
      authNote = remote.loggedIn ? '已用登录态抓取' : '未登录抓取（登录后才可见的标签可能缺失）';
      c.metaFetchedAt = nowISO(); // 标记为已抓取，批量抓取据此跳过，手工编辑来源后也不重复抓
      if (remote.publishDate) c.publishDate = remote.publishDate;
      if (remote.code) {
        // 站点把旧编号跳到新编号：更新记录并说明，避免用户以为禁漫号被改错了。
        if (remote.redirectedFrom) codeNote = `站点已改号：${remote.redirectedFrom} → ${remote.code}`;
        c.code = remote.code;
      }
      // 一键抓取作品名并改名：界面只显示作品名（不带禁漫号），本地文件夹用「作品名_禁漫号」。
      // 抓到的标题始终覆盖旧值（包括之前误带编号的展示名）；用户手动改过的名字也按这次抓取结果纠正。
      {
        const name = displayTitleOf(remote.title || c.title, c.code);
        if (name) {
          c.title = name;
          if (!c.isBundle && renameComicFolderToTitle(c, name)) {
            renamedFolder = true;
            renameNote = `已重命名为「${c.folderName}」`;
          }
        }
      }
    } else if (what === 'habit') {
      const id = String(body.habitId || '').trim();
      if (id && !HABIT_IDS.has(id)) return sendJson(res, 400, { error: '未知的阅读习惯' });
      if (id) c.habitId = id; else delete c.habitId;
    } else if (what === 'shelfTag') {
      c.shelfTags = c.shelfTags || [];
      const t = String(body.tag || '').trim();
      if (!t) return sendJson(res, 400, { error: '标签不能为空' });
      c.shelfTags = body.remove ? c.shelfTags.filter(x => x !== t) : uniq([...c.shelfTags, t]);
    }
    store.upsertComic(c);
    const out = publicComic(c, true);
    if (codeNote) out.codeNote = codeNote;
    if (renamedFolder) out.renamedFolder = true;
    if (renameNote) out.renameNote = renameNote;
    if (authNote) out.authNote = authNote;
    return sendJson(res, 200, out);
  }

  const delReview = p.match(/^\/api\/comics\/([^/]+)\/review\/([^/]+)$/);
  if (delReview && method === 'DELETE') {
    const c = store.comic(decodeURIComponent(delReview[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    c.reviews = (c.reviews || []).filter(r => r.id !== delReview[2]);
    // 评分依附于已发表的书评：删掉最后一条书评就把分数清零，
    // 否则作品会顶着旧分数继续出现在首页「推荐高分作品」里。
    c.rating = c.reviews.length ? Math.max(0, ...c.reviews.map(r => Number(r.score) || 0)) : 0;
    store.upsertComic(c);
    return sendJson(res, 200, publicComic(c, true));
  }

  if (p === '/api/fs/browse' && method === 'POST') {
    return sendJson(res, 200, browseFolders(body.path));
  }

  if ((p === '/api/fs/pick-folder' || p === '/api/fs/pick-file') && method === 'POST') {
    const r = await pickDialog(p === '/api/fs/pick-folder' ? 'folder' : 'file');
    if (r.error) return sendJson(res, 400, { error: r.error });
    return sendJson(res, 200, r);
  }

  if (p === '/api/library/preview' && method === 'POST') {
    const root = normalizePath(body.path);
    const { entries, errors } = scanRoot(root);
    if (root) previewRoots.add(root.toLowerCase());
    const seen = [];
    const items = entries.map(e => {
      const prev = seen.find(x => sameWork(e, x));
      if (!prev) seen.push({ id: e.id, title: e.title, code: e.code, folderName: e.folderName });
      return previewEntry(e, prev ? { ...prev, inBatch: true } : null);
    });
    const archiveList = archive.listArchives(root).map(a => ({ name: a.name, code: a.code, size: a.size }));
    return sendJson(res, 200, {
      root, errors, entries: items, archives: archiveList,
      archiveCount: archiveList.length,
      conflictCount: items.filter(x => x.conflict).length
    });
  }

  if (p === '/api/library/add' && method === 'POST') {
    const root = normalizePath(body.path);
    const skipDuplicates = body.skipDuplicates !== false;
    const settings = { ...store.settings, onlineMetadata: !!body.onlineMetadata || store.settings.onlineMetadata };

    // 新增步骤：书库里若有禁漫号压缩包，先解压 → 抓取 → 按作品名重命名 → 入库。
    // 该流程全自动，不弹确认（用户已确认）；抓不到的先解压并归入失败库。
    let archives = [];
    if (body.extractArchives !== false) {
      const list = archive.listArchives(root);
      for (const a of list) archives.push(await importArchive(a, root, settings, skipDuplicates));
    }

    // 压缩包解压后文件夹已落盘，重新扫描一次即可把它们当作普通作品处理；
    // importArchive 里已入库并打了 archiveImported 标记，这里只补尚未收录的其他文件夹。
    const { entries, errors } = scanRoot(root);
    if (errors.length && !entries.length) return sendJson(res, 400, { error: errors.join('; ') });
    const added = [], skipped = [];
    const addedEntries = [];
    for (const e of entries) {
      // 已由压缩包流程入库的文件夹：绝不重复抓取，否则会把抓好的作品名/标签冲掉。
      if (store.comics.some(c => c.archiveImported && c.path === e.path)) continue;
      const batchHit = addedEntries.find(x => sameWork(e, x));
      const batchConflict = batchHit ? { id: '', title: batchHit.title, folderName: batchHit.folderName } : null;
      // 从回收站还原的文件夹：恢复原来的失联记录，保留评分/书评等数据
      const lost = store.comics.find(c => c.lost && (c.id === e.id || sameWork(e, c)));
      if (lost) {
        const fresh = comicFromEntry(e);
        Object.assign(lost, {
          path: fresh.path, folderPath: fresh.path, folderName: fresh.folderName,
          cover: fresh.cover, pageCount: fresh.pageCount, chapters: fresh.chapters, folderRoot: root
        });
        delete lost.lost; delete lost.recycledPath; delete lost.recycledAt;
        store.save();
        addedEntries.push(e);
        added.push(previewEntry(e));
        continue;
      }
      const existing = batchConflict || store.comics.find(c => !c.lost && (c.id === e.id || sameWork(e, c)));
      if (existing) {
        if (skipDuplicates || !body.overwrite) { skipped.push(previewEntry(e, batchConflict)); continue; }
      }
      let comic = comicFromEntry(e);
      if (body.html) {
        const meta = parseMetadataAny(body.html, comic.code);
        applyFetched(comic, meta, 'html', { replaceLists: true });
        if (meta.publishDate) comic.publishDate = meta.publishDate;
      }
      await enrich(comic, { settings });
      store.stripIgnoredFrom(comic);
      comic.folderRoot = root;
      const item = previewEntry(e);
      store.upsertComic(comic);
      addedEntries.push(e);
      added.push(item);
    }
    store.addFolder(root);
    const arc = { total: archives.length, ok: archives.filter(a => a.status === 'ok').length,
      failed: archives.filter(a => a.status === 'failed').length,
      error: archives.filter(a => a.status === 'error').length,
      duplicate: archives.filter(a => a.status === 'duplicate').length,
      nocode: archives.filter(a => a.status === 'nocode').length, items: archives };
    // 新入库的作品立刻按无效标签库清一次（黑名单对新增内容同样生效）。
    const purged = store.purgeIgnoredAll();
    if (purged.removed) store.save();
    return sendJson(res, 200, { added: added.length + arc.ok + arc.failed, skipped: skipped.length + arc.duplicate,
      entries: added, conflicts: skipped, root, archives: arc, purged: purged.removed });
  }

  /** 刷新书库：重新扫描已添加的根目录，发现新作品并同步已有作品的磁盘派生信息。 */
  if (p === '/api/library/refresh' && method === 'POST') {
    const settings = { ...store.settings };
    const result = { scanned: 0, added: 0, updated: 0, restored: 0, lost: 0, skipped: 0, unchanged: 0, archives: null, errors: [] };
    let changed = false;

    // 把「添加书库」里的压缩包解压流程合并进来：刷新即自动解压新丢进书库的压缩包，
    // 抓到名字就用「作品名_禁漫号」入库，抓不到的归入失败库，原包按用户选择删除。
    const archiveRuns = [];
    for (const f of store.folders) {
      if (f.isDuplicates || f.isFailed) continue;
      const list = archive.listArchives(f.path);
      for (const a of list) {
        try { archiveRuns.push(await importArchive(a, f.path, settings, true)); }
        catch (e) { archiveRuns.push({ name: a.name, ok: false, status: 'error', reason: e.message || '解压失败' }); }
      }
    }
    if (archiveRuns.length) {
      result.archives = {
        total: archiveRuns.length,
        ok: archiveRuns.filter(a => a.status === 'ok').length,
        failed: archiveRuns.filter(a => a.status === 'failed').length,
        duplicate: archiveRuns.filter(a => a.status === 'duplicate').length,
        nocode: archiveRuns.filter(a => a.status === 'nocode').length,
        error: archiveRuns.filter(a => a.status === 'error').length,
        items: archiveRuns
      };
      // importArchive 内部已逐条 save；只有真正解压入库/失败的才需要标记，
      // 全是「已有跳过」时不必再写一次整个库。
      if (archiveRuns.some(a => ['ok', 'failed', 'error'].includes(a.status))) changed = true;
    }

    // 预建索引：把"每部作品遍历全库"降为 O(1)/O(命中数) 查找，这是刷新卡顿的主因。
    const byId = new Map(), lostById = new Map(), byKey = new Map();
    // 路径索引：文件夹改过名时记录 id 仍由旧名派生，只按 id 会认不出「这其实还是同一份文件」，
    // 于是又新建一条记录，库里就出现两条指向同一文件夹的作品。
    const byPath = new Map();
    const pathKey = p => String(p || '').replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
    const keyOf = c => {
      const keys = [];
      const t = String(c.title || '').trim().toLowerCase();
      const code = String(c.code || '').trim().toUpperCase();
      if (t) keys.push('T:' + t);
      if (code) keys.push('C:' + code);
      return keys;
    };
    const indexComic = c => {
      byId.set(c.id, c);
      if (c.path) byPath.set(pathKey(c.path), c);
      if (c.lost) { lostById.set(c.id, c); return; }
      for (const k of keyOf(c)) {
        let arr = byKey.get(k);
        if (!arr) byKey.set(k, arr = []);
        if (!arr.includes(c)) arr.push(c);
      }
    };
    for (const c of store.comics) indexComic(c);
    // 按"名称或禁漫号"找非失联作品（与 sameWork 语义一致，只查索引命中的少数候选）。
    const findByWork = e => {
      const seen = new Set();
      for (const k of keyOf(e)) for (const c of (byKey.get(k) || [])) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        if (sameWork(e, c)) return c;
      }
      return null;
    };
    const findLostByWork = e => {
      const direct = lostById.get(e.id);
      if (direct) return direct;
      for (const c of store.comics) if (c.lost && sameWork(e, c)) return c; // 失联数量通常很小
      return null;
    };

    const successRoots = []; // 本次成功扫描的库根（小写），失联检测只针对这些库
    const seenIds = new Set(); // 本次磁盘上实际见到的作品 id
    const seenEntries = []; // 本次所有 entry，用于 id 变化时按名称/禁漫号兜底，避免误判失联
    // 增量扫描：签名索引 + 按路径定位已有记录，命中时复用页数/封面/章节，不再逐页读目录。
    const scanIndex = loadScanIndex(store);
    const knownByPath = new Map();
    for (const c of store.comics) if (c.path) knownByPath.set(pathKey(c.path), c);
    let indexChanged = false;

    for (const f of store.folders) {
      if (f.isDuplicates || f.isFailed) continue; // 检视库/失败库由自身逻辑管理，不参与普通书库刷新
      const root = f.path;
      const rootKey = pathKey(root) + '/';
      const { entries, errors } = scanRoot(root, {
        scanIndex,
        known: knownByPath,
        onIndex: fresh => {
          // 只替换本库名下的签名，避免一个库扫完把其他库的缓存冲掉。
          for (const k of Object.keys(scanIndex)) if (k.startsWith(rootKey) && !(k in fresh)) { delete scanIndex[k]; indexChanged = true; }
          for (const [k, v] of Object.entries(fresh)) {
            if (!scanIndex[k] || scanIndex[k].stamp !== v.stamp) indexChanged = true;
            scanIndex[k] = v;
          }
        }
      });
      if (errors.length) { result.errors.push(...errors); continue; } // 整库失败：跳过该库，避免误判整库失联
      successRoots.push(root.toLowerCase());
      const addedEntries = []; // 同一批扫描里的重复作品只收一部
      for (const e of entries) {
        result.scanned++;
        seenIds.add(e.id);
        seenEntries.push(e);
        if (addedEntries.some(x => sameWork(e, x))) { result.skipped++; continue; }

        // 直接用对象引用改字段，循环结束统一落盘；不再逐条 upsert（每条都会全量写 3.1MB）。
        // 先按 id 认；id 对不上但路径一模一样（文件夹改过名）也认这条，绝不新建第二条。
        const byIdHit = byId.get(e.id) || byPath.get(pathKey(e.path));
        if (byIdHit) {
          // 磁盘上真有这个文件夹了，但记录还是失联态（同名同路径回来）：就地恢复，
          // 保留评分、书评、收藏、进度，不要把这条当成「新扫到的作品」另开一条。
          const wasLost = !!byIdHit.lost;
          if (wasLost) {
            delete byIdHit.lost; delete byIdHit.lostAt;
            delete byIdHit.recycledPath; delete byIdHit.recycledAt;
            lostById.delete(byIdHit.id);
            result.restored++; changed = true;
          }
          const disk = { path: e.path, folderPath: e.path, folderName: e.folderName, cover: e.cover, pageCount: e.pageCount, chapters: e.chapters, folderRoot: root };
          // 标题/禁漫号以文件夹名为准重新解析（用户手工或在线抓取改过的保留）。
          // 关键防护：纯数字文件夹名（如 1028965）只是禁漫号，不是作品名；
          // 已抓过、有真实作品名的记录不能被它打回「数字标题 + 空标签」的空壳。
          if (!byIdHit.metaSource || byIdHit.metaSource === 'local') {
            const numericFolder = /^\d{4,9}$/.test(String(e.folderName || '').trim());
            const hasRealTitle = !!byIdHit.title && !/^\d+$/.test(String(byIdHit.title).trim());
            if (!numericFolder || !hasRealTitle) {
              disk.title = e.title;
              disk.code = e.code || '';
            }
          }
          if (Object.keys(disk).some(k => JSON.stringify(byIdHit[k]) !== JSON.stringify(disk[k]))) {
            Object.assign(byIdHit, disk); indexComic(byIdHit); result.updated++; changed = true;
          } else if (!wasLost) result.unchanged++;
          continue;
        }

        // 文件夹重新出现：恢复失联记录（同名/同号也认），保留评分、书评、收藏、进度
        const lost = findLostByWork(e);
        if (lost) {
          const fresh = comicFromEntry(e);
          Object.assign(lost, {
            path: fresh.path, folderPath: fresh.path, folderName: fresh.folderName,
            cover: fresh.cover, pageCount: fresh.pageCount, chapters: fresh.chapters, folderRoot: root
          });
          delete lost.lost; delete lost.recycledPath; delete lost.recycledAt; delete lost.lostAt;
          lostById.delete(lost.id); indexComic(lost);
          addedEntries.push(e); result.restored++; changed = true;
          continue;
        }

        // 不同路径但名称/禁漫号相同：按现有规则视为重复，不覆盖已有记录
        if (findByWork(e)) { result.skipped++; continue; }

        const comic = comicFromEntry(e);
        await enrich(comic, { settings });
        store.stripIgnoredFrom(comic);
        comic.folderRoot = root;
        store.comics.push(comic); indexComic(comic);
        addedEntries.push(e); result.added++; changed = true;
      }
    }

    // 失联检测：本次成功扫描的书库里，库中有记录但磁盘没见到的作品 → 标记失联（保留数据，隐藏，回来可自动恢复）。
    for (const c of store.comics) {
      if (c.lost || c.inDuplicates || c.inFailed) continue;
      const fr = String(c.folderRoot || '').toLowerCase();
      if (!fr || !successRoots.includes(fr)) continue; // 不属于本次成功扫描的库，跳过
      if (seenIds.has(c.id)) continue;
      // id 因文件夹改名/移动而变化时，按名称或禁漫号兜底认领，避免真身被误标失联
      if (seenEntries.some(e => sameWork(e, c))) continue;
      c.lost = true; c.lostAt = nowISO(); result.lost++; changed = true;
    }

    // 刷新时一并自愈检视库：修裂图封面、把失去正主的孤儿转正、清理已消失的失联记录。
    try {
      const heal = healDuplicates();
      result.healedCovers = heal.repairedCovers;
      result.promoted = heal.promoted;
      result.droppedLost = heal.droppedLost;
      if (heal.repairedCovers || heal.promoted || heal.droppedLost) changed = true;
    } catch (e) { result.errors.push('检视库自愈失败：' + e.message); }

    // 新扫进来的作品可能自带无效标签（老记录没有旧版逐部排除登记），统一清一次。
    const purged = store.purgeIgnoredAll();
    if (purged.removed) { changed = true; result.purged = purged.removed; }
    if (indexChanged) changed = true;
    result.cached = result.unchanged; // 命中签名缓存、跳过逐页读取的作品数
    if (changed) store.save(); // 整批只写一次盘
    // 封面统一走 /thumb 按需生成（列表分页已对当前页优先生成），
    // 不再因刷新就把全库 2500+ 部排进高优队列，避免刷完仍持续吃磁盘 I/O 造成卡顿。
    return sendJson(res, 200, result);
  }

  /** 重复作品：扫描清单 + 已移入 duplicates/ 的文件夹。 */
  if (p === '/api/duplicates' && method === 'GET') {
    const found = findDuplicates(), stored = listDuplicates();
    return sendJson(res, 200, {
      pending: found.items, pendingCount: found.count,
      items: stored.items, count: stored.count, duplicatesDir: DUPLICATES_DIR
    });
  }

  /** 设置页状态计数：纯内存，不触发扫描（点击「检测并处理」才扫全盘）。 */
  if (p === '/api/duplicates/status' && method === 'GET') {
    return sendJson(res, 200, duplicateStatus());
  }

  /** 重复作品轻量清单：只读内存里的检视库记录，不扫描磁盘（供比对弹窗秒开）。 */
  if (p === '/api/duplicates/list' && method === 'GET') {
    return sendJson(res, 200, listDuplicates());
  }

  /** 单个重复件的并排比对：两个真实文件夹的体积/页数/封面事实。 */
  if (p === '/api/duplicates/compare' && method === 'GET') {
    const d = compareDuplicate(u.searchParams.get('id') || '');
    return d ? sendJson(res, 200, d) : sendJson(res, 404, { error: '未找到该重复件' });
  }

  /** 按禁漫号快捷抓取正确作品名：纯查询不写库，返回给比对弹窗填入表单供确认。 */
  if (p === '/api/duplicates/fetch' && method === 'POST') {
    const code = String(body.code || '').trim();
    const html = String(body.html || '');
    if (!code && !html) return sendJson(res, 400, { error: '请先填写禁漫号，或粘贴作品页 HTML' });
    let remote;
    try {
      // 粘贴的页面 HTML 完全离线解析，不受站点 403 / 反爬影响。
      remote = html
        ? parseMetadataAny(html, code)
        : await fetchOnline(code, store.settings, { strict: true, force: true, retry: true });
    } catch (e) {
      return sendJson(res, 400, { error: (html ? '解析粘贴的页面失败：' : '抓取失败：') + (e.message || '网络不可达或被网站拦截') });
    }
    if (!remote || !remote.title || isSiteName(remote.title)) return sendJson(res, 400, {
      error: remote && remote.title
        ? '只抓到了站点名（' + remote.title + '），说明该地址返回的不是作品详情页；请在设置里更换站点地址，或用「粘贴页面 HTML」'
        : (html ? '粘贴的内容里没找到作品名（可能是登录页 / 验证页），请复制作品详情页的源代码' : '未抓到作品名，请检查禁漫号或网络')
    });
    return sendJson(res, 200, {
      title: remote.title, code: remote.code || code,
      tags: remote.tags || [], authors: remote.authors || [], characters: remote.characters || [], works: remote.works || [],
      description: remote.description || '', uploader: remote.uploader || '', publishDate: remote.publishDate || ''
    });
  }

  /** 编辑正主或移出件的信息，并把改动作用到磁盘文件夹名上。 */
  if (p === '/api/duplicates/edit' && method === 'POST') {
    const c = store.comic(String(body.id || ''));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    try {
      return sendJson(res, 200, editComicInfo(c, body));
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  /** 手动触发检视库自愈（修裂图、孤儿转正、清理失联）。 */
  if (p === '/api/duplicates/heal' && method === 'POST') {
    const r = healDuplicates();
    if (r.repairedCovers || r.promoted || r.droppedLost) store.save();
    return sendJson(res, 200, r);
  }

  /** 确认重复：把重复件移入回收站并清除检视标记。 */
  if (p === '/api/duplicates/delete' && method === 'POST') {
    return sendJson(res, 200, deleteDuplicates(body.ids));
  }

  /** 把勾选的重复文件夹移入检视库供比对。 */
  if (p === '/api/duplicates/move' && method === 'POST') {
    return sendJson(res, 200, moveDuplicates(body.ids));
  }

  /** 误判纠正：把检视库里的作品移回原书库。 */
  if (p === '/api/duplicates/restore' && method === 'POST') {
    return sendJson(res, 200, restoreDuplicates(body.ids));
  }

  /**
   * 检视库作品其实是「同一系列的不同分册」（判重忽视了名字里的分册号，把第一部/第二部当成同一部）：
   * 先把它转正（文件夹移回原书库、清掉重复标记），再与正主合成合集。不删任何文件。
   * 正主已在合集时，把这份追加为该合集的下一分册，这样第一部/第二部/第三部逐部处理都能归到同一合集。
   */
  if (p === '/api/duplicates/to-bundle' && method === 'POST') {
    try {
      const id = String(body.id || '');
      const c = store.comic(id);
      if (!c || !c.inDuplicates) return sendJson(res, 404, { error: '该作品不在检视库中' });
      const keeperId = String(c.duplicateOf || '');
      const keeper = store.comic(keeperId);
      if (!keeper || keeper.lost || !keeper.path || !fs.existsSync(keeper.path)) {
        return sendJson(res, 400, { error: '正主已失联或不存在，请先把这份「移回原书库」再处理' });
      }
      // 1) 转正：移回原书库 + 清除 inDuplicates/duplicateOf 等标记（内部 upsertComic + save）
      const rr = restoreDuplicates([id]);
      if (rr.failed && rr.failed.length) {
        return sendJson(res, 400, { error: '移回原书库失败：' + rr.failed[0].error });
      }
      const fresh = store.comic(id);
      if (!fresh || fresh.inDuplicates) throw new Error('作品转正失败，请重试');
      // 合集成员不再参与判重：它们是同一系列的不同分册，不该被拆开重新判重。
      fresh.duplicateHandled = true;
      keeper.duplicateHandled = true;
      // 2) 正主已在某个合集 → 把新分册追加进去；否则新建合集。
      const owner = keeper.inBundleId ? store.comic(keeper.inBundleId) : null;
      if (owner && owner.isBundle) {
        if ((owner.bundleIds || []).includes(id)) {
          return sendJson(res, 200, { bundle: owner, appended: false, restored: rr.restored });
        }
        editBundle(owner, { ids: [...(owner.bundleIds || []), id], title: owner.title });
        return sendJson(res, 200, { bundle: owner, appended: true, restored: rr.restored });
      }
      if (keeper.inBundleId) throw new Error('正主已在其他合集里，请先解散原合集');
      const title = String(body.title || '').trim() || keeper.title || fresh.title || '未命名';
      const r = createBundle({ ids: [keeperId, id], title });
      return sendJson(res, 200, { bundle: r.bundle, appended: false, restored: rr.restored });
    } catch (e) {
      return sendJson(res, 400, { error: e.message || '制作合集失败' });
    }
  }

  /** 反向替换：正主进回收站，检视库这份接管它在书库的位置（保留评分/书评/进度/书签）。 */
  if (p === '/api/duplicates/replace' && method === 'POST') {
    try {
      return sendJson(res, 200, replaceKeeper(body.id || ''));
    } catch (e) {
      return sendJson(res, e.status || 400, { error: e.message || '替换失败' });
    }
  }

  /** 在项目根目录下打开 duplicates/ 文件夹（仅桌面客户端可用）。 */
  if (p === '/api/duplicates/open' && method === 'POST') {
    try {
      const el = require('electron');
      if (!el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件夹' });
      fs.mkdirSync(DUPLICATES_DIR, { recursive: true });
      await el.shell.openPath(DUPLICATES_DIR);
      return sendJson(res, 200, { ok: true, path: DUPLICATES_DIR });
    } catch (e) {
      return sendJson(res, 400, { error: '打开文件夹失败：' + (e.message || '') });
    }
  }

  /* ---------- 阅读历史：最近读过的作品，按最后阅读时间倒序 ---------- */
  if (p === '/api/history' && method === 'GET') {
    // 历史只做内存过滤 + publicComic（不扫目录、不取 pageUrls），上限 500 不影响启动或翻页速度。
    const limit = clampHistoryLimit(store.settings.historyLimit);
    const items = (store.data.comics || [])
      // 失联作品打不开（文件夹已进回收站），留着只会点进「无法阅读」；合集成员详情会跳合集，也会割裂。
      .filter(c => c.lastRead && !c.inBundleId && !c.lost)
      .sort((a, b) => String(b.lastRead).localeCompare(String(a.lastRead)))
      .slice(0, limit)
      .map(c => publicComic(c));
    return sendJson(res, 200, { total: items.length, items, limit });
  }

  /* ---------- 批量抓取失败件 ---------- */
  if (p === '/api/failed/list' && method === 'GET') return sendJson(res, 200, listFailed());
  if (p === '/api/failed/status' && method === 'GET') return sendJson(res, 200, failedStatus());
  if (p === '/api/failed/restore' && method === 'POST') return sendJson(res, 200, restoreFailed(body.ids));
  if (p === '/api/failed/open' && method === 'POST') {
    try {
      const el = require('electron');
      if (!el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件' });
      const file = writeFailureList();
      if (el.shell.showItemInFolder) el.shell.showItemInFolder(file);
      else await el.shell.openPath(path.dirname(file));
      return sendJson(res, 200, { ok: true, path: path.dirname(file), listFile: FAILED_LIST_FILE });
    } catch (e) { return sendJson(res, 400, { error: '打开名单位置失败：' + (e.message || '') }); }
  }
  if (p === '/api/failed/open-list' && method === 'POST') {
    try {
      const el = require('electron');
      if (!el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件' });
      const file = writeFailureList();
      await el.shell.openPath(file);
      return sendJson(res, 200, { ok: true, path: file });
    } catch (e) { return sendJson(res, 400, { error: '打开失败名单失败：' + (e.message || '') }); }
  }

  /** 左侧导航拖拽：重排顺序 + 改变层级（1 一级 / 2 本地库下二级）。 */
  if (p === '/api/library/reorder' && method === 'POST') {
    let ok;
    if (Array.isArray(body.items)) {
      ok = store.setFolderTree(body.items.map(x => ({ path: x && x.path, level: x && x.level })));
    } else {
      ok = store.reorderFolders(Array.isArray(body.paths) ? body.paths.map(String) : []);
    }
    if (!ok) return sendJson(res, 400, { error: '书库顺序无效（与当前书库不一致），请刷新后重试' });
    return sendJson(res, 200, { ok: true,
      folders: store.folders.map(f => f.path),
      tree: store.folders.map(f => ({ path: f.path, level: f.level || 2 })) });
  }

  /** 只改导航显示名，不触碰磁盘文件夹真实名称。 */
  if (p === '/api/library/rename' && method === 'POST') {
    const root = normalizePath(body.path);
    if (!folderEntry(root)) return sendJson(res, 404, { error: '书库不存在' });
    try {
      const f = store.renameFolderDisplay(root, body.name);
      return sendJson(res, 200, { ok: true, path: f.path, name: f.name });
    } catch (e) { return sendJson(res, 400, { error: e.message || '重命名失败' }); }
  }

  /** 右键菜单：提升为一级 / 收回二级。 */
  if (p === '/api/library/level' && method === 'POST') {
    const root = normalizePath(body.path);
    if (!folderEntry(root)) return sendJson(res, 404, { error: '书库不存在' });
    try {
      const f = store.setFolderLevel(root, body.level);
      return sendJson(res, 200, { ok: true, path: f.path, level: f.level || 2 });
    } catch (e) { return sendJson(res, 400, { error: e.message || '层级调整失败' }); }
  }

  /** 右键菜单：书库属性（占用空间、真实文件夹名、作品数、当前层级）。 */
  if (p === '/api/library/info' && method === 'POST') {
    const root = normalizePath(body.path);
    const f = folderEntry(root);
    if (!f) return sendJson(res, 404, { error: '书库不存在' });
    const exists = fs.existsSync(root);
    const stats = exists ? folderStats(root) : { bytes: 0, files: 0, dirs: 0, truncated: false, error: '' };
    return sendJson(res, 200, {
      path: root,
      name: f.name || path.basename(root),
      realName: path.basename(root),
      level: f.level || 2,
      isDuplicates: !!f.isDuplicates,
      exists,
      comics: store.comics.filter(c => !c.lost && inFolder(c, root)).length,
      ...stats
    });
  }

  /** 右键菜单：在系统文件管理器中定位书库文件夹。 */
  if (p === '/api/library/reveal' && method === 'POST') {
    const root = normalizePath(body.path);
    if (!folderEntry(root)) return sendJson(res, 404, { error: '书库不存在' });
    try {
      const el = require('electron');
      if (!el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件夹' });
      await el.shell.showItemInFolder(root);
      return sendJson(res, 200, { ok: true, path: root });
    } catch (e) { return sendJson(res, 400, { error: '打开文件夹失败：' + (e.message || '') }); }
  }

  /** 详情页：在系统文件管理器中定位某部作品的本地文件夹。 */
  if (p === '/api/comics/reveal' && method === 'POST') {
    const c = store.comic(String(body.id || ''));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    if (c.lost || !c.path) return sendJson(res, 400, { error: '该作品本地文件夹已失联' });
    const target = normalizePath(c.path);
    if (isAppDir(target)) return sendJson(res, 400, { error: '不能打开软件程序目录' });
    if (!fs.existsSync(target)) return sendJson(res, 404, { error: '本地文件夹不存在' });
    try {
      const el = require('electron');
      if (!el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件夹' });
      await el.shell.showItemInFolder(target);
      return sendJson(res, 200, { ok: true, path: target });
    } catch (e) { return sendJson(res, 400, { error: '打开文件夹失败：' + (e.message || '') }); }
  }

  /** 右键菜单：把书库文件夹整体移动到其他位置，并同步所有作品路径。 */
  if (p === '/api/library/move' && method === 'POST') {
    const src = normalizePath(body.path);
    const parent = normalizePath(body.parent);
    const f = folderEntry(src);
    if (!f) return sendJson(res, 404, { error: '书库不存在' });
    if (f.isDuplicates) return sendJson(res, 400, { error: '重复检视库由程序管理，不能整体移动' });
    if (!parent || !fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) {
      return sendJson(res, 400, { error: '目标文件夹不存在' });
    }
    if (isUnder(parent, src)) return sendJson(res, 400, { error: '不能移动到书库自身内部' });
    if (isAppDir(parent)) return sendJson(res, 400, { error: '不能移动到程序目录内' });
    if (!fs.existsSync(src)) return sendJson(res, 400, { error: '原书库文件夹已不存在' });
    const dest = uniqueFolderDest(path.join(parent, path.basename(src)));
    if (dest.toLowerCase() === src.toLowerCase()) return sendJson(res, 200, { ok: true, path: src, moved: 0 });
    try {
      moveFolderOnDisk(src, dest);
      try {
        const r = store.relocateFolder(src, dest);
        return sendJson(res, 200, { ok: true, path: dest, moved: r.comics });
      } catch (e) {
        // 数据更新失败时把文件夹搬回去，避免只剩一半状态
        try { moveFolderOnDisk(dest, src); } catch (_) { /* 尽力回滚 */ }
        throw e;
      }
    } catch (e) { return sendJson(res, 400, { error: '移动失败：' + (e.message || '') }); }
  }

  if (p === '/api/library/remove' && method === 'POST') {
    const root = normalizePath(body.path);
    const before = store.comics.length;
    store.data.comics = store.comics.filter(c => !(c.folderRoot || '').toLowerCase().startsWith(root.toLowerCase()));
    store.data.folders = store.folders.filter(f => f.path.toLowerCase() !== root.toLowerCase());
    store.save();
    return sendJson(res, 200, { removed: before - store.comics.length });
  }

  /** 书库文件夹已从磁盘消失时，允许一键移除这些书库及其记录（不碰磁盘）。 */
  if (p === '/api/library/remove-missing' && method === 'POST') {
    const missing = store.folders.filter(f => !fs.existsSync(f.path));
    if (!missing.length) return sendJson(res, 200, { removed: 0, folders: [] });
    const paths = missing.map(f => f.path.toLowerCase());
    const before = store.comics.length;
    store.data.comics = store.comics.filter(c => !paths.some(r => (c.folderRoot || '').toLowerCase().startsWith(r)));
    store.data.folders = store.folders.filter(f => !paths.includes(f.path.toLowerCase()));
    store.save();
    return sendJson(res, 200, { removed: before - store.comics.length, folders: missing.map(f => f.path) });
  }

  /** 失联作品（本地文件夹已不存在）直接移除记录，不尝试移入回收站。 */
  if (p === '/api/comics/purge-lost' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const set = new Set(ids);
    // all=true 时清理全部失联记录（用于设置页一键清理）；否则只清理传入的 id。
    // 只处理「文件夹从书库消失」的失联记录；有 recycledPath 的是真回收站条目，由回收站自己清空。
    const targets = store.comics.filter(c => c.lost && !c.recycledPath && (body.all === true || set.has(c.id))).map(c => c.id);
    return sendJson(res, 200, { removed: store.removeComics(targets) });
  }

  if (p === '/api/collections' && method === 'POST') {
    try { store.addCollection(body.name); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return sendJson(res, 200, { collections: collectionsPayload() });
  }
  if (p === '/api/collections/rename' && method === 'POST') {
    try { store.renameCollection(String(body.id || ''), body.name); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return sendJson(res, 200, { collections: collectionsPayload() });
  }
  if (p === '/api/collections' && method === 'DELETE') {
    try { return sendJson(res, 200, { movedBack: store.removeCollection(String(u.searchParams.get('id') || '')), collections: collectionsPayload() }); }
    catch (e) { return sendJson(res, 400, { error: e.message }); }
  }

  if (p === '/api/shelf-tags' && method === 'POST') {
    const t = String(body.tag || '').trim();
    if (!t) return sendJson(res, 400, { error: '标签不能为空' });
    if (store.isIgnoredTag('tags', t)) return sendJson(res, 400, { error: `「${t}」已设为无效标签，不能添加` });
    store.addShelfTag(t);
    return sendJson(res, 200, { shelfTags: store.shelfTags });
  }
  if (p === '/api/shelf-tags' && method === 'DELETE') {
    store.removeShelfTag(String(u.searchParams.get('tag') || ''));
    return sendJson(res, 200, { shelfTags: store.shelfTags });
  }

  // 左栏快捷标签：从详情页长按拖来，记住字段，点击按对应字段筛出所有作品。
  if (p === '/api/pin-tags' && method === 'POST') {
    const tag = String(body.tag || '').trim();
    const field = String(body.field || '').trim();
    if (!tag || !['tags', 'authors', 'characters', 'works'].includes(field)) {
      return sendJson(res, 400, { error: '标签或字段无效' });
    }
    const added = store.addPinTag(tag, field);
    return sendJson(res, 200, { pinTags: store.data.pinTags || [], added });
  }
  if (p === '/api/pin-tags' && method === 'DELETE') {
    store.removePinTag(u.searchParams.get('tag') || '', u.searchParams.get('field') || '');
    return sendJson(res, 200, { pinTags: store.data.pinTags || [] });
  }

  // 无效标签库：加一条（或批量 names）→ 立刻按字段把全库同名字段值清掉，并记住排除，抓取不会写回。
  if (p === '/api/ignored-tags' && method === 'POST') {
    const field = String(body.field || '').trim();
    const LABEL = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
    if (!LABEL[field]) return sendJson(res, 400, { error: '字段类型无效' });
    const names = Array.isArray(body.names) ? body.names : [body.name];
    const clean = [...new Set(names.map(x => String(x || '').trim()).filter(Boolean))];
    if (!clean.length) return sendJson(res, 400, { error: '标签不能为空' });
    // 详情页删标签也能顺手登记无效标签；站点抓回来的值可能比手工输入长，这里放宽上限，
    // 否则「删除并应用」会因为一个长标签整批失败。
    for (const name of clean) {
      if (name.length > 200) return sendJson(res, 400, { error: '标签过长（最多 200 字）' });
    }
    let comics = 0, removed = 0;
    for (const name of clean) {
      const key = name.toLowerCase();
      if (!store.ignoredTags.some(t => t.field === field && t.name.trim().toLowerCase() === key)) {
        store.data.ignoredTags.push({ field, name, createdAt: nowISO() });
      }
      const r = store.purgeIgnoredTag(field, name);
      comics += r.comics; removed += r.removed;
    }
    refreshBundleSnapshots();
    store.save();
    return sendJson(res, 200, { items: store.ignoredTags, comics, removed, field, label: LABEL[field] });
  }

  // 一键改名：把选中的多个标签统一改成 to，并在每部作品内按不区分大小写去重（保留 to 写法）。
  if (p === '/api/tags/rename' && method === 'POST') {
    const field = String(body.field || 'tags').trim();
    const LABEL = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
    if (!LABEL[field]) return sendJson(res, 400, { error: '字段类型无效' });
    const to = String(body.to || '').trim();
    if (!to) return sendJson(res, 400, { error: '目标标签不能为空' });
    if (to.length > 60) return sendJson(res, 400, { error: '标签过长（最多 60 字）' });
    const froms = Array.isArray(body.from) ? body.from : [body.from];
    const clean = [...new Set(froms.map(x => String(x || '').trim()).filter(Boolean))];
    if (!clean.length) return sendJson(res, 400, { error: '请先选择要修改的标签' });
    const r = store.renameTag(field, clean, to);
    // 左栏自建标签只在改「分类标签」时同步；作者/人物/原作不要串到 shelfTags。
    const toKey = to.toLowerCase(),
      fromKeys = new Set(clean.map(x => x.toLowerCase()).filter(k => k !== toKey));
    let shelfChanged = 0;
    if (field === 'tags' && fromKeys.size) {
      const out = [], seen = new Set();
      for (const t of (store.data.shelfTags || [])) {
        const key = String(t).trim().toLowerCase();
        const val = fromKeys.has(key) || key === toKey ? to : String(t).trim();
        if (!seen.has(val.toLowerCase())) { seen.add(val.toLowerCase()); out.push(val); if (val !== t) shelfChanged++; }
      }
      if (store.data.shelfTags.length !== out.length || shelfChanged) store.data.shelfTags = out;
    }
    store.save();
    return sendJson(res, 200, { ...r, shelfChanged, to, field, label: LABEL[field] });
  }

  // 相关标签推荐：按本作其它字段的线索，在全库找相似作品，推荐它们在目标字段上的值。
  if (p === '/api/tags/suggest' && method === 'POST') {
    const field = String(body.field || '').trim();
    const LABEL = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
    if (!LABEL[field]) return sendJson(res, 400, { error: '字段类型无效' });
    const comicId = String(body.comicId || '').trim();
    const c = store.comic(comicId);
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const items = store.suggestTags(c.id, field, Number(body.limit) || 12);
    return sendJson(res, 200, { items, field, label: LABEL[field] });
  }
  if (p === '/api/ignored-tags' && method === 'DELETE') {
    const field = String(u.searchParams.get('field') || '').trim();
    const name = String(u.searchParams.get('name') || '').trim();
    store.releaseIgnoredTag(field, name);
    refreshBundleSnapshots();
    store.save();
    return sendJson(res, 200, { items: store.ignoredTags });
  }
  // 全库重新清理一遍：新增书库、批量抓取之后可以手动跑，清掉后来混进来的无效标签。
  if (p === '/api/ignored-tags/purge' && method === 'POST') {
    const r = store.purgeIgnoredAll();
    refreshBundleSnapshots();
    store.save();
    return sendJson(res, 200, { items: store.ignoredTags, comics: r.comics, removed: r.removed });
  }

  // 网络代理：查看/应用设置。应用后立刻对 Chromium 网络栈生效，无需重启。
  if (p === '/api/proxy/status' && method === 'GET') {
    return sendJson(res, 200, { proxy: store.settings.proxy || '', system: await detectProxyAuto() });
  }
  if (p === '/api/proxy/apply' && method === 'POST') {
    const value = 'proxy' in body ? String(body.proxy || '').trim() : (store.settings.proxy || '');
    if (value && value !== 'off' && value !== 'auto' && value !== 'system') {
      const n = normalizeProxy(value);
      if (!/^https?:\/\/[^/:]+:\d+$/.test(n)) return sendJson(res, 400, { error: '代理地址格式应为 http://127.0.0.1:10810' });
    }
    const applied = await applyProxy(value).catch(e => { throw new Error('应用代理失败：' + e.message); });
    store.settings.proxy = value;
    store.save();
    return sendJson(res, 200, { proxy: value, applied, system: detectSystemProxy() });
  }
  if (p === '/api/proxy/test' && method === 'POST') {
    const url = String(body.url || 'https://www.baidu.com');
    const r = await probeProxy(url, Number(body.timeout) || 12000);
    return sendJson(res, 200, r);
  }

  if (p === '/api/settings' && method === 'POST') {
    if ('defaultHabitId' in body && !HABIT_IDS.has(String(body.defaultHabitId))) return sendJson(res, 400, { error: '未知的阅读习惯' });
    if ('autoReadInterval' in body) {
      const n = Number(body.autoReadInterval);
      if (!Number.isFinite(n) || n < 1 || n > 60) return sendJson(res, 400, { error: '翻页间隔需为 1–60 秒' });
      body.autoReadInterval = Math.round(n);
    }
    if ('historyLimit' in body) body.historyLimit = clampHistoryLimit(body.historyLimit);
    // 三个区域各自校验模式与颜色；图片仍只由专用接口写入，设置里只保存文件名。
    for (const [area, cfg] of Object.entries(BG_AREAS)) {
      if (cfg.mode in body) {
        if (!['default', 'color', 'image'].includes(body[cfg.mode])) return sendJson(res, 400, { error: `${area} 背景模式无效` });
        body[cfg.mode] = String(body[cfg.mode]);
      }
      if (cfg.color in body) {
        const c = String(body[cfg.color] || '').trim();
        if (!/^#[0-9a-f]{6}$/i.test(c)) return sendJson(res, 400, { error: '背景颜色格式应为 #RRGGBB' });
        body[cfg.color] = c.toLowerCase();
      }
      if (cfg.fit in body) {
        if (!BG_FITS.has(body[cfg.fit])) return sendJson(res, 400, { error: `${area} 背景适配方式无效` });
        body[cfg.fit] = String(body[cfg.fit]);
      }
      if (cfg.pos in body) {
        if (!BG_POSITIONS.has(body[cfg.pos])) return sendJson(res, 400, { error: `${area} 背景对齐位置无效` });
        body[cfg.pos] = String(body[cfg.pos]);
      }
      if (cfg.edge in body) {
        if (!BG_EDGES.has(body[cfg.edge])) return sendJson(res, 400, { error: `${area} 背景边缘过渡方式无效` });
        body[cfg.edge] = String(body[cfg.edge]);
      }
      if (cfg.edgeColor in body) {
        const c = String(body[cfg.edgeColor] || '').trim();
        if (!/^#[0-9a-f]{6}$/i.test(c)) return sendJson(res, 400, { error: '过渡色格式应为 #RRGGBB' });
        body[cfg.edgeColor] = c.toLowerCase();
      }
      if (cfg.edgeBlur in body) {
        const n = Number(body[cfg.edgeBlur]);
        if (!Number.isFinite(n) || n < 0 || n > 120) return sendJson(res, 400, { error: '过渡模糊强度需为 0–120' });
        body[cfg.edgeBlur] = Math.round(n);
      }
    }
    // 禁漫账号：密码会回填到设置页（本机应用，密码本来就明文存本机），
    // 空密码仍当「没改」处理，只有显式 clearJmPass 才清空。
    if ('jmUser' in body) body.jmUser = String(body.jmUser || '').trim().slice(0, 80);
    if (body.clearJmPass) { delete body.clearJmPass; body.jmPass = ''; }
    else if ('jmPass' in body) {
      const p = String(body.jmPass || '');
      if (!p) delete body.jmPass; else body.jmPass = p.slice(0, 120);
    }
    // 账号被清空就不该留着一个对不上号的密码（否则设置页看起来「有密码」，抓取却永远登不上）。
    if ('jmUser' in body && !body.jmUser) body.jmPass = '';
    // 通用快捷键面板：所有 hotkey* 字段统一按 e.code 组合校验，避免写入非法/危险值。
    for (const k of Object.keys(body)) {
      if (k !== 'autoReadHotkey' && !/^hotkey[A-Za-z0-9]+$/.test(k)) continue;
      const h = String(body[k] ?? '');
      if (h.length > 64 || !/^[A-Za-z0-9+]*$/.test(h)) return sendJson(res, 400, { error: '快捷键格式无效' });
      body[k] = h;
    }
    // 和谐模式：默认开关、密码类型/密码、密保答案、豁免标签。
    if ('harmonyDefaultOn' in body) body.harmonyDefaultOn = !!body.harmonyDefaultOn;
    if ('harmonyPassType' in body) {
      if (!['pin', 'gesture'].includes(body.harmonyPassType)) return sendJson(res, 400, { error: '密码类型无效' });
      body.harmonyPassType = String(body.harmonyPassType);
    }
    const passType = 'harmonyPassType' in body ? body.harmonyPassType : store.settings.harmonyPassType;
    if (body.clearHarmonyPass) { delete body.clearHarmonyPass; body.harmonyPass = ''; }
    else if ('harmonyPass' in body) {
      const p = normalizeHarmonyPass(body.harmonyPass, passType);
      if (!p) return sendJson(res, 400, { error: passType === 'gesture' ? '手势密码需连接 4–9 个不重复的点' : '数字密码需为 4–12 位数字' });
      body.harmonyPass = p;
    }
    if ('harmonySecurityAnswers' in body) {
      const arr = Array.isArray(body.harmonySecurityAnswers) ? body.harmonySecurityAnswers : [];
      const prev = store.settings.harmonySecurityAnswers || ['', '', ''];
      // 留空表示保留该题原答案（前端不下发明文），至少最终要有一题非空。
      const answers = Array.from({ length: 3 }, (_, i) =>
        String(arr[i] ?? '').trim().toLowerCase().slice(0, 80) || String(prev[i] ?? ''));
      if (!answers.some(Boolean)) return sendJson(res, 400, { error: '至少填写一道密保问题的答案' });
      body.harmonySecurityAnswers = answers;
    }
    if ('harmonyExemptTags' in body) {
      const arr = Array.isArray(body.harmonyExemptTags) ? body.harmonyExemptTags : [];
      body.harmonyExemptTags = [...new Set(arr.map(x => String(x ?? '').trim()).filter(Boolean))].slice(0, 50);
    }
    // windowSize 不再有设置页入口：由前端按真实窗口尺寸自动判定后同步过来（内部字段），
    // 后端用它派生 /api/home 的每行容量；navMode / navTextColor 仍是设置页选完即存。
    if ('windowSize' in body) {
      const v = String(body.windowSize);
      if (!Object.hasOwn(WINDOW_PRESETS, v)) return sendJson(res, 400, { error: '窗口大小无效' });
      body.windowSize = v;
      body.perRow = WINDOW_PRESETS[v].perRow; // 派生字段，仅供旧逻辑兼容
    } else delete body.perRow; // 每行本数不再由用户调整，忽略旧客户端传来的值
    if ('navMode' in body) {
      const m = String(body.navMode);
      if (!['fixed', 'collapsible'].includes(m)) return sendJson(res, 400, { error: '导航栏模式无效' });
      body.navMode = m;
    }
    if ('navTextColor' in body) {
      const c = String(body.navTextColor || '').trim().toLowerCase();
      if (c && !/^#[0-9a-f]{6}$/.test(c)) return sendJson(res, 400, { error: '导航栏文字颜色无效' });
      body.navTextColor = c;
    }
    Object.assign(store.settings, body);
    store.save();
    return sendJson(res, 200, { settings: publicSettings() });
  }

  /* ---------- 分区背景图片：内容区 / 左侧导航 / 顶栏，各自上传 / 读取 / 清除 ---------- */
  if (p === '/api/settings/bg-image' && method === 'POST') {
    const area = bgAreaName(u.searchParams.get('area'));
    const cfg = BG_AREAS[area];
    let ext = '';
    let buf = null;
    let nameHint = '';
    if (rawBgUpload) {
      // 浏览器/Electron 渲染进程的原生文件选择：前端直接以二进制上传，不依赖系统对话框接口。
      const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      try { nameHint = decodeURIComponent(String(req.headers['x-file-name'] || '')); } catch (_) { nameHint = ''; }
      ext = path.extname(nameHint).toLowerCase();
      if (!ext) ext = path.extname(String(u.searchParams.get('ext') || '')).toLowerCase();
      if (!ext) ext = BG_MIME_EXT[ct] || '';
      if (!bgExtOk(ext)) return sendJson(res, 400, { error: '请选择 jpg / png / webp / gif / bmp / avif 图片' });
      try { buf = await readRaw(req, 20 * 1024 * 1024); }
      catch (e) {
        return sendJson(res, e.message === 'too-large' ? 413 : 400,
          { error: e.message === 'too-large' ? '图片超过 20MB，请换一张小一些的' : '读取上传图片失败：' + e.message });
      }
      if (!buf.length) return sendJson(res, 400, { error: '图片内容为空' });
    } else {
      // 兼容旧调用：没有二进制请求体时仍弹系统文件选择框。
      const picked = await pickDialog('image');
      if (picked.error) return sendJson(res, 400, { error: picked.error });
      if (picked.canceled || !picked.path) return sendJson(res, 200, { canceled: true });
      nameHint = path.basename(picked.path);
      ext = path.extname(picked.path).toLowerCase();
      if (!bgExtOk(ext)) {
        return sendJson(res, 400, { error: '请选择 jpg / png / webp / gif / bmp / avif 图片' });
      }
      let size = 0;
      try { size = fs.statSync(picked.path).size; } catch (_) { return sendJson(res, 400, { error: '无法读取该图片' }); }
      if (size > 20 * 1024 * 1024) return sendJson(res, 400, { error: '图片超过 20MB，请换一张小一些的' });
      try { buf = fs.readFileSync(picked.path); } catch (_) { return sendJson(res, 400, { error: '无法读取该图片' }); }
    }
    if (ext === '.jpeg' || ext === '.jfif') ext = '.jpg';
    // 图片内容复制进本地历史缓存，设置里只存 id：原文件删除/改名都不会影响已保存的背景。
    let item;
    try { item = bgHistoryAdd(buf, ext, nameHint || (cfg.file + ext)); }
    catch (e) { return sendJson(res, 500, { error: '保存背景图片失败：' + e.message }); }
    // 旧图不删：留在历史里随时可重新应用；换图不再覆盖上一张。
    store.settings[cfg.image] = item.id;
    store.settings[cfg.mode] = 'image';
    store.save();
    return sendJson(res, 200, { canceled: false, area, image: item.id, settings: publicSettings(), history: bgHistoryPayload() });
  }
  if (p === '/api/settings/bg-image' && method === 'GET') {
    const fp = bgImagePath(u.searchParams.get('area'));
    if (!fp || !fs.existsSync(fp)) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    return fs.createReadStream(fp).pipe(res);
  }
  if (p === '/api/settings/bg-image' && method === 'DELETE') {
    const area = bgAreaName(u.searchParams.get('area'));
    const cfg = BG_AREAS[area];
    // 只解除应用，不删缓存文件：历史记录保留，之后仍可重新应用。
    store.settings[cfg.image] = '';
    if (store.settings[cfg.mode] === 'image') store.settings[cfg.mode] = 'default';
    store.save();
    return sendJson(res, 200, { area, settings: publicSettings(), history: bgHistoryPayload() });
  }

  /* ---------- 历史背景缓存：查看 / 预览 / 应用 / 单条删除 / 按需清除 ---------- */
  if (p === '/api/settings/bg-history' && method === 'GET') {
    return sendJson(res, 200, bgHistoryPayload());
  }
  if (p === '/api/settings/bg-history/file' && method === 'GET') {
    const item = bgHistoryFind(u.searchParams.get('id'));
    const fp = item ? bgHistoryFile(item) : '';
    if (!fp || !fs.existsSync(fp)) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[item.ext] || 'application/octet-stream',
      'Content-Length': item.size,
      'Cache-Control': 'private, max-age=86400'
    });
    return fs.createReadStream(fp).pipe(res);
  }
  if (p === '/api/settings/bg-history/scope' && method === 'POST') {
    const area = bgAreaName(body.area), cfg = BG_AREAS[area];
    const item = bgHistoryFind(body.id);
    const fp = item ? bgHistoryFile(item) : '';
    if (!item || !fp || !fs.existsSync(fp)) return sendJson(res, 404, { error: '这张历史背景已不存在，请刷新列表' });
    const on = !!body.on;
    if (on) {
      // 勾选即「替换」该区域的图，不是叠加使用；其它图在这个区域的勾选会随 usedBy 自动解除。
      store.settings[cfg.image] = item.id;
      store.settings[cfg.mode] = 'image';
    } else if (String(store.settings[cfg.image] || '') === item.id) {
      // 取消勾选只解除这张图；该区域若已经换成别的图，就不动它。
      store.settings[cfg.image] = '';
      if (store.settings[cfg.mode] === 'image') store.settings[cfg.mode] = 'default';
    }
    store.save();
    return sendJson(res, 200, { area, on, settings: publicSettings(), history: bgHistoryPayload() });
  }
  if (p === '/api/settings/bg-history' && method === 'DELETE') {
    const all = u.searchParams.get('all') === '1';
    const unused = u.searchParams.get('unused') === '1';
    const id = String(u.searchParams.get('id') || '');
    let ids = [];
    if (all) ids = bgHistoryRead().items.map(x => x.id);
    else if (unused) {
      const used = new Set();
      for (const cfg of Object.values(BG_AREAS)) {
        const v = String(store.settings[cfg.image] || '');
        if (v) used.add(v);
      }
      ids = bgHistoryRead().items.filter(x => !used.has(x.id)).map(x => x.id);
    } else {
      if (!BG_ID_RE.test(id)) return sendJson(res, 400, { error: '历史记录编号无效' });
      ids = [id];
    }
    const out = bgHistoryRemove(ids);
    return sendJson(res, 200, Object.assign({ ok: true }, out, { settings: publicSettings(), history: bgHistoryPayload() }));
  }

  // 和谐模式密码校验：密码只留本机，前端拿不到明文，只能把输入送回来比对。
  if (p === '/api/harmony/verify' && method === 'POST') {
    const saved = String(store.settings.harmonyPass || '');
    if (!saved) return sendJson(res, 200, { ok: true, noPass: true });
    const type = store.settings.harmonyPassType === 'gesture' ? 'gesture' : 'pin';
    const input = normalizeHarmonyPass(body.pass, type);
    return sendJson(res, 200, { ok: !!input && input === saved });
  }

  // 设置/修改和谐模式密码前的安全校验：三道预留问题答对任意一道即可。
  if (p === '/api/harmony/security-check' && method === 'POST') {
    const saved = (store.settings.harmonySecurityAnswers || []).map(x => String(x || '').trim().toLowerCase());
    if (!saved.some(Boolean)) return sendJson(res, 200, { ok: false, notSet: true });
    const answers = Array.isArray(body.answers) ? body.answers : [];
    const ok = saved.some((v, i) => v && String(answers[i] ?? '').trim().toLowerCase() === v);
    return sendJson(res, 200, { ok });
  }

  // 禁漫登录测试：先看「抓取窗口」里的登录态（不依赖 Python），再用设置里的账号走 jmcomic 校验。
  // 禁漫账号回填：设置页要把已保存的密码显示在输入框里（本机应用，密码本来就明文存在
  // data/library.json），所以单独给一个只读接口，不塞进 bootstrap —— 密码不必每次加载页面都下发。
  if (p === '/api/jm/account' && method === 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    return sendJson(res, 200, {
      user: String(store.settings.jmUser || ''),
      pass: String(store.settings.jmPass || '')
    });
  }
  if (p === '/api/jm/login-test' && method === 'POST') {
    const settings = Object.assign({}, store.settings, body || {});
    // 前端不回显密码：测试时密码框留空，就用已保存的那份。
    if (!String(settings.jmPass || '')) settings.jmPass = store.settings.jmPass || '';
    // 没填账号也允许测：抓取窗口里登录过的话，那条路本身就是可用的登录态。
    const r = await testJmLogin(settings);
    return sendJson(res, 200, r);
  }
  // 浏览器抓取通道：站点被 Cloudflare 挡住时，在软件内开一个抓取窗口取页面。
  if (p === '/api/browser/status' && method === 'GET') {
    let mod = null, cdp = null;
    try { mod = require('./fetch-window'); } catch (_) { mod = null; }
    try { cdp = require('./browser-cdp'); } catch (_) { cdp = null; }
    let st;
    if (mod) {
      st = mod.status();
      // 内置窗口不可用时（浏览器模式），再看外部调试端口是否开着
      if (!st.available && cdp) {
        try {
          const ext = await cdp.status();
          if (ext.available) st = { ...ext, mode: 'cdp', opened: true };
          else st.error = (st.error || '') + (ext.error ? `；外部调试端口：${ext.error}` : '');
        } catch (_) { /* 保持内置窗口的结论 */ }
      }
    } else if (cdp) {
      try { st = { ...(await cdp.status()), mode: 'cdp' }; }
      catch (e) { st = { available: false, mode: 'none', error: e.message || '检测失败' }; }
    } else {
      st = { available: false, mode: 'none', error: '当前环境不支持浏览器抓取' };
    }
    return sendJson(res, 200, { ...st, enabled: store.settings.browserFetch !== false });
  }
  if (p === '/api/browser/open' && method === 'POST') {
    const pick = String(store.settings.metadataBaseUrl || '').split(/[,，\s]+/).map(s => s.trim()).filter(Boolean)[0];
    const url = String(body.url || '').trim() || pick || 'https://18comic.vip';
    try {
      const mod = require('./fetch-window');
      const r = await mod.open(url);
      return sendJson(res, 200, { opened: true, mode: 'window', url: r.url || url });
    } catch (e) {
      return sendJson(res, 200, { opened: false, error: e.message || '打开抓取窗口失败' });
    }
  }
  if (p === '/api/browser/close' && method === 'POST') {
    try { require('./fetch-window').close(); return sendJson(res, 200, { closed: true }); }
    catch (e) { return sendJson(res, 200, { closed: false, error: e.message }); }
  }

  // 剪贴板导入：浏览器复制页面 → 软件自动认出作品并写回，不经过网络，不受 Cloudflare 影响。
  if (p === '/api/metadata/clipboard' && method === 'POST') {
    return sendJson(res, 200, importFromClipboard(body));
  }

  if (p === '/api/metadata/import' && method === 'POST') {
    const c = store.comic(body.id);
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const meta = parseMetadataAny(body.html, c.code);
    applyFetched(c, meta, 'html', { replaceLists: true });
    if (meta.publishDate) c.publishDate = meta.publishDate;
    store.upsertComic(c);
    return sendJson(res, 200, publicComic(c, true));
  }

  return sendJson(res, 404, { error: '未找到接口：' + p });
}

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

/** 允许访问的根目录缓存：作品路径都在书库根下，按数据版本重建一次即可，
 *  避免每张图片请求都对 2500+ 条作品做 path.relative。 */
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
  for (const c of store.comics) {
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

function serveMedia(res, u) {
  const abs = normalizePath(u.searchParams.get('p') || '');
  if (!abs || !isImage(abs) || !isAllowed(abs) || !fs.existsSync(abs)) {
    res.writeHead(404); return res.end('Not found');
  }
  const stat = fs.statSync(abs);
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'public, max-age=3600'
  });
  fs.createReadStream(abs).pipe(res);
}

/**
 * 数据被外部改动（例如在客户端运行时用脚本重命名了文件夹并改了 library.json），
 * 运行中的客户端内存里可能还留着旧封面路径，卡片就会裂图。
 * 请求封面时按当前 path 现场重扫一次、只在内存里纠正，不写库（写库交给下次正常保存）。
 */
function healStaleCover(c) {
  if (!c || c.lost || !c.path || !fs.existsSync(c.path)) return;
  if (c.cover && fs.existsSync(c.cover)) return;
  try {
    const { pages, chapters } = collectPages(c.path);
    const first = (pages || []).find(p => isImage(p) && isAllowed(p));
    if (!first) return;
    c.cover = first;
    if (pages.length) { c.pageCount = pages.length; c.chapters = chapters; }
  } catch (_) { /* 扫描失败就保持原样，交给下面的回退逻辑 */ }
}

/** 缩略图：有缓存直接读；没有则按需实时生成一张；纯 Node 无 nativeImage 时回退原图。 */
function serveThumb(res, u) {
  const id = String(u.searchParams.get('id') || '');
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) { res.writeHead(404); return res.end('Not found'); }
  const fp = thumbPath(id);
  if (!fs.existsSync(fp)) {
    let c = store.comic(id);
    healStaleCover(c);
    // 缺缓存时绝不在主进程同步解码大图：旧方案每 30ms 一张排队解码，全库 2700+ 张排队期间
    // 服务进程被反复卡住，是加载卡顿的主因。现在直接流式回退原图（浏览器异步解码），
    // 由前端把已解码的封面缩到 220px 后 POST /api/thumb 回填缓存，下次请求即命中。
    if (!fs.existsSync(fp)) {
      c = store.comic(id);
      if (c && c.cover && fs.existsSync(c.cover) && isImage(c.cover) && isAllowed(c.cover)) {
        const abs = c.cover;
        const st = fs.statSync(abs);
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
          'Content-Length': st.size,
          'Cache-Control': 'public, max-age=3600'
        });
        return fs.createReadStream(abs).pipe(res);
      }
      res.writeHead(404); return res.end('Not found');
    }
  }
  const stat = fs.statSync(fp);
  res.writeHead(200, {
    'Content-Type': 'image/jpeg',
    'Content-Length': stat.size,
    'Cache-Control': 'public, max-age=86400'
  });
  fs.createReadStream(fp).pipe(res);
}

module.exports = {
  handle, serveMedia, serveThumb,
  // 插件通过这里复用主程序共用的底层能力，避免复制文件夹改名/元数据写回逻辑。
  helpers: { applyFetched, renameComicFolderToTitle, displayTitleOf, testJmLogin, fetchOnline }
};
