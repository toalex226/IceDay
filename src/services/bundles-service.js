/* IceDay 后端 · services/bundles-service.js
 * 合集领域服务：成员可见性、阅读进度派生、标签快照、建/改/解散/拖动合并。
 */
'use strict';
const fs = require('fs');
const store = require('../store');
const { splitBilingualTitle, nowISO, idFrom, isImage } = require('../util');
const { restoreFailed } = require('../failed');
const { dropThumb } = require('../thumbs');
const { attachByIds, detachByIds } = require('../bundles');
const { isAllowed } = require('../media-roots'); const { fillBundleAltTitle } = require('../bundle-alt-title');

/* ---------------- 合集（用户手动把多部作品整合成一部） ----------------
 * 合集是一条 isBundle=true 的虚拟作品记录，成员作品原样保留、只在列表里隐藏
 * （inBundleId 指向合集 id）。不移动、不复制、不删任何磁盘文件；解散即恢复。 */
let visibleCache = { rev: -1, list: [] };

function visibleComics() {
  // 合集成员不再单独出现在书库/首页/统计里；合集本身仍然是一「部」作品。
  // 已归入「抓取失败库」的作品也从书库移出，只在左栏失败栏里出现（不然会同时挂在两处）。
  // 已标重复（检视库）的作品同理：只在检视库出现，不再泄漏到书库/首页显示成空卡。
  if (visibleCache.rev !== store.revision) {
    // 已停用书库的作品只在显示层屏蔽：记录、标签、评分全部保留，重新启用即恢复。
    visibleCache = { rev: store.revision, list: store.comics.filter(c =>
      !c.inBundleId && !c.inFailed && !c.inDuplicates && !store.comicInDisabledFolder(c)) };
  }
  return visibleCache.list;
}

/** 作品是否已归入某个合集（成员作品不再单独出现在书库/统计/搜索候选池）。 */
function inAnyBundle(c) { return !!(c && c.inBundleId); }
function bundleMembers(bundle) {
  if (!bundle || !bundle.isBundle || !Array.isArray(bundle.bundleIds)) return [];
  return bundle.bundleIds.map(id => store.comic(id)).filter(Boolean);
}

/** 合集上次阅读位置：从各分册已有的 progress / lastRead 派生（不单存字段，避免成员重排/移出后失真）。
 *  仅 progress > 0 才算真正读过（打开详情或阅读器停在第 1 页只写 lastRead/progress=0，不算已读）；
 *  多册已读时按 lastRead 最新、同时间取顺序靠后；无已读分册则 null。 */
function bundleReadingProgress(bundle) {
  const members = bundleMembers(bundle);
  let best = null;
  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    if (!m || m.lost) continue;
    const page = Math.max(0, Number(m.progress) || 0);
    const lastRead = m.lastRead ? String(m.lastRead) : '';
    if (page <= 0) continue;
    const t = Date.parse(lastRead) || 0;
    if (!best || t > best.t || (t === best.t && i >= best.index)) best = { index: i, t, m, page, lastRead };
  }
  if (!best) return null;
  const m = best.m, total = members.length;
  const pages = Math.max(0, Number(m.pageCount) || 0);
  const page = pages ? Math.min(best.page, pages - 1) : best.page;
  const shownTitle = splitBilingualTitle(m.title || '').title || String(m.title || '');
  let totalPages = 0, beforePages = 0;
  for (let i = 0; i < members.length; i++) {
    const p = Math.max(0, Number(members[i]?.pageCount) || 0);
    totalPages += p;
    if (i < best.index) beforePages += p;
  }
  const percent = totalPages > 0
    ? Math.min(100, Math.max(1, Math.round(((beforePages + page + 1) / totalPages) * 100)))
    : Math.min(100, Math.max(1, Math.round(((best.index + 1) / total) * 100)));
  return {
    index: best.index, order: best.index + 1, total,
    memberId: m.id, title: shownTitle, page, pages, percent,
    lastRead: best.lastRead || null
  };
}

/** 把成员标签并集写进合集记录做快照。展示/搜索/筛选仍以 store.withBundleTags 的实时派生为准。 */
function snapshotBundleMeta(bundle) {
  const u = store.withBundleTags(bundle);
  for (const k of ['tags', 'authors', 'characters', 'works']) bundle[k] = u[k];
  fillBundleAltTitle(bundle, id => store.comic(id)); // 副名字为空时按成员顺序取另一语言名字
}

/** 无效标签库变动会改到成员字段，顺手把磁盘里的合集标签快照也同步一遍。 */
function refreshBundleSnapshots() {
  for (const c of store.comics) if (c.isBundle) snapshotBundleMeta(c);
}

/** 建/改合集时把其中的抓取失败件移出失败库（只是虚拟分类，文件一动不动）。
 *  理由：合集本身就是「这一部作品的多个版本」，标签从成员并集继承，
 *  成员不必各自再抓一份完整元数据；留在失败库里反而会让同一份作品同时挂在两处。 */
function releaseFailedMembers(ids) {
  const failedIds = (ids || []).filter(id => { const c = store.comic(id); return c && c.inFailed; });
  if (!failedIds.length) return 0;
  try { return restoreFailed(failedIds).restored.length; }
  catch (e) { console.error('合集成员移出失败库失败', e.message); return 0; }
}

function validateBundleIds(ids, exceptId = '', releasingBundleId = '') {
  const clean = (Array.isArray(ids) ? ids : []).map(String);
  if (clean.length < 2) throw new Error('合集至少需要 2 部作品');
  if (clean.length > 100) throw new Error('一个合集最多 100 部作品');
  if (new Set(clean).size !== clean.length) throw new Error('同一部作品不能重复加入合集');
  for (const id of clean) {
    const c = store.comic(id);
    if (!c) throw new Error('作品不存在：' + id);
    if (c.lost) throw new Error('失联作品不能加入合集：' + c.title);
    // 抓取失败库里的作品允许直接建合集：合集代表「这一部作品」，标签/作者/登场人物/作品
    // 都从成员并集继承，成员不必各自再抓一份完整元数据；加入时会把它们移出失败库（见 releaseFailedMembers）。
    if (c.inDuplicates) throw new Error('检视库里的重复作品不能加入合集：' + c.title);
    if (c.isBundle) throw new Error('合集不能再套合集');
    // releasingBundleId：拖动合并时源合集即将解散，其成员可被并入目标合集/新合集。
    if (c.inBundleId && c.inBundleId !== exceptId && c.inBundleId !== releasingBundleId) {
      throw new Error('「' + c.title + '」已在其他合集里，请先解散原合集');
    }
  }
  // 同一个磁盘目录可能因为「扫描 + 压缩包导入」留下多条记录。加入合集时一并纳入，
  // 否则正主进了合集、影子还留在书库和最近添加里，看起来就像「移进合集却还在显示」。
  const paths = new Set(clean.map(id => String(store.comic(id)?.path || '').toLowerCase()).filter(Boolean));
  for (const c of store.comics) {
    if (c.lost || c.isBundle || c.inDuplicates || clean.includes(c.id)) continue;
    if (c.inBundleId && c.inBundleId !== exceptId && c.inBundleId !== releasingBundleId) continue;
    if (paths.has(String(c.path || '').toLowerCase())) clean.push(c.id);
  }
  if (clean.length > 100) throw new Error('一个合集最多 100 部作品（含同一目录的重复记录）');
  return clean;
}

/** 合集位置锚点：按 sortComics 默认口径（addedAt 降序）取参与作品中在书库最靠前的一部；
 *  平手时取 ids 中先出现者，保证「最靠前那部」与书库实际排序一致。 */
function bundleAnchorId(ids, preferred = '') {
  const want = String(preferred || '').trim();
  if (want && want !== 'auto' && ids.includes(want)) return want;
  let best = ids[0], bestAt = String(store.comic(best)?.addedAt ?? '');
  for (const id of ids.slice(1)) {
    const at = String(store.comic(id)?.addedAt ?? '');
    if (at.localeCompare(bestAt) > 0) { best = id; bestAt = at; }
  }
  return best;
}

/** 建合集：传 anchorId（'auto' 或合法成员 id）时，合集占该锚点在书库的位置并由它决定默认标题/封面；
 *  成员顺序始终按传入 ids（不因锚点重排）；不传锚点则维持「新建时间 + ids 顺序」（供自动分类等旧入口）。 */
function createBundle(body) {
  const ids = validateBundleIds(body.ids);
  // 成员顺序严格按传入 ids（合集编辑器里调好的顺序不能被锚点覆盖）；锚点只决定位置/默认标题/封面。
  const anchorId = body.anchorId ? bundleAnchorId(ids, body.anchorId) : '';
  const anchor = store.comic(anchorId || ids[0]);
  const customTitle = String(body.title || '').trim();
  const title = customTitle || (anchor.title || '未命名合集') + '（合集）';
  if (title.length > 120) throw new Error('合集名称不能超过 120 个字符');
  const bundle = {
    id: idFrom('bundle:' + nowISO() + ':' + Math.random()),
    title, isBundle: true, bundleIds: ids,
    // 封面沿用锚点的缓存键：/thumb?id=<合集id> 由前端堆叠渲染，这里不单独存图。
    cover: anchor.cover || '', pageCount: ids.reduce((n, id) => n + (store.comic(id)?.pageCount || 0), 0),
    addedAt: (anchorId && anchor.addedAt) ? String(anchor.addedAt) : nowISO(), metaSource: 'bundle', favorite: false, tags: [], authors: [], characters: [], works: []
  };
  store.data.comics.push(bundle);
  // 合集内的作品视作一部作品：成员标记为已处理，不再参与重复判重（解散后也保留该结论）。
  attachByIds(store, ids, bundle.id);
  snapshotBundleMeta(bundle); // 标签/作者/登场人物/作品 = 成员并集
  const released = releaseFailedMembers(ids);
  store.save();
  return { bundle, released };
}

function editBundle(bundle, body) {
  const ids = validateBundleIds(body.ids, bundle.id);
  const title = String(body.title || '').trim();
  if (!title) throw new Error('合集名称不能为空');
  if (title.length > 120) throw new Error('合集名称不能超过 120 个字符');
  const oldIds = [...(bundle.bundleIds || [])];
  detachByIds(store, oldIds, bundle.id);
  bundle.bundleIds = ids;
  bundle.title = title;
  const first = store.comic(ids[0]);
  // 手动固定的合集封面（阅读页「设为合集封面」）：来源分册仍在合集且文件有效时保留；
  // 来源分册被移出或文件失效时清掉固定标记，退回第一话封面。
  const oldBundleCover = bundle.cover;
  const pinOk = bundle.coverPinnedBy && ids.includes(bundle.coverPinnedBy) && bundle.cover
    && fs.existsSync(bundle.cover) && isImage(bundle.cover) && isAllowed(bundle.cover);
  if (!pinOk) {
    delete bundle.coverPinnedBy;
    bundle.cover = first?.cover || '';
  }
  if (bundle.cover !== oldBundleCover) dropThumb(bundle.id);
  bundle.pageCount = ids.reduce((n, id) => n + (store.comic(id)?.pageCount || 0), 0);
  // 加入合集的成员同样视为已处理（不再被重复检测反复列出）。
  attachByIds(store, ids, bundle.id);
  snapshotBundleMeta(bundle); // 成员变动后同步标签并集
  const released = releaseFailedMembers(ids);
  store.save();
  return { bundle, released };
}

function dissolveBundle(bundle) {
  const ids = [...(bundle.bundleIds || [])];
  detachByIds(store, ids, bundle.id);
  store.removeComic(bundle.id);
  // removeComic 会 save 一次，这里成员标记在其之前已改好，落盘即生效。
  return ids.length;
}

/** 长按拖动合并：把 source 拖到 target 上松手（一次请求完成，只改归属与合集记录，不动作品/文件）。
 *  成员顺序统一遵循「被拖动的那块叠在上面，排在前面」；书库位置统一落在拖动目标（被叠上去的那张卡）处：
 *  普通→普通：新建合集 [被拖作品, 目标作品]，标题/副标题取被拖作品，书库位置取目标作品 addedAt；
 *  普通→合集：[被拖作品, ...目标合集成员]，目标合集标题与 addedAt 不变；
 *  合集→普通：新建合集 [...被拖合集成员, 目标作品]，标题沿用被拖合集原名，书库位置取目标作品 addedAt；
 *  合集→合集：[...被拖合集成员, ...目标合集成员]，目标标题不变，源合集壳解散。 */
function mergeByDrop(sourceId, targetId) {
  const sid = String(sourceId || '').trim();
  const tid = String(targetId || '').trim();
  if (!sid || !tid) throw new Error('缺少要合并的作品');
  if (sid === tid) throw new Error('不能把作品拖到它自己上面');
  const src = store.comic(sid);
  const dst = store.comic(tid);
  if (!src) throw new Error('被拖动的作品不存在');
  if (!dst) throw new Error('目标作品不存在');
  if (src.lost) throw new Error('失联作品不能加入合集：' + src.title);
  if (dst.lost) throw new Error('目标作品不能是失联作品：' + dst.title);
  if (src.inDuplicates) throw new Error('检视库里的重复作品不能加入合集：' + src.title);
  if (dst.inDuplicates) throw new Error('检视库里的重复作品不能加入合集：' + dst.title);
  const srcIsBundle = !!src.isBundle;
  const dstIsBundle = !!dst.isBundle;
  const srcShown = splitBilingualTitle(src.title || '').title || String(src.title || '');
  const dstShown = splitBilingualTitle(dst.title || '').title || String(dst.title || '');
  if (srcIsBundle && dst.inBundleId === src.id) throw new Error('目标作品已在这个合集里');
  if (!srcIsBundle && dstIsBundle && src.inBundleId === dst.id) throw new Error('「' + srcShown + '」已在这个合集里');

  // 先算好合并后的有序成员与标题，所有校验（成员合法性/容量/重复/标题长度）都在改数据之前完成。
  // 命名规则：新建合集取被拖动的作品/合集标题；并入已有合集沿用目标合集标题，不改名。
  let ids;
  let title;
  let altTitleFrom = null;
  let anchorForCreate = '';
  if (srcIsBundle && dstIsBundle) {
    // 合集→合集：被拖合集成员整体排在目标合集前面，目标标题不变。
    ids = validateBundleIds([...(src.bundleIds || []), ...(dst.bundleIds || [])], dst.id, src.id);
    title = String(dst.title || '').trim() || dstShown || '未命名合集';
  } else if (srcIsBundle) {
    // 合集→普通：被拖合集成员在前、目标作品排在后面；沿用被拖合集原标题（含双语副标题），不因落点改名。
    ids = validateBundleIds([...(src.bundleIds || []), tid], '', src.id);
    title = String(src.title || '').trim() || srcShown || '未命名合集';
    altTitleFrom = src;
    anchorForCreate = tid; // 书库位置落在被拖到的目标作品处（不再 nowISO 跳到最前）
  } else if (dstIsBundle) {
    // 普通→合集：被拖作品叠到目标合集最前，目标合集标题与 addedAt 不变。
    ids = validateBundleIds([sid, ...(dst.bundleIds || [])], dst.id);
    title = String(dst.title || '').trim() || dstShown || '未命名合集';
  } else {
    // 普通→普通：被拖作品在首位，合集标题/副标题取被拖动的作品；书库位置落在目标（被叠上去）的作品处。
    ids = validateBundleIds([sid, tid]);
    anchorForCreate = tid;
    title = String(src.title || '').trim() || srcShown || '未命名合集';
    altTitleFrom = src;
  }
  if (!title) throw new Error('合集名称不能为空');
  if (title.length > 120) throw new Error('合集名称不能超过 120 个字符');
  const srcMemberCount = srcIsBundle ? (src.bundleIds || []).length : 0;

  // 全部校验通过才开始执行：源是合集时先解散（只清成员 inBundleId 与删合集壳），再进目标/新合集。
  if (srcIsBundle) dissolveBundle(src);
  let bundle;
  let released = 0;
  if (dstIsBundle) {
    const out = editBundle(dst, { ids, title });
    bundle = out.bundle; released = out.released || 0;
  } else {
    const out = createBundle({ ids, title, anchorId: anchorForCreate });
    bundle = out.bundle; released = out.released || 0;
    // 新合集标题取自约定来源；若该来源另有显式双语副标题，一并带上，展示与成员一致。
    if (altTitleFrom && altTitleFrom.altTitle && !bundle.altTitle) { bundle.altTitle = altTitleFrom.altTitle; store.save(); }
  }
  let message;
  if (srcIsBundle && dstIsBundle) message = `已把合集「${srcShown}」的 ${srcMemberCount} 部作品叠到「${dstShown}」前面`;
  else if (srcIsBundle) message = `已把合集「${srcShown}」的 ${srcMemberCount} 部作品叠到「${dstShown}」上面，并组成新合集`;
  else if (dstIsBundle) message = `已把「${srcShown}」叠到合集「${dstShown}」最前`;
  else message = `已把「${srcShown}」叠到「${dstShown}」上面，合并为合集`;
  if (released) message += `，其中 ${released} 部已移出抓取失败库`;
  return { bundle, message };
}

module.exports = { visibleCache, visibleComics, bundleMembers, bundleReadingProgress, snapshotBundleMeta, refreshBundleSnapshots, releaseFailedMembers, validateBundleIds, bundleAnchorId, createBundle, editBundle, dissolveBundle, mergeByDrop, inAnyBundle };
