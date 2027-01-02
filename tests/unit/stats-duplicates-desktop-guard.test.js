'use strict';
/**
 * 两处实测缺陷回归：
 *  - SD-01/02：Store.stats() 必须跳过 inDuplicates（重复检视库）记录，作品数/页数/收藏/书评都不误计；
 *  - SD-03：浏览器直连（非 Electron）模式打开失败名单不暴露 require('electron') 原始错误；
 *  - SD-04：其余打开/定位路由同样只在 Electron 下加载 electron，防止同类原始错误外泄。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const statsProto = require('../../src/store/library');
const { createSandbox, realDataHashes } = require('../helpers/sandbox');

const ROOT = path.resolve(__dirname, '../..');

function makeState(comics) {
  return {
    _rev: 1, _statsRev: -1, _statsCache: null,
    data: { comics, folders: [], bookmarks: [] },
    comicInDisabledFolder: () => false
  };
}

test('SD-01 Store.stats() 排除 inDuplicates：作品数/页数/收藏/书评都不含重复件', () => {
  const comics = [
    { id: 'n1', pageCount: 10, favorite: true, reviews: [{ id: 'r1' }] },
    { id: 'd1', inDuplicates: true, pageCount: 99, favorite: true, reviews: [{ id: 'r2' }, { id: 'r3' }] },
    { id: 'b1', inBundleId: 'bundle1', pageCount: 20, favorite: true, reviews: [{ id: 'r4' }] },
    { id: 'f1', inFailed: true, pageCount: 30, favorite: true, reviews: [{ id: 'r5' }] },
    { id: 'l1', lost: true, pageCount: 40, favorite: true, reviews: [{ id: 'r6' }] },
    { id: 'l2', lost: true, recycledPath: '/recycle/x', pageCount: 50, favorite: true, reviews: [{ id: 'r7' }] }
  ];
  const out = statsProto.stats.call(makeState(comics), path.join(ROOT, 'delete'));
  assert.equal(out.comics, 1, '可见作品只有 1 部普通作品');
  assert.equal(out.pages, 10, '重复件页数不得计入');
  assert.equal(out.favorites, 1, '重复件收藏不得计入');
  assert.equal(out.reviews, 1, '重复件书评不得计入');
  assert.equal(out.lost, 1, '回收站条目不算失联');
});

test('SD-02 全部都是重复件时本地库统计为 0', () => {
  const comics = [
    { id: 'd1', inDuplicates: true, pageCount: 12, favorite: true, reviews: [{ id: 'r1' }] },
    { id: 'd2', inDuplicates: true, pageCount: 8, favorite: true, reviews: [{ id: 'r2' }] }
  ];
  const out = statsProto.stats.call(makeState(comics), path.join(ROOT, 'delete'));
  assert.equal(out.comics, 0);
  assert.equal(out.pages, 0);
  assert.equal(out.favorites, 0);
  assert.equal(out.reviews, 0);
});

test('SD-03 非桌面模式打开失败名单返回友好提示，不泄露 require electron 原始错误', async (t) => {
  const before = realDataHashes();
  const sb = createSandbox();
  t.after(() => sb.cleanup());
  await sb.start();
  t.after(() => sb.stop());
  assert.equal(process.versions.electron, undefined, '单测进程应为非 Electron 环境');
  for (const url of ['/api/failed/open-list', '/api/failed/open']) {
    const r = await sb.api('POST', url, {});
    assert.equal(r.status, 400, url + ' 应返回 400');
    assert.ok(r.json && typeof r.json.error === 'string');
    assert.match(r.json.error, /仅桌面客户端可打开文件/, url + ' 应给桌面前端提示');
    assert.ok(!/Cannot find module|Require stack|electron/i.test(r.json.error), url + ' 不得泄露原始错误：' + r.json.error);
  }
  assert.deepEqual(realDataHashes(), before, '真实 data/library.json、data/user.json 不得被改动');
});

test('SD-04 打开/定位路由统一只在 Electron 下加载 electron，不再有裸 require', () => {
  const files = ['history-failed', 'library-nav', 'exports', 'backup', 'forward', 'integrations', 'update'];
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, 'src/routes', f + '.js'), 'utf8');
    assert.ok(!/const el = require\('electron'\);/.test(src), f + '.js 不应裸 require electron');
    assert.match(src, /process\.versions\.electron \? require\('electron'\) : null/, f + '.js 应仅在 Electron 下加载 electron');
    assert.match(src, /if \(!el \|\| !el\.shell/, f + '.js 应对 !el 做守卫');
  }
});
