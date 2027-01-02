'use strict';
/**
 * L1 前端路由回归测试（零依赖，Node VM 加载真实 public/js/routing.js）：
 *  - 按字段搜索 → 进入详情 → 返回：searchField / q / hash 必须完整恢复（曾漏传导致退回综合搜索）
 *  - 列表 / 文件夹 / 收藏夹 / 标签页就地搜索 → 详情 → 返回：范围、字段、页码、排序完整恢复
 *  - 搜索页切换字段后的多级返回、浏览器 hash 后退恢复
 *  - 自动遍历 captureBack() 返回的全部字段做往返断言：今后新增返回字段若漏传给 go() 会直接失败
 *  - 空返回栈回落首页
 * 不访问真实 data/，不修改产品代码。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROUTING_FILE = path.resolve(__dirname, '..', '..', 'public', 'js', 'routing.js');

function createState() {
  return {
    view: 'home', comicId: '', tag: '', tagField: 'tags', q: '', searchField: '', sort: 'added',
    folderPath: '', collectionId: '', page: 1, pages: 1,
    backStack: [], restoreScroll: 0, scrollMemory: {}, pageMemory: {}, pendingResume: null,
    boot: { stats: {}, folders: [], collections: [], shelfTags: [], pinTags: [], tagOrder: [] },
    expanded: {}, searchPulse: false, recLast: null, recReturn: null, leavingDetailGuard: null,
    bundleMemberId: '', fromBundle: false, reviewDraft: '', reviewDraftFor: ''
  };
}

/** 用最小 DOM/history 桩加载真实 routing.js（函数声明进入 vm 全局，可直接调用）。 */
function loadRouting() {
  const els = new Map();
  const makeEl = (sel) => ({
    sel, scrollTop: 0, innerHTML: '', value: '', hidden: false, placeholder: '',
    classList: { toggle() {}, add() {}, remove() {} },
    querySelectorAll: () => [], querySelector: () => null, setAttribute() {}, focus() {}, style: {}
  });
  const getEl = (sel) => {
    if (typeof sel !== 'string') return makeEl(sel);
    if (!els.has(sel)) els.set(sel, makeEl(sel));
    return els.get(sel);
  };
  const sandbox = {
    console,
    state: createState(),
    location: { hash: '' },
    history: { replaceState(_state, _title, hash) { sandbox.location.hash = hash; } },
    document: {
      addEventListener() {}, querySelectorAll: () => [], querySelector: () => null, getElementById: () => null
    },
    $: getEl,
    esc: v => String(v ?? ''),
    ic: new Proxy({}, { get: () => '' }),
    api: async () => ({}),
    render: async () => {},
    pagedView: () => true,
    syncSearchFieldBtn: () => {},
    pendingSetCardKey: '',
    visibleMeta: () => [],
    TAG_FIELDS: ['tags', 'characters', 'works', 'authors', 'shelfTags']
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(ROUTING_FILE, 'utf8'), sandbox, { filename: 'public/js/routing.js' });
  return sandbox;
}

test('R-01 按字段搜索 → 详情 → 返回：四个搜索字段与综合搜索均完整恢复', async () => {
  for (const field of ['authors', 'works', 'characters', 'tags', '']) {
    const c = loadRouting();
    await c.go('search', { q: '灰川', searchField: field });
    assert.equal(c.state.view, 'search');
    assert.equal(c.state.searchField, field);

    await c.go('detail', { comicId: 'c1' });
    assert.equal(c.state.view, 'detail');
    assert.equal(c.state.searchField, '', '进入详情应清空上一页搜索字段');

    await c.goBack();
    assert.equal(c.state.view, 'search', `[${field || '综合'}] 返回后应回到搜索结果页`);
    assert.equal(c.state.q, '灰川');
    assert.equal(c.state.searchField, field, `[${field || '综合'}] 返回后搜索字段不得丢失`);
    const expectedHash = '#search/' + encodeURIComponent(field ? field + '|灰川' : '灰川');
    assert.equal(c.location.hash, expectedHash, `[${field || '综合'}] hash 应带着搜索字段恢复`);
  }
});

test('R-02 列表 / 文件夹 / 收藏夹 / 标签页就地搜索 → 详情 → 返回：范围、字段、页码、排序完整恢复', async () => {
  const cases = [
    {
      name: '本地库', src: { view: 'library', q: '作者甲', searchField: 'authors', page: 3, sort: 'title' },
      hash: '#library'
    },
    {
      name: '文件夹', src: { view: 'folder', folderPath: 'D:/lib/合集', q: '词', searchField: 'tags', page: 2, sort: 'added' },
      hash: '#folder/' + encodeURIComponent('D:/lib/合集')
    },
    {
      name: '收藏夹', src: { view: 'collection', collectionId: 'col-1', q: '词', searchField: 'works', page: 4, sort: 'added' },
      hash: '#collection/col-1'
    },
    {
      name: '标签页', src: { view: 'tag', tag: '灰川', tagField: 'authors', q: '词', searchField: 'characters', page: 2, sort: 'added' },
      hash: '#tag/' + encodeURIComponent('authors|灰川')
    }
  ];
  for (const tc of cases) {
    const c = loadRouting();
    // goBack 会校验目标收藏夹/书库是否仍存在（真实运行时 boot 始终带这两个列表），夹具补齐对应条目。
    c.state.boot.collections = [{ id: 'col-1', name: '收藏夹' }];
    c.state.boot.folders = [{ path: 'D:/lib/合集', name: '合集' }];
    Object.assign(c.state, tc.src);
    c.state.page = tc.src.page;
    await c.go('detail', { comicId: 'c-detail' });
    assert.equal(c.state.view, 'detail');
    await c.goBack();
    for (const [k, v] of Object.entries(tc.src)) {
      assert.equal(c.state[k], v, `${tc.name} 返回后 ${k} 应为 ${JSON.stringify(v)}`);
    }
    assert.equal(c.location.hash, tc.hash, `${tc.name} 返回后 hash 应恢复`);
  }
});

test('R-03 搜索页切换字段后的多级返回：先回切换后的字段，再回原字段', async () => {
  const c = loadRouting();
  Object.assign(c.state, { view: 'search', q: '灰川', searchField: 'authors', page: 1 });
  await c.go('search', { q: '灰川', searchField: 'tags' });
  await c.go('detail', { comicId: 'c2' });

  await c.goBack();
  assert.deepEqual([c.state.view, c.state.q, c.state.searchField], ['search', '灰川', 'tags']);
  assert.equal(c.location.hash, '#search/' + encodeURIComponent('tags|灰川'));

  await c.goBack();
  assert.deepEqual([c.state.view, c.state.q, c.state.searchField], ['search', '灰川', 'authors']);
  assert.equal(c.location.hash, '#search/' + encodeURIComponent('authors|灰川'));
});

test('R-04 浏览器 hash 后退离开详情：恢复带 searchField 的来源并消费返回栈', async () => {
  const c = loadRouting();
  await c.go('search', { q: '灰川', searchField: 'authors' });
  await c.go('detail', { comicId: 'c3' });
  assert.equal(c.state.backStack.length, 2);

  c.location.hash = '#search/' + encodeURIComponent('authors|灰川');
  c.applyHash();
  assert.deepEqual([c.state.view, c.state.q, c.state.searchField], ['search', '灰川', 'authors']);
  assert.equal(c.state.backStack.length, 1, 'hash 后退命中栈顶来源时应弹出该记录');
});

test('R-05 返回栈字段全集自动往返：captureBack 记录的所有字段都必须被 goBack 恢复', async () => {
  const c = loadRouting();
  Object.assign(c.state, {
    view: 'search', comicId: '', tag: '灰川', tagField: 'authors', q: '关键词', searchField: 'authors',
    sort: 'title', folderPath: 'D:/lib/a', collectionId: 'col-9', page: 7
  });
  c.state.scrollMemory[c.viewKey('search')] = 321;
  const captured = c.captureBack();
  assert.deepEqual(Object.keys(captured).sort(), [
    'collectionId', 'comicId', 'folderPath', 'page', 'q', 'scrollTop', 'searchField', 'sort', 'tag', 'tagField', 'view'
  ]);

  await c.go('detail', { comicId: 'c-detail' });
  // 模拟详情页上返回栈记录的全部来源字段都处于缺省态，确保恢复值确实来自返回栈（而非残留旧值）；
  // 遍历 captured 的键而不是写死字段名，今后 captureBack 新增字段若 goBack 漏传也会在这里失败。
  const detailDefaults = {
    view: 'detail', comicId: 'c-detail', tag: '', tagField: 'tags', q: '', searchField: '',
    sort: 'added', folderPath: '', collectionId: '', page: 1
  };
  for (const key of Object.keys(captured)) {
    if (key === 'scrollTop') continue;
    c.state[key] = key in detailDefaults ? detailDefaults[key] : '';
  }
  c.state.restoreScroll = 0;
  await c.goBack();

  for (const key of Object.keys(captured)) {
    if (key === 'scrollTop') continue;
    assert.deepEqual(c.state[key], captured[key], `返回后字段 ${key} 未按返回栈恢复`);
  }
  assert.equal(c.state.restoreScroll, 321, '返回后应恢复来源滚动位置');
});

test('R-06 空返回栈时返回首页', async () => {
  const c = loadRouting();
  c.state.view = 'detail';
  c.state.comicId = 'lost';
  await c.goBack();
  assert.equal(c.state.view, 'home');
});
