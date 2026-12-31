'use strict';

const fs = require('fs');
const path = require('path');
const { nowISO, idFrom } = require('./util');
const { parseFolderName, repairTitle, nameKey } = require('./scanner');
const { DEFAULT_HABIT_ID, HABIT_IDS } = require('./habits');
const { tagKey, ignoredKey, findSimilarGroups, similarity } = require('./tag-normalize');
const { normalizeAuthorTags, fillAuthorsFromTitle, mergeSplitSymbolAuthors, expandReadingAliases } = require('./author-tags');
const { detachByIds } = require('./bundles');
const dataBackup = require('./data-backup');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'library.json');
/** 用户数据（个人数据）独立落盘：个人中心、标签、收藏、书签、阅读行为、全部设置与凭据。 */
const USER_FILE = path.join(DATA_DIR, 'user.json');
/** 自动轮转备份保留份数：每天一份，约 4.55MB/份，5 份约 22.7MB（Documents/IceDayBackups）。 */
const BACKUP_KEEP = 5;
/** 个人中心「我的书评」最多展示条数（与路由 comics.js / 前端 profile.js 的 PROFILE_REVIEW_SHOW_MAX 同值）：
 *  未固定时展示最新 10 条；满 10 条后新增书评时把当时最新的 10 条冻结成固定名单，不再顶替。 */
const REVIEW_SHOW_MAX = 10;

/** 写文件并 fsync 落盘：避免进程崩溃/断电时文件只写了一部分却已改名成正式文件。 */
function writeDurableSync(file, text) {
  const fd = fs.openSync(file, 'w');
  try {
    const buf = Buffer.from(String(text), 'utf8');
    let off = 0;
    while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off);
    try { fs.fsyncSync(fd); } catch (_) { /* 个别文件系统不支持 fsync：忽略 */ }
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
  }
}

/** 回读校验：文件内容必须是可解析 JSON 且符合预期结构。 */
function verifyJsonFile(file, validate) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return !!(validate ? validate(v) : v);
  } catch (_) { return false; }
}

/** rename 短暂重试（Windows 杀毒/索引/另一实例占用目标文件时会 EPERM/EACCES/EBUSY）。 */
function renameWithRetry(from, to) {
  let lastErr = null;
  for (let i = 0; i < 8; i++) {
    try { fs.renameSync(from, to); return; }
    catch (e) {
      lastErr = e;
      if (!['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'EAGAIN'].includes(e.code)) throw e;
      const until = Date.now() + 40;
      while (Date.now() < until) { /* 同步等待，save 本就是同步写盘 */ }
    }
  }
  throw lastErr;
}

/** 属于用户数据的顶层字段：只写 user.json，library.json 里不再保存。 */
const USER_TOP_KEYS = ['collections', 'shelfTags', 'pinTags', 'tagOrder', 'ignoredTags', 'tagAliases', 'equivalentTags', 'readerThemes', 'bookmarks', 'readStats', 'firstOpenedAt', 'ehBindings', 'user', 'settings'];
/** 属于用户数据的作品关联字段：按 comicId 存到 user.json 的 comics 映射，加载时合并回作品对象。 */
const USER_COMIC_KEYS = ['favorite', 'favoritedAt', 'collectionId', 'liked', 'rating', 'reviews', 'views', 'progress', 'lastRead', 'excludedMeta'];

/**
 * 把内存数据拆成两份落盘对象：
 *  - lib：作品数据 + 本地环境数据（path/id/cover/folders/scanIndex 等），写 data/library.json；
 *  - user：用户数据（顶层用户字段 + 作品上的行为字段），写 data/user.json。
 */
function splitForDisk(data) {
  const lib = {};
  for (const k of Object.keys(data)) if (!USER_TOP_KEYS.includes(k)) lib[k] = data[k];
  const userComics = {};
  lib.comics = (Array.isArray(data.comics) ? data.comics : []).map(c => {
    const o = {}, u = {};
    let hasUser = false;
    for (const k of Object.keys(c)) {
      if (USER_COMIC_KEYS.includes(k)) { u[k] = c[k]; hasUser = true; }
      else o[k] = c[k];
    }
    if (hasUser) userComics[c.id] = u;
    return o;
  });
  const user = { schema: 1 };
  for (const k of USER_TOP_KEYS) if (data[k] !== undefined) user[k] = data[k];
  user.comics = userComics;
  return { lib, user };
}

/** 参与「无效标签库」的元数据字段：只在这四类里按字段精确匹配，不跨字段乱删。 */
const META_FIELDS = ['tags', 'authors', 'characters', 'works'];

const DEFAULT = () => ({
  version: 1,
  comics: [],
  folders: [],       // 已添加的书库根目录
  collections: [{ id: 'default', name: '默认收藏夹', builtin: true }], // 收藏夹（default 为内置）
  shelfTags: [],     // 左栏用户自建的筛选标签
  pinTags: [],       // 左栏快捷入口：从详情页拖来的标签 [{ tag, field }]，field 决定按哪个字段筛
  tagOrder: [],      // 左栏「我的标签」自定义显示顺序（标签芯片的稳定键列表）
  ignoredTags: [],   // 无效标签库：[{ field, name, createdAt }]，添加后立刻从全库对应字段里清除
  tagAliases: [],    // 相似标签库别名：[{ field, alias, canonical, createdAt }]，合并后写入，搜索/筛选/写入统一走 canonical
  equivalentTags: [], // 等效标签（搜索等同，不折叠写入）：[{ field, names:[a,b], createdAt }]；相似标签页查看/解除
  readerThemes: [],  // 保存的阅读背景方案
  bookmarks: [],     // 书签：{ id, comicId, page, reason, createdAt, updatedAt }
  // 阅读统计：seconds=累计阅读时长（秒），pages=累计翻页数；个人中心「历史数据」展示。
  // daily 按本地日期累加，log 为阅读片段明细（含作品/时间/标签/作者），views 为打开阅读器的观看事件；
  // 年度报告 2027 起按 log/views 统计，历史累计值不回溯拆分。
  readStats: { seconds: 0, pages: 0 },
  firstOpenedAt: '', // 首次打开软件时间；缺失时启动时以 library.json.createdAt 回填一次
  // Ehentai-Tag 插件绑定关系：comicId -> { gid, token, via, boundAt }，存 user.json 以支持复查去重。
  ehBindings: {},
  user: { name: '本地用户', avatar: '', signature: '' },
  // windowSize=大/小窗口两档，由客户端按真实窗口尺寸自动同步（无设置页入口，perRow 为派生值）；
  // navTextColor 为空串时左栏文字按背景明暗自动，填 #RRGGBB 则固定颜色。
  settings: { metadataProvider: 'local', onlineMetadata: false, windowSize: 'large', perRow: 8, navTextColor: '',
    // 阅读历史按页保留（每页固定 64 本、1–3 页）：historyPages 不设默认值，由 normalizeHistoryPages 在加载时
    // 按旧字段 historyLimit 折算生成；historyLimit 是「页数 × 64」的派生旧字段，仅供仍按本读取的调用方兼容。
    historyLimit: 192,
    // 软件整体背景：default=内置浅色，color=纯色，image=本地图片（文件存 data/ 下）
    // fit=图片适配方式（cover 填充裁切 / contain 完整显示 / fill 拉伸 / tile 平铺），pos=对齐位置。
    // edge=完整显示时留边的过渡方式（blur 模糊延展 / color 纯色），edgeColor=过渡色，edgeBlur=模糊半径。
    appBgMode: 'default', appBgColor: '#f4f6fa', appBgImage: '', appBgFit: 'cover', appBgPos: 'center',
    appBgEdge: 'blur', appBgEdgeColor: '#1f2937', appBgEdgeBlur: 48,
    // 左侧导航栏独立背景：与内容区两套配置互不覆盖，旧版只有 appBg* 时保持默认外观。
    navBgMode: 'default', navBgColor: '#edf0f6', navBgImage: '', navBgFit: 'cover', navBgPos: 'center',
    navBgEdge: 'blur', navBgEdgeColor: '#1f2937', navBgEdgeBlur: 48,
    readerBg: '#1c1c1c', readerBgEnabled: false, readerThemeId: '', autoReadInterval: 5,
    autoReadHotkey: 'Ctrl+Shift+KeyA', defaultHabitId: DEFAULT_HABIT_ID,
    bookmarkLayout: 'grid', // 书签页排布：grid=大封面卡片墙 / list=紧凑列表
    // 个人中心编辑交互（个性化设置里切换，纯界面偏好，不改作品数据）：
    // profileReviewStyle：书评 a=原位勾选墙 / b=角标+添加抽屉 / c=侧滑双栏管理
    // profileShowcaseStyle：精选+收藏 1=原位编辑+选书抽屉 / 2=侧滑管理面板 / 3=原位候选墙
    profileReviewStyle: 'a', profileShowcaseStyle: '1',
    // 通用快捷键面板（hotkeyAutoRead 故意不设默认值：老数据靠 autoReadHotkey 兼容，
    // 字段不存在与用户主动清除成空串是两种不同状态，见 actionKey()）。
    hotkeyImportMeta: 'Ctrl+Shift+KeyV', hotkeyFetchMeta: 'Ctrl+Shift+KeyF',
    hotkeyHarmonyToggle: 'Ctrl+Shift+KeyH', hotkeyScreenLock: 'Ctrl+Shift+KeyL',
    hotkeyFullscreen: 'F11', hotkeyBack: 'Alt+ArrowLeft',
    // 抓取相关开关：browserFetch=直连被反爬拦住时借正常浏览器扩展抓取。
    // 禁漫账号：填了就以登录态抓取（登录后能看到未登录隐藏的标签/人物/原作），
    // 密码只留在本地 library.json，不下发前端（见 api.js 的 publicSettings）。
    browserFetch: true, jmUser: '', jmPass: '',
    // 和谐模式：默认是否开启；密码只存本机 library.json，不下发 bootstrap。
    // 密码固定为纯数字（4–12 位），harmonyPass 只存数字串；passType 是历史字段，固定 pin。
    // securityQuestions / securityAnswers 是等长的变长数组（默认 1 道，用户可增删到 1–5 道）：
    // 前者为自定义问题文本（空串=用前端内置预设题），后者为对应答案（归一化后），逐行一一对应。
    // 设置/修改密码前需答对其中一题；exemptTags 里的标签（任一元数据字段命中）不被和谐模糊，留作接口。
    harmonyDefaultOn: false, harmonyPass: '', harmonyPassType: 'pin',
    harmonySecurityQuestions: [''], harmonySecurityAnswers: [''], harmonyExemptTags: [],
    // 搜索历史：最多 30 条最近关键词，最新在前；跟随设置持久化，重启后仍在。
    searchHistory: [],
    // 转发压缩包默认密码：压缩时用 Bandizip 加密，密码只存本机 library.json，不下发前端。
    zipPass: '',
    // 阅读器自动裁剪白边：只在显示层裁，不改原图文件。
    // tolerance=与底色的最大通道差容差（4–80，越大裁得越多）；smartBg=从四角取底色（支持黑边/泛黄纸色），关闭则只认纯白。
    autoCrop: false, cropTolerance: 28, cropSmartBg: true,
    // 阅读画质：超大页面在阅读器里按需降采样成 JPEG 缓存（data/page-cache/），不改原图。
    // auto=长边 3000px / high=4000px / original=不处理。只影响阅读器请求（read=1）。
    readerPageQuality: 'auto' },
  createdAt: nowISO()
});

class Store {
  constructor() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    // 上次保存若卡在 rename（Windows 文件占用 / 进程被强关），tmp 里是比正式文件更新的数据，先恢复。
    this.recoverTmp();
    this.data = this.load();
    // 每天首次启动（或跨天首次写盘）时把当前磁盘数据留一份轮转快照，供异常/误操作回滚。
    this._snapshotDay = '';
    this._snapshotDaily();
    // 高频写盘节流：翻页进度等只在内存改，攒一批后再落盘，避免每次同步序列化整个库。
    this._saveTimer = null;
    this._dirty = false;
    // 派生数据缓存：bootstrap/facets 等只在数据变更后重算一次。
    this._rev = 0;
    this._facetsCache = null;
    this._facetsRev = -1;
    this._statsCache = null;
    this._statsRev = -1;
    // 无效标签索引：标签云、抓取清洗都会高频查询，不能每次都线性扫整张清单。
    this._ignoredByField = null;
    this._ignoredRev = -1;
    this._ignoredArr = null;
    this._ignoredLen = -1;
    // 别名表索引：字段 -> (别名 key -> 规范名) / (规范 key -> 别名写法列表)
    this._aliasIndexCache = null;
    this._aliasRev = -1;
    this._aliasArr = null;
    this._aliasLen = -1;
    let dirty = this.compactExcludedMeta();
    if (this.ensureFirstOpenedAt()) dirty = true;
    if (this.normalizeTitles()) dirty = true;
    if (this.normalizeCollections()) dirty = true;
    if (this.normalizeLocalTags()) dirty = true;
    if (this.normalizeHistoryLimit()) dirty = true;
    if (this.normalizeHistoryPages()) dirty = true;
    if (this.normalizeLegacyBg()) dirty = true;
    if (this.normalizeLegacyAuthorTags()) dirty = true;
    if (this.freezeReviewShowIfFull()) dirty = true;
    // 旧版 library.json 首次拆分迁移时无条件落盘一次（user.json + 去掉用户字段的 library.json）。
    if (dirty || this._needSplitSave) this.save();
    // 启动时自动应用作品数据包（data/works-meta.json）：对方解压后什么都不用做。
    try {
      const r = require('./works-meta').applyWorksMeta(this);
      if (r && (r.updated || r.bundlesCreated)) {
        console.log(`[IceDay] 作品数据包已自动应用：匹配 ${r.matched}/${r.total} 部，补充 ${r.updated} 部，重建合集 ${r.bundlesCreated} 个`);
      }
    } catch (e) {
      console.warn('[IceDay] 应用作品数据包失败：' + e.message);
    }
  }

  /** 首次打开时间：年度报告第一页「已使用软件多少年」依赖；已有库用 library.json.createdAt 回填一次。 */
  ensureFirstOpenedAt() {
    const v = String(this.data.firstOpenedAt || '').trim();
    if (v && Number.isFinite(Date.parse(v))) return false;
    const fallback = String(this.data.createdAt || '').trim();
    this.data.firstOpenedAt = fallback && Number.isFinite(Date.parse(fallback)) ? fallback : nowISO();
    return true;
  }

  /** 个人中心「我的书评」固定名单：user.reviewShow 未设置（自动跟随最新 10 条）且当前书评总数已满 10 条时，
   *  按 GET /api/profile 同样的口径（全部作品含失联、createdAt 倒序）把当时最新的 10 条写入 user.reviewShow。
   *  之后新增书评只进编辑态候选、不顶替这 10 条；已有显式名单（用户手动固定/调整过）或不足 10 条时不动。
   *  返回 true 表示写入了固定名单（需落盘）。 */
  freezeReviewShowIfFull() {
    const user = (this.data.user && typeof this.data.user === 'object' && !Array.isArray(this.data.user))
      ? this.data.user : (this.data.user = {});
    if (Array.isArray(user.reviewShow)) return false;
    const all = [];
    for (const c of this.data.comics || []) for (const r of c.reviews || []) if (r && r.id) all.push(r);
    if (all.length < REVIEW_SHOW_MAX) return false;
    all.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    user.reviewShow = all.slice(0, REVIEW_SHOW_MAX).map(r => String(r.id));
    return true;
  }

  /** 收藏夹兼容：确保内置夹存在，旧收藏记录归入默认收藏夹。 */
  normalizeCollections() {
    let changed = false;
    const cs = this.data.collections;
    if (!Array.isArray(cs) || !cs.length) { this.data.collections = [{ id: 'default', name: '默认收藏夹', builtin: true }]; changed = true; }
    if (!this.data.collections.some(c => c.id === 'default')) {
      this.data.collections.unshift({ id: 'default', name: '默认收藏夹', builtin: true }); changed = true;
    }
    const ids = new Set(this.data.collections.map(c => c.id));
    for (const c of this.data.comics) {
      if (c.favorite && (!c.collectionId || !ids.has(c.collectionId))) {
        c.collectionId = 'default'; changed = true;
      } else if (!c.favorite && c.collectionId) {
        delete c.collectionId; changed = true;
      }
    }
    return changed;
  }

  /**
   * 修复旧版抓取/扫描时写进书名的括号标签和禁漫号（如
   * 「ESTEST个人汉化 C104 超斬開 TER 作品名 オリジナル DL版」）。
   * 只删除能从文件夹名括号里证实的标签，不动手工改过的书名、评分与书评。
   */
  normalizeTitles() {
    let changed = false;
    const rows = [];
    for (const c of this.data.comics || []) {
      if (!c.folderName || c.metaSource === 'manual' || typeof c.title !== 'string') continue;
      const oldTitle = c.title, oldCode = c.code || '';
      const meta = parseFolderName(c.folderName);
      const fixed = repairTitle(c.title, c.folderName);
      if (fixed && fixed !== c.title) { c.title = fixed; changed = true; }
      // 旧版把标题末尾的英文误当编号（Belfast1241322 → FAST1241322），一并纠正。
      if (meta.code && oldCode !== meta.code && /^[A-Za-z]{1,4}[-_]?\d{4,9}$/.test(oldCode) && /^\d+$/.test(meta.code)) {
        c.code = meta.code; changed = true;
      }
      if (c.title !== oldTitle) rows.push(`${oldTitle} → ${c.title}`);
      else if (c.code !== oldCode) rows.push(`[禁漫号] ${oldCode} → ${c.code}（${c.title}）`);
    }
    if (changed) {
      this.writeTitleRepairReport(rows);
      console.log(`[IceDay] 已按命名规则校正 ${rows.length} 个作品名，清单见 data/作品名校正清单.txt`);
    }
    return changed;
  }

  /** 校正前留一份 JSON 备份，并把改动清单写到 data/作品名校正清单.txt。 */
  writeTitleRepairReport(rows) {
    try {
      fs.copyFileSync(DATA_FILE, DATA_FILE + '.titlefix.bak');
    } catch (_) {}
    try {
      const text = [
        'IceDay 作品名校正清单',
        '生成时间：' + nowISO(),
        `本次校正 ${rows.length} 项。规则：括号内容一律视为标签；括号外文本为作品名；末尾数字为禁漫号。`,
        '',
        ...rows
      ].join('\r\n');
      fs.writeFileSync(path.join(DATA_DIR, '作品名校正清单.txt'), text, 'utf8');
    } catch (_) {}
  }

  /** 旧版本把文件夹名括号内容当标签；清掉本地来源的这类伪标签，手工/在线来源不动。
   *  保护：有 metaFetchedAt（明确抓取过）或 metaSource=online 的记录，标签是真实抓取结果，
   *  即使来源字段被扫描降级成 local 也绝不清空——否则一次刷新就会把全库标签抹掉。 */
  normalizeLocalTags() {
    let changed = false;
    for (const c of this.data.comics || []) {
      if (c.metaFetchedAt || c.metaSource === 'online' || c.metaSource === 'manual' || c.metaSource === 'bundle' || c.metaSource === 'imported') continue;
      if ((!c.metaSource || c.metaSource === 'local') && Array.isArray(c.tags) && c.tags.length) {
        c.tags = []; changed = true;
      }
    }
    return changed;
  }

  /**
   * 阅读历史扩展为 3 页 × 64 本（最多 192 本）后，把旧版默认保留量 50 一次性升到 192；
   * 只迁移一次，之后用户在设置里手动调小会被保留。
   */
  normalizeHistoryLimit() {
    const s = this.data.settings;
    if (!s || s.historyLimitVersion === 2) return false;
    const n = Number(s.historyLimit);
    s.historyLimit = (!Number.isFinite(n) || n === 50) ? 192 : Math.max(1, Math.min(192, Math.round(n)));
    s.historyLimitVersion = 2;
    return true;
  }

  /**
   * 阅读历史保留按页计（每页 64 本、1–3 页，与 api-shared 同规则）：
   * 旧数据只有 historyLimit（按本）时向上取整折算成页；historyLimit 同步写成「页数 × 64」的派生值，
   * 兼容仍按本读取旧字段的调用方。旧版 50 本默认值已先由 normalizeHistoryLimit 升到 192（=3 页）。
   */
  normalizeHistoryPages() {
    const s = this.data.settings;
    if (!s) return false;
    const beforePages = s.historyPages, beforeLimit = s.historyLimit;
    const hasPages = s.historyPages !== undefined && s.historyPages !== null && s.historyPages !== '' && Number.isFinite(Number(s.historyPages));
    if (hasPages) {
      s.historyPages = Math.max(1, Math.min(3, Math.round(Number(s.historyPages))));
    } else {
      const hasLimit = s.historyLimit !== undefined && s.historyLimit !== null && s.historyLimit !== '' && Number.isFinite(Number(s.historyLimit));
      s.historyPages = hasLimit ? Math.max(1, Math.min(3, Math.ceil(Number(s.historyLimit) / 64))) : 3;
    }
    s.historyLimit = s.historyPages * 64;
    return s.historyPages !== beforePages || s.historyLimit !== beforeLimit;
  }

  /**
   * 库内已有作者写法池（按出现次数降序），供「假名 ↔ 罗马字同音同作者」识别使用：
   * 收集所有作品的 authors 与作者等效组里的名字；只补库里出现过的写法，不凭空造拼写。
   */
  authorNamePool() {
    const cnt = new Map();
    for (const c of (this.data.comics || [])) {
      for (const a of ((c && c.authors) || [])) {
        const n = String(a == null ? '' : a).trim();
        if (n) cnt.set(n, (cnt.get(n) || 0) + 1);
      }
    }
    for (const g of this.equivalentTags) {
      if (!g || g.field !== 'authors' || !Array.isArray(g.names)) continue;
      for (const n of g.names) {
        const s = String(n == null ? '' : n).trim();
        if (s && !cnt.has(s)) cnt.set(s, 0);
      }
    }
    return [...cnt.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(x => x[0]);
  }

  /**
   * 同音异写作者补齐（规则唯一实现在 author-tags.js#expandReadingAliases）：
   * 读音相同（赫本罗马字相等）的假名/罗马字写法是同一作者，出现其一就把另一种也补进作者列表，
   * 如 あおそら → 同时有 Aosora。尊重 excludedMeta（blocked）与作者上限。
   */
  expandAuthorReadingAliases(list, max = 10, blocked = null) {
    return expandReadingAliases(list, this.authorNamePool(), max, blocked);
  }

  /**
   * 作者标签存量规范化：
   *  1) 把旧数据里的「社团(作者)」复合写法拆成两个独立作者标签；
   *  2) 按完整原标题的 [社团 (作者)] 段，把作品里已有其一的另一个独立作者标签补齐
   *     （只补作品已认识的名字，尊重 excludedMeta.authors，不登记任何等效关系）。
   * 规则唯一来源是 author-tags.js；幂等；只动 authors 字段。
   */
  normalizeLegacyAuthorTags() {
    const list = Array.isArray(this.data.comics) ? this.data.comics : [];
    let changed = false;
    // 两处已确认等价的作者写法：只保留规范写法一个标签（别名供未来抓取 canonicalizeList 折叠）。
    // 仅当库内某部作品同时存在两种写法时才补记别名，清理干净后不再重复补，尊重用户以后手动删别名。
    const dupPairs = [['烧肉食べたい', '焼肉食べたい'], ['Dramus', 'ドラムス']];
    for (const [alias, canonical] of dupPairs) {
      const ka = tagKey(alias), kc = tagKey(canonical);
      const bothSeen = list.some(c => Array.isArray(c && c.authors)
        && c.authors.some(x => tagKey(x) === ka) && c.authors.some(x => tagKey(x) === kc));
      if (bothSeen && !this.tagAliases.some(a => a && a.field === 'authors' && tagKey(a.alias) === ka)) {
        this.data.tagAliases = [...this.tagAliases, { field: 'authors', alias, canonical, createdAt: nowISO() }];
        this._aliasRev = -1;
        changed = true;
      }
    }
    for (const c of list) {
      if (!c || !Array.isArray(c.authors) || !c.authors.length) continue;
      const next = normalizeAuthorTags(c.authors, 10);
      if (next.length === c.authors.length && next.every((x, i) => x === c.authors[i])) continue;
      c.authors = next;
      changed = true;
    }
    // 旧版把名字自带符号旁的顿号也当并列拆开（如 ごん。、黒斎 → ごん。 + 黒斎）：按标题作者段合并回整名。
    for (const c of list) {
      if (!c || !Array.isArray(c.authors) || !c.authors.length) continue;
      const titles = [c.folderName, c.title].filter(Boolean);
      if (!titles.length) continue;
      const next = mergeSplitSymbolAuthors(c.authors, titles);
      if (next.length === c.authors.length && next.every((x, i) => x === c.authors[i])) continue;
      c.authors = next;
      changed = true;
    }
    for (const c of list) {
      if (!c || !Array.isArray(c.authors) || !c.authors.length) continue;
      const titles = [c.folderName, c.title].filter(Boolean);
      if (!titles.length) continue;
      const excluded = new Set((c.excludedMeta?.authors || []).map(nameKey).filter(Boolean));
      const next = fillAuthorsFromTitle(c.authors, titles, 10, excluded);
      if (next.length === c.authors.length && next.every((x, i) => x === c.authors[i])) continue;
      c.authors = next;
      changed = true;
    }
    for (const c of list) {
      if (!c || !Array.isArray(c.authors) || !c.authors.length) continue;
      const out = [], aliasKeys = new Set();
      let aliasHit = false;
      for (const raw of c.authors) {
        const resolved = String(this.resolveAlias('authors', raw) ?? '').trim();
        if (!resolved) continue;
        const key = tagKey(resolved) || resolved.toLowerCase();
        if (resolved !== raw) {
          // 只折叠别名带来的重复：同一规范写法已经在列表里就跳过。
          aliasHit = true;
          if (aliasKeys.has(key) || out.some(x => (tagKey(x) || x.toLowerCase()) === key)) continue;
          aliasKeys.add(key); out.push(resolved);
        } else {
          // 非别名写法原样保留（不顺手合并其他繁简/近似重复作者）。
          if (aliasKeys.has(key)) continue;
          out.push(raw);
        }
      }
      if (!aliasHit) continue;
      if (out.length === c.authors.length && out.every((x, i) => x === c.authors[i])) continue;
      c.authors = out;
      changed = true;
    }
    return changed;
  }

  /** 顶部栏背景区域已移除：清掉旧数据里遗留的 topBg* 字段，避免废弃配置继续写回 user.json。 */
  normalizeLegacyBg() {
    const s = this.data.settings;
    if (!s) return false;
    let changed = false;
    for (const k of Object.keys(s)) {
      if (/^topBg[A-Z]/.test(k)) { delete s[k]; changed = true; }
    }
    return changed;
  }

  /**
   * 每天最多创建一份自动备份快照（保留最近 BACKUP_KEEP 份，默认在 Documents/IceDayBackups）。
   * 同一天已存在快照就直接跳过；没有有效作品库（新用户/空库）时不创建。
   */
  _snapshotDaily() {
    const day = dataBackup.dayStamp(new Date());
    if (this._snapshotDay === day) return;
    try {
      const root = dataBackup.backupRoot();
      if (dataBackup.hasSnapshotOn(day, root)) { this._snapshotDay = day; return; }
      const dir = dataBackup.createSnapshot({ libraryFile: DATA_FILE, userFile: USER_FILE, root, keep: BACKUP_KEEP });
      if (dir) {
        this._snapshotDay = day;
        console.log(`[IceDay] 已创建自动备份：${dir}`);
      }
    } catch (e) { console.warn('[IceDay] 自动备份失败：' + e.message); }
  }

  /**
   * 数据文件损坏时的自动恢复：先备份损坏文件（.corrupt-*.bak），
   * 再从最近一份有效自动备份复制回正式路径；无可用备份/恢复失败返回 null（绝不静默覆盖）。
   */
  _recoverFileFromBackup(file, fileName, validate) {
    try {
      if (fs.existsSync(file)) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        try { fs.copyFileSync(file, `${file}.corrupt-${stamp}.bak`); } catch (_) {}
      }
    } catch (_) {}
    const snap = dataBackup.latestValidSnapshot({ fileName, validate, root: dataBackup.backupRoot() });
    if (!snap) return null;
    try {
      const tmp = `${file}.restore.${process.pid}`;
      fs.copyFileSync(snap.file, tmp);
      if (!verifyJsonFile(tmp, validate)) throw new Error('备份内容校验失败');
      renameWithRetry(tmp, file);
      console.warn(`[IceDay] ${fileName} 损坏，已从自动备份恢复：${snap.name}/${fileName}（损坏文件已另存为 .corrupt-*.bak）`);
      return snap.value;
    } catch (e) {
      console.warn(`[IceDay] 从自动备份恢复 ${fileName} 失败：${e.message}`);
      try { fs.unlinkSync(`${file}.restore.${process.pid}`); } catch (_) {}
      return null;
    }
  }

  load() {
    let raw = null;
    try {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed;
    } catch (_) { raw = null; }
    // 文件不存在（全新库）按空库；存在但解析失败或缺少 comics 数组时，从最近一份有效自动备份恢复。
    if (fs.existsSync(DATA_FILE) && (!raw || !Array.isArray(raw.comics))) {
      const recovered = this._recoverFileFromBackup(DATA_FILE, 'library.json',
        v => !!v && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.comics));
      if (recovered) raw = recovered;
    }
    if (!raw) raw = {};
    // 用户数据：优先读 data/user.json；没有时从旧 library.json 的字段迁移（首次启动自动拆分）。
    let user = null;
    if (fs.existsSync(USER_FILE)) {
      try {
        const u = JSON.parse(fs.readFileSync(USER_FILE, 'utf8'));
        if (u && typeof u === 'object' && !Array.isArray(u)) user = u;
        else throw new Error('内容不是 JSON 对象');
      } catch (e) {
        // user.json 损坏：先备份损坏文件并尝试从最近自动备份恢复；绝不静默覆盖。
        console.warn('[IceDay] user.json 解析失败：' + e.message);
        user = this._recoverFileFromBackup(USER_FILE, 'user.json',
          v => !!v && typeof v === 'object' && !Array.isArray(v));
        if (!user) console.warn('[IceDay] user.json 没有可用的自动备份，损坏文件已另存为 .corrupt-*.bak');
      }
    }
    const hasLegacy = USER_TOP_KEYS.some(k => k in raw) ||
      (Array.isArray(raw.comics) && raw.comics.some(c => USER_COMIC_KEYS.some(k => k in c)));
    if (!user && hasLegacy) {
      try {
        if (fs.existsSync(DATA_FILE)) {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-');
          fs.copyFileSync(DATA_FILE, DATA_FILE + '.bak-split-' + stamp + '.bak');
        }
      } catch (_) {}
      this._needSplitSave = true;
      console.log('[IceDay] 检测到旧版数据：正在把用户数据拆分到 data/user.json（原 library.json 已备份为 .bak-split-*.bak）');
    }
    try {
      const d = Object.assign(DEFAULT(), raw);
      // user.json 优先：顶层用户字段与作品上的行为字段都以它为准。
      if (user) {
        for (const k of USER_TOP_KEYS) if (user[k] !== undefined) d[k] = user[k];
        const map = (user.comics && typeof user.comics === 'object' && !Array.isArray(user.comics)) ? user.comics : {};
        for (const c of (Array.isArray(d.comics) ? d.comics : [])) {
          for (const k of USER_COMIC_KEYS) delete c[k];
          const rec = map[c.id];
          if (rec && typeof rec === 'object') for (const k of USER_COMIC_KEYS) if (rec[k] !== undefined) c[k] = rec[k];
        }
      }
      d.settings = Object.assign(DEFAULT().settings, (user && user.settings) || raw.settings || {});
      // 旧抓取插件前端曾把模板占位符直接当 input value，保存设置后会把站点地址/搜索模板/代理/禁漫账号
      // 写成字面量（例如 ${...}）。只识别这四条精确的旧占位符，修好后空串会回落到程序内默认值。
      {
        const bad = {
          metadataBaseUrl: "${esc(s.metadataBaseUrl || 'https://18comic.vip')}",
          metadataSearchPath: "${esc(s.metadataSearchPath || '/search/photos?search_query={code}')}",
          proxy: "${esc(s.proxy || '')}",
          jmUser: "${esc(s.jmUser || '')}"
        };
        for (const [k, v] of Object.entries(bad)) if (d.settings[k] === v) d.settings[k] = '';
      }
      if (!HABIT_IDS.has(d.settings.defaultHabitId)) d.settings.defaultHabitId = DEFAULT_HABIT_ID;
      if (!Array.isArray(d.settings.harmonySecurityQuestions)) d.settings.harmonySecurityQuestions = [''];
      if (!Array.isArray(d.settings.harmonySecurityAnswers)) d.settings.harmonySecurityAnswers = [''];
      // 密保问题由旧的固定 3 道改为可增删：规整成等长、逐行对应的变长数组，
      // 剔除「问题与答案都空」的空行；一道都没设置时只留 1 行（默认只有一个问题）。
      {
        const qs = d.settings.harmonySecurityQuestions, as = d.settings.harmonySecurityAnswers;
        const rows = [];
        for (let i = 0, n = Math.max(qs.length, as.length); i < n; i++) {
          const q = String(qs[i] ?? '').trim(), a = String(as[i] ?? '').trim();
          if (q || a) rows.push([q, a]);
        }
        if (!rows.length) rows.push(['', '']);
        d.settings.harmonySecurityQuestions = rows.map(r => r[0]);
        d.settings.harmonySecurityAnswers = rows.map(r => r[1]);
      }
      if (!Array.isArray(d.settings.harmonyExemptTags)) d.settings.harmonyExemptTags = [];
      // 搜索历史：加载旧数据时补齐，去空/去重/限长，避免历史脏数据越积越多。
      d.settings.searchHistory = Array.isArray(d.settings.searchHistory)
        ? [...new Set(d.settings.searchHistory.map(x => String(x ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120)).filter(Boolean))].slice(0, 30)
        : [];
      // 九宫格手势密码已移除：旧数据若停在 gesture，手势序列不是合法数字密码，
      // 留着会永远校验不过，直接清掉旧密码并复位为 pin。
      if (d.settings.harmonyPassType === 'gesture') d.settings.harmonyPass = '';
      d.settings.harmonyPassType = 'pin';
      d.settings.harmonyDefaultOn = !!d.settings.harmonyDefaultOn;
      if (!Array.isArray(d.readerThemes)) d.readerThemes = [];
      if (!Array.isArray(d.bookmarks)) d.bookmarks = [];
      // 阅读统计：旧数据缺字段补零，非数字/负数一律归零，避免把脏值带进累计；
      // daily/log/views 是年度报告 2027 起的明细，必须原样保留并归一化，不能重建对象丢掉。
      {
        const rs = (d.readStats && typeof d.readStats === 'object' && !Array.isArray(d.readStats)) ? d.readStats : {};
        const num = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };
        const normList = v => Array.isArray(v)
          ? [...new Set(v.map(x => String(x ?? '').trim()).filter(Boolean))].slice(0, 12) : [];
        const next = { seconds: num(rs.seconds), pages: num(rs.pages) };
        if (rs.daily && typeof rs.daily === 'object' && !Array.isArray(rs.daily)) {
          const daily = {};
          for (const [day, v] of Object.entries(rs.daily)) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !v || typeof v !== 'object') continue;
            daily[day] = { seconds: num(v.seconds), pages: num(v.pages) };
          }
          next.daily = daily;
        }
        next.log = Array.isArray(rs.log)
          ? rs.log.filter(x => x && typeof x === 'object' && x.t && x.c).map(x => ({
            t: String(x.t).slice(0, 40), c: String(x.c).slice(0, 80),
            s: num(x.s), p: num(x.p), tags: normList(x.tags), authors: normList(x.authors)
          })) : [];
        next.views = Array.isArray(rs.views)
          ? rs.views.filter(x => x && typeof x === 'object' && x.t && x.c).map(x => ({
            t: String(x.t).slice(0, 40), c: String(x.c).slice(0, 80)
          })) : [];
        this._trimReadLog(next);
        d.readStats = next;
      }
      // Ehentai-Tag 绑定关系：必须是普通对象，脏值一律重置为空表。
      d.ehBindings = (d.ehBindings && typeof d.ehBindings === 'object' && !Array.isArray(d.ehBindings)) ? d.ehBindings : {};
      // 左栏快捷标签：只留合法字段与名称，按 tag+field 去重；旧数据没有就是空。
      d.pinTags = (Array.isArray(d.pinTags) ? d.pinTags : [])
        .filter(t => t && META_FIELDS.includes(t.field) && String(t.tag || '').trim())
        .map(t => ({ tag: String(t.tag).trim(), field: t.field }))
        .filter((t, i, arr) => arr.findIndex(x => x.field === t.field && x.tag.toLowerCase() === t.tag.toLowerCase()) === i);
      // 无效标签库：只保留合法字段名，防止旧数据/手改把清理逻辑带偏。
      d.ignoredTags = (Array.isArray(d.ignoredTags) ? d.ignoredTags : [])
        .filter(t => t && META_FIELDS.includes(t.field) && String(t.name || '').trim())
        .map(t => ({ field: t.field, name: String(t.name).trim(), createdAt: t.createdAt || nowISO() }));
      // 相似标签库别名：只保留合法字段与非空名称，同字段同别名只留最后一条。
      {
        const seenAlias = new Set();
        const aliases = [];
        for (const a of (Array.isArray(d.tagAliases) ? d.tagAliases : [])) {
          if (!a || !META_FIELDS.includes(a.field)) continue;
          const alias = String(a.alias || '').trim(), canonical = String(a.canonical || '').trim();
          const ak = tagKey(alias);
          if (!alias || !canonical || !ak || tagKey(canonical) === ak) continue;
          const k = a.field + '|' + ak;
          if (seenAlias.has(k)) continue;
          seenAlias.add(k);
          aliases.push({ field: a.field, alias, canonical, createdAt: a.createdAt || nowISO() });
        }
        d.tagAliases = aliases;
      }
      // 等效标签：只保留合法字段、至少两个不同名字的组；同名去重，含交集的组合并为一组。
      {
        const groups = [];
        for (const g of (Array.isArray(d.equivalentTags) ? d.equivalentTags : [])) {
          if (!g || !META_FIELDS.includes(g.field) || !Array.isArray(g.names)) continue;
          const names = [];
          const keys = new Set();
          for (const raw of g.names) {
            const n = String(raw || '').trim();
            const k = nameKey(n);
            if (!n || !k || keys.has(k)) continue;
            keys.add(k);
            names.push(n);
          }
          if (names.length < 2) continue;
          // 与已有组共享名字时合并，避免同一名字同时属于两个等效组。
          const hit = [];
          for (let i = 0; i < groups.length; i++) {
            if (groups[i].field !== g.field) continue;
            const gk = groups[i]._keys || (groups[i]._keys = new Set(groups[i].names.map(nameKey)));
            if (names.some(n => gk.has(nameKey(n)))) hit.push(i);
          }
          if (!hit.length) {
            groups.push({ field: g.field, names, createdAt: g.createdAt || nowISO(), _keys: keys });
          } else {
            const keep = groups[hit[0]];
            for (const n of names) {
              const k = nameKey(n);
              if (!keep._keys.has(k)) { keep._keys.add(k); keep.names.push(n); }
            }
            for (let i = hit.length - 1; i >= 1; i--) { groups.splice(hit[i], 1); }
          }
        }
        d.equivalentTags = groups.map(g => {
          const o = { field: g.field, names: g.names, createdAt: g.createdAt };
          return o;
        });
      }
      return d;
    } catch (_) {
      return DEFAULT();
    }
  }

  /**
   * 一次性精简旧数据：无效标签现在由全局 ignoredTags 统一拦截，不需要给每部作品各抄一份。
   * 旧版把 96 条全局无效标签写进 2696 部作品的 excludedMeta，共 258851/258863 条冗余登记，
   * 让 library.json 凭空多出约 4.7MB。这里只删「与全局清单同字段同名」的登记；
   * 用户单独删过、且不在全局清单里的值会原样保留。改动前自动留一份 .bak。
   */
  compactExcludedMeta() {
    const byField = new Map();
    for (const t of (this.data.ignoredTags || [])) {
      const key = ignoredKey(t.name);
      if (!META_FIELDS.includes(t.field) || !key) continue;
      if (!byField.has(t.field)) byField.set(t.field, new Set());
      byField.get(t.field).add(key);
    }
    if (!byField.size) return false;
    let changed = false, removed = 0, comics = 0;
    for (const c of this.data.comics || []) {
      const ex = c.excludedMeta;
      if (!ex || typeof ex !== 'object' || Array.isArray(ex)) continue;
      let touched = false;
      for (const [field, keys] of byField) {
        const arr = ex[field];
        if (!Array.isArray(arr) || !arr.length) continue;
        const next = arr.filter(x => !keys.has(ignoredKey(x)));
        if (next.length === arr.length) continue;
        removed += arr.length - next.length;
        if (next.length) ex[field] = next; else delete ex[field];
        touched = true;
      }
      if (!Object.keys(ex).length) delete c.excludedMeta;
      if (touched) { comics++; changed = true; }
    }
    if (!changed) return false;
    try { if (fs.existsSync(DATA_FILE)) fs.copyFileSync(DATA_FILE, DATA_FILE + '.excluded-compact.bak'); } catch (_) {}
    console.log(`[IceDay] 已精简 ${comics} 部作品里 ${removed} 条重复的无效标签登记（全局清单已覆盖，原文件见 .excluded-compact.bak）`);
    return true;
  }

  /**
   * 启动时恢复上次未落盘的数据：每个进程用独立 tmp，崩溃/占用后会留下比正式文件更新的快照。
   * 只恢复「mtime 更新且 JSON 有效且含作品」的 tmp；恢复前先备份正式文件，绝不静默丢弃数据。
   */
  recoverTmp() {
    let names;
    try { names = fs.readdirSync(DATA_DIR); } catch (_) { return; }
    const mainStat = fs.existsSync(DATA_FILE) ? fs.statSync(DATA_FILE) : null;
    const candidates = names.filter(n => n.startsWith('library.json.tmp'))
      .map(n => path.join(DATA_DIR, n))
      .filter(p => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } })
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    for (const file of candidates) {
      try {
        const stat = fs.statSync(file);
        if (mainStat && stat.mtimeMs <= mainStat.mtimeMs) continue; // 旧残留，保留不删
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!parsed || !Array.isArray(parsed.comics) || !parsed.comics.length) continue;
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const bak = DATA_FILE + '.pre-recover-' + stamp + '.bak';
        if (fs.existsSync(DATA_FILE)) fs.copyFileSync(DATA_FILE, bak);
        fs.renameSync(file, DATA_FILE);
        console.warn(`[IceDay] 已恢复上次未落盘的数据：${path.basename(file)}（原文件备份为 ${path.basename(bak)}）`);
        break;
      } catch (e) {
        console.warn(`[IceDay] 恢复 ${path.basename(file)} 失败：${e.message}`);
      }
    }
  }

  /** 原子写 data/user.json（tmp + fsync + 回读 JSON 校验 + 重命名，Windows 占用时短暂重试）。 */
  _writeUserFile(user) {
    const tmp = USER_FILE + '.tmp.' + process.pid;
    const json = JSON.stringify(user);
    const valid = v => !!v && typeof v === 'object' && !Array.isArray(v);
    try {
      writeDurableSync(tmp, json);
      if (!verifyJsonFile(tmp, valid)) throw new Error('写入后回读校验失败');
      renameWithRetry(tmp, USER_FILE);
      return true;
    } catch (e) {
      if (e && ['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'EAGAIN'].includes(e.code)) {
        // rename 持续被占用：回退直接覆盖写入（同样 fsync + 校验）。
        try {
          writeDurableSync(USER_FILE, json);
          if (!verifyJsonFile(USER_FILE, valid)) throw new Error('回退写入校验失败');
          try { fs.unlinkSync(tmp); } catch (_) {}
          console.warn(`[IceDay] 保存回退：user.json rename 持续失败（${e.code}），已直接覆盖写入`);
          return true;
        } catch (e2) {
          console.error(`[IceDay] 保存用户数据失败：${e2.message}；最新数据已保留在 ${path.basename(tmp)}`);
          return false;
        }
      }
      console.error(`[IceDay] 保存用户数据失败：${e.message}；最新数据已保留在 ${path.basename(tmp)}`);
      return false;
    }
  }

  /** 立即落盘（唯一真正写磁盘的入口），并推进数据版本号使派生缓存失效。 */
  save() {
    if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
    this._dirty = false;
    this._rev++;
    // 跨天后第一次写盘前先补一份当日自动备份（软件长期不关时靠这里）。
    this._snapshotDaily();
    // 拆成两份：先写用户数据（user.json），再写作品库（library.json，不含任何用户字段）。
    // 顺序保证中途失败时最坏只是作品库偏旧，用户数据绝不丢。
    const { lib, user } = splitForDisk(this.data);
    if (!this._writeUserFile(user)) return false;
    // 进程独立 tmp：两个实例同时保存不会互相覆盖同一个 library.json.tmp。
    const tmp = DATA_FILE + '.tmp.' + process.pid;
    // JSON 是程序数据而非人工排版文档：紧凑写盘不改变任何值，能省下约四分之一体积，
    // 也减少每次保存时的字符串分配与磁盘写入。旧文件会在下一次正常保存时自动转为紧凑格式。
    const json = JSON.stringify(lib);
    const libCount = Array.isArray(lib.comics) ? lib.comics.length : 0;
    const valid = v => !!v && typeof v === 'object' && !Array.isArray(v)
      && Array.isArray(v.comics) && v.comics.length === libCount;
    try {
      writeDurableSync(tmp, json);
      // 写入后回读校验：JSON 无效或作品数对不上时绝不 rename 覆盖原文件。
      if (!verifyJsonFile(tmp, valid)) throw new Error('写入后回读校验失败（JSON 无效或作品数不一致）');
      renameWithRetry(tmp, DATA_FILE);
      return true;
    } catch (e) {
      if (e && ['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'EAGAIN'].includes(e.code)) {
        // 仍被占用：直接覆盖目标文件；成功就清掉 tmp。这是极端回退，正常路径永远走 rename。
        try {
          writeDurableSync(DATA_FILE, json);
          if (!verifyJsonFile(DATA_FILE, valid)) throw new Error('回退写入校验失败');
          try { fs.unlinkSync(tmp); } catch (_) {}
          console.warn(`[IceDay] 保存回退：rename 持续失败（${e.code}），已直接覆盖写入 library.json`);
          return true;
        } catch (e2) {
          // 绝不因写盘失败让主进程崩掉；最新数据完整保留在 tmp，下次启动 recoverTmp() 会自动恢复。
          console.error(`[IceDay] 保存失败：${e2.message}；最新数据已保留在 ${path.basename(tmp)}，下次启动会自动恢复`);
          return false;
        }
      }
      // 校验失败或其它写盘错误：原数据文件未被改动，最新数据仍在内存中。
      console.error(`[IceDay] 保存失败：${e.message}；原数据文件未改动`);
      try { fs.unlinkSync(tmp); } catch (_) {}
      return false;
    }
  }

  /**
   * 延迟合并写盘：只标记脏数据，delay 毫秒内的多次调用合并为一次 save。
   * 用于阅读进度这类高频、可容忍秒级延迟的写入；关键数据仍走 save() 立即落盘。
   */
  saveSoon(delay = 1200) {
    this._dirty = true;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => { this._saveTimer = null; if (this._dirty) this.save(); }, delay);
    if (this._saveTimer.unref) this._saveTimer.unref();
  }

  /** 有未落盘改动时立即写入（退出/关闭阅读器前调用，保证进度不丢）。 */
  flushSave() {
    if (this._dirty || this._saveTimer) this.save();
  }

  /**
   * 累计阅读统计（阅读时长秒数 + 翻页数）。前端周期性上报增量，这里只做归一化与合并。
   * 单次上报设上限，避免异常/乱传把统计写成天文数字；返回合并后的快照供前端核对。
   * meta：{ view, comicId, tags, authors }。年度报告 2027 起按 log/views 精确统计，
   * 不回溯拆分历史累计 seconds/pages；log 只保留近两年，防止 user.json 无界增长。
   */
  addReadStats(seconds, pages, meta = {}) {
    const num = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };
    const rs = this.data.readStats || (this.data.readStats = { seconds: 0, pages: 0 });
    const addSec = Math.min(num(seconds), 86400);
    const addPages = Math.min(num(pages), 100000);
    rs.seconds = (Number.isFinite(rs.seconds) && rs.seconds > 0 ? rs.seconds : 0) + addSec;
    rs.pages = (Number.isFinite(rs.pages) && rs.pages > 0 ? rs.pages : 0) + addPages;
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const now = nowISO();
    const m = meta && typeof meta === 'object' ? meta : {};
    const comicId = String(m.comicId || '').trim().slice(0, 80);
    // 年度报告按自然年统计：daily 按本地日期累加，从本次生效起记录；
    // 历史累计的 seconds/pages 无法回溯拆分到具体某一天，报告里另作「累计至今」参考。
    if (addSec > 0 || addPages > 0) {
      const daily = rs.daily && typeof rs.daily === 'object' && !Array.isArray(rs.daily) ? rs.daily : (rs.daily = {});
      const slot = daily[day] && typeof daily[day] === 'object' ? daily[day] : (daily[day] = { seconds: 0, pages: 0 });
      slot.seconds = (Number(slot.seconds) > 0 ? Math.floor(Number(slot.seconds)) : 0) + addSec;
      slot.pages = (Number(slot.pages) > 0 ? Math.floor(Number(slot.pages)) : 0) + addPages;
      if (comicId) {
        const listOf = v => Array.isArray(v)
          ? [...new Set(v.map(x => String(x ?? '').trim()).filter(Boolean))].slice(0, 12) : [];
        const log = Array.isArray(rs.log) ? rs.log : (rs.log = []);
        log.push({ t: now, c: comicId, s: addSec, p: addPages, tags: listOf(m.tags), authors: listOf(m.authors) });
      }
    }
    if (m.view && comicId) {
      const views = Array.isArray(rs.views) ? rs.views : (rs.views = []);
      const last = views[views.length - 1];
      // 5 秒内同一作品重复上报只算一次，避免并发 flush 把观看次数翻倍。
      const t = Date.parse(now);
      if (!last || last.c !== comicId || Math.abs(t - Date.parse(String(last.t || ''))) > 5000) {
        views.push({ t: now, c: comicId });
      }
    }
    if (Array.isArray(rs.log) || Array.isArray(rs.views)) this._trimReadLog(rs);
    this.saveSoon();
    return { seconds: rs.seconds, pages: rs.pages };
  }

  /** 只保留近两年的阅读明细（按片段时间年份），上限 30000 条；daily 同样按两年裁剪。 */
  _trimReadLog(rs) {
    const minYear = new Date().getFullYear() - 1;
    const keep = arr => {
      const out = arr.filter(x => x && Number(String(x.t || '').slice(0, 4)) >= minYear);
      return out.length > 30000 ? out.slice(-30000) : out;
    };
    if (Array.isArray(rs.log)) rs.log = keep(rs.log);
    if (Array.isArray(rs.views)) rs.views = keep(rs.views);
    if (rs.daily && typeof rs.daily === 'object') {
      for (const k of Object.keys(rs.daily)) if (Number(k.slice(0, 4)) < minYear) delete rs.daily[k];
    }
  }

  get readStats() { return this.data.readStats || { seconds: 0, pages: 0 }; }

  get revision() { return this._rev; }

  get comics() { return this.data.comics; }
  get folders() { return this.data.folders; }
  get shelfTags() { return this.data.shelfTags; }
  get collections() { return this.data.collections; }
  get bookmarks() { return this.data.bookmarks; }
  get settings() { return this.data.settings; }

  /**
   * 按 id 取作品。列表/合集并集/批量抓取里这是最高频的查找（单次搜索可达数千次），
   * 线性 find 会让耗时随库规模线性增长。这里用惰性 Map 索引：数组被整体替换（filter 赋值）
   * 或长度变化（push/splice）时自动重建，其余情况直接命中。元素字段被原地修改不影响索引
   * （索引存的是对象引用，改的是同一对象）。
   */
  comic(id) {
    const arr = this.data.comics;
    if (!this._idIndex || this._idIndexArr !== arr || this._idIndexLen !== arr.length) {
      const m = new Map();
      for (const c of arr) if (!m.has(c.id)) m.set(c.id, c);
      this._idIndex = m; this._idIndexArr = arr; this._idIndexLen = arr.length;
    }
    return this._idIndex.get(id);
  }

  /**
   * 合集的标签/作者/登场人物/作品全部继承自它包含的每一部作品（并集，去重保序）。
   * 读时派生：成员的元数据后续更新、加入或移出，合集的标签立刻跟着变，不需要回写磁盘。
   * 普通作品原样返回同一个对象（零拷贝），只有合集会拿到一份派生副本。
   */
  withBundleTags(c) {
    if (!c || !c.isBundle || !Array.isArray(c.bundleIds)) return c;
    const out = Object.assign({}, c);
    for (const k of ['tags', 'authors', 'characters', 'works']) {
      // 并集按规范化 key 去重：NTR / ntr、（松果）/ 松果 视为同一标签；别名解析到规范写法。
      // 无效标签库里的条目（严格同名）不进入合集派生标签。
      const seen = new Set(), arr = [];
      for (const id of c.bundleIds) {
        const m = this.comic(id);
        for (const v of (m && Array.isArray(m[k]) ? m[k] : [])) {
          if (this.isIgnoredTag(k, v)) continue;
          const name = this.resolveAlias(k, v);
          const key = this.canonicalKey(k, name);
          if (!key || seen.has(key)) continue;
          seen.add(key); arr.push(name);
        }
      }
      out[k] = arr;
    }
    // 合集自动带「合集」标签：标签云、详情标签栏、标签筛选都能一次找出所有合集。
    // 只在读时派生，不写回磁盘——成员增删后仍由并集实时维护。
    if (!(out.tags || []).some(t => tagKey(t) === tagKey('合集')) && !this.isIgnoredTag('tags', '合集')) {
      out.tags = ['合集', ...(out.tags || [])];
    }
    return out;
  }

  /* ---------------- 标签规范化 / 别名（相似标签库） ---------------- */

  get tagAliases() { return Array.isArray(this.data.tagAliases) ? this.data.tagAliases : []; }

  get equivalentTags() { return Array.isArray(this.data.equivalentTags) ? this.data.equivalentTags : []; }

  /** 某个名字所在的等效组（返回组内全部名字）；没有时返回空数组。 */
  equivalentGroup(field, name) {
    const k = nameKey(name);
    if (!k || !META_FIELDS.includes(field)) return [];
    for (const g of this.equivalentTags) {
      if (!g || g.field !== field || !Array.isArray(g.names)) continue;
      if (g.names.some(n => nameKey(n) === k)) return g.names;
    }
    return [];
  }

  /**
   * 登记一对等效名字（仅搜索等同，不参与 resolveAlias/canonicalizeList 折叠写入）。
   * 严格 1:1：只有两个名字都不属于任何已有组时才新增一组；任一名字已有配对对象就拒绝，
   * 不再合并/扩大已有组（避免漫刊合集、多作者被链式串成三人以上的等效组）。
   */
  addEquivalentGroup(field, nameA, nameB) {
    if (!META_FIELDS.includes(field)) return false;
    const a = String(nameA || '').trim(), b = String(nameB || '').trim();
    const ka = nameKey(a), kb = nameKey(b);
    if (!a || !b || !ka || !kb || ka === kb) return false;
    const list = this.equivalentTags;
    for (const g of list) {
      if (!g || g.field !== field || !Array.isArray(g.names)) continue;
      if (g.names.some(n => { const k = nameKey(n); return k === ka || k === kb; })) return false;
    }
    this.data.equivalentTags = [...list, { field, names: [a, b], createdAt: nowISO() }];
    return true;
  }

  /** 解除等效：删除包含该名字的整组（已补进作品的作者标签不回退）。 */
  removeEquivalentGroup(field, name) {
    const k = nameKey(name);
    if (!k || !META_FIELDS.includes(field)) return 0;
    const list = this.equivalentTags;
    const next = list.filter(g => !(g && g.field === field && Array.isArray(g.names) && g.names.some(n => nameKey(n) === k)));
    const removed = list.length - next.length;
    if (removed) this.data.equivalentTags = next;
    return removed;
  }

  /**
   * 别名索引（按数据版本与数组变化缓存）：
   *  - byField：field -> Map(aliasKey -> canonical 原文)
   *  - byCanonical：field -> Map(canonicalKey -> [alias 原文...])，搜索时用于把别名加入检索池
   */
  aliasIndex() {
    const arr = this.tagAliases;
    if (this._aliasIndexCache && this._aliasRev === this._rev && this._aliasArr === arr && this._aliasLen === arr.length) {
      return this._aliasIndexCache;
    }
    const byField = new Map(), byCanonical = new Map();
    for (const a of arr) {
      if (!a || !META_FIELDS.includes(a.field)) continue;
      const alias = String(a.alias || '').trim(), canonical = String(a.canonical || '').trim();
      const key = tagKey(alias), ck = tagKey(canonical);
      if (!key || !canonical || !ck || key === ck) continue;
      if (!byField.has(a.field)) byField.set(a.field, new Map());
      byField.get(a.field).set(key, canonical);
      if (!byCanonical.has(a.field)) byCanonical.set(a.field, new Map());
      const cm = byCanonical.get(a.field);
      const list = cm.get(ck);
      if (list) { if (!list.includes(alias)) list.push(alias); }
      else cm.set(ck, [alias]);
    }
    this._aliasIndexCache = { byField, byCanonical };
    this._aliasRev = this._rev;
    this._aliasArr = arr;
    this._aliasLen = arr.length;
    return this._aliasIndexCache;
  }

  /** 沿别名链解析到最终规范写法（带环保护）；没有别名时返回去空格的原文。 */
  resolveAlias(field, name) {
    let cur = String(name == null ? '' : name).trim();
    if (!cur || !META_FIELDS.includes(field)) return cur;
    const map = this.aliasIndex().byField.get(field);
    if (!map || !map.size) return cur;
    const seen = new Set();
    for (let i = 0; i < 8; i++) {
      const key = tagKey(cur);
      if (!key || seen.has(key)) break;
      seen.add(key);
      const next = map.get(key);
      if (!next || next === cur) break;
      cur = next;
    }
    return cur;
  }

  /** 标签身份键：解析别名后再做确定性归一；大小写、括号、全半角差异自然合并。 */
  canonicalKey(field, name) {
    const resolved = this.resolveAlias(field, name);
    return tagKey(resolved) || resolved.toLowerCase();
  }

  /** 某个规范标签对应的所有别名写法（搜索扩展用），并合并等效标签组内其它名字。 */
  aliasesOf(field, name) {
    const out = [];
    const map = this.aliasIndex().byCanonical.get(field);
    if (map && map.size) {
      const key = tagKey(this.resolveAlias(field, name));
      for (const a of ((key && map.get(key)) || [])) if (!out.includes(a)) out.push(a);
    }
    const self = nameKey(name);
    for (const n of this.equivalentGroup(field, name)) {
      if (nameKey(n) !== self && !out.includes(n)) out.push(n);
    }
    return out;
  }

  /**
   * 搜索词命中了哪些别名（前端提示「已按同义标签…匹配」）。
   * 归一化后：等于别名、包含别名，或输入不少于 2 字且是别名的片段。
   */
  matchAliasHints(q) {
    const nq = tagKey(q);
    if (!nq || nq.length < 2 || !this.tagAliases.length) return [];
    const out = [];
    for (const a of this.tagAliases) {
      if (!a || !META_FIELDS.includes(a.field)) continue;
      const ak = tagKey(a.alias);
      if (!ak) continue;
      if (nq === ak || nq.includes(ak) || (ak.length >= 2 && ak.includes(nq) && nq.length >= 2)) {
        const canonical = this.resolveAlias(a.field, a.alias);
        if (tagKey(canonical) === ak) continue;
        if (!out.some(x => x.field === a.field && x.alias === a.alias)) {
          out.push({ field: a.field, alias: a.alias, canonical });
        }
        if (out.length >= 3) break;
      }
    }
    return out;
  }

  /** 把一组标签按别名解析 + 规范化 key 去重（保序、保留首个规范写法）。 */
  canonicalizeList(field, list) {
    if (!Array.isArray(list)) return [];
    // 作者标签：先拆分「社团(作者)」复合写法（author-tags.js 唯一规则），再走别名/去重。
    const source = field === 'authors' ? normalizeAuthorTags(list, 10) : list;
    const out = [], seen = new Set();
    for (const raw of source) {
      const name = String(this.resolveAlias(field, raw) ?? '').trim();
      if (!name) continue;
      const key = tagKey(name) || name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key); out.push(name);
    }
    return out;
  }

  /**
   * 合并 / 改名前统一入口：把 from 列表合并到 to。
   *  - 作品字段按规范化 key 匹配 from/to（NTR/ntr 等同键写法一并统一为 to），去重保序；
   *  - 字段为 tags 时同步左栏自建标签，快捷入口与无效标签库也同步清理/改写；
   *  - 不同 key 的源标签自动登记别名（alias -> to），后续抓取/导入/添加会解析成 to，不再分裂；
   *  - 别名链自动折叠，避免 A→B→C。
   * @returns {{comics:number, renamed:number, deduped:number, aliases:number, shelfChanged:number, to:string}}
   */
  mergeTags(field, fromNames, toName) {
    const empty = { comics: 0, renamed: 0, deduped: 0, aliases: 0, shelfChanged: 0, to: '' };
    if (!META_FIELDS.includes(field)) return empty;
    const toRaw = String(toName || '').trim();
    if (!toRaw) return empty;
    // 目标本身若是别名，解析到最终规范名，避免生成 A→B→C 的链。
    const to = this.resolveAlias(field, toRaw);
    const toKey = tagKey(to) || to.toLowerCase();
    const rawFrom = [...new Set((Array.isArray(fromNames) ? fromNames : [fromNames])
      .map(x => String(x ?? '').trim()).filter(Boolean))];
    const src = [];
    for (const f of rawFrom) {
      const name = this.resolveAlias(field, f) || f;
      const key = tagKey(name) || name.toLowerCase();
      if (!key || key === toKey) continue;
      if (!src.some(x => x.key === key)) src.push({ name, key });
    }
    const fromKeys = new Set(src.map(x => x.key));
    let comics = 0, renamed = 0, deduped = 0;
    for (const c of this.data.comics) {
      const arr = c[field];
      if (!Array.isArray(arr) || !arr.length) continue;
      let hit = false, rn = 0;
      const out = [], seen = new Set();
      for (const x of arr) {
        const name = this.resolveAlias(field, x) || String(x ?? '').trim();
        const key = tagKey(name) || name.toLowerCase();
        const isFrom = fromKeys.has(key), isTo = key === toKey;
        if (isFrom || isTo) hit = true;
        // 同 key 异写法（如「（松果）」→「松果」）也算改名处数，方便回执给出准确数量。
        if (isFrom || (isTo && String(x ?? '').trim() !== to)) rn++;
        const val = (isFrom || isTo) ? to : name;
        const vk = (isFrom || isTo) ? toKey : key;
        if (!vk || seen.has(vk)) continue;
        seen.add(vk); out.push(val);
      }
      if (!hit) continue;
      const changed = arr.length !== out.length || arr.some((x, i) => String(x ?? '') !== out[i]);
      if (!changed) continue;
      renamed += rn;
      deduped += Math.max(0, arr.length - out.length);
      c[field] = out;
      comics++;
    }
    // 左栏自建标签 / 快捷入口 / 无效标签库同步
    let shelfChanged = 0;
    const mapName = raw => {
      const s = String(raw ?? '').trim();
      if (!s) return '';
      return fromKeys.has(tagKey(s) || s.toLowerCase()) ? to : s;
    };
    if (field === 'tags' && Array.isArray(this.data.shelfTags)) {
      const out = [], seen = new Set();
      let ch = 0;
      for (const t of this.data.shelfTags) {
        const mapped = mapName(t);
        const k = tagKey(mapped) || mapped.toLowerCase();
        if (!k || seen.has(k)) { ch++; continue; }
        seen.add(k);
        if (mapped !== String(t ?? '').trim()) ch++;
        out.push(mapped);
      }
      if (ch) { this.data.shelfTags = out; shelfChanged = ch; }
    }
    if (Array.isArray(this.data.pinTags)) {
      const out = [], seen = new Set();
      let ch = 0;
      for (const p of this.data.pinTags) {
        if (!p || p.field !== field) { out.push(p); continue; }
        const raw = String(p.tag ?? '').trim();
        const mapped = mapName(raw);
        const k = tagKey(mapped) || mapped.toLowerCase();
        if (!k || seen.has(k)) { ch++; continue; }
        seen.add(k);
        if (mapped !== raw) ch++;
        out.push({ ...p, tag: mapped });
      }
      if (ch) this.data.pinTags = out;
    }
    if (Array.isArray(this.data.ignoredTags)) {
      const before = this.data.ignoredTags.length;
      const fromIgnored = new Set(src.map(s => ignoredKey(s.name)));
      this.data.ignoredTags = this.data.ignoredTags.filter(t => {
        if (!t || t.field !== field) return true;
        return !fromIgnored.has(ignoredKey(t.name));
      });
      if (before !== this.data.ignoredTags.length) shelfChanged++;
    }
    // 登记别名（覆盖旧映射并折叠链）
    let aliasesAdded = 0;
    let aliases = this.tagAliases.slice();
    for (const s of src) {
      const next = [];
      for (const a of aliases) {
        if (!a || a.field !== field) { next.push(a); continue; }
        const ak = tagKey(a.alias) || String(a.alias || '').trim().toLowerCase();
        const ck = tagKey(a.canonical) || String(a.canonical || '').trim().toLowerCase();
        if (ak === s.key || ak === toKey) continue; // 同一别名的旧映射直接覆盖
        if (ck === s.key) { next.push({ ...a, canonical: to }); continue; } // 链折叠到新目标
        next.push(a);
      }
      next.push({ field, alias: s.name, canonical: to, createdAt: nowISO() });
      aliases = next;
      aliasesAdded++;
    }
    // 同字段同别名 key 去重（保留最后写入）
    const dedup = new Map();
    for (const a of aliases) {
      if (!a || !META_FIELDS.includes(a.field)) continue;
      const ak = tagKey(a.alias);
      if (!ak) continue;
      dedup.set(a.field + '|' + ak, a);
    }
    this.data.tagAliases = [...dedup.values()];
    // 合并后旧写法不再存在：清理同字段里涉及 from / to 的等效组（作者以外的字段一般没有等效组）。
    if (Array.isArray(this.data.equivalentTags)) {
      const dropKeys = new Set([...src.map(s => s.key), toKey]);
      const eqBefore = this.data.equivalentTags.length;
      this.data.equivalentTags = this.data.equivalentTags.filter(g => {
        if (!g || g.field !== field || !Array.isArray(g.names)) return true;
        return !g.names.some(n => dropKeys.has(tagKey(n) || String(n || '').trim().toLowerCase()));
      });
      if (this.data.equivalentTags.length !== eqBefore) shelfChanged++;
    }
    return { comics, renamed, deduped, aliases: aliasesAdded, shelfChanged, to };
  }

  /** 兼容旧调用：重命名视为合并到目标名（同样登记别名、按 key 匹配）。 */
  renameTag(field, fromNames, toName) {
    return this.mergeTags(field, fromNames, toName);
  }

  /** 单独登记一条别名（合集批量改名等局部合并用）：覆盖同别名旧映射、折叠链，不全局改作品。 */
  rememberTagAlias(field, alias, canonical) {
    if (!META_FIELDS.includes(field)) return false;
    const a = String(alias || '').trim();
    const c = String(this.resolveAlias(field, canonical) || canonical || '').trim();
    if (!a || !c) return false;
    const ak = tagKey(a), ck = tagKey(c);
    if (!ak || !ck || ak === ck) return false;
    const next = [];
    for (const x of this.tagAliases) {
      if (!x || x.field !== field) { next.push(x); continue; }
      const xk = tagKey(x.alias), xck = tagKey(x.canonical);
      if (xk === ak || xk === ck) continue;
      if (xck === ak) { next.push({ ...x, canonical: c }); continue; }
      next.push(x);
    }
    next.push({ field, alias: a, canonical: c, createdAt: nowISO() });
    this.data.tagAliases = next;
    return true;
  }

  /** 解除一条别名（不恢复已合并的作品数据，只让后续抓取不再把该写法转换）。 */
  removeTagAlias(field, alias) {
    const key = tagKey(alias);
    if (!META_FIELDS.includes(field) || !key) return 0;
    const before = this.tagAliases.length;
    this.data.tagAliases = this.tagAliases.filter(a => !(a.field === field && tagKey(a.alias) === key));
    return before - this.data.tagAliases.length;
  }

  /** 相似标签库：返回疑似重复分组 + 同 key 多种写法信息。 */
  similarTagGroups(field) {
    if (!META_FIELDS.includes(field)) return { field, groups: [], variantGroups: [] };
    const items = this.facets()[field] || [];
    const variantGroups = items
      .filter(t => (t.variants || []).length > 1)
      .map(t => ({ key: t.key, name: t.name, count: t.count, variants: t.variants }));
    const pool = items.map(t => ({ name: t.name, count: t.count, key: t.key || tagKey(t.name) }));
    return { field, groups: findSimilarGroups(pool), variantGroups };
  }

  /**
   * 按一个主标签找相似候选（合并标签页右侧用）：复用 facets，O(n) 只和主标签比较。
   *  - 同 key 的其它写法（如「松果」与「（松果）」）直接列为候选（语义完全相同）；
   *  - 其它 key 用 similarity 判定，带原因（prefix/contains/similar）与分数，按分数、作品数排序。
   * 主标签本身与无效标签不进入结果（facets 已排除无效标签）。
   */
  similarTagsTo(field, seedName) {
    if (!META_FIELDS.includes(field)) return [];
    const raw = String(seedName || '').trim();
    const seed = this.resolveAlias(field, raw) || raw;
    const seedKey = tagKey(seed);
    if (!seedKey) return [];
    const items = this.facets()[field] || [];
    const out = [];
    for (const t of items) {
      if (!t || !t.name) continue;
      const key = t.key || tagKey(t.name);
      if (!key) continue;
      if (key === seedKey) {
        for (const v of (t.variants || [])) {
          if (!v || !v.name || tagKey(v.name) !== seedKey || v.name === seed) continue;
          out.push({ name: v.name, count: Number(v.count) || 0, reason: 'variant', score: 1 });
        }
        continue;
      }
      const s = similarity(seedKey, key);
      if (!s) continue;
      out.push({ name: t.name, count: Number(t.count) || 0, reason: s.reason, score: Number(s.score.toFixed(2)) });
    }
    out.sort((a, b) => b.score - a.score || b.count - a.count || String(a.name).localeCompare(String(b.name)));
    return out;
  }

  upsertComic(comic, opts = {}) {
    const i = this.data.comics.findIndex(c => c.id === comic.id);
    if (i >= 0) { this.data.comics[i] = Object.assign({}, this.data.comics[i], comic); this._idIndex = null; }
    else this.data.comics.push(comic);
    // 批量导入时先只改内存，整批结束由 finalize 阶段统一 save()，避免逐本整库写盘。
    if (!opts.deferred) this.save();
    return this.comic(comic.id);
  }

  get ignoredTags() { return this.data.ignoredTags || []; }

  /** 按字段建立一次 Set 索引；数据版本或清单数组变化时才重建。
   *  用 ignoredKey（严格逐字符同名，仅去首尾空白）而不是 tagKey：
   *  黑名单是「一模一样」的整条标签删除，绝不做任何归一或模糊匹配，否则「ntr?」会封死「NTR」。 */
  ignoredIndex() {
    const arr = this.ignoredTags;
    if (this._ignoredByField && this._ignoredRev === this._rev && this._ignoredArr === arr && this._ignoredLen === arr.length) return this._ignoredByField;
    const byField = new Map();
    for (const t of arr) {
      const key = ignoredKey(t.name);
      if (!META_FIELDS.includes(t.field) || !key) continue;
      if (!byField.has(t.field)) byField.set(t.field, new Set());
      byField.get(t.field).add(key);
    }
    this._ignoredByField = byField;
    this._ignoredRev = this._rev;
    this._ignoredArr = arr;
    this._ignoredLen = arr.length;
    return byField;
  }

  /** 无效标签按字段匹配：同字段内逐字符完全一致（仅去首尾空白），1:1 对应，不做任何归一。 */
  isIgnoredTag(field, name) {
    const key = ignoredKey(name);
    if (!key) return false;
    return !!this.ignoredIndex().get(field)?.has(key);
  }

  /** 找出命中的无效标签条目（错误提示要能告诉用户到底撞了哪一条）。 */
  findIgnoredTag(field, name) {
    const key = ignoredKey(name);
    if (!key) return null;
    return this.ignoredTags.find(t => t && t.field === field && ignoredKey(t.name) === key) || null;
  }

  /** 过滤掉某字段里的无效标签，保留原写法；不修改传入数组。 */
  stripIgnored(field, values) {
    return (Array.isArray(values) ? values : []).filter(v => !this.isIgnoredTag(field, v));
  }

  /**
   * 单部作品过一遍无效标签库：命中就删。是否允许写回由全局 ignoredTags 决定
   * （applyMetadata / 手工添加 / suggestTags 都会查它），不再逐部登记 excludedMeta。
   * 批量重抓时每抓完一部就调一次，代价只和这部作品的字段有关，不必等收尾再全库扫一遍。
   * @returns {number} 实际删掉的条目数
   */
  stripIgnoredFrom(comic) {
    if (!comic) return 0;
    const byField = this.ignoredIndex();
    if (!byField.size) return 0;
    let removed = 0;
    for (const [field, keys] of byField) {
      const arr = comic[field];
      if (!Array.isArray(arr) || !arr.length) continue;
      const keyOf = x => ignoredKey(x);
      const drop = arr.filter(x => keys.has(keyOf(x)));
      if (!drop.length) continue;
      comic[field] = arr.filter(x => !keys.has(keyOf(x)));
      removed += drop.length;
      // 全局无效标签由 ignoredTags 统一拦截（suggestTags / 手工添加 / 每次抓取都查它），
      // 这里不再往每部作品重复登记 excludedMeta。excludedMeta 只保留「这一部手动删过的值」：
      // 旧逻辑给全库每部作品各抄一份全局清单，25 万条、约 4.8MB，是 library.json 膨胀的主因。
    }
    if (byField.has('tags')) {
      const keys = byField.get('tags');
      this.data.shelfTags = (this.data.shelfTags || []).filter(t => !keys.has(ignoredKey(t)));
    }
    return removed;
  }

  /**
   * 把一个标签加入无效标签库，并立刻从全库对应字段里清掉。
   * 匹配规则：同字段内逐字符完全一致（仅去首尾空白），1:1 同名才删；不做任何归一、包含或模糊匹配。
   * 之后自动抓取不会再写回来（由 ignoredTags 拦截，不再逐部登记 excludedMeta）。
   * @returns {{comics:number, removed:number}} 受影响作品数 / 实际删掉的条目数
   */
  purgeIgnoredTag(field, name) {
    if (!META_FIELDS.includes(field)) return { comics: 0, removed: 0 };
    const key = ignoredKey(name);
    if (!key) return { comics: 0, removed: 0 };
    let comics = 0, removed = 0;
    for (const c of this.data.comics) {
      // 不逐部作品登记 excludedMeta：全局清单 ignoredTags 已经保证以后抓不回来，
      // 逐部抄一份只会让数据文件随「作品数 × 无效标签数」膨胀。
      const arr = c[field];
      if (!Array.isArray(arr) || !arr.length) continue;
      const drop = arr.filter(x => ignoredKey(x) === key);
      if (!drop.length) continue;
      c[field] = arr.filter(x => ignoredKey(x) !== key);
      comics++; removed += drop.length;
    }
    // 自建标签栏与左栏快捷入口也不能再留着这个标签（否则点开是个死入口）。
    if (field === 'tags') {
      this.data.shelfTags = (this.data.shelfTags || []).filter(t => ignoredKey(t) !== key);
    }
    this.data.pinTags = (this.data.pinTags || [])
      .filter(x => !(x.field === field && ignoredKey(x.tag) === key));
    return { comics, removed };
  }

  /** 按当前无效标签库把全库重新扫一遍（添加新书库 / 批量抓取后调用，保证不留残渣）。
   *  单次遍历同时处理所有黑名单条目：按字段归组后逐部比对，避免「每条黑名单扫一遍全库」。 */
  purgeIgnoredAll() {
    const byField = this.ignoredIndex();
    if (!byField.size) return { comics: 0, removed: 0 };
    let comics = 0, removed = 0;
    for (const c of this.data.comics) {
      let touched = false;
      for (const [field, keys] of byField) {
        // 只删标签，不再全库登记排除（全局 ignoredTags 已覆盖，逐部登记纯属冗余）。
        const arr = c[field];
        if (Array.isArray(arr) && arr.length) {
          const drop = arr.filter(x => keys.has(ignoredKey(x)));
          if (drop.length) {
            c[field] = arr.filter(x => !keys.has(ignoredKey(x)));
            removed += drop.length; touched = true;
          }
        }
      }
      if (touched) comics++;
    }
    if (byField.has('tags')) {
      const keys = byField.get('tags');
      this.data.shelfTags = (this.data.shelfTags || []).filter(t => !keys.has(ignoredKey(t)));
    }
    // 左栏快捷入口同步清掉：按字段+名称匹配，避免留下点开没作品的死入口。
    this.data.pinTags = (this.data.pinTags || [])
      .filter(x => !(byField.has(x.field) && byField.get(x.field).has(ignoredKey(x.tag))));
    return { comics, removed };
  }

  /* 标签改名/合并已统一到上面的 mergeTags（按规范化 key 匹配、自动登记别名），这里不再保留旧实现。 */

  /**
   * 相关标签推荐（协同过滤）：以本作「其它元字段」的值为线索，在全库找含有相同线索的作品，
   * 把它们在该字段上的值作为候选。命中线索越多的作品贡献权重越高。
   * 例：本作登场人物有 a 而原作为空 → 同样有人物 a 的作品原作多为 b → 推荐 b。
   * 本字段已有的值、无效标签、本作手动删过的值都不再推荐。
   * @returns {Array<{name:string, weight:number, count:number, via:string[]}>}
   */
  suggestTags(comicId, field, limit = 12) {
    const FIELDS = ['tags', 'authors', 'characters', 'works'];
    if (!FIELDS.includes(field)) return [];
    const self = this.comic(comicId);
    if (!self) return [];
    // 线索：其它字段的值（同字段内按规范化 key 去重），保留规范写法用于说明。
    const clues = [];
    for (const f of FIELDS) {
      if (f === field) continue;
      for (const v of (Array.isArray(self[f]) ? self[f] : [])) {
        const label = this.resolveAlias(f, v);
        const key = this.canonicalKey(f, label);
        if (!key) continue;
        if (!clues.some(x => x.field === f && x.key === key)) clues.push({ field: f, key, label });
      }
    }
    if (!clues.length) return [];
    const own = new Set();
    for (const x of (Array.isArray(self[field]) ? self[field] : [])) own.add(this.canonicalKey(field, x));
    for (const x of (self.excludedMeta?.[field] || [])) own.add(this.canonicalKey(field, x));

    const found = new Map();
    for (const o of this.data.comics) {
      if (o === self || o.id === self.id) continue;
      const target = Array.isArray(o[field]) ? o[field] : [];
      if (!target.length) continue;
      const hit = [];
      for (const clue of clues) {
        const arr = Array.isArray(o[clue.field]) ? o[clue.field] : [];
        if (arr.some(x => this.canonicalKey(clue.field, x) === clue.key)) hit.push(clue);
      }
      if (!hit.length) continue;
      const once = new Set();
      for (const v of target) {
        const name = this.resolveAlias(field, v);
        const key = this.canonicalKey(field, name);
        if (!key || own.has(key) || once.has(key)) continue;
        if (this.isIgnoredTag(field, name)) continue;
        once.add(key);
        let e = found.get(key);
        if (!e) { e = { name, weight: 0, count: 0, via: new Set() }; found.set(key, e); }
        e.weight += hit.length;
        e.count += 1;
        for (const h of hit) e.via.add(h.label);
      }
    }
    return [...found.values()]
      .map(e => ({ name: e.name, weight: e.weight, count: e.count, via: [...e.via].slice(0, 3) }))
      .sort((a, b) => b.weight - a.weight || b.count - a.count || String(a.name ?? '').localeCompare(String(b.name ?? '')))
      .slice(0, Math.max(1, Math.min(30, Number(limit) || 12)));
  }

  /**
   * 按输入关键词搜索书库里已经存在的标签（用于添标签弹窗防自创/重复写法）。
   * 只从 facets 的已有标签池里选（已排除无效标签/失联/停用书库），再排除本作已有与已排除项。
   * 匹配：归一化（NFKC 全半角、大小写、首尾/内部空格）后精确 → 前缀 → 包含/反向包含 → 近似编辑距离；
   * 同一匹配层级内按使用作品数排序。返回原文写法，点选后应原样添加。
   */
  searchExistingTags(comicId, field, query, limit = 30) {
    const FIELDS = ['tags', 'authors', 'characters', 'works'];
    if (!FIELDS.includes(field)) return [];
    const self = this.comic(comicId);
    if (!self) return [];
    const rawQ = String(query ?? '').trim();
    if (!rawQ) return [];
    const norm = s => tagKey(s) || String(s ?? '').trim().toLowerCase();
    // 输入本身若是别名（如「扶他」→「扶她」），直接解析到规范 key 命中已有标签。
    const nq = this.canonicalKey(field, rawQ) || norm(rawQ);
    if (!nq) return [];
    const own = new Set();
    const selfView = this.withBundleTags(self);
    for (const v of (Array.isArray(selfView[field]) ? selfView[field] : [])) {
      const k = this.canonicalKey(field, v); if (k) own.add(k);
    }
    for (const x of (self.excludedMeta?.[field] || [])) own.add(this.canonicalKey(field, x));
    const editDist = (a, b) => {
      const m = a.length, n = b.length;
      if (!m) return n; if (!n) return m;
      if (Math.abs(m - n) > 3) return 99;
      let prev = Array.from({ length: n + 1 }, (_, j) => j);
      for (let i = 1; i <= m; i++) {
        const cur = [i];
        let rowMin = i;
        for (let j = 1; j <= n; j++) {
          const cost = a[i - 1] === b[j - 1] ? 0 : 1;
          const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
          cur.push(v); if (v < rowMin) rowMin = v;
        }
        if (rowMin > 3) return 99;
        prev = cur;
      }
      return prev[n];
    };
    const pool = (this.facets()[field] || []);
    const best = new Map(); // normKey -> chosen { name, count, score }
    for (const t of pool) {
      const name = String(t.name || '').trim();
      const key = t.key || norm(name);
      if (!name || !key || own.has(key)) continue;
      let score = 0, tier = 0;
      if (key === nq) { score = 1000; tier = 5; }
      else if (key.startsWith(nq)) { score = 800; tier = 4; }
      else if (nq.startsWith(key) && key.length >= 2) { score = 720; tier = 3; }
      else if (key.includes(nq)) { score = 600; tier = 2; }
      else if (nq.includes(key) && key.length >= 2) { score = 520; tier = 1; }
      else if (nq.length >= 2) {
        const maxLen = Math.max(nq.length, key.length);
        const dist = editDist(nq, key);
        const allow = maxLen <= 3 ? 1 : maxLen <= 6 ? 2 : 3;
        if (dist <= allow) { score = 300 - dist * 50; tier = -1; }
      }
      if (!score) continue;
      const count = Number(t.count) || 0;
      const item = { name, count, score };
      const prev = best.get(key);
      let better = !prev;
      if (prev) {
        if (item.score !== prev.score) better = item.score > prev.score;
        else {
          const aExact = item.name === rawQ ? 1 : 0, pExact = prev.name === rawQ ? 1 : 0;
          better = aExact !== pExact ? aExact > pExact : count > prev.count;
        }
      }
      if (better) best.set(key, item);
    }
    return [...best.values()]
      .sort((a, b) => b.score - a.score || b.count - a.count || String(a.name).localeCompare(String(b.name)))
      .slice(0, Math.max(1, Math.min(60, Number(limit) || 30)))
      .map(e => ({ name: e.name, weight: e.score, count: e.count, via: [] }));
  }

  /** 从无效标签库移除一条（只解除限制）；顺带清掉旧版残留的同名 excludedMeta 登记，下次抓取才能重新写回。 */
  releaseIgnoredTag(field, name) {
    const key = ignoredKey(name);
    const before = this.ignoredTags.length;
    this.data.ignoredTags = this.ignoredTags.filter(t => !(t.field === field && ignoredKey(t.name) === key));
    if (!META_FIELDS.includes(field) || !key) return before !== this.ignoredTags.length;
    for (const c of this.data.comics) {
      const ex = c.excludedMeta?.[field];
      if (!Array.isArray(ex) || !ex.length) continue;
      const next = ex.filter(x => ignoredKey(x) !== key);
      if (next.length === ex.length) continue;
      if (next.length) c.excludedMeta[field] = next;
      else {
        delete c.excludedMeta[field];
        if (!Object.keys(c.excludedMeta).length) delete c.excludedMeta;
      }
    }
    return before !== this.ignoredTags.length;
  }

  /** 删除合集/作品后的自愈：
   *  1) 被删的若是合集本身，先释放它的全部成员（清 inBundleId），否则成员会留下
   *     一个指向不存在合集的 inBundleId，从书库/首页/统计里永久消失。
   *  2) 被删的若是普通作品，从所属合集的分册清单里摘掉，避免留下失效分册；
   *     只剩 0/1 部时合集失去意义，自动解散并把剩余那部放回书库。 */
  detachBundleMembers(ids) {
    const set = new Set(ids.map(String));
    let changed = false;
    // 1) 删除合集本身：先解放其成员。
    for (const c of this.data.comics) {
      if (!c.isBundle || !set.has(String(c.id))) continue;
      if (detachByIds(this, c.bundleIds, c.id)) changed = true;
    }
    // 2) 删除普通作品：从各合集分册里摘掉。
    for (const c of this.data.comics) {
      if (!c.isBundle || !Array.isArray(c.bundleIds)) continue;
      const next = c.bundleIds.filter(id => !set.has(id));
      if (next.length === c.bundleIds.length) continue;
      c.bundleIds = next;
      changed = true;
      // 只剩 0/1 部时合集失去意义，直接解散，剩余那部也回到书库。
      if (next.length < 2) {
        detachByIds(this, next, c.id);
        this.data.comics = this.data.comics.filter(x => x.id !== c.id);
      }
    }
    return changed;
  }

  removeComic(id) {
    const before = this.data.comics.length;
    const detached = this.detachBundleMembers([id]);
    this.data.comics = this.data.comics.filter(c => c.id !== id);
    if (this.data.comics.length !== before || detached) this.save();
    return before - this.data.comics.length;
  }

  removeComics(ids) {
    const set = new Set(ids.map(String));
    const detached = this.detachBundleMembers(ids);
    const before = this.data.comics.length;
    this.data.comics = this.data.comics.filter(c => !set.has(c.id));
    const removed = before - this.data.comics.length;
    if (removed || detached) this.save();
    return removed;
  }

  addFolder(p, opts = {}) {
    if (!this.data.folders.some(f => f.path.toLowerCase() === p.toLowerCase())) {
      this.data.folders.push({ path: p, addedAt: nowISO(), enabled: true });
      if (!opts.deferred) this.save();
    }
  }

  /**
   * 书库是否参与展示。enabled 缺省视为 true（兼容旧数据，不重写 library.json）。
   * 停用的书库只从「显示层」屏蔽，作品记录、标签、评分一概保留，随时可重新启用。
   */
  isFolderEnabled(f) {
    return !f || f.enabled !== false;
  }

  /** 作品是否落在某个已停用的书库下（Windows 大小写不敏感，兼容 / 与 \）。 */
  comicInDisabledFolder(c) {
    const disabled = this.data.folders.filter(f => f.enabled === false);
    if (!disabled.length) return false;
    const p = String(c.folderRoot || path.dirname(c.path || '') || '').toLowerCase();
    const cp = String(c.path || '').toLowerCase();
    return disabled.some(f => {
      const r = String(f.path || '').toLowerCase();
      if (!r) return false;
      const hit = x => x === r || x.startsWith(r + path.sep) || x.startsWith(r + '/');
      return hit(p) || hit(cp);
    });
  }

  /** 启用 / 停用书库。检视库等由程序管理的库不允许停用。 */
  setFolderEnabled(p, enabled) {
    const f = this.folderByPath(p);
    if (!f) throw new Error('书库不存在');
    if (f.isDuplicates || f.isFailed) throw new Error('该库由程序管理，不能停用');
    f.enabled = enabled === false ? false : true;
    this.save(); // _rev++ → visible/query/facets/stats/boot 缓存一并失效
    return f;
  }

  /**
   * 按前端给出的完整路径顺序重排书库（左侧导航拖拽排序用）。
   * 必须是「当前书库集合的完整排列」：数量一致、无重复、不缺项，否则拒绝，
   * 避免前端漏传导致书库被误删。顺序即 data.folders 数组顺序。
   */
  reorderFolders(paths) {
    const norm = p => String(p || '').toLowerCase();
    const cur = this.data.folders;
    const wanted = (paths || []).map(norm);
    const current = cur.map(f => norm(f.path));
    if (wanted.length !== current.length || new Set(wanted).size !== current.length) return false;
    if (current.some(p => !wanted.includes(p))) return false;
    const byPath = new Map(cur.map(f => [norm(f.path), f]));
    this.data.folders = wanted.map(p => byPath.get(p));
    this.save();
    return true;
  }

  /** 按路径取书库条目（Windows 大小写不敏感）。 */
  folderByPath(p) {
    const key = String(p || '').toLowerCase();
    return this.data.folders.find(f => f.path.toLowerCase() === key) || null;
  }

  /**
   * 按前端给出的完整「路径 + 层级」列表重排/升级书库导航。
   * 层级：1 = 左侧一级导航项，2 = 「本地库」下的二级项（默认）。
   * 必须覆盖当前全部书库且不重复，避免前端漏传导致书库丢失。
   */
  setFolderTree(items) {
    const norm = p => String(p || '').toLowerCase();
    const cur = this.data.folders;
    if (!Array.isArray(items) || items.length !== cur.length) return false;
    const paths = items.map(x => norm(x && x.path));
    if (new Set(paths).size !== cur.length) return false;
    if (cur.some(f => !paths.includes(norm(f.path)))) return false;
    if (items.some(x => ![1, 2].includes(Number(x && x.level)))) return false;
    const byPath = new Map(cur.map(f => [norm(f.path), f]));
    this.data.folders = items.map(x => {
      const f = byPath.get(norm(x.path));
      f.level = Number(x.level) === 1 ? 1 : 2;
      return f;
    });
    this.save();
    return true;
  }

  /** 只改导航层级，不改顺序。 */
  setFolderLevel(p, level) {
    const f = this.folderByPath(p);
    if (!f) throw new Error('书库不存在');
    f.level = Number(level) === 1 ? 1 : 2;
    this.save();
    return f;
  }

  /**
   * 重命名书库在软件里的显示名：只改内存数据里的 name 字段，
   * 绝不动磁盘文件夹真实名称、也不改任何作品路径。
   */
  renameFolderDisplay(p, name) {
    const f = this.folderByPath(p);
    if (!f) throw new Error('书库不存在');
    const n = String(name || '').trim();
    if (!n) throw new Error('显示名称不能为空');
    if (n.length > 40) throw new Error('显示名称不能超过 40 个字符');
    f.name = n;
    this.save();
    return f;
  }

  /**
   * 书库文件夹被整体移动到别处后，批量更新书库根路径与所有作品里指向它的路径。
   * 只在磁盘移动成功后调用；章节是 {name,start,count} 结构，不含路径，无需处理。
   */
  relocateFolder(oldPath, newPath) {
    const f = this.folderByPath(oldPath);
    if (!f) throw new Error('书库不存在');
    const oldKey = String(oldPath).toLowerCase();
    const rep = p => {
      if (!p || typeof p !== 'string') return p;
      const k = p.toLowerCase();
      if (k === oldKey) return newPath;
      if (k.startsWith(oldKey + '\\') || k.startsWith(oldKey + '/')) return newPath + p.slice(oldPath.length);
      return p;
    };
    f.path = newPath;
    let comics = 0;
    for (const c of this.data.comics) {
      let hit = false;
      for (const key of ['path', 'folderPath', 'cover', 'folderRoot', 'originalPath', 'recycledPath']) {
        if (!c[key]) continue;
        const next = rep(c[key]);
        if (next !== c[key]) hit = true;
        c[key] = next;
      }
      if (hit) comics++;
    }
    this.save();
    return { folder: f, comics };
  }

  collection(id) { return this.data.collections.find(c => c.id === id); }
  addCollection(name) {
    const n = String(name || '').trim();
    if (!n) throw new Error('收藏夹名称不能为空');
    if (this.data.collections.some(c => c.name.toLowerCase() === n.toLowerCase())) throw new Error('已存在同名收藏夹');
    const c = { id: idFrom('collection:' + n + ':' + nowISO() + Math.random()), name: n, createdAt: nowISO() };
    this.data.collections.push(c);
    this.save();
    return c;
  }
  renameCollection(id, name) {
    const c = this.collection(id);
    if (!c || c.builtin) throw new Error('该收藏夹不能重命名');
    const n = String(name || '').trim();
    if (!n) throw new Error('收藏夹名称不能为空');
    if (this.data.collections.some(x => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) throw new Error('已存在同名收藏夹');
    c.name = n; this.save(); return c;
  }
  /** 删除自建收藏夹：其中的收藏作品移回默认收藏夹。 */
  removeCollection(id) {
    const c = this.collection(id);
    if (!c || c.builtin) throw new Error('默认收藏夹不能删除');
    let movedBack = 0;
    for (const x of this.data.comics) if (x.favorite && x.collectionId === id) { x.collectionId = 'default'; movedBack++; }
    this.data.collections = this.data.collections.filter(x => x.id !== id);
    this.save();
    return movedBack;
  }
  /**
   * 按前端给出的完整 id 顺序重排收藏夹（左侧导航收藏夹拖拽排序用）。
   * 必须是当前收藏夹集合的完整排列：数量一致、无重复、不缺项，否则拒绝，
   * 避免前端漏传导致收藏夹丢失。顺序即 data.collections 数组顺序。
   */
  setCollectionOrder(ids) {
    const cur = this.data.collections || [];
    const wanted = (Array.isArray(ids) ? ids : []).map(x => String(x || ''));
    if (wanted.length !== cur.length || new Set(wanted).size !== cur.length) return false;
    const byId = new Map(cur.map(c => [c.id, c]));
    if (wanted.some(id => !byId.has(id))) return false;
    this.data.collections = wanted.map(id => byId.get(id));
    this.save();
    return true;
  }

  addShelfTag(tag) {
    if (this.isIgnoredTag('tags', tag)) return;
    if (!this.data.shelfTags.some(t => t.toLowerCase() === tag.toLowerCase())) {
      this.data.shelfTags.push(tag);
      this.save();
    }
  }

  removeShelfTag(tag) {
    this.data.shelfTags = this.data.shelfTags.filter(t => t.toLowerCase() !== tag.toLowerCase());
    this.save();
  }

  /** 左栏「我的标签」拖动排序：只接受字符串键并去重，不要求与当前标签完全一致（新增/删除的键自然忽略）。 */
  setTagOrder(order) {
    if (!Array.isArray(order)) return false;
    const clean = [...new Set(order.map(x => String(x || '').trim()).filter(Boolean))];
    this.data.tagOrder = clean;
    this.save();
    return true;
  }

  /** 左栏快捷标签：同一 tag+field 只留一条（不同字段可同名，如「作者A」与「标签A」）。 */
  addPinTag(tag, field) {
    const t = String(tag || '').trim();
    if (!t || !META_FIELDS.includes(field)) return false;
    if (this.isIgnoredTag(field, t)) return false;
    if ((this.data.pinTags || []).some(x => x.field === field && String(x.tag).toLowerCase() === t.toLowerCase())) return false;
    this.data.pinTags = [...(this.data.pinTags || []), { tag: t, field }];
    this.save();
    return true;
  }

  removePinTag(tag, field) {
    this.data.pinTags = (this.data.pinTags || [])
      .filter(x => !(x.field === field && String(x.tag).toLowerCase() === String(tag || '').toLowerCase()));
    this.save();
  }

  /** 四类元数据的去重视图（按版本号缓存）：分类标签 / 作者 / 登场人物 / 原作。
   *  按规范化 key 聚合：NTR/ntr、（松果）/松果 视为同一个标签，计数合并；
   *  名称取该组使用最多的写法；variants 保留组内所有写法及各自计数（相似标签库展示/统一写法用）。
   *  无效标签在任何字段都不进入候选。 */
  facets() {
    if (this._facetsCache && this._facetsRev === this._rev) return this._facetsCache;
    const buckets = { tags: new Map(), authors: new Map(), characters: new Map(), works: new Map() };
    for (const c of this.data.comics) {
      if (c.lost || c.inBundleId || c.inFailed) continue; // 失联/合集成员/失败件不计入标签云
      if (this.comicInDisabledFolder(c)) continue; // 已停用书库的作品不计入标签云
      // 合集的标签是成员并集，标签云与筛选要按继承后的结果计数。
      const cc = this.withBundleTags(c);
      for (const field of Object.keys(buckets)) {
        const map = buckets[field];
        const seen = new Set(); // 同一部作品内重复/变体只计一次
        for (const v of cc[field] || []) {
          const name = String(this.resolveAlias(field, v) ?? '').trim();
          if (!name || this.isIgnoredTag(field, name)) continue;
          const key = tagKey(name) || name.toLowerCase();
          if (!key || seen.has(key)) continue;
          seen.add(key);
          let g = map.get(key);
          if (!g) { g = { count: 0, variants: new Map() }; map.set(key, g); }
          g.count++;
          g.variants.set(name, (g.variants.get(name) || 0) + 1);
        }
      }
    }
    // 同 key 多种写法并列为同一展示名时：计数相同优先选不带首尾括号/标点、写法更短的那个
    // （如「松果」优于「（松果）」），避免标签云与下拉框显示一个带括号的怪名字。
    const edgeSym = n => (/^[\p{P}\p{S}\s]/u.test(n) || /[\p{P}\p{S}\s]$/u.test(n)) ? 1 : 0;
    const finalize = map => [...map.entries()]
      .map(([key, g]) => {
        const variants = [...g.variants.entries()]
          .map(([name, count]) => ({ name, count }))
          .sort((a, b) => b.count - a.count || edgeSym(a.name) - edgeSym(b.name)
            || String(a.name).length - String(b.name).length || String(a.name).localeCompare(String(b.name)));
        return { name: variants[0].name, count: g.count, key, variants };
      })
      .sort((a, b) => b.count - a.count || String(a.name ?? '').localeCompare(String(b.name ?? '')));
    this._facetsCache = {
      tags: finalize(buckets.tags), authors: finalize(buckets.authors),
      characters: finalize(buckets.characters), works: finalize(buckets.works)
    };
    this._facetsRev = this._rev;
    return this._facetsCache;
  }

  /** 统计聚合：多次 reduce/filter 合并为一次遍历，按版本号缓存。recycleCount 由调用层实时覆盖。 */
  stats(deleteDir) {
    if (this._statsCache && this._statsRev === this._rev) return this._statsCache;
    let comics = 0, pages = 0, favorites = 0, lost = 0, reviews = 0;
    for (const c of this.data.comics) {
      if (this.comicInDisabledFolder(c)) continue; // 已停用书库的作品完全屏蔽，不计入任何统计
      // 失联作品已从磁盘消失且默认隐藏：只单独计入 lost，绝不进入作品数/页数/收藏等统计。
      // 有 recycledPath 的是真回收站条目，不算失联（回收站数量由 listRecycle 单独提供）。
      if (c.lost) { if (!c.recycledPath) lost++; continue; }
      if (c.inBundleId) continue; // 合集成员已整合成一部，不重复计入作品/页数/收藏
      if (c.inFailed) continue;   // 抓取失败件只挂在失败栏，不算书库里的可见作品
      comics++;
      pages += c.pageCount || 0;
      if (c.favorite) favorites++;
      reviews += (c.reviews || []).length;
    }
    let missingFolders = 0;
    for (const f of this.data.folders) if (!fs.existsSync(f.path)) missingFolders++;
    this._statsCache = {
      comics, pages, favorites, lost, missingFolders,
      bookmarks: this.data.bookmarks.length, deleteDir, reviews
    };
    this._statsRev = this._rev;
    return this._statsCache;
  }
}

module.exports = new Store();
