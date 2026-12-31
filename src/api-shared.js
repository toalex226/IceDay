/* IceDay 后端 · api-shared.js
 * API 层共享工具：公开数据结构转换、查询/排序、合集与详情动作、元数据导入、
 * 背景与设置投影、以及 /media、/thumb 的服务实现。
 * 由 api.js 与 routes/*.js 引入；模块加载时会执行原有的启动自愈与数据迁移。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const store = require('./store');
const { scanRoot, browseFolders, collectPages, parseFolderName, repairTitle, pickTitleFromName, pickTitlesFromName, stripLeadingIndexNumber, loadScanIndex, nameKey, simNameKey, hasResidualBrackets } = require('./scanner');
const { comicFromEntry, applyMetadata, enrich, fetchOnline, testJmLogin, parse18ComicHtml, parseMetadataHtml, isSiteName, guessAlbumId } = require('./metadata');
const { ignoredKey } = require('./tag-normalize');
const searchQuery = require('./search-query');
const { sendJson, readBody, normalizePath, uniq, splitBilingualTitle, nowISO, idFrom, isImage, APP_ROOT, isAppDir, isUnder } = require('./util');
const { recycleIds, listRecycle, restoreIds, purgeIds, DELETE_DIR } = require('./recycle');
const { sameWork, sequelInfo, isSequelPair, findDuplicates, moveDuplicates, listDuplicates, restoreDuplicates, deleteDuplicates, replaceKeeper, ensureFolder, adoptOrphans, compareDuplicate, healDuplicates, duplicateStatus, DUPLICATES_DIR } = require('./duplicates');
const { FAILED_DIR, LIST_FILE: FAILED_LIST_FILE, inFailedDir, ensureFolder: ensureFailedFolder, writeFailureList, markFailed, markLegacyUnfetched, restoreFailed, listFailed, failedStatus, userFailReason } = require('./failed');
const { HABITS, HABIT_IDS } = require('./habits');
const { recommend } = require('./recommend');
const { thumbPath, THUMBS_DIR, writeThumbMeta, dropThumb } = require('./thumbs');
const readerPages = require('./reader-pages');
const { applyProxy, detectSystemProxy, detectProxyAuto, normalize: normalizeProxy, probe: probeProxy } = require('./proxy');
const archive = require('./archive');
const folderNaming = require('./folder-naming');
const titleNoiseMemory = require('./title-noise-memory');
const { normalizeAuthorTagsForTitle } = require('./author-tags');
const { uniqueDest, moveFolderSync } = require('./fsmove');
const { attachByIds, detachByIds } = require('./bundles');
const forward = require('./forward');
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
    .filter(c => !(c.reviews || []).length && !c.favorite && !c.progress && !bookmarked.has(String(c.id)))
    .map(c => c.id));
  if (orphanIds.size) {
    store.data.comics = store.comics.filter(c => !orphanIds.has(c.id));
    changed = true;
  }
  if (changed) { store.save(); console.log(`[自愈] 已移除 ${badFolders.length} 个程序目录书库、${badComics.length} 条误判漫画记录、清理 ${orphanIds.size} 条无数据的失联记录`); }
}

// 启动时先自愈，再确保检视库已注册为书库，并认领 duplicates/ 里尚无记录的旧文件夹。
try { sanitizeAppRoot(); ensureFolder(); ensureFailedFolder(); adoptOrphans(); } catch (e) { console.error('检视库初始化失败', e.message); }
// 历史遗留的本地空壳（没有任何抓取元数据）补进抓取失败库：文件不动，只打失败标记。
try {
  const n = markLegacyUnfetched();
  if (n) console.log(`[IceDay] 已把 ${n} 部从未抓取过元数据的作品归入「抓取失败库」`);
} catch (e) { console.error('历史未抓取作品归类失败', e.message); }
// 自愈：已移入回收站的作品若还残留 inFailed（旧版本回收时没清），一并摘除，
// 否则它会在失败库里留一张文件夹已移走、封面读不到的空白页。
try {
  const ghosts = store.comics.filter(c => c.inFailed && c.lost);
  if (ghosts.length) {
    for (const c of ghosts) {
      delete c.inFailed; delete c.failedReason; delete c.failedAt;
      delete c.failedOriginalPath; delete c.failedOriginalRoot;
    }
    store.save();
    try { require('./failed').writeFailureList(); } catch (_) {}
    console.log(`[IceDay] 已把 ${ghosts.length} 部已进回收站的作品从「抓取失败库」摘除`);
  }
} catch (e) { console.error('失败库残留清理失败', e.message); }
// 无效标签库兜底清理：严格逐字符同名（仅去首尾空白）的标签从全库删除，启动时扫一遍不留残渣。
try {
  const purged = store.purgeIgnoredAll();
  if (purged.removed) {
    refreshBundleSnapshots();
    store.save();
    console.log(`[IceDay] 已按无效标签库清理 ${purged.comics} 部作品共 ${purged.removed} 条同名标签`);
  }
} catch (e) { console.error('无效标签库启动清理失败', e.message); }

// 进程退出前把节流中的进度写入磁盘，避免丢失最近的阅读位置。
process.on('exit', () => { try { store.flushSave(); } catch (_) {} });

// 缩略图缓存由前端回填：/thumb 缺缓存时流式回退原图，前端把已解码的图在画布上缩到
// 176px 宽并导出 WebP 后 POST /api/thumb 写入缓存。主进程不做任何同步图片解码（旧队列是加载卡顿的主因）。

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
  // 自定义密保问题文本要下发（校验弹窗与设置页按它显示），数组长度就是问题道数，空串=回落内置预设题。
  s.harmonySecurityQuestions = (store.settings.harmonySecurityQuestions || ['']).map(x => String(x || '').trim());
  delete s.harmonyPass;
  delete s.harmonySecurityAnswers;
  // 转发压缩包密码只留本机，前端只拿到「是否已设置」的状态。
  s.zipPassSet = !!store.settings.zipPass;
  delete s.zipPass;
  return s;
}

/**
 * 背景分为内容区 / 左侧导航两个独立区域。
 * 图片固定存在 data/ 下，文件名只由后端生成；区域参数不在白名单时一律按内容区处理。
 */
const BG_AREAS = {
  content: { mode: 'appBgMode', color: 'appBgColor', image: 'appBgImage', fit: 'appBgFit', pos: 'appBgPos',
    edge: 'appBgEdge', edgeColor: 'appBgEdgeColor', edgeBlur: 'appBgEdgeBlur', file: 'app-background', fallback: '#f4f6fa' },
  nav: { mode: 'navBgMode', color: 'navBgColor', image: 'navBgImage', fit: 'navBgFit', pos: 'navBgPos',
    edge: 'navBgEdge', edgeColor: 'navBgEdgeColor', edgeBlur: 'navBgEdgeBlur', file: 'nav-background', fallback: '#edf0f6' }
};
/** 背景图片适配方式与对齐位置白名单；不在白名单的值一律回退到 cover / center。 */
const BG_FITS = new Set(['cover', 'contain', 'fill', 'tile']);
const BG_POSITIONS = new Set(['center', 'top', 'bottom', 'left', 'right']);
/** 完整显示时留边过渡方式：模糊延展 / 纯色填充。 */
const BG_EDGES = new Set(['blur', 'color']);
const BG_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.jfif', '.png', '.webp', '.gif', '.bmp', '.avif']);
/* 窗口大小只分两档：大窗口维持原有密度，小窗口减少每行/每页数量换取更大的封面。
 * 前端的 --cols / pageCapacity 与这里的 /api/home 行容量都由同一组数值派生，保证前后端一致。 */
const WINDOW_PRESETS = { large: { perRow: 8, rows: 8 }, small: { perRow: 4, rows: 8 } };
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

/** 和谐模式密码归一化：只支持 4–12 位纯数字，非法返回空串。 */
function normalizeHarmonyPass(raw) {
  const v = String(raw ?? '').trim();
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
          enabled: store.isFolderEnabled(f),
          count: store.comics.filter(c => !c.lost && !c.inBundleId && !c.inFailed && inFolder(c, f.path)).length
        })),
        collections: collectionsPayload(),
        shelfTags: store.shelfTags,
        pinTags: store.data.pinTags || [],
        tagOrder: store.data.tagOrder || [],
        // 带上后端算好的匹配键，前端展示过滤与后端拦截保持同一口径（严格逐字符同名，仅去首尾空白）。
        ignoredTags: store.ignoredTags.map(t => ({ ...t, key: ignoredKey(t.name) })),
        tagAliases: store.tagAliases,
        equivalentTags: store.equivalentTags,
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
 * 抓取结果里的站点编号能否采纳（写回编号的唯一守卫）：
 * 目标编号已被书库另一部在册作品占用时拒绝改写，防止分集/合集页把编号覆盖成别人的号，
 * 导致两条记录撞号、作品名一起被改坏。单部抓取、批量重抓、压缩包导入写回前统一调用。
 */
function canAdoptFetchedCode(comic, remote) {
  const next = String((remote && remote.code) || '').trim();
  if (!next) return true;
  const cur = String((comic && comic.code) || '').trim();
  if (next === cur) return true;
  const selfId = comic && comic.id;
  return !(store.data.comics || []).some(x => x && x.id !== selfId && !x.lost && String(x.code || '').trim() === next);
}

/**
 * 展示用作品名：只留作品名本身，不把「_禁漫号」带进界面。
 * 抓取结果里站点标题常是「[汉化组] (Cxx) [社团 (作者)] 作品名 (原作)【中国翻訳】」格式：
 * 传入抓取到的作者名后，按作者段/作品名段区分（见 scanner.pickTitleFromName），
 * 再剥掉末尾编号。manual=true 时保留用户手填标题，不做括号解析。
 */
function displayTitleOf(title, code, authors, options = {}) {
  const raw = String(title || '').replace(/\s+/g, ' ').trim();
  if (!raw || isSiteName(raw)) return '';
  const c = String(code || '').trim();
  const strict = !!options.strict;
  let t;
  if (!options.manual && /[\[\]【】()（）{}〔〕]/.test(raw)) {
    t = pickTitleFromName(raw, c, { authors, strict });
    if (!t) {
      // 严格模式：括号标题里拿不准作品名就放弃，不拿原始字符串/旧解析硬凑一个名字。
      if (strict) return '';
      t = repairTitle(raw, '') || raw;
    }
  } else {
    t = repairTitle(raw, '') || raw;
  }
  if (c) {
    // 只剥末尾的编号后缀，避免误伤标题里的数字（repairTitle 只看文件夹名，这里按实际禁漫号再兜一层）。
    const re = new RegExp('[\\s_\\-—·]*' + c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'i');
    t = t.replace(re, '');
  }
  t = stripLeadingIndexNumber(String(t || '').replace(/^[\s_\-—·,.、|]+|[\s_\-—·,.、|]+$/g, '').trim());
  if (strict) {
    // 解析完还残留括号标签 / 纯数字 / 站点名 / 纯翻译词，都说明没抓到可信作品名：宁可不命名。
    // 唯一允许的括号是作品名后的刊物期号（如 ヨゴレタカノジョ(COMIC X-EROS #37)），属于作品名。
    if (!t || t.length < 2 || /^[A-Za-z]?\d+$/.test(t) || hasResidualBrackets(t)) return '';
    if (isSiteName(t)) return '';
    // 显示名等于作者名说明把作者段当成了作品名：宁可不命名（记入疑问清单）也不能拿作者当作品名。
    if ((Array.isArray(authors) ? authors : []).some(a => simNameKey(a) && simNameKey(a) === simNameKey(t))) return '';
    if (/^(?:汉化|漢化|翻译|翻譯|翻訳|中文|官中|中国翻訳|中文翻訳|中國翻訳|dl版|r-?18g?|無修正|无修正|オリジナル|同人誌)$/i.test(t)) return '';
  }
  return t;
}

/** 用户约定的入库命名：完整原标题_禁漫号（分集带 chapterMarker 时为 完整原标题_第N話_禁漫号）；
 * 规则唯一实现在 folder-naming.js。 */
function titledFolderName(title, code, chapterMarker) {
  return folderNaming.folderNameOf(title, code, chapterMarker);
}

/** 分集显示名里的「（第N話）」尾缀只在界面显示用；拆回原标题给目录命名时去掉。 */
function stripChapterDisplayMarker(title, marker) {
  const t = String(title || '').trim();
  const m = String(marker || '').trim();
  if (!m) return t;
  const esc = m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const out = t.replace(new RegExp('\\s*（' + esc + '）\\s*$'), '').trim();
  return out || t;
}

/**
 * 抓取成功后把本地文件夹重命名为「完整原标题_禁漫号」
 * （用户要求：整个原标题原样保留，包含括号标签；降噪只用于界面显示名）。
 * 只改磁盘目录名与该 comic 的派生字段，id 保持不变（书签/合集/书评都按 id 引用）。
 * 改名失败只记日志、不影响已经抓取成功的元数据。
 */
function renameComicFolderToTitle(c, originalTitle, chapterMarker) {
  const marker = chapterMarker !== undefined ? String(chapterMarker || '').trim() : String(c.chapterMarker || '').trim();
  const name = titledFolderName(originalTitle, c.code, marker);
  // 合集成员也要能改名：合集记录按 id 引用成员，磁盘目录改名不会打断引用。
  // 之前跳过 inBundleId 的作品，导致误编成 1496/1497 的压缩包作品永远停在纯数字目录名。
  if (!name || !c.path || c.lost || isReservedAppPath(c.path)) return false;
  const cur = path.basename(c.path);
  if (cur === name) return false; // 已经是作品名，不动
  if (!fs.existsSync(c.path) || !fs.statSync(c.path).isDirectory()) return false;
  const dest = uniqueDest(path.join(path.dirname(c.path), name));
  if (dest === c.path) return false;
  const oldDir = c.path;
  const oldCover = c.cover || '';
  try {
    moveFolderSync(c.path, dest);
    const { pages, chapters } = collectPages(dest);
    c.path = dest; c.folderPath = dest; c.folderName = path.basename(dest);
    // folderRoot 不变（同一父目录），id 不变（引用稳定性）。
    if (pages.length) { c.cover = pages[0]; c.pageCount = pages.length; c.chapters = chapters; }
    // 合集封面：未固定时沿用第一话；手动固定的合集封面若来自这个分册，先把固定页路径跟到新目录，
    // 再刷新相关合集封面（路径失效时 refreshBundleCover 会清标记回退第一话）。
    for (const b of (store.data.comics || [])) {
      if (!b || !b.isBundle || !Array.isArray(b.bundleIds)) continue;
      if (b.coverPinnedBy === c.id && b.cover) {
        const rel = path.relative(oldDir, b.cover);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
          const nextCover = path.join(dest, rel);
          if (fs.existsSync(nextCover)) b.cover = nextCover;
        }
      }
      if (b.bundleIds[0] === c.id || b.coverPinnedBy === c.id || (oldCover && b.cover === oldCover)) refreshBundleCover(b);
    }
    c.renamedFrom = cur;
    // 改名只换目录名/路径，不改变「这份重复已经被用户处理过」的结论：不清理 duplicateHandled。
    // 之前在这里删标记，导致合集成员/误判还原的副本在抓取改名后被重新判重、再次弹进检视库。
    return true;
  } catch (e) {
    console.error('重命名文件夹失败（元数据已保存）', c.id, e.message);
    return false;
  }
}

/**
 * 抓取成功后的统一改名入口（所有抓取/刷新/添加入口都走这里）：
 *  - 本地文件夹名 = 「完整原标题_禁漫号」：直接取站点完整原标题（不降噪），
 *    交 folder-naming.js#folderNameOf 落地；
 *  - 界面显示标题 = displayTitleOf() 降噪后的作品名（按作者段排除作者/社团块）；
 *  - 没有禁漫号或没有原标题时不改名；显示名拿不准时保留原标题显示，但文件夹仍按完整原标题命名。
 * 合集本体跳过；改名失败只记日志并返回 renamed:false，不影响已抓取的元数据。
 */
function renameComicFolderForFetched(c, remote) {
  const res = { renamed: false, name: '', folderName: (c && c.folderName) || '' };
  if (!c || c.isBundle) return res;
  const meta = typeof remote === 'string' ? { title: remote } : (remote || {});
  const code = String(c.code || meta.code || '').trim();
  if (!code) return res;
  // 分集规范显示名「原标题（第N話）」已由 metadata 生成；目录命名的原标题取 chapterBaseTitle，
  // 没有时从显示名剥掉「（第N話）」尾缀，避免把界面话序括号带进文件夹名。
  // 站点原始完整标题（siteRawTitle）直接用于目录命名：原串已含分集信息（如「… | 第2話 無修正版」），
  // 不再拆开重拼、也不再叠加 _第N話_；界面显示名仍按原规则降噪，不受影响。
  const marker = String(meta.chapterMarker || c.chapterMarker || '').trim();
  const fallbackTitle = stripChapterDisplayMarker(meta.title || c.title || '', marker);
  const baseTitle = folderNaming.originalTitleOf(meta.chapterBaseTitle || fallbackTitle);
  const siteRaw = folderNaming.originalTitleOf(meta.siteRawTitle || '');
  // 站点分集页 h1 为「完整原标题 | 第N話 分集名」；目录命名按用户口径「第几话在前、然后是原标题」，
  // 把 | 右侧的话序/分集标签移到最前，原标题与分集名一字不删，末尾仍由 folderNameOf 保留 _禁漫号。
  const parts = siteRaw.split(/\s*\|\s*/);
  const ordered = parts.length === 2 && /^第\s*\d+\s*[話话章回卷]/.test(parts[1])
    ? parts[1] + ' | ' + parts[0]
    : siteRaw;
  const originalTitle = ordered || baseTitle;
  const folderMarker = siteRaw ? '' : marker;
  // 作者统一走 author-tags 规则：去掉括号别名（(松竜)→松竜）、带空格的社团名整体保留（不拆成多个作者）。
  const authors = normalizeAuthorTagsForTitle(meta.authors || c.authors || [], [baseTitle], 10);
  const name = marker && meta.title
    ? String(meta.title).replace(/\s+/g, ' ').trim()
    : displayTitleOf(baseTitle, code, authors, { strict: true });
  res.name = name;
  // 双语副标题：中文当主标题显示，日文原标题存 altTitle 显示在下方；已有副标题不覆盖。
  const pair = marker ? null : pickTitlesFromName(baseTitle, code, { authors, strict: true });
  const folderAlt = c.folderName ? (parseFolderName(c.folderName).altTitle || '') : '';
  const alt = (pair && pair.altTitle) || folderAlt;
  if (alt) {
    res.altTitle = alt;
    if (name && !c.altTitle) c.altTitle = alt;
  }
  if (!originalTitle) return res;
  // 每个抓取到的完整原标题都记入「标题降噪记忆」；严格模式拿不准（name 为空）另记疑问清单并导出清单，
  // 供用户逐条分析。记录失败只记日志，绝不影响抓取/改名结果。
  try {
    titleNoiseMemory.record({ comicId: c.id, code, originalTitle: baseTitle, authors, displayTitle: name });
  } catch (e) {
    console.error('记录标题降噪记忆失败', e && e.message);
  }
  res.renamed = renameComicFolderToTitle(c, originalTitle, folderMarker);
  res.folderName = c.folderName || res.folderName;
  return res;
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
async function importArchive(a, root, settings, skipDuplicates, opts = {}) {
  const result = { name: a.name, code: a.code, ok: false, status: '', title: '', folder: '', reason: '', archiveDeleted: false };
  let imported = false;
  if (!a.code) {
    result.status = 'nocode';
    result.reason = '压缩包名里没有禁漫号，跳过抓取';
    return result;
  }
  // 已入库（同一 code 且目录仍在书库内）：不重复解压，直接删掉这个重复压缩包。
  // 作品内容已完整入库，多余的原包只会反复堆积，故检测到同禁漫号即清理。
  const dup = store.comics.find(c => !c.lost && c.code === a.code && isUnder(c.path || '', root));
  if (dup) {
    result.status = 'duplicate';
    result.reason = '书库中已有同禁漫号作品，已删除重复压缩包';
    result.folder = dup.path;
    result.archiveDeleted = deleteImportedArchive(a);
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
    if (opts.onlineDisabled) {
      fetchErr = '本次导入已熔断联网，跳过抓取';
    } else {
      try {
        remote = await fetchOnline(a.code, settings, { strict: true, force: true, onBlocked: opts.onBlocked });
        if (!remote) throw new Error('未解析到作品信息');
      } catch (e) {
        fetchErr = e.message || '抓取失败';
        // 站点级失败也算失控：一次性熔断，后续压缩包与作品都不再联网。
        if (opts.onBlocked && /403|429|验证|Cloudflare|超时|不可达|网络/.test(fetchErr)) {
          opts.onBlocked('archive:' + fetchErr.slice(0, 60));
        }
      }
    }

    // 目标文件夹名：抓到用「完整原标题_禁漫号」（整个原标题原样保留，降噪只用于界面显示名）；
    // 抓不到沿用压缩包名。标题与代码都按站点最终结果清洗（站点可能把旧编号跳到新编号）。
    const siteCode = (remote && remote.code) || a.code;
    const chapterMarker = remote ? String(remote.chapterMarker || '').trim() : '';
    const originalTitle = remote && remote.title
      ? folderNaming.originalTitleOf(remote.chapterBaseTitle || stripChapterDisplayMarker(remote.title, chapterMarker))
      : '';
    const fetchedDisplayTitle = remote && remote.title
      ? (chapterMarker ? String(remote.title).replace(/\s+/g, ' ').trim() : displayTitleOf(remote.title, siteCode, remote.authors, { strict: true }))
      : '';
    const folderName = originalTitle
      ? titledFolderName(originalTitle, siteCode, chapterMarker)
      : archive.safeFolderName(path.basename(a.name).replace(archive.ARCHIVE_RE, '')) || a.name.replace(archive.ARCHIVE_RE, '');
    const dest = uniqueDest(path.join(a.dir, folderName));
    moveFolderSync(comicRoot, dest);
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
      // 站点把编号指到书库里已有作品占用中的号：保留压缩包解析出的原号，避免撞号覆盖。
      if (!canAdoptFetchedCode(comic, remote)) {
        remote = { ...remote, code: a.code };
        delete remote.redirectedFrom;
      }
      const initialTitle = comic.title;
      applyFetched(comic, remote, 'online', { replaceLists: true });
      // 严格命名：只有解析出可信作品名才写回显示标题；拿不准就保留解压时的原名（宁可少命名，不要错命名）。
      comic.title = fetchedDisplayTitle || initialTitle || folderName;
      if (remote.publishDate) comic.publishDate = remote.publishDate;
      if (remote.code) comic.code = remote.code;
      comic.metaFetchedAt = nowISO();
      result.title = comic.title;
    }
    comic.path = dest; comic.folderPath = dest; comic.folderName = path.basename(dest);
    comic.folderRoot = root; comic.cover = pages[0]; comic.pageCount = pages.length; comic.chapters = chapters;
    comic.archiveImported = true; // 标记来自压缩包（扫描跳过重复；改名已在抓取后统一执行）
    store.upsertComic(comic, { deferred: !!opts.deferred });
    imported = true; // 已解压且已入库，原包可以安全删除

    if (remote) {
      result.ok = true; result.status = 'ok';
    } else {
      // 抓不到：解压完成、作品已入库，一律归入失败库。
      // 失败原因统一走用户短句（网络类→网络错误，其余→未抓取到作品，可能需要登录）。
      const reason = userFailReason(fetchErr || '按禁漫号抓取失败，已先解压');
      markFailed([comic.id], reason, { deferred: !!opts.deferred });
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
    if (imported && !opts.deferred) result.archiveDeleted = deleteImportedArchive(a);
    // 批量导入：先保留原包，等整批 save() 成功后再删，避免写盘失败时「数据没落盘、原包也没了」。
    if (imported && opts.deferred) result.archiveToDelete = a.path;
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

/** 迭代统计文件夹占用空间（不跟随符号链接，文件过多时提前返回并标注）。
 *  异步分片：每 2000 项让出一次事件循环，让 /api/cancel 能被处理；isCanceled() 为真立即中止并返回 canceled。 */
async function folderStats(root, isCanceled = null) {
  const out = { bytes: 0, files: 0, dirs: 0, truncated: false, canceled: false, error: '' };
  const stack = [root];
  let scanned = 0;
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (e) { out.error = out.error || e.message; continue; }
    for (const en of entries) {
      if (++scanned > 300000) { out.truncated = true; return out; }
      if (scanned % 2000 === 0) {
        if (isCanceled && isCanceled()) { out.canceled = true; return out; }
        await new Promise(r => setImmediate(r)); // 让出事件循环期间 /api/cancel 可能到达
        if (isCanceled && isCanceled()) { out.canceled = true; return out; }
      }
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

/** 阅读历史按页保留：每页固定 64 本、最多 3 页（192 本）。前后端同规则。 */
const HISTORY_PAGE_SIZE = 64;
const HISTORY_MAX_PAGES = 3;
/** 保留页数：钳到 1–3 页；空值/非法值回 3 页。 */
function clampHistoryPages(v) {
  const raw = String(v ?? '').trim();
  const n = raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? Math.max(1, Math.min(HISTORY_MAX_PAGES, Math.round(n))) : HISTORY_MAX_PAGES;
}
/** 保留页数换算成作品上限（每页 64 本）。 */
function historyLimitOf(pages) { return clampHistoryPages(pages) * HISTORY_PAGE_SIZE; }
/** 旧字段 historyLimit（按本）：钳到 1–192，仅用于兼容旧客户端提交与旧数据折算，新逻辑统一按页计。 */
function clampHistoryLimit(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(1, Math.min(HISTORY_MAX_PAGES * HISTORY_PAGE_SIZE, Math.round(n))) : HISTORY_MAX_PAGES * HISTORY_PAGE_SIZE;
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

/** 封面文件指纹（大小 + 修改时间，36 进制）：删掉旧封面页或替换同名图后 URL 随之变化，
 *  避免浏览器复用同一地址的旧解码图（表现为删过一次后第二次封面不再刷新）。 */
function coverFingerprint(file) {
  try {
    const st = fs.statSync(file);
    return Math.round(st.mtimeMs).toString(36) + '-' + st.size.toString(36);
  } catch (_) { return ''; }
}
function coverUrlOf(id, file) {
  const v = file ? coverFingerprint(file) : '';
  return '/thumb?id=' + encodeURIComponent(id) + (v ? '&v=' + v : '');
}

function publicComic(c, withPages = false) {
  // 封面页被外部删除/替换（如在本地删除最前面的图片）时，先按目录现状纠正旧封面，
  // 否则详情和列表仍拿到已删文件，封面刷新不出来。
  healStaleCover(c);
  // 合集的标签/作者/登场人物/作品继承自全部成员（并集），普通作品原样返回。
  const o = Object.assign({}, store.withBundleTags(c));
  o.harmonyExempt = isHarmonyExempt(c);
  // 四类元数据统一按规范化 key 合并输出：别名解析到规范写法（扶他→扶她），
  // 同键不同写法（NTR/ntr、（松果）/松果）只展示使用最多的那个写法，界面不再出现两个入口。
  for (const k of ['tags', 'authors', 'characters', 'works']) {
    if (Array.isArray(o[k])) o[k] = store.canonicalizeList(k, o[k]);
  }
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
  // 一律走 /thumb：有缓存直接读 176px webp，没有则回退原图并等前端按需回填（首次一张，之后长期命中）。
  // 避免列表同屏近百张时直接解码原始大图。URL 带封面文件指纹，封面换了地址就变，强制重新加载。
  const coverVer = (!c.lost && c.cover) ? coverFingerprint(c.cover) : '';
  o.coverUrl = (!c.lost && c.cover) ? '/thumb?id=' + encodeURIComponent(c.id) + (coverVer ? '&v=' + coverVer : '') : '';
  // 原图地址：横版封面在竖卡片里要靠高度撑开，176px 缩略图不够会糊，前端据此按需换原图。
  // 只是一段字符串，不额外请求/解码；失效/越界文件留空让前端回退缩略图。
  o.coverFullUrl = (!c.lost && c.cover && isImage(c.cover) && isAllowed(c.cover) && coverVer) ? fileUrl(c.cover) + '&v=' + coverVer : '';
  if (withPages) o.pageUrls = c.lost ? [] : (collectPages(c.path).pages || []).map(fileUrl);
  // 合集：把成员封面一起回给前端做堆叠效果（首图在最前，后面逐张露出边缘）。
  // 手动固定的合集封面（阅读页「设为合集封面」）优先做首图；其余成员补足并跳过来源分册。
  if (c.isBundle && Array.isArray(c.bundleIds)) {
    o.bundleCovers = bundleCoverSources(c).map(s => coverUrlOf(s.id, s.file));
    o.bundleCount = c.bundleIds.length;
  }
  return o;
}

/** 合集堆叠封面的来源列表（最多 5 张，返回 [{ id, file }]，id 为 /thumb 查询用的作品 id）：
 *  - 未手动固定：沿用第一话起的前 5 个成员封面（既有行为）；
 *  - 手动固定（bundle.coverPinnedBy 记录来源分册）：固定页用合集自身 id 做首图，
 *    其余成员按顺序补足并跳过来源分册，避免同一分册在堆叠里出现两次。 */
function bundleCoverSources(b) {
  if (!b || !b.isBundle || !Array.isArray(b.bundleIds)) return [];
  const out = [];
  const pinnedId = b.coverPinnedBy && b.bundleIds.includes(b.coverPinnedBy) ? b.coverPinnedBy : '';
  const pinnedOk = pinnedId && b.cover && fs.existsSync(b.cover) && isImage(b.cover) && isAllowed(b.cover);
  if (pinnedOk) out.push({ id: b.id, file: b.cover });
  const ids = pinnedOk ? b.bundleIds.filter(id => id !== pinnedId).slice(0, 4) : b.bundleIds.slice(0, 5);
  for (const id of ids) {
    const m = store.comic(id);
    // 成员第一页被删/替换后，先按目录现状把它的封面纠正到新第一页，
    // 否则这里拿到的还是旧封面（旧指纹）或已删文件，堆叠图不刷新。
    if (m && !m.lost) healMemberCover(m);
    // 成员所有页面都删光时封面已无实体文件：跳过它，别回一个必然 404 的地址。
    const usable = m && !m.lost && m.cover && fs.existsSync(m.cover) && isImage(m.cover) && isAllowed(m.cover);
    if (usable) out.push({ id, file: m.cover });
  }
  return out;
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
    // 已停用书库的作品只在显示层屏蔽：记录、标签、评分全部保留，重新启用即恢复。
    visibleCache = { rev: store.revision, list: store.comics.filter(c =>
      !c.inBundleId && !c.inFailed && !c.inDuplicates && !store.comicInDisabledFolder(c)) };
  }
  return visibleCache.list;
}
function bundleMembers(bundle) {
  if (!bundle || !bundle.isBundle || !Array.isArray(bundle.bundleIds)) return [];
  return bundle.bundleIds.map(id => store.comic(id)).filter(Boolean);
}
/** 合集上次阅读位置：从各分册已有的 progress / lastRead 派生（不单存字段，避免成员重排/移出后失真）。
 *  仅 progress > 0 才算真正读过（打开详情或阅读器停在第 1 页只写 lastRead/progress=0，不算已读）；
 *  多册已读时按 lastRead 最新、同时间取顺序靠后；无已读分册则 null。 */
function bundleReadingProgress(bundle) {
  const members = bundleMembers(bundle);
  let best = null;
  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    if (!m || m.lost) continue;
    const page = Math.max(0, Number(m.progress) || 0);
    const lastRead = m.lastRead ? String(m.lastRead) : '';
    if (page <= 0) continue;
    const t = Date.parse(lastRead) || 0;
    if (!best || t > best.t || (t === best.t && i >= best.index)) best = { index: i, t, m, page, lastRead };
  }
  if (!best) return null;
  const m = best.m, total = members.length;
  const pages = Math.max(0, Number(m.pageCount) || 0);
  const page = pages ? Math.min(best.page, pages - 1) : best.page;
  const shownTitle = splitBilingualTitle(m.title || '').title || String(m.title || '');
  let totalPages = 0, beforePages = 0;
  for (let i = 0; i < members.length; i++) {
    const p = Math.max(0, Number(members[i]?.pageCount) || 0);
    totalPages += p;
    if (i < best.index) beforePages += p;
  }
  const percent = totalPages > 0
    ? Math.min(100, Math.max(1, Math.round(((beforePages + page + 1) / totalPages) * 100)))
    : Math.min(100, Math.max(1, Math.round(((best.index + 1) / total) * 100)));
  return {
    index: best.index, order: best.index + 1, total,
    memberId: m.id, title: shownTitle, page, pages, percent,
    lastRead: best.lastRead || null
  };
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
function validateBundleIds(ids, exceptId = '', releasingBundleId = '') {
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
    // releasingBundleId：拖动合并时源合集即将解散，其成员可被并入目标合集/新合集。
    if (c.inBundleId && c.inBundleId !== exceptId && c.inBundleId !== releasingBundleId) {
      throw new Error('「' + c.title + '」已在其他合集里，请先解散原合集');
    }
  }
  // 同一个磁盘目录可能因为「扫描 + 压缩包导入」留下多条记录。加入合集时一并纳入，
  // 否则正主进了合集、影子还留在书库和最近添加里，看起来就像「移进合集却还在显示」。
  const paths = new Set(clean.map(id => String(store.comic(id)?.path || '').toLowerCase()).filter(Boolean));
  for (const c of store.comics) {
    if (c.lost || c.isBundle || c.inDuplicates || clean.includes(c.id)) continue;
    if (c.inBundleId && c.inBundleId !== exceptId && c.inBundleId !== releasingBundleId) continue;
    if (paths.has(String(c.path || '').toLowerCase())) clean.push(c.id);
  }
  if (clean.length > 100) throw new Error('一个合集最多 100 部作品（含同一目录的重复记录）');
  return clean;
}
/** 合集位置锚点：按 sortComics 默认口径（addedAt 降序）取参与作品中在书库最靠前的一部；
 *  平手时取 ids 中先出现者，保证「最靠前那部」与书库实际排序一致。 */
function bundleAnchorId(ids, preferred = '') {
  const want = String(preferred || '').trim();
  if (want && want !== 'auto' && ids.includes(want)) return want;
  let best = ids[0], bestAt = String(store.comic(best)?.addedAt ?? '');
  for (const id of ids.slice(1)) {
    const at = String(store.comic(id)?.addedAt ?? '');
    if (at.localeCompare(bestAt) > 0) { best = id; bestAt = at; }
  }
  return best;
}
/** 手动制作/拖拽新建合集：传 anchorId（'auto' 或合法成员 id）时，合集占该成员在书库的位置，
 *  标题/副标题/封面/成员首位也沿用它；不传则维持原有「新建时间 + 第一部」行为（供自动分类等旧入口）。 */
function createBundle(body) {
  const ids = validateBundleIds(body.ids);
  const anchorId = body.anchorId ? bundleAnchorId(ids, body.anchorId) : '';
  const orderedIds = anchorId ? [anchorId, ...ids.filter(id => id !== anchorId)] : ids;
  const first = store.comic(orderedIds[0]);
  const customTitle = String(body.title || '').trim();
  const title = customTitle || (first.title || '未命名合集') + '（合集）';
  if (title.length > 120) throw new Error('合集名称不能超过 120 个字符');
  const bundle = {
    id: idFrom('bundle:' + nowISO() + ':' + Math.random()),
    title, isBundle: true, bundleIds: orderedIds,
    ...(customTitle || !first.altTitle ? {} : { altTitle: first.altTitle }),
    // 封面沿用锚点的缓存键：/thumb?id=<合集id> 由前端堆叠渲染，这里不单独存图。
    cover: first.cover || '', pageCount: orderedIds.reduce((n, id) => n + (store.comic(id)?.pageCount || 0), 0),
    addedAt: (anchorId && first.addedAt) ? String(first.addedAt) : nowISO(), metaSource: 'bundle', favorite: false, tags: [], authors: [], characters: [], works: []
  };
  store.data.comics.push(bundle);
  // 合集内的作品视作一部作品：成员标记为已处理，不再参与重复判重（解散后也保留该结论）。
  attachByIds(store, orderedIds, bundle.id);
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
  detachByIds(store, oldIds, bundle.id);
  bundle.bundleIds = ids;
  bundle.title = title;
  const first = store.comic(ids[0]);
  // 手动固定的合集封面（阅读页「设为合集封面」）：来源分册仍在合集且文件有效时保留；
  // 来源分册被移出或文件失效时清掉固定标记，退回第一话封面。
  const oldBundleCover = bundle.cover;
  const pinOk = bundle.coverPinnedBy && ids.includes(bundle.coverPinnedBy) && bundle.cover
    && fs.existsSync(bundle.cover) && isImage(bundle.cover) && isAllowed(bundle.cover);
  if (!pinOk) {
    delete bundle.coverPinnedBy;
    bundle.cover = first?.cover || '';
  }
  if (bundle.cover !== oldBundleCover) dropThumb(bundle.id);
  bundle.pageCount = ids.reduce((n, id) => n + (store.comic(id)?.pageCount || 0), 0);
  // 加入合集的成员同样视为已处理（不再被重复检测反复列出）。
  attachByIds(store, ids, bundle.id);
  snapshotBundleMeta(bundle); // 成员变动后同步标签并集
  const released = releaseFailedMembers(ids);
  store.save();
  return { bundle, released };
}
function dissolveBundle(bundle) {
  const ids = [...(bundle.bundleIds || [])];
  detachByIds(store, ids, bundle.id);
  store.removeComic(bundle.id);
  // removeComic 会 save 一次，这里成员标记在其之前已改好，落盘即生效。
  return ids.length;
}
/** 长按拖动合并：把 source 拖到 target 上松手（一次请求完成，只改归属与合集记录，不动作品/文件）。
 *  合集名只在「普通→普通」新建时由位置最靠前那部（锚点）确定，之后任何拖拽都不改名。
 *  普通→普通：新建合集以位置最靠前那部为首位与位置锚点，合集占它原来的位置；
 *  普通→合集：追加到目标合集最后，目标合集标题与原有顺序不变；
 *  合集→普通：新建合集 [目标, ...被拖合集全部成员]（合集排在目标后面），标题沿用被拖合集原名；
 *  合集→合集：被拖合集成员整体追加到目标合集最后，目标标题不变，源合集壳解散。 */
function mergeByDrop(sourceId, targetId) {
  const sid = String(sourceId || '').trim();
  const tid = String(targetId || '').trim();
  if (!sid || !tid) throw new Error('缺少要合并的作品');
  if (sid === tid) throw new Error('不能把作品拖到它自己上面');
  const src = store.comic(sid);
  const dst = store.comic(tid);
  if (!src) throw new Error('被拖动的作品不存在');
  if (!dst) throw new Error('目标作品不存在');
  if (src.lost) throw new Error('失联作品不能加入合集：' + src.title);
  if (dst.lost) throw new Error('目标作品不能是失联作品：' + dst.title);
  if (src.inDuplicates) throw new Error('检视库里的重复作品不能加入合集：' + src.title);
  if (dst.inDuplicates) throw new Error('检视库里的重复作品不能加入合集：' + dst.title);
  const srcIsBundle = !!src.isBundle;
  const dstIsBundle = !!dst.isBundle;
  const srcShown = splitBilingualTitle(src.title || '').title || String(src.title || '');
  const dstShown = splitBilingualTitle(dst.title || '').title || String(dst.title || '');
  if (srcIsBundle && dst.inBundleId === src.id) throw new Error('目标作品已在这个合集里');
  if (!srcIsBundle && dstIsBundle && src.inBundleId === dst.id) throw new Error('「' + srcShown + '」已在这个合集里');

  // 先算好合并后的有序成员与标题，所有校验（成员合法性/容量/重复/标题长度）都在改数据之前完成。
  // 命名规则：只有「普通→普通」新建合集时取位置最靠前那部（锚点）标题；其余拖拽一律沿用已有合集标题，不改名。
  let ids;
  let title;
  let altTitleFrom = null;
  let anchorForCreate = '';
  if (srcIsBundle && dstIsBundle) {
    // 合集→合集：被拖合集成员整体追加到目标合集最后，目标标题不变。
    ids = validateBundleIds([...(dst.bundleIds || []), ...(src.bundleIds || [])], dst.id, src.id);
    title = String(dst.title || '').trim() || dstShown || '未命名合集';
  } else if (srcIsBundle) {
    // 合集→普通：目标作品在前、被拖合集成员依次排在后面；沿用被拖合集原标题（含双语副标题），不因落点改名。
    ids = validateBundleIds([tid, ...(src.bundleIds || [])], '', src.id);
    title = String(src.title || '').trim() || srcShown || '未命名合集';
    altTitleFrom = src;
  } else if (dstIsBundle) {
    // 普通→合集：排到目标合集最后一部，目标合集标题与原有顺序不变。
    ids = validateBundleIds([...(dst.bundleIds || []), sid], dst.id);
    title = String(dst.title || '').trim() || dstShown || '未命名合集';
  } else {
    // 普通→普通：以两部中在书库位置最靠前的一部为锚点（addedAt 最大，平手取 ids 先出现者），
    // 合集占它原来的位置，标题/副标题/封面/成员首位也沿用它。
    ids = validateBundleIds([sid, tid]);
    anchorForCreate = bundleAnchorId(ids);
    const anchor = store.comic(anchorForCreate);
    title = String(anchor?.title || '').trim() || '未命名合集';
    altTitleFrom = anchor;
  }
  if (!title) throw new Error('合集名称不能为空');
  if (title.length > 120) throw new Error('合集名称不能超过 120 个字符');
  const srcMemberCount = srcIsBundle ? (src.bundleIds || []).length : 0;

  // 全部校验通过才开始执行：源是合集时先解散（只清成员 inBundleId 与删合集壳），再进目标/新合集。
  if (srcIsBundle) dissolveBundle(src);
  let bundle;
  let released = 0;
  if (dstIsBundle) {
    const out = editBundle(dst, { ids, title });
    bundle = out.bundle; released = out.released || 0;
  } else {
    const out = createBundle({ ids, title, anchorId: anchorForCreate });
    bundle = out.bundle; released = out.released || 0;
    // 新合集标题取自约定来源；若该来源另有显式双语副标题，一并带上，展示与成员一致。
    if (altTitleFrom && altTitleFrom.altTitle && !bundle.altTitle) { bundle.altTitle = altTitleFrom.altTitle; store.save(); }
  }
  let message;
  if (srcIsBundle && dstIsBundle) message = `已把合集「${srcShown}」的 ${srcMemberCount} 部作品追加到「${dstShown}」最后`;
  else if (srcIsBundle) message = `已把合集「${srcShown}」的 ${srcMemberCount} 部作品排到「${dstShown}」后面，并组成新合集`;
  else if (dstIsBundle) message = `已把「${srcShown}」排到合集「${dstShown}」最后`;
  else message = `已把「${srcShown}」与「${dstShown}」合并为合集`;
  if (released) message += `，其中 ${released} 部已移出抓取失败库`;
  return { bundle, message };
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
  if (parsed.altTitle) c.altTitle = parsed.altTitle; else delete c.altTitle;
  c.code = parsed.code || String(body.code || c.code || '').trim();
  c.metaSource = 'manual'; c.metaUpdatedAt = nowISO();
  store.save();
  return { comic: publicComic(c), renamed, folderName, title: c.title, code: c.code };
}

/* 搜索解析与匹配唯一权威在 src/search-query.js；这里只保留旧签名兼容包装，不复制规则。 */
const matchQuery = (c, q, terms = null) => searchQuery.matchSimple(c, q, terms, store, store.revision);
const queryTerms = searchQuery.queryTerms;
const normSearch = searchQuery.normSearch;
const searchHay = c => searchQuery.searchHay(c, store, store.revision);

function sortComics(list, sort) {
  const a = [...list];
  // 历史数据里个别记录可能缺 title/addedAt，排序前统一转字符串，避免 localeCompare 抛错整页加载失败。
  const str = v => String(v ?? '');
  switch (sort) {
    case 'title': return a.sort((x, y) => str(x.title).localeCompare(str(y.title), 'zh'));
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
  return ['q', 'searchField', 'tag', 'tagField', 'author', 'favorite', 'collection', 'folder', 'tagMode', 'sort']
    .map(k => k + '=' + (params.get(k) || '')).join('&');
}
/** tagField 白名单：只允许按作品自身的元数据字段过滤，避免任意字段被拼进来。 */
const TAG_FIELD_KEYS = { tags: 'tags', characters: 'characters', works: 'works', authors: 'authors', shelfTags: 'shelfTags' };
/** 搜索栏字段包含匹配白名单：与详情页四类标签一一对应，非法值一律回落综合全文搜索。 */
const SEARCH_FIELD_KEYS = new Set(searchQuery.SEARCH_FIELD_KEYS);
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
    : ((q || tag)
      ? store.comics.filter(c => !c.inBundleId && !c.inDuplicates && !store.comicInDisabledFolder(c))
      : visibleComics());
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
    const searchField = params.get('searchField') || '';
    if (SEARCH_FIELD_KEYS.has(searchField)) {
      // 搜索栏选中了具体字段：只在该字段内做归一化包含匹配（复用 search-query 唯一权威）。
      list = list.filter(c => searchQuery.matchField(c, q, searchField, store, store.revision));
    } else {
      // 仅 / 与 + 为复杂搜索触发符：简单搜索支持 -词 排除（全字段），
      // 含 / 或 + 走复杂搜索（/标签、标题文本，+ 包含 / - 排除，neg 子句取反）。
      const parsed = searchQuery.parseSearchQuery(q);
      if (parsed.mode === 'complex') list = list.filter(c => searchQuery.matchComplex(c, parsed, store, store.revision));
      else list = list.filter(c => searchQuery.matchSimple(c, parsed, null, store, store.revision));
    }
  }
  if (collection) list = list.filter(c => c.favorite && (c.collectionId || 'default') === collection);
  if (folder && !dupFolder) list = list.filter(c => inFolder(c, folder));
  if (tag) {
    // 默认按分类标签；tagField 指定时查对应字段（登场人物 / 作品 / 作者 / 书架标签）。
    // tagMode=shelf 是旧入口，保持兼容。
    // 按规范化 key + 别名比较：点「NTR」能筛出标「ntr」的作品，点「扶她」也能覆盖旧别名作品。
    const fieldKey = TAG_FIELD_KEYS[tagField] || (tagMode === 'shelf' ? 'shelfTags' : 'tags');
    const targetKey = store.canonicalKey(fieldKey, tag);
    list = list.filter(c => (c[fieldKey] || []).some(t => store.canonicalKey(fieldKey, t) === targetKey));
  }
  if (author) {
    const authorKey = store.canonicalKey('authors', author);
    list = list.filter(c => (c.authors || []).some(a => store.canonicalKey('authors', a) === authorKey));
  }
  if (fav === 'true' || fav === '1') list = list.filter(c => c.favorite);
  const out = sortComics(list, sort);
  if (sort !== 'random') queryCache = { rev: store.revision, key, list: out };
  return out;
}

/** 书签列表：按添加时间倒序，附带作品快照用于书签栏展示（失联/无记录也能显示）。
 *  withPageImage=true 时额外算出「书签那一页」的 pageUrl——书签要展示的是收藏的那一页，
 *  不是作品封面。启动时的 bootstrap 不需要图，默认不算，避免启动时扫目录拖慢加载。 */
function bookmarksPayload(withPageImage = false) {
  const pageCache = new Map(); // 同一作品多个书签只扫一次目录
  return [...store.bookmarks].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).map(b => {
    const c = store.comic(b.comicId);
    const out = { ...b, comic: c ? { id: c.id, title: c.title, coverUrl: publicComic(c).coverUrl, pageCount: c.pageCount, lost: !!c.lost } : null };
    if (withPageImage && c && !c.lost && c.path) {
      let pages = pageCache.get(c.id);
      if (pages === undefined) { pages = collectPages(c.path).pages || []; pageCache.set(c.id, pages); }
      const abs = pages[b.page];
      if (abs && isImage(abs) && isAllowed(abs) && fs.existsSync(abs)) out.pageUrl = fileUrl(abs);
    }
    return out;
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

function serveMedia(res, u, req) {
  const abs = normalizePath(u.searchParams.get('p') || '');
  if (!abs || !isImage(abs) || !isAllowed(abs) || !fs.existsSync(abs)) {
    res.writeHead(404); return res.end('Not found');
  }
  // 阅读器请求（read=1）：巨型图片自动用降采样缓存（见 src/reader-pages.js），
  // 普通封面/详情大图等不带该参数，仍返回原图。
  let file = abs;
  let type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
  if (u.searchParams.get('read') === '1') {
    try {
      const alt = readerPages.readerPageVariant(abs, store.settings.readerPageQuality);
      if (alt) { file = alt; type = 'image/jpeg'; }
    } catch (_) { /* 优化失败一律退回原图 */ }
  }
  const stat = fs.statSync(file);
  // 本地替换/删除图片后要立刻生效：固定 URL 不能再用 max-age 强缓存，
  // 改为 no-cache + ETag 协商（文件没变走 304 不重复传输，变了立即拿到新图）。
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': type,
    'Cache-Control': 'no-cache',
    'ETag': etag
  };
  if (req && req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
  headers['Content-Length'] = stat.size;
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
}

const coverHealAt = new WeakMap();
/**
 * 合集本体没有自己的文件夹与封面文件，封面沿用第一话；成员目录改名后旧封面路径会失效，
 * 这里按 bundleIds 重新取第一张有效成员封面（规则与 createBundle/editBundle 一致）。
 * 第一部作品的第一页被删时，先把它的封面纠正到目录里的新第一页再取用，
 * 不能因为旧路径失效就直接跳到第二部作品去拿封面。
 * @returns {boolean} 是否更新了合集封面
 */
function refreshBundleCover(b) {
  if (!b || !b.isBundle || !Array.isArray(b.bundleIds)) return false;
  // 手动固定的合集封面（阅读页「设为合集封面」）：来源分册仍在合集且图片有效就保留，
  // 不按第一话覆盖；来源分册被移出/删除或文件失效时清掉固定标记，退回第一话封面。
  if (b.coverPinnedBy) {
    const srcId = b.coverPinnedBy;
    const usable = b.bundleIds.includes(srcId) && b.cover
      && fs.existsSync(b.cover) && isImage(b.cover) && isAllowed(b.cover);
    if (usable) return false;
    delete b.coverPinnedBy;
    const firstMember = b.bundleIds.length ? store.comic(b.bundleIds[0]) : null;
    if (firstMember && !firstMember.lost) healMemberCover(firstMember);
    let fallback = '';
    for (const id of b.bundleIds) {
      const m = store.comic(id);
      if (m && !m.lost && m.cover && fs.existsSync(m.cover)) { fallback = m.cover; break; }
    }
    if (fallback !== b.cover) { b.cover = fallback; dropThumb(b.id); }
    else b.cover = fallback;
    return true;
  }
  const first = b.bundleIds.length ? store.comic(b.bundleIds[0]) : null;
  if (first && !first.lost) healMemberCover(first);
  let cover = '';
  for (const id of b.bundleIds) {
    const m = store.comic(id);
    if (m && !m.lost && m.cover && fs.existsSync(m.cover)) { cover = m.cover; break; }
  }
  if (!cover || cover === b.cover) return false;
  b.cover = cover;
  // 合集自身的缩略图缓存是旧封面的，必须一并作废，否则 /thumb 继续返回旧图。
  dropThumb(b.id);
  return true;
}

/**
 * 成员作品封面纠正：现场重扫目录，把已失效的封面换成当前第一页。
 * @returns {boolean} 封面是否发生了变化（变了就作废旧缩略图缓存并落盘）
 */
function healMemberCover(c) {
  if (!c || c.lost || c.isBundle) return false;
  if (!c.path || !fs.existsSync(c.path)) return false;
  if (c.cover && fs.existsSync(c.cover)) return false;
  // 目录里确实找不到替代图时才节流；成功换到新封面后不节流，下次删图能立刻再次纠正。
  const now = Date.now();
  if (now - (coverHealAt.get(c) || 0) < 2000) return false;
  try {
    const { pages, chapters } = collectPages(c.path);
    const first = (pages || []).find(p => isImage(p) && isAllowed(p));
    if (!first) { coverHealAt.set(c, now); return false; }
    const changed = !c.cover || path.resolve(first) !== path.resolve(c.cover);
    c.cover = first;
    if (pages.length) { c.pageCount = pages.length; c.chapters = chapters; }
    coverHealAt.delete(c);
    // 旧缩略图对应的还是上一张封面（甚至已删页），留着会让 /thumb 继续返回旧图。
    if (changed) dropThumb(c.id);
    // 封面被删后自动换成新的第一页：节流落盘，避免每次请求封面都重新扫一遍目录。
    try { store.saveSoon(); } catch (_) {}
    return changed;
  } catch (_) { coverHealAt.set(c, now); return false; /* 扫描失败就保持原样，交给调用方的回退逻辑 */ }
}

/**
 * 数据被外部改动（例如在客户端运行时用脚本重命名了文件夹并改了 library.json），
 * 运行中的客户端内存里可能还留着旧封面路径，卡片就会裂图。
 * 请求封面时按当前 path 现场重扫一次、只在内存里纠正，不写库（写库交给下次正常保存）。
 */
function healStaleCover(c) {
  if (!c || c.lost) return;
  // 合集没有自己的目录，封面来自第一话：成员目录改名/首图被删后旧路径会失效，按成员现状重新取封面。
  if (c.isBundle) {
    if (refreshBundleCover(c)) {
      coverHealAt.delete(c);
      try { store.saveSoon(); } catch (_) {}
    }
    return;
  }
  healMemberCover(c);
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
  const src = (c && !c.lost && c.cover && fs.existsSync(c.cover) && isImage(c.cover) && isAllowed(c.cover)) ? c.cover : '';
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
  APP_ROOT,
  BG_AREAS,
  BG_EDGES,
  BG_FITS,
  BG_HISTORY_DIR,
  BG_HISTORY_INDEX,
  BG_ID_RE,
  BG_IMAGE_EXTS,
  BG_MIME_EXT,
  BG_POSITIONS,
  CLIP_CHALLENGE_RE,
  DELETE_DIR,
  DEL_DIR,
  DUPLICATES_DIR,
  DUP_DIR,
  FAILED_DIR,
  FAILED_LIST_FILE,
  HABITS,
  HABIT_IDS,
  MIME,
  TAG_FIELD_KEYS,
  THUMBS_DIR,
  WINDOW_PRESETS,
  adoptOrphans,
  alignedRanges,
  allowCache,
  allowedRoots,
  applyFetched,
  applyMetadata,
  applyProxy,
  archive,
  bgAreaName,
  bgExtOk,
  bgHistoryAdd,
  bgHistoryFile,
  bgHistoryFind,
  bgHistoryPayload,
  bgHistoryRead,
  bgHistoryRemove,
  bgHistoryWrite,
  bgImagePath,
  bookmarksPayload,
  bootCache,
  bootstrapPayload,
  browseFolders,
  bundleMembers,
  bundleCoverSources,
  bundleReadingProgress,
  canAdoptFetchedCode,
  HISTORY_PAGE_SIZE,
  clampHistoryLimit,
  clampHistoryPages,
  clipMetaBrief,
  collectPages,
  collectionsPayload,
  comicFromEntry,
  compareDuplicate,
  createBundle,
  crypto,
  deleteDuplicates,
  deleteImportedArchive,
  detectProxyAuto,
  detectSystemProxy,
  displayTitleOf,
  dissolveBundle,
  duplicateStatus,
  editBundle,
  editComicInfo,
  enrich,
  ensureFailedFolder,
  ensureFolder,
  failedStatus,
  fetchOnline,
  fileUrl,
  findDuplicates,
  folderEntry,
  folderStats,
  forward,
  fs,
  guessAlbumId,
  harmonyKeys,
  harmonyKeysCache,
  healDuplicates,
  healStaleCover,
  historyLimitOf,
  idFrom,
  importArchive,
  importFromClipboard,
  inFailedDir,
  inFolder,
  isAllowed,
  isAppDir,
  isHarmonyExempt,
  isImage,
  isReservedAppPath,
  isSequelPair,
  isSiteName,
  isUnder,
  listDuplicates,
  listFailed,
  listRecycle,
  loadScanIndex,
  markFailed,
  matchQuery,
  mergeByDrop,
  migrateLegacyBg,
  migrateWindowSize,
  moveDuplicates,
  normCode,
  normSearch,
  normalizeHarmonyPass,
  normalizePath,
  normalizeProxy,
  nowISO,
  os,
  parse18ComicHtml,
  parseFolderName,
  parseMetadataAny,
  parseMetadataHtml,
  path,
  pickDialog,
  pluginManager,
  previewEntry,
  previewRoots,
  probeProxy,
  publicComic,
  publicSettings,
  purgeIds,
  queryCache,
  queryComics,
  queryKey,
  queryTerms,
  readBody,
  readClipboardHtml,
  readRaw,
  recommend,
  recycleIds,
  refreshBundleCover,
  refreshBundleSnapshots,
  releaseFailedMembers,
  renameComicFolderForFetched,
  renameComicFolderToTitle,
  repairTitle,
  replaceKeeper,
  restoreDuplicates,
  restoreFailed,
  restoreIds,
  sameWork,
  sanitizeAppRoot,
  sanitizeFolderName,
  scanRoot,
  searchHay,
  sendJson,
  sequelInfo,
  serveMedia,
  serveThumb,
  snapshotBundleMeta,
  sortComics,
  splitBilingualTitle,
  store,
  testJmLogin,
  thumbPath,
  titledFolderName,
  uniq,
  validateBundleIds,
  visibleCache,
  visibleComics,
  windowKey,
  windowPerRow,
  writeFailureList
};
