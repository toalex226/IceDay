'use strict';
/**
 * L1 单元测试：src/update-download.js（版本更新「下载便携版并自动校验」的唯一实现）
 * 覆盖：只认 Windows 便携版 zip 资产（忽略 Source code/安装版/其它平台）、
 * 流式下载 + 进度 + SHA-256 校验、哈希不一致删除坏文件、无便携版资产/无清单/清单无此项拒绝下载、
 * 已存在且一致的文件复用不重下、字节数不符报不完整、下载异常清理临时文件、按 tag 查询 404。
 * 以及下载校验复用的 parseSums（SHA256SUMS.txt 解析）与 sha256File（流式哈希）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const ud = require('../../src/update-download');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-updld-'));
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex');
const ZIP_NAME = 'IceDay-v0.48.0-win-x64-portable.zip';
const ZIP_BODY = Buffer.from('fake-portable-zip-bytes-' + 'x'.repeat(2048));
const ZIP_SHA = sha(ZIP_BODY);
const dirFor = name => { const d = path.join(TMP, name); fs.mkdirSync(d, { recursive: true }); return d; };

function makeRelease(tag, opts = {}) {
  const zipUrl = opts.zipUrl || `https://example.test/${tag}/${ZIP_NAME}`;
  const sumsUrl = opts.sumsUrl || `https://example.test/${tag}/SHA256SUMS.txt`;
  const assets = [];
  if (opts.zip !== false) assets.push({ name: opts.zipName || ZIP_NAME, size: opts.zipSize ?? ZIP_BODY.length, browser_download_url: zipUrl });
  if (opts.sums !== false) assets.push({ name: 'SHA256SUMS.txt', size: 90, browser_download_url: sumsUrl });
  if (opts.otherAssets !== false) {
    assets.push({ name: 'IceDay-v0.48.0-win-x64-setup.exe', size: 999, browser_download_url: 'https://example.test/setup.exe' });
    assets.push({ name: 'IceDay-v0.48.0-win-arm64-portable.zip', size: 5, browser_download_url: 'https://example.test/arm64.zip' });
    assets.push({ name: 'IceDay-v0.48.0-darwin-x64-portable.zip', size: 5, browser_download_url: 'https://example.test/darwin.zip' });
  }
  return { tag_name: tag, html_url: `https://github.com/toalex226/IceDay/releases/tag/${tag}`, assets, ...(opts.release || {}) };
}

function makeFetch(rel, zipBody, sumsText) {
  const calls = [];
  const impl = async url => {
    calls.push(url);
    const zipAsset = rel.assets.find(a => a.name === rel._zipName || /win-x64-portable\.zip$/.test(a.name || ''));
    const sumsAsset = rel.assets.find(a => a.name === 'SHA256SUMS.txt');
    if (sumsAsset && url === sumsAsset.browser_download_url) return new Response(sumsText, { status: 200 });
    if (zipAsset && url === zipAsset.browser_download_url) {
      if (zipBody instanceof Error) throw zipBody;
      return new Response(zipBody, { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
  impl.calls = calls;
  return impl;
}

test.after(() => { fs.rmSync(TMP, { recursive: true, force: true }); });

test('UD-01 pickPortableAsset 只认 Windows 便携版 zip，忽略安装版/其它平台/校验文件', () => {
  const assets = [
    { name: 'IceDay-v0.48.0-win-x64-setup.exe', browser_download_url: 'u1' },
    { name: 'IceDay-v0.48.0-win-arm64-portable.zip', browser_download_url: 'u2' },
    { name: 'IceDay-v0.48.0-darwin-x64-portable.zip', browser_download_url: 'u3' },
    { name: 'SHA256SUMS.txt', browser_download_url: 'u4' },
    { name: 'Source code (zip)', browser_download_url: 'u5' },
    { name: 'IceDay-v0.48.0-win-x64-portable.zip', browser_download_url: 'u6' }
  ];
  const hit = ud.pickPortableAsset(assets);
  assert.equal(hit && hit.browser_download_url, 'u6');
  assert.equal(ud.pickPortableAsset(assets.filter(a => !/win-x64-portable\.zip$/.test(a.name))), null);
  assert.equal(ud.pickPortableAsset(null), null);
});

test('UD-02 downloadPortableUpdate 下载便携版并校验通过，写正式文件且不留 .part', async () => {
  const dir = dirFor('ok');
  const rel = makeRelease('v0.48');
  const sums = `${ZIP_SHA}  ${ZIP_NAME}\n`;
  const fetchImpl = makeFetch(rel, ZIP_BODY, sums);
  const progress = [];
  const r = await ud.downloadPortableUpdate({ tag: 'v0.48', release: rel, fetch: fetchImpl, dir, onProgress: p => progress.push(p) });
  assert.equal(r.ok, true);
  assert.equal(r.verified, true);
  assert.equal(r.reused, false);
  assert.equal(r.sha256, ZIP_SHA);
  assert.equal(r.expected, ZIP_SHA);
  assert.equal(r.name, ZIP_NAME);
  assert.equal(r.size, ZIP_BODY.length);
  assert.equal(r.filePath, path.join(dir, ZIP_NAME));
  assert.equal(fs.readFileSync(r.filePath, 'utf8'), ZIP_BODY.toString());
  assert.equal(fs.existsSync(r.filePath + '.part'), false);
  assert.ok(progress.length >= 1, '应有进度回调');
  assert.equal(progress[progress.length - 1].received, ZIP_BODY.length);
  assert.equal(progress[progress.length - 1].total, ZIP_BODY.length);
  // 只请求了 SHA256SUMS.txt 与便携版 zip，没有碰其它资产
  assert.equal(fetchImpl.calls.length, 2);
  assert.ok(fetchImpl.calls.every(u => /win-x64-portable\.zip$|SHA256SUMS\.txt$/.test(u)));
});

test('UD-03 哈希不一致：报 mismatch，删除已下载内容，不保留正式文件与 .part', async () => {
  const dir = dirFor('mismatch');
  const rel = makeRelease('v0.48');
  const sums = `${'0'.repeat(64)}  ${ZIP_NAME}\n`;
  const r = await ud.downloadPortableUpdate({ tag: 'v0.48', release: rel, fetch: makeFetch(rel, ZIP_BODY, sums), dir });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'mismatch');
  assert.equal(r.sha256, ZIP_SHA);
  assert.equal(fs.existsSync(path.join(dir, ZIP_NAME)), false);
  assert.equal(fs.existsSync(path.join(dir, ZIP_NAME + '.part')), false);
});

test('UD-04 Release 没有 Windows 便携版资产：报 no-asset，不下载任何文件', async () => {
  const dir = dirFor('no-asset');
  const rel = makeRelease('v0.48', { zip: false });
  const fetchImpl = makeFetch(rel, ZIP_BODY, '');
  const r = await ud.downloadPortableUpdate({ tag: 'v0.48', release: rel, fetch: fetchImpl, dir });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-asset');
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(fs.readdirSync(dir).length, 0);
});

test('UD-05 只有 arm64 便携版时同样报 no-asset（不回退下载其它架构）', async () => {
  const dir = dirFor('arm64-only');
  const rel = makeRelease('v0.48', { zip: false });
  rel.assets = [
    { name: 'IceDay-v0.48.0-win-arm64-portable.zip', size: 5, browser_download_url: 'https://example.test/arm64.zip' },
    { name: 'SHA256SUMS.txt', size: 90, browser_download_url: 'https://example.test/SHA256SUMS.txt' }
  ];
  const calls = [];
  const r = await ud.downloadPortableUpdate({ tag: 'v0.48', release: rel, fetch: async u => { calls.push(u); return new Response('x'); }, dir });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-asset');
  assert.equal(calls.length, 0);
});

test('UD-06 Release 缺少 SHA256SUMS.txt：报 no-sums，不下载 zip', async () => {
  const dir = dirFor('no-sums');
  const rel = makeRelease('v0.48', { sums: false });
  const fetchImpl = makeFetch(rel, ZIP_BODY, '');
  const r = await ud.downloadPortableUpdate({ tag: 'v0.48', release: rel, fetch: fetchImpl, dir });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-sums');
  assert.equal(fetchImpl.calls.length, 0);
});

test('UD-07 清单里没有便携版这一项：报 not-in-sums，不下载 zip', async () => {
  const dir = dirFor('not-in-sums');
  const rel = makeRelease('v0.48');
  const fetchImpl = makeFetch(rel, ZIP_BODY, `${'a'.repeat(64)}  other.zip\n`);
  const r = await ud.downloadPortableUpdate({ tag: 'v0.48', release: rel, fetch: fetchImpl, dir });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not-in-sums');
  assert.equal(fetchImpl.calls.length, 1);
  assert.ok(/SHA256SUMS\.txt$/.test(fetchImpl.calls[0]));
  assert.equal(fs.readdirSync(dir).length, 0);
});

test('UD-08 本机已有哈希一致的安装包：直接复用，不重复下载 zip', async () => {
  const dir = dirFor('reuse');
  fs.writeFileSync(path.join(dir, ZIP_NAME), ZIP_BODY);
  const rel = makeRelease('v0.48');
  const fetchImpl = makeFetch(rel, ZIP_BODY, `${ZIP_SHA}  ${ZIP_NAME}\n`);
  const r = await ud.downloadPortableUpdate({ tag: 'v0.48', release: rel, fetch: fetchImpl, dir });
  assert.equal(r.ok, true);
  assert.equal(r.reused, true);
  assert.equal(r.sha256, ZIP_SHA);
  assert.equal(fetchImpl.calls.length, 1, '只读清单，不重新下载 zip');
  assert.ok(/SHA256SUMS\.txt$/.test(fetchImpl.calls[0]));
});

test('UD-09 下载字节数与资产声明大小不符：报 incomplete，删除临时文件', async () => {
  const dir = dirFor('incomplete');
  const rel = makeRelease('v0.48', { zipSize: ZIP_BODY.length + 10 });
  const r = await ud.downloadPortableUpdate({ tag: 'v0.48', release: rel, fetch: makeFetch(rel, ZIP_BODY, `${ZIP_SHA}  ${ZIP_NAME}\n`), dir });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'incomplete');
  assert.equal(fs.existsSync(path.join(dir, ZIP_NAME)), false);
  assert.equal(fs.existsSync(path.join(dir, ZIP_NAME + '.part')), false);
});

test('UD-10 下载过程网络异常：报 download 并清理 .part', async () => {
  const dir = dirFor('neterr');
  const rel = makeRelease('v0.48');
  const boom = Object.assign(new TypeError('fetch failed'));
  const r = await ud.downloadPortableUpdate({ tag: 'v0.48', release: rel, fetch: makeFetch(rel, boom, `${ZIP_SHA}  ${ZIP_NAME}\n`), dir });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'download');
  assert.ok(/无法连接 GitHub|失败/.test(r.message));
  assert.equal(fs.readdirSync(dir).length, 0);
});

test('UD-11 未注入 release 时按 tag 请求 GitHub API，404 返回 no-release', async () => {
  const dir = dirFor('api404');
  const calls = [];
  const fetchImpl = async u => { calls.push(u); return new Response('{}', { status: 404 }); };
  const r = await ud.downloadPortableUpdate({ tag: 'v9.9', fetch: fetchImpl, dir });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-release');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('/releases/tags/v9.9'));
  assert.equal(r.message.includes('v9.9'), true);
});

test('UD-12 parseSums 兼容二进制星号前缀、大小写十六进制、注释与空行', () => {
  const text = [
    '# comment',
    '',
    ZIP_SHA.toUpperCase() + ' *' + ZIP_NAME,
    'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff  other.zip',
    'not a valid line'
  ].join('\r\n');
  const map = ud.parseSums(text);
  assert.equal(map.size, 2);
  assert.equal(map.get(ZIP_NAME), ZIP_SHA);
  assert.equal(map.get('other.zip'), 'f'.repeat(64));
});

test('UD-13 sha256File 流式计算与已知向量一致', async () => {
  const f = path.join(TMP, 'abc.txt');
  fs.writeFileSync(f, 'abc');
  assert.equal(await ud.sha256File(f), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
