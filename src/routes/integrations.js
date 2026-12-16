/* IceDay 后端路由 · integrations.js
 * 外部集成：和谐模式校验、禁漫账号与登录测试、抓取窗口、剪贴板/元数据导入。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const {
  applyFetched,
  importFromClipboard,
  normalizeHarmonyPass,
  parseMetadataAny,
  publicComic,
  sendJson,
  store,
  testJmLogin
} = require('../api-shared');

module.exports = async function handleIntegrations(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();


  // 和谐模式退出/清除密码时的密码校验：密码只留本机，前端拿不到明文，只能把输入送回来比对。
  if (p === '/api/harmony/verify' && method === 'POST') {
    const saved = String(store.settings.harmonyPass || '');
    if (!saved) return sendJson(res, 200, { ok: true, noPass: true });
    const input = normalizeHarmonyPass(body.pass);
    return sendJson(res, 200, { ok: !!input && input === saved });
  }

  // 清除和谐模式密码时的密保校验：已设置的密保问题（1–5 道）答对任意一道即可。
  if (p === '/api/harmony/security-check' && method === 'POST') {
    const saved = (store.settings.harmonySecurityAnswers || []).map(x => String(x || '').trim().toLowerCase());
    if (!saved.some(Boolean)) return sendJson(res, 200, { ok: false, notSet: true });
    const answers = Array.isArray(body.answers) ? body.answers : [];
    const ok = saved.some((v, i) => v && String(answers[i] ?? '').trim().toLowerCase() === v);
    return sendJson(res, 200, { ok });
  }

  // 禁漫登录测试：先看「抓取窗口」里的登录态（不依赖 Python），再用设置里的账号走 jmcomic 校验。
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
    // 没填账号也允许测：抓取窗口里登录过的话，那条路本身就是可用的登录态。
    const r = await testJmLogin(settings);
    return sendJson(res, 200, r);
  }
  // 浏览器抓取通道：站点被 Cloudflare 挡住时，在软件内开一个抓取窗口取页面。
  if (p === '/api/browser/status' && method === 'GET') {
    let mod = null, cdp = null;
    try { mod = require('./fetch-window'); } catch (_) { mod = null; }
    try { cdp = require('./browser-cdp'); } catch (_) { cdp = null; }
    let st;
    if (mod) {
      st = mod.status();
      // 内置窗口不可用时（浏览器模式），再看外部调试端口是否开着
      if (!st.available && cdp) {
        try {
          const ext = await cdp.status();
          if (ext.available) st = { ...ext, mode: 'cdp', opened: true };
          else st.error = (st.error || '') + (ext.error ? `；外部调试端口：${ext.error}` : '');
        } catch (_) { /* 保持内置窗口的结论 */ }
      }
    } else if (cdp) {
      try { st = { ...(await cdp.status()), mode: 'cdp' }; }
      catch (e) { st = { available: false, mode: 'none', error: e.message || '检测失败' }; }
    } else {
      st = { available: false, mode: 'none', error: '当前环境不支持浏览器抓取' };
    }
    return sendJson(res, 200, { ...st, enabled: store.settings.browserFetch !== false });
  }
  if (p === '/api/browser/open' && method === 'POST') {
    const pick = String(store.settings.metadataBaseUrl || '').split(/[,，\s]+/).map(s => s.trim()).filter(Boolean)[0];
    const url = String(body.url || '').trim() || pick || 'https://18comic.vip';
    try {
      const mod = require('./fetch-window');
      const r = await mod.open(url);
      return sendJson(res, 200, { opened: true, mode: 'window', url: r.url || url });
    } catch (e) {
      return sendJson(res, 200, { opened: false, error: e.message || '打开抓取窗口失败' });
    }
  }
  if (p === '/api/browser/close' && method === 'POST') {
    try { require('./fetch-window').close(); return sendJson(res, 200, { closed: true }); }
    catch (e) { return sendJson(res, 200, { closed: false, error: e.message }); }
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
