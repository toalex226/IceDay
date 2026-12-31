/* IceDay 前端 · search.js
 * 搜索历史：展示、记录、删除、清空与搜索框联动事件。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 搜索历史 ----------------
 * 关键词搜索执行时记入 settings.searchHistory（最新在前，存储上限 30 条作为后备池），
 * 点击搜索框弹出下拉时只展示最近 10 条；删掉其中一条后，后备池里更早的记录自动递补进前 10。
 * 数据走 /api/settings 全量透传存后端，重启仍在；纯标签点击（tag 视图）不算搜索词。 */
const SEARCH_HISTORY_MAX_SHOW = 10;
/* ---------------- 标签推荐（在搜索框里输入标签时） ----------------
 * 搜索语法见 src/search-query.js：`/标签` 是标签条件、`+/标签` 是交集标签、`-/标签` 是排除标签。
 * 当光标所在条件段正在输入标签（段内含 `/`，或刚打出 `+` 尚未补 `/`）时，下拉从「搜索历史」切换为
 * 「标签推荐」：优先常看标签（GET /api/tags/recommend 按阅读日志的标签阅读时长），其余按书库作品数；
 * 已输入片段时在全部标签里按归一写法匹配。点选只把完整标签填进当前条件段（刚打出 + 时自动补 /），
 * 不立即搜索、不写历史，方便继续用 + / - 拼多个条件，按 Enter 才提交搜索。
 * 普通输入与字段搜索仍显示原来的搜索历史，行为不变。 */
const SEARCH_TAG_LIMIT = 10;
let searchTagPool = null;       // 本次页面加载缓存的推荐池：[{ name, count, readSeconds }]
let searchTagLoading = null;    // 进行中的请求（并发去重）
let searchDropKind = 'history'; // 当前下拉内容：history 搜索历史 / tags 标签推荐
/** 推荐候选的归一写法：NFKC 全半角 + 小写 + 去标点符号与空白，只用于片段包含匹配，不写回任何数据。 */
function searchTagNorm(v) {
  return String(v ?? '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}]/gu, '').replace(/\s+/g, '');
}
/** 光标是否处于「输入标签」状态：返回待替换片段范围与已输入片段，否则 null。
 *  「综合」搜索才支持标签语法，具体字段模式（state.searchField）不启用。 */
function searchTagContext() {
  const input = $('#searchInput');
  if (!input || state.searchField) return null;
  const raw = String(input.value || '');
  const caret = Number.isInteger(input.selectionStart) ? Math.max(0, Math.min(raw.length, input.selectionStart)) : raw.length;
  const before = raw.slice(0, caret);
  let opAt = -1;
  for (let i = before.length - 1; i >= 0; i--) {
    const ch = before[i];
    if (ch === '+' || ch === '-') { opAt = i; break; }
  }
  const segStart = opAt + 1;
  const seg = before.slice(segStart);
  const slash = seg.lastIndexOf('/');
  let start;
  if (slash >= 0) start = segStart + slash + 1;
  else if (opAt >= 0 && before[opAt] === '+') start = segStart; // 刚打出 + 还没补 /：按标签输入处理，点选补成 +/标签
  else return null; // 普通文本或 -文本（排除标题文本）仍走搜索历史
  let end = caret;
  while (end < raw.length && !'+-/'.includes(raw[end])) end++;
  return { start, end, token: raw.slice(start, caret).replace(/^[\s\u3000]+/, '') };
}
/** 拉取并缓存推荐池；失败时退回 bootstrap 里的常用标签，避免下拉一直空白。 */
function ensureSearchTagPool() {
  if (Array.isArray(searchTagPool)) return Promise.resolve(searchTagPool);
  if (searchTagLoading) return searchTagLoading;
  searchTagLoading = api('/api/tags/recommend').then(r => {
    searchTagPool = (Array.isArray(r && r.items) ? r.items : []).filter(x => x && x.name);
    return searchTagPool;
  }).catch(() => {
    searchTagPool = (state.boot?.facets?.tags || []).slice(0, 20)
      .map(t => ({ name: t.name, count: Number(t.count) || 0, readSeconds: 0 }));
    return searchTagPool;
  }).finally(() => { searchTagLoading = null; });
  return searchTagLoading;
}
/** 按当前片段生成推荐列表：空片段直接用推荐池（常看在前）；有片段时在全部库内标签里按归一名匹配，常看优先、作品数其次。 */
function searchTagCandidates(token) {
  const rec = Array.isArray(searchTagPool) ? searchTagPool : [];
  const q = searchTagNorm(token);
  if (!q) return rec.slice(0, SEARCH_TAG_LIMIT);
  const readSec = new Map(rec.map(it => [searchTagNorm(it.name), Number(it.readSeconds) || 0]));
  const seen = new Set(), out = [];
  for (const t of (state.boot?.facets?.tags || [])) {
    const name = String((t && t.name) || '');
    const k = searchTagNorm(name);
    if (!k || seen.has(k) || !k.includes(q)) continue;
    seen.add(k);
    out.push({ name, count: Number(t.count) || 0, readSeconds: readSec.get(k) || 0 });
  }
  for (const it of rec) { // 兜底：bootstrap 里没有该标签时仍用推荐池匹配
    const k = searchTagNorm(it.name);
    if (!k || seen.has(k) || !k.includes(q)) continue;
    seen.add(k); out.push(it);
  }
  out.sort((a, b) => (Number(b.readSeconds) - Number(a.readSeconds)) || ((Number(b.count) || 0) - (Number(a.count) || 0))
    || String(a.name).localeCompare(String(b.name), 'zh'));
  return out.slice(0, SEARCH_TAG_LIMIT);
}
function renderSearchTagDrop() {
  const box = $('#searchHistory'); if (!box) return;
  searchDropKind = 'tags';
  const ctx = searchTagContext();
  if (!ctx) return renderSearchHistory();
  const head = '<div class="sh-head"><span>标签推荐</span><span class="sh-head-hint">打出 + 或 / 加条件</span></div>';
  if (!Array.isArray(searchTagPool)) {
    box.innerHTML = head + '<div class="sh-empty">正在读取推荐标签…</div>';
    box.hidden = false;
    return;
  }
  const list = searchTagCandidates(ctx.token);
  if (!list.length) {
    const hint = ctx.token ? `没有匹配「${esc(ctx.token)}」的标签` : '书库里还没有可推荐的标签';
    box.innerHTML = head + `<div class="sh-empty">${hint}</div>`;
    box.hidden = false;
    return;
  }
  box.innerHTML = head + list.map(it => {
    const hot = Number(it.readSeconds) > 0;
    const meta = hot ? `常看 · ${Math.max(1, Math.round(Number(it.readSeconds) / 60))} 分钟` : `${Number(it.count) || 0} 部`;
    return `<button type="button" class="sh-item sh-tag-item" data-shtag="${esc(it.name)}" title="${esc(it.name)}">`
      + `<span class="sh-tag-name">${esc(it.name)}</span><span class="sh-tag-meta${hot ? ' hot' : ''}">${esc(meta)}</span></button>`;
  }).join('');
  box.hidden = false;
}
/** 显示标签推荐：首次先占位再拉取推荐池；回来时仍处于标签输入态且下拉未被收起才重绘，避免过期响应盖掉历史面板。 */
function showSearchTagDrop() {
  const box = $('#searchHistory'); if (!box) return;
  if (Array.isArray(searchTagPool)) { renderSearchTagDrop(); return; }
  renderSearchTagDrop();
  ensureSearchTagPool().then(() => {
    if (box.hidden || searchDropKind !== 'tags' || !searchTagContext()) return;
    renderSearchTagDrop();
  });
}
/** 点选推荐标签：把当前标签片段替换为完整标签（片段前还没有 `/` 时补一个），隐藏下拉并保持输入焦点，不搜索、不写历史。 */
function insertSearchTag(name) {
  const input = $('#searchInput'); if (!input) return;
  const ctx = searchTagContext();
  const tag = String(name || '').trim();
  if (!ctx || !tag) return;
  const raw = String(input.value || '');
  const needSlash = raw[ctx.start - 1] !== '/';
  input.value = raw.slice(0, ctx.start) + (needSlash ? '/' : '') + tag + raw.slice(ctx.end);
  const caret = ctx.start + (needSlash ? 1 : 0) + tag.length;
  hideSearchHistory();
  input.focus();
  try { input.setSelectionRange(caret, caret); } catch (_) {}
}
function searchHistoryList() {
  const arr = state.boot?.settings?.searchHistory;
  return Array.isArray(arr) ? arr.filter(x => typeof x === 'string' && x.trim()) : [];
}
function renderSearchHistory() {
  searchDropKind = 'history';
  const box = $('#searchHistory');
  if (!box) return;
  const all = searchHistoryList();
  const list = all.slice(0, SEARCH_HISTORY_MAX_SHOW);
  box.innerHTML = list.length
    ? `<div class="sh-head"><span>搜索历史</span><button type="button" class="sh-clear" data-shclear>清空</button></div>`
      + list.map(q => `<button type="button" class="sh-item" data-shterm="${esc(q)}"><span>${esc(q)}</span><span class="sh-item-del" data-shdel="${esc(q)}" title="删除这条">×</span></button>`).join('')
    : `<div class="sh-empty">暂无搜索历史</div>`;
  box.hidden = false;
}
function showSearchHistory() {
  closeSearchFieldMenu();
  if (searchTagContext()) { showSearchTagDrop(); return; }
  renderSearchHistory();
}
function hideSearchHistory() { const b = $('#searchHistory'); if (b) b.hidden = true; }
/** 记录一次搜索词：去重后置顶，异步持久化；更新内存中的 boot.settings 供面板即时读取。 */
async function pushSearchHistory(q) {
  q = String(q || '').trim();
  if (!q) return;
  // 清掉「新词以它为前缀」的旧词（输入 a→ab→abc 时只留最终的 abc），再去重置顶。
  const next = [q, ...searchHistoryList().filter(x => x !== q && !q.startsWith(x))].slice(0, 30);
  if (state.boot?.settings) state.boot.settings.searchHistory = next;
  if (!$('#searchHistory')?.hidden) renderSearchHistory();
  try { await api('/api/settings', { method: 'POST', body: { searchHistory: next } }); }
  catch (_) { /* 记录失败不影响搜索本身 */ }
}
async function removeSearchHistory(q) {
  const next = searchHistoryList().filter(x => x !== q);
  if (state.boot?.settings) state.boot.settings.searchHistory = next;
  renderSearchHistory();
  try { await api('/api/settings', { method: 'POST', body: { searchHistory: next } }); }
  catch (_) {}
}
async function clearSearchHistory() {
  if (state.boot?.settings) state.boot.settings.searchHistory = [];
  renderSearchHistory();
  try { await api('/api/settings', { method: 'POST', body: { searchHistory: [] } }); toast('搜索历史已清空'); }
  catch (_) {}
}
/* ---------------- 搜索字段选择（方案 A：框内下拉） ----------------
 * 字段白名单与显示名定义在 routing.js（先于本文件加载），与详情页四类标签一致。
 * 选中综合时后端走原全文搜索；选中具体字段时后端按该字段做归一化包含匹配。 */
const SEARCH_FIELD_MENU_ITEMS = [{ key: '', label: '综合', code: '全部字段' },
  ...SEARCH_FIELDS.map(k => ({ key: k, label: SEARCH_FIELD_LABELS[k], code: k }))];
function syncSearchFieldBtn() {
  const btn = $('#searchFieldBtn'), menu = $('#searchFieldMenu');
  if (!btn) return;
  const f = state.searchField || '';
  btn.classList.toggle('on', !!f);
  btn.innerHTML = `${esc(f ? SEARCH_FIELD_LABELS[f] : '综合')} <span class="caret">▾</span>`;
  btn.setAttribute('aria-expanded', menu ? String(!menu.hidden) : 'false');
  const si = $('#searchInput');
  if (si) si.placeholder = f ? `在「${SEARCH_FIELD_LABELS[f]}」中搜索` : '搜索';
  if (menu) menu.querySelectorAll('[data-searchfield]').forEach(b => b.classList.toggle('on', (b.dataset.searchfield || '') === f));
}
function renderSearchFieldMenu() {
  const menu = $('#searchFieldMenu');
  if (!menu) return;
  menu.innerHTML = SEARCH_FIELD_MENU_ITEMS.map(it =>
    `<button type="button" data-searchfield="${it.key}"><span>${esc(it.label)}</span><span class="code">${esc(it.code)}</span></button>`).join('');
  syncSearchFieldBtn();
}
function openSearchFieldMenu() {
  const menu = $('#searchFieldMenu'); if (!menu) return;
  hideSearchHistory();
  menu.hidden = false;
  syncSearchFieldBtn();
}
function closeSearchFieldMenu() {
  const menu = $('#searchFieldMenu'); if (!menu) return;
  menu.hidden = true;
  syncSearchFieldBtn();
}
$('#searchInput').addEventListener('focus', showSearchHistory);
$('#searchInput').addEventListener('click', showSearchHistory); // 已聚焦时再点也要弹出
// 输入时重判：进入标签输入态 → 推荐标签；退回普通输入 → 还原搜索历史（下拉未展开时不主动弹出，保持原行为）。
// 输入法组词期间不重判，避免拼音串被当成标签片段显示「没有匹配」。
$('#searchInput').addEventListener('input', () => {
  if (searchComposing) return;
  if (searchTagContext()) { showSearchTagDrop(); return; }
  const box = $('#searchHistory');
  if (box && !box.hidden) renderSearchHistory();
});
// 方向键/Home/End 移动光标后重判（可能从标签片段移回普通文本，或反之）。
$('#searchInput').addEventListener('keyup', e => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  const box = $('#searchHistory');
  if (box && !box.hidden) showSearchHistory();
});
// 点面板外部收起；内部（历史项/清空/删除/字段菜单）交给下面的点击委托处理
document.addEventListener('mousedown', e => {
  if (!e.target.closest?.('.search-wrap')) hideSearchHistory();
  else if (!e.target.closest?.('#searchFieldBtn') && !e.target.closest?.('#searchFieldMenu')) closeSearchFieldMenu();
}, true);
// 历史项点击：填入搜索框并立即搜索；历史词只记综合搜索，点回时回到综合字段
document.addEventListener('click', e => {
  const del = e.target.closest?.('[data-shdel]');
  if (del) { e.stopPropagation(); e.preventDefault(); removeSearchHistory(del.dataset.shdel); return; }
  if (e.target.closest?.('[data-shclear]')) { e.stopPropagation(); e.preventDefault(); clearSearchHistory(); return; }
  const tagOpt = e.target.closest?.('[data-shtag]');
  if (tagOpt) {
    e.stopPropagation(); e.preventDefault();
    insertSearchTag(tagOpt.dataset.shtag);
    return;
  }
  const opt = e.target.closest?.('#searchFieldMenu [data-searchfield]');
  if (opt) {
    e.stopPropagation(); e.preventDefault();
    state.searchField = opt.dataset.searchfield || '';
    closeSearchFieldMenu();
    syncSearchBox();
    if (state.q) executeSearch(state.q, true);
    return;
  }
  if (e.target.closest?.('#searchFieldBtn')) {
    e.stopPropagation(); e.preventDefault();
    const menu = $('#searchFieldMenu');
    if (menu && !menu.hidden) closeSearchFieldMenu();
    else openSearchFieldMenu();
    return;
  }
  const item = e.target.closest?.('[data-shterm]');
  if (item) {
    e.stopPropagation(); e.preventDefault();
    const q = item.dataset.shterm, si = $('#searchInput');
    si.value = q;
    state.searchField = '';
    syncSearchFieldBtn();
    hideSearchHistory();
    executeSearch(q, true);
  }
}, true);

/* 搜索是显式确认操作：输入期间一律处于「待准备」状态，不自动请求、不写历史、不改视图/hash。
 * 只有按 Enter（非输入法组词态）或点历史项才真正发起搜索。 */
let searchComposing = false;
const searchInput = $('#searchInput');
/** 顶部搜索框的就地过滤范围：这些列表页搜索时留在当前页、只过滤当前库/收藏夹/标签范围；
 *  首页/详情/失败库/历史等其他页面仍进「搜索结果」页搜全库。 */
const INPLACE_SEARCH_VIEWS = ['library', 'folder', 'favorites', 'collection', 'tag', 'search'];
/** 当前页面的范围参数（与 go() 的 extra 同形），保留当前正在看的库文件夹 / 收藏夹 / 标签。 */
function searchScopeExtra(v = state.view) {
  if (v === 'folder') return { folderPath: state.folderPath };
  if (v === 'collection') return { collectionId: state.collectionId };
  if (v === 'tag') return { tag: state.tag, tagField: state.tagField || 'tags' };
  return {};
}
/** 执行一次关键词搜索：有范围的列表页就地过滤当前范围；其他页进搜索结果页搜全库。 */
function executeSearch(q, force = false) {
  const v = state.view;
  const scoped = INPLACE_SEARCH_VIEWS.includes(v);
  if (scoped && state.q === q && !force) return;
  state.searchPulse = true; // 刚确认搜索：渲染完成后结果区淡入一次
  const field = state.searchField || '';
  if (scoped) {
    const extra = { ...searchScopeExtra(v), q, searchField: field };
    go(v, extra);
  } else {
    // 走 go()：压入导航历史、清掉推荐阅读链、更新 hash。
    go('search', { q, searchField: field });
  }
  // 字段搜索不写历史：历史词只对应综合搜索，点回历史项会回到综合字段
  if (!field) pushSearchHistory(q);
}
/** 当前列表页带就地搜索词时，空词确认＝清掉过滤并留在当前页（标签页退回该标签、搜索页回本地库）。 */
function clearScopedSearch() {
  if (!state.q || !INPLACE_SEARCH_VIEWS.includes(state.view)) return;
  if (state.view === 'search') { go('library'); return; }
  go(state.view, searchScopeExtra());
}
function submitSearch() {
  const q = (searchInput?.value || '').trim();
  hideSearchHistory();
  closeSearchFieldMenu();
  if (!q) {
    if (state.view === 'search') go('library'); // 在搜索页确认空词 = 退出搜索
    else clearScopedSearch();
    return;
  }
  executeSearch(q);
}
searchInput.addEventListener('keydown', e => {
  // 输入法组词中的 Enter 是选词，不能当作确认搜索；keyCode 229 兼容旧内核。
  if (e.key !== 'Enter' || e.isComposing || searchComposing || e.keyCode === 229) return;
  e.preventDefault();
  submitSearch();
});
searchInput.addEventListener('compositionstart', () => { searchComposing = true; });
searchInput.addEventListener('compositionend', () => {
  searchComposing = false;
  const box = $('#searchHistory');
  if (box && !box.hidden) showSearchHistory(); // 组词上屏后再按最终文本重判下拉
});
// 放大镜图标点击 = 按 Enter 确认搜索（同一 submitSearch 入口，不改图样，仅赋能）。
// 命中层 .search-go 透明覆盖图标；先回焦输入框再提交：提交后焦点留在输入框可继续编辑，
// focus 触发的历史面板由 submitSearch 统一收起。
const searchGo = $('.search-go');
searchGo?.addEventListener('click', () => {
  searchInput?.focus();
  submitSearch();
});
renderSearchFieldMenu();
