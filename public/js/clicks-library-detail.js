/* IceDay 前端 · clicks-library-detail.js
 * 全局点击委托（2/4）：详情/回收站、多选批量、转发、合集、章节/收藏/书评/标签、分页/排序/书库启停。
 * 由 ui-events.js 拆分而来，经 window.IceDay.clicks.libraryDetail 暴露；加载顺序见 public/index.html。
 */
'use strict';

window.IceDay = window.IceDay || {};
window.IceDay.clicks = window.IceDay.clicks || {};

window.IceDay.clicks.libraryDetail = async (btn, d, e) => {
  if (d.detail) {
    // 推荐卡片里的「详情」按钮：同样记录降权，来源批次的作品在目标详情里权重 -10。
    if (e.target instanceof Element && e.target.closest('#recViewport')) markRecNav(d.detail);
    await go('detail', { comicId: d.detail });
    return true;
  }
  if (d.delcomic) { await deleteComic(d.delcomic); return true; }
  if (d.restore) { await restoreRecycle([d.restore]); return true; }
  if (d.purge) { await purgeRecycle([d.purge]); return true; }
  if (btn.id === 'restoreAll') { await restoreRecycle(state.recycle.items.filter(x => !x.orphan).map(x => x.id)); return true; }
  if (btn.id === 'emptyRecycle') { await purgeRecycle(null); return true; }
  if (d.sel) { toggleSelect(d.sel); return true; }
  if (btn.id === 'selectBtn') {
    if (state.selectMode) { exitSelectMode(); return true; }
    // 右上角「选择」按当前页面决定选择模式：失败库带「重抓/移出」，检视库带「移出重复检视库/删除」，其余走通用模式
    enterSelectMode(isFailedFolder() ? 'failed' : window.IceDayDuplicates?.isOpen?.() ? 'dup' : 'delete');
    return true;
  }
  if (btn.id === 'exitSelect') { exitSelectMode(); return true; }
  if (btn.id === 'selAll') {
    document.querySelectorAll('.card.selectable').forEach(el => state.selected.add(el.dataset.sel));
    updateSelectionUI();
    return true;
  }
  if (btn.id === 'delSelected') { await deleteSelected(); return true; }
  if (btn.id === 'moveSelected') { await moveSelected(); return true; }
  if (btn.id === 'compressSelected') { await compressSelected(); return true; }
  if (d.fwdcontents) { await showForwardContents(d.fwdcontents); return true; }
  if (d.fwdreveal) { await revealForward(d.fwdreveal); return true; }
  if (d.fwddel) { await deleteForwardItem(d.fwddel); return true; }
  if (btn.id === 'bundleSelected') { await bundleFromSelection(); return true; }
  if (btn.id === 'bundlePick') { await startBundlePlay(state.detail); return true; }
  if (d.bundlefromstart) { await startBundlePlay(state.detail, 0); return true; }
  if (btn.id === 'bundleSelect') { openBundleEpisodePicker(state.detail); return true; }
  if (btn.id === 'bundleEdit') { openBundleEditor(state.detail?.id); return true; }
  if (btn.id === 'bundleDissolve') { await dissolveCurrentBundle(); return true; }
  if (btn.id === 'makeBundle') { openBundleEditor('', state.detail?.id); return true; }
  if (btn.id === 'openLocalPath') {
    try { await api('/api/comics/reveal', { method: 'POST', body: { id: state.detail?.id } }); }
    catch (err) { toast(err.message); }
    return true;
  }
  if (d.bundlegoto) { await go('detail', { comicId: d.bundlegoto }); return true; }
  // 从合集详情点分册：允许进那一部自己的详情（fromBundle 标记豁免成员重定向）。
  // 刚拖过分册卡片（卡扣切换）时松手会补一次 click，这里吃掉，避免误进某一部。
  if (d.bundlepart) {
    if (performance.now() - (state._bundleDragAt || 0) < 400) return true;
    await go('detail', { comicId: d.bundlepart, fromBundle: true });
    return true;
  }
  if (d.badd) {
    const dr = state.bundleDraft;
    if (dr && !dr.ids.includes(d.badd)) { dr.ids.push(d.badd); paintBundleChosen(); paintBundleCandidates(); }
    return true;
  }
  if (d.bmove) {
    const dr = state.bundleDraft;
    if (!dr) return true;
    const i = Number(d.bmove), j = i + Number(d.dir);
    if (j < 0 || j >= dr.ids.length) return true;
    [dr.ids[i], dr.ids[j]] = [dr.ids[j], dr.ids[i]];
    paintBundleChosen();
    return true;
  }
  if (d.bremove) {
    const dr = state.bundleDraft;
    if (!dr) return true;
    dr.ids.splice(Number(d.bremove), 1);
    // 编辑合集时移到只剩 1 部（或全部移出）：合集已不成立，自动按「完成」解散，
    // 不再拦着让用户「至少保留两部」。新建合集仍可继续挑选作品。
    if (dr.editId && dr.ids.length < 2) { await saveBundle(); return true; }
    paintBundleChosen(); paintBundleCandidates();
    return true;
  }
  if (d.chapter !== undefined) { await openReader(state.detail.id, Number(d.chapter)).catch(x => toast(x.message)); return true; }
  if (d.fav) { await toggleFavorite(d.fav, e); return true; }
  if (d.delreview) {
    await api(`/api/comics/${state.detail.id}/review/${d.delreview}`, { method: 'DELETE' });
    state.reviewEditing = '';
    await render();
    toast('删除成功：书评已删除');
    return true;
  }
  // 合集标签编辑：同步到合集内每一部分册（有旧值的改/删，没有的补上）。
  if (d.bundledel || d.bundleedit) {
    const kind = d.delkind || 'tags';
    const label = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' }[kind] || '标签';
    const url = `/api/comics/${state.detail.id}/bundleMeta`;
    if (d.bundledel) {
      const choice = await askDeleteTagOptions([{ field: kind, names: [d.bundledel] }], '<b>这个合集的所有分册</b>');
      if (!choice) return true;
      if (choice.ignore) {
        const r = await markTagsIgnored([{ field: kind, names: [d.bundledel] }]);
        await refreshBootMeta(); await render(); toast(`已把「${d.bundledel}」标记为无效标签：全库 ${r.comics} 部作品共清除 ${r.removed} 处`);
        return true;
      }
      const r = await api(url, { method: 'POST', body: { op: 'remove', field: kind, value: d.bundledel } });
      await refreshBootMeta(); await render(); toast(`已从 ${r.changed} 部分册删除「${d.bundledel}」`);
      return true;
    }
    promptModal('修改' + label, '新名称', d.bundleedit, async v => {
      const r = await api(url, { method: 'POST', body: { op: 'rename', field: kind, from: d.bundleedit, to: v } });
      await refreshBootMeta(); await render(); toast(`已把「${d.bundleedit}」改为「${v}」，同步到 ${r.changed} 部分册`);
    });
    return true;
  }
  if (d.deltag) {
    const kind = d.delkind || 'tags';
    const choice = await askDeleteTagOptions([{ field: kind, names: [d.deltag] }], '<b>这部作品</b>');
    if (!choice) return true;
    if (choice.ignore) {
      const r = await markTagsIgnored([{ field: kind, names: [d.deltag] }]);
      await refreshBootMeta(); await render(); toast(`已把「${d.deltag}」标记为无效标签：全库 ${r.comics} 部作品共清除 ${r.removed} 处`);
      return true;
    }
    const cur = (state.detail[kind] || []).filter(x => x !== d.deltag);
    await api(`/api/comics/${state.detail.id}/meta`, { method: 'POST', body: { [kind]: cur } });
    await refreshBootMeta(); await render(); toast('删除成功：已删除「' + d.deltag + '」');
    return true;
  }
  if (d.searchtag) { await go('tag', { tag: d.searchtag, tagField: d.kind || 'tags' }); return true; }
  if (d.unpin) {
    await api('/api/pin-tags?tag=' + encodeURIComponent(d.unpin) + '&field=' + encodeURIComponent(d.unpinf || ''), { method: 'DELETE' });
    state.boot.pinTags = (await api('/api/bootstrap')).pinTags || [];
    await render();
    toast('删除成功：已移除快捷入口「' + d.unpin + '」');
    return true;
  }
  if (d.tag && !d.del) { await go('tag', { tag: d.tag, tagField: d.tagfield || 'shelfTags' }); return true; }
  if (d.del) {
    await api('/api/shelf-tags?tag=' + encodeURIComponent(d.del), { method: 'DELETE' });
    state.boot.shelfTags = (await api('/api/bootstrap')).shelfTags;
    await render();
    toast('删除成功：已删除标签「' + d.del + '」');
    return true;
  }
  if (d.gotopage) { await gotoPage(d.gotopage); return true; }
  if (btn.id === 'pageJumpBtn') { await jumpToPage($('#pageJump').value); return true; }
  if (d.sort) { state.sort = d.sort; if (pagedView()) state.page = 1; closeMenus(); await render(); return true; }
  if (d.rebindfolder) {
    try {
      const picked = await api('/api/fs/pick-folder', { method: 'POST', body: {} });
      if (picked.canceled || !picked.path) return true;
      const r = await api('/api/library/rebind', { method: 'POST', body: { oldPath: d.rebindfolder, newPath: picked.path } });
      await window.bootstrap(); await window.render();
      window.toast(`已重新定位书库，更新 ${r.comics} 条记录（${r.matched}/${r.total} 部作品就绪）`);
    } catch (err) { window.toast(err.message); } return true;
  }
  if (d.togglefolder) {
    const r = await api('/api/library/enabled', { method: 'POST', body: { path: d.togglefolder, enabled: d.enable === '1' } });
    await bootstrap(); toast(r.enabled ? '已启用该书库，作品重新显示' : '已停用该书库，作品暂时隐藏（文件与设置都保留）'); await render(); return true;
  }
  if (d.rmfolder) {
    if (!confirm('移除该书库及其中的漫画记录？本地文件不会被删除。')) return true;
    const r = await api('/api/library/remove', { method: 'POST', body: { path: d.rmfolder } });
    toast(`已移除 ${r.removed} 部记录`); await bootstrap(); await render(); return true;
  }
  if (d.addfield) { if (['tags', 'authors', 'characters', 'works'].includes(d.addfield)) openAddTagModal(d.addfield); return true; }
  if (btn.id === 'addTagBtn') { openTagPicker(); return true; }
  return false;
};
