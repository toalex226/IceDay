'use strict';

/**
 * 额外功能插件管理器。
 * 插件是软件根目录 plugins/extra-fetch/ 里的独立目录：存在即启用，删掉即停用。
 * 安装走 GitHub main 分支的 zip，下载后自动解压；断网/超时/地址错误都会明确报错。
 * 这里只做「装 / 卸 / 资源读取 / 后端钩子」，具体功能代码在插件目录里。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PLUGINS_DIR = path.join(ROOT, 'plugins');
const PLUGIN_ID = 'extra-fetch';
const PLUGIN_DIR = path.join(PLUGINS_DIR, PLUGIN_ID);
const DOWNLOAD_URL = 'https://raw.githubusercontent.com/toalex226/IceDay/main/plugins/extra-fetch.zip';
const DOWNLOAD_TIMEOUT = 30000;
const MAX_ZIP = 20 * 1024 * 1024;

let ctx = null;
let cached = null;

function getFetch() {
  try {
    if (process.versions.electron) {
      const { net } = require('electron');
      if (net && typeof net.fetch === 'function') return net.fetch.bind(net);
    }
  } catch (_) { /* 非 Electron */ }
  return typeof global.fetch === 'function' ? global.fetch : null;
}

function readManifest(dir = PLUGIN_DIR) {
  try {
    const fp = path.join(dir, 'plugin.json');
    if (!fs.existsSync(fp)) return null;
    const m = JSON.parse(fs.readFileSync(fp, 'utf8'));
    return (m && m.id === PLUGIN_ID) ? m : null;
  } catch (_) { return null; }
}

function status() {
  const manifest = readManifest();
  return {
    id: PLUGIN_ID,
    installed: !!manifest,
    name: manifest?.name || '批量 / 自动抓取插件',
    version: manifest?.version || '',
    description: manifest?.description || '',
    path: PLUGIN_DIR,
    url: DOWNLOAD_URL,
    backend: manifest?.backend || 'backend.js',
    frontend: manifest?.frontend || 'frontend.js'
  };
}

function invalidate() { cached = null; }

function setContext(value) { ctx = value; invalidate(); }

/** 安装后才加载插件后端；未安装 / 文件损坏时一律返回 null，由调用方回 404。 */
function handler() {
  if (!status().installed) return null;
  if (cached) return cached;
  try {
    const entry = path.join(PLUGIN_DIR, status().backend || 'backend.js');
    const create = require(entry);
    cached = typeof create === 'function' ? create(ctx || {}) : create;
    return cached || null;
  } catch (e) {
    console.error('[IceDay] 加载额外功能插件失败：', e.message);
    return null;
  }
}

/** 只放行白名单里的前端资源，避免插件清单被篡改后读到任意文件。 */
function asset(name) {
  const allow = new Set(['frontend.js', 'frontend.css']);
  if (!allow.has(String(name || ''))) return null;
  if (!status().installed) return null;
  try {
    const fp = path.join(PLUGIN_DIR, name);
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

async function download() {
  const fn = getFetch();
  if (!fn) throw new Error('当前环境不支持网络下载');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), DOWNLOAD_TIMEOUT);
  try {
    const res = await fn(DOWNLOAD_URL, { signal: ctrl.signal, redirect: 'follow' });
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

async function install() {
  const before = status();
  if (before.installed) return { ...before, changed: false, message: '插件包已安装' };
  fs.mkdirSync(PLUGINS_DIR, { recursive: true });
  const tmp = path.join(PLUGINS_DIR, `.extra-fetch-${Date.now()}.zip`);
  try {
    const buf = await download();
    fs.writeFileSync(tmp, buf);
    await extract(tmp, PLUGIN_DIR);
    const m = readManifest();
    if (!m) throw new Error('插件包内容不完整：缺少 plugin.json');
    invalidate();
    return { ...status(), changed: true, message: `已安装 ${m.name || PLUGIN_ID} ${m.version || ''}`.trim() };
  } catch (e) {
    // 解压失败时不留半个插件目录，否则下次会误判成「已安装」。
    try { fs.rmSync(PLUGIN_DIR, { recursive: true, force: true }); } catch (_) {}
    throw e;
  } finally {
    try { fs.unlinkSync(tmp); } catch (_) {}
  }
}

function uninstall() {
  const before = status();
  if (!before.installed) return { ...before, changed: false, message: '插件包未安装' };
  fs.rmSync(PLUGIN_DIR, { recursive: true, force: true });
  try { fs.unlinkSync(path.join(PLUGINS_DIR, 'extra-fetch.zip')); } catch (_) {}
  invalidate();
  return { ...status(), changed: true, message: '插件包已删除，额外功能已停用；如需恢复必须从 GitHub 重新下载' };
}

module.exports = { status, install, uninstall, asset, handler, setContext, invalidate, DOWNLOAD_URL, PLUGIN_DIR };
