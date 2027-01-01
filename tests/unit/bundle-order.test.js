'use strict';
/**
 * L2 回归测试：合集成员顺序（隔离沙盒，真实 HTTP，不触碰真实 data/）
 *  - 创建合集必须保留请求里 ids 的顺序（编辑器里调好的顺序不能被书库位置锚点强行顶回首位）；
 *  - 合集在书库的位置锚定（addedAt 取锚点作品）与默认行为不变；
 *  - 合集详情 bundleItems 顺序与保存一致；
 *  - 编辑合集调换顺序生效；
 *  - 长按拖动合并「普通→普通」仍以位置最靠前的作品（锚点）为成员首位。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSandbox } = require('../helpers/sandbox');

let sb, sb2, createdId;

test.before(async () => {
  sb = createSandbox();
  await sb.start();
  sb2 = createSandbox();
  await sb2.start();
});

test.after(async () => {
  for (const s of [sb, sb2]) {
    if (!s) continue;
    try { await s.api('POST', '/api/flush', {}); } catch (_) {}
    await s.stop();
    s.cleanup();
  }
});

const diskBundle = (s, id) => s.readDisk().lib.comics.find(c => c.id === id);

test('BO-01 创建合集保留传入 ids 顺序，不再被锚点重排；合集位置仍锚定到最靠前作品', async () => {
  // 夹具 addedAt：A < C < F < FAIL（FAIL 最新 = 自动锚点，位于最后一位）
  const order = ['t-normal-a', 't-fav-f', 't-normal-c', 't-failed'];
  const r = await sb.api('POST', '/api/bundles', { title: '顺序测试', ids: order });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const b = diskBundle(sb, r.json.bundle.id);
  assert.ok(b && b.isBundle, '应写入合集记录');
  assert.deepEqual(b.bundleIds, order, '成员顺序必须与创建时传入的 ids 完全一致');
  assert.equal(b.addedAt, sb.fixtures.FAIL.addedAt, '合集位置仍锚定到书库最靠前（最新加入）的作品');
  createdId = b.id;
});

test('BO-02 合集详情 bundleItems 顺序与保存顺序一致', async () => {
  const detail = await sb.api('GET', '/api/comics/' + encodeURIComponent(createdId));
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.json.bundleItems.map(m => m.id), ['t-normal-a', 't-fav-f', 't-normal-c', 't-failed']);
});

test('BO-03 编辑合集调换顺序后保存生效', async () => {
  const reordered = ['t-failed', 't-normal-c', 't-fav-f', 't-normal-a'];
  const r = await sb.api('POST', '/api/bundles/edit', { id: createdId, title: '顺序测试', ids: reordered });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(diskBundle(sb, createdId).bundleIds, reordered);
  const detail = await sb.api('GET', '/api/comics/' + encodeURIComponent(createdId));
  assert.deepEqual(detail.json.bundleItems.map(m => m.id), reordered);
});

test('BO-04 拖动合并「普通→普通」仍以锚点（较新加入那部）为成员首位', async () => {
  // 夹具 addedAt：A < C；拖动 A 到 C 上合并 → 锚点 C 应为首位
  const r = await sb2.api('POST', '/api/bundles/merge', { sourceId: 't-normal-a', targetId: 't-normal-c' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const b = diskBundle(sb2, r.json.bundle.id);
  assert.ok(b && b.isBundle);
  assert.deepEqual(b.bundleIds, ['t-normal-c', 't-normal-a']);
  assert.equal(b.addedAt, sb2.fixtures.C.addedAt);
});
