/* IceDay 后端路由 · stats.js
 * 「关于 IceDay → 统计数据」：只读展示个人中心历史数据与书库常用统计。
 * 与个人中心 /api/profile 复用同一 stats 口径；书库可见池委托 visibleComics()，
 * 标签/作者按 store.withBundleTags 派生并走无效标签 1:1 过滤，不另写规则。
 */
'use strict';

const { sendJson } = require('../util');
const store = require('../store');
const { visibleComics } = require('../services/bundles-service');

function topOf(map, limit) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}

module.exports = async function handleStats(req, res, u) {
  const p = u.pathname;
  const method = req.method.toUpperCase();
  if (p !== '/api/stats' || method !== 'GET') return false;

  const all = visibleComics().filter(c => !c.lost);
  const reviews = [];
  for (const c of store.comics) for (const r of c.reviews || []) reviews.push(r);
  const rs = store.readStats || {};
  const tagCount = new Map(), authorCount = new Map();
  let totalPages = 0, bundles = 0, addedComics = 0;
  for (const c of all) {
    if (c.isBundle) bundles++;
    else addedComics++;
    totalPages += Math.max(0, Number(c.pageCount) || 0);
    const view = store.withBundleTags(c);
    for (const tag of (view.tags || [])) if (!store.isIgnoredTag('tags', tag)) tagCount.set(tag, (tagCount.get(tag) || 0) + 1);
    for (const a of (view.authors || [])) if (!store.isIgnoredTag('authors', a)) authorCount.set(a, (authorCount.get(a) || 0) + 1);
  }
  const topTags = topOf(tagCount, 10);
  const topAuthors = topOf(authorCount, 10);

  return sendJson(res, 200, {
    personal: {
      comics: all.length,
      addedComics,
      bundles,
      reviews: reviews.length,
      favorites: all.filter(c => c.favorite).length,
      readStats: {
        seconds: Math.max(0, Math.floor(Number(rs.seconds) || 0)),
        pages: Math.max(0, Math.floor(Number(rs.pages) || 0))
      },
      firstOpenedAt: String(store.data.firstOpenedAt || store.data.createdAt || '')
    },
    library: {
      totalComics: all.length,
      totalPages,
      bundles,
      topTag: topTags[0] || null,
      topTags,
      topAuthors
    }
  });
};
