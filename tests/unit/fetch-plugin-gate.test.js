'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const pm = require('../../src/plugin-manager');
const failed = require('../../src/failed');
const { hasFetchPluginEnabled } = require('../../src/fetch-gate');
const { APP_ROOT } = require('../../src/util');

test('FG-01: 未启用 JMComic-Tag-Skill 与 Ehentai-Tag 时，markUnfetched 不打失败标记且 markLegacyUnfetched 跳过', () => {
  const origIsEnabled = pm.isEnabled;
  pm.isEnabled = () => false;
  try {
    assert.equal(hasFetchPluginEnabled(), false);
    const comic = { id: 'c1', title: '纯本地作品', path: 'X:\\lib\\c1', folderRoot: 'X:\\lib', metaSource: 'local', tags: [] };
    const reason = failed.markUnfetched(comic, { onlineAllowed: false, onlineDisabled: false });
    assert.equal(reason, '');
    assert.equal(comic.inFailed, undefined);
    assert.equal(failed.markLegacyUnfetched(), 0);
  } finally {
    pm.isEnabled = origIsEnabled;
  }
});

test('FG-02: 启用 JMComic-Tag-Skill 或 Ehentai-Tag 之一时，markUnfetched 正常归类未抓取作品', () => {
  const origIsEnabled = pm.isEnabled;
  for (const enabledId of ['JMComic-Tag-Skill', 'Ehentai-Tag']) {
    pm.isEnabled = id => id === enabledId;
    try {
      assert.equal(hasFetchPluginEnabled(), true);
      const comic = { id: 'c2', title: '测试作品', path: 'X:\\lib\\c2', folderRoot: 'X:\\lib', metaSource: 'local', tags: [] };
      const reason = failed.markUnfetched(comic, { onlineAllowed: true, onlineDisabled: false });
      assert.ok(reason.length > 0);
      assert.equal(comic.inFailed, true);
    } finally {
      pm.isEnabled = origIsEnabled;
    }
  }
});

test('FG-03: 前端调用 /api/metadata/batch-status 前必须先判断 JMComic-Tag-Skill 插件已启用', () => {
  const appJs = fs.readFileSync(path.join(APP_ROOT, 'public', 'app.js'), 'utf8');
  const fetchToolsJs = fs.readFileSync(path.join(APP_ROOT, 'public', 'js', 'fetch-tools.js'), 'utf8');
  assert.ok(appJs.includes("pluginEnabled('JMComic-Tag-Skill')"), 'public/app.js 应检查 JMComic-Tag-Skill');
  assert.ok(fetchToolsJs.includes("'JMComic-Tag-Skill'"), 'public/js/fetch-tools.js 应检查 JMComic-Tag-Skill');
});

test('FG-04: 括号外正文含「中文/汉化」等字样不被当噪声误删，括号内汉化组仍正常过滤', () => {
  const { parseFolderName } = require('../../src/scanner');
  assert.equal(parseFolderName('[社团B] 中文单本作品').title, '中文单本作品');
  assert.equal(parseFolderName('[XX汉化组] 星夜物语 [中文]').title, '星夜物语');
});
