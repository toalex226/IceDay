'use strict';
/**
 * 批量抓取「指定作品」范围（scope=ids）回归：
 * 设置页批量通道新增按 ids 精确重抓，完整写回元数据，不碰未指定作品，失败不把正常作品挪进失败库。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');

function loadBatch(stubs) {
  const resolved = {};
  for (const [rel, exp] of Object.entries(stubs)) {
    const p = require.resolve(path.join(ROOT, rel));
    resolved[p] = require.cache[p];
    require.cache[p] = { id: p, filename: p, loaded: true, exports: exp };
  }
  const target = require.resolve(path.join(ROOT, 'plugins/JMComic-Tag-Skill/batch.js'));
  const prev = require.cache[target];
  delete require.cache[target];
  const mod = require(target);
  const restore = () => {
    if (prev) require.cache[target] = prev; else delete require.cache[target];
    for (const [p, old] of Object.entries(resolved)) {
      if (old) require.cache[p] = old; else delete require.cache[p];
    }
  };
  return { mod, restore };
}

function makeStubs(comics, calls, fetchImpl) {
  return {
    'src/store': {
      comics, settings: { onlineMetadata: true },
      save() { calls.save++; }, purgeIgnoredAll: () => ({ removed: 0 })
    },
    'src/util': {
      sendJson(res, status, body) { res.status = status; res.body = body; },
      nowISO: () => '2027-01-02T00:00:00.000Z', isAppDir: () => false, isUnder: () => false, APP_ROOT: ROOT
    },
    'src/metadata': { fetchOnline: fetchImpl || (async (code, settings, options) => {
      calls.fetch.push({ code, options });
      return { code, title: '新标题' + code, authors: ['作者甲'], tags: ['标签一', '标签二', '标签三', '标签四', '标签五'], loggedIn: true };
    }) },
    'src/failed': {
      writeFailureList() {}, markFailed() { calls.failed++; return { marked: [] }; },
      restoreFailed: () => ({ restored: [] }), LIST_FILE: 'failed.txt'
    },
    'src/api': { helpers: {
      applyFetched(comic, remote) {
        comic.title = remote.title; comic.authors = remote.authors.slice(); comic.tags = remote.tags.slice(); comic.metaSource = 'online';
      },
      canAdoptFetchedCode: () => true, renameComicFolderForFetched: () => ({ name: '', renamed: false }),
      displayTitleOf: c => c.title
    } },
    'src/cancel': { createToken: () => 'tok', cancelToken() {}, releaseToken() {}, isCanceled: () => false },
    'src/title-noise-memory': { stats: () => ({ memoryCount: 0, doubtCount: 0, recentDoubts: [], doubtsFile: '' }), flush() {}, getDoubts: () => [] },
    'src/plugin-manager': { handler: () => null },
    'src/extension-bridge': { status: () => ({ online: false }), loginState: () => ({}) }
  };
}

async function waitDone(plugin) {
  for (let i = 0; i < 400; i++) {
    if (!plugin.batchStatus().running) return plugin.batchStatus();
    await new Promise(r => setTimeout(r, 5));
  }
  throw new Error('批量抓取未在预期时间内结束');
}

test('BIDS-01 scope=ids 只重抓指定作品并写回完整元数据，未指定作品与失败库不动', async () => {
  const comics = [
    { id: 'c1', code: '100001', title: '旧1', tags: [], authors: [], metaSource: 'online', metaFetchedAt: 'old' },
    { id: 'c2', code: '100002', title: '旧2', tags: [], authors: [], metaSource: 'local', metaFetchedAt: '' },
    { id: 'c3', code: '100003', title: '不动', tags: ['原标签'], authors: ['原作者'], metaSource: 'online' }
  ];
  const calls = { fetch: [], failed: 0, save: 0 };
  const { mod, restore } = loadBatch(makeStubs(comics, calls));
  try {
    const plugin = mod();
    const res = {};
    await plugin.handle({ method: 'POST' }, res, { pathname: '/api/metadata/batch-fetch' }, { scope: 'ids', ids: ['c1', 'c2'] });
    assert.equal(res.status, 200);
    assert.equal(res.body.started, true);
    assert.equal(res.body.scope, 'ids');
    assert.equal(res.body.total, 2);
    const st = await waitDone(plugin);
    assert.equal(st.updated, 2);
    assert.equal(st.failed, 0);
    assert.equal(st.markedFailed, 0);
    assert.equal(calls.fetch.length, 2);
    assert.ok(calls.fetch.every(x => x.options.batch === true && x.options.strict === true && x.options.force === true));
    assert.deepEqual(calls.fetch.map(x => x.code).sort(), ['100001', '100002']);
    assert.equal(comics[0].title, '新标题100001');
    assert.equal(comics[1].title, '新标题100002');
    assert.equal(comics[1].metaSource, 'online');
    assert.equal(comics[2].title, '不动');
    assert.deepEqual(comics[2].tags, ['原标签']);
    assert.equal(calls.failed, 0, 'ids 范围不应调用 markFailed');
  } finally { restore(); }
});

test('BIDS-02 scope=ids 抓取失败只记错误不写失败库；空/无效 ids 不启动', async () => {
  const comics = [
    { id: 'f1', code: '200001', title: '失败作', tags: ['原标签'], authors: ['原作者'], metaSource: 'online', inFailed: false }
  ];
  const calls = { fetch: [], failed: 0, save: 0 };
  const fetchImpl = async (code, settings, options) => {
    calls.fetch.push({ code, options });
    throw new Error('站点暂不可达');
  };
  const { mod, restore } = loadBatch(makeStubs(comics, calls, fetchImpl));
  try {
    const plugin = mod();
    const none = {};
    await plugin.handle({ method: 'POST' }, none, { pathname: '/api/metadata/batch-fetch' }, { scope: 'ids', ids: ['不存在'] });
    assert.equal(none.body.started, false);
    assert.equal(calls.fetch.length, 0);

    const res = {};
    await plugin.handle({ method: 'POST' }, res, { pathname: '/api/metadata/batch-fetch' }, { scope: 'ids', ids: ['f1'] });
    assert.equal(res.body.started, true);
    const st = await waitDone(plugin);
    assert.equal(st.failed, 1);
    assert.equal(st.markedFailed, 0);
    assert.equal(calls.failed, 0, '失败也不应把作品移入抓取失败库');
    assert.deepEqual(comics[0].tags, ['原标签'], '失败时不得写入半截元数据');
  } finally { restore(); }
});
