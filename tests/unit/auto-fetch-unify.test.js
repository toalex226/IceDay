'use strict';
/**
 * 自动抓取统一回归：刷新/添加/压缩包自动抓取必须与设置页批量抓取同语义（batch:true）。
 * 背景：enrich()/importArchive() 未传 batch 时，fetchOnline 会预启动 jmcomic 与直连竞速、
 * 直连不 rich 再干等 9 秒，孤儿请求还会放大浏览器扩展后台标签弹窗；批量语义则只直连、
 * 直连失败才兜底 jmcomic，既快也不乱开页面。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const ONLINE = path.join(ROOT, 'src/metadata/online.js');

function freshOnline(stubs) {
  const resolved = {};
  for (const [rel, exp] of Object.entries(stubs)) {
    const p = require.resolve(path.join(ROOT, rel));
    resolved[p] = require.cache[p];
    require.cache[p] = { id: p, filename: p, loaded: true, exports: exp };
  }
  const onlinePath = require.resolve(ONLINE);
  const prevOnline = require.cache[onlinePath];
  delete require.cache[onlinePath];
  const online = require(ONLINE);
  const restore = () => {
    if (prevOnline) require.cache[onlinePath] = prevOnline; else delete require.cache[onlinePath];
    for (const [p, prev] of Object.entries(resolved)) {
      if (prev) require.cache[p] = prev; else delete require.cache[p];
    }
  };
  return { online, restore };
}

function baseStubs(calls, extra = {}) {
  return {
    'src/metadata/jm-worker': {
      jmWorker: {}, jmWorkerKey: () => '', stopJmWorker() {}, ensureJmWorker: async () => ({ ok: true }),
      startJmcomicFallback: (...args) => {
        calls.jm.push(args[0]);
        return {
          promise: typeof extra.jmResult === 'function' ? extra.jmResult(args[0]) : new Promise(() => {}),
          cancel() {}, getError: () => extra.jmError || ''
        };
      }
    },
    'src/metadata/try-base': {
      tryOneBase: extra.tryOneBase || (async () => ({
        code: '422866', title: '测试作品', authors: ['作者甲'], tags: ['标签一', '标签二', '标签三', '标签四', '标签五']
      })),
      browserDetailFor: extra.browserDetailFor || (async () => null)
    },
    'src/comic-rename': { renameComicFolderForFetched: () => ({ renamed: false, name: '', folderName: '' }) },
    'src/plugin-manager': {
      isEnabled: () => true,
      runEnrichFallbacks: async () => { calls.fallbacks += 1; }
    }
  };
}

test('AFU-01 自动抓取 enrich 走批量语义：直连成功时不预启动 jmcomic，也不留孤儿请求', async () => {
  const calls = { jm: [], fallbacks: 0 };
  const { online, restore } = freshOnline(baseStubs(calls));
  try {
    const comic = { id: 'afu1', code: '422866', title: '', tags: [], authors: [], metaSource: 'scanner' };
    const t0 = Date.now();
    await online.enrich(comic, { settings: { onlineMetadata: true, browserFetch: true }, jmEnabled: true });
    const elapsed = Date.now() - t0;
    assert.equal(calls.jm.length, 0, '自动抓取不应预启动 jmcomic 与直连竞速');
    assert.equal(comic.title, '测试作品');
    assert.ok((comic.authors || []).includes('作者甲'), '直连结果应写回作者');
    assert.equal(comic.metaSource, 'online');
    assert.ok(elapsed < 2000, '直连成功应立即返回，不应等待 jmcomic');
  } finally { restore(); }
});

test('AFU-02 自动抓取直连失败时才兜底 jmcomic，且结果照常写回', async () => {
  const calls = { jm: [], fallbacks: 0 };
  const stubs = baseStubs(calls, {
    tryOneBase: async () => { throw new Error('HTTP 403 blocked'); },
    jmResult: () => Promise.resolve({
      code: '422866', title: '兜底作品', authors: ['作者乙'], tags: ['标签一', '标签二', '标签三', '标签四', '标签五']
    })
  });
  const { online, restore } = freshOnline(stubs);
  try {
    const comic = { id: 'afu2', code: '422866', title: '', tags: [], authors: [], metaSource: 'scanner' };
    await online.enrich(comic, { settings: { onlineMetadata: true, browserFetch: true }, jmEnabled: true });
    assert.equal(calls.jm.length, 1, '直连失败后应兜底启动一次 jmcomic');
    assert.equal(comic.title, '兜底作品');
    assert.equal(comic.metaSource, 'online');
  } finally { restore(); }
});

test('AFU-03 对照：非批量（单部手动）仍预启动 jmcomic 并行，证明 batch 开关确实分流', async () => {
  const calls = { jm: [], fallbacks: 0 };
  const { online, restore } = freshOnline(baseStubs(calls));
  try {
    const meta = await online.fetchOnline('422866', { onlineMetadata: true, browserFetch: true }, { strict: true, force: true });
    assert.ok(meta && meta.title === '测试作品');
    assert.equal(calls.jm.length, 1, '手动单部抓取保留并行兜底语义');
  } finally { restore(); }
});

test('AFU-04 压缩包导入调用点同样传 batch:true，刷新入口都收敛到 enrich', () => {
  const importEdit = fs.readFileSync(path.join(ROOT, 'src/services/import-edit.js'), 'utf8');
  const call = importEdit.split('\n').find(l => /remote = await fetchOnline\(a\.code, settings, \{/.test(l));
  assert.ok(call, '应找到 importArchive 的 fetchOnline 调用');
  assert.match(call, /batch:\s*true/, 'importArchive 必须传 batch:true');

  const libRoute = fs.readFileSync(path.join(ROOT, 'src/routes/library.js'), 'utf8');
  assert.match(libRoute, /await enrich\(comic, \{/, '刷新新增作品应经 enrich 进入自动抓取');
  const stages = fs.readFileSync(path.join(ROOT, 'src/import-stages.js'), 'utf8');
  assert.match(stages, /await enrich\(comic, \{/, '添加书库/导入应经 enrich 进入自动抓取');
});

function loadPluginBackend(stubs, target = 'plugins/JMComic-Tag-Skill/backend.js') {
  const resolved = {};
  for (const [rel, exp] of Object.entries(stubs)) {
    const p = require.resolve(path.join(ROOT, rel));
    resolved[p] = require.cache[p];
    require.cache[p] = { id: p, filename: p, loaded: true, exports: exp };
  }
  const targetPath = require.resolve(path.join(ROOT, target));
  const prev = require.cache[targetPath];
  delete require.cache[targetPath];
  const mod = require(targetPath);
  const restore = () => {
    if (prev) require.cache[targetPath] = prev; else delete require.cache[targetPath];
    for (const [p, old] of Object.entries(resolved)) {
      if (old) require.cache[p] = old; else delete require.cache[p];
    }
  };
  return { mod, restore };
}

test('AFU-05 作品详情页抓取同样传 batch:true，不再走并行竞速与死选项 retry', async () => {
  const calls = { fetch: [], res: [] };
  const comic = { id: 'afu5', code: '422866', title: '旧标题', metaSource: 'scanner', tags: [], authors: [] };
  const { mod, restore } = loadPluginBackend({
    'src/store': { comic: () => comic, settings: { onlineMetadata: true }, upsertComic() {} },
    'src/failed': { restoreFailed: () => ({ restored: [] }) },
    'src/api-shared': {
      fetchOnline: async (...args) => {
        calls.fetch.push(args);
        return { code: '422866', title: '详情抓取作品', authors: ['作者甲'], tags: ['标签一', '标签二', '标签三', '标签四', '标签五'], loggedIn: true };
      },
      applyFetched() {}, canAdoptFetchedCode: () => true, nowISO: () => '2027-01-02T00:00:00.000Z',
      publicComic: c => ({ id: c.id, title: c.title }),
      renameComicFolderForFetched: () => ({ name: '详情抓取作品', renamed: false }),
      sendJson: (res, status, body) => { calls.res.push({ status, body }); }
    },
    'plugins/JMComic-Tag-Skill/batch': () => ({ handle: async () => false, attachDlsiteLink: async () => {}, batchStatus: () => ({}) })
  });
  try {
    const handled = await mod().handle({ method: 'POST' }, {}, { pathname: '/api/comics/afu5/fetch-metadata' }, {}, null);
    assert.equal(handled, true);
    assert.equal(calls.fetch.length, 1, '详情页抓取应调用一次 fetchOnline');
    const [code, , options] = calls.fetch[0];
    assert.equal(code, '422866');
    assert.equal(options.strict, true);
    assert.equal(options.force, true);
    assert.equal(options.batch, true, '详情页抓取必须与批量抓取同走 batch:true');
    assert.equal('retry' in options, false, 'retry 是无人消费的死选项，不应保留');
    assert.equal(calls.res[0] && calls.res[0].status, 200);
  } finally { restore(); }
});

test('AFU-06 全仓 fetchOnline 调用点全部统一传 batch:true（含重复比对与批量探针）', () => {
  const files = [
    'src/metadata/online.js', 'src/services/import-edit.js',
    'plugins/JMComic-Tag-Skill/backend.js', 'plugins/JMComic-Tag-Skill/batch.js', 'plugins/duplicate-review/backend.js'
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
      .replace(/(?:async\s+)?function\s+fetchOnline\([^)]*\)/g, '');
    const calls = [...src.matchAll(/\bfetchOnline\(([\s\S]*?)\)/g)].map(m => m[1]);
    assert.ok(calls.length > 0, `${rel} 应有 fetchOnline 调用点`);
    for (const args of calls) {
      assert.match(args, /batch:\s*true/, `${rel} 的 fetchOnline 调用缺少 batch:true：${args.slice(0, 120)}`);
    }
  }
});
