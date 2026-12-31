/* IceDay 后端路由 · year-report.js
 * 年度报告：按自然年（1 月 1 日 00:00 → 次年 1 月 1 日 00:00，本地时区）汇总 12 页所需统计。
 * 统计年份从 2027 起；第一页按入库（addedAt），其余按阅读片段明细（readStats.log / views）。
 * 只读统计，不写任何用户数据；标签/作者口径委托 store.withBundleTags 与 isIgnoredTag。
 * 由 src/api.js 按顺序调度，共享能力统一从 api-shared 取。
 */
'use strict';

const { publicComic } = require('../services/read-models');
const { sendJson } = require('../util');
const store = require('../store');

const FIRST_REPORT_YEAR = 2027;
const MAX_YEAR = 2100;
const DAY_MS = 86400000;
const pad2 = n => String(n).padStart(2, '0');
const hoursOf = sec => Math.round((Math.max(0, sec) / 3600) * 10) / 10;

function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function localYear(ts) {
  const t = Date.parse(String(ts || ''));
  return Number.isFinite(t) ? new Date(t).getFullYear() : NaN;
}
function bump(map, name, weight = 1) {
  const k = String(name ?? '').trim();
  if (k) map.set(k, (map.get(k) || 0) + weight);
}
function topOf(map, limit) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}
function comicOut(c) {
  if (!c) return null;
  const p = publicComic(c);
  return { id: c.id, title: c.title || '', coverUrl: p.coverUrl || '', isBundle: !!c.isBundle };
}
function fmtDay(ts) {
  const d = new Date(ts);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}
function fmtClock(ts) {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

module.exports = async function handleYearReport(req, res, u) {
  const p = u.pathname;
  const method = req.method.toUpperCase();
  if (p !== '/api/year-report' || method !== 'GET') return false;

  const now = new Date();
  const ask = Number(u.searchParams.get('year'));
  const year = Number.isInteger(ask) && ask >= FIRST_REPORT_YEAR && ask <= MAX_YEAR ? ask : now.getFullYear();
  if (year < FIRST_REPORT_YEAR) return sendJson(res, 400, { error: `年度报告从 ${FIRST_REPORT_YEAR} 年开始统计` });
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
  const addedTagCount = new Map();
  const recent = [], reviews = [];
  let firstRead = null, lastRead = null;

  for (const c of store.comics) {
    // 入库本数：按记录的 addedAt 统计，合集壳是虚拟记录不算入库；成员作品各自算真实入库。
    if (!c.isBundle && inYear(c.addedAt)) {
      const m = monthly[new Date(Date.parse(c.addedAt)).getMonth()];
      m.addedComics++;
      m.addedPages += Math.max(0, Number(c.pageCount) || 0);
      // 第一页「这批入库漫画中出现最多的标签」：只读入库集合自身的 tags，与阅读统计分开。
      for (const tag of (c.tags || [])) if (!store.isIgnoredTag('tags', tag)) bump(addedTagCount, tag);
    }
    // store.load() 已把 user.json 的 comics 映射合并到作品对象上，lastRead/reviews 直接读 c。
    const lr = c.lastRead;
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
    for (const r of (c.reviews || [])) {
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

  /* ==================== 12 页统计（2027 起） ==================== */
  const logs = (Array.isArray(rs.log) ? rs.log : [])
    .filter(x => x && localYear(x.t) === year && Number.isFinite(Date.parse(String(x.t || ''))));
  const views = (Array.isArray(rs.views) ? rs.views : [])
    .filter(x => x && localYear(x.t) === year && x.c);

  // 按阅读时长加权的标签/作者（无效标签 1:1 过滤；≥60 秒门槛防 1 秒曝光当选最爱）。
  const readTagSec = new Map(), readAuthorSec = new Map();
  const comicSec = new Map(), dayComicSec = new Map(), dayBundleSec = new Map();
  let dinnerCount = 0, lateNight = null;
  const dinnerSec = new Map();
  for (const e of logs) {
    const s = Math.max(0, Number(e.s) || 0);
    const c = String(e.c || '').trim();
    const t = Date.parse(e.t);
    const d = new Date(t);
    const hour = d.getHours();
    for (const tag of (Array.isArray(e.tags) ? e.tags : [])) if (!store.isIgnoredTag('tags', tag)) bump(readTagSec, tag, s);
    for (const a of (Array.isArray(e.authors) ? e.authors : [])) if (!store.isIgnoredTag('authors', a)) bump(readAuthorSec, a, s);
    if (!c) continue;
    bump(comicSec, c, s);
    const day = dayKey(t);
    bump(dayComicSec, day + '|' + c, s);
    if (hour >= 0 && hour < 5 && (!lateNight || t > Date.parse(lateNight.t))) lateNight = { t: e.t, c };
    if (hour >= 17 && hour < 20) { dinnerCount++; bump(dinnerSec, c, s); }
    // 第六页合集候选：成员当日的阅读时长合计到所属合集（成员 ≥2 部才算合集整体）。
    const rec = store.comic(c);
    const bid = rec && rec.inBundleId;
    if (bid) {
      const b = store.comic(bid);
      if (b && b.isBundle && (b.bundleIds || []).length >= 2) bump(dayBundleSec, day + '|' + bid, s);
    }
  }
  const rankedReadTags = [...readTagSec.entries()]
    .filter(([, s]) => s >= 60)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'));
  const radar = rankedReadTags.slice(0, 6).map(([name, s]) => ({
    name, seconds: s, hours: hoursOf(s),
    score: rankedReadTags[0] && rankedReadTags[0][1] > 0 ? Math.round((s / rankedReadTags[0][1]) * 100) : 0
  }));
  const favoriteTag = rankedReadTags[0] ? rankedReadTags[0][0] : '';
  const favoriteTagSec = rankedReadTags[0] ? rankedReadTags[0][1] : 0;
  const leastTag = rankedReadTags.length ? rankedReadTags[rankedReadTags.length - 1][0] : '';
  const leastTagSec = rankedReadTags.length ? rankedReadTags[rankedReadTags.length - 1][1] : 0;

  // 第 5 页：最爱标签下阅读时长最长的一部漫画。
  let favTagComic = null;
  if (favoriteTag) {
    const byComic = new Map();
    for (const e of logs) {
      if (!(Array.isArray(e.tags) ? e.tags : []).includes(favoriteTag) || !e.c) continue;
      const c = store.comic(e.c);
      const view = c ? store.withBundleTags(c) : null;
      if (!view || !(view.tags || []).includes(favoriteTag)) continue;
      bump(byComic, e.c, Math.max(0, Number(e.s) || 0));
    }
    const top = [...byComic.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))[0];
    if (top) favTagComic = { ...comicOut(store.comic(top[0])), seconds: top[1], hours: hoursOf(top[1]) };
  }

  // 第 6 页：某一天看某部漫画（或合集）时间最长。
  const pickLongest = (map, resolve) => {
    let best = null;
    for (const [k, sec] of map.entries()) {
      if (!best || sec > best.seconds || (sec === best.seconds && k.localeCompare(best.key, 'zh') < 0)) {
        best = { key: k, seconds: sec };
      }
    }
    return best ? resolve(best) : null;
  };
  const p6 = pickLongest(dayComicSec, ({ key, seconds }) => {
    const [day, cid] = key.split('|');
    const c = store.comic(cid);
    return c ? { day, date: fmtDay(day + 'T12:00:00'), comic: comicOut(c), seconds, hours: hoursOf(seconds) } : null;
  });
  const p6Bundle = pickLongest(dayBundleSec, ({ key, seconds }) => {
    const [day, bid] = key.split('|');
    const b = store.comic(bid);
    return b ? { day, date: fmtDay(day + 'T12:00:00'), comic: comicOut(b), seconds, hours: hoursOf(seconds) } : null;
  });
  const p6Best = (!p6 || (p6Bundle && p6Bundle.seconds > p6.seconds)) ? p6Bundle : p6;

  // 第 7 页：熬夜最晚时间点与当时在看的作品。
  const p7 = lateNight ? {
    at: lateNight.t, date: fmtDay(lateNight.t), clock: fmtClock(lateNight.t),
    comic: comicOut(store.comic(lateNight.c))
  } : null;

  // 第 8 页：晚饭时段（17:00–19:59）次数与看的那部漫画。
  const dinnerTop = [...dinnerSec.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))[0];
  const p8 = {
    range: '17:00–19:59', count: dinnerCount,
    comic: dinnerTop ? comicOut(store.comic(dinnerTop[0])) : null
  };

  // 第 9 页：观看次数最多的作品（按打开阅读器事件统计）。
  const viewCount = new Map();
  for (const v of views) bump(viewCount, String(v.c));
  const viewTop = [...viewCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))[0];
  const p9 = viewTop && store.comic(viewTop[0])
    ? { ...comicOut(store.comic(viewTop[0])), views: viewTop[1] } : null;

  // 第 10 页：阅读时长 Top 4 作品。
  const p10 = [...comicSec.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
    .slice(0, 4)
    .map(([cid, sec]) => {
      const c = store.comic(cid);
      return c ? { ...comicOut(c), seconds: sec, hours: hoursOf(sec) } : null;
    }).filter(Boolean);

  // 第 11 / 12 页：作者维度。
  const authorSecSorted = [...readAuthorSec.entries()]
    .filter(([, s]) => s >= 60)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'));
  const authorAdded = new Map(), authorFav = new Map();
  for (const c of store.comics) {
    if (!c.isBundle && inYear(c.addedAt)) {
      for (const a of (store.withBundleTags(c).authors || [])) if (!store.isIgnoredTag('authors', a)) bump(authorAdded, a);
    }
    if (!c.isBundle && !c.lost && c.favorite) {
      for (const a of (store.withBundleTags(c).authors || [])) if (!store.isIgnoredTag('authors', a)) bump(authorFav, a);
    }
  }
  const topAuthorName = authorSecSorted[0] ? authorSecSorted[0][0] : '';
  const p11 = topAuthorName ? {
    author: topAuthorName,
    addedComics: authorAdded.get(topAuthorName) || 0,
    seconds: authorSecSorted[0][1], hours: hoursOf(authorSecSorted[0][1]),
    favorites: authorFav.get(topAuthorName) || 0
  } : null;
  const p12 = [...authorAdded.entries()]
    .filter(([name, n]) => n >= 2 && (readAuthorSec.get(name) || 0) < 60)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
    .slice(0, 5)
    .map(([name, n]) => ({ name, addedComics: n }));

  // 第 1 页：已使用软件多少年 / 多少天。
  const firstOpenedAt = String(store.data.firstOpenedAt || store.data.createdAt || '');
  const openedMs = Date.parse(firstOpenedAt);
  const usedDays = Number.isFinite(openedMs) ? Math.max(0, Math.floor((Date.now() - openedMs) / DAY_MS)) : 0;
  const p1 = {
    firstOpenedAt,
    usedYears: Number.isFinite(openedMs) ? Math.max(0, now.getFullYear() - new Date(openedMs).getFullYear()) : 0,
    usedDays,
    addedComics: monthly.reduce((n, m) => n + m.addedComics, 0),
    topAddedTag: topOf(addedTagCount, 1)[0] || null
  };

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
    reviews: reviews.slice(0, 12),
    pages: {
      p1,
      p3: { seconds, hours: hoursOf(seconds), topTag: favoriteTag ? { name: favoriteTag, hours: hoursOf(favoriteTagSec) } : null },
      p4: { radar },
      p5: {
        favoriteTag, hours: hoursOf(favoriteTagSec),
        analogy: null, // 类比对象待定，保留位置，暂不换算
        favoriteComic: favTagComic,
        leastTag, leastHours: hoursOf(leastTagSec)
      },
      p6: p6Best,
      p7,
      p8,
      p9,
      p10,
      p11,
      p12
    }
  });
};
