/* IceDay 前端 · ui-events.js
 * 全局 UI 事件：焦点刷新、滚轮、全局点击事件委托（设置/详情/阅读器等按钮分发）。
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
/** 刷新完成汇总弹窗：大字显示成功入库/失败数量，明细非零才列；等用户关掉后返回。 */
async function showRefreshSummaryModal(r) {
  const a = r.archives || {};
  const wm = r.worksMeta || {};
  const rescued = wm.rescued || 0;
  const unfetched = Math.max(0, (r.unfetched || 0) - rescued);
  const scanOk = Math.max(0, (r.added || 0) - unfetched);
  const archOk = a.ok || 0, archFail = a.failed || 0;
  const okCount = scanOk + archOk;
  const failCount = unfetched + archFail;
  const details = [];
  if (archOk) details.push(`压缩包入库 ${archOk} 部`);
  if (archFail) details.push(`压缩包抓取失败 ${archFail} 部`);
  if (a.duplicate) details.push(`压缩包重复跳过 ${a.duplicate} 部`);
  if (a.nocode) details.push(`压缩包无禁漫号跳过 ${a.nocode} 部`);
  if (a.error) details.push(`压缩包解压失败 ${a.error} 部`);
  if (scanOk) details.push(`扫描新增 ${scanOk} 部`);
  if (unfetched) details.push(`扫描未抓取入失败库 ${unfetched} 部`);
  if (r.updated) details.push(`更新 ${r.updated} 部`);
  if (r.restored) details.push(`恢复 ${r.restored} 部`);
  if (r.lost) details.push(`失联 ${r.lost} 部`);
  if (r.cached) details.push(`未变化略过 ${r.cached} 部`);
  const ab = r.autoBundles || {};
  const bundleN = (ab.created || 0) + (ab.migrated || 0) + (ab.updated || 0);
  if (bundleN) details.push(`自动合集 ${bundleN} 个`);
  if (ab.dissolved) details.push(`解散失效自动合集 ${ab.dissolved} 个`);
  // 书库根目录里的作品数据（如 作品数据/作品数据_*.json）只在真的补了元数据或重建了合集时才提示
  if (wm.updated) details.push(`作品数据补充 ${wm.updated} 部`);
  if (rescued) details.push(`作品数据恢复入库 ${rescued} 部`);
  if (wm.bundlesCreated) details.push(`作品数据重建合集 ${wm.bundlesCreated} 个`);
  if (wm.warnings?.length) details.push(`作品数据校验未通过 ${wm.warnings.length} 个（已跳过）`);
  if (r.errors?.length) details.push(`书库扫描失败 ${r.errors.length} 个`);
  const none = okCount === 0 && failCount === 0;
  const body = `<div class="refresh-summary">
    ${none ? '<div class="rs-empty">书库已是最新，没有新增或失败作品</div>' : `
    <div class="rs-cols">
      <div class="rs-col ok"><span class="rs-label">成功入库</span><b class="rs-num">${okCount} 部</b></div>
      <div class="rs-col bad"><span class="rs-label">失败</span><b class="rs-num">${failCount} 部</b></div>
    </div>
    ${failCount > 0 ? '<div class="rs-note">失败作品已移入抓取失败库</div>' : ''}`}
    ${details.length ? `<div class="rs-details">${details.map(x => `<span>${esc(x)}</span>`).join('')}</div>` : ''}
  </div>`;
  await new Promise(resolve => {
    let done = false;
    const finish = () => { if (done) return; done = true; pendingConfirm = null; closeModal(); resolve(); };
    modal('刷新完成', body, '<span class="spacer"></span><button class="btn primary" id="refreshDoneBtn">知道了</button>', true);
    pendingConfirm = finish;
    const b = $('#refreshDoneBtn'); if (b) b.onclick = finish;
  });
}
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
    try { const r = await api('/api/collections?id=' + encodeURIComponent(id), { method: 'DELETE' }); state.boot.collections = r.collections; await bootstrap(); if (state.view === 'collection' && state.collectionId === id) return go('favorites'); await render(); toast('收藏夹已删除'); }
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
  const btn = t.closest('button,[data-read],[data-recread],[data-sel],[data-tag],[data-unpin],[data-dir],[data-sort],[data-del],[data-detail],[data-searchtag],[data-deltag],[data-bundledel],[data-bundleedit],[data-chapter],[data-delreview],[data-addfield],[data-rmfolder],[data-back],[data-delcomic],[data-restore],[data-purge],[data-folder],[data-collection],[data-expand],[data-addcollection],[data-delcollection],[data-applytheme],[data-deltheme],[data-preset],[data-readerpreset],[data-readertheme],[data-bmread],[data-bmedit],[data-bmdel],[data-bmlayout],[data-gotopage],[data-dupcompare],[data-duprestore],[data-dupdelete],[data-failedrestore],[data-basepreset],[data-bundlepart],[data-bundlegoto],[data-bmove],[data-bremove],[data-badd],[data-igndel],[data-coverrotate],[data-covermirror],[data-picktag],[data-exportreveal],[data-exportdel]');
  if (!btn) { closeMenus(); return; }
  const d = btn.dataset;
  if (btn.id === 'harmonyToggle') return toggleHarmony();
  if (d.settingscat) {
    const prevCat = state.harmonySettingCat;
    if (d.settingscat === 'about' && prevCat !== 'about' && typeof noteAboutEnter === 'function') noteAboutEnter(prevCat);
    state.harmonySettingCat = d.settingscat;
    applySettingsCategory(true);
    return;
  }
  if (btn.id === 'harmonyQaAdd') {
    const box = $('#harmonyQaRows');
    if (!box) return;
    const rows = box.querySelectorAll('.qa-row');
    if (rows.length >= HARMONY_QA_MAX) return toast(`最多 ${HARMONY_QA_MAX} 道密保问题`);
    box.insertAdjacentHTML('beforeend', harmonyQaRowHtml(rows.length, ''));
    syncQaRows();
    box.querySelector('.qa-row:last-child .qa-q')?.focus();
    return;
  }
  if (d.qadel !== undefined) {
    const rows = document.querySelectorAll('#harmonyQaRows .qa-row');
    if (rows.length <= 1) return toast('至少保留一道密保问题');
    btn.closest('.qa-row')?.remove();
    syncQaRows();
    return;
  }
  if (btn.id === 'harmonySaveQa') return saveHarmonyQa();
  if (btn.id === 'harmonySetPass') return openHarmonyPasswordSetup();
  if (btn.id === 'harmonyClearPass') return clearHarmonyPassword();
  if (btn.id === 'detailEditToggle') return toggleDetailEdit();
  if (btn.id === 'detailEditSave') return saveDetailEdit();
  if (btn.id === 'detailPickAll') return selectAllPicks();
  if (btn.id === 'detailPickNone') return clearDetailPicks();
  if (btn.id === 'detailPickDelete') return deletePickedTags();
  if (d.picktag) return toggleDetailPick(d.pickfield, d.picktag);
  if (btn.id === 'detailEditCancel') return cancelDetailEdit();
  if ('close' in d || btn.classList.contains('modal-close')) return closeModal();
  if (btn.id === 'editProfile') return startProfileEdit();
  if (btn.dataset.view === 'home') return navHome();
  if (btn.dataset.view) {
    const v = btn.dataset.view;
    return btn.closest('.sidebar')
      ? navSidebar('view:' + v, state.view === v, () => go(v)) : go(v);
  }
  if (d.expand) { state.expanded[d.expand] = !state.expanded[d.expand]; return renderNav(); }
  if ('addcollection' in d) return newCollectionFlow();
  if (d.delcollection) return deleteCollectionFlow(d.delcollection);
  if (d.folder) {
    state.expanded.library = true;
    const key = 'folder:' + d.folder, same = state.view === 'folder' && state.folderPath === d.folder;
    return btn.closest('.sidebar')
      ? navSidebar(key, same, () => go('folder', { folderPath: d.folder })) : go('folder', { folderPath: d.folder });
  }
  if (d.collection) {
    state.expanded.favorites = true;
    const key = 'collection:' + d.collection, same = state.view === 'collection' && state.collectionId === d.collection;
    return btn.closest('.sidebar')
      ? navSidebar(key, same, () => go('collection', { collectionId: d.collection })) : go('collection', { collectionId: d.collection });
  }
  if ('back' in d) return goBack();
  if (d.dupcompare) return window.IceDayDuplicates?.showCompare?.(d.dupcompare);
  if (d.dupbundle) return window.IceDayDuplicates?.toBundle?.(d.dupbundle);
  if (d.dupdelete) return window.IceDayDuplicates?.deleteItem?.(d.dupdelete);
  if (d.duprestore) return window.IceDayDuplicates?.restoreItem?.(d.duprestore);
  if (d.failedrestore) return restoreFailedItems([d.failedrestore]);
  if (d.basepreset) {
    const inp = $('#setBase'); if (inp) { inp.value = d.basepreset; inp.focus(); }
    toast('已填入 ' + d.basepreset + '，确认后点「保存设置」');
    return;
  }
  if (btn.id === 'recReturnYes') { const rr = state.recReturn; if (rr) showRecDetail(rr.comicId); return; }
  if (btn.id === 'recReturnNo') return clearRecReturn();
  if (btn.id === 'failedRetryAll') return retryFailedItems();
  if (btn.id === 'failedRestoreSel') return restoreFailedItems([...state.selected]);
  if (btn.id === 'failedRetrySel') return retryFailedItems([...state.selected]);
  if (btn.id === 'dupRestoreSel') return window.IceDayDuplicates?.restoreSelected?.();
  if (btn.id === 'failedListBtn') return openFailedList();
  if (btn.id === 'dupScanBtn') return window.IceDayDuplicates?.offerCleanup?.(true);
  if (btn.id === 'failedOpenBtn') return openFailedLocation();
  if (d.recread) { markRecNav(d.recread); return openRecommended(d.recread); }
  // 合集是虚拟作品、没有可阅读的页面：点卡片主体应进合集详情选分册，而不是尝试阅读。
  if (d.read) {
    const rc = knownComic(d.read);
    if (rc && rc.isBundle) return go('detail', { comicId: d.read });
    return openReader(d.read).catch(x => toast(x.message));
  }
  if (d.readfrom0) return openReader(d.readfrom0, 0).catch(x => toast(x.message));
  if (d.clearprogress) return clearReadProgress(d.clearprogress);
  if (d.coverrotate) {
    const c = (state.detail?.id === d.coverrotate ? state.detail : knownComic(d.coverrotate)) || state.detail;
    const step = d.coverdir === 'left' ? 270 : 90;
    return setCoverTransform(d.coverrotate, { rotate: (coverState(c).rot + step) % 360 });
  }
  if (d.covermirror) {
    const c = (state.detail?.id === d.covermirror ? state.detail : knownComic(d.covermirror)) || state.detail;
    return setCoverTransform(d.covermirror, { mirror: !coverState(c).mirror });
  }
  if (d.bmread) return openBookmark(d.bmread);
  if (d.bmedit) return editBookmarkReason(d.bmedit);
  if (d.bmdel) return deleteBookmark(d.bmdel);
  if (d.bmlayout) {
    if (d.bmlayout !== bookmarkLayout()) {
      try {
        const r = await api('/api/settings', { method: 'POST', body: { bookmarkLayout: d.bmlayout } });
        state.boot.settings = r.settings;
      } catch (e) { toast('保存排布失败：' + e.message); return; }
      state.page = 1; // 切换排布后回到第 1 页，避免停在较深页码看不清当前布局
    }
    return render();
  }
  if (d.preset) return setReaderColor(d.preset);
  if (d.deltheme) {
    const r = await api('/api/reader-themes?id=' + encodeURIComponent(d.deltheme), { method: 'DELETE' });
    state.boot.readerThemes = r.themes; state.boot.settings.readerThemeId = '';
    $('#themeList').innerHTML = themeChips(); return toast('方案已删除');
  }
  if (d.applytheme || d.readertheme) return applyReaderTheme(d.applytheme || d.readertheme);
  if (btn.id === 'saveTheme') {
    const name = $('#themeName').value.trim(); if (!name) return toast('请输入方案名称');
    try {
      const r = await api('/api/reader-themes', { method: 'POST', body: { name, color: currentBg() } });
      state.boot.readerThemes = r.themes;
      await applyReaderTheme(r.theme.id);
      $('#themeName').value = '';
      return toast('方案「' + name + '」已保存');
    } catch (err) { return toast(err.message); }
  }
  if (btn.id === 'rZoomInfo') return resetZoom();
  if (btn.id === 'rBookmark') return openBookmarkModal();
  if (btn.id === 'rHabit') return openReaderHabitMenu(btn);
  if (d.habitpages) return applyComicHabit(habitIdFrom(d.habitpages, habit().direction));
  if (d.habitdir) return applyComicHabit(habitIdFrom(String(habit().pages), d.habitdir));
  if (btn.id === 'rHabitReset') return applyComicHabit('');
  if (d.defaulthabitpages || d.defaulthabitdir) return setDefaultHabit(d.defaulthabitpages, d.defaulthabitdir);
  if (btn.id === 'rAuto') return openReaderAutoMenu(btn);
  if (btn.id === 'rAutoToggle') {
    if (autoRead.on) stopAutoRead('已关闭自动阅读');
    else { startAutoRead(); toast(`自动阅读已开启，每 ${autoInterval()} 秒翻一页`); }
    return openReaderAutoMenu($('#rAuto'));
  }
  if (d.autointerval) return setAutoInterval(d.autointerval, $('#rAuto'));
  if (btn.id === 'rAutoApply') return setAutoInterval($('#rAutoCustom').value, $('#rAuto'));
  if (btn.id === 'rBg') return openReaderBgMenu(btn);
  if (d.readerpreset) return setReaderColor(d.readerpreset);
  if (d.detail) {
    // 推荐卡片里的「详情」按钮：同样记录降权，来源批次的作品在目标详情里权重 -10。
    if (e.target instanceof Element && e.target.closest('#recViewport')) markRecNav(d.detail);
    return go('detail', { comicId: d.detail });
  }
  if (d.delcomic) return deleteComic(d.delcomic);
  if (d.restore) return restoreRecycle([d.restore]);
  if (d.purge) return purgeRecycle([d.purge]);
  if (btn.id === 'restoreAll') return restoreRecycle(state.recycle.items.filter(x => !x.orphan).map(x => x.id));
  if (btn.id === 'emptyRecycle') return purgeRecycle(null);
  if (d.sel) return toggleSelect(d.sel);
  if (btn.id === 'selectBtn') {
    if (state.selectMode) return exitSelectMode();
    // 右上角「选择」按当前页面决定选择模式：失败库带「重抓/移出」，检视库带「移出重复检视库/删除」，其余走通用模式
    return enterSelectMode(isFailedFolder() ? 'failed' : window.IceDayDuplicates?.isOpen?.() ? 'dup' : 'delete');
  }
  if (btn.id === 'exitSelect') return exitSelectMode();
  if (btn.id === 'selAll') {
    document.querySelectorAll('.card.selectable').forEach(el => state.selected.add(el.dataset.sel));
    return updateSelectionUI();
  }
  if (btn.id === 'delSelected') return deleteSelected();
  if (btn.id === 'moveSelected') return moveSelected();
  if (btn.id === 'compressSelected') return compressSelected();
  if (d.fwdcontents) return showForwardContents(d.fwdcontents);
  if (d.fwdreveal) return revealForward(d.fwdreveal);
  if (d.fwddel) return deleteForwardItem(d.fwddel);
  if (btn.id === 'bundleSelected') return bundleFromSelection();
  if (btn.id === 'bundlePick') return startBundlePlay(state.detail);
  if (d.bundlefromstart) return startBundlePlay(state.detail, 0);
  if (btn.id === 'bundleSelect') return openBundleEpisodePicker(state.detail);
  if (btn.id === 'bundleEdit') return openBundleEditor(state.detail?.id);
  if (btn.id === 'bundleDissolve') return dissolveCurrentBundle();
  if (btn.id === 'makeBundle') return openBundleEditor('', state.detail?.id);
  if (btn.id === 'openLocalPath') {
    try { await api('/api/comics/reveal', { method: 'POST', body: { id: state.detail?.id } }); }
    catch (e) { toast(e.message); }
    return;
  }
  if (d.bundlegoto) return go('detail', { comicId: d.bundlegoto });
  // 从合集详情点分册：允许进那一部自己的详情（fromBundle 标记豁免成员重定向）。
  // 刚拖过分册卡片（卡扣切换）时松手会补一次 click，这里吃掉，避免误进某一部。
  if (d.bundlepart) {
    if (performance.now() - (state._bundleDragAt || 0) < 400) return;
    return go('detail', { comicId: d.bundlepart, fromBundle: true });
  }
  if (d.badd) {
    const dr = state.bundleDraft;
    if (dr && !dr.ids.includes(d.badd)) { dr.ids.push(d.badd); paintBundleChosen(); paintBundleCandidates(); }
    return;
  }
  if (d.bmove) {
    const dr = state.bundleDraft;
    if (!dr) return;
    const i = Number(d.bmove), j = i + Number(d.dir);
    if (j < 0 || j >= dr.ids.length) return;
    [dr.ids[i], dr.ids[j]] = [dr.ids[j], dr.ids[i]];
    return paintBundleChosen();
  }
  if (d.bremove) {
    const dr = state.bundleDraft;
    if (!dr) return;
    dr.ids.splice(Number(d.bremove), 1);
    // 编辑合集时移到只剩 1 部（或全部移出）：合集已不成立，自动按「完成」解散，
    // 不再拦着让用户「至少保留两部」。新建合集仍可继续挑选作品。
    if (dr.editId && dr.ids.length < 2) return saveBundle();
    paintBundleChosen(); paintBundleCandidates();
    return;
  }
  if (d.chapter !== undefined) return openReader(state.detail.id, Number(d.chapter)).catch(x => toast(x.message));
  if (d.fav) return toggleFavorite(d.fav, e);
  if (d.delreview) {
    await api(`/api/comics/${state.detail.id}/review/${d.delreview}`, { method: 'DELETE' });
    state.reviewEditing = '';
    await render();
    return toast('删除成功：书评已删除');
  }
  // 合集标签编辑：同步到合集内每一部分册（有旧值的改/删，没有的补上）。
  if (d.bundledel || d.bundleedit) {
    const kind = d.delkind || 'tags';
    const label = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' }[kind] || '标签';
    const url = `/api/comics/${state.detail.id}/bundleMeta`;
    if (d.bundledel) {
      const choice = await askDeleteTagOptions([{ field: kind, names: [d.bundledel] }], '<b>这个合集的所有分册</b>');
      if (!choice) return;
      if (choice.ignore) {
        const r = await markTagsIgnored([{ field: kind, names: [d.bundledel] }]);
        await refreshBootMeta(); await render(); toast(`已把「${d.bundledel}」标记为无效标签：全库 ${r.comics} 部作品共清除 ${r.removed} 处`);
        return;
      }
      const r = await api(url, { method: 'POST', body: { op: 'remove', field: kind, value: d.bundledel } });
      await refreshBootMeta(); await render(); toast(`已从 ${r.changed} 部分册删除「${d.bundledel}」`);
      return;
    }
    return promptModal('修改' + label, '新名称', d.bundleedit, async v => {
      const r = await api(url, { method: 'POST', body: { op: 'rename', field: kind, from: d.bundleedit, to: v } });
      await refreshBootMeta(); await render(); toast(`已把「${d.bundleedit}」改为「${v}」，同步到 ${r.changed} 部分册`);
    });
  }
  if (d.deltag) {
    const kind = d.delkind || 'tags';
    const choice = await askDeleteTagOptions([{ field: kind, names: [d.deltag] }], '<b>这部作品</b>');
    if (!choice) return;
    if (choice.ignore) {
      const r = await markTagsIgnored([{ field: kind, names: [d.deltag] }]);
      await refreshBootMeta(); await render(); toast(`已把「${d.deltag}」标记为无效标签：全库 ${r.comics} 部作品共清除 ${r.removed} 处`);
      return;
    }
    const cur = (state.detail[kind] || []).filter(x => x !== d.deltag);
    await api(`/api/comics/${state.detail.id}/meta`, { method: 'POST', body: { [kind]: cur } });
    await refreshBootMeta(); await render(); toast('删除成功：已删除「' + d.deltag + '」');
    return;
  }
  if (d.searchtag) return go('tag', { tag: d.searchtag, tagField: d.kind || 'tags' });
  if (d.unpin) {
    await api('/api/pin-tags?tag=' + encodeURIComponent(d.unpin) + '&field=' + encodeURIComponent(d.unpinf || ''), { method: 'DELETE' });
    state.boot.pinTags = (await api('/api/bootstrap')).pinTags || [];
    await render();
    return toast('删除成功：已移除快捷入口「' + d.unpin + '」');
  }
  if (d.tag && !d.del) return go('tag', { tag: d.tag, tagField: d.tagfield || 'shelfTags' });
  if (d.del) {
    await api('/api/shelf-tags?tag=' + encodeURIComponent(d.del), { method: 'DELETE' });
    state.boot.shelfTags = (await api('/api/bootstrap')).shelfTags;
    await render();
    return toast('删除成功：已删除标签「' + d.del + '」');
  }
  if (d.gotopage) return gotoPage(d.gotopage);
  if (btn.id === 'pageJumpBtn') return jumpToPage($('#pageJump').value);
  if (d.sort) { state.sort = d.sort; if (pagedView()) state.page = 1; closeMenus(); return render(); }
  if (d.togglefolder) {
    const enable = d.enable === '1';
    const r = await api('/api/library/enabled', { method: 'POST', body: { path: d.togglefolder, enabled: enable } });
    await bootstrap();
    toast(r.enabled ? '已启用该书库，作品重新显示' : '已停用该书库，作品暂时隐藏（文件与设置都保留）');
    return render();
  }
  if (d.rmfolder) {
    if (!confirm('移除该书库及其中的漫画记录？本地文件不会被删除。')) return;
    const r = await api('/api/library/remove', { method: 'POST', body: { path: d.rmfolder } });
    toast(`已移除 ${r.removed} 部记录`); await bootstrap(); return render();
  }
  if (d.addfield) {
    const kind = d.addfield;
    // 四类标签用带「相关推荐」的专用弹窗；禁漫号的展示/编辑已由 JMComic-Tag-Skill 插件接管。
    if (['tags', 'authors', 'characters', 'works'].includes(kind)) return openAddTagModal(kind);
    return;
  }
  if (btn.id === 'addTagBtn') return openTagPicker();
  /* 插件包：刷新商店 / 下载安装 / 删除 */
  if (btn.id === 'extraPluginRefresh') {
    const msg = $('#extraPluginMsg');
    btn.disabled = true;
    if (msg) msg.textContent = '正在刷新插件商店…';
    try {
      await refreshPluginState();
      const r = await fetchPluginStore(true);
      paintPluginCard(); applySetCards();
      if (r.error) {
        if (msg) msg.innerHTML = `<span style="color:#c0392b">刷新失败：${esc(r.error)}</span>`;
        toast('刷新失败：' + r.error);
      } else {
        const n = storeItemsWithLocal().length;
        if (msg) msg.textContent = `已从 GitHub 更新，共 ${n} 个插件`;
        toast(`插件商店已刷新，共 ${n} 个插件`);
      }
    } catch (e) {
      if (msg) msg.innerHTML = `<span style="color:#c0392b">刷新失败：${esc(e.message)}</span>`;
      toast('刷新失败：' + e.message);
    } finally { const b = $('#extraPluginRefresh'); if (b) b.disabled = false; }
    return;
  }
  if (d.plugininstall) {
    const id = d.plugininstall;
    const msg = $('#extraPluginMsg');
    btn.disabled = true;
    // 联网抓取插件下载前先阅读并确认免责声明；取消或读取失败时不发起下载。
    if (typeof ensurePluginDisclaimer === 'function' && !(await ensurePluginDisclaimer(id))) {
      btn.disabled = false;
      return;
    }
    if (msg) msg.textContent = '正在下载插件包…';
    try {
      const r = await api('/api/plugins/' + encodeURIComponent(id) + '/install', { method: 'POST', body: {} });
      toast(r.message || '插件安装成功');
      if (msg) msg.textContent = r.message || '';
      setTimeout(() => location.reload(), 500);
    } catch (e) {
      if (msg) msg.innerHTML = `<span style="color:#c0392b">安装失败：${esc(e.message)}</span>`;
      toast('安装失败：' + e.message);
    } finally { btn.disabled = false; }
    return;
  }
  if (d.plugindelete) {
    const p = pluginById(d.plugindelete);
    if (!p || !p.installed) return toast('插件包未安装');
    const yes = await askConfirm('删除插件包', `<div style="font-size:13px;color:#666;line-height:1.9">将删除「${esc(p.name)}」插件包及其全部文件。以后可在「插件商店」重新下载。<br>确定要删除吗？</div>`, '确认删除');
    if (!yes) return;
    btn.disabled = true;
    try {
      const r = await api('/api/plugins/' + encodeURIComponent(p.id), { method: 'DELETE' });
      const freed = Number(r.freedBytes) || 0;
      toast(freed > 0 ? `已删除「${p.name}」，释放 ${fmtBytes(freed)} 空间` : (r.message || '插件已删除'));
      // 留足 toast 展示时间再刷新，否则反馈会被 reload 截断。
      setTimeout(() => location.reload(), 2000);
    } catch (e) { toast('删除失败：' + e.message); btn.disabled = false; }
    return;
  }
  // 无效标签库：加入即清理全库对应字段，并登记排除，抓取不会写回。
  if (btn.id === 'ignAdd') {
    const field = $('#ignField').value, name = ($('#ignName').value || '').trim();
    if (!name) { $('#ignName').focus(); return toast('请先填写要屏蔽的标签名'); }
    btn.disabled = true;
    try {
      const r = await api('/api/ignored-tags', { method: 'POST', body: { field, name } });
      await bootstrap();
      toast(r.removed
        ? `已加入「${r.label}」无效标签「${name}」：从 ${r.comics} 部作品中删除 ${r.removed} 处`
        : `已加入「${r.label}」无效标签「${name}」：全库没有命中，无需清理`);
    } catch (e) { toast('添加失败：' + e.message); }
    finally { btn.disabled = false; }
    return;
  }
  if (d.igndel !== undefined) {
    const field = d.ignfield, name = d.igndel;
    if (!confirm(`把「${ignFieldLabel(field)} · ${name}」从无效标签库移除？\n\n已删掉的标签不会自动恢复；该作品下次抓取时会重新写入这个标签。`)) return;
    try {
      await api('/api/ignored-tags?field=' + encodeURIComponent(field) + '&name=' + encodeURIComponent(name), { method: 'DELETE' });
      await bootstrap(); toast('已解除：' + name);
    } catch (e) { toast('解除失败：' + e.message); }
    return;
  }
  if (btn.id === 'ignPurge') {
    btn.disabled = true;
    try {
      const r = await api('/api/ignored-tags/purge', { method: 'POST' });
      await bootstrap();
      toast(r.removed ? `重新清理完成：${r.comics} 部作品共删除 ${r.removed} 处` : '重新清理完成：全库没有命中');
    } catch (e) { toast('清理失败：' + e.message); }
    finally { btn.disabled = false; }
    return;
  }
  // 标签库设置 · 无效标签：切换类型页签只重绘本页清单（不重拉全库数据）。
  if (d.ignfieldtab) {
    const u = tagUi();
    if (u.ign !== d.ignfieldtab) { u.ign = d.ignfieldtab; paintIgnoredCard(); }
    return;
  }
  // 标签库设置 · 合并标签：切换类型页签（清空副标签选择，主标签按字段各自保留）。
  if (d.mergefieldtab) {
    const u = tagUi();
    if (u.merge === d.mergefieldtab) return;
    u.merge = d.mergefieldtab;
    u.mergeSubs.clear();
    u.mergeCand = null;
    paintMergeBoard();
    loadMergeCandidates();
    return;
  }
  // 合并标签：点候选 / 已选副标签切换勾选。
  if (d.mergesub !== undefined) {
    const u = tagUi();
    const name = d.mergesub;
    if (!name) return;
    if (u.mergeSubs.has(name)) u.mergeSubs.delete(name); else u.mergeSubs.add(name);
    paintMergeBoard();
    return;
  }
  // 合并标签：选择主标签（复用标签库弹窗单选框；作者不在可选范围内）。
  if (btn.id === 'mergePickMain') {
    const u = tagUi();
    if (u.merge === 'authors') return toast('作者标签不支持合并');
    openTagPicker({
      single: true,
      fields: IGN_FIELDS.map(([v]) => v).filter(v => v !== 'authors'),
      field: u.merge,
      title: '选择主标签（保留）',
      onPick: (field, name) => {
        const cur = tagUi();
        cur.merge = field;
        cur.mergeMain[field] = name;
        cur.mergeSubs.clear();
        cur.mergeCand = null;
        paintMergeBoard();
        loadMergeCandidates();
      }
    });
    return;
  }
  // 合并标签：相似候选没覆盖到的标签，可从标签库手动加为副标签（锁定当前类型，避免跨字段合并）。
  if (btn.id === 'mergeAddOther') {
    const u = tagUi();
    const field = u.merge;
    if (field === 'authors') return toast('作者标签不支持合并');
    const main = String(u.mergeMain[field] || '').trim();
    if (!main) return toast('请先选择主标签');
    openTagPicker({
      single: true,
      fields: [field],
      field,
      title: '选择要合并的副标签',
      onPick: (_field, name) => {
        const cur = tagUi();
        if (name === String(cur.mergeMain[field] || '').trim()) return toast('主标签本身不需要加入副标签');
        cur.mergeSubs.add(name);
        paintMergeBoard();
      }
    });
    return;
  }
  // 合并标签：确认后把选中的副标签全部合并进主标签（改写全库并登记别名）。
  if (btn.id === 'mergeDo') {
    const u = tagUi();
    const field = u.merge;
    if (field === 'authors') return toast('作者标签不支持合并');
    const to = String(u.mergeMain[field] || '').trim();
    if (!to) return toast('请先选择主标签');
    const from = [...u.mergeSubs].filter(n => n && n !== to);
    if (!from.length) return toast('请至少选择一个要合并的副标签');
    const label = ignFieldLabel(field);
    const ok = await askConfirm('合并标签', `<div style="font-size:13px;color:#666;line-height:1.9">将「${esc(label)}」下的 ${from.length} 个副标签合并到主标签 <b style="color:#333">${esc(to)}</b>：<br><b>${from.map(esc).join('</b>、<b>')}</b> → <b style="color:#333">${esc(to)}</b><br>会改写全库作品里的这些标签、去重并登记别名（之后搜索旧写法也会关联到主标签）；此操作不删除作品，但会直接改动标签数据。</div>`, '确认合并');
    if (!ok) return;
    btn.disabled = true;
    try {
      const r = await api('/api/tags/merge', { method: 'POST', body: { field, from, to } });
      u.mergeSubs.clear();
      u.mergeCand = null;
      await bootstrap(true);
      toast(`已统一为「${r.to || to}」：改写 ${r.comics} 部作品、合并重复写法 ${r.deduped || 0} 处、登记别名 ${r.aliases || 0} 条`);
    } catch (e) { toast('合并失败：' + e.message); btn.disabled = false; }
    return;
  }
  // 合并标签：解除某条已合并别名（已改写的数据不回退）。
  if (d.mergealiasdel !== undefined) {
    const field = d.field || 'tags', alias = d.mergealiasdel;
    if (!confirm(`解除「${ignFieldLabel(field)}」的合并别名「${alias}」？\n\n解除后，搜索「${alias}」不再关联到统一标签，之后抓取/导入带回这个写法也不再自动转换；已合并进作品的数据不会回退。`)) return;
    try {
      await api('/api/tags/aliases?field=' + encodeURIComponent(field) + '&alias=' + encodeURIComponent(alias), { method: 'DELETE' });
      await bootstrap();
      toast('已解除别名：' + alias);
    } catch (e) { toast('解除失败：' + e.message); }
    return;
  }
  // 相似标签：切换类型页签。
  if (d.simfieldtab) {
    const u = tagUi();
    if (u.sim === d.simfieldtab) return;
    u.sim = d.simfieldtab;
    u.simQ = '';
    const search = $('#simSearch'); if (search) search.value = '';
    paintSimilarCard();
    return;
  }
  // 相似标签：解除等效关系（只删关系，不回退已补进作品的标签）。
  if (d.simdel !== undefined) {
    const field = d.field || 'authors', name = d.simdel;
    if (!confirm(`解除「${ignFieldLabel(field)}」的等效标签「${name}」？\n\n解除后，搜索这个名字不再关联同组其它名字；已补进作品的标签不会回退。`)) return;
    try {
      await api('/api/tags/equivalents?field=' + encodeURIComponent(field) + '&name=' + encodeURIComponent(name), { method: 'DELETE' });
      await bootstrap();
      toast('已解除等效标签：' + name);
    } catch (e) { toast('解除失败：' + e.message); }
    return;
  }
  if (btn.id === 'delComic') return deleteComic(state.detail.id, state.detail.title);
  if (btn.id === 'addBtn') return openAddMenu();
  if (btn.id === 'avatarBtn') return go('profile');
  if (btn.id === 'refreshBtn') {
    // 详情页的刷新只作用于当前作品；其他界面才走整库重扫。
    if (state.view === 'detail') return refreshDetail({ manual: true });
    if (btn.disabled) return;
    const label = btn.querySelector('span'), oldText = label?.textContent;
    btn.disabled = true;
    if (label) label.textContent = '刷新中…';
    try {
      state.randomRefresh = true;
      const token = makeCancelToken();
      const r = await withBusy(api('/api/library/refresh', { method: 'POST', body: { cancelToken: token } }),
        '正在扫描书库…', true, () => cancelOperation(token));
      if (r.canceled) {
        toast('已取消刷新，已扫到的作品已保存');
        await bootstrap();
        return;
      }
      await withBusy(bootstrap(), '正在整理书库…');
      if (r.errors?.length) console.warn('书库刷新错误', r.errors);
      await render();
      await showRefreshSummaryModal(r);
      const missing = (state.boot?.folders || []).filter(f => !f.exists);
      if (missing.length) return askRemoveMissingFolders(missing);
      await window.IceDayDuplicates?.offerCleanup?.();
    } catch (e) {
      toast('刷新失败：' + e.message);
    } finally {
      btn.disabled = false;
      if (label) label.textContent = oldText || '刷新';
    }
  }
  if (btn.id === 'packageBtn') return openPackageMenu();
  if (btn.id === 'sortBtn') return openSortMenu();
  if (btn.id === 'reroll') return rerollHomeRandom();
  // 首页「最近添加」：按入库次序每次多显示两行；只追加新卡片，不重建整页。
  if (btn.id === 'homeMore') return appendHomeRecent();
  // 相似推荐「换一批」：推进批号重抽权重，重新渲染详情（同一个作品复用候选池，不重新请求）。
  if (btn.id === 'recReroll') { rerollRec(); return render(); }
  if (btn.id === 'toggleTags') { state.showAllTags = !state.showAllTags; return render(); }
  if (btn.id === 'hamburger') { toggleNavOpen(); return; } // 收纳式：点三条杠弹出 / 再点收起
  if (btn.id === 'editReview') {
    // 进入编辑态：重绘后展开预填原文的 textarea（用独立 id，不触发「未发表草稿」守卫）。
    state.reviewEditing = state.detail.id;
    return render();
  }
  if (btn.id === 'cancelReviewEdit') {
    const box = $('#reviewEditText'); if (box) box.value = '';
    state.reviewEditing = '';
    return render();
  }
  if (btn.id === 'submitReview') {
    const isEdit = state.reviewEditing === state.detail?.id;
    const box = $(isEdit ? '#reviewEditText' : '#reviewText');
    const text = (box?.value || '').trim(); if (!text) return toast('请先写点什么');
    await api(`/api/comics/${state.detail.id}/review`, { method: 'POST', body: { text } });
    // 发表/保存成功后连 DOM 一起清，否则 render() 会把文字重新收成草稿。
    discardDetailDraft();
    state.reviewEditing = '';
    return render();
  }
  const hkSet = btn.dataset.hkset, hkDef = btn.dataset.hkdefault, hkClr = btn.dataset.hkclear;
  if (hkSet) { hotkeyCapture = hkSet; return renderHotkeyPanel(); }
  if (hkDef) { hotkeyCapture = null; const a = HOTKEY_ACTIONS.find(x => x.key === hkDef); return saveHotkey(hkDef, a ? a.def : ''); }
  if (hkClr) { hotkeyCapture = null; return saveHotkey(hkClr, ''); }
  /* 软件背景：内容区 / 左栏各自设置默认、纯色、图片 */
  const bgSplit = v => { const i = String(v || '').indexOf(':'); return [String(v || '').slice(0, i), String(v || '').slice(i + 1)]; };
  if (d.bgmode) {
    const [area, mode] = bgSplit(d.bgmode);
    return saveAppBackground(bgPatch(area, { mode }), '背景模式已更新');
  }
  if (d.bgcolor) {
    const [area, color] = bgSplit(d.bgcolor);
    return saveAppBackground(bgPatch(area, { mode: 'color', color }), '背景颜色已应用');
  }
  if (d.bgapply) {
    const area = d.bgapply, cfg = BG_AREAS_UI[area] || BG_AREAS_UI.content;
    const color = $(`[data-bgcustom="${area}"]`)?.value || cfg.fallback;
    return saveAppBackground(bgPatch(area, { mode: 'color', color }), '背景颜色已应用');
  }
  if (d.bgfit || d.bgpos || d.bgedge) {
    const [area, value] = bgSplit(d.bgfit || d.bgpos || d.bgedge);
    return saveBgDisplay(area, d.bgfit ? 'fit' : d.bgpos ? 'pos' : 'edge', value);
  }
  if (d.bgedgecolorapply) {
    const area = d.bgedgecolorapply;
    const v = document.querySelector(`input[data-bgedgecolor="${area}"]`)?.value;
    return saveBgDisplay(area, 'edgeColor', v);
  }
  if (d.bgedgepick) return pickBgEdgeColor(d.bgedgepick);
  if (d.bgpick) {
    // 走浏览器原生文件选择（Electron 渲染进程同样弹系统选择框），选完在 change 事件里即时预览并上传。
    const area = d.bgpick;
    const inp = document.querySelector(`input[data-bgfile="${area}"]`);
    if (inp) { inp.value = ''; inp.click(); }
    return;
  }
  /* 历史背景缓存：逐条删除 / 清除未使用 / 清空全部；使用范围在 change 事件里勾选 */
  if (d.navtext !== undefined) return saveNavTextColor(d.navtext);
  if (d.bghistdel) return deleteBgHistory(d.bghistdel);
  if (btn.id === 'bgHistRefresh') return refreshBgHistory();
  if (btn.id === 'bgHistClearUnused') return clearBgHistory(false);
  if (btn.id === 'bgHistClearAll') return clearBgHistory(true);
  if (d.bgclear) {
    const area = d.bgclear;
    btn.disabled = true;
    try {
      const r = await api('/api/settings/bg-image?area=' + encodeURIComponent(area), { method: 'DELETE' });
      state.boot.settings = r.settings;
      state.bgHistory = r.history || state.bgHistory;
      bgImageStamp = Date.now();
      applyAppBackground();
      if (state.view === 'settings') {
        state.restoreScroll = $('#content')?.scrollTop || 0;
        await render();
      }
      toast('背景图片已移除');
    } catch (e) { toast('移除背景图片失败：' + e.message); }
    finally { btn.disabled = false; }
    return;
  }
  if (btn.id === 'saveSettings') {
    const proxyVal = $('#setProxy')?.value.trim() || '';
    const browserFetch = $('#setBrowserFetch') ? $('#setBrowserFetch').checked : true;
    const historyPages = clampHistoryPages($('#setHistoryPages')?.value);
    const jmUser = $('#setJmUser') ? $('#setJmUser').value.trim() : '';
    const jmPass = $('#setJmPass') ? $('#setJmPass').value : '';
    // 和谐模式设置来自可选插件：插件未加载时字段不存在，不提交也不改动已保存的值。
    const harmonyPlugin = window.IceDayHarmony;
    const hasHarmonyUi = !!(harmonyPlugin && $('#setHarmonyDefault'));
    const harmonyDefaultOn = hasHarmonyUi ? $('#setHarmonyDefault').checked : null;
    const harmonyExemptTags = hasHarmonyUi ? String($('#harmonyExempt')?.value || '').split(/[,，]/).map(x => x.trim()).filter(Boolean) : null;
    // 自动抓取设置来自可选插件：没装插件时 DOM 不存在，保留原值，不要让保存按钮整页报错。
    const body = {
      onlineMetadata: $('#setOnline') ? $('#setOnline').checked : !!state.boot.settings.onlineMetadata,
      metadataBaseUrl: $('#setBase') ? $('#setBase').value.trim() : (state.boot.settings.metadataBaseUrl || ''),
      metadataSearchPath: $('#setPath') ? $('#setPath').value.trim() : (state.boot.settings.metadataSearchPath || ''),
      proxy: proxyVal,
      browserFetch, historyPages, jmUser, jmPass
    };
    if (hasHarmonyUi) { body.harmonyDefaultOn = harmonyDefaultOn; body.harmonyExemptTags = harmonyExemptTags; }
    // 压缩密码：留空表示不改动已保存的密码（后端不会下发原密码，无法回填输入框）
    if ($('#setZipPass') && $('#setZipPass').value.trim()) body.zipPass = $('#setZipPass').value;
    // 这个开关也会同步当前状态：若取消勾选等于退出已开启的和谐模式，按退出规则校验密码。
    if (hasHarmonyUi && state.harmony && !harmonyDefaultOn && state.boot?.settings?.harmonyPassSet) {
      const ok = await harmonyPlugin.askHarmonyPass('退出和谐模式');
      if (!ok) return;
    }
    await api('/api/settings', { method: 'POST', body });
    // 代理改动立即生效，不必重启客户端。
    try { await api('/api/proxy/apply', { method: 'POST', body: { proxy: proxyVal } }); } catch (_) {}
    if (hasHarmonyUi) { state.harmony = harmonyDefaultOn; harmonyPlugin.applyHarmony(); } // 设置页开关与顶栏开关是同一状态
    await bootstrap(true); return toast('设置已保存，网络代理已同步');
  }
  if (btn.id === 'cropResetBtn') return resetCropSettings();
  if (btn.id === 'readerCacheClear') {
    let stats;
    try { stats = await api('/api/reader-cache'); } catch (e) { return toast(e.message); }
    if (!stats.count) return toast('当前没有阅读缓存');
    const mb = ((stats.bytes || 0) / 1048576).toFixed(1);
    const ok = await askConfirm('清除阅读缓存', `将删除 ${stats.count} 页降采样缓存（约 ${mb} MB）。只删缓存，本地原图、收藏和阅读进度都不受影响；下次阅读时会重新生成。`, '清除');
    if (!ok) return;
    try {
      const r = await api('/api/reader-cache/clear', { method: 'POST', body: {} });
      refreshReaderCache();
      toast(`已清除 ${r.removed} 个缓存文件`);
    } catch (e) { toast(e.message); }
    return;
  }
  if (btn.id === 'clearZipPass') {
    try {
      const r = await api('/api/settings', { method: 'POST', body: { clearZipPass: true } });
      state.boot.settings = r.settings;
      toast('压缩密码已清除'); render();
    } catch (e) { toast(e.message); }
    return;
  }
  if (btn.id === 'proxyApplyBtn') return applyProxySetting();
  if (btn.id === 'proxyTestBtn') return testProxy();
  if (btn.id === 'jmTestBtn') return jmTestLogin();
  if (btn.id === 'jmSaveBtn') return saveJmAccount();
  if (btn.id === 'jmPassEye') {
    const p = $('#setJmPass'); if (!p) return;
    const show = p.type === 'password';           // 当前是掩码 → 点一下变明文
    p.type = show ? 'text' : 'password';
    btn.innerHTML = show ? EYE_OFF_ICON : EYE_ON_ICON;
    btn.title = show ? '隐藏密码' : '显示密码';
    try { p.focus(); p.setSelectionRange(p.value.length, p.value.length); } catch (_) {}
    return;
  }
  if (btn.id === 'jmClearBtn') {
    const ok = await askConfirm('清除禁漫账号', '将清除本机保存的禁漫账号与密码，之后抓取会以未登录状态进行。', '确认清除');
    if (!ok) return;
    try { await api('/api/settings', { method: 'POST', body: { clearJmPass: true, jmUser: '' } }); await bootstrap(true); render(); toast('已清除禁漫账号'); }
    catch (e) { toast(e.message); }
    return;
  }
  if (btn.id === 'browserCheckBtn') return refreshBrowserStatus(false);
  if (btn.id === 'batchFetchBtn') return startBatchFetch();
  if (btn.id === 'batchCancelBtn') return cancelBatchFetch();
  if (btn.id === 'exportsOpenDir') return openExportsDir();
  if (d.exportreveal) return openExportsDir(d.exportreveal);
  if (d.exportdel) return deleteExportFile(d.exportdel);
  if (btn.id === 'purgeLostBtn') {
    const n = state.boot?.stats?.lost ?? 0;
    if (!n) return toast('当前没有失联作品');
    const ok = await askConfirm('清理失联记录', `将永久移除 <b>${n}</b> 部失联作品的记录（书评、收藏、进度一并删除）。本地文件夹已不存在，此操作不可撤销。`, '确认清理');
    if (!ok) return;
    try {
      const r = await api('/api/comics/purge-lost', { method: 'POST', body: { all: true } });
      await bootstrap(); renderNav(); refreshLostStatus();
      toast(`已清理 ${r.removed} 部失联记录`);
    } catch (e) { toast(e.message); }
    return;
  }
});
