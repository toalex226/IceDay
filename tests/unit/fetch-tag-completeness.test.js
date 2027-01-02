'use strict';
/**
 * 抓取标签完整性回归：
 * 1) 扩展 pageReady 必须等到标签区块出现（或 complete 稳定 1.2s）才算就绪，避免标签未渲染就关标签；
 * 2) online.js 直连结果缺作者或只有作者占位标签时必须经浏览器扩展补取并合并；
 * 3) http.js 单次超时不熔断整批（连续 3 次才熔断）、403/429 扩展兜底成功也不熔断。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '../..');

/* ---------------- 1. 扩展桥接 pageReady / fetchDirect ---------------- */

function loadBridge(rel) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const el = () => ({ value: '', textContent: '', className: '', innerHTML: '', onclick: null });
  const storage = { get: async () => ({}), set: async () => {} };
  const api = {
    cookies: { get: async () => null },
    storage: { local: storage },
    tabs: { create: async () => ({ id: 1 }), get: async () => null, remove: async () => {} },
    scripting: { executeScript: async () => [] }
  };
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => 0,
    AbortController, Date, JSON, Math, String, Number, Object, Array, RegExp, Error, Promise, Set, Map,
    document: { getElementById: el },
    location: { href: 'moz-extension://test/bridge.html' },
    fetch: async () => ({ ok: true, json: async () => ({}), text: async () => '' }),
    chrome: api, browser: api
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: rel });
  return { sandbox, src };
}

const FILLER = '<div>' + 'x'.repeat(1600) + '</div>';
const ALBUM_NO_TAGS = `<!DOCTYPE html><html><head><title>测试作品</title></head><body>${FILLER}`
  + '<h1 id="book-name">测试作品</h1><span data-type="author"><a href="/a/1">作者甲</a></span></body></html>';
const ALBUM_WITH_TAGS = ALBUM_NO_TAGS.replace('</body>',
  '<div><span data-type="tags"><a href="/t/1">纯爱</a><a href="/t/2">中文</a></span></div></body>');

for (const rel of ['extension/bridge.js', 'extension-firefox/bridge.js']) {
  test(`FTC-B1 ${rel}: 标签区块已出现时立即就绪`, () => {
    const { sandbox } = loadBridge(rel);
    assert.equal(sandbox.pageReady({ html: ALBUM_WITH_TAGS, title: '测试作品', ready: 'complete' }), true);
  });

  test(`FTC-B2 ${rel}: 只有标题/作者、标签区块未出现时不得判就绪（complete 但未稳定）`, () => {
    const { sandbox } = loadBridge(rel);
    assert.match(ALBUM_NO_TAGS, /id="book-name"/);
    assert.doesNotMatch(ALBUM_NO_TAGS, /data-type="tags?"/);
    assert.equal(sandbox.pageReady({ html: ALBUM_NO_TAGS, title: '测试作品', ready: 'complete' }), false);
    assert.equal(sandbox.pageReady({ html: ALBUM_NO_TAGS, title: '测试作品', ready: 'interactive' }), false);
    // complete 稳定 1.2s 后放行，保证无标签作品不会永远卡住
    assert.equal(sandbox.pageReady({ html: ALBUM_NO_TAGS, title: '测试作品', ready: 'complete', settled: true }), true);
  });

  test(`FTC-B3 ${rel}: loading / 验证页 / 过短页面 / 作品不存在页判定正确`, () => {
    const { sandbox } = loadBridge(rel);
    assert.equal(sandbox.pageReady({ html: ALBUM_WITH_TAGS, title: '测试作品', ready: 'loading' }), false);
    assert.equal(sandbox.pageReady({ html: '<html><title>Just a moment</title>' + FILLER, title: 'Just a moment', ready: 'complete', settled: true }), false);
    assert.equal(sandbox.pageReady({ html: '<span data-type="tags">x</span>', ready: 'complete', settled: true }), false);
    const missing = `<html><body>${FILLER}/error/album_missing</body></html>`;
    assert.equal(sandbox.pageReady({ html: missing, ready: 'complete' }), true);
  });

  test(`FTC-B4 ${rel}: fetchDirect 对缺标签区块的静态页返回 null（交后台标签重取）`, async () => {
    const { sandbox } = loadBridge(rel);
    const mk = html => async () => ({ ok: true, url: 'https://18comic.vip/album/123', text: async () => html, json: async () => ({}) });
    sandbox.fetch = mk(ALBUM_NO_TAGS);
    assert.equal(await sandbox.fetchDirect('https://18comic.vip/album/123', 5000), null);
    sandbox.fetch = mk(ALBUM_WITH_TAGS);
    const r = await sandbox.fetchDirect('https://18comic.vip/album/123', 5000);
    assert.ok(r && r.html === ALBUM_WITH_TAGS, '标签区块齐全的页面应直接返回');
  });

  test(`FTC-B5 ${rel}: 后台标签轮询具备 complete 稳定 1.2s 标记`, () => {
    const { src } = loadBridge(rel);
    assert.match(src, /completeSince >= 1200/);
    assert.match(src, /info\.settled = true/);
  });
}

/* ---------------- 2. online.js 缺标签补取 ---------------- */

function freshOnline(stubs) {
  const resolved = {};
  for (const [rel, exp] of Object.entries(stubs)) {
    const p = require.resolve(path.join(ROOT, rel));
    resolved[p] = require.cache[p];
    require.cache[p] = { id: p, filename: p, loaded: true, exports: exp };
  }
  const onlinePath = require.resolve(path.join(ROOT, 'src/metadata/online.js'));
  const prev = require.cache[onlinePath];
  delete require.cache[onlinePath];
  const online = require(onlinePath);
  const restore = () => {
    if (prev) require.cache[onlinePath] = prev; else delete require.cache[onlinePath];
    for (const [p, old] of Object.entries(resolved)) {
      if (old) require.cache[p] = old; else delete require.cache[p];
    }
  };
  return { online, restore };
}

function onlineStubs(calls, { directMeta, browserMeta }) {
  return {
    'src/metadata/jm-worker': {
      jmWorker: {}, jmWorkerKey: () => '', stopJmWorker() {}, ensureJmWorker: async () => ({ ok: true }),
      startJmcomicFallback: () => ({ promise: new Promise(() => {}), cancel() {}, getError: () => '' })
    },
    'src/metadata/try-base': {
      tryOneBase: async () => directMeta,
      browserDetailFor: async () => { calls.browser += 1; return browserMeta; }
    },
    'src/comic-rename': { renameComicFolderForFetched: () => ({ renamed: false, name: '', folderName: '' }) },
    'src/plugin-manager': { isEnabled: () => true, runEnrichFallbacks: async () => {} }
  };
}

const REAL_TAGS = ['纯爱', '中文', '标签三', '标签四', '标签五'];

test('FTC-O1 批量抓取：直连只有作者占位标签时经扩展补取并合并', async () => {
  const calls = { browser: 0 };
  const { online, restore } = freshOnline(onlineStubs(calls, {
    directMeta: { code: '422866', title: '测试作品', authors: ['作者甲'], tags: ['作者甲'] },
    browserMeta: { code: '422866', title: '测试作品', authors: ['作者甲'], tags: REAL_TAGS }
  }));
  try {
    const meta = await online.fetchOnline('422866', { onlineMetadata: true, browserFetch: true }, { batch: true, force: true, strict: true });
    assert.equal(calls.browser, 1, '只有作者占位标签必须补取一次详情页');
    assert.ok(meta.tags.includes('纯爱'), '合并结果应包含扩展补回的真实标签');
    assert.ok(meta.tags.includes('作者甲'));
  } finally { restore(); }
});

test('FTC-O2 批量抓取：直连无任何标签时补取；标签完整时不重复补取', async () => {
  const empty = { browser: 0 };
  const a = freshOnline(onlineStubs(empty, {
    directMeta: { code: '422866', title: '测试作品', authors: ['作者甲'], tags: [] },
    browserMeta: { code: '422866', title: '测试作品', authors: ['作者甲'], tags: ['纯爱'] }
  }));
  try {
    const meta = await a.online.fetchOnline('422866', { onlineMetadata: true, browserFetch: true }, { batch: true, force: true, strict: true });
    assert.equal(empty.browser, 1);
    assert.deepEqual(meta.tags, ['纯爱']);
  } finally { a.restore(); }

  const full = { browser: 0 };
  const b = freshOnline(onlineStubs(full, {
    directMeta: { code: '422866', title: '测试作品', authors: ['作者甲'], tags: REAL_TAGS },
    browserMeta: { code: '422866', title: '测试作品', authors: ['作者甲'], tags: REAL_TAGS }
  }));
  try {
    const meta = await b.online.fetchOnline('422866', { onlineMetadata: true, browserFetch: true }, { batch: true, force: true, strict: true });
    assert.equal(full.browser, 0, '标签已真实完整时不应再开浏览器');
    assert.deepEqual(meta.tags, REAL_TAGS);
  } finally { b.restore(); }
});

test('FTC-O3 单部抓取非 batch 分支：同样补取缺标签结果且不等满兜底窗口', async () => {
  const calls = { browser: 0 };
  const { online, restore } = freshOnline(onlineStubs(calls, {
    directMeta: { code: '422866', title: '测试作品', authors: ['作者甲'], tags: ['作者甲'] },
    browserMeta: { code: '422866', title: '测试作品', authors: ['作者甲'], tags: REAL_TAGS }
  }));
  try {
    const t0 = Date.now();
    const meta = await online.fetchOnline('422866', { onlineMetadata: true, browserFetch: true }, { force: true, strict: true });
    assert.equal(calls.browser, 1);
    assert.ok(meta.tags.includes('纯爱'));
    assert.ok(Date.now() - t0 < 3000, '补全后的结果应立即返回，不应再等 9 秒兜底');
  } finally { restore(); }
});

test('FTC-O4 扩展也没取到结果时保留直连结果（不抛错、不丢标题）', async () => {
  const calls = { browser: 0 };
  const { online, restore } = freshOnline(onlineStubs(calls, {
    directMeta: { code: '422866', title: '测试作品', authors: ['作者甲'], tags: [] },
    browserMeta: null
  }));
  try {
    const meta = await online.fetchOnline('422866', { onlineMetadata: true, browserFetch: true }, { batch: true, force: true, strict: true });
    assert.equal(calls.browser, 1);
    assert.equal(meta.title, '测试作品');
    assert.deepEqual(meta.tags, []);
  } finally { restore(); }
});

/* ---------------- 3. http.js 超时/403 熔断 ---------------- */

function freshHttp(fetchImpl, bridgeExports) {
  const origFetch = global.fetch;
  global.fetch = fetchImpl;
  const bridgePath = require.resolve(path.join(ROOT, 'src/extension-bridge.js'));
  const prevBridge = require.cache[bridgePath];
  if (bridgeExports) require.cache[bridgePath] = { id: bridgePath, filename: bridgePath, loaded: true, exports: bridgeExports };
  const httpPath = require.resolve(path.join(ROOT, 'src/metadata/http.js'));
  const prevHttp = require.cache[httpPath];
  delete require.cache[httpPath];
  const http = require(httpPath);
  const restore = () => {
    global.fetch = origFetch;
    if (prevHttp) require.cache[httpPath] = prevHttp; else delete require.cache[httpPath];
    if (prevBridge) require.cache[bridgePath] = prevBridge; else if (bridgeExports) delete require.cache[bridgePath];
  };
  return { http, restore };
}

const OK_PAGE = '<html><body>' + 'a'.repeat(1200) + '</body></html>';
const timeoutFetch = async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; };

test('FTC-H1 单次超时（含重试）不触发熔断', async () => {
  const reasons = [];
  const { http, restore } = freshHttp(timeoutFetch, { requestHtml: async () => ({ html: '' }), status: () => ({}) });
  try {
    http.netState.blockedHook = r => reasons.push(r);
    await assert.rejects(() => http.requestHtml('https://18comic.vip/album/1', 'https://18comic.vip'));
    assert.deepEqual(reasons, [], '单部请求超时不应熔断整批');
  } finally { restore(); }
});

test('FTC-H2 连续超时累计到 3 次才熔断', async () => {
  const reasons = [];
  const { http, restore } = freshHttp(timeoutFetch, { requestHtml: async () => ({ html: '' }), status: () => ({}) });
  try {
    http.netState.blockedHook = r => reasons.push(r);
    http.netState.timeoutStreak = 2;
    await assert.rejects(() => http.requestHtml('https://18comic.vip/album/1', 'https://18comic.vip'));
    assert.ok(reasons.length >= 1 && reasons.every(r => r === 'timeout'), '连续第 3 次超时应触发 timeout 熔断');
  } finally { restore(); }
});

test('FTC-H3 直连成功取到页面后清零超时计数', async () => {
  const reasons = [];
  const { http, restore } = freshHttp(async () => ({ status: 200, ok: true, text: async () => OK_PAGE }), { requestHtml: async () => ({ html: '' }), status: () => ({}) });
  try {
    http.netState.blockedHook = r => reasons.push(r);
    http.netState.timeoutStreak = 2;
    const html = await http.requestHtml('https://18comic.vip/album/1', 'https://18comic.vip');
    assert.equal(html, OK_PAGE);
    assert.equal(http.netState.timeoutStreak, 0);
    assert.deepEqual(reasons, []);
  } finally { restore(); }
});

test('FTC-H4 403 先走扩展兜底：兜底成功不熔断并清零计数', async () => {
  const events = [];
  const { http, restore } = freshHttp(
    async () => ({ status: 403, ok: false, text: async () => '' }),
    { requestHtml: async () => { events.push('browser'); return { html: OK_PAGE }; }, status: () => ({ online: true, loggedIn: true }) }
  );
  try {
    http.netState.blockedHook = r => events.push('blocked:' + r);
    http.netState.timeoutStreak = 2;
    const html = await http.requestHtml('https://18comic.vip/album/1', 'https://18comic.vip');
    assert.equal(html, OK_PAGE);
    assert.deepEqual(events, ['browser'], '扩展兜底成功时不应调用熔断');
    assert.equal(http.netState.timeoutStreak, 0);
  } finally { restore(); }
});

test('FTC-H5 403 且扩展也失败时才熔断', async () => {
  const events = [];
  const { http, restore } = freshHttp(
    async () => ({ status: 403, ok: false, text: async () => '' }),
    { requestHtml: async () => { events.push('browser'); return { html: '' }; }, status: () => ({}) }
  );
  try {
    http.netState.blockedHook = r => events.push('blocked:' + r);
    await assert.rejects(() => http.requestHtml('https://18comic.vip/album/1', 'https://18comic.vip'), e => e.siteFailure === true);
    assert.deepEqual(events, ['browser', 'blocked:browser:403']);
  } finally { restore(); }
});
