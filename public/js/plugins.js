/* IceDay 前端 · plugins.js
 * 插件运行时：拉取已安装插件状态、按需加载启用插件的前端脚本。
 * 插件的业务代码全部在 plugins/<目录>/frontend.js 内；这里只做公共加载与状态查询。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

const pluginFrontendLoads = new Map();
/** 随抓取插件自动启停的内置依赖插件：不在插件包「已安装」列表与插件商店中出现（仍会按 enabled 加载其前端脚本）。 */
const HIDDEN_PLUGIN_IDS = new Set(['duplicate-review']);

/** 重新拉取 /api/plugins；返回已安装插件列表，顺带维护 state.plugin（主插件兼容别名）。 */
async function refreshPluginState() {
  try {
    const r = await api('/api/plugins');
    state.plugins = Array.isArray(r?.plugins) ? r.plugins : [];
    state.pluginAvailable = Array.isArray(r?.available) ? r.available : [];
  } catch (_) {
    state.plugins = [];
    state.pluginAvailable = [];
  }
  state.plugin = (state.plugins || []).find(p => p.id === 'JMComic-Tag-Skill') || null;
  return state.plugins;
}

function pluginById(id) {
  return (state.plugins || []).find(p => p.id === id || p.name === id) || null;
}

function pluginEnabled(id) {
  const p = pluginById(id);
  return !!(p && p.installed && p.enabled);
}

/** 抓取失败库是否可用：只有抓取插件（JMComic-Tag-Skill / Ehentai-Tag）任一已加载时才存在。
 *  两个都未加载/未安装时，左栏「抓取失败库」入口、徽标、失败库视图与失败重抓/失败名单入口一起消失；
 *  记录上的 inFailed 标记与 data/抓取失败名单.txt 保留不删，重新启用插件即可恢复。 */
function fetchPluginsLoaded() {
  return pluginEnabled('JMComic-Tag-Skill') || pluginEnabled('Ehentai-Tag') || pluginEnabled('JMComic');
}
// P3 前端边界：跨文件调用统一走 window.IceDay 命名空间（不计入跨文件全局调用点）。
window.IceDay = window.IceDay || {};
window.IceDay.plugins = Object.assign(window.IceDay.plugins || {}, { loaded: fetchPluginsLoaded });

let pluginStorePromise = null;
/** 拉取插件商店目录（GET 缓存 / force 强制刷新）；不阻塞页面渲染，失败保留已有列表。 */
async function fetchPluginStore(force = false) {
  if (pluginStorePromise) return pluginStorePromise;
  const cur = state.pluginStore || (state.pluginStore = { items: [], source: '', fetchedAt: '', error: '', loaded: false, loading: false });
  cur.loading = true;
  pluginStorePromise = (async () => {
    try {
      const r = force
        ? await api('/api/plugins/store/refresh', { method: 'POST', body: {} })
        : await api('/api/plugins/store');
      state.pluginStore = {
        items: Array.isArray(r?.items) ? r.items : [],
        source: r?.source || '',
        fetchedAt: r?.fetchedAt || '',
        error: r?.error || '',
        loaded: true,
        loading: false
      };
    } catch (e) {
      state.pluginStore = {
        items: Array.isArray(cur.items) ? cur.items : [],
        source: cur.source || '', fetchedAt: cur.fetchedAt || '',
        error: e.message || '获取插件商店失败', loaded: true, loading: false
      };
    }
    return state.pluginStore;
  })().finally(() => { pluginStorePromise = null; });
  return pluginStorePromise;
}

/** 商店展示列表：商店目录 + 已安装插件 + 内置可安装清单（首帧/离线也不空白）。 */
function storeItemsWithLocal() {
  const remote = (state.pluginStore && state.pluginStore.items) || [];
  const byId = new Map();
  for (const it of remote) { if (it && it.id && !HIDDEN_PLUGIN_IDS.has(it.id)) byId.set(it.id, { ...it }); }
  for (const p of state.plugins || []) {
    if (!p || !p.installed || p.hidden || HIDDEN_PLUGIN_IDS.has(p.id) || byId.has(p.id)) continue;
    byId.set(p.id, { id: p.id, name: p.name, version: p.version, description: p.description });
  }
  for (const p of state.pluginAvailable || []) {
    if (!p || !p.id || p.hidden || HIDDEN_PLUGIN_IDS.has(p.id) || byId.has(p.id)) continue;
    byId.set(p.id, { id: p.id, name: p.name, version: p.version, description: p.description });
  }
  return [...byId.values()];
}

/** 加载单个插件的 frontend.js（按插件 id 去重）；失败时不缓存，后续还能重试。 */
function loadPluginFrontend(plugin) {
  if (!plugin || !plugin.installed || !plugin.enabled || !plugin.frontend) return Promise.resolve(false);
  const key = plugin.id;
  if (pluginFrontendLoads.has(key)) return pluginFrontendLoads.get(key);
  const promise = new Promise(resolve => {
    const s = document.createElement('script');
    s.src = '/api/plugins/' + encodeURIComponent(plugin.id) + '/asset?file=' + encodeURIComponent(plugin.frontend)
      + (plugin.version ? '&v=' + encodeURIComponent(plugin.version) : '');
    s.onload = () => resolve(true);
    s.onerror = () => { pluginFrontendLoads.delete(key); resolve(false); };
    document.head.appendChild(s);
  });
  pluginFrontendLoads.set(key, promise);
  return promise;
}

/** 启动时加载所有已加载插件的前端脚本；JMComic-Tag-Skill 依赖这一步提供详情页 hook。 */
async function loadPluginFrontends(plugins = state.plugins) {
  if (!Array.isArray(plugins)) return;
  for (const p of plugins) {
    if (!p || !p.installed || !p.enabled) continue;
    await loadPluginFrontend(p);
  }
}
