/* IceDay 后端 · system-cache.js
 * 关于页「清理缓存」的统一统计/清理编排：把程序运行产生的缓存与冗余文件分类呈现。
 * 分类：运行时缓存（Electron/Chromium）→ 封面缩略图 → 阅读页面缓存 → 失效缓存（孤儿缩略图 + 失效页面缓存）
 *      → 旧版数据备份（data/*.bak）→ 残留临时文件（*.tmp*）。
 * 边界：只碰明确的缓存/临时/旧备份文件；书库、用户数据、设置、账号 cookie、历史背景、
 *      Documents/IceDayBackups 自动快照、split-manifests、import-checkpoint 一律不动。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { APP_ROOT } = require('./util');
const thumbs = require('./thumbs');
const readerPages = require('./reader-pages');

const DATA_DIR = path.join(APP_ROOT, 'data');
const THUMBS_DIR = thumbs.THUMBS_DIR;
const PAGE_CACHE_DIR = readerPages.CACHE_DIR;

/** Chromium 在 userData 下写的纯缓存目录（白名单）；不含 Local Storage / Session Storage / Network / Cookies。 */
const BROWSER_CACHE_DIRS = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'GPUPersistentCache',
  'GrShaderCache',
  'ShaderCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  path.join('Service Worker', 'CacheStorage'),
  'Shared Dictionary'
];

/** Electron 主进程可拿到 userData；纯 Node/浏览器模式返回空串（运行时缓存不可用）。 */
function userDataRoot() {
  try {
    const el = require('electron');
    if (el && typeof el === 'object' && el.app && typeof el.app.getPath === 'function' && el.session) {
      const dir = el.app.getPath('userData');
      return dir ? String(dir) : '';
    }
  } catch (_) {}
  return '';
}

/** 递归累加目录下文件数与字节数（跳过符号链接与读不到的文件）。 */
function dirStats(dir) {
  let count = 0, bytes = 0;
  const walk = d => {
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      const fp = path.join(d, e.name);
      if (e.isDirectory()) walk(fp);
      else if (e.isFile()) {
        count++;
        try { bytes += fs.statSync(fp).size; } catch (_) {}
      }
    }
  };
  walk(dir);
  return { count, bytes };
}

function browserCacheStats(root) {
  if (!root) return { available: false, count: 0, bytes: 0 };
  let count = 0, bytes = 0;
  for (const rel of BROWSER_CACHE_DIRS) {
    const s = dirStats(path.join(root, rel));
    count += s.count;
    bytes += s.bytes;
  }
  return { available: true, count, bytes };
}

/** 先走 Chromium 官方清理 API，再对白名单目录做文件级兜底；返回尽力删除的条目数。 */
async function clearBrowserCache(root) {
  let apiCleared = false;
  try {
    const el = require('electron');
    const ses = el && typeof el === 'object' && el.session && el.session.defaultSession;
    if (ses) {
      try { await ses.clearCache(); apiCleared = true; } catch (_) {}
      try { if (typeof ses.clearCodeCaches === 'function') { await ses.clearCodeCaches({}); apiCleared = true; } } catch (_) {}
      try { await ses.clearStorageData({ storages: ['cachestorage', 'shadercache'] }); apiCleared = true; } catch (_) {}
    }
  } catch (_) {}
  let removed = apiCleared ? 1 : 0;
  if (!root) return removed;
  for (const rel of BROWSER_CACHE_DIRS) {
    const dir = path.join(root, rel);
    let ents;
    try { ents = fs.readdirSync(dir); } catch (_) { continue; }
    for (const name of ents) {
      try { fs.rmSync(path.join(dir, name), { recursive: true, force: true }); removed++; } catch (_) {}
    }
  }
  return removed;
}

/** data 根目录下满足条件的普通文件（不递归，避免误伤子目录里的用户数据）。 */
function dataRootFiles(pred) {
  let ents;
  try { ents = fs.readdirSync(DATA_DIR, { withFileTypes: true }); } catch (_) { return []; }
  return ents
    .filter(e => e.isFile() && pred(e.name))
    .map(e => path.join(DATA_DIR, e.name));
}

function listOldBackups() {
  return dataRootFiles(name => /\.bak$/i.test(name));
}

/** 残留临时文件：data 根、thumbs、page-cache 下名字含 .tmp 的普通文件。 */
function listTmpFiles() {
  const out = [];
  const scan = dir => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      if (e.isFile() && /\.tmp(?:$|\.|-)/i.test(e.name)) out.push(path.join(dir, e.name));
    }
  };
  scan(DATA_DIR);
  scan(THUMBS_DIR);
  scan(PAGE_CACHE_DIR);
  return out;
}

function filesBytes(files) {
  let bytes = 0;
  for (const fp of files) {
    try { bytes += fs.statSync(fp).size; } catch (_) {}
  }
  return bytes;
}

function unlinkFiles(files) {
  let removed = 0;
  for (const fp of files) {
    try { fs.unlinkSync(fp); removed++; } catch (_) {}
  }
  return removed;
}

function validIdsOf(store) {
  const out = [];
  for (const c of (store?.comics || [])) if (c && c.id) out.push(String(c.id));
  return out;
}

function getCacheStats(store) {
  const t = thumbs.cacheStats();
  const p = readerPages.cacheStats();
  const validIds = validIdsOf(store);
  const ot = thumbs.orphanStats(validIds);
  const sp = readerPages.staleStats();
  const baks = listOldBackups();
  const bakBytes = filesBytes(baks);
  const tmps = listTmpFiles();
  const tmpBytes = filesBytes(tmps);
  const br = browserCacheStats(userDataRoot());
  // 分类之间不重复计费：thumbs/pages 只算有效项，失效项单独归 stale。
  const validThumbCount = Math.max(0, t.count - (Number(ot.webp) || 0));
  const validThumbBytes = Math.max(0, t.bytes - (Number(ot.bytes) || 0));
  const validPageCount = Math.max(0, p.count - sp.count);
  const validPageBytes = Math.max(0, p.bytes - sp.bytes);
  const staleCount = ot.count + sp.count;
  const staleBytes = ot.bytes + sp.bytes;
  const items = [
    {
      id: 'browser', label: '运行时缓存',
      desc: '客户端内核的网页、脚本、GPU 与 Service Worker 缓存（仅桌面客户端，通常占用最大）',
      count: br.count, unit: '个', detail: br.available ? `${br.count} 个文件` : '仅桌面客户端可用',
      bytes: br.bytes, available: br.available
    },
    {
      id: 'thumbs', label: '封面缩略图',
      desc: '列表与详情页的 176px 封面缓存，清理后浏览封面时自动重新生成',
      count: validThumbCount, unit: '张', detail: `${validThumbCount} 张`, bytes: validThumbBytes, available: true
    },
    {
      id: 'pages', label: '阅读页面缓存',
      desc: '超大页面降采样后的 JPEG 缓存，清理后阅读时按需重新生成',
      count: validPageCount, unit: '页', detail: `${validPageCount} 页`, bytes: validPageBytes, available: true
    },
    {
      id: 'stale', label: '失效缓存',
      desc: '作品已删除/改名或页面源文件已变动的旧缩略图与旧页面缓存，清理不影响正在使用的内容',
      count: staleCount, unit: '个',
      detail: `缩略图 ${ot.count} 张 · 页面 ${sp.count} 页`,
      bytes: staleBytes, available: true
    },
    {
      id: 'backups', label: '旧版数据备份',
      desc: '旧版本升级或数据修复时自动留下的 .bak 备份；不影响当前书库，删除后无法再用它回滚',
      count: baks.length, unit: '个', detail: `${baks.length} 个文件`,
      bytes: bakBytes, available: true
    },
    {
      id: 'tmp', label: '残留临时文件',
      desc: '写入中断留下的 .tmp 临时文件，可随时清理',
      count: tmps.length, unit: '个', detail: `${tmps.length} 个文件`,
      bytes: tmpBytes, available: true
    }
  ];
  const totalBytes = items.reduce((n, it) => n + (Number(it.bytes) || 0), 0);
  return {
    thumbs: { count: t.count, bytes: t.bytes },
    pages: { count: p.count, bytes: p.bytes },
    totalBytes,
    items
  };
}

/**
 * 按分类清理。ids 缺省/为空时只清 thumbs + pages（兼容旧客户端）。
 * 返回 { ok, removed, freed, ids, results:[{id, removed, freed}], stats }。
 */
async function clearCache(ids, store) {
  const validIds = validIdsOf(store);
  const known = new Set(['browser', 'thumbs', 'pages', 'stale', 'backups', 'tmp']);
  const picked = Array.isArray(ids) && ids.length
    ? [...new Set(ids.map(String).filter(id => known.has(id)))]
    : ['thumbs', 'pages'];
  const before = getCacheStats(store);
  const beforeById = new Map((before.items || []).map(it => [it.id, it]));
  const removedById = {};
  for (const id of picked) {
    let removed = 0;
    if (id === 'thumbs') removed = thumbs.clearCache();
    else if (id === 'pages') removed = readerPages.clearCache();
    else if (id === 'stale') removed = thumbs.clearOrphans(validIds) + readerPages.clearStale();
    else if (id === 'backups') removed = unlinkFiles(listOldBackups());
    else if (id === 'tmp') removed = unlinkFiles(listTmpFiles());
    else if (id === 'browser') removed = await clearBrowserCache(userDataRoot());
    removedById[id] = removed;
  }
  const stats = getCacheStats(store);
  const afterById = new Map((stats.items || []).map(it => [it.id, it]));
  const totalFreed = Math.max(0, (Number(before.totalBytes) || 0) - (Number(stats.totalBytes) || 0));
  const results = picked.map(id => {
    const b = Number(beforeById.get(id)?.bytes) || 0;
    const a = Number(afterById.get(id)?.bytes) || 0;
    return { id, removed: removedById[id] || 0, freed: Math.max(0, b - a) };
  });
  // 清缩略图/页面缓存会顺带带走同类里的失效项（跨分类联动），只选一项时把实际释放全归给它。
  if (results.length === 1) results[0].freed = totalFreed;
  return {
    ok: true,
    removed: results.reduce((n, r) => n + r.removed, 0),
    freed: totalFreed,
    ids: picked,
    results,
    stats
  };
}

module.exports = { getCacheStats, clearCache, BROWSER_CACHE_DIRS };
