'use strict';

/**
 * Ehentai-Tag 插件后端。
 *
 * 公共 E-Hentai API（gsearch → gdata）免登录获取 title / title_jpn / tags / thumb / filecount，
 * 按三级顺序匹配本地作品：① 英文全名精确 ② 日文全名精确 ③ 候选弹窗人工确认；
 * 三级都必须通过页数一致校验（filecount 与本地 pageCount 最多差 1 页）。
 *
 * 只在被 plugin-manager 加载（显式启用）时生效；缺省不加载、不联网。
 * 作为 enrich() 的回退注册：禁漫抓取成功时根本不会调用到这里。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('../../src/store');
const { japaneseTitleOf } = require('../../src/title-jpn');
const { toSimplified } = require('../../src/zh-convert');
const { tagKey } = require('../../src/tag-normalize');
const { nowISO } = require('../../src/util');
const { parseFolderName } = require('../../src/scanner');
const { clearFailedFlag, writeFailureList } = require('../../src/failed');

const API_URL = process.env.ICEDAY_EH_API_BASE || 'https://api.e-hentai.org/api.php';
// E-Hentai 公共 API 没有搜索方法（gsearch 返回 Unsupported method provided）：
// 搜索必须抓搜索页 HTML 拿 gid/token，再用 gdata 按 gid 批量取详情。
const SEARCH_URL = process.env.ICEDAY_EH_SEARCH_BASE || 'https://e-hentai.org/';
// 搜索页 HTML 经代理加载较慢（实测首字节 6-7 秒），超时需留足余量。
const REQUEST_TIMEOUT_MS = Number(process.env.ICEDAY_EH_TIMEOUT_MS) || 30000;
const SEARCH_TIMEOUT_MS = Number(process.env.ICEDAY_EH_SEARCH_TIMEOUT_MS) || REQUEST_TIMEOUT_MS;
const REQUEST_GAP_MS = process.env.ICEDAY_EH_GAP_MS !== undefined ? Number(process.env.ICEDAY_EH_GAP_MS) : 350;
const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 50;
const MAX_CANDIDATES = 8;
const MAX_GSEARCH = 25;
const PAGE_TOLERANCE = 1;
const HASH_MAX_DISTANCE = 8;

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const NS_FIELD = {
  artist: 'authors',
  character: 'characters',
  parody: 'works',
  manga: 'works',
  female: 'tags',
  male: 'tags',
  mixed: 'tags',
  other: 'tags',
  language: 'tags'
};

let dictionary = null;
function loadDictionary() {
  if (dictionary) return dictionary;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'tags.zh.json'), 'utf8'));
    dictionary = raw && raw.namespaces && typeof raw.namespaces === 'object' ? raw.namespaces : {};
  } catch (e) {
    console.error('[Ehentai-Tag] 加载离线标签词库失败：', e.message);
    dictionary = {};
  }
  return dictionary;
}

/** namespace + 原始英文标签 → 中文；查不到返回空串（调用方保留英文原文）。 */
function translateTag(namespace, tag) {
  const ns = String(namespace || '').toLowerCase();
  const map = loadDictionary()[ns];
  if (!map) return '';
  const raw = String(tag || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const key = raw.toLowerCase();
  return map[key] || map[key.normalize('NFKC')] || '';
}

function fieldForNamespace(ns) {
  return NS_FIELD[String(ns || '').toLowerCase()] || 'tags';
}

function getFetch() {
  try {
    if (process.versions.electron) {
      const { net } = require('electron');
      if (net && typeof net.fetch === 'function') return net.fetch.bind(net);
    }
  } catch (_) { /* 非 Electron */ }
  return typeof global.fetch === 'function' ? global.fetch : null;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

let lastRequestAt = 0;
async function pace() {
  if (!REQUEST_GAP_MS) return;
  const wait = REQUEST_GAP_MS - (Date.now() - lastRequestAt);
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

function hardError(message, code) {
  const e = new Error(message);
  e.hard = true;
  e.code = code || '';
  return e;
}

/** POST 到 E-Hentai 公共 API；网络/超时/5xx/403/429 标记 hard（触发本次联网熔断）。 */
async function ehApi(payload) {
  const fn = getFetch();
  if (typeof fn !== 'function') throw hardError('当前运行环境不支持网络请求');
  await pace();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fn(API_URL, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'User-Agent': UA,
        'Referer': 'https://e-hentai.org/'
      },
      body: JSON.stringify(payload)
    });
    if (!res || !res.ok) {
      const st = res ? res.status : 0;
      const err = new Error('HTTP ' + (st || '无响应'));
      err.hard = st === 0 || st === 403 || st === 429 || st >= 500;
      throw err;
    }
    const json = await res.json();
    if (json && json.error) {
      if (/no hits/i.test(String(json.error))) return { gallery: [], gmetadata: [] };
      const err = new Error(String(json.error));
      err.hard = false;
      throw err;
    }
    return json || {};
  } catch (e) {
    if (e && e.name === 'AbortError') throw hardError('请求超时（' + Math.round(REQUEST_TIMEOUT_MS / 1000) + ' 秒）');
    if (e && (e.hard === true || e.hard === false)) throw e;
    const netCode = (e && e.code) || (e && e.cause && e.cause.code) || '';
    if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNRESET'].includes(netCode)) {
      throw hardError('网络不可用（' + netCode + '）');
    }
    throw hardError((e && e.message) || '网络请求失败');
  } finally { clearTimeout(timer); }
}

function parseTagItem(item) {
  if (typeof item === 'string') {
    const i = item.indexOf(':');
    if (i > 0) return { namespace: item.slice(0, i).trim(), tag: item.slice(i + 1).trim() };
    const j = item.indexOf(' ');
    return { namespace: j > 0 ? item.slice(0, j).trim() : 'other', tag: j > 0 ? item.slice(j + 1).trim() : item.trim() };
  }
  if (item && typeof item === 'object') {
    return {
      namespace: String(item.namespace || item.ns || item.type || 'other').trim(),
      tag: String(item.tag || item.name || item.value || '').trim()
    };
  }
  return null;
}

function normalizeGallery(item, fallback) {
  const src = Object.assign({}, fallback || {}, item || {});
  const gid = String(src.gid || '').trim();
  const token = String(src.token || '').trim();
  if (!gid || !token) return null;
  const rawTags = Array.isArray(src.tags) ? src.tags : [];
  const tags = rawTags.map(parseTagItem).filter(t => t && t.tag);
  return {
    gid,
    token,
    title: String(src.title || '').trim(),
    title_jpn: String(src.title_jpn || '').trim(),
    category: String(src.category || ''),
    thumb: String(src.thumb || src.thumbnail || '').trim(),
    filecount: Number(src.filecount) || 0,
    tags
  };
}

/**
 * 抓 E-Hentai 搜索页 HTML，提取每部作品的 gid/token + 标题 + 缩略图（作 fallback）。
 * 走 getFetch()（Electron net.fetch 跟随系统代理），与 ehApi 共用限流。
 */
async function fetchSearchPage(query) {
  const fn = getFetch();
  if (typeof fn !== 'function') throw hardError('当前运行环境不支持网络请求');
  await pace();
  // E-Hentai 的搜索参数名是 f_search（q 会被忽略、退回默认首页列表）。
  const url = SEARCH_URL.replace(/\/+$/, '') + '/?f_search=' + encodeURIComponent(query);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SEARCH_TIMEOUT_MS);
  try {
    const res = await fn(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml' }
    });
    if (!res || !res.ok) {
      const st = res ? res.status : 0;
      throw hardError('搜索页 HTTP ' + (st || '无响应'));
    }
    const html = await res.text();
    if (/<title[^>]*>\s*(?:Just a moment|Attention Required|403 Forbidden)/i.test(html.slice(0, 4000))
      || /cf-chl-/i.test(html.slice(0, 4000))) {
      throw hardError('E-Hentai 触发了安全验证页，请在抓取窗口过一次验证后再试');
    }
    const out = [];
    const seen = new Set();
    const linkRe = /\/g\/(\d+)\/([0-9a-f]+)\//gi; // 主入口 /g/{gid}/{token}/
    let m;
    while ((m = linkRe.exec(html)) !== null) {
      const gid = m[1], token = m[2];
      if (seen.has(gid)) continue;
      seen.add(gid);
      out.push({ gid, token, title: '', thumb: '' });
    }
    // img 的 title/alt 补英文名 + src 补缩略图（与链接同序，仅作 fallback）。
    const imgRe = /<img[^>]*\b(?:title|alt)="([^"]+)"[^>]*\bsrc="(https:[^"]+)"[^>]*>/gi;
    const imgs = [];
    while ((m = imgRe.exec(html)) !== null) imgs.push({ title: decodeHtml(m[1]), thumb: m[2] });
    out.forEach((x, i) => { if (imgs[i]) { x.title = imgs[i].title; x.thumb = imgs[i].thumb; } });
    return out.slice(0, MAX_GSEARCH);
  } catch (e) {
    if (e && e.name === 'AbortError') throw hardError('搜索页请求超时（' + Math.round(SEARCH_TIMEOUT_MS / 1000) + ' 秒）');
    if (e && e.hard) throw e;
    throw hardError((e && e.message) || '搜索页请求失败');
  } finally { clearTimeout(timer); }
}

function decodeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ');
}

/** 抓搜索页拿候选 gid/token，再 gdata 按 gidlist 取完整字段。 */
async function searchGalleries(query) {
  const q = String(query || '').replace(/[\r\n]+/g, ' ').trim();
  if (!q) return [];
  const picked = await fetchSearchPage(q);
  if (!picked.length) return [];
  const withToken = picked.filter(x => x.token);
  if (!withToken.length) return [];
  await pace();
  const gres = await ehApi({
    method: 'gdata',
    gidlist: withToken.map(x => [Number(x.gid) || x.gid, x.token]),
    namespace: 1
  });
  const metaList = Array.isArray(gres.gmetadata) ? gres.gmetadata : [];
  const byGid = new Map(metaList.map(m => [String(m && m.gid || ''), m]));
  const out = [];
  for (const p of withToken) {
    const meta = byGid.get(p.gid);
    const fallback = { title: p.title, title_jpn: '', thumb: p.thumb, filecount: 0, tags: [] };
    const g = normalizeGallery(meta, meta ? {} : fallback);
    if (g && g.gid) out.push(g);
  }
  return out;
}

/** 标题归一：NFKC + 繁简归一 + 小写 + 去标点 + 折叠空白。 */
function normTitle(raw) {
  return toSimplified(String(raw == null ? '' : raw).normalize('NFKC').toLowerCase())
    .replace(/[\p{P}\p{S}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function pagesMatch(gallery, comic) {
  const want = Number(comic && comic.pageCount);
  const got = Number(gallery && (gallery.filecount !== undefined ? gallery.filecount : gallery.pages));
  if (!Number.isFinite(want) || want <= 0 || !Number.isFinite(got) || got <= 0) return false;
  return Math.abs(want - got) <= PAGE_TOLERANCE;
}

function localNamesOf(comic) {
  const names = [];
  const add = v => { const s = String(v || '').trim(); if (s && !names.includes(s)) names.push(s); };
  add(comic.title);
  add(comic.folderName);
  if (comic.folderName) {
    try { add(parseFolderName(comic.folderName).title); } catch (_) {}
  }
  return names;
}

function searchQueriesOf(comic) {
  const names = localNamesOf(comic);
  const queries = [];
  for (const n of names) {
    if (n && !queries.includes(n)) queries.push(n);
  }
  // 去掉标点的备用查询（E-Hentai 搜索对特殊符号敏感）
  const alt = String(comic.title || '').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (alt && !queries.includes(alt)) queries.push(alt);
  return queries.slice(0, 2);
}

/** 在候选里挑「唯一 + 页数一致」的精确命中；多个歧义则返回 null 交给三级确认。 */
function pickExact(candidates, localNames, field, comic) {
  const keys = new Set(localNames.map(normTitle).filter(Boolean));
  if (!keys.size) return null;
  const hits = candidates.filter(c => {
    const key = normTitle(c[field]);
    return key && keys.has(key) && pagesMatch(c, comic);
  });
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) {
    const exact = hits.filter(c => Number(c.filecount) === Number(comic.pageCount));
    if (exact.length === 1) return exact[0];
  }
  return null;
}

function matchCandidates(comic, candidates) {
  const locals = localNamesOf(comic);
  const en = pickExact(candidates, locals, 'title', comic);
  if (en) return { tier: 1, gallery: en };
  const jp = pickExact(candidates, locals, 'title_jpn', comic);
  if (jp) return { tier: 2, gallery: jp };
  return { tier: 3, gallery: null, candidates: candidates.slice(0, MAX_CANDIDATES) };
}

function ensureAlias(field, alias, canonical) {
  const a = String(alias || '').trim(), c = String(canonical || '').trim();
  if (!a || !c || a === c) return;
  const ak = tagKey(a);
  if (!ak || ak === tagKey(c)) return;
  if (store.tagAliases.some(x => x.field === field && tagKey(x.alias) === ak && String(x.canonical || '').trim() === c)) return;
  try { store.rememberTagAlias(field, a, c); } catch (_) {}
}

/** 把 E-Hentai gallery 的标签翻译成中文并按 namespace 映射到四类字段；英文登记为别名。 */
function buildMeta(gallery) {
  const meta = { tags: [], authors: [], characters: [], works: [] };
  for (const t of (gallery.tags || [])) {
    const ns = String(t.namespace || '').toLowerCase();
    const raw = String(t.tag || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    if (!raw) continue;
    const field = fieldForNamespace(ns);
    const zh = translateTag(ns, raw);
    const name = zh || raw;
    if (zh && zh !== raw) ensureAlias(field, raw, zh);
    if (!meta[field].includes(name)) meta[field].push(name);
  }
  return meta;
}

function bindings() {
  if (!store.data.ehBindings || typeof store.data.ehBindings !== 'object' || Array.isArray(store.data.ehBindings)) {
    store.data.ehBindings = {};
  }
  return store.data.ehBindings;
}

function bindingOf(comic) {
  if (!comic || !comic.id) return null;
  const b = bindings()[comic.id];
  return b && b.gid ? b : null;
}

function saveBinding(comic, gallery, via) {
  bindings()[comic.id] = {
    gid: String(gallery.gid),
    token: String(gallery.token || ''),
    via: via || 'manual',
    boundAt: nowISO()
  };
}

/** 命中后写元数据 + 日文标题改名 + 绑定关系。改名失败只记日志，不影响元数据。 */
function applyGallery(comic, gallery, via, options = {}) {
  const api = require('../../src/api-shared');
  const meta = buildMeta(gallery);
  api.applyFetched(comic, meta, 'ehentai', { replaceLists: true });

  // 日文标题：只产出名字，命中校验后才改名；不绕过 renameComicFolderToTitle。
  const prevTitle = String(comic.title || '').trim();
  const jp = japaneseTitleOf(gallery.title_jpn || '', { code: comic.code, fallbackTitle: prevTitle || comic.folderName || '' });
  if (jp.changed && jp.title && jp.title !== prevTitle) {
    // 原中文/英文名保留到 altTitle 供搜索；不覆盖用户已有的中文别名数据。
    if (prevTitle && !comic.altTitle) comic.altTitle = prevTitle;
    comic.title = jp.title;
    if (!comic.isBundle) {
      try { api.renameComicFolderToTitle(comic, jp.title); }
      catch (e) { console.error('[Ehentai-Tag] 重命名文件夹失败（元数据已保留）：', e && e.message); }
    }
  }
  comic.metaSource = 'ehentai';
  comic.ehGid = String(gallery.gid);
  comic.ehToken = String(gallery.token || '');
  comic.ehMatchedBy = via;
  if (gallery.title_jpn) comic.ehTitleJpn = gallery.title_jpn;
  comic.metaFetchedAt = nowISO();
  delete comic.ehNote;
  // 之前因未抓取/抓取失败进了失败库，Ehentai 命中后自动移出失败栏。
  const clearedFailed = clearFailedFlag(comic);
  saveBinding(comic, gallery, via);
  if (options.save && store.comics.includes(comic)) {
    try { store.save(); } catch (_) {}
    if (clearedFailed) { try { writeFailureList(); } catch (_) {} }
  }
  return comic;
}

/* ---------------- 候选确认队列（仅内存，取消零写入） ---------------- */
const pending = new Map();

function prunePending() {
  const now = Date.now();
  for (const [id, p] of [...pending.entries()]) {
    if (now - p.createdAt > PENDING_TTL_MS) pending.delete(id);
  }
  while (pending.size > MAX_PENDING) {
    const oldest = [...pending.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
    if (!oldest) break;
    pending.delete(oldest[0]);
  }
}

function pendingForComic(comicId) {
  prunePending();
  for (const p of pending.values()) if (p.comicId === comicId) return p;
  return null;
}

function addPending(comic, candidates) {
  prunePending();
  const existing = pendingForComic(comic.id);
  if (existing) return existing;
  const id = crypto.randomBytes(8).toString('hex');
  const entry = {
    id,
    comicId: comic.id,
    comicTitle: comic.title || comic.folderName || comic.id,
    pageCount: Number(comic.pageCount) || 0,
    createdAt: Date.now(),
    candidates: candidates.slice(0, MAX_CANDIDATES).map(c => ({
      gid: String(c.gid), token: String(c.token || ''),
      title: c.title || '', title_jpn: c.title_jpn || '',
      filecount: Number(c.filecount) || 0,
      thumb: c.thumb || '', category: c.category || '', tags: c.tags || []
    }))
  };
  pending.set(id, entry);
  return entry;
}

function publicPending(p) {
  return {
    id: p.id,
    comicId: p.comicId,
    comicTitle: p.comicTitle,
    pageCount: p.pageCount,
    coverUrl: '/thumb?id=' + encodeURIComponent(p.comicId),
    candidates: p.candidates.map((c, i) => ({
      index: i,
      gid: c.gid,
      enTitle: c.title,
      jpTitle: c.title_jpn,
      pages: c.filecount,
      pagesMatch: Math.abs(Number(p.pageCount) - Number(c.filecount)) <= PAGE_TOLERANCE && p.pageCount > 0 && c.filecount > 0,
      thumbUrl: c.thumb ? `/api/ehentai-tag/thumb?pid=${encodeURIComponent(p.id)}&i=${i}` : ''
    }))
  };
}

/* ---------------- 批量抓取（设置页「批量抓取元数据 Ehentai」） ---------------- */
const batchState = {
  running: false, total: 0, done: 0, updated: 0, pendingConfirm: 0, notFound: 0, failed: 0,
  errors: [], recent: [], startedAt: '', startedMs: 0, aborted: '', canceled: false,
  cancelRequested: false, scope: 'pending', current: ''
};

function manualTagged(comic) {
  return comic && comic.metaSource === 'manual' && (comic.tags || []).length > 0;
}
/** 可参与批量匹配的作品：未失联、不在检视库、非合集（含合集成员）、有页数、禁漫已抓取成功的不碰。
 *  抓取失败库里的作品也纳入（尤其是没有禁漫号、只能靠 Ehentai 补全的作品），成功后自动移出失败栏。 */
function batchEligible(comic) {
  return !!comic && !comic.lost && !comic.inDuplicates && !comic.isBundle
    && !comic.inBundleId && !manualTagged(comic) && Number(comic.pageCount) > 0
    && comic.metaSource !== 'online';
}
/** 待抓取：本地/未联网且没有 Ehentai 结果的作品。 */
function batchPendingTargets() {
  return store.comics.filter(c => batchEligible(c) && c.metaSource !== 'ehentai' && !c.ehGid);
}
/** 全部：重抓全库符合条件的非禁漫作品（含已抓过 Ehentai 的）。 */
function batchAllTargets() {
  return store.comics.filter(c => batchEligible(c));
}

function batchStatus() {
  const elapsedMs = batchState.running && batchState.startedMs ? Date.now() - batchState.startedMs : 0;
  const speed = elapsedMs > 2000 && batchState.done ? batchState.done / (elapsedMs / 1000) : 0;
  const remaining = speed > 0 && batchState.total > batchState.done
    ? Math.ceil((batchState.total - batchState.done) / speed) : 0;
  return {
    running: batchState.running, total: batchState.total, done: batchState.done,
    updated: batchState.updated, pendingConfirm: batchState.pendingConfirm,
    notFound: batchState.notFound, failed: batchState.failed,
    errors: batchState.errors.slice(-5), recent: batchState.recent.slice(-6),
    startedAt: batchState.startedAt, aborted: batchState.aborted || '', canceled: batchState.canceled,
    scope: batchState.scope || 'pending', current: batchState.current || '',
    elapsedMs, speed: Number(speed.toFixed(2)), etaSec: remaining,
    pending: batchPendingTargets().length, allPending: batchAllTargets().length
  };
}

async function runBatchFetch(targets) {
  let lastSaveAt = Date.now();
  const flush = force => {
    if (force || Date.now() - lastSaveAt >= 1500) {
      try { store.save(); } catch (_) {}
      lastSaveAt = Date.now();
    }
  };
  const pushRecent = item => {
    batchState.recent.push(item);
    if (batchState.recent.length > 12) batchState.recent = batchState.recent.slice(-12);
  };
  for (const c of targets) {
    if (batchState.cancelRequested) {
      batchState.canceled = true; batchState.aborted = '已手动取消';
      break;
    }
    if (!store.comics.includes(c)) continue;
    const label = c.title || c.folderName || c.id;
    batchState.current = label;
    const startedMs = Date.now();
    try {
      const queries = searchQueriesOf(c);
      if (!queries.length) {
        batchState.notFound++;
        pushRecent({ ok: false, title: label, ms: Date.now() - startedMs, detail: '没有可检索的作品名' });
      } else {
        let candidates = [];
        for (const q of queries) {
          candidates = await searchGalleries(q);
          if (candidates.length) break;
        }
        if (!candidates.length) {
          batchState.notFound++;
          pushRecent({ ok: false, title: label, ms: Date.now() - startedMs, detail: 'Ehentai 未找到匹配作品' });
        } else {
          const match = matchCandidates(c, candidates);
          if (match.tier === 1 || match.tier === 2) {
            applyGallery(c, match.gallery, match.tier === 1 ? 'en' : 'jp', { save: false });
            batchState.updated++;
            pushRecent({ ok: true, title: label, ms: Date.now() - startedMs,
              detail: `已匹配（${match.tier === 1 ? '英文全名' : '日文全名'}）：${match.gallery.title || match.gallery.gid}` });
          } else if (pendingForComic(c.id)) {
            batchState.pendingConfirm++;
            pushRecent({ ok: true, title: label, ms: Date.now() - startedMs, detail: '候选已在待确认队列中' });
          } else {
            addPending(c, match.candidates);
            batchState.pendingConfirm++;
            pushRecent({ ok: true, title: label, ms: Date.now() - startedMs, detail: '已加入候选确认，等待你在弹窗里点选' });
          }
        }
      }
    } catch (e) {
      const err = (e && e.message) || '请求失败';
      batchState.failed++;
      batchState.errors.push({ id: c.id, title: label, error: err });
      pushRecent({ ok: false, title: label, ms: Date.now() - startedMs, detail: err });
      // 网络/站点级失控：一次就熔断本次剩余批量，保留已抓到的结果。
      if (e && e.hard) { batchState.aborted = err; break; }
    }
    batchState.done++;
    flush();
  }
  batchState.current = '';
  batchState.running = false;
  flush(true);
  try { writeFailureList(); } catch (_) {}
}

function startBatchFetch(targets, scope) {
  Object.assign(batchState, {
    running: true, total: targets.length, done: 0, updated: 0, pendingConfirm: 0, notFound: 0, failed: 0,
    errors: [], recent: [], startedAt: nowISO(), startedMs: Date.now(),
    aborted: '', canceled: false, cancelRequested: false, scope, current: ''
  });
  runBatchFetch(targets).catch(e => {
    batchState.running = false;
    batchState.aborted = (e && e.message) || '批量抓取异常';
  });
  return { started: true, total: targets.length, scope };
}

/* ---------------- enrich 回退入口 ---------------- */
function create(ctx = {}) {
  const register = ctx && typeof ctx.registerEnrichFallback === 'function' ? ctx.registerEnrichFallback : null;

  async function enrichFallback(comic, ec = {}) {
    if (!comic || !comic.id) return false;
    const settings = ec.settings || store.settings || {};
    if (!settings.onlineMetadata) return false;
    // 已绑定过的不重复搜索；已有 Ehentai 元数据也不重复。
    if (bindingOf(comic) || comic.metaSource === 'ehentai') return false;
    if (pendingForComic(comic.id)) return false;
    const queries = searchQueriesOf(comic);
    if (!queries.length) {
      comic.ehNote = 'Ehentai 跳过：没有可检索的作品名';
      return false;
    }
    let candidates = [];
    let lastErr = null;
    try {
      for (const q of queries) {
        candidates = await searchGalleries(q);
        if (candidates.length) break;
      }
    } catch (e) {
      lastErr = e;
      comic.ehNote = 'Ehentai 网络失败已跳过：' + ((e && e.message) || '请求失败');
      if (e && e.hard && typeof ec.onBlocked === 'function') {
        try { ec.onBlocked('ehentai:' + ((e && e.message) || 'network')); } catch (_) {}
      }
      return false;
    }
    if (!candidates.length) {
      comic.ehNote = 'Ehentai 未找到匹配作品';
      return false;
    }
    const match = matchCandidates(comic, candidates);
    if (match.tier === 1 || match.tier === 2) {
      applyGallery(comic, match.gallery, match.tier === 1 ? 'en' : 'jp', { save: !ec.deferSave });
      return true;
    }
    // 三级：只登记候选，不改作品任何字段；用户点选后才绑定，取消零写入。
    addPending(comic, match.candidates);
    return false;
  }

  /**
   * 详情页「Ehentai 抓取」单部入口：与 enrichFallback 共用匹配逻辑，但忽略
   * 「已绑定 / 已抓过 / 已在候选队列」的跳过保护——用户在详情页显式点抓取，
   * 就是要求对这一部重新检索。返回结构化结果，供前端提示；三级候选只登记、
   * 不写字段，弹窗由既有轮询负责。
   */
  async function fetchOneForDetail(comic, ec = {}) {
    if (!comic || !comic.id) return { ok: false, reason: '作品不存在' };
    if (comic.lost) return { ok: false, reason: '作品已失联，无法写入元数据' };
    const settings = ec.settings || store.settings || {};
    if (!settings.onlineMetadata) return { ok: false, reason: '请先在设置里开启在线抓取元数据' };
    const queries = searchQueriesOf(comic);
    if (!queries.length) return { ok: false, reason: '没有可检索的作品名（标题为空）' };

    let candidates = [];
    let lastErr = null;
    try {
      for (const q of queries) {
        candidates = await searchGalleries(q);
        if (candidates.length) break;
      }
    } catch (e) {
      lastErr = e;
      if (e && e.hard && typeof ec.onBlocked === 'function') {
        try { ec.onBlocked('ehentai:' + ((e && e.message) || 'network')); } catch (_) {}
      }
      return { ok: false, reason: 'Ehentai 网络失败：' + ((e && e.message) || '请求失败') };
    }
    if (!candidates.length) {
      // 网络本身报错但被 searchGalleries 吞成空时，给出更准确的提示。
      return { ok: false, reason: lastErr ? ('Ehentai 检索失败：' + (lastErr.message || '请求失败')) : 'Ehentai 未找到匹配作品' };
    }

    const match = matchCandidates(comic, candidates);
    if (match.tier === 1 || match.tier === 2) {
      applyGallery(comic, match.gallery, match.tier === 1 ? 'en' : 'jp', { save: true });
      return { ok: true, updated: true, via: match.tier === 1 ? 'en' : 'jp', title: comic.title, comic: apiPublic(comic) };
    }
    // 三级：登记候选，交给既有轮询弹窗；返回 pendingId 方便前端立即弹。
    const entry = addPending(comic, match.candidates);
    return { ok: true, updated: false, pending: true, pendingId: entry.id, candidates: entry.candidates.length };
  }

  function apiPublic(c) {
    const api = require('../../src/api-shared');
    return api.publicComic(c, true);
  }

  async function handle(req, res, u, body) {
    const p = u.pathname;
    const method = req.method.toUpperCase();
    if (!p.startsWith('/api/ehentai-tag/')) return false;
    const api = require('../../src/api-shared');
    const { sendJson } = require('../../src/util');

    if (p === '/api/ehentai-tag/status' && method === 'GET') {
      const dict = loadDictionary();
      sendJson(res, 200, {
        ok: true,
        apiUrl: API_URL,
        dictionaryNamespaces: Object.keys(dict),
        dictionaryEntries: Object.values(dict).reduce((n, m) => n + Object.keys(m || {}).length, 0),
        pendingCount: [...pending.values()].length,
        hashThreshold: HASH_MAX_DISTANCE
      });
      return true;
    }

    if (p === '/api/ehentai-tag/pending' && method === 'GET') {
      prunePending();
      const list = [...pending.values()].sort((a, b) => a.createdAt - b.createdAt).map(publicPending);
      sendJson(res, 200, { pending: list });
      return true;
    }

    // 详情页「Ehentai 抓取」：对单部作品强制重新检索并写回（或登记候选待确认）。
    if (p === '/api/ehentai-tag/fetch' && method === 'POST') {
      const id = String(body.comicId || body.id || '').trim();
      const comic = id ? store.comic(id) : null;
      if (!comic) { sendJson(res, 404, { error: '作品不存在' }); return true; }
      try {
        const r = await fetchOneForDetail(comic, { settings: store.settings });
        sendJson(res, 200, r);
      } catch (e) {
        sendJson(res, 400, { ok: false, reason: 'Ehentai 抓取失败：' + ((e && e.message) || '未知错误') });
      }
      return true;
    }

    if (p === '/api/ehentai-tag/bind' && method === 'POST') {
      const pid = String(body.pendingId || '').trim();
      const entry = pending.get(pid);
      if (!entry) { sendJson(res, 404, { error: '候选确认已过期或不存在' }); return true; }
      if (body.cancel) {
        pending.delete(pid);
        sendJson(res, 200, { ok: true, canceled: true });
        return true;
      }
      const gid = String(body.gid || '').trim();
      const cand = entry.candidates.find(c => String(c.gid) === gid);
      if (!cand) { sendJson(res, 400, { error: '候选不存在' }); return true; }
      const comic = store.comic(entry.comicId);
      if (!comic) { sendJson(res, 404, { error: '作品不存在' }); return true; }
      if (!pagesMatch(cand, comic)) {
        sendJson(res, 400, {
          error: `页数不一致（本地 ${comic.pageCount} 页，Ehentai ${cand.filecount} 页），已拒绝绑定`
        });
        return true;
      }
      if (comic.lost) { sendJson(res, 400, { error: '作品已失联，无法写入元数据' }); return true; }
      applyGallery(comic, cand, 'manual', { save: false });
      store.upsertComic(comic);
      pending.delete(pid);
      try { writeFailureList(); } catch (_) {}
      sendJson(res, 200, { ok: true, comic: api.publicComic(comic, true), gid: String(cand.gid) });
      return true;
    }

    if (p === '/api/ehentai-tag/thumb' && method === 'GET') {
      const pid = String(u.searchParams.get('pid') || '');
      const idx = Number(u.searchParams.get('i'));
      const entry = pending.get(pid);
      const cand = entry && Number.isInteger(idx) ? entry.candidates[idx] : null;
      const url = cand && cand.thumb;
      if (!url || !/^https?:\/\//i.test(url)) { res.writeHead(404); res.end('Not found'); return true; }
      const fn = getFetch();
      if (typeof fn !== 'function') { res.writeHead(404); res.end('Not found'); return true; }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        const r = await fn(url, {
          signal: ctrl.signal, redirect: 'follow',
          headers: { 'User-Agent': UA, 'Referer': 'https://e-hentai.org/', 'Accept': 'image/*,*/*;q=0.8' }
        });
        if (!r || !r.ok) { res.writeHead(404); res.end('Not found'); return true; }
        const buf = Buffer.from(await r.arrayBuffer());
        if (!buf.length || buf.length > 8 * 1024 * 1024) { res.writeHead(413); res.end('Too large'); return true; }
        const type = String(r.headers && r.headers.get ? r.headers.get('content-type') : '') || '';
        res.writeHead(200, {
          'Content-Type': /^image\//i.test(type) ? type : 'image/jpeg',
          'Content-Length': buf.length,
          'Cache-Control': 'no-store'
        });
        res.end(buf);
      } catch (_) {
        res.writeHead(404); res.end('Not found');
      } finally { clearTimeout(timer); }
      return true;
    }

    if (p === '/api/ehentai-tag/batch-status' && method === 'GET') {
      prunePending();
      sendJson(res, 200, batchStatus());
      return true;
    }

    if (p === '/api/ehentai-tag/batch-fetch' && method === 'POST') {
      if (batchState.running) { sendJson(res, 409, { error: 'Ehentai 批量抓取正在进行中' }); return true; }
      if (!store.settings.onlineMetadata) {
        sendJson(res, 400, { error: '请先在设置里开启在线抓取元数据，再开始批量抓取 Ehentai' });
        return true;
      }
      const scope = body.scope === 'all' ? 'all' : 'pending';
      const targets = scope === 'all' ? batchAllTargets() : batchPendingTargets();
      if (!targets.length) {
        sendJson(res, 200, {
          started: false, total: 0, scope,
          message: scope === 'all'
            ? '没有可重抓的作品（禁漫已抓取成功、失联、合集与手动标注过的作品会跳过）'
            : '没有待抓取的作品（已抓过 Ehentai、禁漫抓取成功、失联与手动标注过的作品会跳过）'
        });
        return true;
      }
      sendJson(res, 200, startBatchFetch(targets, scope));
      return true;
    }

    if (p === '/api/ehentai-tag/batch-cancel' && method === 'POST') {
      if (!batchState.running) { sendJson(res, 200, { canceled: false, message: '当前没有正在进行的 Ehentai 批量抓取' }); return true; }
      batchState.cancelRequested = true;
      sendJson(res, 200, { canceled: true, message: '已请求取消，当前这一部处理完后即停止' });
      return true;
    }
    return false;
  }

  if (register) register(enrichFallback);

  return {
    handle,
    enrichFallback,
    // 供专项脚本直接验证的纯函数/内部能力（不暴露到网络接口）。
    debug: {
      translateTag, buildMeta, matchCandidates, normTitle, pagesMatch,
      fieldForNamespace, japaneseTitleOf, searchGalleries, applyGallery, fetchOneForDetail, fetchSearchPage,
      dictionarySize: () => Object.values(loadDictionary()).reduce((n, m) => n + Object.keys(m || {}).length, 0),
      pendingSize: () => pending.size,
      clearPending: () => pending.clear()
    }
  };
}

module.exports = create;
