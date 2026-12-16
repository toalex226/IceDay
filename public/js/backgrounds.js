/* IceDay 前端 · backgrounds.js
 * 阅读背景与颜色选择器、历史背景列表、各区域背景预览与保存。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 阅读背景颜色与方案 ---------------- */
const DEFAULT_READER_BG = '#1c1c1c';
/** 阅读背景默认五档：白色 / 护眼色 / 黑色 / 灰色 / 星空色。 */
const BG_PRESETS = [['#ffffff', '白色'], ['#f5ecd9', '护眼色'], ['#1c1c1c', '黑色'], ['#333333', '灰色'], ['#1b2440', '星空色']];
const APP_BG_PRESETS = [['#f4f6fa', '默认浅色'], ['#eef2f8', '雾蓝'], ['#f7f3e8', '米白'], ['#e8f3ec', '淡绿'], ['#f6ecf2', '淡粉'], ['#1f2430', '深色']];
/** 把界面里的区域名映射成后端设置字段，避免各处手写三套字段名。 */
function bgPatch(area, patch) {
  const cfg = BG_AREAS_UI[area] || BG_AREAS_UI.content;
  const out = {};
  for (const key of ['mode', 'color', 'image', 'fit', 'pos', 'edge', 'edgeColor', 'edgeBlur']) if (key in patch) out[cfg[key]] = patch[key];
  return out;
}
/** 区域图片预览的 CSS 变量：与主界面使用同一套适配规则，选图/切换适配方式时即时反映。
 *  urlOverride 用于「选完文件还没上传」的本地 objectURL 即时预览。 */
function bgPreviewStyle(s, cfg, urlOverride) {
  const mode = s?.[cfg.mode] || 'default';
  const url = urlOverride || bgImageUrl(s, cfg);
  if (url) {
    const fit = bgFitOf(s, cfg);
    const { size, repeat } = bgFitCss(fit);
    const contain = fit === 'contain';
    const edge = contain ? bgEdgeOf(s, cfg) : 'blur';
    const blurEdge = contain && edge === 'blur';
    const base = contain && edge === 'color' ? bgEdgeColorOf(s, cfg) : '#1f2937';
    return `--pv-color:${base};--pv-main:url("${url}");--pv-size:${size};--pv-repeat:${repeat};`
      + `--pv-pos:${bgPosCss(bgPosOf(s, cfg))};`
      + `--pv-layer:${blurEdge ? `url("${url}")` : 'none'};--pv-blur:${blurEdge ? bgEdgeBlurOf(s, cfg) : 0}px`;
  }
  const rawColor = String(s?.[cfg.color] || '');
  const color = /^#[0-9a-f]{6}$/i.test(rawColor) ? rawColor : cfg.fallback;
  return `--pv-color:${mode === 'color' ? color : cfg.fallback};--pv-main:none;--pv-layer:none;--pv-blur:0px`;
}
/** 设置里存的是历史缓存 id，状态文案显示原始文件名，方便认出是哪张图。 */
function bgHistoryName(id) {
  const it = (state.bgHistory?.items || []).find(x => x.id === id);
  return it ? it.name : (id ? '已缓存图片' : '');
}
/** 区域的简短状态文案：当前图片与适配方式，方便一眼确认。 */
function bgAreaMeta(s, cfg) {
  const fit = BG_FITS.find(x => x[0] === bgFitOf(s, cfg))?.[1] || '填充裁切';
  const pos = BG_POSITIONS.find(x => x[0] === bgPosOf(s, cfg))?.[1] || '居中';
  if (s?.[cfg.image]) {
    const contain = bgFitOf(s, cfg) === 'contain';
    const edge = contain
      ? (bgEdgeOf(s, cfg) === 'blur' ? `模糊延展 ${bgEdgeBlurOf(s, cfg)}px` : `过渡色 ${bgEdgeColorOf(s, cfg)}`)
      : '';
    return `当前图片：${bgHistoryName(s[cfg.image])} · ${fit} · ${pos}${edge ? ' · ' + edge : ''}`;
  }
  return '尚未选择图片（支持 jpg / png / webp / gif / bmp / avif，单张不超过 20MB）';
}
/** 每个区域一套独立控件；data 属性里带区域名，事件委托统一处理。 */
function appBgAreaHtml(area, title, tip) {
  const cfg = BG_AREAS_UI[area], s = state.boot?.settings || {};
  const mode = s[cfg.mode] || 'default';
  const rawColor = String(s[cfg.color] || '');
  const color = /^#[0-9a-f]{6}$/i.test(rawColor) ? rawColor : cfg.fallback;
  const fit = bgFitOf(s, cfg), pos = bgPosOf(s, cfg);
  const edge = bgEdgeOf(s, cfg), edgeColor = bgEdgeColorOf(s, cfg), blur = bgEdgeBlurOf(s, cfg);
  const imageMode = mode === 'image' && !!s[cfg.image];
  const showEdge = fit === 'contain';
  return `<div class="appbg-area" data-bgarea="${area}">
    <h3>${esc(title)}</h3><div class="hint" style="margin:0 0 8px">${esc(tip)}</div>
    <div class="appbg-modes">
      ${[['default', '默认'], ['color', '纯色'], ['image', '图片']].map(([v, label]) =>
        `<button type="button" class="appbg-mode ${mode === v ? 'on' : ''}" data-bgmode="${area}:${v}">${label}</button>`).join('')}
    </div>
    <div class="form-row"><label>颜色方案</label><div class="appbg-presets">${APP_BG_PRESETS.map(([c, n]) =>
      `<button type="button" class="appbg-preset ${mode === 'color' && color.toLowerCase() === c ? 'on' : ''}" data-bgcolor="${area}:${c}" title="${esc(n)}"><span style="background:${c}"></span>${esc(n)}</button>`).join('')}</div></div>
    <div class="form-row"><label>自定义颜色</label><input type="color" data-bgcustom="${area}" value="${esc(color)}"><button type="button" class="btn small primary" data-bgapply="${area}">应用此颜色</button></div>
    <div class="form-row"><label>背景图片</label>
      <input type="file" class="appbg-file" data-bgfile="${area}" accept="image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif,.jpg,.jpeg,.jfif,.png,.webp,.gif,.bmp,.avif" hidden>
      <button type="button" class="btn small primary" data-bgpick="${area}">选择图片</button>
      <button type="button" class="btn small danger" data-bgclear="${area}" ${s[cfg.image] ? '' : 'disabled'}>移除图片</button>
      <span class="hint" style="margin:0">${s[cfg.image] ? '已设置背景图片' : '尚未选择图片'}</span></div>
    <div class="form-row"><label>适配方式</label><div class="appbg-seg" role="group" aria-label="${esc(title)}图片适配方式">
      ${BG_FITS.map(([v, label]) => `<button type="button" class="appbg-segbtn ${fit === v ? 'on' : ''}" data-bgfit="${area}:${v}">${label}</button>`).join('')}
    </div></div>
    <div class="form-row"><label>对齐位置</label><div class="appbg-seg" role="group" aria-label="${esc(title)}图片对齐位置">
      ${BG_POSITIONS.map(([v, label]) => `<button type="button" class="appbg-segbtn ${pos === v ? 'on' : ''}" data-bgpos="${area}:${v}">${label}</button>`).join('')}
    </div></div>
    <div class="appbg-edge" data-bgedgewrap="${area}" ${showEdge ? '' : 'hidden'}>
      <div class="form-row"><label>边缘过渡</label><div class="appbg-seg" role="group" aria-label="${esc(title)}留边过渡方式">
        ${BG_EDGES.map(([v, label]) => `<button type="button" class="appbg-segbtn ${edge === v ? 'on' : ''}" data-bgedge="${area}:${v}">${label}</button>`).join('')}
      </div></div>
      <div class="form-row" data-bgedgecolorwrap="${area}" ${edge === 'color' ? '' : 'hidden'}><label>过渡色</label>
        <input type="color" data-bgedgecolor="${area}" value="${esc(edgeColor)}">
        <button type="button" class="btn small" data-bgedgepick="${area}">从图片取色</button>
        <button type="button" class="btn small primary" data-bgedgecolorapply="${area}">应用过渡色</button>
        <span class="hint" style="margin:0">越接近图片边缘色，过渡越自然</span></div>
      <div class="form-row" data-bgedgeblurwrap="${area}" ${edge === 'blur' ? '' : 'hidden'}><label>模糊强度</label>
        <input type="range" class="appbg-range" min="0" max="120" step="4" value="${blur}" data-bgedgeblur="${area}">
        <span class="hint" style="margin:0" data-bgedgeblurval="${area}">${blur}px</span></div>
    </div>
    <div class="appbg-preview-box">
      <div class="appbg-preview${imageMode ? '' : ' is-empty'}" data-bgpreview="${area}" style="${esc(bgPreviewStyle(s, cfg))}" title="${esc(title)}背景预览"></div>
      <div class="appbg-preview-meta" data-bgmeta="${area}">${esc(bgAreaMeta(s, cfg))}</div>
    </div>
  </div>`;
}
/** 只更新某个区域的预览与按钮选中态（不改整页 DOM），用于切换适配方式等轻量交互。 */
function paintBgArea(area) {
  const cfg = BG_AREAS_UI[area], s = state.boot?.settings || {};
  const wrap = document.querySelector(`.appbg-area[data-bgarea="${area}"]`);
  if (!wrap) return;
  const fit = bgFitOf(s, cfg), pos = bgPosOf(s, cfg);
  const edge = bgEdgeOf(s, cfg), edgeColor = bgEdgeColorOf(s, cfg), blur = bgEdgeBlurOf(s, cfg);
  const imageMode = s[cfg.mode] === 'image' && !!s[cfg.image];
  wrap.querySelectorAll('[data-bgfit]').forEach(b => b.classList.toggle('on', b.dataset.bgfit === `${area}:${fit}`));
  wrap.querySelectorAll('[data-bgpos]').forEach(b => b.classList.toggle('on', b.dataset.bgpos === `${area}:${pos}`));
  wrap.querySelectorAll('[data-bgmode]').forEach(b => b.classList.toggle('on', b.dataset.bgmode === `${area}:${s[cfg.mode] || 'default'}`));
  wrap.querySelectorAll('[data-bgedge]').forEach(b => b.classList.toggle('on', b.dataset.bgedge === `${area}:${edge}`));
  const edgeWrap = wrap.querySelector(`[data-bgedgewrap="${area}"]`);
  if (edgeWrap) edgeWrap.hidden = fit !== 'contain';
  const colorWrap = wrap.querySelector(`[data-bgedgecolorwrap="${area}"]`);
  if (colorWrap) colorWrap.hidden = edge !== 'color';
  const blurWrap = wrap.querySelector(`[data-bgedgeblurwrap="${area}"]`);
  if (blurWrap) blurWrap.hidden = edge !== 'blur';
  const colorInp = wrap.querySelector(`input[data-bgedgecolor="${area}"]`);
  if (colorInp) colorInp.value = edgeColor;
  const blurInp = wrap.querySelector(`[data-bgedgeblur="${area}"]`);
  if (blurInp) blurInp.value = String(blur);
  const blurVal = wrap.querySelector(`[data-bgedgeblurval="${area}"]`);
  if (blurVal) blurVal.textContent = blur + 'px';
  const pv = wrap.querySelector(`[data-bgpreview="${area}"]`);
  if (pv) {
    pv.setAttribute('style', bgPreviewStyle(s, cfg));
    pv.classList.toggle('is-empty', !imageMode);
  }
  const meta = wrap.querySelector(`[data-bgmeta="${area}"]`);
  if (meta) meta.textContent = bgAreaMeta(s, cfg);
  const clr = wrap.querySelector(`[data-bgclear="${area}"]`);
  if (clr) clr.disabled = !s[cfg.image];
}
/* ---------------- 历史背景缓存 ---------------- */
/** 设置页「历史背景」区块：每张图片下直接勾选使用范围，勾选/取消都可逆，不是「应用到」那种加法操作。
 *  一个区域只能用一张图，勾选别处时该区域原来的勾选会由后端自动解除（互斥）。 */
function bgHistoryHtml() {
  const h = state.bgHistory || { items: [], count: 0, bytes: 0 };
  const areas = [['content', '内容区'], ['nav', '左侧导航栏'], ['top', '顶部栏']];
  const unused = h.items.filter(x => !x.usedBy?.length).length;
  return `<div class="form-row">
      <button type="button" class="btn small" id="bgHistRefresh">刷新</button>
      <button type="button" class="btn small" id="bgHistClearUnused" ${unused ? '' : 'disabled'}>清除未使用${unused ? `（${unused}）` : ''}</button>
      <button type="button" class="btn small danger" id="bgHistClearAll" ${h.count ? '' : 'disabled'}>清空全部历史</button>
      <span class="hint" style="margin:0" id="bgHistStat">${h.count} 张 · ${esc(fmtBytes(h.bytes || 0))}</span></div>
    ${h.count ? `<div class="bghist-grid">${h.items.map(x => `
      <div class="bghist-item${x.usedBy?.length ? ' in-use' : ''}">
        <img src="/api/settings/bg-history/file?id=${encodeURIComponent(x.id)}" loading="lazy" decoding="async" alt="${esc(x.name)}">
        <div class="bghist-info"><div class="bghist-name" title="${esc(x.name)}">${esc(x.name)}</div>
          <div class="hint" style="margin:0">${esc(fmtBytes(x.size || 0))} · ${esc(String(x.addedAt || '').slice(0, 16).replace('T', ' '))}</div>
          <div class="bghist-scopes">${areas.map(([a, l]) =>
            `<label class="bghist-scope"><input type="checkbox" data-bghistscope="${esc(x.id)}:${a}" ${x.usedBy?.includes(a) ? 'checked' : ''}>${esc(l)}</label>`).join('')}</div></div>
        <div class="bghist-ops"><button type="button" class="btn small danger" data-bghistdel="${esc(x.id)}">删除</button></div>
      </div>`).join('')}</div>` : '<div class="hint" style="margin:0">还没有历史背景。上传一张后就会自动保存在这里。</div>'}`;
}
async function loadBgHistory() {
  try { state.bgHistory = await api('/api/settings/bg-history'); }
  catch (_) { state.bgHistory = { items: [], count: 0, bytes: 0 }; }
}
/** 只重画历史区块并同步各区域预览，保留设置页滚动位置，避免整页跳动。 */
function repaintBgHistory() {
  const box = $('#bgHistoryBox');
  if (!box) return;
  const keep = $('#content')?.scrollTop || 0;
  box.innerHTML = bgHistoryHtml();
  if ($('#content')) $('#content').scrollTop = keep;
  document.querySelectorAll('.appbg-area').forEach(el => paintBgArea(el.dataset.bgarea));
}
function syncAfterBgHistory(r) {
  state.boot.settings = r.settings;
  state.bgHistory = r.history || state.bgHistory;
  bgImageStamp = Date.now();
  applyAppBackground();
  repaintBgHistory();
}
/** 固定左栏文字色：写盘后重刷背景变量与预设选中态，不整页重绘、不跳回顶部。 */
async function saveNavTextColor(v) {
  const color = /^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v).toLowerCase() : '';
  try {
    const r = await api('/api/settings', { method: 'POST', body: { navTextColor: color } });
    state.boot.settings = r.settings;
    applyAppBackground();
    document.querySelectorAll('#navTextPresets [data-navtext]').forEach(b =>
      b.classList.toggle('on', (b.dataset.navtext || '') === color));
    const inp = $('#setNavTextColor');
    if (inp) inp.value = color || '#1f2937';
    toast(color ? '导航栏文字颜色已更新' : '导航栏文字改为跟随背景');
  } catch (e) { toast('保存失败：' + e.message); }
}
async function refreshBgHistory() { await loadBgHistory(); repaintBgHistory(); toast('历史背景已刷新'); }
/** 勾选 / 取消勾选某张历史背景在某个区域的使用：可逆，且一个区域只保留一张图。 */
async function toggleBgHistoryScope(id, area, on) {
  try {
    const r = await api('/api/settings/bg-history/scope', { method: 'POST', body: { id, area, on } });
    syncAfterBgHistory(r);
    toast(on ? '已用于' + (BG_AREAS_UI[area]?.title || '该区域') : '已取消' + (BG_AREAS_UI[area]?.title || '该区域') + '的使用');
  } catch (e) {
    toast('设置失败：' + e.message);
    repaintBgHistory(); // 回滚勾选框，避免显示与实际状态不一致
  }
}
async function deleteBgHistory(id) {
  const it = (state.bgHistory?.items || []).find(x => x.id === id);
  const using = it?.usedBy?.length ? `\n\n这张图正用于${it.usedBy.map(a => BG_AREAS_UI[a]?.title || a).join('、')}，删除后这些区域会回到默认背景。` : '';
  if (!confirm(`从历史缓存中删除「${it?.name || '这张图片'}」？${using}`)) return;
  try {
    const r = await api('/api/settings/bg-history?id=' + encodeURIComponent(id), { method: 'DELETE' });
    syncAfterBgHistory(r);
    toast('已删除该历史背景');
  } catch (e) { toast('删除失败：' + e.message); }
}
async function clearBgHistory(all) {
  const h = state.bgHistory || { items: [] };
  const unused = h.items.filter(x => !x.usedBy?.length).length;
  if (all) {
    if (!h.count || !confirm(`清空全部 ${h.count} 张历史背景？\n\n正在使用的背景也会一并清除，对应区域回到默认。之后需要重新上传。`)) return;
  } else {
    if (!unused || !confirm(`清除 ${unused} 张未使用的历史背景？\n\n正在使用的背景会保留。`)) return;
  }
  try {
    const r = await api('/api/settings/bg-history' + (all ? '?all=1' : '?unused=1'), { method: 'DELETE' });
    syncAfterBgHistory(r);
    toast(all ? '历史背景已清空' : `已清除 ${r.removed} 张未使用背景`);
  } catch (e) { toast('清除失败：' + e.message); }
}
function hsvToRgb(h, s, v) {
  const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
  const seg = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(h / 60) % 6];
  return seg.map(n => Math.round((n + m) * 255));
}
function hsvToHex(h, s, v) {
  return '#' + hsvToRgb(h, s, v).map(n => n.toString(16).padStart(2, '0')).join('');
}
function hexToHsv(hex) {
  const r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) h = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  if (h < 0) h += 360;
  return { h, s: max ? d / max : 0, v: max };
}
function currentBg() {
  const s = state.boot.settings;
  return s.readerBgEnabled && /^#[0-9a-f]{6}$/i.test(s.readerBg || '') ? s.readerBg : DEFAULT_READER_BG;
}
function applyReaderBg() {
  const st = $('#rStage'); if (!st) return;
  const c = currentBg();
  if (st.classList.contains('book-mode')) { st.style.background = ''; st.style.setProperty('--bk-tint', c); }
  else { st.style.background = c; st.style.removeProperty('--bk-tint'); }
}
let bgHSV = hexToHsv(DEFAULT_READER_BG), bgSaveTimer = null;
function paintColorPicker() {
  const hex = currentBg();
  bgHSV = hexToHsv(hex);
  const a = (bgHSV.h - 90) * Math.PI / 180;
  const dot = $('#cpDot');
  if (dot) { dot.style.left = (50 + bgHSV.s * 50 * Math.cos(a)) + '%'; dot.style.top = (50 + bgHSV.s * 50 * Math.sin(a)) + '%'; }
  const bar = $('#cpValue');
  if (bar) bar.style.background = `linear-gradient(to right,#000,${hsvToHex(bgHSV.h, bgHSV.s, 1)})`;
  const handle = $('#cpHandle'); if (handle) handle.style.left = (bgHSV.v * 100) + '%';
  const prev = $('#cpPreview'); if (prev) prev.style.background = hex;
  const inp = $('#cpHex'); if (inp && document.activeElement !== inp) inp.value = hex.toUpperCase();
}
function persistReaderBg() {
  clearTimeout(bgSaveTimer);
  bgSaveTimer = setTimeout(() => {
    const s = state.boot.settings;
    api('/api/settings', { method: 'POST', body: { readerBg: s.readerBg, readerBgEnabled: s.readerBgEnabled, readerThemeId: s.readerThemeId } })
      .catch(e => toast(e.message));
  }, 220);
}
function setReaderColor(hex) {
  hex = String(hex || '').toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(hex)) return;
  Object.assign(state.boot.settings, { readerBg: hex, readerBgEnabled: true, readerThemeId: '' });
  const on = $('#setReaderBgOn'); if (on) on.checked = true;
  paintColorPicker(); applyReaderBg();
  document.querySelectorAll('.theme-chip').forEach(x => x.classList.remove('active'));
  persistReaderBg();
}
function themeChips() {
  const list = state.boot.readerThemes || [], active = state.boot.settings.readerThemeId;
  return list.length ? list.map(t =>
    `<button class="theme-chip ${active === t.id ? 'active' : ''}" data-applytheme="${esc(t.id)}" title="应用方案"><span class="theme-swatch" style="background:${esc(t.color)}"></span><span>${esc(t.name)}</span><span class="theme-del" data-deltheme="${esc(t.id)}" title="删除方案">×</span></button>`).join('')
    : '<span class="hint">还没有保存的方案，选好颜色后输入名称保存即可</span>';
}
async function applyReaderTheme(id) {
  try {
    const r = await api('/api/reader-themes/apply', { method: 'POST', body: { id } });
    state.boot.settings = r.settings;
    const on = $('#setReaderBgOn'); if (on) on.checked = true;
    paintColorPicker(); applyReaderBg();
    const list = $('#themeList'); if (list) list.innerHTML = themeChips();
    closeMenus();
    toast('已应用「' + ((state.boot.readerThemes || []).find(t => t.id === id)?.name || '') + '」背景');
  } catch (e) { toast(e.message); }
}
let cpDrag = null;
function updateFromPicker(e) {
  if (!cpDrag) return;
  if (cpDrag.kind === 'wheel') {
    const r = $('#cpWheel').getBoundingClientRect(), R = r.width / 2;
    const dx = e.clientX - (r.left + R), dy = e.clientY - (r.top + R);
    const s = Math.min(1, Math.hypot(dx, dy) / R);
    const h = (Math.atan2(dy, dx) * 180 / Math.PI + 90 + 360) % 360;
    setReaderColor(hsvToHex(h, s, bgHSV.v));
  } else {
    const r = $('#cpValue').getBoundingClientRect();
    const v = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    setReaderColor(hsvToHex(bgHSV.h, bgHSV.s, v));
  }
}
document.addEventListener('mousedown', e => {
  const wheel = e.target.closest('#cpWheel'), bar = e.target.closest('#cpValue');
  if (!wheel && !bar) return;
  e.preventDefault();
  cpDrag = { kind: wheel ? 'wheel' : 'value' };
  updateFromPicker(e);
});
document.addEventListener('mousemove', e => { if (cpDrag) updateFromPicker(e); });
document.addEventListener('mouseup', () => { cpDrag = null; });
