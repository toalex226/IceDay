'use strict';

/**
 * 软件内「抓取窗口」：用 IceDay 自己的 Chromium 窗口加载站点，
 * 用户在窗口里过 Cloudflare 验证（Cookie 会留在本机），软件再从同一窗口取 HTML。
 *
 * 对比旧的浏览器调试端口方案：不需要退出 Chrome、不需要命令行参数、不需要复制命令，
 * 点一下按钮就有一个窗口，验证过一次之后批量抓取直接复用它。
 * 窗口与主界面同一个 session，因此自动继承「设置 → 网络代理」里配好的代理。
 */

const fs = require('fs');
const path = require('path');

const CHALLENGE_RE = /Just a moment|cf-challenge|challenge-platform|cf-browser-verification|turnstile|Verifying you are human|Attention Required|安全检查|正在验证/i;

/**
 * 禁漫登录 Cookie 持久化（2026-12-23 新增）：
 * 禁漫的 ipb_member_id / ipb_pass_hash 等登录 Cookie 是「会话 Cookie」（没有过期时间），
 * Chromium 默认只在内存里保存、不写盘，软件一退出登录态就没了，下次要重新登录。
 * 这里把 18comic / jmcomic 域名的 Cookie 存到 data/jm-session-cookies.json（data/*.json 已在 .gitignore），
 * 启动时恢复到同一个默认 session；只作用于抓取窗口/直连网络共用的 Electron 会话。
 */
const SESSION_COOKIE_FILE = path.join(__dirname, '..', 'data', 'jm-session-cookies.json');
const JM_COOKIE_HOST_RE = /(?:^|\.)(?:18comic(?:\.[a-z]+)*|jmcomic\d*)$/i;
const jmCookies = new Map(); // domain|path|name -> 序列化 Cookie
let jmCookiesLoaded = false;
let jmCookieTimer = null;
let jmCookiesWatching = false;
let restorePromise = null;

function isJmHost(host) {
  return JM_COOKIE_HOST_RE.test(String(host || '').replace(/^\./, '').trim());
}

function cookieKey(c) {
  return String(c.domain || '') + '|' + String(c.path || '/') + '|' + String(c.name || '');
}

function serializeCookie(c) {
  const out = {
    name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
    secure: !!c.secure, httpOnly: !!c.httpOnly, sameSite: c.sameSite || 'unspecified'
  };
  if (!c.session && typeof c.expirationDate === 'number') out.expirationDate = c.expirationDate;
  return out;
}

function loadJmCookies() {
  if (jmCookiesLoaded) return;
  jmCookiesLoaded = true;
  try {
    const arr = JSON.parse(fs.readFileSync(SESSION_COOKIE_FILE, 'utf8'));
    for (const c of (Array.isArray(arr) ? arr : [])) {
      if (!c || !c.name || !c.domain || !isJmHost(c.domain)) continue;
      jmCookies.set(cookieKey(c), c);
    }
  } catch (_) { /* 首次或损坏：按空继续 */ }
}

function saveJmCookies() {
  try {
    const arr = [...jmCookies.values()].filter(c => !(c.expirationDate && c.expirationDate * 1000 <= Date.now()));
    fs.mkdirSync(path.dirname(SESSION_COOKIE_FILE), { recursive: true });
    const tmp = SESSION_COOKIE_FILE + '.tmp.' + process.pid;
    const json = JSON.stringify(arr);
    fs.writeFileSync(tmp, json, 'utf8');
    try { fs.renameSync(tmp, SESSION_COOKIE_FILE); } catch (_) {
      fs.writeFileSync(SESSION_COOKIE_FILE, json, 'utf8');
      try { fs.unlinkSync(tmp); } catch (_e) { /* 已清理 */ }
    }
  } catch (e) {
    console.error('保存禁漫会话 Cookie 失败', e && e.message);
  }
}

function scheduleSaveJmCookies() {
  if (jmCookieTimer) return;
  jmCookieTimer = setTimeout(() => { jmCookieTimer = null; saveJmCookies(); }, 400);
  if (jmCookieTimer.unref) jmCookieTimer.unref();
}

function watchJmCookies(ses) {
  if (jmCookiesWatching || !ses || !ses.cookies || typeof ses.cookies.on !== 'function') return;
  jmCookiesWatching = true;
  try {
    ses.cookies.on('changed', (_e, cookie, _cause, removed) => {
      if (!cookie || !isJmHost(cookie.domain)) return;
      const key = cookieKey(cookie);
      if (removed) jmCookies.delete(key);
      else jmCookies.set(key, serializeCookie(cookie));
      scheduleSaveJmCookies();
    });
  } catch (_) { jmCookiesWatching = false; }
}

/** 启动时把上次保存的禁漫 Cookie 恢复到默认 session（同一进程只做一次，失败不影响启动）。 */
async function restoreSessionCookies() {
  if (restorePromise) return restorePromise;
  restorePromise = (async () => {
    const el = parts();
    if (!el) return false;
    const ses = el.session && el.session.defaultSession;
    if (!ses) return false;
    loadJmCookies();
    watchJmCookies(ses);
    let restored = 0;
    for (const c of [...jmCookies.values()]) {
      if (c.expirationDate && c.expirationDate * 1000 <= Date.now()) continue;
      const host = String(c.domain || '').replace(/^\./, '');
      if (!host) continue;
      const url = (c.secure === false ? 'http://' : 'https://') + host + (c.path || '/');
      const details = { url, name: c.name, value: c.value, path: c.path || '/', secure: !!c.secure, httpOnly: !!c.httpOnly };
      if (c.domain) details.domain = c.domain;
      if (typeof c.expirationDate === 'number') details.expirationDate = c.expirationDate;
      if (c.sameSite && c.sameSite !== 'unspecified') details.sameSite = c.sameSite;
      try { await ses.cookies.set(details); restored++; } catch (_) { /* 单条失败不阻断其它 Cookie */ }
    }
    try { await ses.cookies.flushStore(); } catch (_) {}
    return restored > 0;
  })().catch(() => false);
  return restorePromise;
}

/** 把 session 里当前所有禁漫 Cookie 立刻存一份（登录确认成功时调用，双保险）。 */
async function snapshotJmCookies() {
  const el = parts();
  if (!el) return;
  const ses = el.session && el.session.defaultSession;
  if (!ses || typeof ses.cookies.get !== 'function') return;
  try {
    const all = await ses.cookies.get({});
    loadJmCookies();
    for (const c of (Array.isArray(all) ? all : [])) {
      if (c && isJmHost(c.domain)) jmCookies.set(cookieKey(c), serializeCookie(c));
    }
    saveJmCookies();
  } catch (_) { /* 读取失败时仍有 changed 事件兜底 */ }
}

/** 退出前同步落盘一次（changed 事件已更新内存表，这里只负责写文件）。 */
function flushSessionCookies() {
  saveJmCookies();
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function parts() {
  try {
    if (!process.versions.electron) return null;
    const el = require('electron');
    return el && el.BrowserWindow ? el : null;
  } catch (_) { return null; }
}

/** 去掉 Electron 标识：站点看到 Electron 会直接判成自动化浏览器。 */
function chromeUA() {
  const c = process.versions.chrome || '131.0.0.0';
  const plat = process.platform === 'darwin'
    ? 'Macintosh; Intel Mac OS X 10_15_7'
    : process.platform === 'linux' ? 'X11; Linux x86_64' : 'Windows NT 10.0; Win64; x64';
  return `Mozilla/5.0 (${plat}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${c} Safari/537.36`;
}

let win = null;
let lastTitle = '';
let lastError = '';
let lastRedirect = ''; // 站点把请求编号跳到另一个编号时的落点（作品改号）
let busy = false;

/* 隐藏抓取窗口空闲自毁：自动抓取用的隐藏 BrowserWindow 之前只 hide() 从不销毁，
 * 只要本次启动后抓过一次（含批量抓取、自动补链、抓 tag），就会常驻一个完整渲染进程
 * 连同它自己的 GPU 纹理与网络缓存直到退出，白占几十到上百 MB。
 * 抓取结束且窗口是「自动隐藏」（用户没手动打开过）时，空闲 30 秒就销毁；下次抓取时
 * ensureWindow() 会重建一个隐藏窗口。窗口销毁不影响 Electron session 里的登录态，
 * 禁漫会话 Cookie 也会照常由 session 与 data/jm-session-cookies.json 保存。 */
const IDLE_CLOSE_MS = (() => {
  const raw = Number(process.env.ICEDAY_FETCH_IDLE_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 30000;
})();
let userOpened = false; // 当前窗口是用户手动「打开抓取窗口」叫出来的（可见窗口，不自动关）
let idleTimer = null;

function cancelIdleClose() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
}

function scheduleIdleClose() {
  cancelIdleClose();
  if (!alive()) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (!win || busy || userOpened || !alive()) return;
    let visible = false;
    try { visible = win.isVisible(); } catch (_) { /* 读不到可见性按不可见处理，交给下面的 destroy 兜底 */ }
    if (visible) return;
    try { win.destroy(); } catch (_) { try { win.close(); } catch (_e) { /* 已关 */ } }
    win = null;
    userOpened = false;
  }, IDLE_CLOSE_MS);
  if (idleTimer.unref) idleTimer.unref();
}

/**
 * 网页渲染进程是否崩溃。VPN 切换 / 站点访问错误常让 Chromium 渲染进程挂掉，
 * 这时窗口对象还在（isDestroyed()=false），但页面已经打不开、loadURL 也没效果。
 */
function crashed() {
  if (!win || win.isDestroyed()) return false;
  try { return !!(win.webContents && win.webContents.isCrashed && win.webContents.isCrashed()); }
  catch (_) { return false; }
}

function alive() {
  if (!win || win.isDestroyed()) return false;
  return !crashed();
}

/** 回收一个已销毁 / 已崩溃的窗口引用，让下次 open 能真正新建，而不是复用坏窗口。 */
function discardDeadWindow() {
  if (!win) return false;
  const dead = win.isDestroyed() || crashed();
  if (!dead) return false;
  try { if (!win.isDestroyed()) win.destroy(); } catch (_) {}
  win = null;
  return true;
}

function currentUrl() {
  if (!alive()) return '';
  try { return win.webContents.getURL(); } catch (_) { return ''; }
}

/** 供设置页「检测」使用：始终返回可读结论，不抛异常。 */
function status() {
  const el = parts();
  if (!el) {
    return {
      available: false, mode: 'none', opened: false, title: '', url: '',
      error: '当前是浏览器/命令行模式运行，软件内抓取窗口只在桌面客户端里可用；可以改用「数据爬取」复制导入。'
    };
  }
  return {
    available: true, mode: 'window', opened: alive(), title: lastTitle, url: currentUrl(),
    redirect: lastRedirect, error: lastError
  };
}

function ensureWindow({ show = true } = {}) {
  const el = parts();
  if (!el) throw new Error('当前环境不能创建抓取窗口');
  discardDeadWindow(); // 崩溃/失联的旧窗口先回收，否则 alive() 会把它当正常窗口复用
  if (alive()) {
    if (show) { try { if (win.isMinimized()) win.restore(); win.showInactive(); } catch (_) {} }
    return win;
  }
  const { BrowserWindow } = el;
  const w = new BrowserWindow({
    width: 1024, height: 760, minWidth: 640, minHeight: 480,
    title: 'IceDay 抓取窗口（过完验证可最小化）',
    backgroundColor: '#ffffff', show: false, autoHideMenuBar: true,
    webPreferences: {
      // 不开 node：站点页面不需要任何本地能力，安全边界与普通浏览器一致。
      nodeIntegration: false, contextIsolation: true, spellcheck: false,
      backgroundThrottling: false // 最小化后仍要能取到页面，不让 Chromium 降频
    }
  });
  win = w;
  userOpened = !!show; // open() 传 show:true；自动抓取传 show:false，归为空闲自毁的候选
  try { w.webContents.setUserAgent(chromeUA()); } catch (_) {}
  w.webContents.setWindowOpenHandler(({ url }) => {
    // 站内弹窗一律在本窗口里开，避免冒出无主窗口
    if (/^https?:/i.test(url)) { w.loadURL(url).catch(() => {}); }
    return { action: 'deny' };
  });
  w.webContents.on('page-title-updated', (_e, t) => { lastTitle = String(t || ''); });
  w.on('closed', () => { if (win === w) { win = null; userOpened = false; cancelIdleClose(); } });
  // 渲染进程崩溃时立刻清掉引用：下次点「打开」会新建窗口，不会再报「已打开」却打不开。
  const reap = reason => {
    if (win !== w) return;
    lastError = reason;
    win = null; // 先清引用，避免 close 触发的事件再回流到这里
    try { if (!w.isDestroyed()) w.close(); } catch (_) {} // 关掉残留的白窗口框架
  };
  w.webContents.on('render-process-gone', (_e, details) => {
    const reason = String((details && details.reason) || 'crashed');
    // clean-exit 是正常关闭，交给 closed 事件处理；其余（crashed/oom/killed）都当失联。
    if (reason !== 'clean-exit') reap('抓取窗口的页面进程已退出（' + reason + '）');
  });
  try { w.webContents.on('crashed', () => reap('抓取窗口页面崩溃')); } catch (_) {}
  // 立即显示窗口，不等 ready-to-show：那个事件要等远程站点首次绘制，VPN 慢 / 验证页
  // 下可能几秒到十几秒才触发，表现为「点了打开窗口却半天弹不出来」。白底闪一下即可，
  // 页面在已显示的窗口里继续加载；ready-to-show 保留作兜底（重复 show 幂等无害）。
  if (show) {
    try { w.showInactive(); } catch (_) {}
    w.once('ready-to-show', () => { try { w.showInactive(); } catch (_) {} });
  }
  return w;
}

/** 打开窗口停在指定地址（一般是站点首页），让用户先过验证。 */
async function open(url) {
  const el = parts();
  if (!el) throw new Error('当前是浏览器/命令行模式，不能打开软件内抓取窗口');
  await restoreSessionCookies();
  const w = ensureWindow({ show: true });
  // 用户手动打开（或复用已有的隐藏窗口并显示）：不列入空闲自毁，并取消可能已排队的关闭。
  userOpened = true;
  cancelIdleClose();
  const target = String(url || '').trim();
  lastError = '';
  if (!target) return { opened: true, url: currentUrl() };
  w.loadURL(target).catch(e => { lastError = e.message || String(e); });
  return { opened: true, url: target };
}

function pageReady(html) {
  return !!html && html.length > 3000 && !CHALLENGE_RE.test(html.slice(0, 8000));
}

function pathOf(u) {
  try { return new URL(u).pathname.replace(/\/+$/, '') || '/'; }
  catch (_) { return ''; }
}

/**
 * 在抓取窗口里加载 url 并取回 HTML。
 * 自动抓取全程在后台隐藏运行：新建窗口不显示，卡验证或超时也不自动亮窗（失败作品会进抓取失败库，
 * 用户需要时可从设置页手动打开抓取窗口完成验证后到失败库重抓）。用户已手动打开的可见窗口保持原样。
 * 任一时刻只允许一个调用（批量抓取本来就是串行的）。
 */
async function fetchHtml(url, { waitMs = 30000 } = {}) {
  if (!parts()) throw new Error('当前环境不能使用软件内抓取窗口');
  if (busy) throw new Error('抓取窗口正忙，请稍后再试');
  await restoreSessionCookies();
  busy = true;
  lastError = '';
  lastRedirect = '';
  try {
    // 抓取窗口始终在后台运行：新建窗口不显示，已存在则沿用（用户手动打开的可见窗口不隐藏、不抢焦点）。
    const existed = alive();
    const wasVisible = existed && (() => { try { return win.isVisible(); } catch (_) { return false; } })();
    const w = ensureWindow({ show: false });
    const wantPath = pathOf(url);
    // 请求的就是作品页时，站点可能把旧编号跳到新编号（/album/1167470 → /album/1167288）。
    // 页面本身是作品页就该收下，否则会被误判成「抓不到 / 搜不到」。
    const wantAlbum = /^\/album\/\d+$/.test(wantPath);
    // 请求章节页（/photo/<id>）时，站点可能把合集号导到 /album/ 或把旧章节号导到 /photo/新号，
    // 这两种落点同样算拿到了成品页，不能傻等到超时。
    const wantPhoto = /^\/photo\/\d+$/.test(wantPath);
    let redirectedTo = '';
    // loadURL 只在「加载完成」时 resolve；站点被墙/一直不返回时会永不 resolve，
    // 整个抓取（含批量）就卡死在这一行。给个上界，后面靠轮询判断页面状态。
    await Promise.race([
      w.loadURL(url).catch(() => {}),
      sleep(Math.min(waitMs, 20000))
    ]);

    const startedAt = Date.now();
    const deadline = startedAt + waitMs;
    while (Date.now() < deadline) {
      await sleep(700);
      // 页面正在跳转/过验证时 executeJavaScript 可能一直不返回，必须带上界，否则循环停不下来。
      const raw = await jsEval(w,
        'JSON.stringify({r:document.readyState,t:document.title||"",u:location.href,h:(document.documentElement?document.documentElement.outerHTML:"")})', 6000);
      if (!raw) continue;
      let s;
      try { s = JSON.parse(raw); } catch (_) { continue; }
      lastTitle = s.t || lastTitle;
      // 站点的「作品不存在」错误页（/error/album_missing）：立刻结束等待，
      // 交给上层记成「这部没有」，不要白等二十多秒。
      if (s.r === 'complete' && /^\/error\//.test(pathOf(s.u))) {
        const missing = /album_missing/i.test(s.u) || /album_missing/i.test(String(s.h || '').slice(0, 20000));
        lastError = missing ? '站点上没有这个禁漫号的作品页（album_missing）' : `站点返回错误页：${s.u}`;
        if (!existed) { try { w.hide(); } catch (_) {} }
        const err = new Error(lastError);
        err.siteErrorPage = true;
        if (missing) { err.soft = true; err.status = 404; }
        throw err;
      }
      const here = pathOf(s.u);
      const sameAlbum = wantAlbum && /^\/album\/\d+$/.test(here);
      const samePhoto = wantPhoto && (/^\/photo\/\d+$/.test(here) || /^\/album\/\d+$/.test(here));
      if (s.r === 'complete' && (here === wantPath || sameAlbum || samePhoto) && pageReady(s.h)) {
        // 站点把编号改掉了：记下来，抓取逻辑可以据此提示用户「这部已改号」。
        if (here !== wantPath) redirectedTo = here;
        lastRedirect = redirectedTo;
        // 开始时窗口不可见（新建或之前藏起来的）：抓完再藏回去，别在用户面前闪。
        if (!wasVisible) { try { w.hide(); } catch (_) {} }
        return s.h;
      }
    }
    // 超时也不亮窗：保持后台隐藏，失败作品交给上层记入抓取失败库。
    throw new Error(`抓取窗口在 ${Math.round(waitMs / 1000)} 秒内没拿到成品页${lastTitle ? '（当前标题：' + lastTitle + '）' : ''}。`
      + '未抓取到作品，已入失败库；可在设置→打开抓取窗口完成验证后到失败库重抓。');
  } finally {
    busy = false;
    // 自动隐藏的窗口在空闲后销毁；手动打开的可见窗口会在计时器里因 userOpened 跳过。
    scheduleIdleClose();
  }
}

/**
 * 在页面里执行一段 JS 并取回结果，带硬超时。
 * 站点被墙、卡在验证页、导航一直不结束时，Electron 的 executeJavaScript 会永远不 resolve，
 * 调用方（测试登录 / 抓取）就会一直挂在「正在检查…」。任何读页面都必须走上界。
 */
function jsEval(w, code, ms = 4000) {
  if (!w || w.isDestroyed()) return Promise.resolve(null);
  let timer = null;
  const guard = new Promise(resolve => {
    timer = setTimeout(() => resolve(null), ms);
    if (timer.unref) timer.unref();
  });
  const run = Promise.resolve()
    .then(() => w.webContents.executeJavaScript(code, true))
    .catch(() => null);
  return Promise.race([run, guard]).then(v => { clearTimeout(timer); return v == null ? null : v; });
}

/** 读取抓取窗口当前页面 HTML（设置页/诊断用，不改变窗口状态）。 */
async function peek() {
  if (!alive()) return '';
  return (await jsEval(win, 'document.documentElement?document.documentElement.outerHTML:""', 5000)) || '';
}

/** 站点「已登录」的痕迹：登出链接/锚文本（限定链接，避免正文里出现「登出」两个字就误判）。 */
const SIGN_OUT_RE = /(?:href|action)\s*=\s*["'][^"']*(?:sign[_-]?out|log[_-]?out|signout|logout)[^"']*["']|<a\b[^>]*>\s*(?:登出|退出登录|退出登錄|注销账号)\s*<\/a>/i;
/** 站点「未登录」的痕迹：登录/注册入口。 */
const SIGN_IN_RE = /(?:href|action)\s*=\s*["'][^"']*(?:sign[_-]?in|\/login|register|signup)[^"']*["']|<a\b[^>]*>\s*(?:登入|登录|登錄|註冊|注册)\s*<\/a>/i;

/**
 * 禁漫（IPB 论坛）**只有登录后才有**的 Cookie：会员编号 + 密码哈希。
 * 匿名访问时它们要么不存在，要么值为 "0"。
 *
 * 特别注意：igneous、avs 是站点的**反爬签名** Cookie，匿名访问也会下发。
 * 之前把这两个算进登录凭据，结果「窗口根本没登录」也会报「登录态可用：已通过 Cookie 确认」。
 * 现在只认 ipb_member_id（非 0），并且要求 ipb_pass_hash 不是 0（登出后它可能残留成 0）。
 */
function judgeLoginCookie(cookies) {
  const list = (Array.isArray(cookies) ? cookies : []).filter(c => c && typeof c === 'object');
  const get = name => list.find(c => String(c.name || '').toLowerCase() === name);
  const valid = v => { const s = String(v == null ? '' : v).trim(); return !!s && s !== '0'; };
  const mid = get('ipb_member_id');
  const hash = get('ipb_pass_hash');
  const ok = !!(mid && valid(mid.value) && (!hash || valid(hash.value)));
  return { ok, memberId: ok ? String(mid.value).trim() : '', names: list.map(c => String(c.name || '')) };
}

/**
 * 判断抓取窗口所在会话在某个站点是否已登录。
 * 这条路不依赖 Python/jmcomic：用户在抓取窗口里登录过，Cookie 就留在本机 session 里，
 * 抓取时窗口请求会自动带上，所以「登录态」在这里同样成立。
 * 严格只读：不新建/不关闭窗口、不调用 loadURL 刷新或跳转；只读当前 session Cookie，
 * 窗口已打开且正停在该站点时才读取当前页面 HTML，绝不打断用户正在进行的登录。
 * 返回 { available, loggedIn, via, url, error, note }。
 */
async function loginState(baseUrl) {
  const el = parts();
  if (!el) {
    return { available: false, loggedIn: false, via: '', url: '', error: '当前不是桌面客户端，读不到浏览器登录态' };
  }
  await restoreSessionCookies();
  const target = String(baseUrl || '').trim();
  if (!target) return { available: true, loggedIn: false, via: '', url: '', error: '没有可用的站点地址' };
  // 正在为抓取加载页面：不要插手，直接让调用方稍后再测。
  if (busy) {
    return { available: true, loggedIn: false, via: '', url: currentUrl(), error: '抓取窗口正在抓取，稍后再测登录态' };
  }
  const ses = alive() ? win.webContents.session : (el.session && el.session.defaultSession);
  if (!ses) {
    return { available: true, loggedIn: false, via: '', url: currentUrl(), error: '读不到浏览器会话' };
  }
  let cookies = [];
  try { cookies = await ses.cookies.get({ url: target }); } catch (_) {}
  const ck = judgeLoginCookie(cookies);
  const hasLoginCookie = ck.ok;

  let html = '';
  let quietNote = '';
  if (alive()) {
    try {
      let sameHost = false;
      const cur = currentUrl();
      try { sameHost = !!cur && new URL(cur).host === new URL(target).host; } catch (_) {}
      // 窗口在别的页面时不跳转、不刷新：保留用户当前页面与登录操作。
      if (sameHost) html = (await jsEval(win, 'document.documentElement?document.documentElement.outerHTML:""', 4000)) || '';
      else quietNote = '抓取窗口当前不在该站点页面（不会主动跳转或刷新，避免打断登录操作）';
    } catch (_) { /* 页面读不到就退回 Cookie 判断 */ }
  } else {
    quietNote = '抓取窗口尚未打开（这里只读本机会话 Cookie，不会新建或关闭窗口）';
  }

  const signOut = SIGN_OUT_RE.test(html);
  const signIn = SIGN_IN_RE.test(html);
  const challenged = !!html && CHALLENGE_RE.test(html.slice(0, 8000));
  let loggedIn = signOut;
  let via = signOut ? 'page' : '';
  // 页面能读到、并且明确是「登录/注册」入口：以页面为准，不看 Cookie（登出后 Cookie 可能残留）。
  if (!loggedIn && html && hasLoginCookie && !signIn) { loggedIn = true; via = 'cookie'; }
  // 页面没读到（未开窗 / 不在站点页 / 加载中）：只有 IPB 登录凭据才敢断定，反爬签名 Cookie 不算。
  if (!loggedIn && !html && hasLoginCookie) { loggedIn = true; via = 'cookie'; }
  // 只有 igneous / avs 这类反爬签名：说明不了登录态，明确告诉用户去窗口里登录。
  const antiBotOnly = !ck.ok && ck.names.some(n => /^(igneous|avs)$/i.test(n));
  // 确认已登录就立刻把会话 Cookie（含禁漫登录 Cookie）存盘，避免下次退出丢登录态。
  if (loggedIn) { try { await snapshotJmCookies(); } catch (_) {} }

  return {
    available: true, loggedIn, via, url: currentUrl(),
    cookieCount: cookies.length,
    note: loggedIn
      ? (via === 'page'
        ? '抓取窗口页面里有登出入口'
        : '本机 session 里有禁漫登录 Cookie（ipb_member_id），窗口请求会带上它')
      : '',
    error: loggedIn ? '' : (challenged
      ? '抓取窗口停在站点验证页：先在窗口里过一下验证，再登录禁漫'
      : (signIn
        ? '页面里仍是「登录/注册」入口，说明这个窗口还没登录禁漫'
        : (html
          ? '页面里没看到登录状态，请确认抓取窗口里已登录禁漫'
          : (quietNote || '抓取窗口没能加载站点页面'))))
      + (antiBotOnly ? '（本机只有 igneous/avs 这类反爬签名 Cookie，它们不等于已登录）' : ''),
  };
}

/** 只读 session Cookie 判断有没有禁漫登录态：不开窗口、不加载页面，给抓取前的轻量门控用。 */
async function hasLogin(baseUrl) {
  const el = parts();
  if (!el) return false;
  const target = String(baseUrl || '').trim();
  if (!target) return false;
  await restoreSessionCookies();
  try {
    const ses = alive() ? win.webContents.session : (el.session && el.session.defaultSession);
    if (!ses) return false;
    const cookies = await ses.cookies.get({ url: target });
    return judgeLoginCookie(cookies).ok;
  } catch (_) { return false; }
}

/** 关闭抓取窗口（批量结束或用户自己关都可以）。 */
function close() {
  cancelIdleClose();
  userOpened = false;
  if (!win) return { closed: false };
  const wasAlive = alive();
  try { if (!win.isDestroyed()) win.close(); } catch (_) { /* 已关 */ }
  win = null;
  return { closed: wasAlive };
}

module.exports = { status, open, fetchHtml, close, peek, loginState, hasLogin, chromeUA, restoreSessionCookies, snapshotJmCookies, flushSessionCookies };
