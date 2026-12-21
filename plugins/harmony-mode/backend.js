'use strict';

/**
 * 和谐模式后端：密码与密保校验。
 * 仅当插件已安装且已加载时才会由 src/plugin-manager.js 分发；插件未加载时这两个接口返回 404。
 */
const { normalizeHarmonyPass, sendJson, store } = require('../../src/api-shared');

async function handle(req, res, u, body) {
  const p = u.pathname;
  const method = req.method.toUpperCase();

  // 退出/清除密码时的密码校验：密码只留本机，前端拿不到明文，只能把输入送回来比对。
  if (p === '/api/harmony/verify' && method === 'POST') {
    const saved = String(store.settings.harmonyPass || '');
    if (!saved) return sendJson(res, 200, { ok: true, noPass: true }), true;
    const input = normalizeHarmonyPass(body.pass);
    sendJson(res, 200, { ok: !!input && input === saved });
    return true;
  }

  // 清除密码时的密保校验：已设置的密保问题（1–5 道）答对任意一道即可。
  if (p === '/api/harmony/security-check' && method === 'POST') {
    const saved = (store.settings.harmonySecurityAnswers || []).map(x => String(x || '').trim().toLowerCase());
    if (!saved.some(Boolean)) return sendJson(res, 200, { ok: false, notSet: true }), true;
    const answers = Array.isArray(body.answers) ? body.answers : [];
    const ok = saved.some((v, i) => v && String(answers[i] ?? '').trim().toLowerCase() === v);
    sendJson(res, 200, { ok });
    return true;
  }

  return null;
}

module.exports = function create() { return { handle }; };
