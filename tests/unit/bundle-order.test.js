'use strict';
/**
 * L2 回归测试：合集成员顺序（隔离沙盒，真实 HTTP，不触碰真实 data/）
 *  - 创建合集必须保留请求里 ids 的顺序（编辑器里调好的顺序不能被书库位置锚点强行顶回首位）；
 *  - 合集在书库的位置锚定（addedAt 取锚点作品）与默认行为不变；
 *  - 合集详情 bundleItems 顺序与保存一致；
 *  - 编辑合集调换顺序生效；
 *  - 长按拖动合并统一「被拖动的那块叠在上面、排在前面」：普通→普通 [被拖, 目标]、合集名取被拖动作品，书库位置落在目标（被叠上去）作品处；
 *    普通→合集 [被拖, ...目标成员]（目标位置不变）；合集→普通 [...被拖成员, 目标]（位置落在目标作品处）；合集→合集 [...被拖成员, ...目标成员]（目标位置不变）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSandbox } = require('../helpers/sandbox');

let sb, sb2, createdId, mergedId;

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

test('BO-04 拖动合并「普通→普通」：被拖动作品排在首位且合集名取被拖动作品，合集位置落在目标作品处', async () => {
  // 夹具 addedAt：A < C；拖动 A 放到 C 上松手 → 成员顺序 [A, C]，合集名取 A（被拖动），位置取目标 C 的 addedAt
  const r = await sb2.api('POST', '/api/bundles/merge', { sourceId: 't-normal-a', targetId: 't-normal-c' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.bundle.title, '正常作品A', '接口返回的新合集名应取被拖动的作品 A');
  const b = diskBundle(sb2, r.json.bundle.id);
  assert.ok(b && b.isBundle);
  assert.deepEqual(b.bundleIds, ['t-normal-a', 't-normal-c']);
  assert.equal(b.title, '正常作品A', '新合集名取被拖动的作品 A，不是目标 C');
  assert.equal(b.addedAt, sb2.fixtures.C.addedAt);
  mergedId = b.id;
});

test('BO-05 拖动合并「普通→合集」：被拖作品叠到合集最前，目标标题与位置不变', async () => {
  const before = diskBundle(sb2, 't-bundle-sel');
  const r = await sb2.api('POST', '/api/bundles/merge', { sourceId: 't-fav-f', targetId: 't-bundle-sel' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const b = diskBundle(sb2, 't-bundle-sel');
  assert.equal(b.title, before.title, '目标合集标题不变');
  assert.equal(b.addedAt, before.addedAt, '目标合集位置不变');
  assert.deepEqual(b.bundleIds, ['t-fav-f', 'tsel-m1', 'tsel-m2', 'tsel-m3']);
});

test('BO-06 拖动合并「合集→普通」：被拖合集成员排在目标作品前面，源合集解散', async () => {
  const r = await sb2.api('POST', '/api/bundles/merge', { sourceId: 't-bundle-1', targetId: 't-failed' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const b = diskBundle(sb2, r.json.bundle.id);
  assert.ok(b && b.isBundle);
  assert.equal(b.title, '三成员合集', '新合集标题沿用被拖合集原名');
  assert.deepEqual(b.bundleIds, ['tb1-m1', 'tb1-m2', 'tb1-m3', 't-failed']);
  assert.equal(b.addedAt, sb2.fixtures.FAIL.addedAt, '新合集位置落在目标作品 t-failed 处，不跳到最前');
  assert.equal(diskBundle(sb2, 't-bundle-1'), undefined, '源合集壳已解散');
});

test('BO-07 拖动合并「合集→合集」：被拖合集成员整体排在目标合集前面，目标标题不变', async () => {
  const before = diskBundle(sb2, 't-bundle-sel');
  const r = await sb2.api('POST', '/api/bundles/merge', { sourceId: mergedId, targetId: 't-bundle-sel' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const b = diskBundle(sb2, 't-bundle-sel');
  assert.equal(b.title, before.title, '目标合集标题不变');
  assert.deepEqual(b.bundleIds,
    ['t-normal-a', 't-normal-c', 't-fav-f', 'tsel-m1', 'tsel-m2', 'tsel-m3']);
  assert.equal(diskBundle(sb2, mergedId), undefined, '被拖合集壳已解散');
});

test('BO-08 复现：较新作品拖到较旧作品上 → 合集落在目标位置；再把合集拖到另一目标 → 仍落在新目标位置', async () => {
  // 夹具 addedAt：A（最旧）< C < F（较新）。用户步骤：a b c d 中把较靠前的 F 拖到较靠后的 A，再把结果拖到 C。
  const s = createSandbox();
  await s.start();
  try {
    const r1 = await s.api('POST', '/api/bundles/merge', { sourceId: 't-fav-f', targetId: 't-normal-a' });
    assert.equal(r1.status, 200, JSON.stringify(r1.json));
    const x = diskBundle(s, r1.json.bundle.id);
    assert.ok(x && x.isBundle);
    assert.equal(x.title, '收藏作品F', '合集名仍取被拖动作品');
    assert.deepEqual(x.bundleIds, ['t-fav-f', 't-normal-a']);
    assert.equal(x.addedAt, s.fixtures.A.addedAt, '普通→普通：位置取目标 A，而非较新的源 F');
    const l1 = (await s.api('GET', '/api/comics')).json.items.map(c => c.id);
    assert.equal(l1[l1.length - 1], x.id, '合集落在目标 A 原位（可见列表最末），不留在源 F 的位置');
    assert.notEqual(l1[0], x.id, '合集不应跑到书库最前');

    const r2 = await s.api('POST', '/api/bundles/merge', { sourceId: x.id, targetId: 't-normal-c' });
    assert.equal(r2.status, 200, JSON.stringify(r2.json));
    const y = diskBundle(s, r2.json.bundle.id);
    assert.ok(y && y.isBundle);
    assert.equal(y.title, '收藏作品F', '合集→普通：标题沿用被拖合集原名');
    assert.deepEqual(y.bundleIds, ['t-fav-f', 't-normal-a', 't-normal-c']);
    assert.equal(y.addedAt, s.fixtures.C.addedAt, '合集→普通：位置取目标 C，不再 nowISO 跳到最前');
    assert.equal(diskBundle(s, x.id), undefined, '旧合集壳已解散');
    const l2 = (await s.api('GET', '/api/comics')).json.items.map(c => c.id);
    assert.equal(l2[l2.length - 1], y.id, '新合集落在目标 C 原位（A/C/F 全部隐藏后仅剩它最旧）');
    assert.notEqual(l2[0], y.id, '新合集不得跳到书库最前');
    assert.ok(!l2.includes('t-normal-c') && !l2.includes('t-normal-a') && !l2.includes('t-fav-f'), '成员不单独显示');
  } finally {
    try { await s.stop(); } catch (_) {}
    s.cleanup();
  }
});
