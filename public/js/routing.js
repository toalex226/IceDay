/* IceDay 前端 · routing.js
 * 应用外壳（bootstrap/hash 路由/返回栈/详情草稿离开确认/左侧导航与标签渲染）；加载顺序见 public/index.html，脚本按顺序共享全局声明。
 */
'use strict';

/** 搜索框显示文字：有就地搜索词时显示搜索词；标签视图没有搜索词时显示标签本身（点标签与手动搜索外观一致，过滤仍由 tag/tagField 决定）。 */
function searchBoxText() {
  if (state.q) return state.q;
  return state.view === 'tag' ? (state.tag || '') : '';
}
function syncSearchBox() {
  const si = $('#searchInput');
  if (!si) return;
  const v = searchBoxText();
  if (si.value !== v) si.value = v;
  syncSearchFieldBtn?.();
}
/** 把字段编进 hash：#tag/characters|娜美；旧 hash #tag/娜美 仍按分类标签解析。 */
function tagHashValue() {
  const f = state.tagField || 'tags';
  return f === 'tags' ? state.tag : f + '|' + state.tag;
}
function parseTagHash(arg) {
  const raw = decodeURIComponent(arg || '');
  const sep = raw.indexOf('|');
  const f = sep >= 0 ? raw.slice(0, sep) : '';
  return TAG_FIELDS.includes(f)
    ? { tagField: f, tag: raw.slice(sep + 1) }
    : { tagField: 'tags', tag: raw };
}
/** 搜索栏字段白名单与显示名：与详情页四类标签一致，空串表示综合（全部字段）。
 *  定义在 routing.js（先于 search.js 加载），供路由与搜索交互共用。 */
const SEARCH_FIELDS = ['authors', 'works', 'characters', 'tags'];
const SEARCH_FIELD_LABELS = { authors: '作者', works: '原作', characters: '登场人物', tags: '分类标签' };
/** 把字段编进 hash：#search/authors|灰川；旧 hash #search/灰川 仍按综合全文搜索解析。 */
function searchHashValue() {
  const f = state.searchField || '';
  return f ? f + '|' + (state.q || '') : (state.q || '');
}
function parseSearchHash(arg) {
  const raw = decodeURIComponent(arg || '');
  const sep = raw.indexOf('|');
  const f = sep >= 0 ? raw.slice(0, sep) : '';
  return SEARCH_FIELDS.includes(f)
    ? { searchField: f, q: raw.slice(sep + 1) }
    : { searchField: '', q: raw };
}

/* ---------------- bootstrap / navigation ---------------- */
async function bootstrap(keepScroll = false) {
  // 设置页保存后要整页重渲染（列数/选项要跟着变），滚动位置得留在原处，否则调代理或站点地址时会被弹回页首。
  const keep = keepScroll ? ($('#content')?.scrollTop || 0) : 0;
  state.boot = await api('/api/bootstrap');
  // 冷启动时后端可能还存着上一次退出时的窗口档位，先按当前真实窗口校正一次。
  const wk = autoWindowKey();
  if ((state.boot.settings.windowSize === 'small' ? 'small' : 'large') !== wk) {
    try { await pushWindowKey(wk); } catch (_) { /* 同步失败不影响界面，前端已按真实窗口渲染 */ }
  }
  applyAppBackground();
  await refreshPluginState();
  await loadPluginFrontends(); // 插件前端脚本必须在首次渲染详情/设置前就位
  // 和谐模式由可选插件提供；插件加载后自行初始化顶栏开关与当前状态。
  window.IceDayHarmony?.init?.();
  await window.IceDayScreenLock?.init?.();
  window.IceDayBreathBloom?.init?.();
  applyTopAvatar(state.boot.user);
  applyPerRow(); applyDisplayPreset(); applyNavMode(); applyHash(true); await pruneDeadBack(); renderNav(); renderTags();
  renderedWindowKey = autoWindowKey();
  await render();
  if (keep) {
    const c = $('#content');
    if (c) {
      c.scrollTop = keep;
      // 图片/字体陆续就位时高度会变，再补两次校正，避免停在半截。
      requestAnimationFrame(() => { c.scrollTop = keep; });
      setTimeout(() => { if (c.scrollTop < keep) c.scrollTop = keep; }, 120);
    }
  }
}
/** 只刷新启动快照派生数据（快捷标签/标签库候选/统计徽标），不动导航栈；标签增删改后必须调一次，否则 state.boot.facets/shelfTags 停留在旧快照。 */
async function refreshBootMeta() {
  state.boot = await api('/api/bootstrap');
  applyPerRow(); renderNav(); renderTags();
  return state.boot;
}
function applyHash(keepPage = false) {
  const [v, arg] = location.hash.replace(/^#/, '').split('/');
  if (!['home', 'library', 'favorites', 'bookmarks', 'profile', 'settings', 'tag', 'detail', 'recycle', 'folder', 'collection', 'failed', 'history', 'forward', 'search'].includes(v)) return;
  // 从详情回到列表时保留原页码；hash 变化时回到第 1 页；仅刷新数据(keepPage)不动页码
  const fromDetail = state.view === 'detail' && v !== 'detail';
  if (!fromDetail && v !== 'detail' && !keepPage) state.page = 1;
  // 直接改 hash / 冷启动恢复进详情时，也记下来源，保证「返回上一页」有落点。
  if (v === 'detail') {
    const id = arg || '';
    if (state.view !== 'detail' || state.comicId !== id) pushBack();
  } else if (state.view === 'detail') {
    // 浏览器 hash 后退离开详情：只有返回栈顶正好是目标界面才消费（恢复滚动），否则保留来源避免外部改 hash 弹坏返回栈。
    const target = { q: '', searchField: '', folderPath: '', collectionId: '', tag: '', tagField: 'tags' };
    if (v === 'tag') Object.assign(target, parseTagHash(arg));
    else if (v === 'search') Object.assign(target, parseSearchHash(arg));
    else if (v === 'folder') target.folderPath = decodeURIComponent(arg || '');
    else if (v === 'collection') target.collectionId = arg || '';
    const top = state.backStack[state.backStack.length - 1];
    if (top && backSame(top, v, target)) {
      state.backStack.pop();
      state.restoreScroll = top.scrollTop || 0;
    } else state.restoreScroll = 0;
  }
  // hash 变化（浏览器前进/后退、直接改 hash、冷启动恢复）一律按外部入口处理，不承接合集分册放行标记。
  state.bundleMemberId = '';
  Object.assign(state, { view: v, comicId: '', tag: '', tagField: 'tags', folderPath: '', collectionId: '', q: '', searchField: '' });
  if (v === 'tag') Object.assign(state, parseTagHash(arg));
  if (v === 'detail') state.comicId = arg || '';
  if (v === 'search') Object.assign(state, parseSearchHash(arg));
  if (v === 'folder') state.folderPath = decodeURIComponent(arg || '');
  if (v === 'collection') state.collectionId = arg || '';
  syncSearchBox();
}
/** 记录一次「前进」导航之前的界面状态，含列表滚动位置，供「返回上一页」逐级回退。 */
function captureBack() {
  const key = viewKey();
  // 优先用滚动事件记下的位置：点卡片时 DOM 可能已被菜单/焦点改动，直接读 scrollTop 偶尔拿到 0 导致返回闪回顶部。
  const saved = Number(state.scrollMemory[key]) || 0;
  return {
    view: state.view, comicId: state.comicId, tag: state.tag, tagField: state.tagField, q: state.q, searchField: state.searchField || '', sort: state.sort,
    folderPath: state.folderPath, collectionId: state.collectionId, page: state.page,
    scrollTop: saved || $('#content').scrollTop
  };
}
function pushBack() {
  state.backStack.push(captureBack());
  if (state.backStack.length > 30) state.backStack.shift();
}
/** 返回栈某一页的目标是否还存在：作品被删/移入回收站、合集解散、收藏夹或书库被删都算失踪；网络错误不误判为失踪。 */
async function backAlive(b) {
  if (!b) return false;
  if (b.view === 'detail') {
    if (!b.comicId) return false;
    try { const c = await api('/api/comics/' + encodeURIComponent(b.comicId)); return !!c && !c.recycledPath; }
    catch (e) { return !/不存在/.test(String(e && e.message || '')); }
  }
  if (b.view === 'collection') return (state.boot?.collections || []).some(c => c.id === b.collectionId);
  if (b.view === 'folder') return (state.boot?.folders || []).some(f => f.path === b.folderPath);
  return true;
}
/** 剔除返回栈里指向已消失页面的记录，让「返回上一页」的标签与落点指向仍存在的页面。 */
async function pruneDeadBack() {
  if (!state.backStack.length) return;
  const alive = await Promise.all(state.backStack.map(backAlive));
  state.backStack = state.backStack.filter((_, i) => alive[i]);
}
/** 「返回上一页」：回到浏览历史里的上一个界面（含搜索词、排序、分组、页码与滚动位置）；上一页已失踪时继续往更早的页面回退。 */
async function goBack() {
  let b = state.backStack.pop();
  while (b && !(await backAlive(b))) b = state.backStack.pop(); // 作品被删/合集解散/收藏夹或书库被删：跳过失踪页回退到上上一页
  if (!b) return go('home', {}, true);
  state.restoreScroll = b.scrollTop || 0;
  return go(b.view, {
    comicId: b.comicId || '', tag: b.tag, tagField: b.tagField || 'tags', q: b.q, searchField: b.searchField || '', sort: b.sort,
    folderPath: b.folderPath, collectionId: b.collectionId, page: b.page || 1,
    // 返回栈里的详情都是用户真实停留过的页（外部入口进成员详情会在 render() 被重定向，不会进栈），
    // 恢复时保留分册放行标记，避免再次被当成外部入口替换成合集详情导致返回栈错位。
    ...(b.view === 'detail' ? { fromBundle: true } : {})
  }, true);
}
/** 返回条上标注「上一页」是什么，方便确认要回哪儿。 */
function backLabel(b) {
  if (!b) return '';
  if (b.view === 'detail') return '作品详情';
  if (b.view === 'tag') return '搜索结果 · 搜索「' + (b.tag || '') + '」' + (b.q ? ' · 关键词「' + b.q + '」' : '');
  if (b.view === 'folder') return (pathName(b.folderPath) || '书库') + (b.q ? ' · 搜索「' + b.q + '」' : '');
  if (b.view === 'collection') {
    const name = state.boot?.collections?.find(c => c.id === b.collectionId)?.name || '收藏夹';
    return name + (b.q ? ' · 搜索「' + b.q + '」' : '');
  }
  const m = { home: '首页', library: '本地库', favorites: '收藏夹', search: '搜索结果', history: '阅读历史', profile: '个人中心', settings: '设置', recycle: '回收站', bookmarks: '书签', failed: '抓取失败库', forward: '转发作品', bundles: '合集', duplicates: '重复检视库' };
  const base = m[b.view] || '';
  return b.q ? base + ' · 搜索「' + b.q + '」' : base;
}
/* ---------------- 推荐阅读链：嵌套返回与一次性「返回刚才阅读」提示 ---------------- */
let recReturnTimer = null;
function clearRecReturn() {
  state.recReturn = null;
  if (recReturnTimer) { clearTimeout(recReturnTimer); recReturnTimer = null; }
  document.querySelector('#recReturnHint')?.remove();
}
function offerRecReturn(info) {
  clearRecReturn();
  state.recReturn = info;
  recReturnTimer = setTimeout(clearRecReturn, 12000); // 无视提示也会自动消失
}
/** 切到某部作品详情（不走 go() 绕开书评草稿守卫）；当前正停在另一部详情时记下来源，让详情页的「返回」能回到上一本。 */
function showRecDetail(id) {
  clearRecReturn();
  discardDetailDraft();
  state.leavingDetailGuard = null;
  // 切到另一部作品详情时清掉合集分册放行标记，避免残留误放行其他成员。
  if (!(state.view === 'detail' && state.comicId === id)) state.bundleMemberId = '';
  if (state.view === 'detail' && state.comicId && state.comicId !== id) pushBack();
  Object.assign(state, { view: 'detail', comicId: id, tag: '', folderPath: '', collectionId: '', q: '', page: 1 });
  state.restoreScroll = 0;
  updateHash(); renderNav(); render();
}
/** 从相似推荐卡片进入阅读：退出时落到被阅读作品的详情。 */
async function openRecommended(id) {
  state.recReading = { comicId: id };
  try {
    await openReader(id);
    if (!reader) state.recReading = null; // 失联 / 无页面：openReader 只提示不抛错，回滚这次跳转
  } catch (e) {
    state.recReading = null;
    toast(e.message);
  }
}
/** 清掉本次进详情留下的临时状态（未发表书评草稿）；必须连 DOM 里的 textarea 一起清空，否则 render() 从 DOM 收拢草稿时会把旧文字收回来。 */
function discardDetailDraft() {
  const box = $('#reviewText');
  if (box) box.value = '';
  const editBox = $('#reviewEditText');
  if (editBox) editBox.value = '';
  state.reviewDraft = '';
  state.reviewDraftFor = '';
  state.reviewEditing = '';
}
/** 离开详情前的守卫：草稿没发表就先问用户，取消则留在原页。 */
async function confirmLeaveDetail() {
  if (state.view !== 'detail') return true;
  if (state.leavingDetailGuard) return state.leavingDetailGuard;
  const box = $('#reviewText');
  const draft = (box ? box.value : (state.reviewDraft || '')).trim();
  if (!draft) return true;
  state.leavingDetailGuard = askConfirm('离开作品详情',
    '<div style="font-size:13px;color:#666;line-height:1.9">你写了书评但<b>还没有发表</b>，现在离开会丢失这段内容。<br>要继续离开吗？</div>', '仍然离开').then(yes => {
    state.leavingDetailGuard = null;
    if (yes) discardDetailDraft();
    return !!yes;
  });
  return state.leavingDetailGuard;
}
function updateHash() {
  const v = state.view;
  const h = ['tag', 'detail', 'folder', 'collection', 'search'].includes(v)
    ? '#' + v + '/' + encodeURIComponent(v === 'tag' ? tagHashValue() : v === 'search' ? searchHashValue() : v === 'detail' ? state.comicId : v === 'folder' ? state.folderPath : v === 'collection' ? state.collectionId : state.q)
    : '#' + v;
  if (location.hash !== h) history.replaceState(null, '', h);
}
/** 列表视图的进度键：同一种视图下不同书库/标签/收藏夹各自记住页码。 */
function viewKey(v = state.view) {
  const q = state.q ? ':' + state.q : '';
  if (v === 'folder') return 'folder:' + state.folderPath + q;
  if (v === 'collection') return 'collection:' + state.collectionId + q;
  if (v === 'tag') return 'tag:' + (state.tagField || 'tags') + ':' + state.tag + q;
  if (v === 'favorites') return 'favorites' + q;
  if (v === 'library') return 'library' + q;
  if (v === 'search') return 'search:' + (state.searchField || '') + ':' + state.q;
  return v + q;
}
/** 目标界面是否就是当前界面：挡掉连点两次首页/同一书库的重复导航（既不压栈也不重绘）。 */
function isSameView(view, extra = {}) {
  if (state.view !== view) return false;
  const eq = (a, b) => String(a ?? '') === String(b ?? '');
  if (view === 'detail') return eq(extra.comicId, state.comicId);
  if (view === 'folder') return eq(extra.folderPath, state.folderPath) && eq(extra.q, state.q);
  if (view === 'collection') return eq(extra.collectionId, state.collectionId) && eq(extra.q, state.q);
  if (view === 'tag') return eq(extra.tag, state.tag) && eq(extra.tagField || 'tags', state.tagField || 'tags') && eq(extra.q, state.q);
  if (view === 'search') return eq(extra.q, state.q) && eq(extra.searchField || '', state.searchField || '');
  // 其余单页（首页/本地库/收藏夹/设置/回收站…）同视图即同页；带 q 时按关键词区分。
  return eq(extra.q, state.q);
}
/** 历史栈里的一页是否就是「这次要去的界面」：用于识别「绕回访问过的界面」。 */
function backSame(b, view, extra = {}) {
  if (!b || b.view !== view) return false;
  const eq = (a, c) => String(a ?? '') === String(c ?? '');
  if (view === 'detail') return eq(b.comicId, extra.comicId);
  if (view === 'folder') return eq(b.folderPath, extra.folderPath) && eq(b.q, extra.q);
  if (view === 'collection') return eq(b.collectionId, extra.collectionId) && eq(b.q, extra.q);
  if (view === 'tag') return eq(b.tag, extra.tag) && eq(b.tagField || 'tags', extra.tagField || 'tags') && eq(b.q, extra.q);
  return eq(b.q, extra.q) && eq(b.searchField || '', extra.searchField || '');
}
async function go(view, extra = {}, noHistory = false) {
  const prev = state.view;
  clearRecReturn(); // 任何新的导航都撤销上一次的「返回刚才阅读」的提示
  // 「进入设置页后直接打开某张二级卡片」的待办只对设置页有效，去别的页面就清掉，避免残留。
  if (view !== 'settings') pendingSetCardKey = '';
  // 已经在目标界面上（比如连点两次「首页」）：直接什么都不做，别往历史栈里塞重复项。
  if (!noHistory && isSameView(view, extra)) return;
  if (prev === 'detail' && view !== 'detail' && state.recLast) {
    // 刚在推荐里读过一本又跳去别的界面：给一次「返回刚才阅读」的机会，随后清掉。
    offerRecReturn(state.recLast);
    state.recLast = null;
  }
  if (prev === 'detail' && (view !== 'detail' || (extra.comicId && extra.comicId !== state.comicId)) && !(await confirmLeaveDetail())) {
    pendingSetCardKey = '';
    return;
  }
  if (prev === 'settings' && view !== 'settings' && !(await confirmLeaveSettings())) return;
  if (pagedView() && prev !== view) state.pageMemory[viewKey(prev)] = state.page;
  // 严格后进先出：每次「前进」都把当前界面压栈，返回时只弹栈顶；不做截断去重（否则 首页→A→作者页→B 点返回会直接掉回首页）。
  if (!noHistory) pushBack();
  // 详情阶段保留来源列表的页码，返回（含浏览器后退）时能回到原来那一页
  if (view !== 'detail' && !('page' in extra)) state.page = 1;
  // 搜索关键词只属于「搜索结果」：主动切到别的界面就清掉（返回/恢复来源时 extra 显式带 q，不清）。
  if (!('q' in extra)) state.q = '';
  if (!('searchField' in extra)) state.searchField = '';
  // 合集分册详情放行标记：绑定当前分册 id（从合集点分册或同一分册就地刷新时保留，切走清空），否则成员重定向会把正在编辑的分册弹回合集。
  const prevMemberId = state.bundleMemberId === state.comicId ? state.bundleMemberId : '';
  const sameDetail = view === 'detail' && prev === 'detail' && extra.comicId === state.comicId;
  delete state.fromBundle;
  const { _noNest, ...rest } = extra;
  Object.assign(state, { view, comicId: '', tag: '', tagField: 'tags', folderPath: '', collectionId: '', ...rest });
  state.bundleMemberId = view === 'detail' && state.comicId && (extra.fromBundle || (sameDetail && state.comicId === prevMemberId))
    ? state.comicId : '';
  // 搜索框里的文字始终跟随当前界面：切页清空、标签页显示标签本身、返回时回填搜索词。
  syncSearchBox();
  // 切换界面不丢进度：记下每个列表的页码；再次进入时询问是否恢复。
  // noHistory（详情返回 / 浏览器后退）属于「返回」，直接恢复，不再询问。
  if (pagedView() && !('page' in extra)) {
    const key = viewKey(view), saved = Number(state.pageMemory[key]) || 1;
    state.pendingResume = (saved > 1 && !noHistory) ? { view, key, page: saved } : null;
    if (noHistory && saved > 1) state.page = saved;
  } else state.pendingResume = null;
  $('#overlay').hidden = true;
  // 导航一律回到新页面顶部；render() 对「未指定」的同视图就地重绘才会保留滚动位置。
  // goBack() 会先写好要恢复的滚动位置，这里不能无条件覆盖成 0，否则返回上一页会丢滚动位置。
  if (state.restoreScroll === null || state.restoreScroll === undefined) state.restoreScroll = 0;
  updateHash(); renderNav(); render();
}
/** 连点两次左栏「首页」＝清空所有浏览页：导航栈、页码记忆、一次性提示全部归零，回到干净首页。
 *  只清界面浏览状态，不动作品数据、阅读历史（阅读记录）与磁盘文件。 */
function clearBrowsePages() {
  const n = state.backStack.length;
  state.backStack = [];
  state.pageMemory = {};
  state.pendingResume = null;
  state.restoreScroll = 0; // 点击左栏导航＝回到该页最上方，不再停在原滚动位置
  clearRecReturn();
  return n;
}
/** 左栏导航通用行为：第一次点击正常进；再点同一个入口（或 650ms 内连点两次）清空浏览页。
 *  点击任意左栏入口都回到该页最上方：清掉待恢复位置并立即把内容区拉回顶部。
 *  同视图点击时 go() 会直接 return 不重绘，这一下就是唯一的回顶动作；
 *  跨视图点击时 go()→render() 用 restoreScroll=0 重绘，仍停在顶部，不会先闪到顶再弹回原处。
 *  只清浏览状态，不动作品数据、阅读历史与磁盘文件。首页沿用这个统一实现。 */
let lastNavKey = '', lastNavAt = 0;
async function navSidebar(key, sameView, action) {
  const now = Date.now();
  const twice = lastNavKey === key && (sameView || now - lastNavAt < 650);
  lastNavKey = key; lastNavAt = now;
  state.restoreScroll = 0;
  const c = $('#content'); if (c) c.scrollTop = 0;
  if (!twice) return action();
  const n = clearBrowsePages();
  syncSearchBox();
  await render();                               // 顶部「返回上一页」条随重绘消失
  toast(n ? `已清空 ${n} 个浏览页` : '浏览页已是空的');
}
async function navHome() {
  return navSidebar('view:home', state.view === 'home', () => go('home'));
}
function renderNav() {
  const b = state.boot || { stats: {}, folders: [], collections: [] };
  const folders = b.folders || [], collections = b.collections || [];
  const big = (v, label, icon, count, extra = '') => {
    const group = (v === 'library' || v === 'favorites') ? v : '';
    // 收藏夹行：+（新建收藏夹）在展开 › 左侧，与本地库行末尾的 › 对齐。
    return `<div class="nav-row"><button class="nav-item" data-view="${v}">${icon}<span>${label}</span>${count ? `<span class="badge">${count}</span>` : ''}</button>` +
      extra +
      // 展开箭头用内联 SVG 折线（M9 6l6 6-6 6 以中心对称）而不是 '›' 字符：
      // 字体字形的墨迹在行框里本就不居中，rotate(90deg) 后会偏到一侧（左窄右宽）。
      (group ? `<button class="nav-expand ${state.expanded[group] ? 'open' : ''}" data-expand="${group}" title="展开/收起"><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button>` : '') + '</div>';
  };
  const subs = (group, html) => state.expanded[group] ? `<div class="nav-subs nav-subs-${group}">${html}</div>` : '';
  const folderRow = (f, top) => {
    const lv = top ? 1 : 2;
    // 检视库数量随移入/移回/删除实时变化，读 stats 而非 boot 快照里缓存的 count。
    const count = f.isDuplicates && Number.isFinite(b.stats.dupCount) ? b.stats.dupCount : f.count;
    return `<button class="nav-item ${top ? 'nav-topfolder' : 'nav-sub'} ${state.view === 'folder' && state.folderPath === f.path ? 'active' : ''}" data-folder="${esc(f.path)}" data-navfolder="${esc(f.path)}" data-navlevel="${lv}" title="${esc(f.path)} · 长按拖动调整顺序/层级 · 右键查看属性">${ic.folder}<span>${esc(f.name)}</span><span class="badge">${count}</span></button>`;
  };
  // 已停用的书库不显示（作品只在显示层屏蔽，设置页仍可重新启用）。
  // 重复检视库是程序管理的文件夹，固定在左下角，不参与主导航的书库排序/拖拽。
  const activeFolders = folders.filter(f => f.enabled !== false && !f.isDuplicates);
  const subs2 = activeFolders.filter(f => (f.level || 2) !== 1);
  const tops = activeFolders.filter(f => (f.level || 2) === 1);
  const folderItems = subs2.map(f => folderRow(f, false)).join('');
  const collItems = collections.map(c =>
    `<button class="nav-item nav-sub ${state.view === 'collection' && state.collectionId === c.id ? 'active' : ''}" data-collection="${esc(c.id)}" title="${esc(c.name)} · 右键重命名/删除 · 长按拖动排序">${ic.fav}<span>${esc(c.name)}</span><span class="badge">${c.count}</span>` +
    (c.builtin ? '' : `<span class="nav-del" data-delcollection="${esc(c.id)}" title="删除收藏夹">×</span>`) + '</button>').join('');
  $('#navMain').innerHTML =
    big('home', '首页', ic.home, '') +
    big('library', '本地库', ic.lib, b.stats.comics || 0) + subs('library', folderItems) +
    tops.map(f => folderRow(f, true)).join('') +
    big('favorites', '收藏夹', ic.fav, b.stats.favorites || 0, '<button class="nav-plus" data-addcollection title="新建收藏夹" aria-label="新建收藏夹"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>') + subs('favorites', collItems) +
    big('bookmarks', '书签', ic.bookmark, b.stats.bookmarks || 0);
  const recycleCount = b.stats.recycleCount ?? b.stats.lost ?? 0;
  // 抓取失败库只属于抓取插件能力：两个抓取插件都未加载时不显示入口与徽标（数据保留）。
  const failedAvailable = typeof window.IceDay?.plugins?.loaded === 'function' && window.IceDay.plugins.loaded();
  const failedCount = failedAvailable ? (b.stats.failedCount || 0) : 0;
  // 重复检视库原本是主导航里的一个书库文件夹，现固定到左下角，和抓取失败库挨在一起、放在阅读历史上面。
  const dupFolder = folders.find(f => f.isDuplicates);
  const dupCount = b.stats.dupCount ?? (dupFolder?.count ?? 0);
  const dupRow = dupFolder
    ? `<button class="nav-item ${state.view === 'folder' && state.folderPath === dupFolder.path ? 'active' : ''}" data-folder="${esc(dupFolder.path)}" title="${esc(dupFolder.path)}">${ic.folder}<span>重复检视库</span>${dupCount ? `<span class="badge">${dupCount}</span>` : ''}</button>`
    : '';
  $('#recycleSlot').innerHTML =
    dupRow +
    (failedAvailable ? `<button class="nav-item" data-view="failed">${ic.folder}<span>抓取失败库</span>${failedCount ? `<span class="badge">${failedCount}</span>` : ''}</button>` : '') +
    `<button class="nav-item" data-view="history">${ic.clock}<span>阅读历史</span></button>` +
    `<button class="nav-item" data-view="forward">${ic.forward}<span>转发作品</span></button>` +
    `<button class="nav-item" data-view="recycle">${ic.trash}<span>回收站</span>${recycleCount ? `<span class="badge">${recycleCount}</span>` : ''}</button>`;
  document.querySelectorAll('.nav-item[data-view]').forEach(el => el.classList.toggle('active', el.dataset.view === state.view));
}
const PIN_FIELD_LABEL = { tags: '标签', authors: '作者', characters: '人物', works: '原作' };
function renderTags() {
  const tags = visibleMeta(state.boot?.shelfTags, 'tags');
  // 内置「合集」入口：所有合集在读时派生出这个标签，按 tags 字段筛即可一次列出全部合集。
  const bundleActive = state.view === 'tag' && (state.tagField || 'tags') === 'tags' && state.tag === '合集';
  const chips = [{
    key: 'builtin:合集',
    html: `<span class="tag-chip tag-builtin ${bundleActive ? 'active' : ''}" data-tag="合集" data-tagfield="tags" title="所有合集">合集</span>`
  }];
  // 从详情页拖来的快捷入口：必须记住字段，点击按对应字段筛（作者/人物/原作不是 tags）。
  for (const p of (state.boot?.pinTags || [])) {
    const active = state.view === 'tag' && state.tag === p.tag && (state.tagField || 'tags') === p.field;
    const kind = PIN_FIELD_LABEL[p.field] || p.field;
    // 界面只显示标签名，和内置「合集」一致；字段只留在 tooltip 里，避免「标签」两个字占位置。
    chips.push({
      key: `pin:${p.field}:${p.tag}`,
      html: `<span class="tag-chip tag-pin ${active ? 'active' : ''}" data-tag="${esc(p.tag)}" data-tagfield="${esc(p.field)}" title="${esc(kind)}「${esc(p.tag)}」· 点击查看对应作品（从详情页长按拖来）">${esc(p.tag)}<span class="x" data-unpin="${esc(p.tag)}" data-unpinf="${esc(p.field)}" title="移除快捷入口">×</span></span>`
    });
  }
  for (const t of tags) {
    chips.push({
      key: `shelf:${t}`,
      html: `<span class="tag-chip ${state.view === 'tag' && (state.tagField || 'tags') === 'shelfTags' && state.tag === t ? 'active' : ''}" data-tag="${esc(t)}">${esc(t)}<span class="x" data-del="${esc(t)}">×</span></span>`
    });
  }
  // 按已保存顺序排列；新标签/未知键按默认顺序补在末尾。
  const order = Array.isArray(state.boot?.tagOrder) ? state.boot.tagOrder : [];
  const rank = new Map(order.map((k, i) => [k, i]));
  chips.sort((a, b) => {
    const ra = rank.has(a.key) ? rank.get(a.key) : order.length;
    const rb = rank.has(b.key) ? rank.get(b.key) : order.length;
    return ra - rb;
  });
  $('#tagList').innerHTML = chips.map(c => c.html.replace('<span class="tag-chip', `<span data-tagkey="${esc(c.key)}" class="tag-chip`)).join('');
}
