/* IceDay 前端 · settings-events.js
 * 设置页/全局输入事件：失联状态刷新、输入与变更监听。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

async function refreshLostStatus() {
  const lc = $('#lostCount');
  if (lc) lc.textContent = state.boot?.stats?.lost ?? 0;
}
async function refreshReaderCache() {
  const el = $('#readerCacheInfo');
  if (!el) return;
  try {
    const r = await api('/api/reader-cache');
    const mb = (r.bytes || 0) / 1048576;
    el.textContent = r.count
      ? `已缓存 ${r.count} 页 · 约 ${mb.toFixed(mb >= 10 ? 0 : 1)} MB`
      : '暂无缓存（阅读超大页面时自动生成）';
  } catch (_) { el.textContent = '—'; }
}

// 模糊强度滑杆拖动时实时预览（不落盘，松开 change 再保存），避免每动一下都发请求。
document.addEventListener('input', e => {
  const t = e.target;
  if (t?.id === 'setCropTolerance') { const v = $('#cropTolVal'); if (v) v.textContent = t.value; return; }
  // 标签库设置 · 相似标签：按名字筛选等效关系。
  if (t?.id === 'simSearch') { const u = tagUi(); u.simQ = t.value; paintSimilarList(); return; }
  if (!t.matches?.('input[data-bgedgeblur]')) return;
  const area = t.dataset.bgedgeblur, cfg = BG_AREAS_UI[area];
  if (!cfg) return;
  const n = Math.max(0, Math.min(120, Math.round(Number(t.value) || 0)));
  state.boot.settings[cfg.edgeBlur] = n;
  document.documentElement.style.setProperty(cfg.filterVar, n > 0 ? `blur(${n}px)` : 'none');
  const pv = document.querySelector(`[data-bgpreview="${area}"]`);
  if (pv) pv.style.setProperty('--pv-blur', n + 'px');
  const val = document.querySelector(`[data-bgedgeblurval="${area}"]`);
  if (val) val.textContent = n + 'px';
});
document.addEventListener('change', async e => {
  // 插件包「加载 / 不加载」：写状态后刷新页面，让前后端都按新状态重新装载。
  if (e.target?.matches?.('input[data-plugintoggle]')) {
    const input = e.target;
    const id = input.dataset.plugintoggle;
    const want = input.checked;
    input.disabled = true;
    // 勾选加载联网抓取插件前先确认免责声明；取消时恢复未勾选且不发请求。取消加载无需确认。
    if (want && typeof ensurePluginDisclaimer === 'function' && !(await ensurePluginDisclaimer(id))) {
      input.checked = false;
      input.disabled = false;
      return;
    }
    try {
      const r = await api('/api/plugins/' + encodeURIComponent(id) + '/toggle', { method: 'POST', body: { enabled: want } });
      toast(r.message || (r.enabled ? '已加载，页面即将刷新' : '已卸载，页面即将刷新'));
      setTimeout(() => location.reload(), 450);
    } catch (err) {
      input.checked = !want;
      input.disabled = false;
      toast('切换失败：' + err.message);
    }
    return;
  }
  // 阅读画质：选完即存，下次打开页面按新档位生成/读取缓存。
  if (e.target?.id === 'setReaderQuality') {
    try {
      const r = await api('/api/settings', { method: 'POST', body: { readerPageQuality: e.target.value } });
      state.boot.settings = r.settings;
      refreshReaderCache();
      const label = { auto: '自动（长边 3000px）', high: '极致清晰（长边 4000px）', original: '原图不处理' }[e.target.value] || '';
      toast('阅读画质已设为：' + label);
    } catch (err) { toast(err.message); refreshReaderCache(); }
    return;
  }
  // 个性化设置「自动裁剪白边」：即时生效 + 自动保存（滑杆松开才提交，拖动中只更新数值标签）。
  if (e.target?.id === 'setAutoCrop') return saveCropSettings({ autoCrop: e.target.checked });
  if (e.target?.id === 'setCropSmartBg') return saveCropSettings({ cropSmartBg: e.target.checked });
  if (e.target?.id === 'setCropTolerance') return saveCropSettings({ cropTolerance: Number(e.target.value) });
  const scopeEl = e.target?.closest?.('input[data-bghistscope]');
  if (scopeEl) {
    const [id, area] = scopeEl.dataset.bghistscope.split(':');
    return toggleBgHistoryScope(id, area, scopeEl.checked);
  }
  // 设置页「背景图片」文件选择：内容区 / 导航栏都先弹出对应区域的裁剪窗口，确认后才上传。
  const bgFile = e.target?.closest?.('input[data-bgfile]');
  if (bgFile) {
    const file = bgFile.files && bgFile.files[0];
    const area = bgFile.dataset.bgfile;
    if (file) {
      if (area === 'nav' || area === 'content') {
        const objectUrl = URL.createObjectURL(file);
        openBgCropModal(area, { url: objectUrl, name: file.name, revoke: () => URL.revokeObjectURL(objectUrl) });
      } else {
        await uploadBgImage(area, file);
      }
    }
    bgFile.value = '';
    return;
  }
  // 完整显示时的边缘过渡：模糊强度滑杆 / 过渡色选择器，松开即保存。
  if (e.target.matches?.('input[data-bgedgeblur]')) {
    await saveBgDisplay(e.target.dataset.bgedgeblur, 'edgeBlur', e.target.value);
    return;
  }
  if (e.target.matches?.('input[data-bgedgecolor]')) {
    await saveBgDisplay(e.target.dataset.bgedgecolor, 'edgeColor', e.target.value);
    return;
  }
  // 禁漫账号：离开输入框就落盘，不依赖页面底部的「保存设置」（以前漏点就白填了，重启还是一片空白）。
  if (e.target.id === 'setJmUser' || e.target.id === 'setJmPass') {
    saveJmAccount({ silent: true }).catch(() => {});
    return;
  }
  if (e.target.id === 'batchScope') {
    const v = e.target.value;
    const b = $('#batchFetchBtn');
    if (b && !b.disabled) {
      b.textContent = v === 'failed' ? '重抓失败库作品' : v === 'all' ? '重抓全部作品' : '开始批量抓取';
    }
    return;
  }
  if (e.target.id === 'batchIncludeManual') { state.batchIncludeManual = e.target.checked; return; }
  if (e.target.id === 'moveTargetSel') { state.moveTarget = e.target.value; return; }
  if (e.target.id === 'setReaderBgOn') {
    state.boot.settings.readerBgEnabled = e.target.checked; state.boot.settings.readerThemeId = '';
    paintColorPicker(); applyReaderBg(); $('#themeList').innerHTML = themeChips(); persistReaderBg(); return;
  }
  if (e.target.id === 'cpHex') {
    let v = e.target.value.trim(); if (v && !v.startsWith('#')) v = '#' + v;
    if (/^#[0-9a-f]{6}$/i.test(v)) setReaderColor(v);
    else { toast('颜色格式应为 #RRGGBB'); e.target.value = currentBg().toUpperCase(); }
    return;
  }
  if (e.target.id === 'setNavModeSel') {
    try {
      await api('/api/settings', { method: 'POST', body: { navMode: e.target.value } });
      state.boot.settings.navMode = e.target.value;
      applyNavMode();
      toast(e.target.value === 'collapsible' ? '左侧导航栏：收纳式（点三条杠弹出）'
        : e.target.value === 'hover' ? '左侧导航栏：悬停式（鼠标移到左侧展开，移走收起）' : '左侧导航栏：常驻式');
    } catch (err) { toast(err.message); }
    return;
  }
  if (e.target.id === 'setNavTextColor') return saveNavTextColor(e.target.value);
});
document.addEventListener('focusin', e => { if (e.target?.id === 'pageJump') e.target.select(); });
// 个性化设置「个人中心编辑方式」：两组三选一，点一下即存即生效（失败回滚选中态并提示）。
document.addEventListener('click', async e => {
  const opt = e.target?.closest?.('[data-pestyleval]');
  if (!opt) return;
  const box = opt.closest('[data-pestyle]');
  const key = box?.dataset?.pestyle;
  const val = opt.dataset.pestyleval;
  if (!box || !['profileReviewStyle', 'profileShowcaseStyle'].includes(key)) return;
  const msg = box.closest('.set-card')?.querySelector('[data-pestylemsg]');
  if (state.boot.settings[key] === val) return;
  const prev = state.boot.settings[key];
  const mark = v => box.querySelectorAll('[data-pestyleval]').forEach(b => {
    const on = b.dataset.pestyleval === v;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  state.boot.settings[key] = val;
  mark(val);
  if (msg) msg.textContent = '';
  try {
    const r = await api('/api/settings', { method: 'POST', body: { [key]: val } });
    if (r?.settings) Object.assign(state.boot.settings, r.settings);
  } catch (err) {
    state.boot.settings[key] = prev;
    mark(prev);
    if (msg) msg.textContent = '保存失败：' + (err.message || '请求失败');
  }
});
