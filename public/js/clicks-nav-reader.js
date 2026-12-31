/* IceDay 前端 · clicks-nav-reader.js
 * 全局点击委托（1/4）：和谐模式、设置分类、详情编辑、导航/书库/收藏夹、检视/失败库、阅读入口、封面变换、书签、阅读器工具栏与背景方案。
 * 由 ui-events.js 拆分而来，经 window.IceDay.clicks.navReader 暴露；加载顺序见 public/index.html。
 */
'use strict';

window.IceDay = window.IceDay || {};
window.IceDay.clicks = window.IceDay.clicks || {};

window.IceDay.clicks.navReader = async (btn, d, e) => {
  if (btn.id === 'harmonyToggle') { await toggleHarmony(); return true; }
  if (d.settingscat) {
    const prevCat = state.harmonySettingCat;
    if (d.settingscat === 'about' && prevCat !== 'about' && typeof noteAboutEnter === 'function') noteAboutEnter(prevCat);
    state.harmonySettingCat = d.settingscat;
    applySettingsCategory(true);
    return true;
  }
  if (btn.id === 'harmonyQaAdd') {
    const box = $('#harmonyQaRows');
    if (!box) return true;
    const rows = box.querySelectorAll('.qa-row');
    if (rows.length >= HARMONY_QA_MAX) { toast(`最多 ${HARMONY_QA_MAX} 道密保问题`); return true; }
    box.insertAdjacentHTML('beforeend', harmonyQaRowHtml(rows.length, ''));
    syncQaRows();
    box.querySelector('.qa-row:last-child .qa-q')?.focus();
    return true;
  }
  if (d.qadel !== undefined) {
    const rows = document.querySelectorAll('#harmonyQaRows .qa-row');
    if (rows.length <= 1) { toast('至少保留一道密保问题'); return true; }
    btn.closest('.qa-row')?.remove();
    syncQaRows();
    return true;
  }
  if (btn.id === 'harmonySaveQa') { await saveHarmonyQa(); return true; }
  if (btn.id === 'harmonySetPass') { await openHarmonyPasswordSetup(); return true; }
  if (btn.id === 'harmonyClearPass') { await clearHarmonyPassword(); return true; }
  if (btn.id === 'detailEditToggle') { await toggleDetailEdit(); return true; }
  if (btn.id === 'detailEditSave') { await saveDetailEdit(); return true; }
  if (btn.id === 'detailPickAll') { selectAllPicks(); return true; }
  if (btn.id === 'detailPickNone') { clearDetailPicks(); return true; }
  if (btn.id === 'detailPickDelete') { await deletePickedTags(); return true; }
  if (d.picktag) { toggleDetailPick(d.pickfield, d.picktag); return true; }
  if (btn.id === 'detailEditCancel') { cancelDetailEdit(); return true; }
  if ('close' in d || btn.classList.contains('modal-close')) { closeModal(); return true; }
  if (btn.id === 'editProfile') { startProfileEdit(); return true; }
  if (btn.dataset.view === 'home') { await navHome(); return true; }
  if (btn.dataset.view) {
    const v = btn.dataset.view;
    if (btn.closest('.sidebar')) await navSidebar('view:' + v, state.view === v, () => go(v));
    else await go(v);
    return true;
  }
  if (d.expand) { state.expanded[d.expand] = !state.expanded[d.expand]; renderNav(); return true; }
  if ('addcollection' in d) { window.IceDay.actionsCollection.newCollectionFlow(); return true; }
  if (d.delcollection) { window.IceDay.actionsCollection.deleteCollectionFlow(d.delcollection); return true; }
  if (d.folder) {
    state.expanded.library = true;
    const key = 'folder:' + d.folder, same = state.view === 'folder' && state.folderPath === d.folder;
    if (btn.closest('.sidebar')) await navSidebar(key, same, () => go('folder', { folderPath: d.folder }));
    else await go('folder', { folderPath: d.folder });
    return true;
  }
  if (d.collection) {
    state.expanded.favorites = true;
    const key = 'collection:' + d.collection, same = state.view === 'collection' && state.collectionId === d.collection;
    if (btn.closest('.sidebar')) await navSidebar(key, same, () => go('collection', { collectionId: d.collection }));
    else await go('collection', { collectionId: d.collection });
    return true;
  }
  if ('back' in d) { await goBack(); return true; }
  if (d.dupcompare) { await window.IceDayDuplicates?.showCompare?.(d.dupcompare); return true; }
  if (d.dupbundle) { await window.IceDayDuplicates?.toBundle?.(d.dupbundle); return true; }
  if (d.dupdelete) { await window.IceDayDuplicates?.deleteItem?.(d.dupdelete); return true; }
  if (d.duprestore) { await window.IceDayDuplicates?.restoreItem?.(d.duprestore); return true; }
  if (d.failedrestore) { await restoreFailedItems([d.failedrestore]); return true; }
  if (d.basepreset) {
    const inp = $('#setBase'); if (inp) { inp.value = d.basepreset; inp.focus(); }
    toast('已填入 ' + d.basepreset + '，确认后点「保存设置」');
    return true;
  }
  if (btn.id === 'recReturnYes') { const rr = state.recReturn; if (rr) await showRecDetail(rr.comicId); return true; }
  if (btn.id === 'recReturnNo') { clearRecReturn(); return true; }
  if (btn.id === 'failedRetryAll') { await retryFailedItems(); return true; }
  if (btn.id === 'failedRestoreSel') { await restoreFailedItems([...state.selected]); return true; }
  if (btn.id === 'failedRetrySel') { await retryFailedItems([...state.selected]); return true; }
  if (btn.id === 'dupRestoreSel') { await window.IceDayDuplicates?.restoreSelected?.(); return true; }
  if (btn.id === 'failedListBtn') { await openFailedList(); return true; }
  if (btn.id === 'dupScanBtn') { await window.IceDayDuplicates?.offerCleanup?.(true); return true; }
  if (btn.id === 'failedOpenBtn') { await openFailedLocation(); return true; }
  if (d.recread) { markRecNav(d.recread); await openRecommended(d.recread); return true; }
  // 合集是虚拟作品、没有可阅读的页面：点卡片主体应进合集详情选分册，而不是尝试阅读。
  if (d.read) {
    const rc = knownComic(d.read);
    if (rc && rc.isBundle) { await go('detail', { comicId: d.read }); return true; }
    await openReader(d.read).catch(x => toast(x.message));
    return true;
  }
  if (d.readfrom0) { await openReader(d.readfrom0, 0).catch(x => toast(x.message)); return true; }
  if (d.clearprogress) { await clearReadProgress(d.clearprogress); return true; }
  if (d.coverrotate) {
    const c = (state.detail?.id === d.coverrotate ? state.detail : knownComic(d.coverrotate)) || state.detail;
    const step = d.coverdir === 'left' ? 270 : 90;
    await setCoverTransform(d.coverrotate, { rotate: (coverState(c).rot + step) % 360 });
    return true;
  }
  if (d.covermirror) {
    const c = (state.detail?.id === d.covermirror ? state.detail : knownComic(d.covermirror)) || state.detail;
    await setCoverTransform(d.covermirror, { mirror: !coverState(c).mirror });
    return true;
  }
  if (d.bmread) { await openBookmark(d.bmread); return true; }
  if (d.bmedit) { await editBookmarkReason(d.bmedit); return true; }
  if (d.bmdel) { await deleteBookmark(d.bmdel); return true; }
  if (d.bmlayout) {
    if (d.bmlayout !== bookmarkLayout()) {
      try {
        const r = await api('/api/settings', { method: 'POST', body: { bookmarkLayout: d.bmlayout } });
        state.boot.settings = r.settings;
      } catch (err) { toast('保存排布失败：' + err.message); return true; }
      state.page = 1; // 切换排布后回到第 1 页，避免停在较深页码看不清当前布局
    }
    await render();
    return true;
  }
  if (d.preset) { setReaderColor(d.preset); return true; }
  if (d.deltheme) {
    const r = await api('/api/reader-themes?id=' + encodeURIComponent(d.deltheme), { method: 'DELETE' });
    state.boot.readerThemes = r.themes; state.boot.settings.readerThemeId = '';
    $('#themeList').innerHTML = themeChips(); toast('方案已删除'); return true;
  }
  if (d.applytheme || d.readertheme) { await applyReaderTheme(d.applytheme || d.readertheme); return true; }
  if (btn.id === 'saveTheme') {
    const name = $('#themeName').value.trim(); if (!name) { toast('请输入方案名称'); return true; }
    try {
      const r = await api('/api/reader-themes', { method: 'POST', body: { name, color: currentBg() } });
      state.boot.readerThemes = r.themes;
      await applyReaderTheme(r.theme.id);
      $('#themeName').value = '';
      toast('方案「' + name + '」已保存');
    } catch (err) { toast(err.message); }
    return true;
  }
  if (btn.id === 'rZoomInfo') { resetZoom(); return true; }
  if (btn.id === 'rBookmark') { openBookmarkModal(); return true; }
  if (btn.id === 'rHabit') { openReaderHabitMenu(btn); return true; }
  if (d.habitpages) { await applyComicHabit(habitIdFrom(d.habitpages, habit().direction)); return true; }
  if (d.habitdir) { await applyComicHabit(habitIdFrom(String(habit().pages), d.habitdir)); return true; }
  if (btn.id === 'rHabitReset') { await applyComicHabit(''); return true; }
  if (d.defaulthabitpages || d.defaulthabitdir) { await setDefaultHabit(d.defaulthabitpages, d.defaulthabitdir); return true; }
  if (btn.id === 'rAuto') { openReaderAutoMenu(btn); return true; }
  if (btn.id === 'rAutoToggle') {
    if (autoRead.on) stopAutoRead('已关闭自动阅读');
    else { startAutoRead(); toast(`自动阅读已开启，每 ${autoInterval()} 秒翻一页`); }
    openReaderAutoMenu($('#rAuto'));
    return true;
  }
  if (d.autointerval) { await setAutoInterval(d.autointerval, $('#rAuto')); return true; }
  if (btn.id === 'rAutoApply') { await setAutoInterval($('#rAutoCustom').value, $('#rAuto')); return true; }
  if (btn.id === 'rBg') { openReaderBgMenu(btn); return true; }
  if (d.readerpreset) { setReaderColor(d.readerpreset); return true; }
  return false;
};
