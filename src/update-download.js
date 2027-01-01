/* IceDay 后端 · update-download.js
 * 版本更新「下载便携版并自动校验」的唯一实现：
 *   1) 只从 GitHub Release 的 Assets 里挑 Windows 便携版（IceDay-vX.Y.Z-win-x64-portable.zip），
 *      忽略 GitHub 自动生成的 Source code、安装版与其它平台资产；
 *   2) 先读同一 Release 的 SHA256SUMS.txt 取期望哈希（缺失/无此项则拒绝下载）；
 *   3) 流式下载到 data/updates/（.part 临时文件边下边算 SHA-256，进度回调）；
 *   4) 完成后比对哈希：一致才改名为正式文件，不一致/不完整/中断一律删除临时文件。
 * 路由（src/routes/verify.js）只做任务状态与 HTTP 适配，前端只展示结果。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = 'toalex226/IceDay';
const API_BASE = `https://api.github.com/repos/${REPO}`;
const SUMS_ASSET = 'SHA256SUMS.txt';
const NET_TIMEOUT = 15000;
const DOWNLOAD_TIMEOUT = 15 * 60 * 1000;
/** 只认 Windows 便携版 zip：不含安装版 exe、其它平台包，也不会匹配 Source code 自动包。 */
const PORTABLE_ASSET_RE = /^IceDay-v\d+(?:\.\d+)*-win-x64-portable\.zip$/i;

/** 流式读取文件计算 SHA-256（小写十六进制），避免把上百 MB 的安装包整份读进内存。 */
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(file);
    rs.on('error', reject);
    rs.on('data', chunk => hash.update(chunk));
    rs.on('end', () => resolve(hash.digest('hex')));
  });
}

/** 解析 SHA256SUMS.txt：每行「64 位十六进制 + 空白 + 可选 * + 文件名」，忽略空行与 # 注释。 */
function parseSums(text) {
  const map = new Map();
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (m) map.set(m[2].trim(), m[1].toLowerCase());
  }
  return map;
}

/** 便携版下载存放目录：data/updates/（运行时创建，不进数据备份与书库数据）。 */
function defaultUpdatesDir() {
  return path.join(require('./root').APP_ROOT, 'data', 'updates');
}

/** 用户可见的简短错误文案：把底层网络错误翻成可操作提示。 */
function friendlyError(e) {
  if (!e) return '未知错误';
  if (e.name === 'AbortError') return '请求 GitHub 超时，请检查网络后重试';
  if (e instanceof TypeError) return '无法连接 GitHub，请检查网络连接';
  return e.message || String(e);
}

/** 从 Release Assets 里只挑 Windows 便携版 zip；找不到返回 null（不回退去下载其它资产）。 */
function pickPortableAsset(assets) {
  const list = Array.isArray(assets) ? assets : [];
  return list.find(a => a && a.browser_download_url && PORTABLE_ASSET_RE.test(String(a.name || ''))) || null;
}

/** 解析 Release 的便携版资产与 SHA256SUMS.txt；缺哪项给出对应原因。 */
function resolvePortableAssets(rel) {
  const assets = Array.isArray(rel && rel.assets) ? rel.assets : [];
  const portable = pickPortableAsset(assets);
  if (!portable) {
    return { error: { ok: false, reason: 'no-asset', message: '该版本 Release 没有提供 Windows 便携版（IceDay-v…-win-x64-portable.zip），请前往 GitHub 发布页查看' } };
  }
  const sums = assets.find(a => a && a.name === SUMS_ASSET && a.browser_download_url);
  if (!sums) {
    return { error: { ok: false, reason: 'no-sums', name: portable.name, message: `该版本 Release 没有提供 ${SUMS_ASSET}，无法自动校验下载的安装包` } };
  }
  return { portable, sums };
}

/** 带超时的普通请求（JSON 或小文本），网络错误翻成中文提示。 */
async function fetchText(fetchImpl, url, headers, asJson) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), NET_TIMEOUT);
  try {
    const r = await fetchImpl(url, { headers, redirect: 'follow', cache: 'no-store', signal: ctl.signal });
    if (!r || !r.ok) { const e = new Error('http ' + (r && r.status)); e.status = r && r.status; throw e; }
    return asJson ? await r.json() : await r.text();
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('请求 GitHub 超时，请检查网络后重试');
    if (e instanceof TypeError) throw new Error('无法连接 GitHub，请检查网络连接');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** 把响应体流式写入文件并同步算 SHA-256，每块回调进度 { received, total }。 */
async function streamToPart(r, partFile, total, onProgress) {
  const hash = crypto.createHash('sha256');
  let received = 0;
  const ws = fs.createWriteStream(partFile);
  let streamErr = null;
  ws.on('error', e => { streamErr = e; });
  try {
    if (r.body && typeof r.body.getReader === 'function') {
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        received += buf.length;
        hash.update(buf);
        if (streamErr) throw streamErr;
        if (!ws.write(buf)) await new Promise((res, rej) => { ws.once('drain', res); ws.once('error', rej); });
        onProgress({ received, total });
      }
    } else {
      const buf = Buffer.from(await r.arrayBuffer());
      received = buf.length;
      hash.update(buf);
      ws.write(buf);
      onProgress({ received, total });
    }
    await new Promise((res, rej) => { ws.once('error', rej); ws.end(res); });
    if (streamErr) throw streamErr;
  } catch (e) {
    try { ws.destroy(); } catch (_) {}
    throw e;
  }
  return { received, sha256: hash.digest('hex') };
}

/**
 * 下载（或复用本机已校验一致的）Windows 便携版，并在下载完成后与 SHA256SUMS.txt 自动比对。
 * opts:
 *  - tag：目标版本 tag（缺省取 latest）
 *  - release：测试注入用，直接给出 Release JSON（跳过 API 请求）
 *  - fetch：测试注入用，fetch 兼容实现
 *  - dir：下载目录（缺省 data/updates/）
 *  - onProgress({ received, total })：下载进度回调
 * 返回：{ ok:true, verified:true, reused, name, filePath, size, sha256, expected, tag, releaseUrl }
 *      | { ok:false, reason, message, name?, size?, sha256?, expected?, tag?, releaseUrl? }
 */
async function downloadPortableUpdate(opts = {}) {
  const fetchImpl = typeof opts.fetch === 'function' ? opts.fetch : fetch;
  const dir = path.resolve(String(opts.dir || defaultUpdatesDir()));
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const tag = String(opts.tag || '').trim();

  let rel = opts.release || null;
  if (!rel) {
    const url = tag ? `${API_BASE}/releases/tags/${encodeURIComponent(tag)}` : `${API_BASE}/releases/latest`;
    try {
      rel = await fetchText(fetchImpl, url, { Accept: 'application/vnd.github+json' }, true);
    } catch (e) {
      const noRel = e && e.status === 404;
      return { ok: false, reason: noRel ? 'no-release' : 'network', message: noRel ? `GitHub 上没有找到 ${tag} 这个版本的 Release` : friendlyError(e) };
    }
  }
  const relInfo = { tag: String((rel && rel.tag_name) || tag || ''), releaseUrl: String((rel && rel.html_url) || '') };
  const resolved = resolvePortableAssets(rel);
  if (resolved.error) return { ...resolved.error, ...relInfo };
  const { portable, sums: sumsAsset } = resolved;

  let expected = '';
  try {
    const text = await fetchText(fetchImpl, sumsAsset.browser_download_url, { Accept: '*/*' }, false);
    expected = parseSums(text).get(portable.name) || '';
  } catch (e) {
    return { ok: false, reason: 'sums-fetch', ...relInfo, name: portable.name, message: '读取 ' + SUMS_ASSET + ' 失败：' + friendlyError(e) };
  }
  if (!expected) {
    return { ok: false, reason: 'not-in-sums', ...relInfo, name: portable.name, message: `${SUMS_ASSET} 里没有 ${portable.name} 这一项，无法校验下载的安装包` };
  }

  try { fs.mkdirSync(dir, { recursive: true }); }
  catch (e) { return { ok: false, reason: 'write', ...relInfo, name: portable.name, message: '创建下载目录失败：' + ((e && e.message) || '') }; }
  const filePath = path.join(dir, portable.name);

  // 本机已有同名文件且哈希与清单一致：直接复用，不重复下载
  if (fs.existsSync(filePath)) {
    try {
      const old = await sha256File(filePath);
      if (old === expected) {
        return { ok: true, verified: true, reused: true, name: portable.name, filePath, size: fs.statSync(filePath).size, sha256: old, expected, ...relInfo };
      }
    } catch (_) { /* 旧文件读取失败按需重新下载处理 */ }
  }

  const part = filePath + '.part';
  const total = Number(portable.size) || 0;
  let got = null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), DOWNLOAD_TIMEOUT);
  try {
    const r = await fetchImpl(portable.browser_download_url, { headers: { Accept: '*/*' }, redirect: 'follow', signal: ctl.signal });
    if (!r || !r.ok) throw new Error('下载失败：http ' + (r && r.status));
    got = await streamToPart(r, part, total, onProgress);
  } catch (e) {
    try { fs.rmSync(part, { force: true }); } catch (_) {}
    return { ok: false, reason: 'download', ...relInfo, name: portable.name, message: friendlyError(e) };
  } finally {
    clearTimeout(timer);
  }

  if (total && got.received !== total) {
    try { fs.rmSync(part, { force: true }); } catch (_) {}
    return { ok: false, reason: 'incomplete', ...relInfo, name: portable.name, size: got.received, sha256: got.sha256, expected, message: `下载不完整（${got.received} / ${total} 字节），请重试` };
  }
  if (got.sha256 !== expected) {
    try { fs.rmSync(part, { force: true }); } catch (_) {}
    return { ok: false, reason: 'mismatch', ...relInfo, name: portable.name, size: got.received, sha256: got.sha256, expected, message: '下载完成但 SHA-256 与 GitHub 发布清单不一致，文件可能损坏或被篡改，已删除，请重试' };
  }
  try {
    try { fs.renameSync(part, filePath); }
    catch (_) { try { fs.rmSync(filePath, { force: true }); } catch (__) {} fs.renameSync(part, filePath); }
  } catch (e) {
    try { fs.rmSync(part, { force: true }); } catch (_) {}
    return { ok: false, reason: 'write', ...relInfo, name: portable.name, message: '保存安装包失败：' + ((e && e.message) || '') };
  }
  return { ok: true, verified: true, reused: false, name: portable.name, filePath, size: got.received, sha256: got.sha256, expected, ...relInfo };
}

module.exports = { REPO, PORTABLE_ASSET_RE, SUMS_ASSET, sha256File, parseSums, defaultUpdatesDir, pickPortableAsset, resolvePortableAssets, downloadPortableUpdate };
