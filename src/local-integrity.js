/* IceDay 后端 · local-integrity.js
 * 「版本更新 → 检查更新」时自动做本地程序文件完整性校验的唯一实现：
 *   1) 以本地 package.json 版本为准，定位 GitHub 仓库同版本 tag（0.47.0 → v0.47.0 / v0.47）；
 *   2) 拉取该 tag 的 git 树（git/trees/{tag}?recursive=1），只取程序范围文件
 *      （server.js、package.json、desktop/、src/、public/、extension/、extension-firefox/、plugins/）；
 *   3) 本地文件按 git blob SHA-1 与官方逐一对齐（文本 CRLF 归一到 LF，避免 Windows 工作树误报）；
 *   4) 只报告「已修改」与「已缺失」；本地多出的文件、未跟踪新文件、data/ 用户数据一律不参与。
 * 纯只读：不写任何文件、不改动、不阻止运行；路由适配见 src/routes/update.js。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = 'toalex226/IceDay';
const API_BASE = `https://api.github.com/repos/${REPO}`;
const NET_TIMEOUT = 15000;
const TREE_TTL = 10 * 60 * 1000;
/** 参与校验的程序文件范围（与便携版 resources/app 内的程序文件一致；文档、tests、tools、data 等不参与）。 */
const SCOPE_FILES = new Set(['server.js', 'package.json']);
const SCOPE_DIRS = ['desktop/', 'src/', 'public/', 'extension/', 'extension-firefox/', 'plugins/'];
/** tag 树短缓存：避免每次进入页面都请求 GitHub API（未认证 60 次/小时）。 */
const treeCache = new Map();

/** 路径是否属于参与校验的程序范围（拒绝含 .. 的异常路径）。 */
function inIntegrityScope(relPath) {
  const p = String(relPath || '').replace(/\\/g, '/');
  if (!p || p.startsWith('/') || p.split('/').includes('..')) return false;
  if (SCOPE_FILES.has(p)) return true;
  return SCOPE_DIRS.some(d => p.startsWith(d));
}

/** git blob 对象的 SHA-1：sha1('blob ' + 字节数 + '\0' + 内容)，与 GitHub 树里的 sha 同口径。 */
function gitBlobSha(buf) {
  return crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
}

/** 文本按 LF 归一（latin1 字节级往返，仅替换 \r\n；无 CR 时原样返回）。 */
function lfNormalized(buf) {
  if (buf.indexOf(0x0d) < 0) return buf;
  return Buffer.from(buf.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
}

/** 版本号 → GitHub tag 候选：0.47.0 → ['v0.47.0', 'v0.47']；0.47 → ['v0.47']。 */
function tagCandidates(version) {
  const v = String(version || '').trim().replace(/^v/i, '');
  if (!/^\d+(?:\.\d+)*$/.test(v)) return [];
  const out = ['v' + v];
  if (/\.0$/.test(v)) out.push('v' + v.replace(/\.0$/, ''));
  return out;
}

/** 读取本地 package.json 的版本号（应用根目录：开发为仓库根，便携版为 resources/app）。 */
function localVersion(root) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    return String(pkg.version || '').trim();
  } catch (_) {
    return '';
  }
}

/** 带超时拉取指定 tag 的 git 树；404/422 视为该 tag 不存在，其余错误翻成中文提示抛给调用方。 */
async function fetchTree(fetchImpl, tag, timeout) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetchImpl(`${API_BASE}/git/trees/${encodeURIComponent(tag)}?recursive=1`, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
      signal: ctl.signal
    });
    if (!r || !r.ok) {
      const e = new Error('http ' + (r && r.status));
      e.status = r && r.status;
      throw e;
    }
    const j = await r.json();
    return Array.isArray(j && j.tree) ? j.tree : [];
  } catch (e) {
    if (e && e.name === 'AbortError') { const x = new Error('请求 GitHub 超时，请稍后重试'); x.status = 0; throw x; }
    if (e instanceof TypeError) { const x = new Error('无法连接 GitHub，请检查网络连接'); x.status = 0; throw x; }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 校验本地程序文件是否与 GitHub 官方同版本一致。
 * opts（测试注入用）：root 本地根目录；version 覆盖版本号；tag 直接指定单个 tag；
 *   fetch fetch 兼容实现；timeout 毫秒；fresh 跳过树缓存。
 * 返回：{ ok:true, verified, tag, version, checked, matched, modified:[], missing:[] }
 *      | { ok:false, reason:'no-version'|'no-tag'|'network', message }
 */
async function checkLocalIntegrity(opts = {}) {
  const root = path.resolve(String(opts.root || require('./root').APP_ROOT));
  const fetchImpl = typeof opts.fetch === 'function' ? opts.fetch : fetch;
  const timeout = Number(opts.timeout) > 0 ? Number(opts.timeout) : NET_TIMEOUT;
  const version = String(opts.version || localVersion(root)).trim();
  const tags = opts.tag ? [String(opts.tag).trim()] : tagCandidates(version);
  if (!tags.length || !tags[0]) return { ok: false, reason: 'no-version', message: '无法读取本地版本号，跳过本地文件校验' };

  let tree = null, usedTag = '';
  for (const tag of tags) {
    const hit = treeCache.get(tag);
    if (!opts.fresh && hit && Date.now() - hit.at < TREE_TTL) { tree = hit.tree; usedTag = tag; break; }
    try {
      const t = await fetchTree(fetchImpl, tag, timeout);
      treeCache.set(tag, { at: Date.now(), tree: t });
      tree = t; usedTag = tag; break;
    } catch (e) {
      const st = e && e.status;
      if (st === 404 || st === 422) continue; // 候选 tag 不存在，继续下一个
      const msg = st === 403 || st === 429 ? 'GitHub 请求过于频繁，请稍后再试' : ((e && e.message) || '请求 GitHub 失败');
      return { ok: false, reason: 'network', message: msg };
    }
  }
  if (!tree) {
    return { ok: false, reason: 'no-tag', message: `GitHub 上没有找到本地版本（${version}）对应的标签（${tags.join(' / ')}），暂无法校验本地文件` };
  }

  const blobs = tree.filter(x => x && x.type === 'blob' && inIntegrityScope(x.path));
  let matched = 0;
  const modified = [], missing = [];
  for (const b of blobs) {
    const abs = path.join(root, ...String(b.path).split('/'));
    let buf = null;
    try { buf = fs.readFileSync(abs); } catch (_) { missing.push(b.path); continue; }
    if (gitBlobSha(buf) === b.sha || gitBlobSha(lfNormalized(buf)) === b.sha) matched++;
    else modified.push(b.path);
  }
  modified.sort();
  missing.sort();
  return { ok: true, verified: modified.length === 0 && missing.length === 0, tag: usedTag, version, checked: blobs.length, matched, modified, missing };
}

module.exports = { REPO, SCOPE_FILES, SCOPE_DIRS, inIntegrityScope, gitBlobSha, tagCandidates, checkLocalIntegrity };
