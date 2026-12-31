/* IceDay 前端 · settings-plugins.js
 * 设置页：额外设置（插件包管理 + 插件商店 + 抓取插件挂载）。由 settings.js 拆分而来。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 额外设置：插件包管理 + 插件商店 ---------------- */
/** 当前插件面板标签页：installed（已安装）/ store（插件商店）；设置页重绘后保留。 */
let pluginTab = 'installed';
const PLUGIN_ICON_FALLBACK = '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>';
/** 已知插件的图标与配色（[底色, 图标色, SVG 内容]）；未知插件用兜底齿轮图标。 */
const PLUGIN_ICONS = {
  'JMComic-Tag-Skill': ['#eef2ff', '#4f46e5', '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 15l-5-5L5 20"/>'],
  'Ehentai-Tag': ['#ecfdf5', '#059669', '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14.5 14.5 0 000 18"/><path d="M12 3a14.5 14.5 0 010 18"/>'],
  'dlsite-link': ['#fff7ed', '#ea580c', '<path d="M10 13a5 5 0 007.5.5l2-2a5 5 0 00-7-7l-1.2 1.2"/><path d="M14 11a5 5 0 00-7.5-.5l-2 2a5 5 0 007 7l1.2-1.2"/>'],
  'harmony-mode': ['#f5f3ff', '#7c3aed', '<path d="M17.9 17.9A10.4 10.4 0 0112 20c-6 0-10-8-10-8a18.5 18.5 0 015.1-5.9"/><path d="M9.9 4.2A9.3 9.3 0 0112 4c6 0 10 8 10 8a18.5 18.5 0 01-2.2 3.2"/><path d="M14.1 14.1a3 3 0 01-4.2-4.2"/><path d="M2 2l20 20"/>'],
  'screen-lock': ['#eff6ff', '#2563eb', '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/>']
};
const PLUGIN_ICON_TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2"/><path d="M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12"/><path d="M10 11v6M14 11v6"/></svg>';
const PLUGIN_ICON_DOWNLOAD = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 20h16"/></svg>';
const PLUGIN_ICON_PUZZLE = `<svg viewBox="0 0 24 24" aria-hidden="true">${PLUGIN_ICON_FALLBACK}</svg>`;
function pluginIconHtml(id) {
  const it = PLUGIN_ICONS[id];
  const style = it ? ` style="background:${it[0]};color:${it[1]}"` : '';
  return `<span class="plugin-ico"${style} aria-hidden="true"><svg viewBox="0 0 24 24">${it ? it[2] : PLUGIN_ICON_FALLBACK}</svg></span>`;
}
function pluginItemHtml(p) {
  const desc = String(p.description || '').trim();
  const sups = Array.isArray(p.supplements) ? p.supplements : [];
  const supHtml = sups.length
    ? `<p class="plugin-desc" title="该插件配套的浏览器扩展（补充件），不属于独立插件包">补充件：${sups.map(x => `${esc(x.name || x.id)} <code>${esc(x.path || '')}</code>`).join(' · ')}</p>`
    : '';
  return `<div class="plugin-card" data-pluginid="${esc(p.id)}">
    <div class="plugin-card-top">${pluginIconHtml(p.id)}
      <div class="plugin-card-head">
        <div class="plugin-card-title"><b title="${esc(p.name || p.id)}">${esc(p.name || p.id)}</b>${p.version ? `<span class="plugin-version">v${esc(p.version)}</span>` : ''}</div>
        <span class="plugin-state ${p.enabled ? 'on' : ''}">${p.enabled ? '已加载' : '未加载'}</span>
      </div>
    </div>
    <p class="plugin-desc"${desc ? ` title="${esc(desc)}"` : ''}>${esc(desc || '暂无描述')}</p>
    ${supHtml}
    <div class="plugin-card-foot">
      <label class="plugin-switch" title="打开或关闭插件加载">
        <input type="checkbox" data-plugintoggle="${esc(p.id)}" ${p.enabled ? 'checked' : ''}>
        <span class="plugin-switch-track"><span class="plugin-switch-dot"></span></span>
        <span>${p.enabled ? '已启用' : '未启用'}</span>
      </label>
      <button type="button" class="plugin-del" data-plugindelete="${esc(p.id)}" title="删除插件包">${PLUGIN_ICON_TRASH}<span>删除</span></button>
    </div>
  </div>`;
}
function pluginStoreItemHtml(p) {
  const inst = pluginById(p.id);
  const installed = !!(inst && inst.installed);
  const enabled = installed && !!inst.enabled;
  const version = p.version || (inst && inst.version) || '';
  const desc = String(p.description || '').trim();
  const badge = installed
    ? `<span class="plugin-state ${enabled ? 'on' : ''}">${enabled ? '已安装 · 已加载' : '已安装 · 未加载'}</span>`
    : '<span class="plugin-state">未下载</span>';
  const act = installed
    ? '<button type="button" class="plugin-manage" data-plugintab="installed">管理</button>'
    : `<button type="button" class="plugin-dl" data-plugininstall="${esc(p.id)}">${PLUGIN_ICON_DOWNLOAD}<span>下载</span></button>`;
  const note = installed ? '可在「已安装」中开关或删除' : '下载后自动启用，可在「已安装」中管理';
  return `<div class="plugin-card" data-storeid="${esc(p.id)}">
    <div class="plugin-card-top">${pluginIconHtml(p.id)}
      <div class="plugin-card-head">
        <div class="plugin-card-title"><b title="${esc(p.name || p.id)}">${esc(p.name || p.id)}</b>${version ? `<span class="plugin-version">v${esc(version)}</span>` : ''}</div>
        ${badge}
      </div>
    </div>
    <p class="plugin-desc"${desc ? ` title="${esc(desc)}"` : ''}>${esc(desc || '暂无描述')}</p>
    <div class="plugin-card-foot"><span class="plugin-foot-note">${note}</span>${act}</div>
  </div>`;
}
function applyPluginTab() {
  const panel = $('#pluginPanel');
  if (!panel) return;
  const tab = pluginTab === 'store' ? 'store' : 'installed';
  panel.dataset.pluginTab = tab;
  panel.querySelectorAll('.plugin-tab').forEach(btn => {
    const on = btn.dataset.plugintab === tab;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
    btn.tabIndex = on ? 0 : -1;
  });
  panel.querySelectorAll('.plugin-pane').forEach(pane => { pane.hidden = pane.dataset.pluginpane !== tab; });
}
/** 插件面板标签切换，以及商店卡片「管理」/空态「前往插件商店」的页签跳转。 */
document.addEventListener('click', e => {
  const btn = e.target?.closest?.('#pluginPanel [data-plugintab]');
  if (!btn) return;
  const next = btn.dataset.plugintab === 'store' ? 'store' : 'installed';
  if (next === pluginTab && btn.classList.contains('plugin-tab')) return;
  pluginTab = next;
  applyPluginTab();
});
function paintPluginCard() {
  // hidden 插件（随抓取插件自动启停的依赖，如 duplicate-review）不在插件包列表向用户展示。
  const installed = (state.plugins || []).filter(p => p.installed && !p.hidden);
  const loaded = installed.filter(p => p.enabled).length;
  const store = state.pluginStore || { items: [], error: '', loading: false, source: '' };
  const items = storeItemsWithLocal();
  const ci = $('#pluginCountInstalled'); if (ci) ci.textContent = String(installed.length);
  const cs = $('#pluginCountStore'); if (cs) cs.textContent = String(items.length);
  const st = $('#extraPluginStatus');
  if (st) st.textContent = installed.length ? `已加载 ${loaded} / ${installed.length} 个` : '暂无已安装插件';
  const box = $('#pluginList');
  if (box) {
    box.classList.toggle('plugin-grid', installed.length > 0);
    box.innerHTML = installed.length
      ? installed.map(pluginItemHtml).join('')
      : `<div class="plugin-empty">${PLUGIN_ICON_PUZZLE}<b>还没有安装任何插件包</b><span>去插件商店看看，下载后就能在这里开关与删除。</span><button type="button" class="btn small" data-plugintab="store">前往插件商店</button></div>`;
  }
  const ab = $('#pluginAvailable');
  if (!ab) { applyPluginTab(); return; }
  const meta = store.loading ? '正在同步…'
    : store.error ? '同步失败，显示缓存列表'
    : (store.source === 'github' || store.source === 'jsdelivr') ? `共 ${items.length} 个 · 来自 GitHub`
    : `共 ${items.length} 个`;
  const errHtml = store.error && items.length
    ? `<div class="plugin-store-err">插件商店同步失败：${esc(String(store.error).slice(0, 100))}（当前显示缓存列表）</div>`
    : '';
  const listHtml = items.length
    ? `<div class="plugin-grid">${items.map(pluginStoreItemHtml).join('')}</div>`
    : `<div class="plugin-empty">${PLUGIN_ICON_PUZZLE}<b>${store.loading ? '正在获取插件商店…' : '插件商店暂无插件'}</b><span>${store.loading ? '正在从 GitHub 同步插件目录，请稍候。' : '稍后点右上角「刷新插件商店」再试。'}</span></div>`;
  ab.innerHTML = `<div class="plugin-pane-head">
      <span class="hint" id="pluginStoreMeta">${esc(meta)}</span>
      <button type="button" class="btn small" id="extraPluginRefresh"${store.loading ? ' disabled' : ''}>刷新插件商店</button>
    </div>${errHtml}${listHtml}`;
  applyPluginTab();
}
async function loadExtraFetchPlugin() {
  const p = pluginById('JMComic-Tag-Skill');
  if (!p || !p.installed || !p.enabled) return false;
  if (window.IceDayJmTag?.fetchHtml && window.IceDayJmTag?.batchHtml) return true;
  await loadPluginFrontend(p);
  return !!(window.IceDayJmTag?.fetchHtml && window.IceDayJmTag?.batchHtml);
}
async function loadEhentaiPlugin() {
  const p = pluginById('Ehentai-Tag');
  if (!p || !p.installed || !p.enabled) return false;
  if (typeof window.IceDayEhentaiTag?.batchHtml === 'function') return true;
  await loadPluginFrontend(p);
  return typeof window.IceDayEhentaiTag?.batchHtml === 'function';
}
/** 设置页里「自动抓取 / 批量抓取元数据 JMComic」两块内容由 JMComic-Tag-Skill 插件提供；
 *  只有下载（安装）了该插件包才在设置里出现，未安装时两个插槽保持空白，不留占位卡片。 */
async function mountJmExtraCards() {
  const a = $('#setFetchSlot'), b = $('#setBatchSlot');
  if (!a || !b) return;
  const p = pluginById('JMComic-Tag-Skill');
  if (!p || !p.installed) {
    a.innerHTML = '';
    b.innerHTML = '';
    return;
  }
  if (!p.enabled) {
    a.innerHTML = '<div class="set-card" data-setcat="extra"><h2>自动抓取</h2><div class="hint" style="margin:0">JMComic-Tag-Skill 未加载，请先勾选「加载」。</div></div>';
    b.innerHTML = '<div class="set-card" data-setcat="extra"><h2>批量抓取元数据 JMComic</h2><div class="hint" style="margin:0">JMComic-Tag-Skill 未加载。</div></div>';
    return;
  }
  try {
    await loadExtraFetchPlugin();
    const plugin = window.IceDayJmTag;
    if (!plugin || typeof plugin.fetchHtml !== 'function' || typeof plugin.batchHtml !== 'function') throw new Error('插件没有提供设置内容');
    a.innerHTML = plugin.fetchHtml();
    b.innerHTML = plugin.batchHtml();
  } catch (e) {
    a.innerHTML = `<div class="set-card" data-setcat="extra"><h2>自动抓取</h2><div class="hint" style="margin:0">${esc(e.message)}</div></div>`;
    b.innerHTML = '';
    const m = $('#extraPluginMsg'); if (m) m.textContent = e.message;
  }
}
/** 设置页里「批量抓取元数据 Ehentai」由 Ehentai-Tag 插件提供，紧跟在 JMComic 批量抓取卡片下方；
 *  只有下载（安装）了该插件包才出现，未安装时插槽保持空白。 */
async function mountEhentaiBatchCard() {
  const slot = $('#setEhBatchSlot');
  if (!slot) return;
  const p = pluginById('Ehentai-Tag');
  if (!p || !p.installed) {
    slot.innerHTML = '';
    return;
  }
  if (!p.enabled) {
    slot.innerHTML = '<div class="set-card" data-setcat="extra"><h2>批量抓取元数据 Ehentai</h2><div class="hint" style="margin:0">Ehentai-Tag 未加载。</div></div>';
    return;
  }
  try {
    await loadEhentaiPlugin();
    const plugin = window.IceDayEhentaiTag;
    if (!plugin || typeof plugin.batchHtml !== 'function') throw new Error('插件没有提供设置内容');
    slot.innerHTML = plugin.batchHtml();
    if (typeof plugin.initBatch === 'function') plugin.initBatch();
  } catch (e) {
    slot.innerHTML = `<div class="set-card" data-setcat="extra"><h2>批量抓取元数据 Ehentai</h2><div class="hint" style="margin:0">${esc(e.message)}</div></div>`;
  }
}
async function mountExtraPlugin() {
  await mountJmExtraCards();
  await mountEhentaiBatchCard();
  paintPluginCard();
  if (!state.pluginStore?.loaded) {
    const p = fetchPluginStore(false);
    paintPluginCard(); // 立刻显示“正在同步…”
    p.then(() => {
      if (document.body.contains($('#pluginAvailable'))) { paintPluginCard(); applySetCards(); }
    });
  }
  applySetCards();
}
async function refreshPluginStatus() {
  await refreshPluginState();
  paintPluginCard();
  await mountExtraPlugin();
  applySetCards();
  return state.plugin;
}
