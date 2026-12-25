/* IceDay 前端 · appearance.js
 * 窗口档位、每行列数、导航模式、两区背景（内容区/导航栏）应用、分页与首页数量、背景上传保存。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* 窗口大小只分大窗口 / 小窗口两档：
 * 大窗口 8 本/行、8 行/页（64 部）；小窗口 4 本/行、8 行/页（32 部）。
 * 列数变少 → 卡片变宽 → 封面与 cqw 控件等比放大，用「减少数量」换取单个作品的展示面积。 */
const WINDOW_PRESETS = {
  large: { label: '大窗口', perRow: 8, rows: 8 },
  small: { label: '小窗口', perRow: 4, rows: 8 }
};
/** 档位由真实窗口尺寸自动判定，不再由设置页选择：
 *  点标题栏右上角的最大化 / 还原按钮后，视口几乎占满可用屏幕即大窗口，否则小窗口。
 *  用相对屏幕的比例而不是固定像素，才能适配 1366×768 到 4K 等不同显示器与系统缩放。 */
function autoWindowKey() {
  const s = window.screen || {};
  const sw = s.availWidth || s.width || 0, sh = s.availHeight || s.height || 0;
  const iw = window.innerWidth || 0, ih = window.innerHeight || 0;
  if (!sw || !sh) return 'large';
  return (iw >= sw * 0.9 && ih >= sh * 0.85) ? 'large' : 'small';
}
function windowSize() { return autoWindowKey(); }
function windowPreset() { return WINDOW_PRESETS[windowSize()]; }
/** 后端 /api/home 的每行容量也读同一档位，窗口变化时把真实档位同步过去（内部字段，无 UI）。 */
async function pushWindowKey(key) {
  await api('/api/settings', { method: 'POST', body: { windowSize: key } });
  if (state.boot?.settings) {
    state.boot.settings.windowSize = key;
    state.boot.settings.perRow = WINDOW_PRESETS[key].perRow;
  }
}
/** 列数完全由窗口档位派生，写进 --cols 供 .grid 与 cqw 控件等比缩放。 */
function applyPerRow() { document.documentElement.style.setProperty('--cols', pageCols()); }
/** 上一次实际渲染首页数据时用的档位；窗口变化后据此判断要不要重绘，而不是看后端设置。 */
let renderedWindowKey = null;
/** 档位 class 只微调内容区间距；列数与每页数量由 --cols / pageCapacity 负责。 */
function applyDisplayPreset() {
  document.body.classList.remove('win-large', 'win-small');
  document.body.classList.add('win-' + windowSize());
}
/* 左侧导航栏三种模式：
 * fixed=常驻式（始终展开、不显示三条杠）；
 * collapsible=收纳式（宽度 0，点三条杠展开并挤压右侧主区域，再点收起）；
 * hover=悬停式（宽度 0，鼠标移入左缘自动展开、移出侧栏自动收起，无需点击）。
 * collapsible / hover 都靠 width 0↔224 的收纳布局，共用 body.nav-collapsible 样式；
 * hover 额外挂 body.nav-hover 以驱动悬停展开并隐藏三条杠。展开状态统一记在 body.nav-open。 */
function navMode() {
  const m = state.boot?.settings?.navMode;
  return m === 'collapsible' || m === 'hover' ? m : 'fixed';
}
/* 开合过渡延后到首帧稳定后启用：导航模式由异步 bootstrap 应用，若立即带过渡，启动时侧栏会从 256px 收到 0 闪一下。
   双重 requestAnimationFrame 确保浏览器已用「无过渡」状态完成一次布局，再加 body.nav-ready（只加一次）；无 rAF 时退回定时器。 */
let navReadyArmed = false;
function armNavReady() {
  if (navReadyArmed) return;
  navReadyArmed = true;
  const body = document.body;
  const next = typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame
    : (fn) => setTimeout(fn, 16);
  next(() => next(() => body.classList.add('nav-ready')));
}
function applyNavMode() {
  const mode = navMode(), side = $('.sidebar');
  const stowed = mode === 'collapsible' || mode === 'hover';
  document.body.classList.toggle('nav-fixed', mode === 'fixed');
  document.body.classList.toggle('nav-collapsible', stowed);
  document.body.classList.toggle('nav-hover', mode === 'hover');
  document.body.classList.remove('nav-open');
  if (side) side.classList.remove('collapsed', 'nav-open');
  armNavReady();
}
function toggleNavOpen(force) {
  if (navMode() === 'fixed') return;
  const open = force === undefined ? !document.body.classList.contains('nav-open') : !!force;
  document.body.classList.toggle('nav-open', open);
  $('.sidebar')?.classList.toggle('nav-open', open);
}
/* 背景分成内容区 / 左栏：两套设置独立生效，互不覆盖。 */
const BG_AREAS_UI = {
  content: { area: 'content', title: '内容区', tip: '作品列表和详情页所在的主区域',
    mode: 'appBgMode', color: 'appBgColor', image: 'appBgImage', fit: 'appBgFit', pos: 'appBgPos',
    edge: 'appBgEdge', edgeColor: 'appBgEdgeColor', edgeBlur: 'appBgEdgeBlur',
    panel: '--bg', imageVar: '--app-bg-image', sizeVar: '--app-bg-size', repeatVar: '--app-bg-repeat', posVar: '--app-bg-pos',
    layerVar: '--app-bg-layer', filterVar: '--app-bg-filter',
    overlayVar: '--content-overlay', ink: '--content-ink', muted: '--content-muted', fallback: '#f4f6fa', inkDefault: '#1f2937', mutedDefault: '#5b6b82' },
  nav: { area: 'nav', title: '左侧导航栏', tip: '书库列表与标签快捷入口所在区域',
    mode: 'navBgMode', color: 'navBgColor', image: 'navBgImage', fit: 'navBgFit', pos: 'navBgPos',
    edge: 'navBgEdge', edgeColor: 'navBgEdgeColor', edgeBlur: 'navBgEdgeBlur',
    panel: '--side', imageVar: '--nav-bg-image', sizeVar: '--nav-bg-size', repeatVar: '--nav-bg-repeat', posVar: '--nav-bg-pos',
    layerVar: '--nav-bg-layer', filterVar: '--nav-bg-filter',
    overlayVar: '--nav-overlay', ink: '--nav-ink', muted: '--nav-muted', fallback: '#edf0f6', inkDefault: '#2b3547', mutedDefault: '#5c6b82' }
};
/* 背景图适配方式：cover 填充裁切不变形 / contain 完整显示留边 / fill 拉伸铺满 / tile 原图平铺。 */
const BG_FITS = [['cover', '填充裁切'], ['contain', '完整显示'], ['fill', '拉伸铺满'], ['tile', '平铺']];
const BG_POSITIONS = [['center', '居中'], ['top', '顶部'], ['bottom', '底部'], ['left', '左侧'], ['right', '右侧']];
const BG_FIT_VALUES = new Set(BG_FITS.map(x => x[0]));
const BG_POS_VALUES = new Set(BG_POSITIONS.map(x => x[0]));
/* 完整显示时留边过渡方式：模糊延展（同一张图放大模糊铺满）/ 纯色填充（自定义过渡色）。 */
const BG_EDGES = [['blur', '模糊延展'], ['color', '纯色填充']];
const BG_EDGE_VALUES = new Set(BG_EDGES.map(x => x[0]));
const BG_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp', 'image/avif'];
function bgFitCss(fit) {
  if (fit === 'contain') return { size: 'contain', repeat: 'no-repeat' };
  if (fit === 'fill') return { size: '100% 100%', repeat: 'no-repeat' };
  if (fit === 'tile') return { size: 'auto', repeat: 'repeat' };
  return { size: 'cover', repeat: 'no-repeat' };
}
function bgPosCss(pos) {
  return ({ top: 'center top', bottom: 'center bottom', left: 'left center', right: 'right center' })[pos] || 'center center';
}
/** 校验并归一化某区域的适配方式 / 对齐位置，非法或缺失时回退默认值。 */
function bgFitOf(s, cfg) { return BG_FIT_VALUES.has(s?.[cfg.fit]) ? s[cfg.fit] : 'cover'; }
function bgPosOf(s, cfg) { return BG_POS_VALUES.has(s?.[cfg.pos]) ? s[cfg.pos] : 'center'; }
function bgEdgeOf(s, cfg) { return BG_EDGE_VALUES.has(s?.[cfg.edge]) ? s[cfg.edge] : 'blur'; }
function bgEdgeColorOf(s, cfg) {
  const c = String(s?.[cfg.edgeColor] || '');
  return /^#[0-9a-f]{6}$/i.test(c) ? c : '#1f2937';
}
function bgEdgeBlurOf(s, cfg) {
  const n = Number(s?.[cfg.edgeBlur]);
  return Number.isFinite(n) ? Math.max(0, Math.min(120, Math.round(n))) : 48;
}
/** 当前是否处于「完整显示 + 模糊延展」：只有这种组合才需要额外的模糊底图层。 */
function bgLayerActive(s, cfg) {
  return !!bgImageUrl(s, cfg) && bgFitOf(s, cfg) === 'contain' && bgEdgeOf(s, cfg) === 'blur';
}
/** 当前区域背景图片地址（同一张图不重复拉取，换图/清除后刷新版本号强制重取）；没有图片时返回空串。 */
let bgImageStamp = Date.now();
function bgImageUrl(s, cfg) {
  if (s?.[cfg.mode] !== 'image' || !s?.[cfg.image]) return '';
  return `/api/settings/bg-image?area=${encodeURIComponent(cfg.area)}&v=${encodeURIComponent(s[cfg.image])}&ts=${bgImageStamp}`;
}
function bgTextInk(color) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(color || ''));
  if (!m) return ['#1f2937', '#5b6b82'];
  const n = parseInt(m[1], 16);
  const lum = [n >> 16, (n >> 8) & 255, n & 255]
    .map(v => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); })
    .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  return lum < 0.42 ? ['#f8fafc', '#cbd5e1'] : ['#1f2937', '#5b6b82'];
}
/** 导航栏文字颜色设置：'' = 跟随背景自动；否则是 #RRGGBB。 */
function navTextColorVal() {
  const c = String(state.boot?.settings?.navTextColor || '').toLowerCase();
  return /^#[0-9a-f]{6}$/.test(c) ? c : '';
}
/** 由主文字色派生略淡的次级色（图标 / 次要文字），深底浅字与浅底深字都自然。 */
function navInkPair(hex) {
  const n = parseInt(hex.slice(1), 16);
  const rgb = [n >> 16, (n >> 8) & 255, n & 255];
  const lum = rgb.reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const target = lum < 128 ? 255 : 0; // 深色字往白靠，浅色字往黑靠
  return [hex, '#' + rgb.map(v => Math.round(v + (target - v) * 0.28).toString(16).padStart(2, '0')).join('')];
}
/** 区域文字色默认按背景明暗自动；左栏允许用户在「个性化设置 · 导航栏文字」里指定固定颜色。 */
function areaInk(cfg, s, ink, muted) {
  if (cfg.area === 'nav') {
    const c = String(s?.navTextColor || '').toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(c)) return navInkPair(c);
  }
  return [ink, muted];
}
function applyOneBackground(root, cfg, s) {
  const mode = s[cfg.mode] || 'default';
  const set = (name, value) => root.style.setProperty(name, value);
  const url = bgImageUrl(s, cfg);
  if (url) {
    const fit = bgFitOf(s, cfg), pos = bgPosOf(s, cfg);
    const { size, repeat } = bgFitCss(fit);
    const contain = fit === 'contain';
    const edge = contain ? bgEdgeOf(s, cfg) : 'blur';
    const blurEdge = contain && edge === 'blur';
    // 完整显示时留边底色：模糊延展垫深色底，纯色填充用自定义过渡色（不再一律死黑）。
    set(cfg.panel, contain && edge === 'color' ? bgEdgeColorOf(s, cfg) : '#1f2937');
    set(cfg.imageVar, `url("${url}")`);
    set(cfg.sizeVar, size); set(cfg.repeatVar, repeat); set(cfg.posVar, bgPosCss(pos));
    set(cfg.layerVar, blurEdge ? `url("${url}")` : 'none');
    // 只有真正需要模糊延展时才写 filter；否则留 none，避免 blur(0px) 也让全屏伪元素升级成合成层拖慢滚动。
    const blurPx = blurEdge ? bgEdgeBlurOf(s, cfg) : 0;
    set(cfg.filterVar, blurPx > 0 ? `blur(${blurPx}px)` : 'none');
    // 模糊延展自带柔和底色，压暗一点即可；纯色填充压得更轻，避免过渡色被压成死黑。
    set(cfg.overlayVar, blurEdge ? 'rgba(15,23,42,.34)' : contain ? 'rgba(15,23,42,.22)' : 'rgba(15,23,42,.58)');
    const [ink, muted] = areaInk(cfg, s, '#f8fafc', '#cbd5e1');
    set(cfg.ink, ink); set(cfg.muted, muted);
    return;
  }
  const savedColor = String(s[cfg.color] || '');
  const color = mode === 'color' && /^#[0-9a-f]{6}$/i.test(savedColor) ? savedColor : cfg.fallback;
  const [ink, muted] = areaInk(cfg, s, ...(mode === 'color' ? bgTextInk(color) : [cfg.inkDefault, cfg.mutedDefault]));
  set(cfg.panel, color);
  set(cfg.imageVar, 'none');
  set(cfg.sizeVar, 'cover'); set(cfg.repeatVar, 'no-repeat'); set(cfg.posVar, 'center center');
  set(cfg.layerVar, 'none'); set(cfg.filterVar, 'none');
  set(cfg.overlayVar, 'transparent');
  set(cfg.ink, ink); set(cfg.muted, muted);
}
function applyAppBackground() {
  const s = state.boot?.settings || {};
  const root = document.documentElement;
  for (const cfg of Object.values(BG_AREAS_UI)) applyOneBackground(root, cfg, s);
}
/* ---------------- 列表分页 ---------------- */
/** 所有列表视图都有页数功能：网格走后端分页，书签 / 回收站前端按同容量切片。 */
const PAGED_VIEWS = ['library', 'favorites', 'collection', 'folder', 'tag', 'search', 'bookmarks', 'recycle', 'failed', 'history'];
function pagedView() { return PAGED_VIEWS.includes(state.view); }
/** 前端切片视图的页数计算与页码钳制。 */
function setListPage(total, capOverride = 0) {
  const cap = capOverride > 0 ? capOverride : pageCapacity();
  state.pages = Math.max(1, Math.ceil(total / cap));
  state.page = Math.max(1, Math.min(state.page || 1, state.pages));
}
function pageCols() { return windowPreset().perRow; }
/** 阅读历史固定每页 64 本（3 页共 192 本），不随窗口档位变化（大窗 8 列×8 行，小窗 4 列×16 行）。 */
const HISTORY_PAGE_SIZE = 64;
/** 每页行数由窗口档位决定，保证每页都是整行。 */
function pageRows() { if (state.view === 'history') return Math.max(1, Math.ceil(HISTORY_PAGE_SIZE / pageCols())); return windowPreset().rows; }
function pageCapacity() { if (state.view === 'history') return HISTORY_PAGE_SIZE; const cols = pageCols(); return cols * pageRows(cols); }
/** 分页栏固定格式并居中：上一页 → 第 x / y 页 → 跳转 → 下一页。 */
function pager() {
  if (!pagedView()) return '';
  const p = state.page, n = Math.max(1, state.pages || 1);
  const btn = (v, label, disabled = false) =>
    `<button class="page-btn arrow" data-gotopage="${v}" ${disabled ? 'disabled' : ''}>${label}</button>`;
  return `<div class="pager">${btn(p - 1, '‹ 上一页', p <= 1)}` +
    `<span class="pager-jump">第 <input id="pageJump" class="page-jump" type="number" min="1" max="${n}" value="${p}" aria-label="页码，输入后回车或点击跳转"> / ${n} 页</span>` +
    `<button class="page-btn jump" id="pageJumpBtn">跳转</button>` +
    `${btn(p + 1, '下一页 ›', p >= n)}</div>`;
}
/** 输入页码跳转：空值/非数字保持当前页，超界自动钳制到合法页。 */
function jumpToPage(raw) {
  const s = String(raw ?? '').trim();
  const el = $('#pageJump');
  if (!/^\d+$/.test(s)) { if (el) el.value = state.page; return; }
  const p = Math.max(1, Math.min(Number(s) || 1, state.pages || 1));
  if (el && p === state.page) el.value = p; // 同页或钳制后回填，避免输入框留下非法值
  gotoPage(Number(s));
}
function gotoPage(n) {
  clearRecReturn(); // 翻页也算「继续其他操作」，撤销一次性提示
  const p = Math.max(1, Math.min(Number(n) || 1, state.pages || 1));
  if (p === state.page) return;
  state.page = p; state.restoreScroll = 0;
  // 批量操作按页进行，翻页时清空选择，避免选中不可见卡片
  if (state.selectMode) state.selected.clear();
  closeMenus(); $('#content').scrollTop = 0;
  return render({ reuseDom: true });
}
/** 首页每行本数：与窗口档位、后端 /api/home 共用同一派生规则。 */
function homePerRow() { return pageCols(); }
/** 随机推荐只显示一行；换一批时按这个数量重抽候选池。 */
function homeRandomCount() { return homePerRow(); }
/** 最近添加当前应该显示的条数：初始两行，每次「查看更多」加两行。 */
function homeRecentCount() { return homePerRow() * state.homeRecentRows; }
/** 首页数据每次都读，但随机推荐只在显式刷新时更换。 */
async function loadHome() {
  // 随机池只在「刷新 / 换一批」时重新抽取；其余时候按缓存的 id 顺序取回，自动剔除失联作品。
  // 缓存池比当前一行容量短（小窗口渲染过、之后切到大窗口）就必须整行重抽，
  // 否则页面会一直停在旧的 4 部，点到刷新才补满 —— 这一层不依赖后端版本。
  if (state.randomPoolIds?.length && state.randomPoolIds.length < homeRandomCount())
    state.randomPoolIds = null;
  const keepPool = !state.randomRefresh && state.randomPoolIds?.length;
  const params = new URLSearchParams({ recent: String(homeRecentCount()), random: String(homeRandomCount()) });
  if (keepPool) params.set('pool', state.randomPoolIds.join(','));
  const h = await api('/api/home?' + params);
  state.randomPoolIds = h.random.map(c => c.id);
  h.random = h.random.slice(0, homeRandomCount());
  state.home = h; state.randomRefresh = false;
}
/** 保存软件背景设置并立即生效，不要求重启客户端；重绘设置页时保留当前滚动位置。 */
async function saveAppBackground(patch, successMsg = '软件背景已更新') {
  try {
    const keep = state.view === 'settings' ? ($('#content')?.scrollTop || 0) : 0;
    const r = await api('/api/settings', { method: 'POST', body: patch });
    state.boot.settings = r.settings;
    applyAppBackground();
    if (state.view === 'settings') {
      state.restoreScroll = keep;
      await render();
    }
    toast(successMsg);
  } catch (e) { toast('背景设置失败：' + e.message); }
}
/** 背景显示类设置的中文名（用于保存失败提示）。 */
const BG_DISPLAY_LABEL = { fit: '适配方式', pos: '对齐位置', edge: '边缘过渡', edgeColor: '过渡色', edgeBlur: '模糊强度' };
/** 切换某区域的图片适配 / 对齐 / 边缘过渡：先即时更新预览与界面，再静默保存，不整页重绘。 */
async function saveBgDisplay(area, key, value) {
  const cfg = BG_AREAS_UI[area];
  if (!cfg || !(key in BG_DISPLAY_LABEL)) return;
  let v = value;
  if (key === 'fit') { if (!BG_FIT_VALUES.has(v)) return; }
  else if (key === 'pos') { if (!BG_POS_VALUES.has(v)) return; }
  else if (key === 'edge') { if (!BG_EDGE_VALUES.has(v)) return; }
  else if (key === 'edgeColor') {
    v = String(v || '').trim().toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(v)) { toast('过渡色格式应为 #RRGGBB'); return; }
  } else if (key === 'edgeBlur') {
    const n = Number(v);
    if (!Number.isFinite(n)) return;
    v = Math.max(0, Math.min(120, Math.round(n)));
  }
  const prev = state.boot.settings[cfg[key]];
  if (prev === v) return;
  state.boot.settings[cfg[key]] = v;
  applyAppBackground();
  paintBgArea(area);
  try {
    const r = await api('/api/settings', { method: 'POST', body: bgPatch(area, { [key]: v }) });
    if (r?.settings) state.boot.settings[cfg[key]] = r.settings[cfg[key]];
  } catch (e) {
    state.boot.settings[cfg[key]] = prev;
    applyAppBackground();
    paintBgArea(area);
    toast(BG_DISPLAY_LABEL[key] + '保存失败：' + e.message);
  }
}
/** 从图片左右边缘取平均色作为过渡色，省得手动对着调。 */
async function pickBgEdgeColor(area) {
  const cfg = BG_AREAS_UI[area];
  const url = bgImageUrl(state.boot.settings, cfg);
  if (!url) return toast('先选择一张背景图片');
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('图片加载失败'));
      i.src = url;
    });
    const W = Math.min(80, img.naturalWidth || 80), H = Math.min(80, img.naturalHeight || 80);
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, W, H);
    // 只取左右各 12% 宽的窄条（正是浅色留边紧挨着的位置），平均后更接近视觉边缘色。
    const bw = Math.max(1, Math.round(W * 0.12));
    let r = 0, g = 0, b = 0, n = 0;
    for (const x of [0, W - bw]) {
      const d = ctx.getImageData(x, 0, bw, H).data;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    }
    if (!n) throw new Error('没有取到有效像素');
    const hex = '#' + [r / n, g / n, b / n].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
    const inp = document.querySelector(`input[data-bgedgecolor="${area}"]`);
    if (inp) inp.value = hex;
    await saveBgDisplay(area, 'edgeColor', hex);
    toast('已按图片边缘取色：' + hex);
  } catch (e) { toast('取色失败：' + e.message); }
}
/** 上传背景图片（原生文件选择 / 拖拽共用）：先本地即时预览，成功后再应用到主界面。
 *  返回是否真正保存成功，供裁剪弹窗等调用方决定关闭还是保留弹窗。 */
async function uploadBgImage(area, file, successMsg = '背景图片已应用') {
  const cfg = BG_AREAS_UI[area];
  if (!cfg || !file) return false;
  const name = String(file.name || '');
  const extOk = /\.(jpe?g|jfif|png|webp|gif|bmp|avif)$/i.test(name);
  const typeOk = BG_IMAGE_TYPES.includes(String(file.type || '').toLowerCase());
  if (!typeOk && !extOk) { toast('请选择 jpg / png / webp / gif / bmp / avif 图片'); return false; }
  if (file.size > 20 * 1024 * 1024) { toast('图片超过 20MB，请换一张小一些的'); return false; }
  if (!file.size) { toast('图片内容为空，请换一张'); return false; }
  const wrap = document.querySelector(`.appbg-area[data-bgarea="${area}"]`);
  const pv = wrap?.querySelector(`[data-bgpreview="${area}"]`);
  const meta = wrap?.querySelector(`[data-bgmeta="${area}"]`);
  const prevStyle = pv ? pv.getAttribute('style') || '' : '';
  const prevMeta = meta ? meta.textContent || '' : '';
  const objectUrl = URL.createObjectURL(file);
  if (pv) {
    // 选完立即用本地图片预览（尚未上传完成也能先看到适配与过渡效果）。
    pv.classList.remove('is-empty');
    pv.classList.add('is-loading');
    pv.setAttribute('style', bgPreviewStyle(state.boot.settings, cfg, objectUrl));
  }
  if (meta) meta.textContent = `正在应用：${name}`;
  try {
    const ext = (name.match(/\.[a-z0-9]+$/i) || [''])[0];
    const r = await fetch(`/api/settings/bg-image?area=${encodeURIComponent(area)}&ext=${encodeURIComponent(ext)}`, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(name || 'image') },
      body: file
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || ('上传失败 ' + r.status));
    state.boot.settings = j.settings;
    state.bgHistory = j.history || state.bgHistory;
    bgImageStamp = Date.now();
    applyAppBackground();
    URL.revokeObjectURL(objectUrl);
    if (state.view === 'settings') {
      const keep = $('#content')?.scrollTop || 0;
      state.restoreScroll = keep;
      await render();
    }
    toast(successMsg);
    return true;
  } catch (e) {
    URL.revokeObjectURL(objectUrl);
    if (pv) {
      pv.classList.remove('is-loading');
      pv.setAttribute('style', prevStyle);
      pv.classList.toggle('is-empty', !(state.boot.settings[cfg.mode] === 'image' && state.boot.settings[cfg.image]));
    }
    if (meta) meta.textContent = prevMeta;
    toast('设置背景图片失败：' + e.message);
    return false;
  }
}
