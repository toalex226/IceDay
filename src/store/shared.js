'use strict';
/** Store 共享常量、默认数据结构与原子落盘辅助函数。 */
const fs = require('fs');
const path = require('path');
const { nowISO, APP_ROOT } = require('../util'); const { encodeLibraryForDisk } = require('../path-ref');
const { DEFAULT_HABIT_ID } = require('../habits');

const DATA_DIR = path.join(APP_ROOT, 'data');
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
  return { lib: encodeLibraryForDisk(lib), user };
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
    readerPageQuality: 'auto', autoBackup: true },
  createdAt: nowISO()
});

module.exports = {
  DATA_DIR, DATA_FILE, USER_FILE, BACKUP_KEEP, REVIEW_SHOW_MAX,
  USER_TOP_KEYS, USER_COMIC_KEYS, META_FIELDS, DEFAULT,
  writeDurableSync, verifyJsonFile, renameWithRetry, splitForDisk
};
