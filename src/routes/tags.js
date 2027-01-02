/* IceDay 后端路由 · tags.js
 * 收藏夹与标签体系：收藏夹、书架标签、固定标签、无效标签库、标签重命名/建议/清理。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const { ignoredKey, tagKey } = require('../tag-normalize');
const { collectionsPayload } = require('../services/read-models');
const { nowISO, sendJson } = require('../util');
const { refreshBundleSnapshots } = require('../services/bundles-service');
const store = require('../store');
const tagBackup = require('../tag-backup');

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
  if (p === '/api/collections/reorder' && method === 'POST') {
    if (!store.setCollectionOrder(body && body.ids)) return sendJson(res, 400, { error: '收藏夹顺序无效（与当前收藏夹不一致），请刷新后重试' });
    return sendJson(res, 200, { collections: collectionsPayload() });
  }
  if (p === '/api/collections' && method === 'DELETE') {
    try { return sendJson(res, 200, { movedBack: store.removeCollection(String(u.searchParams.get('id') || '')), collections: collectionsPayload() }); }
    catch (e) { return sendJson(res, 400, { error: e.message }); }
  }
  if (p === '/api/shelf-tags' && method === 'POST') {
    let t = String(body.tag || '').trim();
    if (!t) return sendJson(res, 400, { error: '标签不能为空' });
    t = store.resolveAlias('tags', t);
    if (store.isIgnoredTag('tags', t)) {
      const hit = store.findIgnoredTag('tags', t);
      return sendJson(res, 400, { error: `「${t}」已设为无效标签${hit && hit.name !== t ? `（命中无效标签库中的「${hit.name}」）` : ''}，不能添加` });
    }
    store.addShelfTag(t);
    return sendJson(res, 200, { shelfTags: store.shelfTags });
  }
  if (p === '/api/shelf-tags' && method === 'DELETE') {
    store.removeShelfTag(String(u.searchParams.get('tag') || ''));
    return sendJson(res, 200, { shelfTags: store.shelfTags });
  }
  // 左栏「我的标签」拖动排序：保存芯片键顺序，新增/删除的标签在渲染时自然补到末尾或忽略。
  if (p === '/api/tag-order' && method === 'POST') {
    if (!store.setTagOrder(body.order)) return sendJson(res, 400, { error: '标签顺序无效' });
    return sendJson(res, 200, { tagOrder: store.data.tagOrder || [] });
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
    tagBackup.backupBeforeTagDelete({ action: 'ignored-add', detail: `${LABEL[field]}：${clean.join('、')}` });
    let comics = 0, removed = 0;
    for (const name of clean) {
      const key = ignoredKey(name);
      if (!store.ignoredTags.some(t => t.field === field && ignoredKey(t.name) === key)) {
        store.data.ignoredTags.push({ field, name, createdAt: nowISO() });
      }
      const r = store.purgeIgnoredTag(field, name);
      comics += r.comics; removed += r.removed;
    }
    refreshBundleSnapshots();
    store.save();
    return sendJson(res, 200, { items: store.ignoredTags, comics, removed, field, label: LABEL[field] });
  }
  // 一键改名：把选中的多个标签统一改成 to（按规范化 key 匹配、去重，改标签时自动登记别名）。
  if (p === '/api/tags/rename' && method === 'POST') {
    const field = String(body.field || 'tags').trim();
    const LABEL = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
    if (!LABEL[field]) return sendJson(res, 400, { error: '字段类型无效' });
    const to = String(body.to || '').trim();
    if (!to) return sendJson(res, 400, { error: '目标标签不能为空' });
    if (to.length > 60) return sendJson(res, 400, { error: '标签过长（最多 60 字）' });
    if (store.isIgnoredTag(field, to)) {
      const hit = store.findIgnoredTag(field, to);
      return sendJson(res, 400, { error: `「${to}」已设为无效标签${hit && hit.name !== to ? `（命中无效标签库中的「${hit.name}」）` : ''}，不能改名为它` });
    }
    const froms = Array.isArray(body.from) ? body.from : [body.from];
    const clean = [...new Set(froms.map(x => String(x || '').trim()).filter(Boolean))];
    if (!clean.length) return sendJson(res, 400, { error: '请先选择要修改的标签' });
    tagBackup.backupBeforeTagDelete({ action: 'tag-rename', detail: `${LABEL[field]}：${clean.join('、')} → ${to}` });
    const r = store.mergeTags(field, clean, to);
    refreshBundleSnapshots();
    store.save();
    return sendJson(res, 200, { ...r, to: r.to || to, field, label: LABEL[field] });
  }

  // 相似标签库：疑似重复分组（同 key 多种写法 / 编辑距离 / 包含关系）+ 当前字段的别名清单。
  // 传 seed（主标签名）时只返回该标签的相似候选，供「合并标签」页右侧多选（合并页不传 seed 的旧分组已停用，接口保留）。
  if (p === '/api/tags/similar' && method === 'POST') {
    const field = String(body.field || 'tags').trim();
    const LABEL = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
    if (!LABEL[field]) return sendJson(res, 400, { error: '字段类型无效' });
    const seed = String(body.seed || '').trim();
    if (seed) {
      const items = store.similarTagsTo(field, seed);
      return sendJson(res, 200, { field, label: LABEL[field], seed, items });
    }
    const res1 = store.similarTagGroups(field);
    return sendJson(res, 200, {
      ...res1, field, label: LABEL[field],
      aliases: store.tagAliases.filter(a => a.field === field),
      equivalents: store.equivalentTags.filter(a => a.field === field)
    });
  }

  // 合并标签：把 from 合并到 to（人工确认后调用），同时写入别名并统一全库写法。
  if (p === '/api/tags/merge' && method === 'POST') {
    const field = String(body.field || 'tags').trim();
    const LABEL = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
    if (!LABEL[field]) return sendJson(res, 400, { error: '字段类型无效' });
    if (field === 'authors') {
      return sendJson(res, 400, { error: '作者标签不支持合并：社团名与作者名是彼此独立的作者标签，请分开维护' });
    }
    const to = String(body.to || '').trim();
    if (!to) return sendJson(res, 400, { error: '统一后的标签名不能为空' });
    if (to.length > 60) return sendJson(res, 400, { error: '标签过长（最多 60 字）' });
    if (store.isIgnoredTag(field, to)) {
      const hit = store.findIgnoredTag(field, to);
      return sendJson(res, 400, { error: `「${to}」已设为无效标签${hit && hit.name !== to ? `（命中无效标签库中的「${hit.name}」）` : ''}，不能作为合并目标` });
    }
    const froms = Array.isArray(body.from) ? body.from : [body.from];
    const clean = [...new Set(froms.map(x => String(x || '').trim()).filter(Boolean))];
    if (!clean.length) return sendJson(res, 400, { error: '请先选择要合并的标签' });
    tagBackup.backupBeforeTagDelete({ action: 'tag-merge', detail: `${LABEL[field]}：${clean.join('、')} → ${to}` });
    const r = store.mergeTags(field, clean, to);
    refreshBundleSnapshots();
    store.save();
    return sendJson(res, 200, { ...r, to: r.to || to, field, label: LABEL[field] });
  }

  // 解除已合并的别名：之后抓取带回旧写法不再自动转换（已合并的作品数据不会回退）。
  if (p === '/api/tags/aliases' && method === 'DELETE') {
    const field = String(u.searchParams.get('field') || '').trim();
    const alias = String(u.searchParams.get('alias') || '').trim();
    const removed = store.removeTagAlias(field, alias);
    if (removed) store.save();
    return sendJson(res, 200, { removed, items: store.tagAliases });
  }

  // 解除等效标签（历史搜索等同关系）：只删除等效关系，不改写作品作者标签。
  if (p === '/api/tags/equivalents' && method === 'DELETE') {
    const field = String(u.searchParams.get('field') || '').trim();
    const name = String(u.searchParams.get('name') || '').trim();
    const removed = store.removeEquivalentGroup(field, name);
    if (removed) store.save();
    return sendJson(res, 200, { removed, items: store.equivalentTags });
  }

  /* 搜索框标签推荐（在搜索框里打出 + 或 / 输入标签时展示）：
   * 常看优先 —— 读 store.readStats.log 按标签累计阅读秒数（与年度报告同一时间加权口径，
   * 无效标签 1:1 过滤，别名解析后按 tagKey 归并回 facets 的规范展示名）；
   * 其余按书库常用（facets.tags 已按作品数降序，已排除无效标签/失联/停用书库，合集按继承标签计）。
   * 只返回当前 facets 里仍存在的标签，保证点选后一定能搜到结果；纯只读，不写任何数据。 */
  if (p === '/api/tags/recommend' && method === 'GET') {
    const rawLimit = Number(u.searchParams.get('limit'));
    const limit = Math.max(1, Math.min(30, Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 20));
    const secByKey = new Map();
    const log = Array.isArray(store.readStats.log) ? store.readStats.log : [];
    for (const e of log) {
      const s = Math.max(0, Number(e && e.s) || 0);
      if (!s) continue;
      for (const raw of (Array.isArray(e.tags) ? e.tags : [])) {
        const name = String(raw ?? '').trim();
        if (!name || store.isIgnoredTag('tags', name)) continue;
        const resolved = store.resolveAlias('tags', name) || name;
        const key = tagKey(resolved) || resolved.toLowerCase();
        secByKey.set(key, (secByKey.get(key) || 0) + s);
      }
    }
    const ranked = (store.facets().tags || []).map(t => {
      const key = t.key || tagKey(t.name) || String(t.name || '').toLowerCase();
      return { name: t.name, count: Number(t.count) || 0, readSeconds: secByKey.get(key) || 0 };
    }).filter(t => t.name);
    ranked.sort((a, b) => (b.readSeconds - a.readSeconds) || (b.count - a.count)
      || String(a.name).localeCompare(String(b.name), 'zh'));
    return sendJson(res, 200, { items: ranked.slice(0, limit) });
  }

  // 相关标签推荐：传了 q 时按当前输入搜索书库已有标签（避免自创/重复写法）；
  // 没传 q 时保持原逻辑：按本作其它字段的线索，在全库找相似作品并推荐其目标字段值。
  if (p === '/api/tags/suggest' && method === 'POST') {
    const field = String(body.field || '').trim();
    const LABEL = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
    if (!LABEL[field]) return sendJson(res, 400, { error: '字段类型无效' });
    const comicId = String(body.comicId || '').trim();
    const c = store.comic(comicId);
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const q = String(body.q ?? '').trim();
    const limit = Number(body.limit) || 12;
    if (q) {
      const items = store.searchExistingTags(c.id, field, q, limit);
      return sendJson(res, 200, { items, field, label: LABEL[field], query: q, mode: 'query' });
    }
    const items = store.suggestTags(c.id, field, limit);
    return sendJson(res, 200, { items, field, label: LABEL[field], mode: 'related' });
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
    tagBackup.backupBeforeTagDelete({ action: 'ignored-purge', detail: '全库按无效标签库重新清理' });
    const r = store.purgeIgnoredAll();
    refreshBundleSnapshots();
    store.save();
    return sendJson(res, 200, { items: store.ignoredTags, comics: r.comics, removed: r.removed });
  }
  return false;
};
