'use strict';
/**
 * L1 回归测试：src/metadata/apply.js 的抓取标题清洗与写回。
 * 防回归：v0.46 拆分 metadata 后 cleanFetchedTitle 用了 stripLeadingIndexNumber / hasResidualBrackets
 * 但 apply.js 没导入，导致所有抓取成功写回在压缩包解压改名后抛 ReferenceError（不入库、不删原包）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { applyMetadata, comicFromEntry } = require('../../src/metadata');

const baseComic = (over = {}) => Object.assign({
  id: 't-apply', title: '1499638', code: '1499638', folderName: '1499638',
  authors: [], tags: [], characters: [], works: [], description: '', uploader: ''
}, over);

test('无括号标题写回：不抛错且保留清洗后的标题', () => {
  const c = baseComic();
  assert.doesNotThrow(() => applyMetadata(c, {
    code: '1499638', title: '測試標題 テスト', authors: ['テスト作者'],
    tags: ['纯爱', '中文'], characters: ['角色A'], works: ['原作B'],
    description: '简介', uploader: '上傳者', publishDate: '2026-01-01'
  }, 'online', { replaceLists: true }));
  assert.equal(c.title, '測試標題 テスト');
  assert.deepEqual(c.authors, ['テスト作者']);
  assert.deepEqual(c.tags, ['纯爱', '中文']);
  assert.deepEqual(c.characters, ['角色A']);
  assert.deepEqual(c.works, ['原作B']);
});

test('带括号标题写回：走 pickTitleFromName + hasResidualBrackets 不抛错', () => {
  const c = baseComic();
  applyMetadata(c, {
    code: '1499638', title: '[社团 (作者A)] 测试作品 [中国翻訳]',
    authors: ['作者A'], tags: ['纯爱'], characters: [], works: []
  }, 'online', { replaceLists: true });
  assert.equal(c.title, '测试作品');
  assert.ok(c.authors.includes('作者A'));
});

test('标题开头的编号被剥离；纯编号标题替换为抓取标题', () => {
  const c = baseComic();
  applyMetadata(c, {
    code: '1499638', title: '3 编号开头标题', authors: ['作者B'], tags: [], characters: [], works: []
  }, 'online', { replaceLists: true });
  assert.equal(c.title, '编号开头标题');

  const d = comicFromEntry({
    id: 't-entry', path: 'X:/lib/1499638', folderName: '1499638', title: '1499638',
    code: '1499638', pageCount: 2, cover: 'X:/lib/1499638/00001.webp', chapters: []
  });
  applyMetadata(d, { code: '1499638', title: '纯编号入库后的标题', authors: [], tags: [], characters: [], works: [] }, 'online', { replaceLists: true });
  assert.equal(d.title, '纯编号入库后的标题');
});

test('站点名不作为标题写回；空标题保留原值', () => {
  const c = baseComic({ title: '原名' });
  applyMetadata(c, { code: '1499638', title: '禁漫天堂', authors: [], tags: [], characters: [], works: [] }, 'online', {});
  assert.equal(c.title, '原名');
  applyMetadata(c, { code: '1499638', title: '', authors: [], tags: [], characters: [], works: [] }, 'online', {});
  assert.equal(c.title, '原名');
});
