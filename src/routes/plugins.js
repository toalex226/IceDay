/* IceDay 后端路由 · plugins.js
 * 插件包：列表 / 安装 / 启停 / 删除 / 资源服务；非插件管理接口交由已加载插件后端处理。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const pluginManager = require('../plugin-manager');
const { sendJson } = require('../util');
const disclaimer = require('../plugin-disclaimer');

function decodeKey(raw) {
  try { return decodeURIComponent(raw); } catch (_) { return raw; }
}

/** 重复检视库随抓取插件自动启用：运行中启用抓取插件后，补做启动时该做的检视库目录登记与孤儿认领。 */
function ensureAutoDuplicateReview() {
  try {
    const dupLink = require('../duplicate-review-link');
    if (dupLink.active()) { dupLink.ensureFolder(); dupLink.adoptOrphans(); }
  } catch (e) { console.error('[IceDay] 检视库自动初始化失败：', e && e.message); }
}

module.exports = async function handlePlugins(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();

  /* ---------------- 插件包管理 ---------------- */
  // 联网抓取插件的免责声明：三语正文与当前有效同意记录；正文唯一来源在 src/plugin-disclaimer.js。
  if (p === '/api/plugins/disclaimer' && method === 'GET') {
    return sendJson(res, 200, disclaimer.payload());
  }
  // 记录用户已阅读并确认免责声明；语言与插件 id 均按白名单校验。
  const consent = p.match(/^\/api\/plugins\/([^/]+)\/consent$/);
  if (consent && method === 'POST') {
    try { return sendJson(res, 200, { ok: true, consent: disclaimer.recordConsent(decodeKey(consent[1]), body.lang) }); }
    catch (e) { return sendJson(res, e.status || 400, { error: e.message || '确认失败' }); }
  }
  if (p === '/api/plugins' && method === 'GET') {
    const snap = pluginManager.snapshot();
    // 顶层保留单个插件的旧式字段，兼容非浏览器调用；新前端读 plugins 数组。
    const primary = snap.plugins.find(x => x.id === 'JMComic-Tag-Skill')
      || snap.available.find(x => x.id === 'JMComic-Tag-Skill')
      || pluginManager.status('JMComic-Tag-Skill');
    return sendJson(res, 200, { ...snap, ...(primary || {}) });
  }

  // 插件商店目录：GET 用缓存/联网取一次；POST /refresh 强制从 GitHub 分支重新拉取。
  if (p === '/api/plugins/store' && method === 'GET') {
    try { return sendJson(res, 200, await pluginManager.store(false)); }
    catch (e) { return sendJson(res, 200, { items: [], source: 'builtin', fetchedAt: '', error: e.message || '获取插件商店失败' }); }
  }
  if (p === '/api/plugins/store/refresh' && method === 'POST') {
    try { return sendJson(res, 200, await pluginManager.store(true)); }
    catch (e) { return sendJson(res, 200, { items: [], source: 'builtin', fetchedAt: '', error: e.message || '刷新插件商店失败' }); }
  }

  const install = p.match(/^\/api\/plugins\/([^/]+)\/install$/);
  if (install && method === 'POST') {
    try {
      const dupBefore = pluginManager.isEnabled('duplicate-review');
      const out = await pluginManager.install(decodeKey(install[1]));
      if (!dupBefore) ensureAutoDuplicateReview();
      return sendJson(res, 200, out);
    }
    catch (e) {
      const status = e && e.status ? e.status : 502;
      return sendJson(res, status, { error: e.message || '插件安装失败', ...(e && e.code ? { code: e.code } : {}) });
    }
  }

  const toggle = p.match(/^\/api\/plugins\/([^/]+)\/toggle$/);
  if (toggle && method === 'POST') {
    const key = decodeKey(toggle[1]);
    const dupBefore = pluginManager.isEnabled('duplicate-review');
    const before = pluginManager.status(key);
    if (!before || !before.installed) return sendJson(res, 404, { error: '插件不存在或未安装' });
    const target = body.enabled === undefined ? !before.enabled : !!body.enabled;
    let next;
    try { next = pluginManager.setEnabled(key, target); }
    catch (e) {
      const status = e && e.status ? e.status : 400;
      return sendJson(res, status, { error: e.message || '切换插件失败', ...(e && e.code ? { code: e.code } : {}) });
    }
    if (!next) return sendJson(res, 404, { error: '插件不存在或未安装' });
    if (!dupBefore && pluginManager.isEnabled('duplicate-review')) ensureAutoDuplicateReview();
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
    catch (e) { return sendJson(res, (e && e.status) || 404, { error: e.message || '插件不存在或未安装', ...(e && e.code ? { code: e.code } : {}) }); }
  }

  // 单部抓取和批量/自动抓取已统一由 JMComic-Tag-Skill 插件后端接管；
  // 插件未安装/未加载时不会调用其 handler，核心也不保留这些接口的兜底实现。
  if (!p.startsWith('/api/plugins') && await pluginManager.dispatch(req, res, u, body)) return true;

  return false;
};
