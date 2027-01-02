'use strict';
/**
 * 浏览栈兜底回归测试（零依赖，Node VM 加载真实 public/js/routing.js）：
 *  - 上一页失踪（作品被删/移入回收站、合集解散、收藏夹或书库被删）时 goBack 逐级回退到更早的有效页面；
 *  - 连续多个失踪页一路跳过；全部失踪回落首页；网络异常不误判失踪；
 *  - pruneDeadBack / bootstrap 剪枝剔除失效记录且保留有效记录与顺序；
 *  - 删除/解散后的跳转不再把已消失页面压入返回栈（源码静态断言）。
 * 不访问真实 data/，不修改产品代码。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..', '..');
const ROUTING_FILE = path.join(ROOT, 'public', 'js', 'routing.js');

function createState(over = {}) {
  return {
    view: 'home', comicId: '', tag: '', tagField: 'tags', q: '', searchField: '', sort: 'added',
    folderPath: '', collectionId: '', page: 1, pages: 1,
    backStack: [], restoreScroll: 0, scrollMemory: {}, pageMemory: {}, pendingResume: null,
    boot: { stats: {}, folders: [], collections: [], shelfTags: [], pinTags: [], tagOrder: [], settings: {}, user: {} },
    expanded: {}, searchPulse: false, recLast: null, recReturn: null, leavingDetailGuard: null,
    bundleMemberId: '', fromBundle: false, reviewDraft: '', reviewDraftFor: '', ...over
  };
}

function loadRouting(opts = {}) {
  const calls = [];
  const els = new Map();
  const makeEl = sel => ({
    sel, scrollTop: 0, innerHTML: '', value: '', hidden: false, placeholder: '',
    classList: { toggle() {}, add() {}, remove() {} },
    querySelectorAll: () => [], querySelector: () => null, setAttribute() {}, focus() {}, style: {}
  });
  const getEl = sel => {
    if (typeof sel !== 'string') return makeEl(sel);
    if (!els.has(sel)) els.set(sel, makeEl(sel));
    return els.get(sel);
  };
  const sandbox = {
    console, Promise,
    state: createState(opts.state),
    location: { hash: '' },
    history: { replaceState(_s, _t, hash) { sandbox.location.hash = hash; } },
    document: { addEventListener() {}, querySelectorAll: () => [], querySelector: () => null, getElementById: () => null },
    $: getEl,
    esc: v => String(v ?? ''),
    ic: new Proxy({}, { get: () => '' }),
    api: async url => { calls.push(url); return opts.api ? opts.api(url) : {}; },
    render: async () => { calls.push('render'); },
    renderNav: () => {}, renderTags: () => {},
    pagedView: () => true,
    syncSearchFieldBtn: () => {},
    pendingSetCardKey: '',
    visibleMeta: () => [],
    TAG_FIELDS: ['tags', 'characters', 'works', 'authors', 'shelfTags'],
    applyAppBackground() {}, refreshPluginState: async () => {}, loadPluginFrontends: async () => {},
    applyTopAvatar() {}, applyPerRow() {}, applyDisplayPreset() {}, applyNavMode() {},
    autoWindowKey: () => 'large', pushWindowKey: async () => {}, renderedWindowKey: ''
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(ROUTING_FILE, 'utf8'), sandbox, { filename: 'public/js/routing.js' });
  return { sandbox, calls };
}

const entry = (over = {}) => ({
  view: 'library', comicId: '', tag: '', tagField: 'tags', q: '', searchField: '', sort: 'added',
  folderPath: '', collectionId: '', page: 1, scrollTop: 0, ...over
});

/** 模拟后端 /api/comics/:id：obj=正常记录，'missing'=404 作品不存在，'network'=网络异常。 */
function comicApi(store) {
  return async url => {
    const m = /^\/api\/comics\/([^/]+)$/.exec(url);
    if (!m) return {};
    const id = decodeURIComponent(m[1]);
    const v = store[id];
    if (v === 'missing') throw new Error('作品不存在');
    if (v === 'network') throw new TypeError('Failed to fetch');
    return typeof v === 'object' && v ? v : { id };
  };
}

test('BF-01 上一页作品已被删除（404）：跳过它回退到上上一页', async () => {
  const { sandbox } = loadRouting({ api: comicApi({ alive: {}, gone: 'missing' }) });
  Object.assign(sandbox.state, { view: 'detail', comicId: 'gone' });
  sandbox.state.backStack = [
    entry({ view: 'home' }),
    entry({ view: 'library', page: 3 }),
    entry({ view: 'detail', comicId: 'gone', scrollTop: 99 })
  ];
  await sandbox.goBack();
  assert.equal(sandbox.state.view, 'library', '应跳过被删作品的详情，落到本地库');
  assert.equal(sandbox.state.page, 3, '上上一页的页码应恢复');
  assert.equal(sandbox.state.backStack.length, 1);
  assert.equal(sandbox.state.backStack[0].view, 'home');
});

test('BF-02 上一页作品已移入回收站（recycledPath）：按失踪处理并跳过', async () => {
  const { sandbox } = loadRouting({ api: comicApi({ old: { id: 'old', recycledPath: 'D:/delete/old', lost: true } }) });
  Object.assign(sandbox.state, { view: 'detail', comicId: 'cur' });
  sandbox.state.backStack = [
    entry({ view: 'library' }),
    entry({ view: 'detail', comicId: 'old' })
  ];
  await sandbox.goBack();
  assert.equal(sandbox.state.view, 'library', '回收站里的作品详情不再作为返回落点');
  assert.equal(sandbox.state.backStack.length, 0);
});

test('BF-03 连续多个失踪页（被删详情 / 已删收藏夹 / 已移除书库）：一路回退到有效页', async () => {
  const { sandbox } = loadRouting({ api: comicApi({ gone1: 'missing' }) });
  Object.assign(sandbox.state, { view: 'detail', comicId: 'gone1' });
  sandbox.state.backStack = [
    entry({ view: 'home' }),
    entry({ view: 'tag', tag: '标签A', tagField: 'authors', page: 2 }),
    entry({ view: 'detail', comicId: 'gone1' }),
    entry({ view: 'collection', collectionId: 'c-del' }),
    entry({ view: 'folder', folderPath: 'D:/gone' })
  ];
  await sandbox.goBack();
  assert.equal(sandbox.state.view, 'tag', '应一路跳过失踪页落到标签页');
  assert.equal(sandbox.state.tag, '标签A');
  assert.equal(sandbox.state.tagField, 'authors');
  assert.equal(sandbox.state.backStack.length, 1);
  assert.equal(sandbox.state.backStack[0].view, 'home');
});

test('BF-04 返回栈里的页面全部失踪：清空后回到首页', async () => {
  const { sandbox } = loadRouting({ api: comicApi({ gone: 'missing' }) });
  Object.assign(sandbox.state, { view: 'detail', comicId: 'gone' });
  sandbox.state.backStack = [
    entry({ view: 'detail', comicId: 'gone' }),
    entry({ view: 'collection', collectionId: 'c-del' }),
    entry({ view: 'folder', folderPath: 'D:/gone' })
  ];
  await sandbox.goBack();
  assert.equal(sandbox.state.view, 'home');
  assert.equal(sandbox.state.backStack.length, 0);
});

test('BF-05 仍存在的收藏夹 / 书库页面：不被误判失踪，正常返回', async () => {
  const { sandbox } = loadRouting({ api: comicApi({}) });
  sandbox.state.boot.collections = [{ id: 'c1', name: '收藏夹' }];
  sandbox.state.boot.folders = [{ path: 'D:/lib', name: '书库' }];
  Object.assign(sandbox.state, { view: 'detail', comicId: 'x' });
  sandbox.state.backStack = [entry({ view: 'library' }), entry({ view: 'collection', collectionId: 'c1' })];
  await sandbox.goBack();
  assert.equal(sandbox.state.view, 'collection');
  assert.equal(sandbox.state.collectionId, 'c1');

  Object.assign(sandbox.state, { view: 'detail', comicId: 'x', collectionId: '' });
  sandbox.state.backStack = [entry({ view: 'library' }), entry({ view: 'folder', folderPath: 'D:/lib' })];
  await sandbox.goBack();
  assert.equal(sandbox.state.view, 'folder');
  assert.equal(sandbox.state.folderPath, 'D:/lib');
});

test('BF-06 pruneDeadBack 剔除失踪记录、保留有效记录与顺序；网络异常不误判为失踪', async () => {
  const { sandbox } = loadRouting({ api: comicApi({ alive: {}, gone: 'missing', net: 'network' }) });
  sandbox.state.boot.collections = [];
  sandbox.state.boot.folders = [];
  sandbox.state.backStack = [
    entry({ view: 'home' }),
    entry({ view: 'detail', comicId: 'alive' }),
    entry({ view: 'detail', comicId: 'gone' }),
    entry({ view: 'collection', collectionId: 'c-del' }),
    entry({ view: 'folder', folderPath: 'D:/gone' }),
    entry({ view: 'detail', comicId: 'net' }),
    entry({ view: 'library' })
  ];
  await sandbox.pruneDeadBack();
  assert.deepEqual(sandbox.state.backStack.map(b => b.view), ['home', 'detail', 'detail', 'library']);
  assert.deepEqual(sandbox.state.backStack.filter(b => b.view === 'detail').map(b => b.comicId), ['alive', 'net']);
});

test('BF-07 bootstrap 刷新后自动剪枝：返回条不再指向已删除作品', async () => {
  const { sandbox, calls } = loadRouting({
    api: async url => {
      if (url === '/api/bootstrap') {
        return { settings: { windowSize: 'large' }, user: {}, stats: {}, folders: [], collections: [], shelfTags: [], pinTags: [], tagOrder: [] };
      }
      return comicApi({ alive: {}, gone: 'missing' })(url);
    }
  });
  Object.assign(sandbox.state, { view: 'library' });
  sandbox.state.backStack = [
    entry({ view: 'home' }),
    entry({ view: 'detail', comicId: 'gone' }),
    entry({ view: 'detail', comicId: 'alive' }),
    entry({ view: 'library' })
  ];
  await sandbox.bootstrap();
  assert.deepEqual(sandbox.state.backStack.map(b => b.view), ['home', 'detail', 'library']);
  assert.equal(sandbox.state.backStack[1].comicId, 'alive');
  assert.ok(calls.includes('render'), 'bootstrap 应照常完成渲染');
});

test('BF-08 删除/解散后的跳转使用 noHistory，不再把已消失页面压入返回栈', () => {
  const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const bundle = read('public/js/actions-bundle.js');
  assert.equal((bundle.match(/go\('library', \{\}, true\)/g) || []).length, 2, '保存自动解散与解散合集两处都应传 noHistory');
  assert.equal(/go\('library'\)\s*;/.test(bundle), false, 'actions-bundle 不得再用无 noHistory 的 go(\'library\')');

  const ui = read('public/js/ui-events.js');
  assert.match(ui, /go\('favorites', \{\}, true\)/, '删除当前收藏夹后应 noHistory 跳收藏夹总览');
  assert.equal(/go\('favorites'\)\s*;/.test(ui), false);

  const sel = read('public/js/selection.js');
  assert.match(sel, /go\('recycle', \{\}, true\)/, '详情页彻底删除后应 noHistory 跳回收站');
  assert.equal(/go\('recycle'\)\s*;/.test(sel), false);

  const routing = read('public/js/routing.js');
  assert.match(routing, /await pruneDeadBack\(\)/, 'bootstrap 应调用 pruneDeadBack 剪枝');
  assert.match(routing, /while \(b && !\(await backAlive\(b\)\)\) b = state\.backStack\.pop\(\)/, 'goBack 应循环跳过失踪页');
});
