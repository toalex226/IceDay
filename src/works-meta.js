'use strict';

/**
 * 作品数据包自动应用（data/works-meta.json 与书库根目录里的作品数据文件）。
 *
 * 场景一：对方把作者导出的「作品数据.zip」解压到项目根目录（得到 data/works-meta.json），
 * 启动软件、添加书库或刷新书库后无需任何手动操作，按 folderName 匹配本机作品并补上元数据。
 * 场景二：作品数据文件（如 作品数据_纯爱.json / 作品数据_NTR.json / works-meta.json）放在
 * 书库根目录、或书库根目录下名为「作品数据 / 作品元数据 / works-meta / works-data」的子目录里，
 * 刷新书库或添加该文件夹时同样会自动发现并应用。
 *
 * 防篡改（2026-12-31 起）：作品数据一律为加密包——外层 kind='chaste-workdata-enc'（AES-256-GCM 认证加密），
 * 解密后内层为原 kind='chaste-workdata' 且 items 为数组。读取端只认校验通过的加密包：
 *  - 任意字节被改动 → 认证失败（tampered），拒绝加载并记入 warnings；
 *  - 旧版明文作品数据（legacy）同样跳过并警告——否则可把密文替换成改过的明文绕过校验；
 *  - 无关 JSON / 损坏文件仍静默跳过。
 *
 * 规则（与作者约定）：
 *  - 列表字段（tags/authors/characters/works）：本机已有的保留原样、顺序不变；包里多出来的补在后面，
 *    重复值（忽略大小写）跳过；无效标签库（ignoredTags）与手动删过的值（excludedMeta）不加回。
 *  - 文本字段（description/uploader/publishDate）：本机为空才填，已有的不动。
 *  - 不碰本地 path/id/cover/收藏/评分/进度/书签；同一文件反复应用结果不变（幂等）。
 *  - 匹配顺序：folderName 精确（归一化）→ code（唯一时）→ 归一化 title（唯一时）；未命中只计数、不报错不删除。
 *  - 合集（bundles[]）：按 title + 成员 folderName 匹配；已存在同名同成员的合集跳过，否则重建并设 inBundleId。
 *    拆成多份的作品数据里 partial=true 的跨组合集按标题合并成员，再与同名完整合集取并集后重建。
 *  - 写入过元数据的记录标记 metaSource='imported'（或沿用包内合法来源）并补 metaFetchedAt，
 *    保证下次启动的 normalizeLocalTags 不会把标签清掉。
 */

const fs = require('fs');
const path = require('path');
const { nowISO, idFrom, APP_ROOT } = require('./util');
const { attachByIds } = require('./bundles'); const { fillBundleAltTitle } = require('./bundle-alt-title');
const wce = require('./works-crypto'); const { resolveWorkCoverRel } = require('./path-ref');

const DATA_DIR = path.join(APP_ROOT, 'data');
const WORK_META_FILE = path.join(DATA_DIR, 'works-meta.json');
// 书库根里可直接识别的作品数据位置：根级任意 *.json，以及这些名字的子目录里的 *.json。
const WORK_META_DIRS = new Set(['作品数据', '作品元数据', 'works-meta', 'works-meta-data', 'works-data', 'worksdata']);
const WORK_META_MAX_BYTES = 64 * 1024 * 1024; // 单文件上限，防止误读超大 JSON
const workPkgCache = new Map(); // absPathLower -> { stamp, pkg }（按大小+mtime 缓存解析结果）

const LIST_FIELDS = ['tags', 'authors', 'characters', 'works'];
const TEXT_FIELDS = ['altTitle', 'description', 'uploader', 'publishDate'];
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
/** 可接收作品数据包元数据的本机记录：普通作品（不含合集/失联/检视库；失败库的空壳也参与匹配，
 *  命中后由 rescueFailed 移出失败库，避免离线添加文件夹时新作品被标失败后读不到作品数据）。 */
function eligible(c) {
  return !!(c && !c.isBundle && c.folderName && !c.lost && !c.inDuplicates);
}

/** 作品数据已补进元数据的失败库空壳：移出抓取失败库标记（文件仍在原书库，不移动不删除）。 */
function rescueFailed(c) {
  if (!c || !c.inFailed) return false;
  delete c.inFailed; delete c.failedReason; delete c.failedAt;
  delete c.failedOriginalPath; delete c.failedOriginalRoot;
  return true;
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
    if (v && (!c[field] || !String(c[field]).trim())) { c[field] = v; changed = true; }
  }
  for (const k of ['dupChecked', 'failChecked']) if (item[k] === true && c[k] !== true) { c[k] = true; changed = true; }
  if (item.coverRel && c.path && !c.coverUpdatedAt) { const cov = resolveWorkCoverRel(c.path, item.coverRel); if (cov && (!c.cover || path.resolve(cov).toLowerCase() !== path.resolve(c.cover).toLowerCase())) { c.cover = cov; changed = true; } }
  if ((!c.pageCount || !Number(c.pageCount)) && Number(item.pageCount) > 0) { c.pageCount = Number(item.pageCount); changed = true; }
  if (changed) {
    const src = String(item.metaSource || '');
    if (!c.metaSource || c.metaSource === 'local') c.metaSource = PROTECTED_SOURCES.has(src) ? src : 'imported';
    if (!c.metaFetchedAt) c.metaFetchedAt = (typeof item.metaFetchedAt === 'string' && item.metaFetchedAt) || nowISO();
    if (!c.metaUpdatedAt) c.metaUpdatedAt = (typeof item.metaUpdatedAt === 'string' && item.metaUpdatedAt) || c.metaFetchedAt;
  }
  return changed;
}

/** 条目是否自带可用的作品数据：列表字段或文本字段任一清洗后非空。 */
function hasWorkData(item) {
  if (!item || typeof item !== 'object') return false;
  for (const f of LIST_FIELDS) if (cleanList(item[f]).length) return true;
  for (const f of TEXT_FIELDS) if (item[f] != null && String(item[f]).trim()) return true;
  return false;
}

/** 把作品数据条目写进单部作品草稿（复用 fillComic 的合并/别名/排除/保护规则）。 */
function applyWorkMetaItem(store, comic, item) {
  return fillComic(store, comic, item);
}

/**
 * 添加书库前置匹配：固定 data/works-meta.json + opts.roots（本次书库根）发现的加密作品数据，
 * 按与 applyWorksMeta 完全一致的匹配顺序（folderName → 唯一 code → 唯一 title）映射到 entries。
 * 返回 { itemsFor(entry), hasData(item), items, warnings }，不写盘、不改 store。
 */
function buildWorkMetaLookup(entries, opts = {}) {
  const pkgs = [];
  const warnings = [];
  const seen = new Set();
  const addPkg = (file, fixed) => {
    const key = normAbs(file);
    if (!key || seen.has(key)) return;
    const info = readWorkPackageInfo(file);
    if (!info.pkg) {
      seen.add(key);
      if (info.error) warnings.push(path.basename(file) + '：' + info.error);
      else if (fixed) console.warn('[IceDay] works-meta.json 读取失败或格式不符（已跳过）');
      return;
    }
    seen.add(key);
    pkgs.push(info.pkg);
  };
  if (fs.existsSync(WORK_META_FILE)) addPkg(WORK_META_FILE, true);
  for (const file of discoverWorkMetaFiles(opts.roots)) addPkg(file, false);
  const merged = pkgs.length ? mergeWorkPackages(pkgs) : { items: [], bundles: [] };
  const idx = buildIndex(Array.isArray(entries) ? entries : []);
  const byEntry = new Map();
  for (const item of merged.items) {
    if (!item || typeof item !== 'object') continue;
    const hit = matchItem(item, idx);
    if (!hit) continue;
    for (const e of hit.list) {
      const arr = byEntry.get(e);
      if (arr) arr.push(item); else byEntry.set(e, [item]);
    }
  }
  return {
    items: merged.items,
    warnings,
    hasData: hasWorkData,
    itemsFor: e => byEntry.get(e) || []
  };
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
        if (m.inBundleId || m.isBundle || m.inFailed || picks.includes(m)) continue;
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
    store.data.comics.push(bundle); fillBundleAltTitle(bundle, id => store.comic(id)); // 副名字为空时按成员顺序补另一语言名字
    // 合集内视作一部作品：成员不再参与重复判重（与手动/自动合集一致）。
    attachByIds(store, ids, bundle.id);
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

function normAbs(p) {
  return String(p == null ? '' : p).replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** 明文作品数据包内层判定（kind='chaste-workdata' 且 items 为数组）。
 *  仅用于校验解密后的内层内容，或识别旧明文文件（不再加载，避免「换成明文」绕过校验）。 */
function isWorkPackage(pkg) {
  return !!(pkg && typeof pkg === 'object' && !Array.isArray(pkg) && pkg.kind === 'chaste-workdata' && Array.isArray(pkg.items));
}

/**
 * 读取并校验一个作品数据文件（防篡改）：只接受加密外壳 kind='chaste-workdata-enc' 且 AES-GCM 认证通过的包；
 * 解密后内层仍须满足 isWorkPackage。返回 { pkg, status, error }：
 *  - ok       校验通过，pkg 为解密后的明文作品数据对象；
 *  - tampered 外层是加密作品数据包但认证/格式失败（文件可能被篡改或损坏）；
 *  - legacy   旧版明文作品数据（不再加载，否则可把密文替换成改过的明文绕过校验）；
 *  - none     无关 JSON、损坏或非法文件（静默跳过）。
 * 按 大小+mtime 缓存结果，文件未变时不重复解密。
 */
function readWorkPackageInfo(file) {
  const abs = path.resolve(String(file || ''));
  if (!abs) return { pkg: null, status: 'none', error: '' };
  let stat;
  try { stat = fs.statSync(abs); } catch (_) { return { pkg: null, status: 'none', error: '' }; }
  if (!stat.isFile() || stat.size <= 0 || stat.size > WORK_META_MAX_BYTES) return { pkg: null, status: 'none', error: '' };
  const cacheKey = normAbs(abs);
  const stamp = stat.size + ':' + Math.floor(stat.mtimeMs);
  const hit = workPkgCache.get(cacheKey);
  if (hit && hit.stamp === stamp) return hit.info;
  let info = { pkg: null, status: 'none', error: '' };
  try {
    const parsed = JSON.parse(fs.readFileSync(abs, 'utf8'));
    if (wce.isEncryptedWorkPackage(parsed)) {
      try {
        const inner = wce.decodeWorkPackage(parsed);
        if (!isWorkPackage(inner)) throw new Error('解密内容不是作品数据格式');
        info = { pkg: inner, status: 'ok', error: '' };
      } catch (e) {
        info = { pkg: null, status: 'tampered', error: e.message || '校验失败（文件可能被篡改或损坏）' };
      }
    } else if (isWorkPackage(parsed)) {
      info = { pkg: null, status: 'legacy', error: '未加密的旧格式作品数据（不再加载，请重新导出加密版）' };
    }
  } catch (_) { info = { pkg: null, status: 'none', error: '' }; }
  if (workPkgCache.size > 64) workPkgCache.clear();
  workPkgCache.set(cacheKey, { stamp, info });
  return info;
}

/** 兼容旧调用：返回校验通过的作品数据对象，否则 null。 */
function readWorkPackage(file) {
  return readWorkPackageInfo(file).pkg;
}

/**
 * 发现书库根目录里的作品数据 JSON：根级任意 *.json（靠内容识别，不依赖文件名）
 * + 根下名为「作品数据 / 作品元数据 / works-meta / works-data」等子目录里的 *.json。
 * 只读浅层，不递归进漫画文件夹，避免大书库每次刷新都遍历几千个目录。
 */
function discoverWorkMetaFiles(roots) {
  const list = Array.isArray(roots) ? roots : (roots ? [roots] : []);
  const out = [], seen = new Set();
  const addFile = fp => {
    const key = normAbs(fp);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(fp);
  };
  const sorted = arr => arr.slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
  for (const r of list) {
    const abs = path.resolve(String(r || ''));
    let st;
    try { st = fs.statSync(abs); } catch (_) { continue; }
    if (!st.isDirectory()) continue;
    let entries;
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of sorted(entries)) {
      if (!e || String(e.name || '').startsWith('.')) continue;
      const full = path.join(abs, e.name);
      if (e.isFile()) {
        if (/\.json$/i.test(e.name)) addFile(full);
        continue;
      }
      if (e.isDirectory() && WORK_META_DIRS.has(String(e.name).toLowerCase())) {
        let subs;
        try { subs = fs.readdirSync(full, { withFileTypes: true }); } catch (_) { continue; }
        for (const se of sorted(subs)) {
          if (se.isFile() && !String(se.name || '').startsWith('.') && /\.json$/i.test(se.name)) addFile(path.join(full, se.name));
        }
      }
    }
  }
  return out;
}

/**
 * 合并多份作品数据包：items 直接拼接；合集保持顺序——
 *  - 完整合集（partial !== true）按 标题+成员集合 去重；
 *  - partial=true 的跨组合集按归一名标题合并成员与列表字段，再与同名且成员有交集的完整合集取并集；
 *    没有完整合集时以合并后的全部成员生成一个合集（不足 2 人由 applyBundles 跳过）。
 */
function mergeWorkPackages(pkgs) {
  const items = [];
  const fullByKey = new Map();
  const partialByTitle = new Map();
  const LIST = ['tags', 'authors', 'characters', 'works'];
  for (const pkg of (pkgs || [])) {
    if (!isWorkPackage(pkg)) continue;
    for (const it of pkg.items) if (it && typeof it === 'object') items.push(it);
    for (const pb of (Array.isArray(pkg.bundles) ? pkg.bundles : [])) {
      if (!pb || typeof pb !== 'object' || !Array.isArray(pb.members)) continue;
      const title = String(pb.title || '').trim().slice(0, 120);
      if (!title) continue;
      const members = cleanList(pb.members.map(x => String(x == null ? '' : x)));
      if (!members.length) continue;
      if (pb.partial === true) {
        const key = normText(title);
        let g = partialByTitle.get(key);
        if (!g) {
          g = { title, members: [], tags: [], authors: [], characters: [], works: [] };
          partialByTitle.set(key, g);
        }
        const seenM = new Set(g.members.map(normFolder));
        for (const m of members) {
          const k = normFolder(m);
          if (seenM.has(k)) continue;
          seenM.add(k); g.members.push(m);
        }
        for (const f of LIST) if (Array.isArray(pb[f])) g[f].push(...pb[f]);
        continue;
      }
      const key = normText(title) + '|' + members.map(normFolder).filter(Boolean).sort().join('|');
      if (fullByKey.has(key)) continue;
      const copy = { title, members: members.slice(), tags: [], authors: [], characters: [], works: [] };
      for (const f of LIST) if (Array.isArray(pb[f])) copy[f] = pb[f].slice();
      fullByKey.set(key, copy);
    }
  }
  const bundles = [...fullByKey.values()];
  for (const g of partialByTitle.values()) {
    const gFolders = g.members.map(normFolder).filter(Boolean);
    const host = bundles.find(b => normText(b.title) === normText(g.title)
      && b.members.some(m => gFolders.includes(normFolder(m)))) || null;
    const target = host || { title: g.title, members: [], tags: [], authors: [], characters: [], works: [] };
    const seenM = new Set(target.members.map(normFolder));
    for (const m of g.members) {
      const k = normFolder(m);
      if (!k || seenM.has(k)) continue;
      seenM.add(k); target.members.push(m);
    }
    for (const f of LIST) if (g[f].length) target[f].push(...g[f]);
    if (!host && target.members.length >= 2) bundles.push(target);
  }
  return { items, bundles };
}

/**
 * 应用作品数据：先读固定入口 data/works-meta.json，再读 opts.roots（书库根目录）里发现的作品数据文件。
 * 没有任何作品数据时立即返回（无任何副作用）。匹配/填充/合集规则见文件头注释。
 * @param {object} store
 * @param {{deferred?:boolean, roots?:string[]}} opts
 * @returns {{total:number,matched:number,updated:number,unmatched:number,rescued:number,bundlesCreated:number,bundlesExisting:number,bundlesSkipped:number,skipped:number,warnings:string[],changed:boolean,sources:string[]}}
 */
function applyWorksMeta(store, opts = {}) {
  const res = {
    total: 0, matched: 0, updated: 0, unmatched: 0, rescued: 0,
    bundlesCreated: 0, bundlesExisting: 0, bundlesSkipped: 0, skipped: 0, warnings: [], changed: false, sources: []
  };
  const pkgs = [];
  const seenFiles = new Set();
  const addPkg = (file, fixed) => {
    const key = normAbs(file);
    if (!key || seenFiles.has(key)) return;
    const info = readWorkPackageInfo(file);
    if (!info.pkg) {
      seenFiles.add(key);
      if (info.error) {
        // 篡改/损坏或旧明文作品数据：拒绝加载并记录原因，交给刷新汇总/添加提示展示
        res.skipped++;
        const msg = path.basename(file) + '：' + info.error;
        res.warnings.push(msg);
        console.warn('[IceDay] 作品数据已跳过：' + msg);
      } else if (fixed) {
        console.warn('[IceDay] works-meta.json 读取失败或格式不符（已跳过）');
      }
      return;
    }
    seenFiles.add(key);
    pkgs.push(info.pkg);
    res.sources.push(path.basename(file));
  };
  // 1) 固定入口 data/works-meta.json（原有兼容路径）
  if (fs.existsSync(WORK_META_FILE)) addPkg(WORK_META_FILE, true);
  // 2) 书库根目录里的作品数据文件（刷新与添加文件夹时由调用方传入 roots）
  for (const file of discoverWorkMetaFiles(opts.roots)) addPkg(file, false);
  if (!pkgs.length) return res;

  const merged = mergeWorkPackages(pkgs);
  const idx = buildIndex(store.comics);
  let changed = false;
  for (const item of merged.items) {
    if (!item || typeof item !== 'object') continue;
    res.total++;
    const hit = matchItem(item, idx);
    if (!hit) { res.unmatched++; continue; }
    res.matched++;
    let touched = false;
    for (const c of hit.list) if (fillComic(store, c, item)) touched = true;
    if (touched) {
      changed = true; res.updated++;
      for (const c of hit.list) if (rescueFailed(c)) { res.rescued++; changed = true; }
    }
  }
  if (applyBundles(store, merged.bundles, idx, res)) changed = true;
  res.changed = changed;
  if (changed && !opts.deferred) store.save();
  return res;
}

module.exports = { applyWorksMeta, WORK_META_FILE, discoverWorkMetaFiles, readWorkPackage, readWorkPackageInfo, mergeWorkPackages, buildWorkMetaLookup, applyWorkMetaItem, hasWorkData };
