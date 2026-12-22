'use strict';

/**
 * 作品数据包自动应用（data/works-meta.json）。
 *
 * 场景：对方把作者导出的「作品数据.zip」解压到项目根目录（得到 data/works-meta.json），
 * 添加书库或直接重启软件后，无需任何手动操作，按 folderName 匹配本机作品并补上元数据。
 *
 * 规则（与作者约定）：
 *  - 列表字段（tags/authors/characters/works）：本机已有的保留原样、顺序不变；包里多出来的补在后面，
 *    重复值（忽略大小写）跳过；无效标签库（ignoredTags）与手动删过的值（excludedMeta）不加回。
 *  - 文本字段（description/uploader/publishDate）：本机为空才填，已有的不动。
 *  - 不碰本地 path/id/cover/收藏/评分/进度/书签；同一文件反复应用结果不变（幂等）。
 *  - 匹配顺序：folderName 精确（归一化）→ code（唯一时）→ 归一化 title（唯一时）；未命中只计数、不报错不删除。
 *  - 合集（bundles[]）：按 title + 成员 folderName 匹配；已存在同名同成员的合集跳过，否则重建并设 inBundleId。
 *  - 写入过元数据的记录标记 metaSource='imported'（或沿用包内合法来源）并补 metaFetchedAt，
 *    保证下次启动的 normalizeLocalTags 不会把标签清掉。
 */

const fs = require('fs');
const path = require('path');
const { nowISO, idFrom } = require('./util');

const DATA_DIR = path.join(__dirname, '..', 'data');
const WORK_META_FILE = path.join(DATA_DIR, 'works-meta.json');

const LIST_FIELDS = ['tags', 'authors', 'characters', 'works'];
const TEXT_FIELDS = ['description', 'uploader', 'publishDate'];
const PROTECTED_SOURCES = new Set(['online', 'manual', 'bundle', 'imported']);

function normFolder(s) {
  return String(s == null ? '' : s).trim().replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
}
function normText(s) {
  return String(s == null ? '' : s).trim().toLowerCase();
}
function normTitle(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/[\s_\-·:：,，.。!！?？'"“”‘’()（）\[\]【】\/\\]+/g, '');
}
function cleanList(v) {
  const out = [], seen = new Set();
  for (const x of (Array.isArray(v) ? v : [])) {
    const s = String(x == null ? '' : x).trim();
    if (!s) continue;
    const k = s.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k); out.push(s);
  }
  return out;
}
/** 可接收作品数据包元数据的本机记录：普通作品（不含合集/失联/失败库/检视库）。 */
function eligible(c) {
  return !!(c && !c.isBundle && c.folderName && !c.lost && !c.inFailed && !c.inDuplicates);
}

function buildIndex(comics) {
  const byFolder = new Map(), byCode = new Map(), byTitle = new Map();
  const push = (map, key, c) => {
    if (!key) return;
    const arr = map.get(key);
    if (arr) arr.push(c); else map.set(key, [c]);
  };
  for (const c of (comics || [])) {
    if (!eligible(c)) continue;
    push(byFolder, normFolder(c.folderName), c);
    push(byCode, normText(c.code).toUpperCase(), c);
    push(byTitle, normTitle(c.title), c);
  }
  return { byFolder, byCode, byTitle };
}

function matchItem(item, idx) {
  const f = normFolder(item.folderName);
  if (f && idx.byFolder.has(f)) return { list: idx.byFolder.get(f), by: 'folderName' };
  const code = normText(item.code).toUpperCase();
  if (code && idx.byCode.has(code) && idx.byCode.get(code).length === 1) return { list: idx.byCode.get(code), by: 'code' };
  const t = normTitle(item.title);
  if (t && idx.byTitle.has(t) && idx.byTitle.get(t).length === 1) return { list: idx.byTitle.get(t), by: 'title' };
  return null;
}

/** 只补空：列表按值合并（已有保留、新增追加、重复跳过），文本本机为空才写。 */
function fillComic(store, c, item) {
  let changed = false;
  const excludedOf = field => new Set((Array.isArray(c.excludedMeta && c.excludedMeta[field]) ? c.excludedMeta[field] : [])
    .map(x => store.canonicalKey(field, x)).filter(Boolean));
  for (const field of LIST_FIELDS) {
    // 导入值先按别名/规范化 key 归并：扶他→扶她、NTR/ntr 视为同一个，重复的直接跳过。
    const add = cleanList(item[field]).map(v => store.resolveAlias(field, v)).filter(v => {
      if (store.isIgnoredTag(field, v)) return false;
      if (excludedOf(field).has(store.canonicalKey(field, v))) return false;
      return true;
    });
    if (!add.length) continue;
    const cur = Array.isArray(c[field]) ? c[field] : [];
    const have = new Set(cur.map(x => store.canonicalKey(field, x)).filter(Boolean));
    let touched = false;
    for (const v of add) {
      const k = store.canonicalKey(field, v);
      if (have.has(k)) continue; // 重复的跳过（含同键不同写法、已合并别名）
      have.add(k); cur.push(v); touched = true;
    }
    if (touched) { c[field] = store.canonicalizeList(field, cur); changed = true; }
  }
  for (const field of TEXT_FIELDS) {
    const v = item[field] == null ? '' : String(item[field]).trim();
    if (!v) continue;
    if (!c[field] || !String(c[field]).trim()) { c[field] = v; changed = true; }
  }
  if ((!c.pageCount || !Number(c.pageCount)) && Number(item.pageCount) > 0) {
    c.pageCount = Number(item.pageCount); changed = true;
  }
  if (changed) {
    const src = String(item.metaSource || '');
    if (!c.metaSource || c.metaSource === 'local') c.metaSource = PROTECTED_SOURCES.has(src) ? src : 'imported';
    if (!c.metaFetchedAt) c.metaFetchedAt = (typeof item.metaFetchedAt === 'string' && item.metaFetchedAt) || nowISO();
    if (!c.metaUpdatedAt) c.metaUpdatedAt = (typeof item.metaUpdatedAt === 'string' && item.metaUpdatedAt) || c.metaFetchedAt;
  }
  return changed;
}

function bundleKey(title, folders) {
  return normText(title) + '|' + folders.map(normFolder).filter(Boolean).sort().join('|');
}

function applyBundles(store, bundles, idx, res) {
  if (!Array.isArray(bundles) || !bundles.length) return 0;
  // 已有合集（按 标题+成员 folderName 集合 建索引），用于识别「之前已经应用过」，避免重复建合集。
  const existing = new Set();
  for (const b of store.comics || []) {
    if (!b.isBundle || !Array.isArray(b.bundleIds)) continue;
    const folders = b.bundleIds.map(id => { const m = store.comic(id); return m && m.folderName ? m.folderName : ''; }).filter(Boolean);
    if (folders.length >= 2) existing.add(bundleKey(b.title, folders));
  }
  let created = 0;
  for (const pb of bundles) {
    if (!pb || !Array.isArray(pb.members)) continue;
    const title = String(pb.title || '').trim().slice(0, 120);
    if (!title) continue;
    const memberNames = [...new Set(pb.members.map(normFolder).filter(Boolean))];
    if (memberNames.length < 2) { res.bundlesSkipped++; continue; }
    const key = bundleKey(title, memberNames);
    if (existing.has(key)) { res.bundlesExisting++; continue; }
    // 解析成员：按 folderName 找本机作品；已属于其他合集的作品不抢。
    const picks = [];
    for (const fn of memberNames) {
      for (const m of (idx.byFolder.get(fn) || [])) {
        if (m.inBundleId || m.isBundle || picks.includes(m)) continue;
        picks.push(m);
      }
    }
    if (picks.length < 2) { res.bundlesSkipped++; continue; }
    const ids = picks.map(m => m.id);
    const bundle = {
      id: idFrom('bundle:' + nowISO() + ':' + Math.random()),
      title, isBundle: true, bundleIds: ids,
      cover: picks[0].cover || '',
      pageCount: ids.reduce((n, id) => n + ((store.comic(id) && store.comic(id).pageCount) || 0), 0),
      addedAt: nowISO(), metaSource: 'bundle', favorite: false,
      tags: [], authors: [], characters: [], works: []
    };
    store.data.comics.push(bundle);
    // 合集内视作一部作品：成员不再参与重复判重（与手动/自动合集一致）。
    for (const id of ids) { const m = store.comic(id); if (m) { m.inBundleId = bundle.id; m.duplicateHandled = true; } }
    // 标签/作者/登场人物/原作快照：成员并集（含自动「合集」标签）+ 包内快照，过滤无效标签。
    const merged = store.withBundleTags(bundle);
    for (const k of LIST_FIELDS) {
      const list = cleanList([...(Array.isArray(merged[k]) ? merged[k] : []), ...cleanList(pb[k])])
        .filter(v => !store.isIgnoredTag(k, v))
        .map(v => store.resolveAlias(k, v));
      bundle[k] = store.canonicalizeList(k, list);
    }
    existing.add(key);
    created++;
  }
  res.bundlesCreated = created;
  return created;
}

/**
 * 读取并应用 data/works-meta.json。没有该文件时立即返回（无任何副作用）。
 * @returns {{total:number,matched:number,updated:number,unmatched:number,bundlesCreated:number,bundlesExisting:number,bundlesSkipped:number,changed:boolean}}
 */
function applyWorksMeta(store, opts = {}) {
  const res = {
    total: 0, matched: 0, updated: 0, unmatched: 0,
    bundlesCreated: 0, bundlesExisting: 0, bundlesSkipped: 0, changed: false
  };
  let pkg;
  try {
    if (!fs.existsSync(WORK_META_FILE)) return res;
    pkg = JSON.parse(fs.readFileSync(WORK_META_FILE, 'utf8'));
  } catch (e) {
    console.warn('[IceDay] works-meta.json 读取失败（已跳过）：' + e.message);
    return res;
  }
  if (!pkg || pkg.kind !== 'chaste-workdata' || !Array.isArray(pkg.items)) return res;

  const idx = buildIndex(store.comics);
  let changed = false;
  for (const item of pkg.items) {
    if (!item || typeof item !== 'object') continue;
    res.total++;
    const hit = matchItem(item, idx);
    if (!hit) { res.unmatched++; continue; }
    res.matched++;
    let touched = false;
    for (const c of hit.list) if (fillComic(store, c, item)) touched = true;
    if (touched) { changed = true; res.updated++; }
  }
  if (applyBundles(store, pkg.bundles, idx, res)) changed = true;
  res.changed = changed;
  if (changed && !opts.deferred) store.save();
  return res;
}

module.exports = { applyWorksMeta, WORK_META_FILE };
