'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { handle, serveMedia, serveThumb } = require('./src/api');
const { sendJson, isUnder, APP_ROOT } = require('./src/util');
const bridge = require('./src/extension-bridge');

/* 服务只监听 127.0.0.1，但浏览器里任意网页都能向本机端口发请求（CSRF / DNS rebinding），
 * 而本服务能删除、移动磁盘上的漫画文件夹。这里统一拦住：
 * Host 必须是本机回环（防恶意域名 rebinding 到 127.0.0.1）；
 * 带 Origin / Sec-Fetch-Site 的浏览器请求必须是同源（或用户直接打开），null / 跨站一律拒绝。
 * 桌面端与浏览器模式都是 http://127.0.0.1:port 同源访问，主进程 Node fetch 不带这些头，均不受影响。 */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
function hostOf(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (s.startsWith('[')) { const i = s.indexOf(']'); return i < 0 ? s : s.slice(0, i + 1); }
  return s.split(':')[0];
}
function isLocalRequest(req) {
  if (!LOCAL_HOSTS.has(hostOf(req.headers.host))) return false;
  const origin = req.headers.origin;
  // 本机浏览器扩展只服务 /api/extension/*，令牌由 bridge.checkToken 单独校验；
  // 普通网页的 Origin 仍会被下面的同源检查拒绝。
  let pathname = '';
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch (_) {}
  if (bridge.isExtensionOrigin(origin) && pathname.startsWith('/api/extension/')) return true;
  if (origin) {
    if (origin === 'null') return false;
    try { if (!LOCAL_HOSTS.has(new URL(origin).hostname.toLowerCase())) return false; } catch (_) { return false; }
  }
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (site && !['same-origin', 'none'].includes(site)) return false;
  return true;
}

const PORT = process.env.PORT === '0' ? 0 : (Number(process.env.PORT) || 17820);
const PUBLIC = path.join(APP_ROOT, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png'
};

// 静态资源只有少量本地文件：按 mtime + size 缓存内容与 gzip，避免每次请求都同步读盘、重复压缩。
// 文件被改动后签名变化会自动重建，不影响开发时 Ctrl+R 获取新前端。
const staticCache = new Map();
function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  try { rel = decodeURIComponent(rel); } catch (_) { res.writeHead(400); return res.end('Bad request'); }
  const file = path.join(PUBLIC, rel);
  // 必须用「位于 public 之内」判断，不能用 startsWith：/..%2fpublic-secret 之类会拼出同前缀的兄弟目录。
  if (!isUnder(file, PUBLIC) || !fs.existsSync(file)) {
    res.writeHead(404); return res.end('Not found');
  }
  const st = fs.statSync(file);
  if (st.isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  let entry = staticCache.get(file);
  if (!entry || entry.mtimeMs !== st.mtimeMs || entry.size !== st.size) {
    const body = fs.readFileSync(file);
    entry = { mtimeMs: st.mtimeMs, size: st.size, body, gzip: null,
      etag: `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"` };
    staticCache.set(file, entry);
  }
  const mime = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  // 前端三件套每次都取最新版本：Electron 会话内 F5/Ctrl+R 曾出现改了代码却仍跑旧脚本，
  // 表现就是「按了没反应」。staticCache 仍在内存里按 mtime 失效，不额外读盘；
  // 图片等仍用 no-cache + ETag，可以走 304 省流量。
  const cacheControl = /^(text\/html|text\/css|application\/javascript)/.test(mime) ? 'no-store' : 'no-cache';
  const headers = {
    'Content-Type': mime,
    'Cache-Control': cacheControl, 'ETag': entry.etag, 'Vary': 'Accept-Encoding'
  };
  if (req.headers['if-none-match'] === entry.etag) { res.writeHead(304, headers); return res.end(); }
  const type = String(headers['Content-Type']);
  const compressible = /^(text\/|application\/(javascript|json))/.test(type) && entry.body.length > 1024;
  if (compressible && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    if (!entry.gzip) entry.gzip = zlib.gzipSync(entry.body, { level: 6 });
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = entry.gzip.length;
    res.writeHead(200, headers);
    return res.end(entry.gzip);
  }
  headers['Content-Length'] = entry.body.length;
  res.writeHead(200, headers);
  res.end(entry.body);
}

function start(port = PORT) {
  // 启动前显式执行启动自愈与旧数据迁移（原先在 require api-shared 时隐式写盘）
  require('./src/services/startup').initOnce();
  const server = http.createServer(async (req, res) => {
    try {
      if (!isLocalRequest(req)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Forbidden'); }
      const u = new URL(req.url, 'http://localhost');
      if (u.pathname.startsWith('/api/')) return await handle(req, res, u);
      if (u.pathname === '/media') return serveMedia(res, u, req);
      if (u.pathname === '/thumb') return serveThumb(res, u, req);
      if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
      return serveStatic(req, res, u.pathname);
    } catch (e) {
      console.error(e);
      return sendJson(res, 500, { error: e.message || '服务器内部错误' });
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const actual = server.address().port;
      bridge.setPort(actual);
      console.log(`IceDay v0.53 已启动: http://127.0.0.1:${actual}`);
      resolve({ port: actual, server });
    });
  });
}

if (require.main === module) start().catch(e => { console.error(e); process.exit(1); });
module.exports = { start };
