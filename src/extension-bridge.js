'use strict';
/**
 * IceDay 浏览器扩展桥接通道（唯一归属）
 * 软件不启动浏览器、不读 Cookie：扩展通过 127.0.0.1 把页面 HTML、登录态与「是否正在等用户过验证」交给软件。
 * 接口只服务 /api/extension/*，须来自 chrome-extension:// 或 moz-extension:// 源并带 X-IceDay-Bridge-Token（首次心跳除外）。零依赖。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const HEARTBEAT_TTL = 20000;
const VERIFY_MAX_WAIT = 10 * 60 * 1000; // 等用户在浏览器手动过 Cloudflare 验证的上限
const VERIFY_REPOLL = 5000;
const CONFIG_FILE = process.env.ICEDAY_BRIDGE_CONFIG
  || path.join(require('./root').APP_ROOT, 'data', 'extension-bridge.json');
let port = Number(process.env.PORT) || 17820;
let token = '';
let state = { online: false, at: 0, loggedIn: false, url: '', user: '', verifying: false, verifySince: 0, verifyUrl: '' };
const queue = [];
let inFlight = null, seq = 0;
function setPort(p) {
  const n = Number(p);
  if (Number.isFinite(n) && n > 0) port = n;
  return port;
}
/** 令牌一次生成长期复用；扩展填一次端口，首次心跳即自动获取令牌。 */
function getToken() {
  if (token) return token;
  const env = String(process.env.ICEDAY_BRIDGE_TOKEN || '').trim();
  if (/^[a-f0-9]{32}$/.test(env)) return (token = env);
  try {
    const j = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    if (j && typeof j.token === 'string' && /^[a-f0-9]{32}$/.test(j.token)) return (token = j.token);
  } catch (_) { /* 首次运行或文件损坏：重新生成 */ }
  token = crypto.randomBytes(16).toString('hex');
  try {
    fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ token }, null, 2), 'utf8');
  } catch (_) { /* 只读目录时仅保存在内存 */ }
  return token;
}
/** 只接受 Chrome/Edge 与 Firefox 扩展源；普通网页即使知道本机端口也过不了这一关。 */
function isExtensionOrigin(origin) {
  if (typeof origin !== 'string') return false;
  if (/^(?:chrome-extension|extension):\/\/[a-p]{32}$/.test(origin)) return true;
  return /^moz-extension:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(origin);
}
function checkToken(req, body) {
  const h = (req && req.headers) || {};
  const got = String(h['x-iceday-bridge-token'] || h['x-iceday-token'] || (body && body.token) || '');
  const want = getToken();
  if (got.length !== want.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want)); }
  catch (_) { return false; }
}
function clearVerifyState() {
  if (state.verifying) state = { ...state, verifying: false, verifySince: 0, verifyUrl: '' };
}

/** 扩展心跳：上报登录态与人工验证等待状态；验证期间延长当前任务等待，并返回 abort 让扩展停掉已取消的任务。 */
function heartbeat(body = {}) {
  const now = Date.now();
  state = {
    online: true, at: now, loggedIn: !!body.loggedIn,
    url: String(body.url || '').slice(0, 500), user: String(body.user || '').slice(0, 120),
    verifying: !!body.verifying,
    verifySince: body.verifying ? (Number(body.verifySince) || now) : 0,
    verifyUrl: body.verifying ? String(body.verifyUrl || '').slice(0, 500) : ''
  };
  if (inFlight && state.verifying) {
    // 用户正在手动过验证：延长这条任务等待，不再按 25 秒判超时、也不向下一条跳
    inFlight.verifying = true;
    inFlight.verifySince = inFlight.verifySince || state.verifySince;
    inFlight.expiresAt = Math.max(inFlight.expiresAt, now + 30000);
    armTask(inFlight, 1500);
  } else if (inFlight && inFlight.verifying) {
    // 验证已结束（通过/放弃）：给页面加载留出收尾时间
    inFlight.verifying = false;
    inFlight.expiresAt = Math.max(inFlight.expiresAt, now + 15000);
    armTask(inFlight, Math.max(50, inFlight.expiresAt - now));
  }
  const abort = !!(body.taskId && (!inFlight || inFlight.id !== String(body.taskId)));
  return { ok: true, at: state.at, port, token: getToken(), heartbeatTtl: HEARTBEAT_TTL, abort };
}

function status() {
  const online = state.online && Date.now() - state.at < HEARTBEAT_TTL;
  const verifying = online && state.verifying;
  return {
    online, loggedIn: online && state.loggedIn, via: online && state.loggedIn ? 'extension' : '',
    url: online ? state.url : '', user: online ? state.user : '',
    verifying, verifySince: verifying ? state.verifySince : 0, verifyUrl: verifying ? state.verifyUrl : '',
    port, token: getToken(), pending: queue.length + (inFlight ? 1 : 0), at: state.at,
    error: online ? '' : '扩展未连接：请在正常浏览器（Chrome / Firefox）里安装 IceDay 抓取扩展并打开桥接页'
  };
}
/** 给 src/metadata.js 的 browserLogin() / browserHasLogin() 用的统一登录态结论。 */
function loginState() {
  const s = status();
  return {
    available: s.online, loggedIn: s.loggedIn, via: s.loggedIn ? 'extension' : '', url: s.url, user: s.user,
    note: s.loggedIn ? '正常浏览器已登录禁漫，抓取通过扩展复用该登录态' : '',
    error: s.online
      ? (s.verifying ? '正常浏览器正停在安全验证页，请在已切到的标签里手动通过验证' : '扩展已连接，但正常浏览器里还没登录禁漫（或登录态已过期）')
      : '扩展未连接：请在正常浏览器（Chrome / Firefox）里安装 IceDay 抓取扩展并打开桥接页'
  };
}

function settle(t, value, err) {
  clearTimeout(t.timer);
  if (err) t.reject(err); else t.resolve(value);
}
function dropTask(t) {
  const i = queue.indexOf(t);
  if (i >= 0) queue.splice(i, 1);
  if (inFlight === t) inFlight = null;
}
function failTask(t, msg) { dropTask(t); clearVerifyState(); settle(t, null, new Error(msg)); }
function armTask(t, ms) {
  clearTimeout(t.timer);
  t.timer = setTimeout(() => onTaskTimer(t), Math.max(20, ms));
  if (t.timer.unref) t.timer.unref();
}
function onTaskTimer(t) {
  const now = Date.now();
  if (inFlight === t && (state.verifying || t.verifying)) {
    // 等用户手动过验证：每 5 秒复查，直到 10 分钟上限；期间不判 25 秒超时
    const since = t.verifySince || state.verifySince || now;
    if (now - since < VERIFY_MAX_WAIT) { t.expiresAt = Math.max(t.expiresAt, now + 30000); armTask(t, VERIFY_REPOLL); return; }
    failTask(t, `等待你在正常浏览器完成安全验证超过 ${Math.round(VERIFY_MAX_WAIT / 60000)} 分钟，已放弃本次抓取；请在打开的验证标签里通过验证后重试`);
    return;
  }
  if (now < t.expiresAt) { armTask(t, t.expiresAt - now); return; }
  dropTask(t);
  settle(t, null, new Error(state.verifying
    ? '扩展在等待人工验证时超时'
    : `扩展在 ${Math.round(t.baseWait / 1000)} 秒内没拿到成品页；请确认正常浏览器（Chrome / Firefox）已打开桥接页、已登录禁漫且没有停在验证页`));
}

/** 扩展领取一个待抓任务；一次只发一个，批量抓取本来就是串行的。人工验证期间不派新任务。 */
function takeTask() {
  const s = status();
  if (!s.online || s.verifying) return { task: null, status: s };
  if (inFlight) {
    if (inFlight.expiresAt > Date.now()) return { task: null, status: s };
    const stale = inFlight; inFlight = null;
    settle(stale, null, new Error('上一条抓取任务已超时'));
  }
  while (queue.length) {
    const t = queue.shift();
    if (t.expiresAt <= Date.now()) { settle(t, null, new Error('任务排队超时')); continue; }
    inFlight = t;
    return { task: { id: t.id, url: t.url, timeoutMs: Math.max(1000, t.expiresAt - Date.now()) }, status: s };
  }
  return { task: null, status: s };
}

/** 扩展回传页面 HTML 或失败原因，唤醒对应的 requestHtml()；验证态随任务结束一并清除。 */
function submitResult(body = {}) {
  const id = String(body.id || '');
  const cur = inFlight;
  if (!cur || cur.id !== id) return { ok: false, error: '任务不存在或已超时' };
  inFlight = null;
  if (cur.verifying || state.verifying) clearVerifyState();
  const err = body.error ? new Error(String(body.error).slice(0, 400)) : null;
  if (err) settle(cur, null, err);
  else settle(cur, { html: String(body.html || ''), finalUrl: String(body.finalUrl || cur.url).slice(0, 1000) }, null);
  return { ok: true };
}

/** 软件侧等待扩展在正常浏览器里取回页面；任一时刻只有一个在途任务。验证期间自动延长等待。 */
function requestHtml(url, { waitMs = 25000 } = {}) {
  return new Promise((resolve, reject) => {
    const s = status();
    if (!s.online) return reject(new Error(s.error));
    const ms = Number.isFinite(waitMs) && waitMs > 0 ? waitMs : 25000;
    const t = {
      id: 'e' + (++seq) + '-' + Date.now().toString(36), url: String(url || ''),
      baseWait: ms, expiresAt: Date.now() + ms, verifying: false, verifySince: 0,
      resolve, reject, timer: null
    };
    armTask(t, ms);
    queue.push(t);
  });
}

/** 取消批量抓取 / 退出时把在途任务全部唤醒，避免悬挂的 Promise。 */
function cancelAll(reason = '抓取已取消') {
  const all = [...queue, ...(inFlight ? [inFlight] : [])];
  queue.length = 0; inFlight = null; clearVerifyState();
  const err = new Error(reason); err.canceled = true;
  for (const t of all) settle(t, null, err);
  return all.length;
}

module.exports = {
  setPort, getToken, isExtensionOrigin, checkToken,
  heartbeat, status, loginState, takeTask, submitResult, requestHtml, cancelAll,
  HEARTBEAT_TTL
};
