/* IceDay 前端 · reader-bookmarks.js
 * 阅读器：页码范围、书签状态同步与书签弹窗。由 reader-ui.js 拆分而来。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 书签 ---------------- */
/** 当前屏幕显示的页码范围（双页习惯下为一组）。 */
function readerPageRange() {
  const step = habitStep(), last = reader.comic.pageUrls.length - 1;
  return [reader.index, Math.min(reader.index + step - 1, last)];
}
function bookmarksForReader() {
  if (!reader) return [];
  const [a, b] = readerPageRange();
  return (state.boot?.bookmarks || []).filter(x => x.comicId === reader.comic.id && x.page >= a && x.page <= b);
}
function updateBookmarkBtn() {
  const b = $('#rBookmark'); if (!b || !reader) return;
  const list = bookmarksForReader();
  b.classList.toggle('active', !!list.length);
  b.textContent = list.length ? '书签 ✓' : '书签';
  b.title = list.length ? '书签原因：' + (list[0].reason || '未填写') : '为当前页添加书签';
}
/** 书签变更后同步导航计数、阅读器按钮与书签页。 */
function refreshBookmarks(items) {
  if (items) state.boot.bookmarks = items;
  state.boot.stats.bookmarks = (state.boot.bookmarks || []).length;
  renderNav(); updateBookmarkBtn();
  if (state.view === 'bookmarks') render();
}
function openBookmarkModal(presetPage) {
  if (!reader) return;
  const [a, b] = readerPageRange();
  const pages = []; for (let i = a; i <= b; i++) pages.push(i);
  // 右键菜单可指定任意一页（如向下连续阅读时屏外的页），不在当前屏范围也补进候选并预选。
  const want = Number.isInteger(presetPage) && presetPage >= 0 && presetPage < reader.comic.pageUrls.length ? presetPage : null;
  if (want !== null && !pages.includes(want)) { pages.push(want); pages.sort((x, y) => x - y); }
  const existing = (state.boot?.bookmarks || []).filter(x => x.comicId === reader.comic.id);
  const find = p => existing.find(x => x.page === p);
  const inRange = existing.filter(x => x.page >= a && x.page <= b);
  let sel = want !== null ? want : inRange.length ? inRange[0].page : a;
  modal('书签', `<div class="hint" style="margin:0 0 10px">作品：${esc(reader.comic.title)}</div>
    <div class="bm-pages">${pages.map(p => `<button class="bm-page" data-bmpage="${p}">第 ${p + 1} 页${find(p) ? ' · 已有书签' : ''}</button>`).join('')}</div>
    <div class="bm-form"><label>做书签的原因</label><textarea id="bmReason" placeholder="例如：这一页的分镜很棒…"></textarea></div>`,
    `<button class="btn danger small" id="bmRemove">移除书签</button><span class="spacer"></span>
     <button class="btn small" data-close>取消</button><button class="btn primary small" id="bmSave">添加书签</button>`, true);
  const sync = () => {
    document.querySelectorAll('.bm-page').forEach(el => el.classList.toggle('active', Number(el.dataset.bmpage) === sel));
    const b = find(sel);
    $('#bmReason').value = b?.reason || '';
    $('#bmRemove').disabled = !b;
    $('#bmSave').textContent = b ? '保存修改' : '添加书签';
  };
  document.querySelectorAll('.bm-page').forEach(el => el.onclick = () => { sel = Number(el.dataset.bmpage); sync(); });
  $('#bmSave').onclick = async () => {
    try {
      const r = await api('/api/bookmarks', { method: 'POST', body: { comicId: reader.comic.id, page: sel, reason: $('#bmReason').value.trim() } });
      closeModal(); refreshBookmarks(r.items);
      toast(find(sel) ? '书签原因已更新' : `已在第 ${sel + 1} 页添加书签`);
    } catch (e) { toast(e.message); }
  };
  $('#bmRemove').onclick = async () => {
    const b = find(sel); if (!b) return;
    try {
      const r = await api('/api/bookmarks?id=' + encodeURIComponent(b.id), { method: 'DELETE' });
      closeModal(); refreshBookmarks(r.items); toast('书签已移除');
    } catch (e) { toast(e.message); }
  };
  sync();
}
/** 离屏构造本屏 1~2 张 img；decode() 完成后再挂进 #rPages，旧图全程不被销毁。 */
