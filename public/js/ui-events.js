/* IceDay 前端 · ui-events.js
 * 全局 UI 事件入口：焦点刷新、滚轮拦截、收藏夹流程，以及全局点击委托分发器。
 * 具体点击分支按原优先级拆分在 clicks-nav-reader.js / clicks-library-detail.js / clicks-settings-tags.js / clicks-settings-misc.js。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

// 回到窗口/标签页时静默刷新详情：外部改动或阅读产生的进度、收藏等能即时显示。
// 节流避免频繁切换造成重复请求；refreshDetail 内部还会判断编辑态/弹窗/阅读器。
// 节流窗口内再次切回会补排一次（trailing），避免快速连续操作时第二次切回被整个吞掉。
let lastFocusRefresh = 0, focusRefreshTimer = null;
function refreshDetailOnFocus() {
  if (state.view !== 'detail' || !state.comicId) return;
  const now = Date.now();
  if (now - lastFocusRefresh >= 1500) {
    lastFocusRefresh = now;
    focusRefreshTimer = null;
    refreshDetail();
    return;
  }
  if (focusRefreshTimer) return; // 已排了补刷新，等它执行即可
  focusRefreshTimer = setTimeout(() => {
    focusRefreshTimer = null;
    lastFocusRefresh = Date.now();
    refreshDetail();
  }, 1500 - (now - lastFocusRefresh));
}
window.addEventListener('focus', refreshDetailOnFocus);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshDetailOnFocus(); });
// 「返回刚才阅读」是一次性提示：无视它、翻页或继续任何操作（点击别处 / 按键 / 滚轮）都撤销
['pointerdown', 'keydown', 'wheel'].forEach(t => document.addEventListener(t, e => {
  if (!state.recReturn) return;
  if (e.target instanceof Element && e.target.closest('#recReturnHint')) return;
  clearRecReturn();
}, true));
// 双保险：Electron 默认把 Ctrl+滚轮当作整页缩放，阅读器打开时捕获阶段统一取消，
// 保证任何位置按 Ctrl 滚轮都只影响漫画画面（画面内的缩放由 #rStage 的 onwheel 执行）。
document.addEventListener('wheel', e => {
  if ((e.ctrlKey || e.metaKey) && reader) e.preventDefault();
}, { passive: false, capture: true });
/** 新建收藏夹：侧栏「＋」、收藏夹标题行右键、收藏夹项右键菜单共用同一流程。 */
function newCollectionFlow() {
  return promptModal('新建收藏夹', '收藏夹名称', '', async v => {
    try {
      const r = await api('/api/collections', { method: 'POST', body: { name: v } });
      state.boot.collections = r.collections; state.expanded.favorites = true;
      renderNav(); await render(); toast('已创建收藏夹「' + v + '」');
    } catch (e) { toast(e.message); }
  });
}
/** 重命名收藏夹（仅自建；默认收藏夹内置不可改名）。 */
function renameCollectionFlow(id) {
  const c = (state.boot?.collections || []).find(x => x.id === id);
  if (!c) return toast('收藏夹不存在，请刷新后重试');
  if (c.builtin) return toast('默认收藏夹不能重命名');
  return promptModal('重命名收藏夹', '收藏夹名称', c.name || '', async v => {
    try {
      const r = await api('/api/collections/rename', { method: 'POST', body: { id, name: v } });
      state.boot.collections = r.collections;
      renderNav();
      if (state.view === 'collection' && state.collectionId === id) await render();
      toast('收藏夹已重命名为「' + v + '」');
    } catch (e) { toast(e.message); }
  });
}
/** 删除收藏夹（仅自建；其中收藏的作品移回默认收藏夹，作品与书评保留）。 */
function deleteCollectionFlow(id) {
  const c = (state.boot?.collections || []).find(x => x.id === id);
  if (!c) return toast('收藏夹不存在，请刷新后重试');
  if (c.builtin) return toast('默认收藏夹不能删除');
  return askConfirm('删除收藏夹', `<div style="font-size:13px;color:#666;line-height:1.9">删除收藏夹「${esc(c.name || '')}」后，其中的 ${c.count || 0} 部作品会移回默认收藏夹，作品与书评都会保留。</div>`, '删除收藏夹').then(async yes => {
    if (!yes) return;
    try { const r = await api('/api/collections?id=' + encodeURIComponent(id), { method: 'DELETE' }); state.boot.collections = r.collections; await bootstrap(); if (state.view === 'collection' && state.collectionId === id) return go('favorites', {}, true); await render(); toast('收藏夹已删除'); }
    catch (e) { toast(e.message); }
  });
}
// P3 前端边界：侧栏「＋」与收藏夹右键菜单共用的三条收藏夹流程，对外经命名空间暴露，避免新增跨文件全局调用点。
window.IceDay = window.IceDay || {};
window.IceDay.actionsCollection = { newCollectionFlow, renameCollectionFlow, deleteCollectionFlow };
document.addEventListener('click', async e => {
  const t = e.target;
  // 点按钮/标签时清掉可能残留的文字选区，避免按钮文字留下灰底“被选中”的样子
  if (t.closest('button,.btn,.chip,.tag-chip,.nav-item,.page-btn,.detail-edit-title,.path-btn,.br-btn,[role="button"]')) {
    const sel = window.getSelection?.();
    if (sel && !sel.isCollapsed) sel.removeAllRanges();
  }
  if (suppressClick) { suppressClick = false; return; }
  if (t.closest('.reader-menu') && !t.closest('button')) return;
  const btn = t.closest('button,[data-read],[data-recread],[data-sel],[data-tag],[data-unpin],[data-dir],[data-sort],[data-del],[data-detail],[data-searchtag],[data-deltag],[data-bundledel],[data-bundleedit],[data-chapter],[data-delreview],[data-addfield],[data-rmfolder],[data-rebindfolder],[data-back],[data-delcomic],[data-restore],[data-purge],[data-folder],[data-collection],[data-expand],[data-addcollection],[data-delcollection],[data-applytheme],[data-deltheme],[data-preset],[data-readerpreset],[data-readertheme],[data-bmread],[data-bmedit],[data-bmdel],[data-bmlayout],[data-gotopage],[data-dupcompare],[data-duprestore],[data-dupdelete],[data-failedrestore],[data-basepreset],[data-bundlepart],[data-bundlegoto],[data-bmove],[data-bremove],[data-badd],[data-igndel],[data-coverrotate],[data-covermirror],[data-picktag],[data-exportreveal],[data-exportdel]');
  if (!btn) { closeMenus(); return; }
  const d = btn.dataset;
  const clicks = window.IceDay.clicks || {};
  // 严格按原文件顺序分发：先命中先返回，async 处理器必须 await（Promise 恒为真）。
  if (await clicks.navReader?.(btn, d, e)) return;
  if (await clicks.libraryDetail?.(btn, d, e)) return;
  if (await clicks.settingsTags?.(btn, d, e)) return;
  await clicks.settingsMisc?.(btn, d, e);
});
