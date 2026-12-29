/* IceDay 后端路由 · year-report.js
 * 年度报告：按自然年（1 月 1 日 00:00 → 次年 1 月 1 日 00:00，本地时区）汇总阅读足迹与当年入库本数。
 * 只读统计，不写任何用户数据；标签/作者口径委托 store.withBundleTags 与 isIgnoredTag。
 * 由 src/api.js 按顺序调度，共享能力统一从 api-shared 取。
 */
'use strict';

const { publicComic, sendJson, store } = require('../api-shared');

const MIN_YEAR = 2000, MAX_YEAR = 2100;
const DAY_MS = 86400000;
const pad2 = n => String(n).padStart(2, '0');

function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function bump(map, name) {
  const k = String(name ?? '').trim();
  if (k) map.set(k, (map.get(k) || 0) + 1);
}
function topOf(map, limit) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}

module.exports = async function handleYearReport(req, res, u) {
  const p = u.pathname;
  const method = req.method.toUpperCase();
  if (p !== '/api/year-report' || method !== 'GET') return false;

  const now = new Date();
  const ask = Number(u.searchParams.get('year'));
  const year = Number.isInteger(ask) && ask >= MIN_YEAR && ask <= MAX_YEAR ? ask : now.getFullYear();
  const start = new Date(year, 0, 1).getTime();
  const end = new Date(year + 1, 0, 1).getTime();
  const inYear = v => {
    const t = Date.parse(String(v || ''));
    return Number.isFinite(t) && t >= start && t < end;
  };

  const monthly = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1, readComics: 0, activeDays: 0,
    addedComics: 0, addedPages: 0, seconds: 0, pages: 0
  }));
  const activeDays = new Set();
  const readIds = new Set();
  const tagCount = new Map(), authorCount = new Map();
  const recent = [], reviews = [];
  let firstRead = null, lastRead = null;
  const userComics = (store.data.user && store.data.user.comics) || {};

  for (const c of store.comics) {
    // 入库本数：按记录的 addedAt 统计，合集壳是虚拟记录不算入库；成员作品各自算真实入库。
    if (!c.isBundle && inYear(c.addedAt)) {
      const m = monthly[new Date(Date.parse(c.addedAt)).getMonth()];
      m.addedComics++;
      m.addedPages += Math.max(0, Number(c.pageCount) || 0);
    }
    const uc = userComics[c.id];
    const lr = uc && uc.lastRead;
    if (!lr || !inYear(lr)) continue;
    const t = Date.parse(lr);
    const day = dayKey(t);
    activeDays.add(day);
    readIds.add(c.id);
    monthly[new Date(t).getMonth()].readComics++;
    if (!firstRead || t < Date.parse(firstRead)) firstRead = lr;
    if (!lastRead || t > Date.parse(lastRead)) lastRead = lr;
    recent.push({ id: c.id, title: c.title, code: c.code || '', lastRead: lr });
    // 合集标签/作者走 store 的实时派生，且按无效标签库 1:1 口径过滤。
    const view = store.withBundleTags(c);
    for (const tag of (view.tags || [])) if (!store.isIgnoredTag('tags', tag)) bump(tagCount, tag);
    for (const a of (view.authors || [])) if (!store.isIgnoredTag('authors', a)) bump(authorCount, a);
    for (const r of (uc.reviews || [])) {
      if (inYear(r.createdAt)) reviews.push({ id: c.id, title: c.title, text: r.text || '', createdAt: r.createdAt });
    }
  }
  for (const day of activeDays) monthly[Number(day.slice(5, 7)) - 1].activeDays++;

  // 书签单独存于 user.bookmarks，按 createdAt 归属年份。
  const bookmarks = (store.bookmarks || []).filter(b => inYear(b.createdAt)).map(b => {
    const c = store.comic(b.comicId);
    return { comicId: b.comicId, title: c ? c.title : '已移除作品', page: b.page, reason: b.reason || '', createdAt: b.createdAt };
  });

  // 阅读时长/页数：优先按日明细归属当年；历史累计值无法拆分，仅作「累计至今」参考。
  const rs = store.readStats || {};
  const daily = rs.daily && typeof rs.daily === 'object' && !Array.isArray(rs.daily) ? rs.daily : {};
  let seconds = 0, pages = 0, dailySince = null;
  for (const [day, v] of Object.entries(daily)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number(day.slice(0, 4)) !== year) continue;
    if (!dailySince || day < dailySince) dailySince = day;
    const s = Math.max(0, Math.floor(Number(v && v.seconds) || 0));
    const pg = Math.max(0, Math.floor(Number(v && v.pages) || 0));
    seconds += s; pages += pg;
    const m = monthly[Number(day.slice(5, 7)) - 1];
    m.seconds += s; m.pages += pg;
  }

  // 最长连续阅读天数（按自然日相邻计算）。
  let longestStreak = 0, streak = 0, prevTs = NaN;
  for (const day of [...activeDays].sort()) {
    const ts = Date.parse(day + 'T00:00:00');
    streak = Number.isFinite(prevTs) && ts - prevTs === DAY_MS ? streak + 1 : 1;
    if (streak > longestStreak) longestStreak = streak;
    prevTs = ts;
  }

  const desc = (a, b) => String(b || '').localeCompare(String(a || ''));
  recent.sort((a, b) => desc(a.lastRead, b.lastRead));
  reviews.sort((a, b) => desc(a.createdAt, b.createdAt));
  bookmarks.sort((a, b) => desc(a.createdAt, b.createdAt));
  const topTags = topOf(tagCount, 10);
  const topAuthors = topOf(authorCount, 5);
  const recentOut = recent.slice(0, 12).map(x => ({ ...x, coverUrl: publicComic(store.comic(x.id) || { id: x.id, lost: true }).coverUrl }));

  return sendJson(res, 200, {
    year,
    range: { start: `${year}-01-01`, end: `${year + 1}-01-01` },
    stats: {
      readComics: readIds.size,
      activeDays: activeDays.size,
      longestStreak,
      firstRead, lastRead,
      seconds, pages, dailySince,
      totalSeconds: Math.max(0, Math.floor(Number(rs.seconds) || 0)),
      totalPages: Math.max(0, Math.floor(Number(rs.pages) || 0)),
      addedComics: monthly.reduce((n, m) => n + m.addedComics, 0),
      addedPages: monthly.reduce((n, m) => n + m.addedPages, 0),
      topTag: topTags[0] || null
    },
    monthly, topTags, topAuthors,
    recent: recentOut,
    bookmarks: bookmarks.slice(0, 12),
    reviews: reviews.slice(0, 12)
  });
};
