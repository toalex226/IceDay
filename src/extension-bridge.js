'use strict';

/**
 * IceDay 浏览器扩展桥接通道（唯一归属）
 *
 * 软件不启动任何浏览器、不读不写任何 Cookie：
 * 用户在自己手动打开的正常 Chrome / Firefox 里登录禁漫，装在其中的极简扩展通过
 * 127.0.0.1 把「页面 HTML」与「是否已登录」的结论交给软件。
 *
 * 所有接口只服务 /api/extension/*，必须来自 chrome-extension:// 或 moz-extension:// 源；
 * 除首次心跳注册（用于下发一次性令牌）外，均须携带 X-IceDay-Bridge-Token。
 * 零运行时依赖。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const HEARTBEAT_TTL = 20000;
const CONFIG_FILE = process.env.ICEDAY_BRIDGE_CONFIG
  || path.join(require('./root').APP_ROOT, 'data', 'extension-bridge.json');

let port = Number(process.env.PORT) || 17820;
let token = '';
let state = { online: false, at: 0, loggedIn: false, url: '', user: '' };
const queue = [];
let inFlight = null;
let seq = 0;

function setPort(p) {
  const n = Number(p);
  if (Number.isFinite(n) && n > 0) port = n;
  return port;
}

/** 令牌一次生成长期复用；用户只需在扩展里填一次端口，首次心跳即自动获取令牌。 */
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
  } catch (_) { /* 只读目录时仅保存在内存，重启后重新生成 */ }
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

/** 扩展后台桥接页每次轮询都会上报一次心跳，顺带回报正常浏览器里的禁漫登录态。 */
function heartbeat(body = {}) {
  state = {
    online: true,
    at: Date.now(),
    loggedIn: !!body.loggedIn,
    url: String(body.url || '').slice(0, 500),
    user: String(body.user || '').slice(0, 120)
  };
  return { ok: true, at: state.at, port, token: getToken(), heartbeatTtl: HEARTBEAT_TTL };
}

function status() {
  const online = state.online && Date.now() - state.at < HEARTBEAT_TTL;
  return {
    online,
    loggedIn: online && state.loggedIn,
    via: online && state.loggedIn ? 'extension' : '',
    url: online ? state.url : '',
    user: online ? state.user : '',
    port,
    token: getToken(),
    pending: queue.length + (inFlight ? 1 : 0),
    at: state.at,
    error: online ? '' : '扩展未连接：请在正常浏览器（Chrome / Firefox）里安装 IceDay 抓取扩展并打开桥接页'
  };
}

/** 给 src/metadata.js 的 browserLogin() / browserHasLogin() 用的统一登录态结论。 */
function loginState() {
  const s = status();
  return {
    available: s.online,
    loggedIn: s.loggedIn,
    via: s.loggedIn ? 'extension' : '',
    url: s.url,
    user: s.user,
    note: s.loggedIn ? '正常浏览器已登录禁漫，抓取通过扩展复用该登录态' : '',
    error: s.online
      ? '扩展已连接，但正常浏览器里还没登录禁漫（或登录态已过期）'
      : '扩展未连接：请在正常浏览器（Chrome / Firefox）里安装 IceDay 抓取扩展并打开桥接页'
  };
}

function settle(t, value, err) {
  clearTimeout(t.timer);
  if (err) t.reject(err);
  else t.resolve(value);
}

/** 扩展领取一个待抓任务；一次只发一个，批量抓取本来就是串行的。 */
function takeTask() {
  const s = status();
  if (!s.online) return { task: null, status: s };
  if (inFlight) {
    if (inFlight.expiresAt > Date.now()) return { task: null, status: s };
    const stale = inFlight;
    inFlight = null;
    settle(stale, null, new Error('上一条抓取任务已超时'));
  }
  while (queue.length) {
    const t = queue.shift();
    if (t.expiresAt <= Date.now()) {
      settle(t, null, new Error('任务排队超时'));
      continue;
    }
    inFlight = t;
    return {
      task: { id: t.id, url: t.url, timeoutMs: Math.max(1000, t.expiresAt - Date.now()) },
      status: s
    };
  }
  return { task: null, status: s };
}

/** 扩展回传页面 HTML 或失败原因，唤醒对应的 requestHtml()。 */
function submitResult(body = {}) {
  const id = String(body.id || '');
  const cur = inFlight;
  if (!cur || cur.id !== id) return { ok: false, error: '任务不存在或已超时' };
  inFlight = null;
  const err = body.error ? new Error(String(body.error).slice(0, 400)) : null;
  if (err) settle(cur, null, err);
  else settle(cur, {
    html: String(body.html || ''),
    finalUrl: String(body.finalUrl || cur.url).slice(0, 1000)
  }, null);
  return { ok: true };
}

/** 软件侧等待扩展在正常浏览器里取回页面；任一时刻只有一个在途任务。 */
function requestHtml(url, { waitMs = 25000 } = {}) {
  return new Promise((resolve, reject) => {
    const s = status();
    if (!s.online) return reject(new Error(s.error));
    const ms = Number.isFinite(waitMs) && waitMs > 0 ? waitMs : 25000;
    const t = {
      id: 'e' + (++seq) + '-' + Date.now().toString(36),
      url: String(url || ''),
      expiresAt: Date.now() + ms,
      resolve,
      reject,
      timer: null
    };
    t.timer = setTimeout(() => {
      if (inFlight && inFlight.id === t.id) inFlight = null;
      const i = queue.indexOf(t);
      if (i >= 0) queue.splice(i, 1);
      reject(new Error(`扩展在 ${Math.round(ms / 1000)} 秒内没拿到成品页；请确认正常浏览器（Chrome / Firefox）已打开桥接页、已登录禁漫且没有停在验证页`));
    }, ms);
    if (t.timer.unref) t.timer.unref();
    queue.push(t);
  });
}

/** 取消批量抓取 / 退出时把在途任务全部唤醒，避免悬挂的 Promise。 */
function cancelAll(reason = '抓取已取消') {
  const all = [...queue, ...(inFlight ? [inFlight] : [])];
  queue.length = 0;
  inFlight = null;
  const err = new Error(reason);
  err.canceled = true;
  for (const t of all) settle(t, null, err);
  return all.length;
}

module.exports = {
  setPort, getToken, isExtensionOrigin, checkToken,
  heartbeat, status, loginState, takeTask, submitResult, requestHtml, cancelAll,
  HEARTBEAT_TTL
};
