'use strict';
/** 元数据联网基础层：请求节流、Electron/Node fetch、错误分类、Cloudflare/验证页识别、扩展桥接与站点登录态缓存。 */
const { isCanceled, onCancel, cancelError } = require('../cancel');

const netState = {
  lastBrowserError: '',
  browserFetchMark: { at: 0, loggedIn: false },
  browserEnabled: true,
  blockedHook: null,
  browserLoginCache: { at: 0, key: '', value: null },
  lastGoodBase: '', timeoutStreak: 0
};

let electronFetch = null;
try {
  if (process.versions.electron) {
    const { net } = require('electron');
    if (net && typeof net.fetch === 'function') electronFetch = net.fetch.bind(net);
  }
} catch (_) { /* 非 Electron 环境 */ }
const doFetch = electronFetch || global.fetch;

/** 两次站点请求之间至少间隔 300ms；超时 6 秒、网络错误只重试一次，失败时能快速给出结论。 */
const REQUEST_GAP_MS = 300;
const REQUEST_TIMEOUT_MS = 6000;
const MAX_ATTEMPTS = 2;
let lastRequestAt = 0;
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
async function pace() {
  const wait = REQUEST_GAP_MS - (Date.now() - lastRequestAt);
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

/**
 * Metadata adapters are intentionally pluggable.
 *  - local  : derive from the folder name only (default, always safe/offline)
 *  - html   : parse a supplied HTML page and extract plain-text fields
 *  - online : opt-in experimental fetch, disabled unless explicitly enabled
 * Only neutral textual fields (title / tags / authors / description) are read.
 */

function softError(msg, status) {
  const err = new Error(msg);
  err.soft = true;
  err.status = status || 404;
  return err;
}

/** 站点级失败（403 / 超时 / 验证页）：整批应立即停，不该逐部判失败。 */
function siteError(msg, status) {
  const err = new Error(msg);
  err.siteFailure = true;
  err.status = status || 403;
  return err;
}

/** 页面自己声明的专辑 id：canonical / og:url 是最可靠的「我到底是哪一部」声明。 */
/** 尽量贴近真实浏览器的请求头：不少站点对非浏览器请求直接回 403。 */
const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'sec-ch-ua': '"Chromium";v="131", "Not(A:Brand";v="24", "Google Chrome";v="131"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'same-origin',
  'Upgrade-Insecure-Requests': '1',
  'Cache-Control': 'max-age=0'
};

const CHALLENGE_RE = /Just a moment|cf-challenge|challenge-platform|cf-browser-verification|turnstile|Verifying you are human|Attention Required|安全检查|正在验证/i;
/**
 * 验证页/错误页绝不能当作品页解析，否则会把别人的名字填进来。
 */
function isChallengePage(html) {
  return !html || html.length < 500 || CHALLENGE_RE.test(html.slice(0, 8000));
}

/**
 * 站点的「作品不存在」页（/error/album_missing）：这是可信的「没有这部」，
 * 不是站点故障。浏览器扩展过完验证后拿到这一页，就该记入失败库，不该停掉整批。
 */
function isAlbumMissingPage(html) {
  return !!html && /\/error\/album_missing|album_missing/i.test(String(html).slice(0, 60000));
}

/** 浏览器扩展桥接通道：用户自己的正常 Chrome 已登录，扩展通过本机端口回传页面 HTML。 */
let bridgeMod = null;
function getBridge() {
  if (bridgeMod === null) {
    try { bridgeMod = require('../extension-bridge'); } catch (_) { bridgeMod = false; }
  }
  return bridgeMod || null;
}
function notifyBlocked(reason) {
  if (typeof netState.blockedHook === 'function') { try { netState.blockedHook(reason); } catch (_) {} }
}
async function browserHtml(url, cancelToken = '') {
  if (!netState.browserEnabled) return '';
  netState.lastBrowserError = '';
  const bridge = getBridge();
  if (!bridge) return '';
  try {
    const wait = bridge.requestHtml(url, { waitMs: 25000 });
    // 取消批量抓取：立即放手并撤销桥接任务（扩展心跳收到 abort 后停止等待验证）
    const cancelP = cancelToken ? new Promise((_, rej) => onCancel(cancelToken, () => { bridge.cancelAll('抓取已取消'); rej(cancelError()); })) : null;
    const r = await (cancelP ? Promise.race([wait, cancelP]) : wait);
    if (r && r.html) {
      // 记下页面由正常浏览器扩展取回与扩展登录态，fetchOnlineImpl 据此给结果打 loggedIn
      const st = bridge.status(); netState.browserFetchMark = { at: Date.now(), loggedIn: !!(st && st.online && st.loggedIn) };
      return r.html;
    }
    return '';
  } catch (e) {
    if (e && (e.soft || e.canceled)) throw e;
    netState.lastBrowserError = (e && e.message) || '浏览器扩展抓取失败';
    return '';
  }
}

/* ---------------- 浏览器通道的登录态 ---------------- */
/**
 * 用户在自己正常浏览器里登录禁漫后，扩展只回报「是否已登录」的布尔结论，
 * 不向软件传输任何 Cookie 值；抓取时由扩展在正常浏览器里打开页面并回传 HTML。
 */
async function browserLogin(settings, options = {}) {
  const bridge = getBridge();
  if (!bridge) return { available: false, loggedIn: false };
  const base = baseCandidates(settings)[0];
  if (!base) return { available: false, loggedIn: false };
  const cached = netState.browserLoginCache.value;
  // 已登录的结论缓存久一点；「未登录」只缓存 15 秒——
  // 用户很可能刚在正常浏览器里登录完就点抓取，不能拿一分钟前的旧结论把他拦下。
  const ttl = cached && cached.loggedIn ? 60000 : 15000;
  if (!options.force && cached && netState.browserLoginCache.key === base
    && Date.now() - netState.browserLoginCache.at < ttl) return cached;
  let v;
  try { v = bridge.loginState(); }
  catch (e) { v = { available: false, loggedIn: false, error: e.message || '读取扩展登录态失败' }; }
  netState.browserLoginCache = { at: Date.now(), key: base, value: v };
  return v;
}

/**
 * 用已登录的浏览器扩展再取一次作品页：直连是匿名的，登录后才显示的字段（作者、人物、原作）
 * 拿不到时靠这条路补。只在「扩展已连接并已登录」时做，不主动打开任何浏览器。
 */
async function browserHasLogin() {
  const bridge = getBridge();
  if (!bridge) return false;
  try { return !!bridge.loginState().loggedIn; } catch (_) { return false; }
}

/**
 * 请求页面 HTML：直连 + 15 秒超时；网络错误最多重试 2 次（1s / 2s 退避）。
 * HTTP 403/404/429 与安全验证页不重试——重试只会更慢且更容易被风控。
 */
async function requestHtml(url, base, cancelToken = '') {
  if (typeof doFetch !== 'function') throw siteError('当前运行环境不支持在线请求');
  let lastErr = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (isCanceled(cancelToken)) throw cancelError();
    await pace();
    if (isCanceled(cancelToken)) throw cancelError();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    const offCancel = onCancel(cancelToken, () => ctrl.abort()); // 点取消立即掐断在途请求，不等 6 秒超时
    try {
      const res = await doFetch(url, {
        signal: ctrl.signal, redirect: 'follow',
        headers: Object.assign({}, BROWSER_HEADERS, { Referer: base + '/' })
      });
      if (res.status === 403 || res.status === 429) {
        throw siteError(`站点拒绝了请求（HTTP ${res.status}）：可能触发了安全验证或反爬，请在「设置 → 自动抓取设置」里按说明安装浏览器扩展并在正常浏览器登录禁漫，或改用数据爬取复制导入`, res.status);
      }
      if (res.status === 404) {
        const err = new Error('页面不存在（HTTP 404）'); err.status = 404; err.soft = true; throw err;
      }
      if (!res.ok) throw siteError(`网站返回 HTTP ${res.status}`, res.status);
      const html = await res.text();
      if (isChallengePage(html)) {
        throw siteError('站点返回的是安全验证页，软件直连拿不到作品页；请在「设置 → 自动抓取设置」里按说明安装浏览器扩展并在正常浏览器登录禁漫，或改用数据爬取复制导入', 403);
      }
      netState.timeoutStreak = 0;
      return html;
    } catch (e) {
      if (isCanceled(cancelToken)) throw cancelError();
      lastErr = e;
      if (e.name === 'AbortError') {
        lastErr = siteError(`请求超时（${REQUEST_TIMEOUT_MS / 1000} 秒）：站点不可达或网络不通`, 408);
        if (++netState.timeoutStreak >= 3) notifyBlocked('timeout'); // 单次超时可能只是抖动：连续 3 次才熔断整批
      }
      // 断网 / 代理（梯子）断开时 DNS 或连接会直接失败：这类错误重试也没用，
      // 立即按站点级失败抛出，让批量抓取马上停下，而不是每部都空等三遍重试。
      const netCode = (e && e.code) || (e && e.cause && e.cause.code) || '';
      if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH'].includes(netCode)) {
        lastErr = siteError(`网络不可用（${netCode}）：代理或网络连接可能已断开，请检查后重试`, 503);
        lastErr.noRetry = true;
      }
      // 明确被站点拒绝/页面不存在/网络硬失败时，重试没有意义。
      if ([403, 404, 429].includes(lastErr.status) || lastErr.noRetry) {
        // 被 Cloudflare 这类反爬挡在门口：先用软件内浏览器扩展取一次，取到了就不熔断整批。
        if (lastErr.status === 403 || lastErr.status === 429) {
          const viaBrowser = await browserHtml(url, cancelToken);
          if (viaBrowser) { netState.timeoutStreak = 0; return viaBrowser; }
          notifyBlocked('browser:' + lastErr.status);
          if (netState.lastBrowserError) {
            lastErr = siteError(`${lastErr.message}；浏览器扩展也没拿到：${netState.lastBrowserError}`, lastErr.status);
          }
        }
        throw lastErr;
      }
      if (attempt < MAX_ATTEMPTS - 1) await sleep(1000 * (attempt + 1));
    } finally { clearTimeout(timer); offCancel(); }
  }
  throw lastErr || siteError('请求失败');
}

/** 每个站点地址只预热一次：建立 Cookie/会话，失败也不阻断。 */
const warmedBases = new Set();
async function warmup(base) {
  if (warmedBases.has(base) || typeof doFetch !== 'function') return;
  warmedBases.add(base);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3000);
  try {
    await doFetch(base + '/', {
      signal: ctrl.signal, redirect: 'follow',
      headers: Object.assign({}, BROWSER_HEADERS, { Referer: base + '/' })
    });
  } catch (_) { /* 首页不通不代表详情页不通 */ }
  finally { clearTimeout(timer); }
}

/** 站点地址可填多个（逗号 / 换行 / 空格分隔）；成功过的地址本次运行内优先，不写盘。 */
function baseCandidates(settings) {
  const raw = String(settings.metadataBaseUrl || 'https://18comic.vip');
  const list = [...new Set(raw.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean)
    .map(s => (/^https?:\/\//i.test(s) ? s : 'https://' + s).replace(/\/+$/, '')))];
  if (!list.length) list.push('https://18comic.vip');
  if (netState.lastGoodBase && list.includes(netState.lastGoodBase)) return [netState.lastGoodBase, ...list.filter(b => b !== netState.lastGoodBase)];
  return list;
}

/** 用合集页 + 章节列表拼出分集元数据：/photo/<id> 打不开或只拿到合集页时使用。
 *  始终保留请求号 wantId 作为 code，绝不把合集号 / 首话号写回记录。 */

module.exports = {
  netState, doFetch, sleep, pace, softError, siteError,
  BROWSER_HEADERS, CHALLENGE_RE, isChallengePage, isAlbumMissingPage,
  getBridge, notifyBlocked, browserHtml, browserLogin, browserHasLogin,
  requestHtml, warmup, baseCandidates
};
