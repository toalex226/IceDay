/* IceDay 后端路由 · comics-actions.js：作品与收藏夹动作（移动/推荐/详情/删除/回收站/书签/清空进度等）。 */
'use strict';

const { bookmarksPayload, bundleCoverSources, publicComic } = require('../services/read-models');
const { bundleMembers, bundleReadingProgress, visibleComics } = require('../services/bundles-service');
const { fileUrl } = require('../services/file-url');
const fs = require('fs');
const { idFrom, isImage, nowISO, sendJson, splitBilingualTitle } = require('../util');
const { isAllowed } = require('../media-roots');
const { listRecycle, purgeIds, recycleIds, restoreIds } = require('../recycle');
const { recommend } = require('../recommend');
const store = require('../store');
const { canRead } = require('../recycle-path');
const { pageGroupsFor } = require('../page-groups');

module.exports = async function handleComicsActions(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();


  if (p === '/api/comics/move' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const col = store.collection(String(body.collectionId || ''));
    if (!col) return sendJson(res, 400, { error: '目标收藏夹不存在' });
    const titles = [], failed = [];
    for (const id of ids) {
      const c = store.comic(id);
      if (!c || !c.favorite || c.lost) { failed.push({ id, title: c?.title || '', error: '作品未收藏或已失联' }); continue; }
      c.collectionId = col.id; titles.push(c.title);
    }
    if (titles.length) store.save();
    return sendJson(res, 200, { moved: titles.length, titles, failed, collectionId: col.id });
  }

  const rec = p.match(/^\/api\/comics\/([^/]+)\/recommendations$/);
  if (rec && method === 'GET') {
    const c = store.comic(decodeURIComponent(rec[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    // 只跟可见作品互相推荐：合集与成员都不该出现在推荐池里，避免点推荐串到合集成员。
    // 池子里的合集也要套上继承来的标签，合集之间才能互相算相似。
    const pool = visibleComics().map(x => store.withBundleTags(x));
    // 合集自身的标签就是各分册标签的并集（withBundleTags 已派生好），直接拿来算相似。
    const ownTags = c.isBundle ? store.withBundleTags(c).tags : undefined;
    let matches = recommend(c, pool, ownTags);
    const limit = Math.max(1, Math.min(200, Number(u.searchParams.get('limit')) || 100));
    // 目标作品一个分类标签都没有（或书库里没人跟它撞标签）时，按用户要求退化为随机推荐，
    // 不再只甩一句「暂无相似」。随机结果仍只取可见作品、排除自身，交给前端按批号继续洗牌。
    const fallback = matches.length === 0;
    if (fallback) {
      const rest = pool.filter(x => x.id !== c.id && !x.lost);
      for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = rest[i]; rest[i] = rest[j]; rest[j] = tmp;
      }
      matches = rest.slice(0, limit).map(comic => ({
        comic, sharedCount: 0, sharedTags: [], similarity: 0
      }));
    }
    return sendJson(res, 200, {
      total: matches.length,
      fallback,
      items: matches.slice(0, limit).map(m => ({
        ...publicComic(m.comic), sharedCount: m.sharedCount, sharedTags: m.sharedTags,
        similarity: Number(m.similarity.toFixed(4)), fallback
      }))
    });
  }

  const detail = p.match(/^\/api\/comics\/([^/]+)$/);
  if (detail && method === 'GET') {
    const c = store.comic(decodeURIComponent(detail[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const out = publicComic(c, true);
    const pg = pageGroupsFor(c);
    if (pg) { out.pageGroups = pg.groups; out.logicalPageCount = pg.logicalCount; }
    // 合集封面是成员封面堆叠：把成员原图也回传，避免放大后每片都糊。
    // 与 publicComic 的 bundleCovers 同序（固定封面在最前，其余成员跳过来源分册补足）；
    // 成员原图直接取 publicComic(m).coverFullUrl：会先纠正被外部删掉/替换的成员封面，并带上封面指纹避免缓存旧图。
    if (c.isBundle && Array.isArray(c.bundleIds)) {
      out.bundleFullCovers = bundleCoverSources(c).map(s => {
        if (s.id === c.id) return out.coverFullUrl || '';
        const m = store.comic(s.id);
        return m && !m.lost && m.cover ? (publicComic(m).coverFullUrl || '') : '';
      }).filter(Boolean);
    }
    // 成员详情里回传所属合集，便于显示「返回合集」；合集详情回传分册清单。
    if (c.inBundleId) {
      const b = store.comic(c.inBundleId);
      if (b) out.bundleInfo = { id: b.id, title: splitBilingualTitle(b.title).title, order: (b.bundleIds || []).indexOf(c.id) + 1, total: (b.bundleIds || []).length };
    }
    if (c.isBundle) {
      out.bundleItems = bundleMembers(c).map((m, i) => ({
        ...publicComic(m), order: i + 1, pages: m.pageCount || 0
      }));
      out.bundleProgress = bundleReadingProgress(c);
    }
    return sendJson(res, 200, out);
  }

  if (detail && method === 'DELETE') {
    const c = store.comic(decodeURIComponent(detail[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const removed = store.removeComic(c.id);
    return sendJson(res, 200, { removed, title: c.title });
  }

  if (p === '/api/comics/batch-delete' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const titles = ids.map(id => store.comic(id)).filter(Boolean).map(c => c.title);
    const removed = store.removeComics(ids);
    return sendJson(res, 200, { removed, titles });
  }

  if (p === '/api/comics/unfavorite' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const titles = [];
    for (const id of ids) {
      const c = store.comic(id);
      if (c && c.favorite) { c.favorite = false; delete c.collectionId; titles.push(c.title); }
    }
    if (titles.length) store.save();
    return sendJson(res, 200, { unfavorited: titles.length, titles });
  }

  if (p === '/api/comics/recycle' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    return sendJson(res, 200, recycleIds(ids));
  }

  if (p === '/api/bookmarks' && method === 'GET') {
    return sendJson(res, 200, { items: bookmarksPayload(true) });
  }
  if (p === '/api/bookmarks' && method === 'POST') {
    const reason = String(body.reason ?? '').trim().slice(0, 500);
    // 带 id 只改原因；否则按「作品 + 页码」新增或覆盖，保证同一页只有一个书签
    if (body.id) {
      const b = store.bookmarks.find(x => x.id === String(body.id));
      if (!b) return sendJson(res, 404, { error: '书签不存在' });
      b.reason = reason; b.updatedAt = nowISO();
      store.save();
      return sendJson(res, 200, { items: bookmarksPayload(true), bookmark: b });
    }
    const comicId = String(body.comicId || ''), page = Number(body.page);
    const c = store.comic(comicId);
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    if (!canRead(c)) return sendJson(res, 400, { error: '失联作品无法添加书签' });
    if (!Number.isInteger(page) || page < 0 || page >= c.pageCount) return sendJson(res, 400, { error: '页码超出范围' });
    let b = store.bookmarks.find(x => x.comicId === comicId && x.page === page);
    if (b) { b.reason = reason; b.updatedAt = nowISO(); }
    else {
      b = { id: idFrom('bookmark:' + comicId + ':' + page), comicId, page, reason, createdAt: nowISO() };
      store.bookmarks.push(b);
    }
    store.save();
    return sendJson(res, 200, { items: bookmarksPayload(true), bookmark: b });
  }
  if (p === '/api/bookmarks' && method === 'DELETE') {
    const id = String(u.searchParams.get('id') || '');
    const before = store.bookmarks.length;
    store.data.bookmarks = store.bookmarks.filter(x => x.id !== id);
    if (store.bookmarks.length !== before) store.save();
    return sendJson(res, 200, { items: bookmarksPayload(true), removed: before - store.bookmarks.length });
  }

  if (p === '/api/recycle' && method === 'GET') {
    return sendJson(res, 200, listRecycle());
  }
  if (p === '/api/recycle/restore' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    return sendJson(res, 200, restoreIds(ids));
  }
  if (p === '/api/recycle/purge' && method === 'POST') {
    const ids = Array.isArray(body.ids) && body.ids.length ? body.ids.map(String) : null;
    return sendJson(res, 200, purgeIds(ids));
  }
  return false;
};
