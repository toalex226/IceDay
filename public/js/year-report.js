/* IceDay 前端 · year-report.js
 * 「关于 IceDay → 年度报告」：2027 起 12 页逐页翻页；「统计数据」：个人中心历史数据 + 书库常用统计。
 * 由 about.js 的 report / stats 子页调用；只读统计，不写数据。
 * 本项目不使用打包器，脚本按顺序共享全局作用域（esc / api / aboutLoadingHtml / aboutErrorHtml）。
 */
'use strict';

const YEAR_REPORT_FIRST_YEAR = 2027;
const YEAR_REPORT_TOTAL = 12;
const YRP_TITLES = ['已使用软件', '序章', '阅读时长', '兴趣版图', '最爱的标签', '最投入的一天', '深夜时分', '晚饭时段', '反复回味', '时长 TOP 4', '最爱的作者', '猜你喜欢'];
let yrKeyBound = false;

function yrNum(n) { return Number(n || 0).toLocaleString('zh-CN'); }
function yrHours(sec) { return String(Math.round((Math.max(0, Number(sec) || 0) / 3600) * 10) / 10); }
function yrDate(iso) { return iso ? String(iso).slice(0, 10) : ''; }
function yrCover(c, cls = 'yrp-cover') {
  if (!c || !c.coverUrl) return `<span class="${cls} yrp-nocover">无封面</span>`;
  return `<img class="${cls}" src="${esc(c.coverUrl)}" alt="" loading="lazy">`;
}
function yrEmpty(text) { return `<div class="yrp-empty">${esc(text || '这一年还没有这项记录')}</div>`; }
function yrRankRows(list, unit = ' 部') {
  if (!list || !list.length) return yrEmpty('暂无统计');
  const max = Math.max(1, ...list.map(x => Number(x.count) || 0));
  return list.map(t => `<div class="yr-rank-row"><span class="yr-rank-name" title="${esc(t.name)}">${esc(t.name)}</span>`
    + `<span class="yr-rank-track"><span class="yr-rank-fill" style="width:${Math.max(2, Math.round(((Number(t.count) || 0) / max) * 100))}%"></span></span>`
    + `<span class="yr-rank-val">${yrNum(t.count)}${esc(unit)}</span></div>`).join('');
}

/** 六维雷达图（纯 SVG，零依赖）：六个维度对应阅读时长 Top 6 标签。 */
function yrRadar(list) {
  if (!list || !list.length) return yrEmpty('还没有按阅读统计的标签');
  const cx = 130, cy = 126, R = 84, n = list.length;
  const pt = (i, r) => {
    const a = (-Math.PI / 2) + (i * 2 * Math.PI / n);
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  };
  const poly = factor => list.map((_, i) => pt(i, R * factor).map(v => v.toFixed(1)).join(',')).join(' ');
  const grid = [0.33, 0.66, 1].map(f => `<polygon points="${poly(f)}" fill="none" stroke="var(--line)" stroke-width="1"/>`).join('');
  const axes = list.map((_, i) => {
    const [x, y] = pt(i, R);
    return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--line)" stroke-width="1"/>`;
  }).join('');
  const data = `<polygon points="${list.map((t, i) => pt(i, R * Math.max(0.06, (Number(t.score) || 0) / 100)).map(v => v.toFixed(1)).join(',')).join(' ')}"
    fill="rgba(99,102,241,.22)" stroke="var(--accent)" stroke-width="2"/>`;
  const labels = list.map((t, i) => {
    const [x, y] = pt(i, R + 22);
    const anchor = x < cx - 8 ? 'end' : x > cx + 8 ? 'start' : 'middle';
    return `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="${anchor}" font-size="11" fill="var(--text)">${esc(t.name)}</text>`
      + `<text x="${x.toFixed(1)}" y="${(y + 18).toFixed(1)}" text-anchor="${anchor}" font-size="10" fill="var(--muted)">${yrHours(t.seconds)} 小时</text>`;
  }).join('');
  return `<div class="yrp-radar"><svg viewBox="0 0 260 268" role="img" aria-label="阅读最多标签六维图">${grid}${axes}${data}${labels}</svg></div>`;
}

function yrSlide(i, r) {
  const p = r.pages || {}, p1 = p.p1 || {}, p3 = p.p3 || {}, p5 = p.p5 || {}, p8 = p.p8 || {};
  const tag = v => v ? `「${esc(v)}」` : '—';
  switch (i) {
    case 0: return `<div class="yrp-kicker">01 / 已使用软件</div>
      <h2 class="yrp-title">${p1.usedYears > 0 ? `已经陪你走过 <em>${yrNum(p1.usedYears)}</em> 年` : `这是与你相遇的 <em>第 1 年</em>`}</h2>
      <p class="yrp-sub">已陪伴 ${yrNum(p1.usedDays)} 天</p>
      <div class="yrp-stat"><b>${yrNum(p1.addedComics)}</b><span>今年入库漫画</span></div>
      <p class="yrp-line">今年入库漫画 ${yrNum(p1.addedComics)} 本，最多的标签为 ${tag(p1.topAddedTag && p1.topAddedTag.name)}${p1.topAddedTag ? `（${yrNum(p1.topAddedTag.count)} 本）` : ''}</p>`;
    case 1: return `<div class="yrp-kicker">02 / 序章</div>
      <h2 class="yrp-quote">这是第一年。<br>也希望和你还有下一年。</h2>`;
    case 2: return `<div class="yrp-kicker">03 / 阅读时长</div>
      <h2 class="yrp-title">今年你累计阅读了 <em>${yrHours(p3.seconds)}</em> 小时？</h2>
      <p class="yrp-line">最常看的标签是 ${tag(p3.topTag && p3.topTag.name)}，看来你真是对这个标签情有独钟啊。</p>`;
    case 3: return `<div class="yrp-kicker">04 / 兴趣版图</div>
      <h2 class="yrp-title-sm">让我们看看，你还对哪些标签有兴趣呢？</h2>
      ${yrRadar(p.p4 && p.p4.radar)}`;
    case 4: return `<div class="yrp-kicker">05 / 最爱的标签</div>
      <h2 class="yrp-bigword">${esc(p5.favoriteTag || '—')}</h2>
      <p class="yrp-line">今年你看了 ${esc(p5.favoriteTag || '—')} 标签 ${yrHours(p5.seconds)} 个小时${p5.analogy ? `，相当于 ${esc(p5.analogy.text)} 了 ${yrNum(p5.analogy.count)} 次` : ''}。</p>
      <p class="yrp-cry">${esc(p5.leastTag || '—')} 在哭泣哦</p>
      ${p5.favoriteComic ? `<div class="yrp-cardline">${yrCover(p5.favoriteComic, 'yrp-mini')}
        <div><b>${esc(p5.favoriteComic.title)}</b><small>这个标签下看得最久的一部 · ${yrHours(p5.favoriteComic.seconds)} 小时</small></div></div>` : ''}`;
    case 5: return `<div class="yrp-kicker">06 / 最投入的一天</div>
      ${p.p6 ? `<h2 class="yrp-title-sm">${esc(p.p6.date)}，你看《${esc(p.p6.comic ? p.p6.comic.title : '')}》长达 <em>${yrHours(p.p6.seconds)}</em> 小时</h2>
        <div class="yrp-feature">${yrCover(p.p6.comic, 'yrp-poster')}<div class="yrp-feature-meta"><b>${esc(p.p6.comic ? p.p6.comic.title : '')}</b><span>${esc(p.p6.date)} · ${yrHours(p.p6.seconds)} 小时</span></div></div>`
        : yrEmpty('这一年还没有单日阅读记录')}`;
    case 6: return `<div class="yrp-kicker">07 / 深夜时分</div>
      ${p.p7 ? `<h2 class="yrp-title-sm">最晚的一次，是 ${esc(p.p7.date)} 的 <em>${esc(p.p7.clock)}</em></h2>
        <p class="yrp-line">那时你还在看 ${tag(p.p7.comic && p.p7.comic.title)}</p>
        ${p.p7.comic ? `<div class="yrp-cardline">${yrCover(p.p7.comic, 'yrp-mini')}<div><b>${esc(p.p7.comic.title)}</b><small>${esc(p.p7.date)} ${esc(p.p7.clock)}</small></div></div>` : ''}`
        : yrEmpty('这一年没有熬夜到凌晨的阅读记录')}`;
    case 7: return `<div class="yrp-kicker">08 / 晚饭时段 · ${esc(p8.range || '17:00–19:59')}</div>
      <h2 class="yrp-quote">都到饭点了，你还在看《${esc(p8.comic ? p8.comic.title : '—')}》，<br>难道不吃饭吗？<br>哦，原来是精神食粮啊。</h2>
      <p class="yrp-sub">这个时段共看了 ${yrNum(p8.count)} 次</p>`;
    case 8: return `<div class="yrp-kicker">09 / 反复回味</div>
      ${p.p9 ? `<h2 class="yrp-title-sm">今年你反复看了这部作品 <em>${yrNum(p.p9.views)}</em> 次，看来是真爱了。</h2>
        <div class="yrp-feature">${yrCover(p.p9, 'yrp-poster')}<div class="yrp-feature-meta"><b>${esc(p.p9.title)}</b><span>${yrNum(p.p9.views)} 次</span></div></div>`
        : yrEmpty('这一年还没有重复观看的记录')}`;
    case 9: return `<div class="yrp-kicker">10 / 时长 TOP 4</div>
      <h2 class="yrp-title-sm">这四部作品，陪你度过了最多时光</h2>
      ${(p.p10 || []).length ? `<div class="yrp-grid4">${p.p10.map(c => `<div class="yrp-minicard">${yrCover(c, 'yrp-cardcover')}
        <b title="${esc(c.title)}">${esc(c.title)}</b><small>${yrHours(c.seconds)} 小时</small></div>`).join('')}</div>`
        : yrEmpty('这一年还没有阅读时长记录')}`;
    case 10: return `<div class="yrp-kicker">11 / 最爱的作者</div>
      ${p.p11 ? `<h2 class="yrp-bigword">${esc(p.p11.author)}</h2>
        <div class="yrp-nums"><div><b>${yrNum(p.p11.addedComics)}</b><span>名下今年入库</span></div>
          <div><b>${yrHours(p.p11.seconds)}</b><span>阅读时长（小时）</span></div>
          <div><b>${yrNum(p.p11.favorites)}</b><span>名下收藏</span></div></div>`
        : yrEmpty('这一年还没有作者阅读记录')}`;
    case 11: return `<div class="yrp-kicker">12 / 猜你喜欢</div>
      <h2 class="yrp-title-sm">猜你喜欢</h2>
      ${(p.p12 || []).length ? `<div class="yrp-authors">${p.p12.map(a =>
        `<div class="yrp-author"><b>${esc(a.name)}</b><small>书库里 ${yrNum(a.addedComics)} 部，还没来得及读</small></div>`).join('')}</div>`
        : yrEmpty('暂时没有可推荐的作者')}`;
    default: return '';
  }
}

function yrRenderShell(r) {
  const nowYear = new Date().getFullYear();
  const years = [];
  for (let y = YEAR_REPORT_FIRST_YEAR; y <= Math.max(nowYear, YEAR_REPORT_FIRST_YEAR); y++) years.push(y);
  if (!years.includes(r.year)) years.unshift(r.year);
  years.sort((a, b) => a - b);
  const bar = `<div class="yr-years">${years.map(y =>
    `<button type="button" class="yr-year ${y === r.year ? 'on' : ''}" data-year="${y}">${y}</button>`).join('')}</div>`;
  const dots = Array.from({ length: YEAR_REPORT_TOTAL }, (_, i) =>
    `<button type="button" class="yrp-dot" data-yrp="${i}" title="第 ${i + 1} 页 · ${YRP_TITLES[i]}" aria-label="第 ${i + 1} 页 ${YRP_TITLES[i]}"></button>`).join('');
  return `<div class="year-report yrp-wrap">
    ${bar}
    <div class="yrp-progress" aria-hidden="true"><span class="yrp-progress-bar" id="yrpBar"></span></div>
    <div class="yrp-stage">${Array.from({ length: YEAR_REPORT_TOTAL }, (_, i) =>
      `<section class="yrp-slide" data-yrp-slide="${i}"${i ? ' hidden' : ''}>${yrSlide(i, r)}</section>`).join('')}</div>
    <div class="yrp-nav"><button type="button" class="btn small" id="yrpPrev" aria-label="上一页">‹ 上一页</button>
      <div class="yrp-dots">${dots}</div>
      <span class="yrp-step" id="yrpStep">${YRP_TITLES[0]}</span>
      <span class="yrp-count" id="yrpCount">1 / ${YEAR_REPORT_TOTAL}</span>
      <button type="button" class="btn small" id="yrpNext" aria-label="下一页">下一页 ›</button></div>
    <div class="yrp-tip"><kbd>←</kbd><kbd>→</kbd> 翻页 · 报告从 2027 年开始统计</div>
  </div>`;
}

function yrShowPage(idx) {
  const box = document.querySelector('.yrp-stage');
  if (!box) return;
  const i = Math.max(0, Math.min(YEAR_REPORT_TOTAL - 1, idx));
  box.querySelectorAll('[data-yrp-slide]').forEach(el => {
    const active = Number(el.dataset.yrpSlide) === i;
    el.hidden = !active;
    el.classList.toggle('is-active', active);
  });
  document.querySelectorAll('.yrp-dot').forEach(el => el.classList.toggle('on', Number(el.dataset.yrp) === i));
  const prev = document.getElementById('yrpPrev'), next = document.getElementById('yrpNext');
  if (prev) prev.disabled = i === 0;
  if (next) next.disabled = i === YEAR_REPORT_TOTAL - 1;
  const cnt = document.getElementById('yrpCount');
  if (cnt) cnt.textContent = `${i + 1} / ${YEAR_REPORT_TOTAL}`;
  const step = document.getElementById('yrpStep');
  if (step) step.textContent = YRP_TITLES[i] || '';
  const barEl = document.getElementById('yrpBar');
  if (barEl) barEl.style.width = `${Math.round(((i + 1) / YEAR_REPORT_TOTAL) * 100)}%`;
}

function yrBindKeys() {
  if (yrKeyBound) return;
  yrKeyBound = true;
  document.addEventListener('keydown', e => {
    if (typeof aboutState === 'undefined' || aboutState.sub !== 'report') return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      const cur = document.querySelector('[data-yrp-slide]:not([hidden])');
      if (cur) { e.preventDefault(); yrShowPage(Number(cur.dataset.yrpSlide) + 1); }
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      const cur = document.querySelector('[data-yrp-slide]:not([hidden])');
      if (cur) { e.preventDefault(); yrShowPage(Number(cur.dataset.yrpSlide) - 1); }
    }
  });
}

/** 关于 IceDay → 年度报告：加载 2027 起年报并进入 12 页逐页翻页。 */
async function loadYearReport(body, presetYear = null) {
  if (!body) return;
  const nowYear = new Date().getFullYear();
  const year = Number.isInteger(presetYear) && presetYear >= YEAR_REPORT_FIRST_YEAR && presetYear <= nowYear
    ? presetYear : Math.max(YEAR_REPORT_FIRST_YEAR, nowYear);
  aboutState.reportYear = year;
  body.innerHTML = aboutLoadingHtml('正在生成年度报告…');
  let r;
  try { r = await api('/api/year-report?year=' + year); }
  catch (e) {
    body.innerHTML = aboutErrorHtml('读取年度报告失败', e.message || '请求失败', 'yrRetry', false);
    const retry = document.getElementById('yrRetry');
    if (retry) retry.onclick = () => loadYearReport(body, year);
    return;
  }
  if (aboutState.sub !== 'report') return;
  body.innerHTML = yrRenderShell(r);
  yrBindKeys();
  yrShowPage(0);
  body.querySelectorAll('.yr-year').forEach(btn => {
    btn.onclick = () => loadYearReport(body, Number(btn.dataset.year));
  });
  const prev = document.getElementById('yrpPrev'), next = document.getElementById('yrpNext');
  if (prev) prev.onclick = () => {
    const cur = document.querySelector('[data-yrp-slide]:not([hidden])');
    if (cur) yrShowPage(Number(cur.dataset.yrpSlide) - 1);
  };
  if (next) next.onclick = () => {
    const cur = document.querySelector('[data-yrp-slide]:not([hidden])');
    if (cur) yrShowPage(Number(cur.dataset.yrpSlide) + 1);
  };
  body.querySelectorAll('.yrp-dot').forEach(dot => { dot.onclick = () => yrShowPage(Number(dot.dataset.yrp)); });
}

/** 关于 IceDay → 统计数据：个人中心历史数据 + 书库常用统计（只读）。 */
async function loadStats(body) {
  if (!body) return;
  body.innerHTML = aboutLoadingHtml('正在汇总统计数据…');
  let r;
  try { r = await api('/api/stats'); }
  catch (e) {
    body.innerHTML = aboutErrorHtml('读取统计数据失败', e.message || '请求失败', 'ystRetry', false);
    const retry = document.getElementById('ystRetry');
    if (retry) retry.onclick = () => loadStats(body);
    return;
  }
  if (aboutState.sub !== 'stats') return;
  const p = r.personal || {}, l = r.library || {}, rs = p.readStats || {};
  body.innerHTML = `<div class="year-report yst-wrap">
    <section class="yr-hero"><div class="yr-hero-tag">LIBRARY STATISTICS</div><h2>统计数据</h2>
      <p>个人中心历史数据与书库常用统计，全部来自本地文件，只读汇总。</p></section>
    <section class="yr-card yr-panel"><h3>个人中心 · 历史数据</h3>
      <div class="yst-grid">
        <div><b>${yrNum(p.comics)}</b><span>作品数（书库可见）</span></div>
        <div><b>${yrNum(p.addedComics)}</b><span>入库作品数</span></div>
        <div><b>${yrNum(p.reviews)}</b><span>书评</span></div>
        <div><b>${yrNum(p.favorites)}</b><span>收藏</span></div>
        <div><b>${esc(fmtReadSeconds(rs.seconds))}</b><span>阅读时长</span></div>
        <div><b>${yrNum(rs.pages)}</b><span>阅读页数</span></div>
      </div></section>
    <section class="yr-card yr-panel"><h3>书库 · 常用统计</h3>
      ${l.topTag ? `<div class="yst-top">书库内包含最多的标签是 <b>${esc(l.topTag.name)}</b>，共 <b>${yrNum(l.topTag.count)}</b> 部作品</div>` : '<div class="hint">书库还没有标签</div>'}
      <div class="yst-meta">可见作品 ${yrNum(l.totalComics)} 部 · 合集 ${yrNum(l.bundles)} 个 · 总页数 ${yrNum(l.totalPages)} 页</div>
      <div class="yr-two">
        <div><h4>标签包含作品数 TOP 10</h4>${yrRankRows(l.topTags)}</div>
        <div><h4>作者包含作品数 TOP 10</h4>${yrRankRows(l.topAuthors)}</div>
      </div></section>
  </div>`;
}
