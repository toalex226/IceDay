/* IceDay 后端路由 · tags.js
 * 收藏夹与标签体系：收藏夹、书架标签、固定标签、无效标签库、标签重命名/建议/清理。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const {
  collectionsPayload,
  nowISO,
  refreshBundleSnapshots,
  sendJson,
  store
} = require('../api-shared');

module.exports = async function handleTags(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();


  if (p === '/api/collections' && method === 'POST') {
    try { store.addCollection(body.name); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return sendJson(res, 200, { collections: collectionsPayload() });
  }
  if (p === '/api/collections/rename' && method === 'POST') {
    try { store.renameCollection(String(body.id || ''), body.name); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return sendJson(res, 200, { collections: collectionsPayload() });
  }
  if (p === '/api/collections' && method === 'DELETE') {
    try { return sendJson(res, 200, { movedBack: store.removeCollection(String(u.searchParams.get('id') || '')), collections: collectionsPayload() }); }
    catch (e) { return sendJson(res, 400, { error: e.message }); }
  }

  if (p === '/api/shelf-tags' && method === 'POST') {
    const t = String(body.tag || '').trim();
    if (!t) return sendJson(res, 400, { error: '标签不能为空' });
    if (store.isIgnoredTag('tags', t)) return sendJson(res, 400, { error: `「${t}」已设为无效标签，不能添加` });
    store.addShelfTag(t);
    return sendJson(res, 200, { shelfTags: store.shelfTags });
  }
  if (p === '/api/shelf-tags' && method === 'DELETE') {
    store.removeShelfTag(String(u.searchParams.get('tag') || ''));
    return sendJson(res, 200, { shelfTags: store.shelfTags });
  }

  // 左栏快捷标签：从详情页长按拖来，记住字段，点击按对应字段筛出所有作品。
  if (p === '/api/pin-tags' && method === 'POST') {
    const tag = String(body.tag || '').trim();
    const field = String(body.field || '').trim();
    if (!tag || !['tags', 'authors', 'characters', 'works'].includes(field)) {
      return sendJson(res, 400, { error: '标签或字段无效' });
    }
    const added = store.addPinTag(tag, field);
    return sendJson(res, 200, { pinTags: store.data.pinTags || [], added });
  }
  if (p === '/api/pin-tags' && method === 'DELETE') {
    store.removePinTag(u.searchParams.get('tag') || '', u.searchParams.get('field') || '');
    return sendJson(res, 200, { pinTags: store.data.pinTags || [] });
  }

  // 无效标签库：加一条（或批量 names）→ 立刻按字段把全库同名字段值清掉，并记住排除，抓取不会写回。
  if (p === '/api/ignored-tags' && method === 'POST') {
    const field = String(body.field || '').trim();
    const LABEL = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
    if (!LABEL[field]) return sendJson(res, 400, { error: '字段类型无效' });
    const names = Array.isArray(body.names) ? body.names : [body.name];
    const clean = [...new Set(names.map(x => String(x || '').trim()).filter(Boolean))];
    if (!clean.length) return sendJson(res, 400, { error: '标签不能为空' });
    // 详情页删标签也能顺手登记无效标签；站点抓回来的值可能比手工输入长，这里放宽上限，
    // 否则「删除并应用」会因为一个长标签整批失败。
    for (const name of clean) {
      if (name.length > 200) return sendJson(res, 400, { error: '标签过长（最多 200 字）' });
    }
    let comics = 0, removed = 0;
    for (const name of clean) {
      const key = name.toLowerCase();
      if (!store.ignoredTags.some(t => t.field === field && t.name.trim().toLowerCase() === key)) {
        store.data.ignoredTags.push({ field, name, createdAt: nowISO() });
      }
      const r = store.purgeIgnoredTag(field, name);
      comics += r.comics; removed += r.removed;
    }
    refreshBundleSnapshots();
    store.save();
    return sendJson(res, 200, { items: store.ignoredTags, comics, removed, field, label: LABEL[field] });
  }

  // 一键改名：把选中的多个标签统一改成 to，并在每部作品内按不区分大小写去重（保留 to 写法）。
  if (p === '/api/tags/rename' && method === 'POST') {
    const field = String(body.field || 'tags').trim();
    const LABEL = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
    if (!LABEL[field]) return sendJson(res, 400, { error: '字段类型无效' });
    const to = String(body.to || '').trim();
    if (!to) return sendJson(res, 400, { error: '目标标签不能为空' });
    if (to.length > 60) return sendJson(res, 400, { error: '标签过长（最多 60 字）' });
    const froms = Array.isArray(body.from) ? body.from : [body.from];
    const clean = [...new Set(froms.map(x => String(x || '').trim()).filter(Boolean))];
    if (!clean.length) return sendJson(res, 400, { error: '请先选择要修改的标签' });
    const r = store.renameTag(field, clean, to);
    // 左栏自建标签只在改「分类标签」时同步；作者/人物/原作不要串到 shelfTags。
    const toKey = to.toLowerCase(),
      fromKeys = new Set(clean.map(x => x.toLowerCase()).filter(k => k !== toKey));
    let shelfChanged = 0;
    if (field === 'tags' && fromKeys.size) {
      const out = [], seen = new Set();
      for (const t of (store.data.shelfTags || [])) {
        const key = String(t).trim().toLowerCase();
        const val = fromKeys.has(key) || key === toKey ? to : String(t).trim();
        if (!seen.has(val.toLowerCase())) { seen.add(val.toLowerCase()); out.push(val); if (val !== t) shelfChanged++; }
      }
      if (store.data.shelfTags.length !== out.length || shelfChanged) store.data.shelfTags = out;
    }
    store.save();
    return sendJson(res, 200, { ...r, shelfChanged, to, field, label: LABEL[field] });
  }

  // 相关标签推荐：按本作其它字段的线索，在全库找相似作品，推荐它们在目标字段上的值。
  if (p === '/api/tags/suggest' && method === 'POST') {
    const field = String(body.field || '').trim();
    const LABEL = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
    if (!LABEL[field]) return sendJson(res, 400, { error: '字段类型无效' });
    const comicId = String(body.comicId || '').trim();
    const c = store.comic(comicId);
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const items = store.suggestTags(c.id, field, Number(body.limit) || 12);
    return sendJson(res, 200, { items, field, label: LABEL[field] });
  }
  if (p === '/api/ignored-tags' && method === 'DELETE') {
    const field = String(u.searchParams.get('field') || '').trim();
    const name = String(u.searchParams.get('name') || '').trim();
    store.releaseIgnoredTag(field, name);
    refreshBundleSnapshots();
    store.save();
    return sendJson(res, 200, { items: store.ignoredTags });
  }
  // 全库重新清理一遍：新增书库、批量抓取之后可以手动跑，清掉后来混进来的无效标签。
  if (p === '/api/ignored-tags/purge' && method === 'POST') {
    const r = store.purgeIgnoredAll();
    refreshBundleSnapshots();
    store.save();
    return sendJson(res, 200, { items: store.ignoredTags, comics: r.comics, removed: r.removed });
  }
  return false;
};
