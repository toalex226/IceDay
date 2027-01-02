'use strict';
/**
 * 书库相对路径引用、书库重定位与跨书库搬家认领（唯一权威叶子模块）。
 * 存储格式（仅落盘 library.json，运行时内存解码为绝对路径）：
 *  - 程序目录内：@app/<posixRel>（根为 @app）；书库内：@lib/<folderId>/<posixRel>（根为 @lib/<folderId>）
 *  - folders[].path 保留本机入口（程序管理库如 duplicates 编为 @app/duplicates）
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { APP_ROOT } = require('./root');
const { isImage, isUnder } = require('./util');

const PATH_REF_VERSION = 1;
const COMIC_PATH_FIELDS = ['path', 'folderPath', 'cover', 'folderRoot', 'originalPath', 'recycledPath', 'failedOriginalRoot', 'failedOriginalPath'];
const URL_RE = /^(?:https?:|data:|file:)/i;

function toPosix(p) {
  let s = String(p == null ? '' : p).trim();
  if (!s) return '';
  const unc = s.startsWith('\\\\') || s.startsWith('//');
  s = s.replace(/[\\/]+/g, '/');
  if (unc && !s.startsWith('//')) s = '/' + s;
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s;
}
function normKey(p) { return String(p == null ? '' : p).replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase(); }
function matchPrefix(raw, root) {
  const rp = toPosix(raw), bp = toPosix(root);
  if (!rp || !bp) return null;
  const rk = rp.toLowerCase(), bk = bp.toLowerCase();
  if (rk === bk) return '';
  const prefix = bk === '/' ? '/' : bk + '/';
  return rk.startsWith(prefix) ? rp.slice(prefix.length) : null;
}
function joinRoot(absRoot, relPosix) {
  let base = String(absRoot || '').trim();
  if (!base) return relPosix || '';
  if (/^[A-Za-z]:$/.test(base)) base += path.sep;
  if (!relPosix) return base;
  const parts = String(relPosix).split('/').filter(Boolean);
  return parts.length ? path.join(base, ...parts) : base;
}
function isEncodedRef(s) { return typeof s === 'string' && (s === '@app' || s.startsWith('@app/') || s.startsWith('@lib/')); }
function isPassThrough(s) { return !s || typeof s !== 'string' || isEncodedRef(s) || URL_RE.test(s); }
function validFolderId(id) { return typeof id === 'string' && /^[a-z0-9_-]{6,32}$/i.test(id); }

function newFolderId(folders) {
  const used = new Set((Array.isArray(folders) ? folders : []).map(f => f && f.id).filter(Boolean));
  for (let i = 0; i < 32; i++) {
    const id = crypto.randomBytes(6).toString('hex');
    if (!used.has(id)) return id;
  }
  return crypto.randomBytes(8).toString('hex');
}
function ensureFolderIds(folders) {
  if (!Array.isArray(folders)) return false;
  let changed = false;
  const used = new Set();
  for (const f of folders) {
    if (!f || typeof f !== 'object') continue;
    if (validFolderId(f.id) && !used.has(f.id)) { used.add(f.id); continue; }
    f.id = newFolderId(folders); used.add(f.id); changed = true;
  }
  return changed;
}
function sortFoldersLongest(folders, appRoot = APP_ROOT) {
  const list = [];
  for (const f of (Array.isArray(folders) ? folders : [])) {
    if (!f || !validFolderId(f.id) || !f.path) continue;
    const abs = f.path.startsWith('@app') ? decodePath(f.path, null, appRoot) : f.path;
    const px = toPosix(abs);
    if (px) list.push({ id: f.id, path: abs, len: px.length });
  }
  return list.sort((a, b) => b.len - a.len);
}
function encodePath(raw, sortedFolders, appRoot = APP_ROOT) {
  if (isPassThrough(raw)) return raw;
  const appRel = matchPrefix(raw, appRoot);
  if (appRel !== null) return appRel ? '@app/' + appRel : '@app';
  for (const f of (sortedFolders || [])) {
    const rel = matchPrefix(raw, f.path);
    if (rel !== null) return rel ? `@lib/${f.id}/${rel}` : `@lib/${f.id}`;
  }
  return raw;
}
function decodePath(raw, folderById, appRoot = APP_ROOT) {
  if (!raw || typeof raw !== 'string') return raw;
  if (raw === '@app') return appRoot;
  if (raw.startsWith('@app/')) return joinRoot(appRoot, raw.slice(5));
  if (raw.startsWith('@lib/')) {
    const rest = raw.slice(5), slash = rest.indexOf('/');
    const id = slash < 0 ? rest : rest.slice(0, slash);
    const rel = slash < 0 ? '' : rest.slice(slash + 1);
    const absRoot = folderById && folderById.get(id);
    return absRoot ? joinRoot(absRoot, rel) : raw; // 悬空 id 透传不崩溃
  }
  return raw;
}

/** 落盘前非破坏性编码：先按内存绝对根编码作品与 scanIndex，最后编码程序目录书库根。 */
function encodeLibraryForDisk(lib, appRoot = APP_ROOT) {
  const src = lib && typeof lib === 'object' ? lib : {};
  const rawFolders = Array.isArray(src.folders) ? src.folders.map(f => (f && typeof f === 'object' ? { ...f } : f)) : [];
  ensureFolderIds(rawFolders);
  const sorted = sortFoldersLongest(rawFolders, appRoot);
  const comics = (Array.isArray(src.comics) ? src.comics : []).map(c => {
    if (!c || typeof c !== 'object') return c;
    const o = { ...c };
    for (const k of COMIC_PATH_FIELDS) if (typeof o[k] === 'string' && o[k]) o[k] = encodePath(o[k], sorted, appRoot);
    if (typeof o.autoBundleSource === 'string' && o.autoBundleSource) o.autoBundleSource = encodePath(o.autoBundleSource, sorted, appRoot);
    return o;
  });
  let scanIndex;
  if (src.scanIndex && typeof src.scanIndex === 'object' && !Array.isArray(src.scanIndex)) {
    scanIndex = {};
    for (const [k, v] of Object.entries(src.scanIndex)) scanIndex[encodePath(k, sorted, appRoot)] = (v && typeof v === 'object') ? { ...v } : v;
  }
  const folders = rawFolders.map(f => {
    if (!f || typeof f !== 'object' || typeof f.path !== 'string' || !f.path) return f;
    const appRel = matchPrefix(f.path, appRoot);
    return appRel !== null ? { ...f, path: appRel ? '@app/' + appRel : '@app' } : f;
  });
  const out = { ...src, pathRefVersion: PATH_REF_VERSION, folders, comics };
  if (scanIndex !== undefined) out.scanIndex = scanIndex;
  return out;
}

/** 加载时就地解码：先解码 folders[].path，再解码作品与 scanIndex（还原小写正斜杠规范键）。 */
function decodeLibraryData(data, appRoot = APP_ROOT) {
  if (!data || typeof data !== 'object') return { needsMigration: false };
  let needsMigration = data.pathRefVersion !== PATH_REF_VERSION;
  const folders = Array.isArray(data.folders) ? data.folders : [];
  if (ensureFolderIds(folders)) needsMigration = true;
  for (const f of folders) {
    if (!f || typeof f !== 'object' || typeof f.path !== 'string' || !f.path) continue;
    if (f.path.startsWith('@app')) f.path = decodePath(f.path, null, appRoot);
    else if (matchPrefix(f.path, appRoot) !== null) needsMigration = true;
  }
  const folderById = new Map();
  for (const f of folders) if (f && validFolderId(f.id) && f.path) folderById.set(f.id, f.path);
  const sorted = sortFoldersLongest(folders, appRoot);
  for (const c of (Array.isArray(data.comics) ? data.comics : [])) {
    if (!c || typeof c !== 'object') continue;
    for (const k of COMIC_PATH_FIELDS) {
      const v = c[k];
      if (typeof v !== 'string' || !v) continue;
      if (!isEncodedRef(v) && encodePath(v, sorted, appRoot) !== v) needsMigration = true;
      c[k] = decodePath(v, folderById, appRoot);
    }
    if (typeof c.autoBundleSource === 'string' && c.autoBundleSource) {
      const v = c.autoBundleSource;
      if (!isEncodedRef(v) && encodePath(v, sorted, appRoot) !== v) needsMigration = true;
      const dec = decodePath(v, folderById, appRoot);
      c.autoBundleSource = isEncodedRef(dec) ? dec : normKey(dec);
    }
  }
  if (data.scanIndex && typeof data.scanIndex === 'object' && !Array.isArray(data.scanIndex)) {
    const nextScan = {};
    for (const [k, v] of Object.entries(data.scanIndex)) {
      if (!isEncodedRef(k) && encodePath(k, sorted, appRoot) !== k) needsMigration = true;
      const dk = decodePath(k, folderById, appRoot);
      nextScan[isEncodedRef(dk) ? dk : normKey(dk)] = v;
    }
    data.scanIndex = nextScan;
  }
  data.pathRefVersion = PATH_REF_VERSION;
  const hasData = (Array.isArray(data.comics) && data.comics.length > 0) || folders.length > 0;
  return { needsMigration: !!(needsMigration && hasData) };
}

/** 书库搬迁/重新定位：更新主根、嵌套子书库、全部作品路径字段、autoBundleSource 与 scanIndex，保留 id。 */
function relocateLibraryData(data, oldPath, newPath, opts = {}) {
  const folders = Array.isArray(data.folders) ? data.folders : [];
  const oldKey = toPosix(oldPath).toLowerCase();
  const f = folders.find(x => x && toPosix(x.path).toLowerCase() === oldKey);
  if (!f) throw new Error('书库不存在');
  const rep = p => { if (!p || typeof p !== 'string') return p; const rel = matchPrefix(p, oldPath); return rel === null ? p : joinRoot(newPath, rel); };
  const repNorm = k => { if (!k || typeof k !== 'string') return k; const rel = matchPrefix(k, oldPath); return rel === null ? k : normKey(joinRoot(newPath, rel)); };
  f.path = newPath;
  let nested = 0;
  if (opts.relocateNested !== false) {
    for (const other of folders) {
      if (!other || other === f || !other.path) continue;
      const rel = matchPrefix(other.path, oldPath);
      if (!rel) continue;
      const target = joinRoot(newPath, rel);
      if (opts.rebind && (fs.existsSync(other.path) || !fs.existsSync(target))) continue;
      other.path = target; nested++;
    }
  }
  let comics = 0;
  for (const c of (Array.isArray(data.comics) ? data.comics : [])) {
    if (!c || typeof c !== 'object') continue;
    let hit = false;
    for (const k of COMIC_PATH_FIELDS) {
      if (!c[k] || typeof c[k] !== 'string') continue;
      const next = rep(c[k]);
      if (next !== c[k]) { c[k] = next; hit = true; }
    }
    if (c.autoBundleSource && typeof c.autoBundleSource === 'string') {
      const next = repNorm(c.autoBundleSource);
      if (next !== c.autoBundleSource) { c.autoBundleSource = next; hit = true; }
    }
    if (hit) comics++;
  }
  if (data.scanIndex && typeof data.scanIndex === 'object' && !Array.isArray(data.scanIndex)) {
    const nextScan = {};
    for (const [k, v] of Object.entries(data.scanIndex)) nextScan[repNorm(k)] = v;
    data.scanIndex = nextScan;
  }
  return { folder: f, comics, nested };
}

function countExistingUnder(comics, rootPath) {
  let total = 0, matched = 0;
  for (const c of (Array.isArray(comics) ? comics : [])) {
    if (!c || c.isBundle || c.lost || c.inDuplicates || !c.path) continue;
    if (matchPrefix(c.folderRoot || c.path, rootPath) === null) continue;
    total++;
    try { if (fs.existsSync(c.path)) matched++; } catch (_) {}
  }
  return { matched, total };
}

/** 添加书库预览时抽样识别缺失旧书库（上限 200 条防机械盘卡顿；只匹配当前缺失的普通库）。 */
function suggestRebind(store, newRoot, opts = {}) {
  if (!store || !newRoot || !fs.existsSync(newRoot)) return null;
  const sampleLimit = Math.max(10, Number(opts.sampleLimit) || 200);
  const newKey = toPosix(newRoot).toLowerCase();
  let best = null;
  for (const f of (store.folders || [])) {
    if (!f || f.isDuplicates || f.isFailed || !f.path) continue;
    if (toPosix(f.path).toLowerCase() === newKey || fs.existsSync(f.path)) continue;
    const rels = [];
    for (const c of (store.comics || [])) {
      if (!c || c.isBundle || c.lost || c.inDuplicates || !c.path) continue;
      const rel = matchPrefix(c.path, f.path);
      if (rel) rels.push(rel);
    }
    if (!rels.length) continue;
    const sampled = Math.min(rels.length, sampleLimit);
    let matched = 0;
    for (let i = 0; i < sampled; i++) { try { if (fs.existsSync(joinRoot(newRoot, rels[i]))) matched++; } catch (_) {} }
    if (!matched) continue;
    const ratio = matched / sampled;
    if (!best || matched > best.matched || (matched === best.matched && ratio > best.ratio)) {
      best = { id: f.id || '', oldPath: f.path, name: f.name || path.basename(f.path), matched, sampled, total: rels.length, ratio };
    }
  }
  if (!best) return null;
  const { ratio, ...out } = best;
  return out;
}

/** 跨书库搬家自动认领：旧路径消失且旧库根在线时原地更新归属、路径、封面、合集封面与 scanIndex。 */
function tryAdoptMovedWork(store, entry, newRoot, candidates) {
  if (!store || !entry || !entry.path || !newRoot) return null;
  const list = Array.isArray(candidates) ? candidates : (candidates ? [candidates] : []);
  const newPathKey = toPosix(entry.path).toLowerCase();
  const entryFolderKey = String(entry.folderName || '').trim().toLowerCase();
  const ordered = list.slice().sort((a, b) =>
    (String(a?.folderName || '').trim().toLowerCase() === entryFolderKey ? 0 : 1)
    - (String(b?.folderName || '').trim().toLowerCase() === entryFolderKey ? 0 : 1));
  let target = null;
  for (const c of ordered) {
    if (!c || c.isBundle || c.lost || c.inDuplicates || !c.path) continue;
    if (toPosix(c.path).toLowerCase() === newPathKey) continue;
    if (c.folderRoot && !fs.existsSync(c.folderRoot)) continue;
    if (fs.existsSync(c.path)) continue;
    target = c; break;
  }
  if (!target) return null;
  const oldPath = target.path;
  let nextCover = entry.cover || '';
  if (target.cover) {
    const covRel = matchPrefix(target.cover, oldPath);
    if (covRel) {
      const mapped = joinRoot(entry.path, covRel);
      if (fs.existsSync(mapped) && isImage(mapped)) nextCover = mapped;
    }
  }
  target.path = entry.path; target.folderPath = entry.path;
  target.folderName = entry.folderName || path.basename(entry.path);
  target.folderRoot = newRoot; target.cover = nextCover;
  if (Number.isFinite(entry.pageCount)) target.pageCount = entry.pageCount;
  if (Array.isArray(entry.chapters)) target.chapters = entry.chapters;
  if (target.inBundleId && typeof store.comic === 'function') {
    const b = store.comic(target.inBundleId);
    if (b && b.cover) {
      const bRel = matchPrefix(b.cover, oldPath);
      if (bRel) {
        const mapped = joinRoot(entry.path, bRel);
        b.cover = (fs.existsSync(mapped) && isImage(mapped)) ? mapped : nextCover;
      }
    }
  }
  const scanIndex = store.data && store.data.scanIndex;
  if (scanIndex && typeof scanIndex === 'object') {
    const oldScanKey = normKey(oldPath);
    if (Object.prototype.hasOwnProperty.call(scanIndex, oldScanKey)) delete scanIndex[oldScanKey];
  }
  return target;
}

function workCoverRel(comic) {
  if (!comic || !comic.path || !comic.cover) return '';
  return matchPrefix(comic.cover, comic.path) || '';
}
function resolveWorkCoverRel(comicDir, coverRel) {
  if (!comicDir || !coverRel || typeof coverRel !== 'string') return '';
  const clean = coverRel.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.split('/').some(seg => seg === '..' || seg === '.') || /^[A-Za-z]:/.test(clean)) return '';
  const abs = joinRoot(comicDir, clean);
  if (!isUnder(abs, comicDir) || !isImage(abs)) return '';
  try { return fs.existsSync(abs) && fs.statSync(abs).isFile() ? abs : ''; } catch (_) { return ''; }
}

module.exports = {
  PATH_REF_VERSION, COMIC_PATH_FIELDS, toPosix, normKey, matchPrefix, joinRoot, isEncodedRef,
  newFolderId, ensureFolderIds, encodePath, decodePath, encodeLibraryForDisk, decodeLibraryData,
  relocateLibraryData, countExistingUnder, suggestRebind, tryAdoptMovedWork, workCoverRel, resolveWorkCoverRel
};
