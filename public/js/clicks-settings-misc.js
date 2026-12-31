/* IceDay 前端 · clicks-settings-misc.js
 * 全局点击委托（4/4）：顶栏操作、书库刷新汇总弹窗、书评提交、快捷键、软件背景、保存设置、代理/禁漫/产出与失联清理。
 * 由 ui-events.js 拆分而来，经 window.IceDay.clicks.settingsMisc 暴露；加载顺序见 public/index.html。
 */
'use strict';

window.IceDay = window.IceDay || {};
window.IceDay.clicks = window.IceDay.clicks || {};

(() => {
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

  window.IceDay.clicks.settingsMisc = async (btn, d) => {
    if (btn.id === 'delComic') { await deleteComic(state.detail.id, state.detail.title); return true; }
    if (btn.id === 'addBtn') { openAddMenu(); return true; }
    if (btn.id === 'avatarBtn') { await go('profile'); return true; }
    if (btn.id === 'refreshBtn') {
      // 详情页的刷新只作用于当前作品；其他界面才走整库重扫。
      if (state.view === 'detail') { await refreshDetail({ manual: true }); return true; }
      if (btn.disabled) return true;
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
          return true;
        }
        await withBusy(bootstrap(), '正在整理书库…');
        if (r.errors?.length) console.warn('书库刷新错误', r.errors);
        await render();
        await showRefreshSummaryModal(r);
        const missing = (state.boot?.folders || []).filter(f => !f.exists);
        if (missing.length) { await askRemoveMissingFolders(missing); return true; }
        await window.IceDayDuplicates?.offerCleanup?.();
      } catch (e) {
        toast('刷新失败：' + e.message);
      } finally {
        btn.disabled = false;
        if (label) label.textContent = oldText || '刷新';
      }
      return true;
    }
    if (btn.id === 'packageBtn') { openPackageMenu(); return true; }
    if (btn.id === 'sortBtn') { openSortMenu(); return true; }
    if (btn.id === 'reroll') { await rerollHomeRandom(); return true; }
    // 首页「最近添加」：按入库次序每次多显示两行；只追加新卡片，不重建整页。
    if (btn.id === 'homeMore') { await appendHomeRecent(); return true; }
    // 相似推荐「换一批」：推进批号重抽权重，重新渲染详情（同一个作品复用候选池，不重新请求）。
    if (btn.id === 'recReroll') { rerollRec(); await render(); return true; }
    if (btn.id === 'toggleTags') { state.showAllTags = !state.showAllTags; await render(); return true; }
    if (btn.id === 'hamburger') { toggleNavOpen(); return true; } // 收纳式：点三条杠弹出 / 再点收起
    if (btn.id === 'editReview') {
      // 进入编辑态：重绘后展开预填原文的 textarea（用独立 id，不触发「未发表草稿」守卫）。
      state.reviewEditing = state.detail.id;
      await render();
      return true;
    }
    if (btn.id === 'cancelReviewEdit') {
      const box = $('#reviewEditText'); if (box) box.value = '';
      state.reviewEditing = '';
      await render();
      return true;
    }
    if (btn.id === 'submitReview') {
      const isEdit = state.reviewEditing === state.detail?.id;
      const box = $(isEdit ? '#reviewEditText' : '#reviewText');
      const text = (box?.value || '').trim(); if (!text) { toast('请先写点什么'); return true; }
      await api(`/api/comics/${state.detail.id}/review`, { method: 'POST', body: { text } });
      // 发表/保存成功后连 DOM 一起清，否则 render() 会把文字重新收成草稿。
      discardDetailDraft();
      state.reviewEditing = '';
      await render();
      return true;
    }
    const hkSet = btn.dataset.hkset, hkDef = btn.dataset.hkdefault, hkClr = btn.dataset.hkclear;
    if (hkSet) { hotkeyCapture = hkSet; renderHotkeyPanel(); return true; }
    if (hkDef) { hotkeyCapture = null; const a = HOTKEY_ACTIONS.find(x => x.key === hkDef); await saveHotkey(hkDef, a ? a.def : ''); return true; }
    if (hkClr) { hotkeyCapture = null; await saveHotkey(hkClr, ''); return true; }
    /* 软件背景：内容区 / 左栏各自设置默认、纯色、图片 */
    const bgSplit = v => { const i = String(v || '').indexOf(':'); return [String(v || '').slice(0, i), String(v || '').slice(i + 1)]; };
    if (d.bgmode) {
      const [area, mode] = bgSplit(d.bgmode);
      await saveAppBackground(bgPatch(area, { mode }), '背景模式已更新');
      return true;
    }
    if (d.bgcolor) {
      const [area, color] = bgSplit(d.bgcolor);
      await saveAppBackground(bgPatch(area, { mode: 'color', color }), '背景颜色已应用');
      return true;
    }
    if (d.bgapply) {
      const area = d.bgapply, cfg = BG_AREAS_UI[area] || BG_AREAS_UI.content;
      const color = $(`[data-bgcustom="${area}"]`)?.value || cfg.fallback;
      await saveAppBackground(bgPatch(area, { mode: 'color', color }), '背景颜色已应用');
      return true;
    }
    if (d.bgfit || d.bgpos || d.bgedge) {
      const [area, value] = bgSplit(d.bgfit || d.bgpos || d.bgedge);
      await saveBgDisplay(area, d.bgfit ? 'fit' : d.bgpos ? 'pos' : 'edge', value);
      return true;
    }
    if (d.bgedgecolorapply) {
      const area = d.bgedgecolorapply;
      const v = document.querySelector(`input[data-bgedgecolor="${area}"]`)?.value;
      await saveBgDisplay(area, 'edgeColor', v);
      return true;
    }
    if (d.bgedgepick) { pickBgEdgeColor(d.bgedgepick); return true; }
    if (d.bgpick) {
      // 走浏览器原生文件选择（Electron 渲染进程同样弹系统选择框），选完在 change 事件里即时预览并上传。
      const area = d.bgpick;
      const inp = document.querySelector(`input[data-bgfile="${area}"]`);
      if (inp) { inp.value = ''; inp.click(); }
      return true;
    }
    /* 历史背景缓存：逐条删除 / 清除未使用 / 清空全部；使用范围在 change 事件里勾选 */
    if (d.navtext !== undefined) { await saveNavTextColor(d.navtext); return true; }
    if (d.bghistdel) { await deleteBgHistory(d.bghistdel); return true; }
    if (btn.id === 'bgHistRefresh') { await refreshBgHistory(); return true; }
    if (btn.id === 'bgHistClearUnused') { await clearBgHistory(false); return true; }
    if (btn.id === 'bgHistClearAll') { await clearBgHistory(true); return true; }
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
      return true;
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
        if (!ok) return true;
      }
      await api('/api/settings', { method: 'POST', body });
      // 代理改动立即生效，不必重启客户端。
      try { await api('/api/proxy/apply', { method: 'POST', body: { proxy: proxyVal } }); } catch (_) {}
      if (hasHarmonyUi) { state.harmony = harmonyDefaultOn; harmonyPlugin.applyHarmony(); } // 设置页开关与顶栏开关是同一状态
      await bootstrap(true); toast('设置已保存，网络代理已同步'); return true;
    }
    if (btn.id === 'cropResetBtn') { await resetCropSettings(); return true; }
    if (btn.id === 'readerCacheClear') {
      let stats;
      try { stats = await api('/api/reader-cache'); } catch (e) { toast(e.message); return true; }
      if (!stats.count) { toast('当前没有阅读缓存'); return true; }
      const mb = ((stats.bytes || 0) / 1048576).toFixed(1);
      const ok = await askConfirm('清除阅读缓存', `将删除 ${stats.count} 页降采样缓存（约 ${mb} MB）。只删缓存，本地原图、收藏和阅读进度都不受影响；下次阅读时会重新生成。`, '清除');
      if (!ok) return true;
      try {
        const r = await api('/api/reader-cache/clear', { method: 'POST', body: {} });
        refreshReaderCache();
        toast(`已清除 ${r.removed} 个缓存文件`);
      } catch (e) { toast(e.message); }
      return true;
    }
    if (btn.id === 'clearZipPass') {
      try {
        const r = await api('/api/settings', { method: 'POST', body: { clearZipPass: true } });
        state.boot.settings = r.settings;
        toast('压缩密码已清除'); await render();
      } catch (e) { toast(e.message); }
      return true;
    }
    if (btn.id === 'proxyApplyBtn') { await applyProxySetting(); return true; }
    if (btn.id === 'proxyTestBtn') { await testProxy(); return true; }
    if (btn.id === 'jmTestBtn') { await jmTestLogin(); return true; }
    if (btn.id === 'jmSaveBtn') { await saveJmAccount(); return true; }
    if (btn.id === 'jmPassEye') {
      const p = $('#setJmPass'); if (!p) return true;
      const show = p.type === 'password';           // 当前是掩码 → 点一下变明文
      p.type = show ? 'text' : 'password';
      btn.innerHTML = show ? EYE_OFF_ICON : EYE_ON_ICON;
      btn.title = show ? '隐藏密码' : '显示密码';
      try { p.focus(); p.setSelectionRange(p.value.length, p.value.length); } catch (_) {}
      return true;
    }
    if (btn.id === 'jmClearBtn') {
      const ok = await askConfirm('清除禁漫账号', '将清除本机保存的禁漫账号与密码，之后抓取会以未登录状态进行。', '确认清除');
      if (!ok) return true;
      try { await api('/api/settings', { method: 'POST', body: { clearJmPass: true, jmUser: '' } }); await bootstrap(true); await render(); toast('已清除禁漫账号'); }
      catch (e) { toast(e.message); }
      return true;
    }
    if (btn.id === 'browserCheckBtn') { await refreshBrowserStatus(false); return true; }
    if (btn.id === 'batchFetchBtn') { await startBatchFetch(); return true; }
    if (btn.id === 'batchCancelBtn') { await cancelBatchFetch(); return true; }
    if (btn.id === 'exportsOpenDir') { await openExportsDir(); return true; }
    if (d.exportreveal) { await openExportsDir(d.exportreveal); return true; }
    if (d.exportdel) { await deleteExportFile(d.exportdel); return true; }
    if (btn.id === 'purgeLostBtn') {
      const n = state.boot?.stats?.lost ?? 0;
      if (!n) { toast('当前没有失联作品'); return true; }
      const ok = await askConfirm('清理失联记录', `将永久移除 <b>${n}</b> 部失联作品的记录（书评、收藏、进度一并删除）。本地文件夹已不存在，此操作不可撤销。`, '确认清理');
      if (!ok) return true;
      try {
        const r = await api('/api/comics/purge-lost', { method: 'POST', body: { all: true } });
        await bootstrap(); renderNav(); refreshLostStatus();
        toast(`已清理 ${r.removed} 部失联记录`);
      } catch (e) { toast(e.message); }
      return true;
    }
    return false;
  };
})();
