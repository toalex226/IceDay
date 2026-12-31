/* IceDay 前端 · about.js
 * 「关于 IceDay → 版本信息」统一页面：版本展示、功能介绍（读取本地 CHANGELOG.md 开发历史）、
 * 版本更新检查（GitHub 最新 Release）。本地内容与网络结果全部经 esc() 输出。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

const ABOUT_APP_VERSION = '0.45'; // 与 package.json / CHANGELOG.md 当前版本保持一致
const ABOUT_REPO = 'toalex226/IceDay';
const ABOUT_API = `https://api.github.com/repos/${ABOUT_REPO}`;
const ABOUT_RELEASES_PAGE = `https://github.com/${ABOUT_REPO}/releases`;
const ABOUT_FETCH_TIMEOUT = 12000;
const ABOUT_UPDATE_TTL = 60 * 1000;
// 年度报告暂不向用户开放：隐藏入口并拦截 report 子页跳转（年份统计/代码保留，改为 true 即可恢复）。
const ABOUT_YEAR_REPORT_ENABLED = false;

/** 当前子页与版本更新缓存：sub 为 '' | 'features' | 'update' | 'report' | 'stats'。 */
const aboutState = { sub: '', latest: null, latestAt: 0, reportYear: null };

function versionPageHtml() {
  return `<section class="version-page" id="versionPage" aria-label="版本信息">
  <div class="ver-home" id="verHome">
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
${ABOUT_YEAR_REPORT_ENABLED ? `
      <button type="button" class="ver-row" id="verYearReport">
        <span class="ver-row-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18M8 14h3M8 17h8"/></svg></span>
        <span class="ver-row-text"><span class="ver-row-title">年度报告</span><small class="ver-row-desc">2027 起 · 12 页逐页回顾这一年的阅读</small></span>
        <svg class="ver-row-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>
      </button>
      ` : ''}
      <button type="button" class="ver-row" id="verStats">
        <span class="ver-row-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg></span>
        <span class="ver-row-text"><span class="ver-row-title">统计数据</span><small class="ver-row-desc">个人中心历史数据与书库常用统计</small></span>
        <svg class="ver-row-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>
      </button>
      <button type="button" class="ver-row" id="verUpdate">
        <span class="ver-row-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7"/></svg></span>
        <span class="ver-row-text"><span class="ver-row-title">版本更新</span><small class="ver-row-desc">检查 GitHub 上是否有新版本</small></span>
        <svg class="ver-row-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>
      </button>
      <button type="button" class="ver-row" id="verCache">
        <span class="ver-row-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/></svg></span>
        <span class="ver-row-text"><span class="ver-row-title">清理缓存</span><small class="ver-row-desc">清理缩略图、页面缓存与系统运行垃圾</small></span>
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
  const feat = $('#verFeatures'); if (feat) feat.onclick = () => openAboutSub('features');
  const rep = $('#verYearReport'); if (rep && ABOUT_YEAR_REPORT_ENABLED) rep.onclick = () => openAboutSub('report');
  const st = $('#verStats'); if (st) st.onclick = () => openAboutSub('stats');
  const upd = $('#verUpdate'); if (upd) upd.onclick = () => openAboutSub('update');
  const cache = $('#verCache'); if (cache) cache.onclick = () => openAboutSub('cache');
  const subBack = $('#verSubBack'); if (subBack) subBack.onclick = showAboutHome;
}

/** 关于页「清理缓存」：分类展示程序运行产生的缓存与冗余文件，勾选后清理；不动书库、用户数据与设置。 */
let aboutCacheBusy = false;
const ABOUT_SUB_TITLES = { features: '功能介绍', report: '年度报告', stats: '统计数据', update: '版本更新', cache: '清理缓存' };
function aboutCacheItemHtml(it) {
  const available = it.available !== false;
  const has = available && ((Number(it.count) || 0) > 0 || (Number(it.bytes) || 0) > 0);
  const detail = it.detail || (it.count ? `${it.count} ${it.unit || '个'}` : '无');
  return `<label class="ver-cache-item${has ? '' : ' is-empty'}">
    <input type="checkbox" class="ver-cache-check" data-cacheid="${esc(it.id)}" ${has ? 'checked' : 'disabled'}>
    <span class="ver-cache-text">
      <span class="ver-cache-title">${esc(it.label)}${!available ? '<em>仅桌面客户端</em>' : ''}</span>
      <small>${esc(it.desc || '')}</small>
    </span>
    <span class="ver-cache-size"><b>${esc(detail)}</b><span>${fmtBytes(Number(it.bytes) || 0)}</span></span>
  </label>`;
}
async function loadAboutCache(body) {
  if (!body) return;
  body.innerHTML = aboutLoadingHtml('正在统计缓存占用…');
  try {
    const stats = await api('/api/cache');
    if (aboutState.sub !== 'cache') return;
    renderAboutCache(body, stats);
  } catch (e) {
    if (aboutState.sub !== 'cache') return;
    body.innerHTML = aboutErrorHtml('读取缓存信息失败', e.message, 'verRetryCache', false);
    const retry = $('#verRetryCache');
    if (retry) retry.onclick = () => loadAboutCache(body);
  }
}
function renderAboutCache(body, stats) {
  const items = Array.isArray(stats?.items) ? stats.items : [];
  const total = Number(stats?.totalBytes) || 0;
  body.innerHTML = `<div class="ver-cache">
    <div class="ver-cache-head">
      <div class="ver-cache-total">当前可清理占用 <b>${fmtBytes(total)}</b></div>
      <button type="button" class="ver-btn ghost ver-cache-refresh" id="verCacheRefresh">重新统计</button>
    </div>
    <div class="ver-cache-list" id="verCacheList">${items.map(aboutCacheItemHtml).join('')}</div>
    <div class="ver-cache-actions">
      <button type="button" class="ver-btn primary" id="verCacheClearSel">清理所选</button>
      <span class="ver-hint" id="verCacheSelInfo" style="margin-top:0"></span>
    </div>
    <div class="ver-hint">只清理缓存与冗余文件，<b>不影响书库、收藏、书评、阅读进度、原图、账号与设置</b>；缩略图与阅读页面缓存清理后会按需重新生成，首次加载可能稍慢；旧版数据备份删除后无法用于回滚旧数据。</div>
  </div>`;
  const list = $('#verCacheList'), btn = $('#verCacheClearSel'), info = $('#verCacheSelInfo');
  const picked = () => {
    const ids = [];
    if (list) list.querySelectorAll('input[data-cacheid]:checked').forEach(cb => ids.push(cb.dataset.cacheid));
    return ids;
  };
  const syncSel = () => {
    const ids = picked();
    const chosen = items.filter(it => ids.includes(it.id));
    const bytes = chosen.reduce((n, it) => n + (Number(it.bytes) || 0), 0);
    if (btn) btn.disabled = !ids.length || aboutCacheBusy;
    if (info) info.textContent = ids.length ? `已选 ${ids.length} 项 · 约 ${fmtBytes(bytes)}` : '勾选要清理的项目';
  };
  if (list) list.addEventListener('change', syncSel);
  if (btn) btn.onclick = async () => {
    if (aboutCacheBusy) return;
    const ids = picked();
    if (!ids.length) return;
    const chosen = items.filter(it => ids.includes(it.id));
    const bytes = chosen.reduce((n, it) => n + (Number(it.bytes) || 0), 0);
    const rows = chosen.map(it => `${it.label}：${it.detail || `${it.count} ${it.unit || '个'}`}（约 ${fmtBytes(Number(it.bytes) || 0)}）`);
    const ok = await askConfirm('清理缓存',
      `<div style="font-size:13px;color:#666;line-height:1.9">将清理以下 ${chosen.length} 项：<br>${rows.map(esc).join('<br>')}<br><br>合计可释放约 <b>${fmtBytes(bytes)}</b>。只清理缓存与冗余文件，<b>不影响书库、收藏、书评、阅读进度、原图、账号与设置</b>；缩略图与阅读页面缓存之后会按需重新生成，旧版数据备份删除后无法用于回滚旧数据。</div>`,
      '清理所选');
    if (!ok) return;
    aboutCacheBusy = true;
    if (btn) { btn.disabled = true; btn.textContent = '清理中…'; }
    let r = null;
    try { r = await api('/api/cache/clear', { method: 'POST', body: { ids } }); }
    catch (e) { toast(e.message); }
    aboutCacheBusy = false;
    if (!r) {
      if (btn) { btn.textContent = '清理所选'; syncSel(); }
      return;
    }
    if (typeof refreshReaderCache === 'function') refreshReaderCache();
    const freed = Number(r.freed) || 0;
    toast(freed > 0 ? `已清理缓存，释放 ${fmtBytes(freed)}` : (r.removed ? `已清理 ${r.removed} 个缓存文件` : '没有可清理的文件'));
    if (aboutState.sub === 'cache') renderAboutCache(body, r.stats || await api('/api/cache'));
  };
  const refresh = $('#verCacheRefresh');
  if (refresh) refresh.onclick = () => { if (!aboutCacheBusy) loadAboutCache(body); };
  syncSel();
}

/** 从设置分类切到「关于」时调用：仅把版本信息页重置回首页，与其它一级分类一致，不强制滚动。 */
function noteAboutEnter() {
  aboutState.sub = '';
  showAboutHome();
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

function openAboutSub(kind) {
  if (kind === 'report' && !ABOUT_YEAR_REPORT_ENABLED) return showAboutHome(); // 入口已隐藏：直接拦截旧调用路径
  const home = $('#verHome'), sub = $('#verSub'), body = $('#verSubBody'), title = $('#verSubTitle');
  if (!home || !sub || !body) return;
  aboutState.sub = kind;
  home.hidden = true;
  sub.hidden = false;
  if (title) title.textContent = ABOUT_SUB_TITLES[kind] || '';
  const c = $('#content'); if (c) c.scrollTop = 0;
  if (kind === 'features') loadAboutFeatures(body);
  else if (kind === 'report') loadYearReport(body, aboutState.reportYear);
  else if (kind === 'stats') loadStats(body);
  else if (kind === 'cache') loadAboutCache(body);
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

/* ---------------- 功能介绍：本地 CHANGELOG.md 开发历史 ---------------- */
async function loadAboutFeatures(body) {
  body.innerHTML = aboutLoadingHtml('正在读取本地开发历史…');
  try {
    const r = await api('/api/about/features');
    const list = Array.isArray(r && r.items) ? r.items : [];
    if (!list.length) throw new Error('本地开发历史为空');
    if (aboutState.sub === 'features') renderAboutFeatures(body, list);
  } catch (e) {
    if (aboutState.sub !== 'features') return;
    body.innerHTML = aboutErrorHtml('读取开发历史失败', e.message, 'verRetryFeatures', false);
    const retry = $('#verRetryFeatures');
    if (retry) retry.onclick = () => loadAboutFeatures(body);
  }
}

function renderAboutFeatures(body, list) {
  body.innerHTML = `<div class="ver-releases">${list.map((it, i) => {
    const tag = String(it.tag || '').trim();
    const name = String(it.name || '').trim();
    return `<details class="ver-rel"${i === 0 ? ' open' : ''}>
      <summary>
        <span class="ver-rel-tag">${esc(tag)}</span>
        <span class="ver-rel-name"${name ? ` title="${esc(name)}"` : ''}>${esc(name)}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>
      </summary>
      <div class="ver-rel-body ver-md">${aboutMdToHtml(it.body || '（该版本暂无附加说明）')}</div>
    </details>`;
  }).join('')}</div>`;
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
function aboutErrorHtml(title, msg, retryId, showGitHub = true) {
  const github = showGitHub
    ? `<a class="ver-link" href="${esc(ABOUT_RELEASES_PAGE)}" target="_blank" rel="noopener">在 GitHub 上查看</a>`
    : '';
  return `<div class="ver-state">
    <div class="ver-state-icon warn"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 17h.01"/></svg></div>
    <h3>${esc(title)}</h3>
    <p>${esc(msg || '请稍后重试')}</p>
    <button type="button" class="ver-btn ghost" id="${retryId}">重试</button>
    ${github}
  </div>`;
}
