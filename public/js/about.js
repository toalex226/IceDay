/* IceDay 前端 · about.js
 * 「关于 IceDay → 版本信息」统一页面：版本展示、功能介绍（GitHub Releases 开发历史）、
 * 版本更新检查（GitHub 最新 Release）。只读网络请求，结果全部经 esc() 输出。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

const ABOUT_APP_VERSION = '0.41'; // 与 package.json / CHANGELOG.md 当前版本保持一致
const ABOUT_REPO = 'toalex226/IceDay';
const ABOUT_API = `https://api.github.com/repos/${ABOUT_REPO}`;
const ABOUT_RELEASES_PAGE = `https://github.com/${ABOUT_REPO}/releases`;
const ABOUT_FETCH_TIMEOUT = 12000;
const ABOUT_RELEASES_TTL = 5 * 60 * 1000;
const ABOUT_UPDATE_TTL = 60 * 1000;

/** 进入「关于」前的设置分类；点版本信息页左上角返回时回到这里。 */
let aboutPrevCat = 'security';
/** 页面缓存与当前子页：sub 为 '' | 'features' | 'update'。 */
const aboutState = { sub: '', releases: null, releasesAt: 0, latest: null, latestAt: 0 };

function versionPageHtml() {
  return `<section class="version-page" id="versionPage" aria-label="版本信息">
  <div class="ver-home" id="verHome">
    <button type="button" class="ver-back" id="verBack" aria-label="返回设置" title="返回设置">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg><span>返回设置</span>
    </button>
    <div class="ver-hero">
      <img class="ver-icon" src="/icon.png" alt="IceDay">
      <div class="ver-hero-text">
        <div class="ver-name">IceDay</div>
        <div class="ver-ver">Version ${esc(ABOUT_APP_VERSION)}</div>
      </div>
    </div>
    <div class="ver-rows">
      <button type="button" class="ver-row" id="verFeatures">
        <span class="ver-row-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 4h14a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1z"/><path d="M8 9h8M8 13h8M8 17h5"/></svg></span>
        <span class="ver-row-text"><span class="ver-row-title">功能介绍</span><small class="ver-row-desc">各版本的更新记录与功能说明</small></span>
        <svg class="ver-row-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>
      </button>
      <button type="button" class="ver-row" id="verUpdate">
        <span class="ver-row-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7"/></svg></span>
        <span class="ver-row-text"><span class="ver-row-title">版本更新</span><small class="ver-row-desc">检查 GitHub 上是否有新版本</small></span>
        <svg class="ver-row-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>
      </button>
    </div>
  </div>
  <div class="ver-sub" id="verSub" hidden>
    <div class="ver-sub-head">
      <button type="button" class="ver-back" id="verSubBack" aria-label="返回版本信息" title="返回">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>
      </button>
      <span class="ver-sub-title" id="verSubTitle"></span>
    </div>
    <div class="ver-sub-body" id="verSubBody"></div>
  </div>
</section>`;
}

/** 设置页重绘后绑定版本信息页的事件（每次重建 DOM，直接覆盖 onclick 不会重复）。 */
function setupAboutPage() {
  const page = $('#versionPage');
  if (!page) return;
  aboutState.sub = '';
  showAboutHome();
  const back = $('#verBack'); if (back) back.onclick = leaveAboutPage;
  const feat = $('#verFeatures'); if (feat) feat.onclick = () => openAboutSub('features');
  const upd = $('#verUpdate'); if (upd) upd.onclick = () => openAboutSub('update');
  const subBack = $('#verSubBack'); if (subBack) subBack.onclick = showAboutHome;
}

/** 从设置分类切到「关于」时调用：记下来时分类，并把版本信息页重置回首页。 */
function noteAboutEnter(prevCat) {
  if (prevCat && prevCat !== 'about') aboutPrevCat = prevCat;
  aboutState.sub = '';
  showAboutHome();
  const c = $('#content'); if (c) c.scrollTop = 0;
}

function resetAboutPage() {
  aboutState.sub = '';
  showAboutHome();
}

function showAboutHome() {
  aboutState.sub = '';
  const home = $('#verHome'), sub = $('#verSub'), body = $('#verSubBody');
  if (home) home.hidden = false;
  if (sub) sub.hidden = true;
  if (body) body.innerHTML = '';
}

function leaveAboutPage() {
  showAboutHome();
  state.harmonySettingCat = aboutPrevCat || 'security';
  if (typeof applySettingsCategory === 'function') applySettingsCategory(true);
  const c = $('#content'); if (c) c.scrollTop = 0;
}

function openAboutSub(kind) {
  const home = $('#verHome'), sub = $('#verSub'), body = $('#verSubBody'), title = $('#verSubTitle');
  if (!home || !sub || !body) return;
  aboutState.sub = kind;
  home.hidden = true;
  sub.hidden = false;
  if (title) title.textContent = kind === 'features' ? '功能介绍' : '版本更新';
  const c = $('#content'); if (c) c.scrollTop = 0;
  if (kind === 'features') loadAboutFeatures(body);
  else loadAboutUpdate(body, false);
}

/* ---------------- GitHub 请求与版本号比较 ---------------- */
async function aboutFetchJson(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ABOUT_FETCH_TIMEOUT);
  try {
    const r = await fetch(url, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
      signal: ctl.signal
    });
    if (!r.ok) {
      if (r.status === 403 || r.status === 429) throw new Error('GitHub 请求过于频繁，请稍后再试');
      if (r.status === 404) throw new Error('GitHub 上还没有发布记录');
      throw new Error('GitHub 返回 ' + r.status);
    }
    return await r.json();
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error('请求超时，请检查网络连接');
    if (e instanceof TypeError) throw new Error('无法连接 GitHub，请检查网络连接');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function aboutParseVer(s) {
  const m = String(s || '').trim().match(/v?(\d+(?:\.\d+)*)/i);
  return m ? m[1].split('.').map(Number) : null;
}
function aboutCmpVer(a, b) {
  const x = Array.isArray(a) ? a : aboutParseVer(a), y = Array.isArray(b) ? b : aboutParseVer(b);
  if (!x || !y) return 0;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/* ---------------- 功能介绍：GitHub Releases 开发历史 ---------------- */
async function loadAboutFeatures(body) {
  const now = Date.now();
  if (aboutState.releases && now - aboutState.releasesAt < ABOUT_RELEASES_TTL) {
    renderAboutFeatures(body);
    return;
  }
  body.innerHTML = aboutLoadingHtml('正在从 GitHub 获取开发历史…');
  try {
    const list = await aboutFetchJson(`${ABOUT_API}/releases?per_page=100`);
    if (!Array.isArray(list) || !list.length) throw new Error('GitHub 上还没有发布记录');
    aboutState.releases = list;
    aboutState.releasesAt = Date.now();
    if (aboutState.sub === 'features') renderAboutFeatures(body);
  } catch (e) {
    if (aboutState.sub !== 'features') return;
    body.innerHTML = aboutErrorHtml('获取开发历史失败', e.message, 'verRetryFeatures');
    const retry = $('#verRetryFeatures');
    if (retry) retry.onclick = () => loadAboutFeatures(body);
  }
}

function renderAboutFeatures(body) {
  const list = aboutState.releases || [];
  body.innerHTML = `<div class="ver-releases">${list.map((r, i) => {
    const tag = String(r.tag_name || r.name || '').trim();
    const date = String(r.published_at || r.created_at || '').slice(0, 10);
    return `<details class="ver-rel"${i === 0 ? ' open' : ''}>
      <summary>
        <span class="ver-rel-tag">${esc(tag)}</span>
        <span class="ver-rel-name">${esc(aboutReleaseTitle(r))}</span>
        <span class="ver-rel-date">${esc(date)}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>
      </summary>
      <div class="ver-rel-body ver-md">${aboutMdToHtml(r.body || '（该版本暂无附加说明）')}</div>
    </details>`;
  }).join('')}</div>`;
}

function aboutReleaseTitle(r) {
  const first = String(r.body || '').split('\n').find(l => l.trim() && !/^>/.test(l.trim())) || '';
  const t = first.replace(/^#+\s*/, '').replace(/^v?\d+(?:\.\d+)*\s*[—–-]\s*/, '').trim();
  return t || String(r.name || r.tag_name || '');
}

/** 极简 Markdown → HTML：只支持 Release 说明里用到的标题、引用、列表、粗体、行内代码与链接。 */
function aboutMdToHtml(md) {
  const inline = s => esc(s)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let list = [], para = [];
  const flushList = () => { if (list.length) { out.push('<ul>' + list.map(x => `<li>${inline(x)}</li>`).join('') + '</ul>'); list = []; } };
  const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
  const flush = () => { flushList(); flushPara(); };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    let m;
    if ((m = line.match(/^(#{2,4})\s+(.*)$/))) { flush(); const lv = Math.min(5, m[1].length + 1); out.push(`<h${lv}>${inline(m[2])}</h${lv}>`); continue; }
    if ((m = line.match(/^>\s?(.*)$/))) { flush(); out.push(`<blockquote>${inline(m[1])}</blockquote>`); continue; }
    if ((m = line.match(/^[-*+]\s+(.*)$/))) { flushPara(); list.push(m[1]); continue; }
    if (/^\*\*[^*]+\*\*$/.test(line)) { flush(); out.push(`<p class="ver-md-lead">${inline(line)}</p>`); continue; }
    flushList();
    para.push(line);
  }
  flush();
  return out.join('');
}

/* ---------------- 版本更新：查询 GitHub 最新 Release ---------------- */
async function loadAboutUpdate(body, force) {
  const now = Date.now();
  if (!force && aboutState.latest && now - aboutState.latestAt < ABOUT_UPDATE_TTL) {
    renderAboutUpdate(body, aboutState.latest);
    return;
  }
  body.innerHTML = aboutLoadingHtml('正在检查 GitHub 最新版本…');
  try {
    const rel = await aboutFetchJson(`${ABOUT_API}/releases/latest`);
    const info = {
      tag: String(rel.tag_name || rel.name || '').trim(),
      htmlUrl: String(rel.html_url || ABOUT_RELEASES_PAGE),
      body: String(rel.body || ''),
      date: String(rel.published_at || rel.created_at || '').slice(0, 10)
    };
    if (!aboutParseVer(info.tag)) throw new Error('GitHub 最新发布没有可识别的版本号');
    aboutState.latest = info;
    aboutState.latestAt = Date.now();
    if (aboutState.sub === 'update') renderAboutUpdate(body, info);
  } catch (e) {
    if (aboutState.sub !== 'update') return;
    body.innerHTML = aboutErrorHtml('检查更新失败', e.message, 'verRetryUpdate');
    const retry = $('#verRetryUpdate');
    if (retry) retry.onclick = () => loadAboutUpdate(body, true);
  }
}

function renderAboutUpdate(body, info) {
  const cur = aboutParseVer(ABOUT_APP_VERSION);
  const remote = aboutParseVer(info.tag);
  const newer = remote && cur && aboutCmpVer(remote, cur) > 0;
  if (!newer) {
    body.innerHTML = `<div class="ver-state">
      <div class="ver-state-icon ok"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg></div>
      <h3>当前已是最新版本</h3>
      <p>当前版本 Version ${esc(ABOUT_APP_VERSION)}${remote && aboutCmpVer(remote, cur) < 0 ? ` · GitHub 最新发布 ${esc(info.tag)}` : ''}</p>
      <button type="button" class="ver-btn ghost" id="verRecheck">重新检查</button>
    </div>`;
    const recheck = $('#verRecheck');
    if (recheck) recheck.onclick = () => loadAboutUpdate(body, true);
    return;
  }
  body.innerHTML = `<div class="ver-state">
    <div class="ver-state-icon new"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg></div>
    <h3>发现新版本 ${esc(info.tag)}</h3>
    <p>当前版本 Version ${esc(ABOUT_APP_VERSION)}${info.date ? ` · 新版发布于 ${esc(info.date)}` : ''}</p>
    <a class="ver-btn primary" href="${esc(info.htmlUrl)}" target="_blank" rel="noopener">前往 GitHub 更新</a>
    <div class="ver-hint">将打开 GitHub Release 页面，按页面说明获取最新版本。</div>
    <div class="ver-md ver-release-notes">${aboutMdToHtml(info.body || '（该版本暂无附加说明）')}</div>
    <button type="button" class="ver-btn ghost" id="verRecheck">重新检查</button>
  </div>`;
  const recheck = $('#verRecheck');
  if (recheck) recheck.onclick = () => loadAboutUpdate(body, true);
}

function aboutLoadingHtml(text) {
  return `<div class="ver-state"><div class="ver-spinner" aria-hidden="true"></div><p>${esc(text)}</p></div>`;
}
function aboutErrorHtml(title, msg, retryId) {
  return `<div class="ver-state">
    <div class="ver-state-icon warn"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 17h.01"/></svg></div>
    <h3>${esc(title)}</h3>
    <p>${esc(msg || '请稍后重试')}</p>
    <button type="button" class="ver-btn ghost" id="${retryId}">重试</button>
    <a class="ver-link" href="${esc(ABOUT_RELEASES_PAGE)}" target="_blank" rel="noopener">在 GitHub 上查看</a>
  </div>`;
}
