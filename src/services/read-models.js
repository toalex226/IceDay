/* IceDay 后端 · services/read-models.js：读模型投影（bootstrap/列表/搜索/详情/合集封面/书签/导航计数）。 */
'use strict';
const fs = require('fs');
const path = require('path');
const store = require('../store');
const { collectPages } = require('../scanner');
const { ignoredKey } = require('../tag-normalize');
const searchQuery = require('../search-query');
const { splitBilingualTitle, isImage } = require('../util');
const { pickBundleAltTitle } = require('../bundle-alt-title');
const { listRecycle, DELETE_DIR } = require('../recycle');
const dupLink = require('../duplicate-review-link');
const { HABITS } = require('../habits');
const { isAllowed } = require('../media-roots');
const { healMemberCover, healStaleCover } = require('../bundle-cover');
const { publicSettings } = require('./backgrounds');
const { visibleComics, bundleMembers, bundleReadingProgress, inAnyBundle } = require('./bundles-service');
const { libraryDirsOf, pathInRoot } = require('../bundle-library');
const { fileUrl } = require('./file-url');
const { readableDirOf, inRecycle, localPathOf, effectiveCoverOf } = require('../recycle-path');
const { pageGroupsOfDir, logicalIndexOf } = require('../page-groups');

/* bootstrap 派生缓存：facets/书库计数/收藏夹计数/书签快照只在数据版本变化时重算；磁盘实时项每次重读。 */
let bootCache = { rev: -1, payload: null };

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
          count: store.comics.filter(c => !c.lost && !inAnyBundle(c) && !c.inFailed && inFolder(c, f.path)).length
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
  // 重复检视库是可选插件 duplicate-review：插件未加载时该库（文件夹/计数/视图）整体不存在，记录与文件夹保留不删。
  const dupActive = dupLink.active();
  let failedCount = 0, dupCount = 0;
  for (const c of store.comics) { if (c.inFailed) failedCount++; if (dupActive && c.inDuplicates) dupCount++; }
  const foldersOut = p.folders.map((f, i) => ({ ...f, exists: folderExists[i] })).filter(f => dupActive || !f.isDuplicates);
  return {
    ...p,
    // 设置不缓存：禁漫密码只留在后端，前端只拿到「是否已设置」，每轮现算。
    settings: publicSettings(),
    folders: foldersOut,
    stats: { ...store.stats(DELETE_DIR), recycleCount: listRecycle().count,
      failedCount,
      // 与「重复检视库」列表（listDuplicates）保持一致：失联的重复件也在列表里，徽标就不能漏算。
      dupCount,
      missingFolders: foldersOut.reduce((n, f) => n + (f.exists ? 0 : 1), 0) }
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

function collectionsPayload() {
  return store.collections.map(c => ({ ...c, count: store.comics.filter(x => !x.lost && !inAnyBundle(x) && !x.inFailed && x.favorite && (x.collectionId || 'default') === c.id).length }));
}

/** 作品是否属于某个书库根目录：口径统一走 src/bundle-library.js 的 libraryDirsOf/pathInRoot（合集归属跟随成员所在书库）。 */
function inFolder(c, root) {
  if (!c || !root) return false;
  return libraryDirsOf(store, c).some(p => pathInRoot(p, root));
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
  // 也认记录里显式存的日文原名（将来别的入口写入时同样显示、同样能搜）；合集缺副名字时按成员规则只读兜底。
  o.altTitle = bilingual.altTitle || String(c.altTitle || '') || (c.isBundle ? pickBundleAltTitle(c, id => store.comic(id)) : '');
  // 只有双语作品才回传完整原名（tooltip 用），普通作品不多带一个重复字段。
  if (bilingual.altTitle) o.fullTitle = String(c.title || '');
  // 历史数据里 description 常被抓成「上傳者：xxx」一行，展示层一律剥掉，不再显示。
  if (typeof o.description === 'string') {
    o.description = o.description.split('\n').map(x => x.replace(/\s+/g, ' ').trim())
      .filter(x => x && !/^\s*(上傳者|上传者|uploader)\s*[:：]?/i.test(x)).join('\n');
  }
  // 可读目录与有效封面统一走 recycle-path：回收站里文件夹仍在的条目照常给封面与页面，真失联才为空。
  const dir = readableDirOf(c);
  const cover = effectiveCoverOf(c);
  o.lost = !!c.lost;
  o.inRecycle = inRecycle(c);
  o.canRead = !!dir;
  o.localPath = localPathOf(c);
  // 一律走 /thumb：有缓存直接读 176px webp，没有则回退原图并等前端按需回填（首次一张，之后长期命中）。
  // 避免列表同屏近百张时直接解码原始大图。URL 带封面文件指纹，封面换了地址就变，强制重新加载。
  // 封面只认 effectiveCoverOf 的有效封面：合集没有自身目录（path 为空，封面来自成员首图/固定封面），
  // 不能再用 dir 先决判定，否则合集 coverUrl 会全空显示「无封面」。
  const coverVer = cover ? coverFingerprint(cover) : '';
  o.coverUrl = cover ? '/thumb?id=' + encodeURIComponent(c.id) + (coverVer ? '&v=' + coverVer : '') : '';
  // 原图地址：横版封面在竖卡片里要靠高度撑开，176px 缩略图不够会糊，前端据此按需换原图。
  // 只是一段字符串，不额外请求/解码；失效/越界文件留空让前端回退缩略图。
  o.coverFullUrl = (cover && isImage(cover) && isAllowed(cover) && coverVer) ? fileUrl(cover) + '&v=' + coverVer : '';
  if (withPages) o.pageUrls = dir ? (collectPages(dir).pages || []).map(fileUrl) : [];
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
  // 重复检视库插件可即时启用/停用（不改变 store.revision）：缓存键必须带上插件加载状态，
  // 否则停用后仍会命中启用时缓存的检视库列表，或启用后拿不到检视库记录。
  const dupActive = dupLink.active();
  const key = queryKey(params) + '|dup:' + (dupActive ? '1' : '0');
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
  const dupFolder = dupActive && !!folderParamRaw && (store.folders || []).some(f => f.isDuplicates
    && String(f.path || '').toLowerCase() === folderParamRaw.toLowerCase());
  const pool = dupFolder
    ? store.comics.filter(c => c.inDuplicates)
    : ((q || tag)
      ? store.comics.filter(c => !inAnyBundle(c) && !c.inDuplicates && !store.comicInDisabledFolder(c))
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
    // 书签页长按拖到收藏夹需要判断「已在该收藏夹 / 收藏还是移动 / 是否合集成员」，这里一并带出只读字段。
    const dir = c ? readableDirOf(c) : '';
    const out = { ...b, comic: c ? { id: c.id, title: c.title, coverUrl: publicComic(c).coverUrl, pageCount: c.pageCount, lost: !!c.lost,
      canRead: !!dir, inRecycle: inRecycle(c),
      favorite: !!c.favorite, collectionId: c.collectionId || '', isBundle: !!c.isBundle, inBundleId: c.inBundleId || '' } : null };
    if (withPageImage && c && dir) {
      let pages = pageCache.get(c.id);
      if (pages === undefined) { pages = collectPages(dir).pages || []; pageCache.set(c.id, pages); }
      const pg = pageGroupsOfDir(dir, pages);
      if (pg) { out.logicalPage = logicalIndexOf(pg, b.page); out.logicalPageCount = pg.logicalCount; if (out.comic) out.comic.logicalPageCount = pg.logicalCount; }
      const abs = pages[b.page];
      if (abs && isImage(abs) && isAllowed(abs) && fs.existsSync(abs)) out.pageUrl = fileUrl(abs);
    }
    return out;
  });
}

module.exports = {
  bootCache, bootstrapPayload, alignedRanges, collectionsPayload, inFolder, folderEntry, folderStats, HISTORY_PAGE_SIZE, HISTORY_MAX_PAGES, clampHistoryPages, historyLimitOf, clampHistoryLimit, harmonyKeysCache, harmonyKeys, isHarmonyExempt, coverFingerprint, coverUrlOf, publicComic, bundleCoverSources, matchQuery, queryTerms, normSearch, searchHay, sortComics, queryCache, queryKey, TAG_FIELD_KEYS, SEARCH_FIELD_KEYS, queryComics, bookmarksPayload
};
