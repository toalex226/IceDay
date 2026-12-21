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
    clearTimeout(searchTimer);
    go('search', { q });
    pushSearchHistory(q);
  }
}, true);

let searchTimer;
let searchComposing = false;
const searchInput = $('#searchInput');
function scheduleSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    const q = (searchInput?.value || '').trim();
    // 已经停在搜索结果页：只换关键词，不重复压栈（否则每敲一个字都进一次历史）。
    if (state.view === 'search') {
      if (!q) return go('library'); // 清空关键词 = 退出搜索
      state.q = q; updateHash(); renderNav(); render();
      pushSearchHistory(q); // 记录搜索词（含换词）
      return;
    }
    if (!q) return; // 不在搜索页又没有关键词：什么都不做
    // 必须走 go()：压入导航历史、清掉推荐阅读链、更新 hash。
    // 之前这里直接改 state.view，导致详情→另一部→搜索→再点作品后，
    // 「返回」会跳过搜索界面（栈里没有它）并残留上一条阅读链。
    go('search', { q });
    pushSearchHistory(q);
  }, 220);
}
$('#searchInput').addEventListener('compositionstart', () => {
  // 输入法开始组词：input 里是尚未确认的预编辑文本（如拼音），不能触发搜索或写入历史。
  searchComposing = true;
  clearTimeout(searchTimer);
});
$('#searchInput').addEventListener('compositionend', () => {
  // 候选词已确认，按最终提交的文本走正常的防抖搜索。
  searchComposing = false;
  scheduleSearch();
});
$('#searchInput').addEventListener('input', e => {
  if (searchComposing || e.isComposing) {
    // 组词期间的 input 事件不能当成搜索词；同时取消此前已排队的搜索。
    clearTimeout(searchTimer);
    return;
  }
  scheduleSearch();
});
