'use strict';
/**
 * L1 纯模块测试示例：无效标签库 1:1 精确匹配（ignoredKey 只去首尾空白，不做全半角/繁简/大小写/内部空白归一）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ignoredKey, tagKey } = require('../../src/tag-normalize.js');

test('ignoredKey 严格精确：仅去首尾空白', () => {
  assert.equal(ignoredKey(' NTR '), 'NTR');
  assert.equal(ignoredKey('NTR'), 'NTR');
  assert.notEqual(ignoredKey('ntr'), ignoredKey('NTR'));
  assert.notEqual(ignoredKey('ＮＴＲ'), ignoredKey('NTR'));
  assert.notEqual(ignoredKey('N T R'), ignoredKey('NTR'));
  assert.notEqual(ignoredKey('純愛'), ignoredKey('纯爱'));
});

test('tagKey 归一与 ignoredKey 不同口径', () => {
  assert.equal(tagKey('NTR'), tagKey('ntr'));
  assert.notEqual(ignoredKey('NTR'), ignoredKey('ntr'));
});
