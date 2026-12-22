'use strict';

/**
 * 合集成员归属规则的唯一实现。
 *
 * 任何会改动「作品 ↔ 合集」归属的代码都必须调用这里，不在业务模块里手写 inBundleId / duplicateHandled：
 *  - 加入合集（手动创建/编辑、导入合集、自动合集）：attachByIds → 写 inBundleId，同时置 duplicateHandled=true
 *    （合集内视作一部作品：成员不再参与重复判重；解散/移出后该结论也保留）；
 *  - 离开合集（移除分册、编辑去掉成员、解散、删除合集或成员）：detachByIds → 只清指向该合集的 inBundleId，
 *    不抹掉 duplicateHandled。
 * 本模块不依赖 store / failed 等业务模块，可被任意模块引用而不产生循环依赖。
 */

/** 把一部作品挂进合集：返回是否发生改动。
 *  已属于其它合集的作品一律不抢（保持「一部作品只属于一个合集」）；调用方应先校验或先 detach。 */
function attachMember(comic, bundleId) {
  if (!comic || !bundleId) return false;
  if (comic.inBundleId && comic.inBundleId !== bundleId) return false;
  let changed = false;
  if (comic.inBundleId !== bundleId) { comic.inBundleId = bundleId; changed = true; }
  if (comic.duplicateHandled !== true) { comic.duplicateHandled = true; changed = true; }
  return changed;
}

/** 按 id 批量挂进合集：记录不存在时跳过。返回是否有任何作品被改动。 */
function attachByIds(store, ids, bundleId) {
  let changed = false;
  for (const id of (Array.isArray(ids) ? ids : [])) {
    if (attachMember(store.comic(String(id)), bundleId)) changed = true;
  }
  return changed;
}

/** 把一部作品从合集中摘出：只清指向 bundleId 的 inBundleId；bundleId 省略时无条件清。 */
function detachMember(comic, bundleId) {
  if (!comic || comic.inBundleId === undefined) return false;
  if (bundleId && comic.inBundleId !== bundleId) return false;
  delete comic.inBundleId;
  return true;
}

/** 按 id 批量从合集中摘出：不会误清属于别的合集的成员。返回是否有任何作品被改动。 */
function detachByIds(store, ids, bundleId) {
  let changed = false;
  for (const id of (Array.isArray(ids) ? ids : [])) {
    if (detachMember(store.comic(String(id)), bundleId)) changed = true;
  }
  return changed;
}

module.exports = { attachMember, attachByIds, detachMember, detachByIds };
