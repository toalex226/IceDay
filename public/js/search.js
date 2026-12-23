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
function searchHistoryList() {
  const arr = state.boot?.settings?.searchHistory;
  return Array.isArray(arr) ? arr.filter(x => typeof x === 'string' && x.trim()) : [];
}
function renderSearchHistory() {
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
function showSearchHistory() { renderSearchHistory(); }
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
$('#searchInput').addEventListener('focus', showSearchHistory);
$('#searchInput').addEventListener('click', showSearchHistory); // 已聚焦时再点也要弹出
// 点面板外部收起；内部（历史项/清空/删除）交给下面的点击委托处理
document.addEventListener('mousedown', e => {
  if (!e.target.closest?.('.search-wrap')) hideSearchHistory();
}, true);
// 历史项点击：填入搜索框并立即搜索；删除/清空各自处理
document.addEventListener('click', e => {
  const del = e.target.closest?.('[data-shdel]');
  if (del) { e.stopPropagation(); e.preventDefault(); removeSearchHistory(del.dataset.shdel); return; }
  if (e.target.closest?.('[data-shclear]')) { e.stopPropagation(); e.preventDefault(); clearSearchHistory(); return; }
  const item = e.target.closest?.('[data-shterm]');
  if (item) {
    e.stopPropagation(); e.preventDefault();
    const q = item.dataset.shterm, si = $('#searchInput');
    si.value = q;
    hideSearchHistory();
    if (!(state.view === 'search' && state.q === q)) state.searchPulse = true;
    go('search', { q });
    pushSearchHistory(q);
  }
}, true);

/* 搜索是显式确认操作：输入期间一律处于「待准备」状态，不自动请求、不写历史、不改视图/hash。
 * 只有按 Enter（非输入法组词态）或点历史项才真正发起搜索。 */
let searchComposing = false;
const searchInput = $('#searchInput');
function submitSearch() {
  const q = (searchInput?.value || '').trim();
  hideSearchHistory();
  if (!q) {
    if (state.view === 'search') go('library'); // 在搜索页确认空词 = 退出搜索
    return;
  }
  if (state.view === 'search' && state.q === q) return; // 同词重复确认不重复压栈/请求
  state.searchPulse = true; // 刚确认搜索：渲染完成后结果区淡入一次
  // 走 go()：压入导航历史、清掉推荐阅读链、更新 hash。
  go('search', { q });
  pushSearchHistory(q);
}
searchInput.addEventListener('keydown', e => {
  // 输入法组词中的 Enter 是选词，不能当作确认搜索；keyCode 229 兼容旧内核。
  if (e.key !== 'Enter' || e.isComposing || searchComposing || e.keyCode === 229) return;
  e.preventDefault();
  submitSearch();
});
searchInput.addEventListener('compositionstart', () => { searchComposing = true; });
searchInput.addEventListener('compositionend', () => { searchComposing = false; });
// 放大镜图标点击 = 按 Enter 确认搜索（同一 submitSearch 入口，不改图样，仅赋能）。
// 命中层 .search-go 透明覆盖图标；先回焦输入框再提交：提交后焦点留在输入框可继续编辑，
// focus 触发的历史面板由 submitSearch 统一收起。
const searchGo = $('.search-go');
searchGo?.addEventListener('click', () => {
  searchInput?.focus();
  submitSearch();
});
