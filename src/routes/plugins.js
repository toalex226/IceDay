/* IceDay 后端路由 · plugins.js
 * 插件包：列表 / 安装 / 启停 / 删除 / 资源服务；非插件管理接口交由已加载插件后端处理。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const {
  pluginManager,
  sendJson
} = require('../api-shared');

function decodeKey(raw) {
  try { return decodeURIComponent(raw); } catch (_) { return raw; }
}

module.exports = async function handlePlugins(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();

  /* ---------------- 插件包管理 ---------------- */
  if (p === '/api/plugins' && method === 'GET') {
    const snap = pluginManager.snapshot();
    // 顶层保留 extra-fetch 的老字段，兼容旧的非浏览器调用；新前端读 plugins 数组。
    const extra = snap.plugins.find(x => x.id === 'extra-fetch')
      || snap.available.find(x => x.id === 'extra-fetch')
      || pluginManager.status('extra-fetch');
    return sendJson(res, 200, { ...snap, ...(extra || {}) });
  }

  // extra-fetch 仍兼容原来的 /api/plugins/extra-fetch/install；其他插件可用通用路径。
  const install = p.match(/^\/api\/plugins\/([^/]+)\/install$/);
  if (install && method === 'POST') {
    try { return sendJson(res, 200, await pluginManager.install(decodeKey(install[1]))); }
    catch (e) { return sendJson(res, 502, { error: e.message || '插件安装失败' }); }
  }

  const toggle = p.match(/^\/api\/plugins\/([^/]+)\/toggle$/);
  if (toggle && method === 'POST') {
    const key = decodeKey(toggle[1]);
    const before = pluginManager.status(key);
    if (!before || !before.installed) return sendJson(res, 404, { error: '插件不存在或未安装' });
    const target = body.enabled === undefined ? !before.enabled : !!body.enabled;
    const next = pluginManager.setEnabled(key, target);
    if (!next) return sendJson(res, 404, { error: '插件不存在或未安装' });
    return sendJson(res, 200, {
      ...next,
      changed: next.enabled !== before.enabled,
      message: next.enabled ? `${next.name} 已加载` : `${next.name} 已卸载`
    });
  }

  const asset = p.match(/^\/api\/plugins\/([^/]+)\/asset$/);
  if (asset && method === 'GET') {
    const key = decodeKey(asset[1]);
    const name = String(u.searchParams.get('file') || '');
    const buf = pluginManager.asset(key, name);
    if (!buf) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': name.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8',
      'Content-Length': buf.length, 'Cache-Control': 'no-cache'
    });
    return res.end(buf);
  }

  const del = p.match(/^\/api\/plugins\/([^/]+)$/);
  if (del && method === 'DELETE') {
    try { return sendJson(res, 200, pluginManager.uninstall(decodeKey(del[1]))); }
    catch (e) { return sendJson(res, 404, { error: e.message || '插件不存在或未安装' }); }
  }

  // 单部抓取（JMComic-Tag-Skill）和批量抓取（extra-fetch）都由各自插件后端接管；
  // 未安装/未加载时这里不会调用对应后端，核心也不再保留这些接口的兜底实现。
  if (!p.startsWith('/api/plugins') && await pluginManager.dispatch(req, res, u, body)) return true;

  return false;
};
