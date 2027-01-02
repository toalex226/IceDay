'use strict';
/**
 * Ehentai 结构跳过规则在「禁漫 + Ehentai 双插件同时启用」时失效：
 * 禁漫抓取失败的作品（带禁漫号）仍允许按名称进入 Ehentai 精确匹配，历史按该规则写下的
 * ehSkipped 也视为无效；只启用 Ehentai 时保持原跳过规则，其它跳过原因与分话/合集跳过不变。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
process.env.ICEDAY_EH_GAP_MS = '0';

const TARGET = 'plugins/Ehentai-Tag/backend.js';

function loadEhentai(enabledIds, comics = []) {
  const calls = { apply: [], save: 0, fetch: [] };
  const enabled = new Set(enabledIds);
  const storeStub = {
    data: { ehBindings: {} },
    settings: { onlineMetadata: true },
    comics,
    tagAliases: [],
    rememberTagAlias() {},
    save() { calls.save++; }
  };
  const stubs = {
    'src/store': storeStub,
    'src/failed': { clearFailedFlag: () => false, writeFailureList() {} },
    'src/api-shared': {
      applyFetched(comic, meta, source, opts) {
        calls.apply.push({ meta, source, opts });
        comic.tags = meta.tags || [];
        comic.authors = meta.authors || [];
        comic.characters = meta.characters || [];
        comic.works = meta.works || [];
        comic.metaSource = source;
      }
    },
    'src/plugin-manager': {
      isEnabled: id => enabled.has(id),
      handler: () => null
    }
  };
  const resolved = {};
  for (const [rel, exp] of Object.entries(stubs)) {
    const p = require.resolve(path.join(ROOT, rel));
    resolved[p] = require.cache[p];
    require.cache[p] = { id: p, filename: p, loaded: true, exports: exp };
  }
  const targetPath = require.resolve(path.join(ROOT, TARGET));
  const prevTarget = require.cache[targetPath];
  delete require.cache[targetPath];
  const mod = require(targetPath);
  const backend = mod();
  const restore = () => {
    if (prevTarget) require.cache[targetPath] = prevTarget; else delete require.cache[targetPath];
    for (const [p, old] of Object.entries(resolved)) {
      if (old) require.cache[p] = old; else delete require.cache[p];
    }
  };
  return { backend, calls, storeStub, restore };
}

function codeComic(extra = {}) {
  return Object.assign({
    id: 'c-code', title: '测试作品', folderName: '测试作品_422866', altTitle: '',
    path: 'X:\\lib\\测试作品_422866', code: '422866', pageCount: 10, metaSource: 'local',
    tags: [], authors: [], characters: [], works: [], reviews: []
  }, extra);
}

function ehFetchStub(calls, { empty = false, title = '测试作品', filecount = 10 } = {}) {
  return async (url) => {
    calls.fetch.push(String(url));
    if (String(url).includes('api.e-hentai.org')) {
      const gmetadata = empty ? [] : [{
        gid: 12345, token: 'abcdef1234', title, title_jpn: '', filecount,
        tags: [{ namespace: 'female', tag: 'big breasts' }]
      }];
      return { ok: true, status: 200, json: async () => ({ gmetadata }) };
    }
    const html = empty ? '<html><body>No hits</body></html>'
      : '<html><body><a href="/g/12345/abcdef1234/"><img title="测试作品" src="https://ehgt.org/t.jpg"></a></body></html>';
    return { ok: true, status: 200, text: async () => html };
  };
}

const BOTH = ['JMComic-Tag-Skill', 'Ehentai-Tag'];
const EH_ONLY = ['Ehentai-Tag'];

test('ES-01: 双插件同时启用时，带禁漫号与上级目录带禁漫号不再算结构跳过；单启用/双停用仍跳过', () => {
  const both = loadEhentai(BOTH);
  try {
    assert.equal(both.backend.debug.structuralSkipReason(codeComic()), '');
    const nested = codeComic({ id: 'c-parent', folderName: '测试作品', path: 'X:\\lib\\测试作品_1114754\\测试作品', code: '' });
    assert.equal(both.backend.debug.structuralSkipReason(nested), '');
  } finally { both.restore(); }

  const ehOnly = loadEhentai(EH_ONLY);
  try {
    assert.match(ehOnly.backend.debug.structuralSkipReason(codeComic()), /^自带禁漫号（422866）/);
    const nested = codeComic({ id: 'c-parent', folderName: '测试作品', path: 'X:\\lib\\测试作品_1114754\\测试作品', code: '' });
    assert.match(ehOnly.backend.debug.structuralSkipReason(nested), /^上级目录已带禁漫号（1114754）/);
  } finally { ehOnly.restore(); }

  const none = loadEhentai([]);
  try {
    assert.match(none.backend.debug.structuralSkipReason(codeComic()), /^自带禁漫号/);
  } finally { none.restore(); }
});

test('ES-02: 双插件同时启用时，分话目录与合集成员仍按结构跳过', () => {
  const { backend, restore } = loadEhentai(BOTH);
  try {
    const chapter = codeComic({ id: 'c-ch', title: '第01话', folderName: '第01话' });
    assert.match(backend.debug.structuralSkipReason(chapter), /分话目录/);
    const member = codeComic({ id: 'c-bundle', inBundleId: 'bundle-1' });
    assert.equal(backend.debug.structuralSkipReason(member), '是合集里的分册，不单独搜');
  } finally { restore(); }
});

test('ES-03: 双插件同时启用时，禁漫失败后带禁漫号+旧跳过标记的作品会真实进入 Ehentai 搜索并写回', async () => {
  const { backend, calls, restore } = loadEhentai(BOTH);
  const prevFetch = global.fetch;
  global.fetch = ehFetchStub(calls);
  try {
    const comic = codeComic({
      ehSkipped: true, ehSkippedAt: '2027-01-01T00:00:00.000Z',
      ehSkipReason: '自带禁漫号（422866），按禁漫逻辑处理，不搜 Ehentai',
      ehNote: 'Ehentai 跳过：自带禁漫号（422866），按禁漫逻辑处理，不搜 Ehentai'
    });
    const ok = await backend.enrichFallback(comic, { settings: { onlineMetadata: true }, deferSave: true });
    assert.equal(ok, true, '双启用时旧禁漫号跳过标记应失效，按名称匹配成功');
    assert.equal(comic.metaSource, 'ehentai');
    assert.equal(comic.ehGid, '12345');
    assert.equal(comic.ehSkipped, undefined, '命中后旧跳过标记必须被清掉');
    assert.equal(calls.apply.length, 1);
    assert.equal(calls.apply[0].source, 'ehentai');
    assert.ok(calls.fetch.length >= 2, '应实际请求搜索页与 gdata');
  } finally {
    global.fetch = prevFetch;
    restore();
  }
});

test('ES-04: 仅启用 Ehentai（禁漫未启用）时保持原跳过规则：不搜索、写自带禁漫号跳过', async () => {
  const calls = { apply: [], save: 0, fetch: [] };
  const { backend, restore } = loadEhentai(EH_ONLY);
  const prevFetch = global.fetch;
  global.fetch = ehFetchStub(calls);
  try {
    const fresh = codeComic({ id: 'c-fresh' });
    const ok = await backend.enrichFallback(fresh, { settings: { onlineMetadata: true }, deferSave: true });
    assert.equal(ok, false);
    assert.equal(calls.fetch.length, 0, '单启用 Ehentai 时带禁漫号作品不应联网搜索');
    assert.equal(fresh.ehSkipped, true);
    assert.match(fresh.ehSkipReason, /^自带禁漫号（422866）/);

    const old = codeComic({
      id: 'c-old', ehSkipped: true, ehSkipReason: '自带禁漫号（422866），按禁漫逻辑处理，不搜 Ehentai'
    });
    const ok2 = await backend.enrichFallback(old, { settings: { onlineMetadata: true }, deferSave: true });
    assert.equal(ok2, false);
    assert.equal(calls.fetch.length, 0);
  } finally {
    global.fetch = prevFetch;
    restore();
  }
});

test('ES-05: 双启用下非禁漫原因的跳过仍生效；禁漫号旧标记重搜无果会改记为未找到同名作品', async () => {
  const calls = { apply: [], save: 0, fetch: [] };
  const { backend, restore } = loadEhentai(BOTH);
  const prevFetch = global.fetch;
  global.fetch = ehFetchStub(calls, { empty: true });
  try {
    const skipped = codeComic({ id: 'c-nomatch', ehSkipped: true, ehSkipReason: '未找到同名作品' });
    assert.equal(await backend.enrichFallback(skipped, { settings: { onlineMetadata: true }, deferSave: true }), false);
    assert.equal(calls.fetch.length, 0, '非禁漫原因跳过仍应直接短路');

    const legacy = codeComic({
      id: 'c-legacy', ehSkipped: true, ehSkipReason: '自带禁漫号（422866），按禁漫逻辑处理，不搜 Ehentai'
    });
    assert.equal(await backend.enrichFallback(legacy, { settings: { onlineMetadata: true }, deferSave: true }), false);
    assert.ok(calls.fetch.length >= 1, '旧禁漫号跳过标记应被忽略并重新搜索');
    assert.equal(legacy.ehSkipped, true);
    assert.equal(legacy.ehSkipReason, '未找到同名作品', '未命中后应改记真实跳过原因');
  } finally {
    global.fetch = prevFetch;
    restore();
  }
});

test('ES-06: 批量资格：双启用时带禁漫号与旧跳过标记的作品重新可抓，单启用/其它跳过/分话/合集成员仍排除', () => {
  const legacy = codeComic({
    id: 'c-b1', ehSkipped: true, ehSkipReason: '自带禁漫号（422866），按禁漫逻辑处理，不搜 Ehentai'
  });
  const plain = codeComic({ id: 'c-b2' });
  const noMatch = codeComic({ id: 'c-b3', ehSkipped: true, ehSkipReason: '未找到同名作品' });
  const chapter = codeComic({ id: 'c-b4', title: '第01话', folderName: '第01话' });
  const member = codeComic({ id: 'c-b5', inBundleId: 'bundle-1' });

  const both = loadEhentai(BOTH, [legacy, plain, noMatch, chapter, member]);
  try {
    const ids = both.backend.debug.batchPendingTargets().map(c => c.id);
    assert.deepEqual(ids.sort(), ['c-b1', 'c-b2']);
    assert.equal(both.backend.debug.batchEligible(noMatch), false);
    assert.equal(both.backend.debug.batchEligible(chapter), false);
    assert.equal(both.backend.debug.batchEligible(member), false);
  } finally { both.restore(); }

  const ehOnly = loadEhentai(EH_ONLY, [legacy, plain]);
  try {
    assert.deepEqual(ehOnly.backend.debug.batchPendingTargets().map(c => c.id), [], '仅启用 Ehentai 时带禁漫号作品不进入批量');
  } finally { ehOnly.restore(); }
});
