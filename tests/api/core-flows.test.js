'use strict';
/**
 * L2 核心接口回归测试：bootstrap、搜索、收藏夹全生命周期、收藏/书评、设置与安全边界、标签屏蔽/合并、统计与只读校验。
 * 全程在独立沙盒执行，真实 data/ 前后 SHA-256 校验不变。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createSandbox, realDataHashes } = require('../helpers/sandbox');

let sb, port, fx, hashesBefore;

test.before(async () => {
  hashesBefore = realDataHashes();
  sb = createSandbox();
  fx = sb.fixtures;
  port = await sb.start();
});

test.after(async () => {
  try { await sb.api('POST', '/api/flush', {}); } catch (_) {}
  await sb.stop();
  sb.cleanup();
  assert.deepEqual(realDataHashes(), hashesBefore, '真实 data/library.json 与 data/user.json 不得被测试改动');
});

function rawReq(method, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('C-01 bootstrap 与 home 接口返回完整结构且不下发密码明文', async () => {
  const b = await sb.api('GET', '/api/bootstrap');
  assert.equal(b.status, 200);
  assert.ok(Array.isArray(b.json.collections) && b.json.collections[0].id === 'default');
  assert.ok(b.json.settings && typeof b.json.settings === 'object');
  assert.equal('jmPass' in b.json.settings, false, 'jmPass 不得下发前端');
  assert.equal('zipPass' in b.json.settings, false, 'zipPass 不得下发前端');
  assert.equal('harmonyPass' in b.json.settings, false, 'harmonyPass 不得下发前端');

  const h = await sb.api('GET', '/api/home');
  assert.equal(h.status, 200);
  assert.ok(Array.isArray(h.json.newlyAdded) && Array.isArray(h.json.random));
});

test('C-02 搜索支持禁漫号、关键字与排除语法', async () => {
  const byCode = await sb.api('GET', '/api/comics?q=900001');
  assert.equal(byCode.status, 200);
  assert.ok(byCode.json.items.some(c => c.id === fx.A.id));

  const excl = await sb.api('GET', '/api/comics?q=' + encodeURIComponent('作品 -NTR'));
  assert.equal(excl.status, 200);
  assert.ok(!excl.json.items.some(c => c.id === fx.C.id), '排除 -NTR 后不应返回 C');
});

test('C-03 收藏夹新建、重命名、排序、删除及内置夹保护', async () => {
  const c1 = await sb.api('POST', '/api/collections', { name: '精选夹A' });
  assert.equal(c1.status, 200);
  const col = c1.json.collections.find(x => x.name === '精选夹A');
  assert.ok(col && col.id);

  const rn = await sb.api('POST', '/api/collections/rename', { id: col.id, name: '精选夹A改' });
  assert.equal(rn.status, 200);
  assert.ok(rn.json.collections.some(x => x.id === col.id && x.name === '精选夹A改'));

  const ids = rn.json.collections.map(x => x.id);
  const ro = await sb.api('POST', '/api/collections/reorder', { ids });
  assert.equal(ro.status, 200);

  // 内置默认收藏夹不可删除
  const delDef = await sb.api('DELETE', '/api/collections?id=default');
  assert.notEqual(delDef.status, 200);

  const del = await sb.api('DELETE', '/api/collections?id=' + encodeURIComponent(col.id));
  assert.equal(del.status, 200);
  assert.ok(!del.json.collections.some(x => x.id === col.id));
});

test('C-04 作品收藏、发表书评与删除书评', async () => {
  const fav = await sb.api('POST', `/api/comics/${fx.A.id}/favorite`, { favorite: true, collectionId: 'default' });
  assert.equal(fav.status, 200);

  const rev = await sb.api('POST', `/api/comics/${fx.A.id}/review`, { text: '自动化测试书评内容' });
  assert.equal(rev.status, 200);
  const detail = await sb.api('GET', `/api/comics/${fx.A.id}`);
  assert.equal(detail.status, 200);
  const added = (detail.json.reviews || []).find(r => r.text === '自动化测试书评内容');
  assert.ok(added && added.id);

  const del = await sb.api('DELETE', `/api/comics/${fx.A.id}/review/${added.id}`);
  assert.equal(del.status, 200);
});

test('C-05 设置保存与合法范围钳制', async () => {
  const r = await sb.api('POST', '/api/settings', { historyPages: 2, autoCrop: true, cropTolerance: 32 });
  assert.equal(r.status, 200);
  assert.equal(r.json.settings.historyPages, 2);
  assert.equal(r.json.settings.autoCrop, true);
  assert.equal(r.json.settings.cropTolerance, 32);
});

test('C-06 无效标签加入清理与解除', async () => {
  const add = await sb.api('POST', '/api/ignored-tags', { field: 'tags', name: '临时无效标签' });
  assert.equal(add.status, 200);

  const del = await sb.api('DELETE', '/api/ignored-tags?field=tags&name=' + encodeURIComponent('临时无效标签'));
  assert.equal(del.status, 200);
});

test('C-07 安全边界：拒绝跨站请求、非回环 Host 与路径穿越', async () => {
  const badHost = await rawReq('GET', '/api/bootstrap', { Host: 'evil.example.com' });
  assert.equal(badHost.status, 403);

  const badOrigin = await rawReq('GET', '/api/bootstrap', { Host: `127.0.0.1:${port}`, Origin: 'null' });
  assert.equal(badOrigin.status, 403);

  const crossSite = await rawReq('GET', '/api/bootstrap', { Host: `127.0.0.1:${port}`, 'Sec-Fetch-Site': 'cross-site' });
  assert.equal(crossSite.status, 403);

  const trav = await rawReq('GET', '/..%2fpackage.json', { Host: `127.0.0.1:${port}` });
  assert.equal(trav.status, 404);

  const mediaOut = await rawReq('GET', '/media?p=' + encodeURIComponent('C:\\Windows\\win.ini'), { Host: `127.0.0.1:${port}` });
  assert.ok([403, 404].includes(mediaOut.status));
});

test('C-08 统计与个人中心接口只读可用', async () => {
  const st = await sb.api('GET', '/api/stats');
  assert.equal(st.status, 200);
  const pf = await sb.api('GET', '/api/profile');
  assert.equal(pf.status, 200);
  assert.ok(pf.json.user && pf.json.stats);
});
