'use strict';

/**
 * 自动合集：把「大文件夹下多个含图小文件夹」的扫描结果同步成真正的合集记录。
 *
 * 规则：
 *  - 扫描器 scanRoot 负责识别容器并返回 bundles[]（小文件夹已各自成为普通作品 entry）；
 *  - 这里负责创建/更新一条 isBundle=true 的合集记录：标题取大文件夹解析后的名字，
 *    成员按扫描自然顺序排列，成员 inBundleId 指向合集（因此不会在书库单独显示）；
 *  - 幂等：同一容器重复刷新不会重复建合集；新加小文件夹会补进合集，删掉的小文件夹会移出；
 *  - 旧版把大文件夹当成单部作品的记录（path 等于容器路径）会原地迁成合集，保留其收藏/评分等数据；
 *  - 用户手动改过合集名时保留自定义名字，不强制改回文件夹名。
 */

const fs = require('fs');
const { nowISO, idFrom } = require('./util');
const { clearFailedFlag } = require('./failed');
const { attachByIds, detachByIds } = require('./bundles'); const { fillBundleAltTitle, syncBundleAltTitles } = require('./bundle-alt-title');

function normPathKey(p) {
  return String(p || '').replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
}

function snapshotBundleMeta(store, bundle) {
  const merged = store.withBundleTags(bundle);
  for (const k of ['tags', 'authors', 'characters', 'works']) bundle[k] = merged[k];
  fillBundleAltTitle(bundle, id => store.comic(id)); // 文件夹名没给副标题时，按成员顺序补另一语言名字
}

function sameArray(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

/**
 * 同步所有扫描到的合集容器。
 * @param {object} store
 * @param {Array<{key:string,containerPath:string,folderName:string,title:string,entryIds:string[]}>} descriptors
 * @returns {{created:number,updated:number,migrated:number,skipped:number,dissolved:number,changed:boolean,names:string[]}}
 */
function syncAutoBundles(store, descriptors) {
  const res = { created: 0, updated: 0, migrated: 0, skipped: 0, dissolved: 0, changed: false, names: [] };
  if (syncBundleAltTitles(store)) res.changed = true; // 刷新/导入兜底：全库缺副名字的合集顺手补齐
  if (!Array.isArray(descriptors) || !descriptors.length) return res;

  for (const d of descriptors) {
    if (!d) continue;
    const key = normPathKey(d.key || d.containerPath);
    const title = String(d.title || d.folderName || '').trim().slice(0, 120);
    const altTitle = String(d.altTitle || '').trim().slice(0, 120);
    if (!key || !title) { res.skipped++; continue; }

    const raw = [];
    const seenRaw = new Set();
    for (const id of (Array.isArray(d.entryIds) ? d.entryIds : [])) {
      const c = store.comic(id);
      if (!c || c.isBundle || c.lost || c.inDuplicates || seenRaw.has(c.id)) continue;
      seenRaw.add(c.id);
      raw.push(c);
    }

    // 先找已存在的自动合集；再找旧版当单部作品扫进来的容器记录（原地迁移）。
    let bundle = store.comics.find(c => c.isBundle && normPathKey(c.autoBundleSource) === key) || null;
    let legacy = null;
    if (!bundle) {
      legacy = store.comics.find(c => !c.isBundle && c.path && normPathKey(c.path) === key) || null;
    }

    const ownerId = bundle ? bundle.id : '';
    // 已有归属且既不是当前合集也不是待迁移旧记录的成员，不编入本次自动合集（既有行为，仅整理为具名谓词）。
    const belongsToOtherBundle = c => Boolean(c.inBundleId)
      && c.inBundleId !== ownerId
      && !(legacy && c.inBundleId === legacy.id);
    const candidates = raw.filter(c => !belongsToOtherBundle(c));
    if (candidates.length < 2) { res.skipped++; continue; }

    const candMap = new Map(candidates.map(c => [c.id, c]));

    if (legacy) {
      // 旧记录原地变合集：保留 id/收藏/评分/书评/阅读记录等用户数据，清掉普通作品专属字段。
      bundle = legacy;
      delete bundle.path; delete bundle.folderPath; delete bundle.folderName;
      delete bundle.chapters;
      bundle.isBundle = true;
      bundle.bundleIds = candidates.map(c => c.id);
      bundle.autoBundleSource = key;
      bundle.autoBundleTitle = title;
      bundle.title = title;
      if (altTitle) bundle.altTitle = altTitle; else delete bundle.altTitle;
      bundle.metaSource = 'bundle';
      bundle.cover = candidates[0].cover || '';
      bundle.pageCount = candidates.reduce((n, c) => n + (Number(c.pageCount) || 0), 0);
      attachByIds(store, candidates.map(c => c.id), bundle.id);
      for (const c of candidates) clearFailedFlag(c);
      snapshotBundleMeta(store, bundle);
      res.migrated++;
      res.changed = true;
      res.names.push(title);
      continue;
    }

    if (!bundle) {
      const id = idFrom('autobundle:' + key);
      const newBundle = {
        id: store.comic(id) ? idFrom('autobundle:' + key + ':' + nowISO() + ':' + Math.random()) : id,
        title, isBundle: true, bundleIds: candidates.map(c => c.id),
        autoBundleSource: key, autoBundleTitle: title,
        ...(altTitle ? { altTitle } : {}),
        cover: candidates[0].cover || '',
        pageCount: candidates.reduce((n, c) => n + (Number(c.pageCount) || 0), 0),
        addedAt: nowISO(), metaSource: 'bundle', favorite: false,
        tags: [], authors: [], characters: [], works: []
      };
      store.data.comics.push(newBundle);
      attachByIds(store, candidates.map(c => c.id), newBundle.id);
      for (const c of candidates) clearFailedFlag(c);
      snapshotBundleMeta(store, newBundle);
      res.created++;
      res.changed = true;
      res.names.push(title);
      continue;
    }

    const oldIds = Array.isArray(bundle.bundleIds) ? bundle.bundleIds : [];
    const oldSet = new Set(oldIds);
    // 保留用户在自动合集里手动调整过的顺序；新增小文件夹按扫描自然顺序追加在后面。
    const nextIds = [];
    for (const id of oldIds) if (candMap.has(id)) nextIds.push(id);
    for (const c of candidates) if (!oldSet.has(c.id)) nextIds.push(c.id);
    const removed = oldIds.filter(id => !candMap.has(id));

    let touched = false;
    if (!sameArray(oldIds, nextIds)) {
      bundle.bundleIds = nextIds;
      touched = true;
    }
    if (detachByIds(store, removed, bundle.id)) touched = true;
    if (attachByIds(store, nextIds, bundle.id)) touched = true;
    // 合集成员不单独在失败库出现（与手动合集一致）。
    for (const id of nextIds) {
      const m = store.comic(id);
      if (m && clearFailedFlag(m)) touched = true;
    }
    // 自动标题跟随大文件夹名；用户改过名字（不等于上次自动标题）则保留自定义。
    const autoTitle = String(bundle.autoBundleTitle || '');
    if (!autoTitle || bundle.title === autoTitle) {
      if (bundle.title !== title) { bundle.title = title; touched = true; }
      if (bundle.autoBundleTitle !== title) { bundle.autoBundleTitle = title; touched = true; }
      if (altTitle && bundle.altTitle !== altTitle) { bundle.altTitle = altTitle; touched = true; } // 文件夹名带副标题时优先；空则保留下方成员兜底结果
    } else if (!bundle.autoBundleTitle) {
      bundle.autoBundleTitle = title;
      touched = true;
    }
    if (bundle.autoBundleSource !== key) { bundle.autoBundleSource = key; touched = true; }
    const first = store.comic(nextIds[0]);
    // 手动固定的合集封面（阅读页「设为合集封面」）：来源分册仍在且文件有效时保留，不按第一话覆盖；
    // 来源分册被移出/删除或文件失效时清标记，退回第一话封面。
    const pinOk = bundle.coverPinnedBy && nextIds.includes(bundle.coverPinnedBy)
      && bundle.cover && fs.existsSync(bundle.cover);
    if (!pinOk) {
      if (bundle.coverPinnedBy) { delete bundle.coverPinnedBy; touched = true; }
      const cover = first?.cover || '';
      if (bundle.cover !== cover) { bundle.cover = cover; touched = true; }
    }
    const pageCount = nextIds.reduce((n, id) => n + (Number(store.comic(id)?.pageCount) || 0), 0);
    if (Number(bundle.pageCount) !== pageCount) { bundle.pageCount = pageCount; touched = true; }
    const beforeMeta = JSON.stringify(['altTitle', 'tags', 'authors', 'characters', 'works'].map(k => bundle[k] || []));
    snapshotBundleMeta(store, bundle);
    const afterMeta = JSON.stringify(['altTitle', 'tags', 'authors', 'characters', 'works'].map(k => bundle[k] || []));
    if (beforeMeta !== afterMeta) touched = true;

    if (touched) {
      res.updated++;
      res.changed = true;
      res.names.push(bundle.title);
    }
  }
  return res;
}

/**
 * 刷新时清理已消失容器的自动合集：大文件夹被删/停用/不再满足合集结构时解散自动合集，
 * 成员恢复单独显示（若成员文件夹自身也没了，会被正常的失联检测隐藏）。
 * 只处理 autoBundleSource 落在本次成功扫描书库内的自动合集，不碰手动合集。
 */
function cleanupStaleAutoBundles(store, successRoots, activeKeys) {
  const res = { dissolved: 0, changed: false };
  const roots = (successRoots || []).map(r => normPathKey(r)).filter(Boolean);
  const active = activeKeys instanceof Set ? activeKeys : new Set((activeKeys || []).map(normPathKey));
  if (!roots.length) return res;
  const underRoot = p => roots.some(r => p === r || p.startsWith(r + '/'));
  for (const b of [...(store.comics || [])]) {
    if (!b || !b.isBundle || !b.autoBundleSource) continue;
    const src = normPathKey(b.autoBundleSource);
    if (!src || !underRoot(src) || active.has(src)) continue;
    detachByIds(store, b.bundleIds, b.id);
    store.data.comics = store.data.comics.filter(c => c.id !== b.id);
    res.dissolved++;
    res.changed = true;
  }
  return res;
}

module.exports = { syncAutoBundles, cleanupStaleAutoBundles };
