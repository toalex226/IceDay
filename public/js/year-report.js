/* IceDay 前端 · year-report.js
 * 「关于 IceDay → 年度报告」：按自然年展示阅读足迹、当年入库本数与最常看的标签。
 * 由 about.js 的 report 子页调用 loadYearReport(body, presetYear)；只读统计，不写数据。
 * 本项目不使用打包器，脚本按顺序共享全局作用域（esc / api / toast / fmtReadSeconds / showRecDetail）。
 */
'use strict';

const YEAR_REPORT_FIRST_YEAR = 2026; // 项目起始年；此后按自然年自动追加（如 2027）

function yrNum(n) { return Number(n || 0).toLocaleString('zh-CN'); }
function yrDate(iso) { return iso ? String(iso).slice(0, 10) : ''; }
function yrBarHtml(label, value, max, unit = '') {
  const pct = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return `<div class="yr-rank-row"><span class="yr-rank-name" title="${esc(label)}">${esc(label)}</span>`
    + `<span class="yr-rank-track"><span class="yr-rank-fill" style="width:${pct}%"></span></span>`
    + `<span class="yr-rank-val">${yrNum(value)}${esc(unit)}</span></div>`;
}

function yrHtml(r) {
  const s = r.stats || {}, monthly = r.monthly || [];
  const nowYear = new Date().getFullYear();
  const years = [];
  for (let y = YEAR_REPORT_FIRST_YEAR; y <= nowYear; y++) years.push(y);
  if (!years.includes(r.year)) years.unshift(r.year);
  years.sort((a, b) => a - b);

  const empty = !s.readComics && !s.addedComics;
  const maxRead = Math.max(1, ...monthly.map(m => m.readComics || 0));
  const maxAdded = Math.max(1, ...monthly.map(m => m.addedComics || 0));
  const maxTag = (r.topTags || []).length ? r.topTags[0].count : 1;
  const maxAuthor = (r.topAuthors || []).length ? r.topAuthors[0].count : 1;

  const yearBar = `<div class="yr-years">${years.map(y =>
    `<button type="button" class="yr-year ${y === r.year ? 'on' : ''}" data-year="${y}">${y}</button>`).join('')}</div>`;
  if (empty) {
    return `<div class="year-report">${yearBar}<div class="yr-empty">
      <div class="yr-empty-title">${esc(r.year)} 年还没有记录</div>
      <p>这一年内还没有读过或入库任何作品。读过的作品、入库时间与书评书签都会自动汇总成年度报告。</p>
    </div></div>`;
  }

  const dailyNote = s.dailySince
    ? `按日统计自 ${esc(s.dailySince)} 起；此前的累计数据无法拆分到具体年份`
    : '按日阅读记录将从本次更新后开始积累，历史累计数据无法拆分到具体年份';
  const totalNote = `累计至今（含往年，仅供参考）：${esc(fmtReadSeconds(s.totalSeconds))} · ${yrNum(s.totalPages)} 页`;
  const daysNote = s.firstRead ? `${esc(yrDate(s.firstRead))} ～ ${esc(yrDate(s.lastRead))}` : '暂无阅读日期';

  return `<div class="year-report">
    ${yearBar}
    <section class="yr-hero">
      <div class="yr-hero-tag">${esc(r.year)} ANNUAL REPORT</div>
      <h2>${esc(r.year)} 年的阅读足迹</h2>
      <p>统计区间：${esc(r.range.start)} 至 ${esc(r.range.end)}（不含当日零点） · ${esc(daysNote)}</p>
    </section>

    <section class="yr-grid">
      <div class="yr-card yr-main"><div class="yr-label">这一年看了</div><div class="yr-big">${yrNum(s.readComics)}<small>本</small></div><div class="yr-sub">活跃 ${yrNum(s.activeDays)} 天 · 最长连续 ${yrNum(s.longestStreak)} 天</div></div>
      <div class="yr-card yr-main"><div class="yr-label">这一年入库</div><div class="yr-big">${yrNum(s.addedComics)}<small>本</small></div><div class="yr-sub">共 ${yrNum(s.addedPages)} 页</div></div>
      <div class="yr-card yr-main yr-accent"><div class="yr-label">最常看的标签</div><div class="yr-word">${s.topTag ? esc(s.topTag.name) : '—'}</div><div class="yr-sub">${s.topTag ? `出现于 ${yrNum(s.topTag.count)} 本读过的作品` : '暂无标签统计'}</div></div>
      <div class="yr-card yr-main"><div class="yr-label">阅读时长与页数</div><div class="yr-mid">${esc(fmtReadSeconds(s.seconds))} <span class="yr-sep">·</span> ${yrNum(s.pages)} 页</div><div class="yr-sub">${esc(dailyNote)}</div><div class="yr-foot">${esc(totalNote)}</div></div>
    </section>

    <section class="yr-card yr-panel">
      <h3>12 个月分布</h3>
      <div class="yr-months">${monthly.map(m => {
        const hRead = Math.round(((m.readComics || 0) / maxRead) * 100);
        const hAdd = Math.round(((m.addedComics || 0) / maxAdded) * 100);
        return `<div class="yr-month" title="${m.month} 月：读过 ${m.readComics} 本 / 入库 ${m.addedComics} 本 / 活跃 ${m.activeDays} 天">
          <div class="yr-bars"><span class="yr-bar add" style="height:${hAdd}%"></span><span class="yr-bar read" style="height:${hRead}%"></span></div>
          <span class="yr-month-name">${m.month}月</span>
          <span class="yr-month-num">${m.readComics || m.addedComics ? `${m.readComics}/${m.addedComics}` : ''}</span>
        </div>`;
      }).join('')}</div>
      <div class="yr-legend"><span><i class="read"></i>读过本数</span><span><i class="add"></i>入库本数</span></div>
    </section>

    <div class="yr-two">
      <section class="yr-card yr-panel"><h3>常看标签 TOP ${Math.min(10, (r.topTags || []).length)}</h3>
        ${(r.topTags || []).length ? r.topTags.map(t => yrBarHtml(t.name, t.count, maxTag, ' 本')).join('') : '<p class="yr-none">暂无标签记录</p>'}
      </section>
      <section class="yr-card yr-panel"><h3>常看作者 TOP ${Math.min(5, (r.topAuthors || []).length)}</h3>
        ${(r.topAuthors || []).length ? r.topAuthors.map(a => yrBarHtml(a.name, a.count, maxAuthor, ' 本')).join('') : '<p class="yr-none">暂无作者记录</p>'}
      </section>
    </div>

    ${(r.recent || []).length ? `<section class="yr-card yr-panel"><h3>最近读过</h3>
      <div class="yr-items">${r.recent.map(c => `<button type="button" class="yr-item" data-openid="${esc(c.id)}">
        ${c.coverUrl ? `<img src="${esc(c.coverUrl)}" alt="" loading="lazy">` : '<span class="yr-noimg"></span>'}
        <span class="yr-item-text"><b title="${esc(c.title)}">${esc(c.title || '未命名')}</b><small>${esc(yrDate(c.lastRead))}${c.code ? ' · ' + esc(c.code) : ''}</small></span>
      </button>`).join('')}</div></section>` : ''}

    ${((r.reviews || []).length || (r.bookmarks || []).length) ? `<div class="yr-two">
      ${(r.reviews || []).length ? `<section class="yr-card yr-panel"><h3>这一年的书评</h3>
        ${r.reviews.map(v => `<div class="yr-note" data-openid="${esc(v.id)}"><div class="yr-note-head"><b>${esc(v.title || '未命名')}</b><small>${esc(yrDate(v.createdAt))}</small></div><p>${esc(v.text)}</p></div>`).join('')}
      </section>` : ''}
      ${(r.bookmarks || []).length ? `<section class="yr-card yr-panel"><h3>这一年的书签</h3>
        ${r.bookmarks.map(b => `<div class="yr-note" data-openid="${esc(b.comicId)}"><div class="yr-note-head"><b>${esc(b.title || '未命名')}</b><small>${esc(yrDate(b.createdAt))}</small></div><p>第 ${yrNum(b.page ? Number(b.page) + 1 : 1)} 页${b.reason ? ' · ' + esc(b.reason) : ''}</p></div>`).join('')}
      </section>` : ''}
    </div>` : ''}
  </div>`;
}

/** 关于 IceDay → 年度报告：加载指定年份并渲染子页内容。 */
async function loadYearReport(body, presetYear = null) {
  if (!body) return;
  const nowYear = new Date().getFullYear();
  const year = Number.isInteger(presetYear) && presetYear >= YEAR_REPORT_FIRST_YEAR && presetYear <= nowYear
    ? presetYear : nowYear;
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
  body.innerHTML = yrHtml(r);
  body.querySelectorAll('.yr-year').forEach(btn => {
    btn.onclick = () => loadYearReport(body, Number(btn.dataset.year));
  });
  body.querySelectorAll('[data-openid]').forEach(el => {
    el.onclick = () => { if (typeof showRecDetail === 'function') showRecDetail(el.dataset.openid); };
  });
}
