/* IceDay 插件 · breath-bloom/frontend.js
 * 呼吸柔雾背景色：10 组 Air Bloom 柔雾渐变，内容区与左侧导航栏各自独立选择。
 * 由插件管理器在启用时加载；依赖主程序提供的 state/api/toast/esc 等全局能力。
 */
'use strict';

/** 10 组 Air Bloom 配色：白底 + 三层柔色雾团（色值来自推文原图）。 */
const BLOOM_PALETTES = [
  { id: 'optimus-peach', name: '01 蜜桃光', colors: ['#FFABAB', '#FE9E8E', '#FB9D6A'] },
  { id: 'glacier-mist', name: '02 冰川雾', colors: ['#A2EFE8', '#70C4FA', '#4E8BFF'] },
  { id: 'sakura-silk', name: '03 樱绫', colors: ['#FFD8E2', '#FAA6C4', '#E97EA6'] },
  { id: 'citrus-sun', name: '04 柑橘日', colors: ['#FFE89B', '#FFBA70', '#FA845E'] },
  { id: 'wisteria-air', name: '05 紫藤风', colors: ['#F7C2E4', '#C6A8FC', '#87A8FF'] },
  { id: 'matcha-dew', name: '06 抹茶露', colors: ['#E3F4A0', '#96E0AA', '#4FC098'] },
  { id: 'coral-dawn', name: '07 珊瑚晓', colors: ['#B2DAFF', '#FFB0BA', '#FC9272'] },
  { id: 'honey-champagne', name: '08 蜜香槟', colors: ['#F8E6C6', '#EBC194', '#D69470'] },
  { id: 'lagoon-breeze', name: '09 泻湖风', colors: ['#C0F4DC', '#68D4DA', '#3B92E8'] },
  { id: 'rose-quartz', name: '10 玫瑰晶', colors: ['#E6CCFA', '#F8AEBA', '#EE7F76'] }
];
const BLOOM_BY_ID = new Map(BLOOM_PALETTES.map(p => [p.id, p]));
const bloomState = { content: '', nav: '', motion: true };

/** 生成白底 + 三层错落柔雾的多层径向渐变；低透明度柔边保证文字对比度。 */
function bloomGradient(p) {
  if (!p) return '';
  const [c1, c2, c3] = p.colors;
  return [
    `radial-gradient(ellipse 58% 54% at 20% 22%, ${c1}b8 0%, ${c1}73 42%, transparent 72%)`,
    `radial-gradient(ellipse 56% 56% at 82% 30%, ${c2}99 0%, ${c2}59 42%, transparent 74%)`,
    `radial-gradient(ellipse 64% 58% at 50% 88%, ${c3}a6 0%, ${c3}66 40%, transparent 74%)`
  ].join(',');
}

/** 把当前配置应用到 html 根节点：只加 class 与 --bloom-* 变量，不动核心 CSS 变量原值。 */
function applyBloom() {
  const root = document.documentElement;
  const cg = bloomGradient(BLOOM_BY_ID.get(bloomState.content));
  const ng = bloomGradient(BLOOM_BY_ID.get(bloomState.nav));
  root.classList.toggle('bloom-content', !!cg);
  root.classList.toggle('bloom-nav', !!ng);
  root.classList.toggle('bloom-motion-off', !bloomState.motion);
  if (cg) root.style.setProperty('--bloom-content-grad', cg);
  else root.style.removeProperty('--bloom-content-grad');
  if (ng) root.style.setProperty('--bloom-nav-grad', ng);
  else root.style.removeProperty('--bloom-nav-grad');
  paintBloomSettings();
}
/** 设置页里一个区域的配色选择与预览。 */
function bloomAreaHtml(area, title, tip) {
  const cur = bloomState[area] || '';
  return `<div class="bloom-area" data-bloomarea="${area}">
    <div class="bloom-area-head"><h3>${esc(title)}</h3><span class="hint">${esc(tip)}</span>
      <button type="button" class="btn small bloom-off-btn ${cur ? '' : 'primary'}" data-bloomoff="${area}">关闭</button></div>
    <div class="bloom-palette-grid">
      ${BLOOM_PALETTES.map(p => `<button type="button" class="bloom-chip ${cur === p.id ? 'on' : ''}" data-bloompick="${area}:${p.id}" title="${esc(p.name)}">
        <span class="bloom-chip-swatch" style="background-image:${esc(bloomGradient(p))}"></span>
        <span class="bloom-chip-name">${esc(p.name)}</span>
      </button>`).join('')}
    </div>
    <div class="bloom-preview ${cur ? '' : 'is-empty'}" data-bloompreview="${area}" title="${esc(title)}呼吸柔雾预览"></div>
  </div>`;
}
function bloomSettingsHtml() {
  return `<section class="set-card" id="setBloom" data-setcat="personal"><h2>呼吸柔雾背景色</h2>
    <div class="hint" style="margin:0 0 8px">10 组柔雾渐变，白底三层柔光缓慢呼吸；内容区与左栏可分别选择，选完即生效。</div>
    ${bloomAreaHtml('content', '内容区', '作品列表与详情页')}
    ${bloomAreaHtml('nav', '左侧导航栏', '书库与标签入口')}
    <div class="form-row" style="margin-top:12px"><label>呼吸动效</label>
      <label class="opt-row" style="margin:0"><input type="checkbox" id="bloomMotion" ${bloomState.motion ? 'checked' : ''}>缓慢呼吸（关闭则为静态柔雾）</label></div>
    <div class="hint" style="margin:0">系统开启「减少动态效果」时自动静止。关闭某区或停用插件，即恢复原来的背景设置。</div>
  </section>`;
}
/** 只刷新选中态与预览，不重建整卡（避免点击后焦点丢失）。 */
function paintBloomSettings() {
  const card = document.getElementById('setBloom');
  if (!card) return;
  for (const area of ['content', 'nav']) {
    const cur = bloomState[area] || '';
    card.querySelectorAll(`[data-bloompick^="${area}:"]`).forEach(b =>
      b.classList.toggle('on', b.dataset.bloompick === `${area}:${cur}`));
    const off = card.querySelector(`[data-bloomoff="${area}"]`);
    if (off) off.classList.toggle('primary', !cur);
    const pv = card.querySelector(`[data-bloompreview="${area}"]`);
    if (pv) {
      const g = bloomGradient(BLOOM_BY_ID.get(cur));
      pv.style.backgroundImage = g || '';
      pv.classList.toggle('is-empty', !g);
      pv.title = `${area === 'content' ? '内容区' : '左侧导航栏'}呼吸柔雾预览${g ? '：' + BLOOM_BY_ID.get(cur).name : '（未启用）'}`;
    }
  }
  const m = card.querySelector('#bloomMotion');
  if (m) m.checked = bloomState.motion !== false;
}
/** 由主程序在每次渲染设置页后调用：把插件卡片挂到「软件背景」卡片之后。 */
function mountBloomSettings() {
  const anchor = document.getElementById('setAppBg');
  if (!anchor) return;
  const old = document.getElementById('setBloom');
  if (old) old.remove();
  anchor.insertAdjacentHTML('afterend', bloomSettingsHtml());
  const card = document.getElementById('setBloom');
  if (!card) return;
  card.addEventListener('click', async e => {
    const pick = e.target.closest('[data-bloompick]');
    const off = e.target.closest('[data-bloomoff]');
    if (!pick && !off) return;
    const area = pick ? pick.dataset.bloompick.split(':')[0] : off.dataset.bloomoff;
    const id = pick ? pick.dataset.bloompick.split(':')[1] : '';
    try {
      const r = await api('/api/breath-bloom/settings', { method: 'POST', body: { [area]: id } });
      Object.assign(bloomState, r);
      applyBloom();
      toast(id ? `已应用「${BLOOM_BY_ID.get(id).name}」` : '已关闭呼吸柔雾背景色');
    } catch (err) { toast(err.message || '保存呼吸柔雾设置失败'); }
  });
  card.addEventListener('change', async e => {
    if (e.target.id !== 'bloomMotion') return;
    const motion = !!e.target.checked;
    try {
      const r = await api('/api/breath-bloom/settings', { method: 'POST', body: { motion } });
      Object.assign(bloomState, r);
      applyBloom();
    } catch (err) { toast(err.message || '保存呼吸动效失败'); }
  });
  paintBloomSettings();
}
function ensureBloomCss() {
  if (document.getElementById('breathBloomCss')) return;
  const link = document.createElement('link');
  link.id = 'breathBloomCss';
  link.rel = 'stylesheet';
  link.href = '/api/plugins/breath-bloom/asset?file=frontend.css&v=1.0.0';
  document.head.appendChild(link);
}
async function initBloomPlugin() {
  try {
    const r = await api('/api/breath-bloom/status');
    if (r && typeof r === 'object') Object.assign(bloomState, r);
  } catch (_) { /* 后端未就绪时保持默认关闭 */ }
  applyBloom();
}
window.IceDayBreathBloom = {
  init: initBloomPlugin,
  mountSettings: mountBloomSettings,
  applyBloom,
  palettes: BLOOM_PALETTES
};
ensureBloomCss();
if (typeof state !== 'undefined' && state.boot) initBloomPlugin();
