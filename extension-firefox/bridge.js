'use strict';

/* IceDay 抓取桥接页（Firefox）：常驻标签，轮询本机软件领任务，在正常 Firefox 里取页面 HTML 回传。 */

const api = (typeof browser !== 'undefined') ? browser : chrome;
const $ = id => document.getElementById(id);
const logLines = [];

function log(msg) {
  const t = new Date().toTimeString().slice(0, 8);
  logLines.push(`[${t}] ${msg}`);
  if (logLines.length > 40) logLines.shift();
  const ul = $('log');
  if (ul) ul.innerHTML = logLines.slice(-12).reverse().map(x => `<li>${x.replace(/[<>&]/g, '')}</li>`).join('');
}

let port = 17820;
let token = '';
let busy = false;

function base() { return `http://127.0.0.1:${port}`; }
function setText(id, text, cls) {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  if (cls !== undefined) el.className = cls;
}

async function post(path, data, withToken = true) {
  const headers = { 'Content-Type': 'application/json' };
  if (withToken && token) headers['X-IceDay-Bridge-Token'] = token;
  const res = await fetch(base() + path, {
    method: 'POST', headers, body: JSON.stringify(data || {})
  });
  return await res.json().catch(() => ({}));
}

async function get(path) {
  const headers = token ? { 'X-IceDay-Bridge-Token': token } : {};
  const res = await fetch(base() + path, { headers });
  return await res.json().catch(() => ({}));
}

/** 只判断是否存在登录凭据，绝不把 Cookie 值发给软件。
 *  禁漫的登录会话由 AVS Cookie 维护（jmcomic 官方登录也只需 AVS 这一项）；
 *  旧版论坛 Cookie ipb_member_id 已不保证下发，仅作兼容。任一非空即判已登录。 */
const SITES = [
  'https://18comic.vip', 'https://18comic.org', 'https://jmcomic.me',
  'https://18comic.net', 'https://jmcomic.cloud'
];
const LOGIN_COOKIE_NAMES = ['AVS', 'ipb_member_id'];
let loginCache = { at: 0, value: { loggedIn: false, user: '' } };
async function readLoginHint() {
  for (const url of SITES) {
    for (const name of LOGIN_COOKIE_NAMES) {
      try {
        const c = await api.cookies.get({ url, name });
        if (c && c.value && c.value !== '0') return { loggedIn: true, user: '' };
      } catch (_) { /* 单个域名无权限时继续下一个 */ }
    }
  }
  return { loggedIn: false, user: '' };
}
/** 每秒轮询不必每次都查 10 次 Cookie：结果缓存 4 秒，用户登录后最多 4 秒内反映出来。 */
async function loginHint(force = false) {
  const now = Date.now();
  if (!force && now - loginCache.at < 4000) return loginCache.value;
  const v = await readLoginHint();
  loginCache = { at: Date.now(), value: v };
  return v;
}

/* ---------------- 页面就绪与验证页判定 ----------------
 * 不能要求 readyState=complete：禁漫详情页的广告/统计/图片在后台标签里可能几十秒都
 * 不结束，页面正文其实早已解析完，等 complete 只会每次都撞上软件 25 秒超时。
 * 也不能用 turnstile / challenge-platform 这类通用词判验证页：Cloudflare 注入脚本
 * 在正常作品页里同样存在，会把所有正常页面都误判成验证页。
 */
const ALBUM_MARK_RE = /album_photo_cover|id=["'](?:book-name|album-name|intro-block)["']|data-type\s*=\s*["'](?:author|artist|actor)["']/i;
// 详情页标签区块：解析器只认 data-type=tags/genre/category 的标签链接。
// 页面边解析边渲染时标题/封面会先出现，标签区块可能还没进 DOM，必须等它出现才算完整。
const TAG_MARK_RE = /data-type\s*=\s*["'](?:tags?|genres?|categories?|category)["']/i;
const MISSING_RE = /\/error\/album_missing|album_missing/i;
const CHALLENGE_TITLE_RE = /^\s*(?:Just a moment|Attention Required|请稍候|安全检查|安全验证|正在验证|Access denied)/i;
const CHALLENGE_BODY_RE = /cf-chl-|challenge-running|id=["']challenge-form["']|cf-browser-verification/i;

function isChallengePage(info) {
  const title = String((info && info.title) || '');
  if (CHALLENGE_TITLE_RE.test(title)) return true;
  const head = String((info && info.html) || '').slice(0, 4000);
  return CHALLENGE_BODY_RE.test(head);
}

function pageReady(info) {
  const html = String((info && info.html) || '');
  if (html.length < 1200) return false;
  if (isChallengePage(info)) return false;
  if (info.ready === 'loading') return false; // 解析中：outerHTML 还不完整，等 DOM 解析完
  if (MISSING_RE.test(html)) return true;
  const album = ALBUM_MARK_RE.test(html);
  if (album && TAG_MARK_RE.test(html)) return true;
  // 详情页结构已出现但标签区块还没出现：不能立刻回传/关标签，等页面 complete 且稳定后再放行
  // （无标签作品不会永远卡住）；fetchDirect 没有 settled，缺标签区块一律返回 null 交后台标签重取。
  if (info.ready !== 'complete' || !info.settled) return false;
  return album || html.length > 3000;
}

/** 超时/未就绪时把真实原因写清楚，随任务结果回传软件显示。 */
function describeNotReady(info, err, fallbackUrl) {
  const i = info || {};
  const parts = [];
  if (isChallengePage(i)) parts.push('正常浏览器被站点拦在 Cloudflare 验证页');
  else if (err) parts.push('读取页面失败：' + String(err).slice(0, 80));
  else parts.push('页面未就绪');
  const title = String(i.title || '').slice(0, 60);
  parts.push('title=' + (title || '（空）'));
  parts.push('state=' + (i.ready || '?'));
  parts.push('len=' + String(i.html || '').length);
  const u = String(i.url || i.tabUrl || fallbackUrl || '').slice(0, 160);
  if (u) parts.push('url=' + u);
  return parts.join(' · ').slice(0, 380);
}

async function readTab(tabId) {
  // Firefox MV2 没有 scripting.executeScript，用 tabs.executeScript 表达式取页面快照。
  const code = '({ html: document.documentElement ? document.documentElement.outerHTML : "",'
    + ' url: location.href, ready: document.readyState, title: document.title || "" })';
  const r = await api.tabs.executeScript(tabId, { code });
  return (r && r[0]) || {};
}

/** 在扩展页里直接取目标页静态 HTML（带浏览器已登录 Cookie、走同一网络栈，正常约 1 秒）。
 *  被验证页 / 非 2xx / 内容不完整 / 超时就返回 null，交给后台标签回退（标签页能真正过验证）。 */
async function fetchDirect(url, timeoutMs) {
  const ctrl = new AbortController();
  const budget = Math.max(4000, Math.min(Number(timeoutMs) || 20000, 15000));
  const timer = setTimeout(() => ctrl.abort(), budget);
  try {
    const res = await fetch(url, {
      credentials: 'include', redirect: 'follow', cache: 'no-store', signal: ctrl.signal
    });
    if (!res || !res.ok) return null;
    const html = await res.text();
    const tm = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = tm ? tm[1].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() : '';
    const info = { html, title, url: res.url || url, ready: 'complete' };
    if (!pageReady(info)) return null;
    // 已登录却拿到「作品不存在」页：多半是扩展页直取没带上 SameSite 会话 Cookie（拿到的是匿名视角），
    // 不能把匿名结论当结果回传；交给后台标签真实导航重取。
    if (MISSING_RE.test(html) && (await loginHint()).loggedIn) return null;
    return { html, finalUrl: info.url };
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** 回退路径：在正常 Firefox 里开后台标签加载目标页，等到可解析的页面后取 HTML 回传并关掉标签。 */
async function handleTaskWithTab(task) {
  setText('task', '加载中：' + task.url);
  let tabId = null;
  let done = false;
  let lastInfo = {};
  let lastErr = '';
  let challengeSince = 0;
  let completeSince = 0;
  try {
    const tab = await api.tabs.create({ url: task.url, active: false });
    tabId = tab.id;
    // 留 2 秒余量：赶在软件侧 25 秒等待结束前把真实页面或明确原因送回，
    // 否则用户只会看到没有信息量的「没拿到成品页」。
    const budget = Math.max(4000, (Number(task.timeoutMs) || 25000) - 2000);
    const deadline = Date.now() + budget;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 350));
      try {
        const t = await api.tabs.get(tabId);
        if (!t) break;
        const turl = String(t.url || '');
        if (!/^https?:/i.test(turl)) continue; // 还在空白页/跳转中，先不注入脚本
        const info = await readTab(tabId);
        info.tabUrl = turl;
        if (info.ready === 'complete') {
          if (!completeSince) completeSince = Date.now();
          if (Date.now() - completeSince >= 1200) info.settled = true;
        } else completeSince = 0;
        lastInfo = info;
        lastErr = '';
        if (pageReady(info)) {
          await post('/api/extension/result', {
            id: task.id, html: info.html, finalUrl: info.url || turl
          });
          log('已回传：' + (info.title || turl));
          done = true;
          break;
        }
        // 明确停在验证页超过 8 秒：不白等到超时，立刻把原因带回去。
        if (isChallengePage(info)) {
          if (!challengeSince) challengeSince = Date.now();
          else if (Date.now() - challengeSince > 8000) break;
        } else {
          challengeSince = 0;
        }
      } catch (e) {
        lastErr = (e && e.message) || String(e);
      }
    }
    if (!done) {
      const why = describeNotReady(lastInfo, lastErr, task.url);
      await post('/api/extension/result', { id: task.id, error: why });
      log('未取出页面：' + why);
    }
  } catch (e) {
    await post('/api/extension/result', { id: task.id, error: '扩展打开页面失败：' + ((e && e.message) || '未知错误') }).catch(() => {});
    log('失败：' + ((e && e.message) || '未知错误'));
  } finally {
    if (tabId != null) { try { await api.tabs.remove(tabId); } catch (_) {} }
  }
}

/** 取任务页：先扩展内直取（快），拿不到合格页面再回退后台标签（能过验证页）。 */
async function handleTask(task) {
  busy = true;
  setText('task', '获取中：' + task.url);
  try {
    const fast = await fetchDirect(task.url, task.timeoutMs);
    if (fast) {
      await post('/api/extension/result', { id: task.id, html: fast.html, finalUrl: fast.finalUrl });
      log('已回传（扩展直取）：' + task.url);
      return;
    }
    await handleTaskWithTab(task);
  } finally {
    setText('task', '空闲');
    busy = false;
  }
}

/** 心跳独立于取页循环：取页期间也持续上报，避免长任务把登录态刷成离线。 */
async function beat() {
  try {
    const hint = await loginHint();
    const hb = await post('/api/extension/heartbeat', {
      loggedIn: hint.loggedIn, user: hint.user, url: location.href
    }, !!token);
    if (hb.token) token = hb.token;
    if (!hb.ok) throw new Error('软件未响应');
    setText('link', '已连接（端口 ' + port + '）', 'ok');
    setText('login', hint.loggedIn ? '已登录' : '未登录', hint.loggedIn ? 'ok' : 'bad');
  } catch (e) {
    setText('link', '未连接：' + (e.message || '软件未启动'), 'bad');
    setText('login', '未知', 'bad');
  }
}

/** 高频领任务（300ms）：只在空闲时取，避免与在途任务重入。 */
let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    if (!busy) {
      const r = await get('/api/extension/task');
      if (r && r.task) await handleTask(r.task);
    }
  } catch (_) {
    /* 连接状态由 beat() 呈现 */
  } finally {
    ticking = false;
  }
}

async function init() {
  const saved = await api.storage.local.get(['port', 'token']);
  port = Number(saved.port) || 17820;
  token = String(saved.token || '');
  $('port').value = String(port);
  $('save').onclick = async () => {
    const p = Number($('port').value) || 17820;
    port = p; token = '';
    await api.storage.local.set({ port, token: '' });
    log('端口已改为 ' + port);
    beat();
    tick();
  };
  await beat();
  await tick();
  setInterval(beat, 1500);
  setInterval(tick, 300);
}

init();
