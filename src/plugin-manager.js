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
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PLUGINS_DIR = path.join(ROOT, 'plugins');
const STATE_FILE = path.join(ROOT, 'data', 'plugin-state.json');
const PLUGIN_ID = 'JMComic-Tag-Skill';
const HARMONY_ID = 'harmony-mode';
const SCREEN_LOCK_ID = 'screen-lock';
const PLUGIN_DIR = path.join(PLUGINS_DIR, PLUGIN_ID);
const DOWNLOAD_BASE = 'https://raw.githubusercontent.com/toalex226/IceDay/main/plugins/';
const DOWNLOAD_URL = DOWNLOAD_BASE + PLUGIN_ID + '.zip';
const DOWNLOAD_TIMEOUT = 30000;
const MAX_ZIP = 20 * 1024 * 1024;

const KNOWN = {
  [PLUGIN_ID]: {
    name: 'JMComic-Tag-Skill',
    description: '禁漫号单部抓取，以及批量抓取、自动抓取设置、抓取窗口与失败库重抓。',
    downloadUrl: DOWNLOAD_URL
  },
  [HARMONY_ID]: {
    name: '和谐模式',
    description: '可选插件：和谐模式开关、数字密码与密保问答、豁免标签、封面与标题模糊。',
    downloadUrl: DOWNLOAD_BASE + HARMONY_ID + '.zip'
  },
  [SCREEN_LOCK_ID]: {
    name: '锁屏',
    description: '可选插件：顶栏立即锁屏、4–12 位数字密码解锁、启动时自动锁屏与无操作自动锁屏。',
    downloadUrl: DOWNLOAD_BASE + SCREEN_LOCK_ID + '.zip'
  }
};

let ctx = null;
let stateCache = null;
const handlerCache = new Map();

function getFetch() {
  try {
    if (process.versions.electron) {
      const { net } = require('electron');
      if (net && typeof net.fetch === 'function') return net.fetch.bind(net);
    }
  } catch (_) { /* 非 Electron */ }
  return typeof global.fetch === 'function' ? global.fetch : null;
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

function enabledFor(manifest) {
  const state = readState();
  // 新用户默认不加载禁漫抓取插件：没有显式 true 就视为关闭。
  // 迁移 user.json 不会自动开启它（插件状态只看 plugin-state.json）。
  if (manifest && manifest.id === PLUGIN_ID) return state[manifest.id] === true;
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
    path: manifest._dir,
    folder: manifest.folder,
    backend: manifest.backend,
    frontend: manifest.frontend,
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

function available() {
  const installed = new Set(scanInstalled().map(p => p.id));
  return Object.keys(KNOWN).filter(id => !installed.has(id)).map(stubStatus).filter(Boolean);
}

function status(id = PLUGIN_ID) {
  const manifest = findInstalled(id);
  if (manifest) return entryStatus(manifest);
  return stubStatus(id || PLUGIN_ID);
}

function setEnabled(id, enabled) {
  const manifest = findInstalled(id);
  if (!manifest) return null;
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
    const loaded = typeof create === 'function' ? create(ctx || {}) : create;
    const value = loaded || null;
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
  if (key) handlerCache.delete(key);
  else handlerCache.clear();
}

function reload() {
  stateCache = null;
  handlerCache.clear();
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
    if (!res || !res.ok) throw new Error(`下载失败：HTTP ${res ? res.status : '无响应'}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) throw new Error('插件包是空文件');
    if (buf.length > MAX_ZIP) throw new Error('插件包超过 20MB，已拒绝解压');
    if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('下载内容不是 zip 插件包（可能地址失效或需要登录）');
    return buf;
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error(`下载超时（${DOWNLOAD_TIMEOUT / 1000} 秒），请检查网络后重试`);
    throw new Error(`无法从 GitHub 下载插件包：${e.message || '网络不可达'}`);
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

/** 在线安装已知插件包；每个插件下载到自己的目录，删除后可从插件管理重新下载。 */
async function install(id = PLUGIN_ID) {
  const key = knownId(id);
  if (!key) throw new Error('该插件包不支持在线下载安装');
  const known = KNOWN[key];
  const before = status(key);
  if (before.installed) return { ...before, changed: false, message: '插件包已安装' };
  fs.mkdirSync(PLUGINS_DIR, { recursive: true });
  const dest = path.join(PLUGINS_DIR, key);
  const tmp = path.join(PLUGINS_DIR, `.${key}-${Date.now()}.zip`);
  try {
    const buf = await download(known.downloadUrl);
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
  const manifest = findInstalled(key);
  if (!manifest) {
    const known = stubStatus(key || PLUGIN_ID);
    if (known) return { ...known, changed: false, message: '插件包未安装' };
    throw new Error('插件不存在或未安装');
  }
  const before = { ...entryStatus(manifest) };
  const name = manifest.name;
  try { fs.rmSync(manifest._dir, { recursive: true, force: true }); } catch (_) {}
  // 同时清理同名的本地压缩包，避免删除后残留旧包误导重新安装。
  for (const file of new Set([`${manifest.id}.zip`, `${manifest.folder}.zip`])) {
    try { fs.unlinkSync(path.join(PLUGINS_DIR, file)); } catch (_) {}
  }
  const state = { ...readState() };
  delete state[manifest.id];
  writeState(state);
  invalidate(manifest.id);
  return { ...before, installed: false, enabled: false, changed: true, message: `已删除 ${name}，相关功能已停用` };
}

module.exports = {
  list, available, snapshot: () => ({ plugins: list(), available: available() }),
  status, install, uninstall, asset, handler, dispatch, setEnabled, isEnabled,
  findInstalled, setContext, invalidate, reload,
  DOWNLOAD_URL, PLUGIN_DIR, PLUGINS_DIR, STATE_FILE
};
