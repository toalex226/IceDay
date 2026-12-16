/* IceDay 前端 · plugins.js
 * 插件运行时：拉取已安装插件状态、按需加载启用插件的前端脚本。
 * 插件的业务代码全部在 plugins/<目录>/frontend.js 内；这里只做公共加载与状态查询。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

const pluginFrontendLoads = new Map();

/** 重新拉取 /api/plugins；返回已安装插件列表，顺带维护 state.plugin（extra-fetch 兼容别名）。 */
async function refreshPluginState() {
  try {
    const r = await api('/api/plugins');
    state.plugins = Array.isArray(r?.plugins) ? r.plugins : [];
    state.pluginAvailable = Array.isArray(r?.available) ? r.available : [];
  } catch (_) {
    state.plugins = [];
    state.pluginAvailable = [];
  }
  state.plugin = (state.plugins || []).find(p => p.id === 'extra-fetch') || null;
  return state.plugins;
}

function pluginById(id) {
  return (state.plugins || []).find(p => p.id === id || p.name === id) || null;
}

function pluginEnabled(id) {
  const p = pluginById(id);
  return !!(p && p.installed && p.enabled);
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
