'use strict';
/**
 * L1 单元测试：src/local-integrity.js（版本更新时自动校验本地程序文件是否被篡改的唯一实现）
 * 覆盖：校验范围过滤、tag 候选（0.47.0 → v0.47.0 / v0.47）、git blob SHA-1 口径、
 * 全部一致、本地被修改、本地缺失、CRLF 工作树不误报、tag 404 回退、网络异常与无 tag 提示。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const li = require('../../src/local-integrity');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-localint-'));
test.after(() => { fs.rmSync(TMP, { recursive: true, force: true }); });

const PKG = '{"name":"iceday","version":"0.47.0"}\n';
const SRC_A = 'module.exports = 1;\n';
const SERVER = 'console.log("server");\n';

function makeRoot(name, files) {
  const root = path.join(TMP, name);
  fs.mkdirSync(root, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return root;
}

/** 用与官方同口径的 gitBlobSha 造 tag 树（含目录项与范围外文件，验证过滤）。 */
function treeOf(map) {
  const tree = [{ path: 'src', type: 'tree', sha: 'dir-sha' }];
  for (const [rel, text] of Object.entries(map)) {
    tree.push({ path: rel, type: 'blob', mode: '100644', sha: li.gitBlobSha(Buffer.from(text)) });
  }
  tree.push({ path: 'README.md', type: 'blob', mode: '100644', sha: li.gitBlobSha(Buffer.from('readme-official\n')) });
  tree.push({ path: 'tests/unit/x.test.js', type: 'blob', mode: '100644', sha: li.gitBlobSha(Buffer.from('test\n')) });
  return tree;
}

function treeFetch(byTag) {
  const calls = [];
  const impl = async url => {
    calls.push(String(url));
    const m = String(url).match(/\/git\/trees\/([^?]+)/);
    const tag = m && decodeURIComponent(m[1]);
    const hit = byTag[tag];
    if (hit instanceof Error) throw hit;
    if (!hit) return new Response('{"message":"Not Found"}', { status: 404 });
    return new Response(JSON.stringify({ sha: 'tree-sha', tree: hit, truncated: false }), { status: 200 });
  };
  impl.calls = calls;
  return impl;
}

const OFFICIAL = { 'server.js': SERVER, 'src/a.js': SRC_A, 'package.json': PKG };

test('LI-01 tagCandidates：0.47.0 → v0.47.0 / v0.47，非法版本返回空', () => {
  assert.deepEqual(li.tagCandidates('0.47.0'), ['v0.47.0', 'v0.47']);
  assert.deepEqual(li.tagCandidates('v0.48.0'), ['v0.48.0', 'v0.48']);
  assert.deepEqual(li.tagCandidates('0.47'), ['v0.47']);
  assert.deepEqual(li.tagCandidates(''), []);
  assert.deepEqual(li.tagCandidates('abc'), []);
});

test('LI-02 inIntegrityScope：只包含程序文件范围，拒绝文档/测试/数据/越界路径', () => {
  for (const p of ['server.js', 'package.json', 'src/a.js', 'public/js/x.js', 'desktop/main.js', 'plugins/duplicate-review/plugin.json', 'extension/manifest.json', 'extension-firefox/x.js'])
    assert.equal(li.inIntegrityScope(p), true, p);
  for (const p of ['README.md', 'CHANGELOG.md', 'tests/unit/x.test.js', 'tools/build-portable.js', 'data/library.json', 'plugins', 'src/../secret.js', '/abs/x.js', '', null])
    assert.equal(li.inIntegrityScope(p), false, String(p));
});

test('LI-03 gitBlobSha 与 git hash-object 同口径（hello\\n 已知向量）', () => {
  assert.equal(li.gitBlobSha(Buffer.from('hello\n')), 'ce013625030ba8dba906f756967f9e9ca394464a');
});

test('LI-04 本地与官方完全一致 → verified=true，范围外差异与本地多余文件忽略', async () => {
  const root = makeRoot('ok', {
    'server.js': SERVER,
    'src/a.js': SRC_A,
    'package.json': PKG,
    'README.md': '本地改过的说明\n',
    'tests/t.js': '本地测试\n',
    'src/extra-untracked.js': 'new file\n'
  });
  const r = await li.checkLocalIntegrity({ root, fetch: treeFetch({ 'v0.47.0': treeOf(OFFICIAL) }), fresh: true });
  assert.equal(r.ok, true);
  assert.equal(r.verified, true);
  assert.equal(r.tag, 'v0.47.0');
  assert.equal(r.checked, 3);
  assert.equal(r.matched, 3);
  assert.deepEqual(r.modified, []);
  assert.deepEqual(r.missing, []);
});

test('LI-05 本地文件内容被改 → modified 列出且 verified=false', async () => {
  const root = makeRoot('mod', { 'server.js': SERVER, 'src/a.js': 'module.exports = 999;\n', 'package.json': PKG });
  const r = await li.checkLocalIntegrity({ root, fetch: treeFetch({ 'v0.47.0': treeOf(OFFICIAL) }), fresh: true });
  assert.equal(r.ok, true);
  assert.equal(r.verified, false);
  assert.deepEqual(r.modified, ['src/a.js']);
  assert.deepEqual(r.missing, []);
  assert.equal(r.matched, 2);
});

test('LI-06 本地程序文件缺失 → missing 列出', async () => {
  const root = makeRoot('miss', { 'src/a.js': SRC_A, 'package.json': PKG });
  const r = await li.checkLocalIntegrity({ root, fetch: treeFetch({ 'v0.47.0': treeOf(OFFICIAL) }), fresh: true });
  assert.equal(r.verified, false);
  assert.deepEqual(r.missing, ['server.js']);
  assert.deepEqual(r.modified, []);
});

test('LI-07 本地为 CRLF 文本、官方 blob 为 LF → 按 LF 归一无误报', async () => {
  const root = makeRoot('crlf', {
    'server.js': SERVER.replace(/\n/g, '\r\n'),
    'src/a.js': SRC_A.replace(/\n/g, '\r\n'),
    'package.json': PKG.replace(/\n/g, '\r\n')
  });
  const r = await li.checkLocalIntegrity({ root, fetch: treeFetch({ 'v0.47.0': treeOf(OFFICIAL) }), fresh: true });
  assert.equal(r.ok, true);
  assert.equal(r.verified, true);
  assert.equal(r.matched, 3);
});

test('LI-08 v0.47.0 tag 不存在时回退到 v0.47', async () => {
  const root = makeRoot('fallback', OFFICIAL);
  const f = treeFetch({ 'v0.47': treeOf(OFFICIAL) });
  const r = await li.checkLocalIntegrity({ root, fetch: f, fresh: true });
  assert.equal(r.ok, true);
  assert.equal(r.tag, 'v0.47');
  assert.equal(r.verified, true);
  assert.equal(f.calls.length, 2);
  assert.match(f.calls[0], /\/git\/trees\/v0\.47\.0\?recursive=1$/);
  assert.match(f.calls[1], /\/git\/trees\/v0\.47\?recursive=1$/);
});

test('LI-09 网络异常 → ok=false network；tag 全不存在 → no-tag；无版本 → no-version', async () => {
  const root = makeRoot('err', { 'package.json': PKG });
  const net = await li.checkLocalIntegrity({ root, fetch: treeFetch({ 'v0.47.0': new TypeError('fetch failed') }), fresh: true });
  assert.equal(net.ok, false);
  assert.equal(net.reason, 'network');
  assert.match(net.message, /无法连接 GitHub/);

  const none = await li.checkLocalIntegrity({ root, fetch: treeFetch({}), fresh: true });
  assert.equal(none.ok, false);
  assert.equal(none.reason, 'no-tag');
  assert.match(none.message, /v0\.47\.0 \/ v0\.47/);

  const noRootPkg = makeRoot('nover', { 'src/a.js': SRC_A });
  const nv = await li.checkLocalIntegrity({ root: noRootPkg, fetch: treeFetch({}), fresh: true });
  assert.equal(nv.ok, false);
  assert.equal(nv.reason, 'no-version');
});
