'use strict';

/**
 * 插件管理器（支持多个插件包）。
 * 插件是 plugins/<目录>/ 里的独立目录，必须有 plugin.json；目录存在即「已安装」。
 * 是否加载由 data/plugin-state.json 里的 enabled 控制，缺省为 true。
 * 删除会移除整个插件目录及相关 zip，并清掉状态；本模块只做扫描 / 启停 / 删除 / 资源服务 / 后端分发。
 * 具体功能代码在前端插件目录内，核心只保留加载入口与极少量接入点。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { pathBytes } = require('./util');
const disclaimer = require('./plugin-disclaimer');

const ROOT = path.join(__dirname, '..');
const PLUGINS_DIR = path.join(ROOT, 'plugins');
const STATE_FILE = path.join(ROOT, 'data', 'plugin-state.json');
const PLUGIN_ID = 'JMComic-Tag-Skill';
const HARMONY_ID = 'harmony-mode';
const SCREEN_LOCK_ID = 'screen-lock';
const BLOOM_ID = 'breath-bloom';
const EHENTAI_ID = 'Ehentai-Tag';
const DLSITE_ID = 'dlsite-link';
const DUPREVIEW_ID = 'duplicate-review';
const PLUGIN_DIR = path.join(PLUGINS_DIR, PLUGIN_ID);
// 插件商店数据放在专用分支 plugin-store：index.json + 每个插件一个平铺 zip。
const STORE_BRANCH = 'plugin-store';
const STORE_RAW_BASE = `https://raw.githubusercontent.com/toalex226/IceDay/${STORE_BRANCH}/`;
const STORE_CDN_BASE = `https://cdn.jsdelivr.net/gh/toalex226/IceDay@${STORE_BRANCH}/`;
const STORE_INDEX_URLS = [STORE_RAW_BASE + 'index.json', STORE_CDN_BASE + 'index.json'];
const STORE_TIMEOUT = 6000;
const STORE_TTL = 5 * 60 * 1000;
const DOWNLOAD_URL = STORE_RAW_BASE + PLUGIN_ID + '.zip';
const DOWNLOAD_TIMEOUT = 30000;
const MAX_ZIP = 20 * 1024 * 1024;
const PLUGIN_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const ZIP_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.zip$/;

const KNOWN = {
  [PLUGIN_ID]: {
    name: 'JMComic-Tag-Skill',
    description: '禁漫号抓取与批量抓取。',
    downloadUrl: STORE_RAW_BASE + PLUGIN_ID + '.zip',
    fallbackUrl: STORE_CDN_BASE + PLUGIN_ID + '.zip'
  },
  [HARMONY_ID]: {
    name: '和谐模式',
    description: '和谐模式开关、密码与豁免标签。',
    downloadUrl: STORE_RAW_BASE + HARMONY_ID + '.zip',
    fallbackUrl: STORE_CDN_BASE + HARMONY_ID + '.zip'
  },
  [SCREEN_LOCK_ID]: {
    name: '锁屏',
    description: '立即锁屏、可选密码解锁与自动锁屏。',
    downloadUrl: STORE_RAW_BASE + SCREEN_LOCK_ID + '.zip',
    fallbackUrl: STORE_CDN_BASE + SCREEN_LOCK_ID + '.zip'
  },
  [BLOOM_ID]: {
    name: '呼吸柔雾背景色',
    description: '10 组柔雾渐变背景色，内容区与左栏独立选择。',
    downloadUrl: STORE_RAW_BASE + BLOOM_ID + '.zip',
    fallbackUrl: STORE_CDN_BASE + BLOOM_ID + '.zip'
  },
  [EHENTAI_ID]: {
    name: 'Ehentai-Tag',
    description: '按作品名匹配 E-Hentai，写入标签与日文标题。',
    downloadUrl: STORE_RAW_BASE + EHENTAI_ID + '.zip',
    fallbackUrl: STORE_CDN_BASE + EHENTAI_ID + '.zip'
  },
  [DLSITE_ID]: {
    name: 'DLsite 正版链接',
    description: '按日文作品名搜索 DLsite，人工确认后为详情页提供正版商品页链接。',
    downloadUrl: STORE_RAW_BASE + DLSITE_ID + '.zip',
    fallbackUrl: STORE_CDN_BASE + DLSITE_ID + '.zip'
  },
  [DUPREVIEW_ID]: {
    name: '重复检视库',
    description: '重复作品检测与检视库：并排比对、编辑、移回、替换与删除。',
    downloadUrl: STORE_RAW_BASE + DUPREVIEW_ID + '.zip',
    fallbackUrl: STORE_CDN_BASE + DUPREVIEW_ID + '.zip'
  }
};

let ctx = null;
let stateCache = null;
const handlerCache = new Map();
/** 插件商店目录缓存：{ items, source, fetchedAt, fetchedAtMs, error }。 */
let storeCache = null;
let storePromise = null;
/** 插件注册的在线抓取回退：pluginId -> fn(comic, ctx)（如 Ehentai-Tag）。 */
const enrichFallbacks = new Map();

function getFetch() {
  try {
    if (process.versions.electron) {
      const { net } = require('electron');
      if (net && typeof net.fetch === 'function') return net.fetch.bind(net);
    }
  } catch (_) { /* 非 Electron */ }
  return typeof global.fetch === 'function' ? global.fetch : null;
}

/** 插件补充件声明（如 JMComic-Tag-Skill 配套的 Chrome / Firefox 浏览器扩展）：只做展示标注，不参与文件访问。 */
function normalizeSupplements(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(x => x && typeof x === 'object').map(x => ({
    id: String(x.id || '').trim().slice(0, 60),
    name: String(x.name || '').trim().slice(0, 80),
    platform: String(x.platform || '').trim().slice(0, 30),
    path: String(x.path || '').trim().slice(0, 120)
  })).filter(x => x.name && x.path);
}

function normalizeManifest(m, dir) {
  if (!m || typeof m !== 'object') return null;
  const folder = path.basename(dir);
  const id = String(m.id || folder).trim();
  if (!id) return null;
  return {
    ...m,
    id,
    name: String(m.name || id),
    version: String(m.version || ''),
    description: String(m.description || ''),
    backend: String(m.backend || 'backend.js'),
    frontend: String(m.frontend || 'frontend.js'),
    supplements: normalizeSupplements(m.supplements),
    folder,
    _dir: dir
  };
}

function readManifestAt(dir) {
  try {
    const fp = path.join(dir, 'plugin.json');
    if (!fs.existsSync(fp)) return null;
    return normalizeManifest(JSON.parse(fs.readFileSync(fp, 'utf8')), dir);
  } catch (_) { return null; }
}

/** 只扫 plugins/ 的直属目录，不递归；损坏/缺 manifest 的目录忽略。 */
function scanInstalled() {
  let entries = [];
  try { entries = fs.readdirSync(PLUGINS_DIR, { withFileTypes: true }); }
  catch (_) { return []; }
  const out = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const m = readManifestAt(path.join(PLUGINS_DIR, ent.name));
    if (m) out.push(m);
  }
  out.sort((a, b) => {
    const ra = a.id === PLUGIN_ID ? 0 : 1;
    const rb = b.id === PLUGIN_ID ? 0 : 1;
    return ra - rb || a.name.localeCompare(b.name, 'zh');
  });
  return out;
}

function readState() {
  if (stateCache) return stateCache;
  let obj = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed;
  } catch (_) { /* 未启用过或文件损坏时按默认启用 */ }
  stateCache = obj;
  return obj;
}

function writeState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  stateCache = state;
}

/** 联网抓取插件（JM / Ehentai）是否有任一「已安装且已加载」。 */
function fetchPluginLoaded() {
  const state = readState();
  if (state[PLUGIN_ID] !== true && state[EHENTAI_ID] !== true) return false;
  const ids = new Set(scanInstalled().map(m => m.id));
  return (state[PLUGIN_ID] === true && ids.has(PLUGIN_ID))
    || (state[EHENTAI_ID] === true && ids.has(EHENTAI_ID));
}

function enabledFor(manifest) {
  const state = readState();
  // 重复检视库是随抓取插件自动启停的内置插件（不在插件包列表/商店向用户展示，也不能单独开关）：
  // JMComic-Tag-Skill 或 Ehentai-Tag 任一已安装且已加载时自动启用，两者都未加载/未安装时自动关闭。
  // 它自己的状态不参与判定（plugin-state.json 里只保留默认 false 作为本地关闭标记）。
  if (manifest && manifest.id === DUPREVIEW_ID) return fetchPluginLoaded();
  // 新用户默认不加载联网抓取插件（禁漫 / Ehentai）：没有显式 true 就视为关闭。
  // 迁移 user.json 不会自动开启它（插件状态只看 plugin-state.json）。
  if (manifest && (manifest.id === PLUGIN_ID || manifest.id === EHENTAI_ID)) return state[manifest.id] === true;
  return state[manifest.id] !== false;
}

function findInstalled(key) {
  const raw = String(key || '').trim();
  if (!raw) return null;
  const list = scanInstalled();
  const exact = list.find(p => p.id === raw || p.folder === raw || p.name === raw);
  if (exact) return exact;
  const low = raw.toLowerCase();
  return list.find(p => p.id.toLowerCase() === low || p.folder.toLowerCase() === low || p.name.toLowerCase() === low) || null;
}

function entryStatus(manifest) {
  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    installed: true,
    enabled: enabledFor(manifest),
    hidden: manifest.id === DUPREVIEW_ID,
    path: manifest._dir,
    folder: manifest.folder,
    backend: manifest.backend,
    frontend: manifest.frontend,
    supplements: manifest.supplements || [],
    removable: true,
    installable: false
  };
}

function knownId(id) {
  const raw = String(id || '').trim();
  if (!raw) return '';
  if (KNOWN[raw]) return raw;
  const low = raw.toLowerCase();
  return Object.keys(KNOWN).find(k => k.toLowerCase() === low) || '';
}

function stubStatus(id) {
  const key = knownId(id);
  const known = KNOWN[key];
  if (!known) return null;
  return {
    id: key,
    name: known.name,
    version: '',
    description: known.description,
    installed: false,
    enabled: false,
    path: path.join(PLUGINS_DIR, key),
    url: known.downloadUrl || '',
    backend: 'backend.js',
    frontend: 'frontend.js',
    removable: false,
    installable: true
  };
}

function list() {
  return scanInstalled().map(entryStatus);
}

function catalogFromKnown() {
  return Object.keys(KNOWN).filter(id => id !== DUPREVIEW_ID).map(id => {
    const k = KNOWN[id];
    return {
      id,
      name: k.name,
      version: '',
      description: k.description,
      file: `${id}.zip`,
      size: 0,
      sha256: '',
      downloadUrl: k.downloadUrl,
      fallbackUrl: k.fallbackUrl || ''
    };
  });
}

function knownEntry(id) {
  const key = knownId(id);
  if (!key) return null;
  return catalogFromKnown().find(x => x.id === key) || null;
}

/** 校验并归一化商店 index.json；忽略非法 id / 文件名并去重，防止路径穿越。 */
function normalizeStoreItems(json) {
  const raw = Array.isArray(json) ? json : (json && Array.isArray(json.plugins) ? json.plugins : []);
  const seen = new Set();
  const out = [];
  for (const p of raw) {
    if (!p || typeof p !== 'object') continue;
    const id = String(p.id || '').trim();
    if (!PLUGIN_KEY_RE.test(id) || seen.has(id)) continue;
    const file = String(p.file || `${id}.zip`).trim();
    if (!ZIP_FILE_RE.test(file)) continue;
    const sha = /^[a-f0-9]{64}$/i.test(String(p.sha256 || '').trim()) ? String(p.sha256).trim().toLowerCase() : '';
    seen.add(id);
    out.push({
      id,
      name: String(p.name || id).slice(0, 80),
      version: String(p.version || '').slice(0, 40),
      description: String(p.description || '').slice(0, 300),
      file,
      size: Number(p.size) || 0,
      sha256: sha,
      downloadUrl: STORE_RAW_BASE + encodeURIComponent(file),
      fallbackUrl: STORE_CDN_BASE + encodeURIComponent(file)
    });
  }
  return out;
}

async function fetchStoreJson(url) {
  const fn = getFetch();
  if (!fn) throw new Error('当前环境不支持网络获取插件商店');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), STORE_TIMEOUT);
  try {
    const res = await fn(url, {
      signal: ctrl.signal, redirect: 'follow',
      headers: { 'Accept': 'application/json', 'Cache-Control': 'no-cache' }
    });
    if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : '无响应'}`);
    return await res.json();
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error(`超时（${STORE_TIMEOUT / 1000} 秒）`);
    throw new Error(e.message || '网络不可达');
  } finally { clearTimeout(timer); }
}

/** 并发请求 GitHub raw 与 jsDelivr，优先采用 raw 的新鲜列表。 */
async function loadStoreFromNetwork() {
  const results = await Promise.allSettled(STORE_INDEX_URLS.map(async (url, i) => {
    const json = await fetchStoreJson(url);
    const items = normalizeStoreItems(json);
    if (!items.length) throw new Error('插件商店列表为空');
    return { items, source: i === 0 ? 'github' : 'jsdelivr' };
  }));
  for (const r of results) {
    if (r.status === 'fulfilled') return r.value;
  }
  const msg = results.map(r => (r.reason && r.reason.message) || '').find(Boolean);
  throw new Error(msg || '网络不可达');
}

/** 取商店目录：force=true 强制联网；失败时保留上次缓存，无缓存回退内置清单。 */
async function getStore(force = false) {
  if (!force && storeCache && storeCache.items && storeCache.items.length
    && storeCache.source !== 'builtin'
    && Date.now() - (storeCache.fetchedAtMs || 0) < STORE_TTL) {
    return storeCache;
  }
  if (storePromise) return storePromise;
  storePromise = (async () => {
    try {
      const r = await loadStoreFromNetwork();
      storeCache = { items: r.items, source: r.source, fetchedAt: new Date().toISOString(), fetchedAtMs: Date.now(), error: '' };
    } catch (e) {
      const error = e.message || '网络不可达';
      if (storeCache && storeCache.items && storeCache.items.length) {
        storeCache = { ...storeCache, error };
      } else {
        storeCache = { items: catalogFromKnown(), source: 'builtin', fetchedAt: '', fetchedAtMs: 0, error };
      }
    }
    return storeCache;
  })().finally(() => { storePromise = null; });
  return storePromise;
}

async function storeSnapshot(force = false) {
  const store = await getStore(force);
  const installedList = scanInstalled();
  const installedMap = new Map(installedList.map(m => [m.id, m]));
  const items = store.items.filter(item => item.id !== DUPREVIEW_ID).map(item => {
    const m = installedMap.get(item.id);
    return {
      ...item,
      installed: !!m,
      enabled: m ? enabledFor(m) : false,
      installedVersion: m ? m.version : ''
    };
  });
  return {
    items,
    source: store.source,
    fetchedAt: store.fetchedAt || '',
    error: store.error || ''
  };
}

/** 解析要安装的插件：优先商店缓存，未命中再联网拉一次，最后用内置清单兜底。 */
async function resolveStoreEntry(id) {
  const raw = String(id || '').trim();
  if (!PLUGIN_KEY_RE.test(raw)) throw new Error('插件 id 不合法');
  const want = raw.toLowerCase();
  const findIn = list => (list || []).find(x => x.id.toLowerCase() === want) || null;
  let entry = storeCache && findIn(storeCache.items);
  if (!entry) {
    const store = await getStore(false);
    entry = findIn(store.items);
  }
  if (!entry) entry = knownEntry(raw);
  if (!entry) throw new Error('插件商店中没有该插件');
  return entry;
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** 依次尝试 jsDelivr 与 GitHub raw，校验 zip 头与 index 里的 sha256。 */
async function downloadEntry(entry) {
  const urls = [...new Set([entry.fallbackUrl, entry.downloadUrl].filter(Boolean))];
  if (!urls.length) throw new Error('插件包缺少下载地址');
  const errors = [];
  for (const url of urls) {
    try {
      const buf = await download(url);
      if (entry.sha256 && sha256Hex(buf) !== entry.sha256) {
        throw new Error('校验失败（商店包可能刚更新，请刷新插件商店后重试）');
      }
      return buf;
    } catch (e) {
      errors.push(e.message || '下载失败');
    }
  }
  throw new Error(`插件包下载失败：${errors.join('；') || '网络不可达'}`);
}

function available() {
  const installed = new Set(scanInstalled().map(p => p.id));
  return Object.keys(KNOWN).filter(id => id !== DUPREVIEW_ID && !installed.has(id)).map(stubStatus).filter(Boolean);
}

/** 重复检视库随抓取插件自动启停：拒绝任何单独开关/安装/删除请求（它也不在插件列表中展示）。 */
function rejectAutoPlugin(id) {
  const raw = String(id || '').trim();
  if (raw.toLowerCase() !== DUPREVIEW_ID.toLowerCase() && knownId(raw) !== DUPREVIEW_ID) return;
  const err = new Error('重复检视库随抓取插件自动启用/关闭，不能在插件包里单独开关、安装或删除');
  err.status = 400;
  err.code = 'AUTO_PLUGIN';
  throw err;
}

function status(id = PLUGIN_ID) {
  const manifest = findInstalled(id);
  if (manifest) return entryStatus(manifest);
  return stubStatus(id || PLUGIN_ID);
}

function setEnabled(id, enabled) {
  rejectAutoPlugin(id);
  const manifest = findInstalled(id);
  if (!manifest) return null;
  // 联网抓取插件从「未加载」切到「加载」前必须已确认免责声明；取消加载不需要确认。
  if (enabled && !enabledFor(manifest) && disclaimer.requires(manifest.id) && !disclaimer.hasConsent(manifest.id)) {
    const err = new Error('请先阅读并确认免责声明');
    err.status = 403;
    err.code = 'DISCLAIMER_REQUIRED';
    throw err;
  }
  const state = { ...readState(), [manifest.id]: !!enabled };
  writeState(state);
  return entryStatus(manifest);
}

function isEnabled(id) {
  const manifest = findInstalled(id);
  return !!manifest && enabledFor(manifest);
}

function loadHandlerFor(manifest) {
  if (!manifest || !enabledFor(manifest)) return null;
  if (handlerCache.has(manifest.id)) return handlerCache.get(manifest.id);
  try {
    const entry = path.join(manifest._dir, manifest.backend || 'backend.js');
    const create = require(entry);
    // 插件上下文：在公共 ctx 之外提供「注册在线抓取回退」的入口，插件不直接依赖核心内部实现。
    const pluginCtx = Object.assign({}, ctx || {}, {
      pluginId: manifest.id,
      registerEnrichFallback(fn) {
        if (typeof fn === 'function') enrichFallbacks.set(manifest.id, fn);
      }
    });
    const loaded = typeof create === 'function' ? create(pluginCtx) : create;
    const value = loaded || null;
    if (value && typeof value.enrichFallback === 'function' && !enrichFallbacks.has(manifest.id)) {
      enrichFallbacks.set(manifest.id, value.enrichFallback);
    }
    handlerCache.set(manifest.id, value);
    return value;
  } catch (e) {
    console.error(`[IceDay] 加载插件 ${manifest.name || manifest.id} 失败：`, e.message);
    return null;
  }
}

function handler(key = PLUGIN_ID) {
  const manifest = findInstalled(key);
  if (!manifest) return null;
  return loadHandlerFor(manifest);
}

/** 给所有已加载插件一次处理请求的机会；插件返回 truthy 或已写响应即视为接管。 */
async function dispatch(req, res, u, body) {
  for (const manifest of scanInstalled()) {
    if (!enabledFor(manifest)) continue;
    const plugin = loadHandlerFor(manifest);
    if (!plugin || typeof plugin.handle !== 'function') continue;
    const out = await plugin.handle(req, res, u, body);
    if (out || res.headersSent) return true;
  }
  return false;
}

function invalidate(key) {
  if (key) { handlerCache.delete(key); enrichFallbacks.delete(key); }
  else { handlerCache.clear(); enrichFallbacks.clear(); }
}

function reload() {
  stateCache = null;
  handlerCache.clear();
  enrichFallbacks.clear();
}

/**
 * 依次调用已启用插件注册的在线抓取回退（enrich 在禁漫 fetchOnline 返回空时调用）。
 * 任一插件返回 truthy 即视为已写入元数据；单个插件异常只记日志，不阻塞宿主流程。
 */
async function runEnrichFallbacks(comic, fallbackCtx = {}) {
  // 插件可能尚未被任何请求加载过：这里先确保已启用插件的后端与注册钩子就位。
  for (const manifest of scanInstalled()) {
    if (!enabledFor(manifest)) continue;
    loadHandlerFor(manifest);
  }
  let applied = false;
  for (const [id, fn] of [...enrichFallbacks.entries()]) {
    const manifest = findInstalled(id);
    if (!manifest || !enabledFor(manifest)) continue;
    const ct = fallbackCtx.cancelToken;
    if (ct && require('./cancel').isCanceled(ct)) break; // 取消后不再启动下一个插件的在线抓取
    try {
      if (await fn(comic, fallbackCtx)) applied = true;
    } catch (e) {
      console.error(`[IceDay] 插件 ${id} 在线抓取回退失败：`, e && e.message);
    }
  }
  return applied;
}

function setContext(value) {
  ctx = value;
  handlerCache.clear();
}

/** 只放行白名单里的前端资源，避免插件清单被篡改后读到任意文件。 */
function asset(key, name) {
  const file = String(name || '');
  if (!new Set(['frontend.js', 'frontend.css']).has(file)) return null;
  const manifest = findInstalled(key);
  if (!manifest || !enabledFor(manifest)) return null;
  try {
    const fp = path.join(manifest._dir, file);
    return fs.existsSync(fp) ? fs.readFileSync(fp) : null;
  } catch (_) { return null; }
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout: 60000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || stdout || err.message).trim().slice(0, 300)));
      resolve();
    });
  });
}

async function download(url = DOWNLOAD_URL) {
  const fn = getFetch();
  if (!fn) throw new Error('当前环境不支持网络下载');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), DOWNLOAD_TIMEOUT);
  try {
    const res = await fn(url, { signal: ctrl.signal, redirect: 'follow' });
    if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : '无响应'}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) throw new Error('插件包是空文件');
    if (buf.length > MAX_ZIP) throw new Error('插件包超过 20MB，已拒绝解压');
    if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('下载内容不是 zip 插件包（可能地址失效或需要登录）');
    return buf;
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error(`下载超时（${DOWNLOAD_TIMEOUT / 1000} 秒），请检查网络后重试`);
    throw new Error(e.message || '网络不可达');
  } finally { clearTimeout(timer); }
}

async function extract(zip, dest) {
  fs.mkdirSync(dest, { recursive: true });
  if (process.platform === 'win32') {
    // PowerShell 的 Expand-Archive 是 Windows 自带的，零第三方依赖。
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Expand-Archive -LiteralPath "${zip}" -DestinationPath "${dest}" -Force`]);
  } else {
    await run('unzip', ['-o', zip, '-d', dest]);
  }
}

/** 从插件商店下载安装；支持商店里的任意合法插件，安装后默认加载，可再手动取消加载。 */
async function install(id = PLUGIN_ID) {
  rejectAutoPlugin(id);
  const rawId = String(id || '').trim();
  // 联网抓取插件下载前必须先确认免责声明；已加载的旧用户（无记录）仍按已同意处理，不阻断。
  const rawInstalled = findInstalled(rawId);
  if (disclaimer.requires(rawId) && !disclaimer.hasConsent(rawId) && !(rawInstalled && enabledFor(rawInstalled))) {
    const err = new Error('请先阅读并确认免责声明');
    err.status = 403;
    err.code = 'DISCLAIMER_REQUIRED';
    throw err;
  }
  const entry = await resolveStoreEntry(id);
  const key = entry.id;
  const installed = findInstalled(key);
  if (installed) return { ...entryStatus(installed), changed: false, message: '插件包已安装' };
  fs.mkdirSync(PLUGINS_DIR, { recursive: true });
  const dest = path.join(PLUGINS_DIR, key);
  const tmp = path.join(PLUGINS_DIR, `.${key}-${Date.now()}.zip`);
  try {
    const buf = await downloadEntry(entry);
    fs.writeFileSync(tmp, buf);
    await extract(tmp, dest);
    const m = readManifestAt(dest);
    if (!m || m.id !== key) throw new Error('插件包内容不完整：缺少 plugin.json 或 id 不符');
    const state = { ...readState(), [key]: true };
    writeState(state);
    invalidate(key);
    return { ...entryStatus(m), changed: true, message: `已安装 ${m.name || key} ${m.version || ''}`.trim() };
  } catch (e) {
    // 解压失败时不留半个插件目录，否则下次会误判成「已安装」。
    try { fs.rmSync(dest, { recursive: true, force: true }); } catch (_) {}
    throw e;
  } finally {
    try { fs.unlinkSync(tmp); } catch (_) {}
  }
}

function uninstall(key = PLUGIN_ID) {
  rejectAutoPlugin(key);
  const manifest = findInstalled(key);
  if (!manifest) {
    const known = stubStatus(key || PLUGIN_ID);
    if (known) return { ...known, changed: false, message: '插件包未安装' };
    throw new Error('插件不存在或未安装');
  }
  const before = { ...entryStatus(manifest) };
  const name = manifest.name;
  // 先统计要删掉的目录与同名 zip，删除后只把确实已消失的部分算作释放体积。
  const dirBytes = pathBytes(manifest._dir);
  try { fs.rmSync(manifest._dir, { recursive: true, force: true }); } catch (_) {}
  let freedBytes = fs.existsSync(manifest._dir) ? 0 : dirBytes;
  // 同时清理同名的本地压缩包，避免删除后残留旧包误导重新安装。
  for (const file of new Set([`${manifest.id}.zip`, `${manifest.folder}.zip`])) {
    const zipPath = path.join(PLUGINS_DIR, file);
    const bytes = pathBytes(zipPath);
    try { fs.unlinkSync(zipPath); } catch (_) {}
    if (!fs.existsSync(zipPath)) freedBytes += bytes;
  }
  const state = { ...readState() };
  delete state[manifest.id];
  writeState(state);
  // 删除插件后清除免责声明同意记录：以后重新下载或加载需要再次确认。
  if (disclaimer.requires(manifest.id)) disclaimer.clearConsent(manifest.id);
  invalidate(manifest.id);
  return { ...before, installed: false, enabled: false, changed: true, freedBytes, message: `已删除 ${name}，相关功能已停用` };
}

module.exports = {
  list, available, snapshot: () => ({ plugins: list(), available: available() }),
  store: storeSnapshot, storeSnapshot,
  status, install, uninstall, asset, handler, dispatch, setEnabled, isEnabled,
  findInstalled, setContext, invalidate, reload, runEnrichFallbacks,
  DOWNLOAD_URL, PLUGIN_DIR, PLUGINS_DIR, STATE_FILE,
  STORE_BRANCH, STORE_RAW_BASE, STORE_CDN_BASE, STORE_INDEX_URLS
};
