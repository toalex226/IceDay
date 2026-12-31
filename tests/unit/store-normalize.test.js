'use strict';
/**
 * L1 单元测试：Store 数据归一化与磁盘拆分（纯内存执行，不写真实 data/）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT, splitForDisk } = require('../../src/store/shared');
const normalizeProto = require('../../src/store/normalize');

function makeMockStore(dataPatch = {}) {
  const obj = Object.create(normalizeProto);
  obj.data = Object.assign(DEFAULT(), dataPatch);
  return obj;
}

test('DEFAULT() 提供完整默认结构且包含内置默认收藏夹', () => {
  const d = DEFAULT();
  assert.equal(d.version, 1);
  assert.ok(Array.isArray(d.comics));
  assert.ok(Array.isArray(d.collections));
  assert.equal(d.collections[0].id, 'default');
  assert.equal(d.collections[0].builtin, true);
  assert.equal(d.settings.readerPageQuality, 'auto');
  assert.equal(d.settings.profileReviewStyle, 'a');
});

test('normalizeCollections() 补齐内置夹并将旧收藏归入 default', () => {
  const s = makeMockStore({
    collections: [{ id: 'custom1', name: '自建夹' }],
    comics: [
      { id: 'c1', favorite: true },
      { id: 'c2', favorite: true, collectionId: 'missing-id' },
      { id: 'c3', favorite: true, collectionId: 'custom1' }
    ]
  });
  const dirty = s.normalizeCollections();
  assert.equal(dirty, true);
  assert.equal(s.data.collections[0].id, 'default');
  assert.equal(s.data.collections[0].builtin, true);
  assert.equal(s.data.comics[0].collectionId, 'default');
  assert.equal(s.data.comics[1].collectionId, 'default');
  assert.equal(s.data.comics[2].collectionId, 'custom1');
});

test('normalizeHistoryPages() 从旧 historyLimit 折算 historyPages 并钳制在 1–3 页', () => {
  const s = makeMockStore({ settings: { ...DEFAULT().settings, historyLimit: 128 } });
  delete s.data.settings.historyPages;
  assert.equal(s.normalizeHistoryPages(), true);
  assert.equal(s.data.settings.historyPages, 2);
  assert.equal(s.data.settings.historyLimit, 128);

  const sHigh = makeMockStore({ settings: { ...DEFAULT().settings, historyPages: 99 } });
  assert.equal(sHigh.normalizeHistoryPages(), true);
  assert.equal(sHigh.data.settings.historyPages, 3);
  assert.equal(sHigh.data.settings.historyLimit, 192);
});

test('normalizeLegacyBg() 清理已废弃的 topBg* 字段', () => {
  const s = makeMockStore({
    settings: { ...DEFAULT().settings, topBgMode: 'color', topBgColor: '#000', topBgImage: 'x.png' }
  });
  assert.equal(s.normalizeLegacyBg(), true);
  assert.equal('topBgMode' in s.data.settings, false);
  assert.equal('topBgColor' in s.data.settings, false);
  assert.equal('topBgImage' in s.data.settings, false);
  assert.equal(s.normalizeLegacyBg(), false);
});

test('ensureFirstOpenedAt() 用 createdAt 回填缺失的首次打开时间', () => {
  const s = makeMockStore({ firstOpenedAt: '', createdAt: '2025-06-01T00:00:00.000Z' });
  assert.equal(s.ensureFirstOpenedAt(), true);
  assert.equal(s.data.firstOpenedAt, '2025-06-01T00:00:00.000Z');
  assert.equal(s.ensureFirstOpenedAt(), false);
});

test('splitForDisk() 严格分离作品数据与用户行为数据', () => {
  const data = Object.assign(DEFAULT(), {
    comics: [{ id: 'x1', title: '测试', path: 'D:/m/x1', favorite: true, progress: { page: 5 }, views: 3 }]
  });
  const { lib, user } = splitForDisk(data);
  assert.equal('settings' in lib, false);
  assert.equal('collections' in lib, false);
  assert.equal(lib.comics[0].title, '测试');
  assert.equal('favorite' in lib.comics[0], false);
  assert.equal('progress' in lib.comics[0], false);
  assert.equal(user.schema, 1);
  assert.equal(user.comics.x1.favorite, true);
  assert.equal(user.comics.x1.progress.page, 5);
  assert.equal(user.comics.x1.views, 3);
});
