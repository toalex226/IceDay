/* IceDay 后端路由 · integrations.js
 * 外部集成：禁漫账号与登录测试、浏览器扩展桥接、剪贴板/元数据导入。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 * 和谐模式的密码/密保校验已移动到可选插件 harmony-mode 的后端。
 */
'use strict';

const { applyFetched, importFromClipboard, parseMetadataAny } = require('../services/import-edit');
const { publicComic } = require('../services/read-models');
const { sendJson } = require('../util');
const store = require('../store');
const { testJmLogin } = require('../metadata');

module.exports = async function handleIntegrations(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();


  // 禁漫登录测试：先看正常浏览器扩展回报的登录态（不依赖 Python），再用设置里的账号走 jmcomic 校验。
  // 禁漫账号回填：设置页要把已保存的密码显示在输入框里（本机应用，密码本来就明文存在
  // data/library.json），所以单独给一个只读接口，不塞进 bootstrap —— 密码不必每次加载页面都下发。
  if (p === '/api/jm/account' && method === 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    return sendJson(res, 200, {
      user: String(store.settings.jmUser || ''),
      pass: String(store.settings.jmPass || '')
    });
  }
  if (p === '/api/jm/login-test' && method === 'POST') {
    const settings = Object.assign({}, store.settings, body || {});
    // 前端不回显密码：测试时密码框留空，就用已保存的那份。
    if (!String(settings.jmPass || '')) settings.jmPass = store.settings.jmPass || '';
    // 没填账号也允许测：扩展已回报正常浏览器登录过的话，那条路本身就是可用的登录态。
    const r = await testJmLogin(settings);
    return sendJson(res, 200, r);
  }
  // 扩展选择引导页（给默认浏览器打开的 /extension-guide.html 用）：
  // 是本机设置页的普通接口，不是扩展回传接口，因此放在下面 /api/extension/* 令牌校验之前。
  if (p === '/api/extension/guide' && method === 'GET') {
    const fs = require('fs'), path = require('path');
    const root = path.join(__dirname, '..', '..');
    const dirs = {
      chrome: path.join(root, 'extension'),
      firefox: path.join(root, 'extension-firefox')
    };
    const st = require('../extension-bridge').status();
    return sendJson(res, 200, {
      online: !!st.online, loggedIn: !!st.loggedIn, port: st.port || 17820,
      dirs, exists: { chrome: fs.existsSync(dirs.chrome), firefox: fs.existsSync(dirs.firefox) }
    });
  }
  // 只按 chrome / firefox 白名单打开两套扩展目录，不接受任意路径。
  if (p === '/api/extension/open-dir' && method === 'POST') {
    const fs = require('fs'), path = require('path');
    const kind = String((body && body.kind) || '');
    if (kind !== 'chrome' && kind !== 'firefox') return sendJson(res, 400, { error: '只支持 chrome / firefox' });
    const dir = path.join(__dirname, '..', '..', kind === 'chrome' ? 'extension' : 'extension-firefox');
    if (!fs.existsSync(dir)) return sendJson(res, 404, { error: '扩展目录不存在：' + dir });
    try {
      const el = require('electron');
      if (!el.shell || !el.shell.openPath) return sendJson(res, 200, { ok: false, path: dir, error: '仅桌面客户端可打开文件夹，请手动打开该目录' });
      await el.shell.openPath(dir);
      return sendJson(res, 200, { ok: true, path: dir });
    } catch (e) {
      return sendJson(res, 200, { ok: false, path: dir, error: '打开文件夹失败：' + (e.message || '') });
    }
  }

  // 浏览器扩展桥接：软件不启动浏览器、不碰 Cookie，由用户正常 Chrome 里的扩展回传 HTML 与登录态。
  // server.js 已限定这些路径只能来自 chrome-extension:// 源；这里再校验一次性令牌。
  if (p.startsWith('/api/extension/')) {
    const bridge = require('../extension-bridge');
    if (p === '/api/extension/heartbeat' && method === 'POST') {
      if (body && body.token && !bridge.checkToken(req, body))
        return sendJson(res, 403, { error: '桥接令牌无效' });
      return sendJson(res, 200, bridge.heartbeat(body));
    }
    if (!bridge.checkToken(req, body)) return sendJson(res, 403, { error: '桥接令牌无效' });
    if (p === '/api/extension/status' && method === 'GET') return sendJson(res, 200, bridge.status());
    if (p === '/api/extension/task' && method === 'GET') return sendJson(res, 200, bridge.takeTask());
    if (p === '/api/extension/result' && method === 'POST') return sendJson(res, 200, bridge.submitResult(body));
    if (p === '/api/extension/cancel' && method === 'POST') return sendJson(res, 200, { canceled: bridge.cancelAll('已取消') });
    return sendJson(res, 404, { error: '未找到接口：' + p });
  }

  // 浏览器抓取状态：现在统一指「正常 Chrome 里的 IceDay 抓取扩展」。
  if (p === '/api/browser/status' && method === 'GET') {
    const st = require('../extension-bridge').status();
    return sendJson(res, 200, {
      ...st, available: st.online, mode: 'extension',
      enabled: store.settings.browserFetch !== false
    });
  }

  // 剪贴板导入：浏览器复制页面 → 软件自动认出作品并写回，不经过网络，不受 Cloudflare 影响。
  if (p === '/api/metadata/clipboard' && method === 'POST') {
    return sendJson(res, 200, importFromClipboard(body));
  }

  if (p === '/api/metadata/import' && method === 'POST') {
    const c = store.comic(body.id);
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const meta = parseMetadataAny(body.html, c.code);
    applyFetched(c, meta, 'html', { replaceLists: true });
    if (meta.publishDate) c.publishDate = meta.publishDate;
    store.upsertComic(c);
    return sendJson(res, 200, publicComic(c, true));
  }
  return false;
};
