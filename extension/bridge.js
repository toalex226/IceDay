'use strict';

/* IceDay 抓取桥接页：常驻标签，轮询本机软件领任务，在正常 Chrome 里取页面 HTML 回传。
 * 遇 Cloudflare 安全验证时：复用同一个工作标签并自动切到前台请用户手点；
 * 验证期间持续等待（不再 8 秒放弃/25 秒跳下一部），通过后自动回传并继续后续抓取。 */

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
let workTabId = null; // 复用的工作标签：取页与人工验证都在同一标签里，不再每部新开/关闭导致跳页面
let currentTaskId = ''; // 心跳带回软件：软件取消/超时时在 heartbeat 回 abort 让这里停止等待
let abortRequested = false;
let verifyState = { active: false, tabId: null, since: 0, url: '' };
const VERIFY_MAX_MS = 10 * 60 * 1000; // 人工过验证最长等待
const COOLDOWN_STEPS = [0, 3000, 8000, 15000]; // 通过验证后逐次拉长的冷却时间
let verifyRamp = 0, okStreak = 0, cooldownUntil = 0;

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
        const c = await chrome.cookies.get({ url, name });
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
 * 不能再要求 readyState=complete：禁漫详情页的广告/统计/图片在后台标签里可能几十秒都
 * 不结束，页面正文其实早已解析完，等 complete 只会每次都撞上软件 25 秒超时。
 * 也不能用 turnstile / challenge-platform 这类通用词判验证页：Cloudflare 注入脚本
 * 在正常作品页里同样存在，会把所有正常页面都误判成验证页。
 */
// 与 src/metadata.js 的 ALBUM_MARK_RE 同口径：详情页独有的结构标记。
const ALBUM_MARK_RE = /album_photo_cover|id=["'](?:book-name|album-name|intro-block)["']|data-type\s*=\s*["'](?:author|artist|actor)["']/i;
// 详情页标签区块：解析器只认 data-type=tags/genre/category 的标签链接。
// 页面边解析边渲染时标题/封面会先出现，标签区块可能还没进 DOM，必须等它出现才算完整。
const TAG_MARK_RE = /data-type\s*=\s*["'](?:tags?|genres?|categories?|category)["']/i;
const MISSING_RE = /\/error\/album_missing|album_missing/i;
const CHALLENGE_TITLE_RE = /^\s*(?:Just a moment|Attention Required|请稍候|安全检查|安全验证|正在.*验证|Verifying you are human|Checking your browser|Access denied)/i;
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
  if (isChallengePage(i)) parts.push('正常 Chrome 被站点拦在 Cloudflare 验证页');
  if (err) parts.push(String(err).slice(0, 80));
  if (!isChallengePage(i) && !err) parts.push('页面未就绪');
  const title = String(i.title || '').slice(0, 60);
  parts.push('title=' + (title || '（空）'));
  parts.push('state=' + (i.ready || '?'));
  parts.push('len=' + String(i.html || '').length);
  const u = String(i.url || i.tabUrl || fallbackUrl || '').slice(0, 160);
  if (u) parts.push('url=' + u);
  return parts.join(' · ').slice(0, 380);
}

async function readTab(tabId) {
  const r = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => ({
      html: document.documentElement ? document.documentElement.outerHTML : '',
      url: location.href,
      ready: document.readyState,
      title: document.title || ''
    })
  });
  return r && r[0] && r[0].result ? r[0].result : {};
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

/* ---------------- 人工验证状态 ----------------
 * 验证页出现时把工作标签切到前台并立即心跳上报 verifying，软件据此延长等待、不派新任务；
 * 用户手动通过后页面回传，finally 清掉 verifying，之后的任务继续自动抓。 */
function setVerify(active, tabId, url) {
  const was = verifyState.active;
  if (active) {
    verifyState = {
      active: true, tabId,
      since: was && verifyState.since ? verifyState.since : Date.now(),
      url: String(url || (was ? verifyState.url : '') || '').slice(0, 200)
    };
  } else {
    verifyState = { active: false, tabId: null, since: 0, url: '' };
  }
  if (active || was) beat(); // 立刻同步给软件，避免 25 秒超时后把整批熔断
}

async function focusTab(tabId) {
  try {
    const t = await chrome.tabs.get(tabId);
    await chrome.tabs.update(tabId, { active: true });
    if (t && t.windowId != null && chrome.windows && chrome.windows.update) {
      try { await chrome.windows.update(t.windowId, { focused: true }); } catch (_) {}
    }
  } catch (_) { /* 聚焦失败不影响等待验证 */ }
}

/** 验证通过后 Cloudflare 有时不会自动跳回目标页：检测到 cf_clearance 就帮它刷新一次。 */
async function hasCfClearance(url) {
  try {
    const origin = new URL(url).origin + '/';
    const c = await chrome.cookies.get({ url: origin, name: 'cf_clearance' });
    return !!(c && c.value);
  } catch (_) { return false; }
}

/** 复用同一个工作标签：不关闭、不每次都新开，避免在浏览器里反复跳页面。 */
async function openWorkTab(url) {
  if (workTabId != null) {
    try {
      const t = await chrome.tabs.get(workTabId);
      if (t) {
        await chrome.tabs.update(workTabId, { url });
        return { id: workTabId, prevUrl: String(t.url || '') };
      }
    } catch (_) { /* 标签被用户关掉了：重建一个 */ }
    workTabId = null;
  }
  const tab = await chrome.tabs.create({ url, active: false });
  workTabId = tab.id;
  return { id: tab.id, prevUrl: '' };
}

/** 回退路径：在正常 Chrome 的同一个工作标签里加载目标页，等到可解析的页面后取 HTML 回传。
 *  遇验证页：自动切到该标签请用户手点，持续等待（上限 10 分钟），通过后自动继续。 */
async function handleTaskWithTab(task) {
  setText('task', '加载中：' + task.url);
  let tabId = null;
  let done = false;
  let lastInfo = {};
  let lastErr = '';
  let challengeSince = 0;
  let completeSince = 0;
  let enteredVerify = false;
  let reloadedForClearance = false;
  let navSeen = false;
  const tabBudget = Math.max(4000, (Number(task.timeoutMs) || 25000) - 2000);
  let startedAt = Date.now();
  let deadline = startedAt + tabBudget;
  let verifyDeadline = 0;
  try {
    const opened = await openWorkTab(task.url);
    tabId = opened.id;
    const prevUrl = opened.prevUrl;
    while (true) {
      if (abortRequested) { lastErr = '软件已取消该任务或已超时'; break; }
      await new Promise(r => setTimeout(r, 350));
      try {
        const t = await chrome.tabs.get(tabId);
        if (!t) { lastErr = '工作标签已被关闭'; break; }
        const turl = String(t.url || '');
        if (!navSeen) {
          if (!/^https?:/i.test(turl)) { if (Date.now() >= deadline) break; continue; }
          // 复用标签时先等新导航开始/地址变化，避免把上一部的旧页面当成这一部回传
          navSeen = t.status === 'loading' || turl !== prevUrl || Date.now() - startedAt > 1500;
          if (!navSeen) continue;
        }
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
        if (isChallengePage(info)) {
          completeSince = 0;
          if (!verifyState.active || verifyState.tabId !== tabId) {
            // 首次停在验证页：自动切到该标签；不再 8 秒后放弃、也不再新开标签跳下一部
            challengeSince = Date.now();
            verifyDeadline = challengeSince + VERIFY_MAX_MS;
            enteredVerify = true;
            setText('task', '等待人工验证：请在已切到的标签页完成安全验证，通过后会自动继续抓取');
            await focusTab(tabId);
            setVerify(true, tabId, turl);
            log('遇到安全验证：已切到验证标签，等待手动通过后自动继续');
          }
          if (!reloadedForClearance && Date.now() - challengeSince > 1200 && await hasCfClearance(turl)) {
            reloadedForClearance = true;
            try { await chrome.tabs.reload(tabId); } catch (_) {}
          }
          if (Date.now() >= verifyDeadline) { lastErr = '等待人工完成安全验证超时'; break; }
          continue; // 验证期间不按原任务预算超时，继续轮询同一标签直到用户通过
        }
        if (verifyState.active) {
          // 用户已通过验证、页面离开验证页：清验证态并给页面加载留出新的时间预算
          setVerify(false);
          reloadedForClearance = false;
          deadline = Date.now() + Math.max(8000, tabBudget);
          startedAt = Date.now();
          navSeen = true;
          setText('task', '验证通过，读取页面：' + task.url);
          log('安全验证已通过，继续读取页面');
        }
        if (Date.now() >= deadline) break;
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
    setVerify(false);
    setText('task', '空闲');
  }
  return enteredVerify;
}

/** 取任务页：先扩展内直取（快），拿不到合格页面再回退工作标签（能过验证页）。 */
async function handleTask(task) {
  busy = true;
  currentTaskId = String(task.id || '');
  abortRequested = false;
  setText('task', '获取中：' + task.url);
  let enteredVerify = false;
  try {
    const fast = await fetchDirect(task.url, task.timeoutMs);
    if (fast) {
      await post('/api/extension/result', { id: task.id, html: fast.html, finalUrl: fast.finalUrl });
      log('已回传（扩展直取）：' + task.url);
      return;
    }
    if (abortRequested) return;
    enteredVerify = await handleTaskWithTab(task);
  } finally {
    busy = false;
    currentTaskId = '';
    setText('task', '空闲');
    if (enteredVerify && !abortRequested) {
      // 通过人工验证后逐级放慢节奏，避免刚过验证马上又被拦
      verifyRamp = Math.min(verifyRamp + 1, COOLDOWN_STEPS.length - 1);
      cooldownUntil = Date.now() + COOLDOWN_STEPS[verifyRamp];
      okStreak = 0;
    } else if (++okStreak >= 5) { verifyRamp = 0; okStreak = 0; }
  }
}

/** 心跳独立于取页循环：取页期间也持续上报，避免长任务把登录态刷成离线；同时上报验证等待状态。 */
async function beat() {
  try {
    const hint = await loginHint();
    const hb = await post('/api/extension/heartbeat', {
      loggedIn: hint.loggedIn, user: hint.user, url: location.href,
      verifying: verifyState.active, verifySince: verifyState.since || 0, verifyUrl: verifyState.url || '',
      taskId: busy ? currentTaskId : ''
    }, !!token);
    if (hb.token) token = hb.token;
    if (!hb.ok) throw new Error('软件未响应');
    if (hb.abort && currentTaskId) abortRequested = true; // 软件取消/超时：停止等待验证，释放标签
    setText('link', '已连接（端口 ' + port + '）', 'ok');
    setText('login', hint.loggedIn ? '已登录' : '未登录', hint.loggedIn ? 'ok' : 'bad');
    if (verifyState.active) setText('task', '等待人工验证：请在已切到的标签页完成安全验证，通过后会自动继续抓取');
  } catch (e) {
    setText('link', '未连接：' + (e.message || '软件未启动'), 'bad');
    setText('login', '未知', 'bad');
  }
}

/** 高频领任务（300ms）：只在空闲且不在冷却期时取，避免与在途任务重入。 */
let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    if (!busy && Date.now() >= cooldownUntil) {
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
  const saved = await chrome.storage.local.get(['port', 'token']);
  port = Number(saved.port) || 17820;
  token = String(saved.token || '');
  $('port').value = String(port);
  $('save').onclick = async () => {
    const p = Number($('port').value) || 17820;
    port = p; token = '';
    await chrome.storage.local.set({ port, token: '' });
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
