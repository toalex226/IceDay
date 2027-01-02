'use strict';
/**
 * reader-slices 单元测试：阅读器显示层「逻辑页合并」（Node VM 加载真实 public/js/reader-slices.js）。
 *  - apply：未分组仅补 read=1；有分组压缩为逻辑页（pageUrls/pageSlices/pageGroupDims）；坏 pageGroups 回退
 *  - physicalToLogical / anchorOf：物理↔逻辑页映射、越界钳制、无分组恒等
 *  - rowPagesHtml / buildRowNodes / sameRowPages / scrollGroupsHtml / preloadNeighbors：切片容器与整页输出
 *  - 静态接线：阅读器/详情/书签/裁剪/样式/加载顺序与 modules.json 登记
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'public', 'js', 'reader-slices.js'), 'utf8');

function loadSlices() {
  const loaded = [];
  class FakeImg { constructor() { this.src = ''; loaded.push(this); } }
  const makeEl = tag => ({
    tagName: String(tag).toUpperCase(), className: '', dataset: {}, children: [], src: '', alt: '',
    style: { _v: {}, setProperty(k, v) { this._v[k] = String(v); } },
    appendChild(c) { this.children.push(c); return c; },
    decode() { return Promise.resolve(); }
  });
  const sandbox = {
    window: null, Image: FakeImg, console,
    document: { createElement: makeEl }
  };
  sandbox.window = sandbox;
  vm.runInNewContext(SRC, sandbox);
  return { S: sandbox.IceDaySlices, loaded };
}
const { S, loaded } = loadSlices();

function slicedComic() {
  const c = { pageUrls: ['/a.png', '/b.png', '/c.png'], pageGroups: [{ s: 0, n: 2, w: 2000, h: 3400 }, { s: 2, n: 1, w: 1500, h: 2000 }] };
  S.apply(c);
  return c;
}

test('apply：无分组或坏 pageGroups 时只补 read=1 并保持未分组', () => {
  const bads = [undefined, [], 'x', [{ s: 0, n: 0 }], [{ s: 0, n: 1 }, { s: 2, n: 1 }], [{ s: 0, n: 2 }], [{ s: 0, n: 1.5 }]];
  for (const bad of bads) {
    const c = { pageUrls: ['/a.png', '/b?p=1', '/c.png'], pageGroups: bad };
    S.apply(c);
    assert.deepEqual(c.pageUrls, ['/a.png?read=1', '/b?p=1&read=1', '/c.png?read=1'], JSON.stringify(bad));
    assert.equal(c.pageSlices, null);
    assert.equal(c.pageGroupDims, null);
    assert.equal(S.logicalCount(c), 3);
  }
});

test('apply：按 pageGroups 压成逻辑页（含 read=1 与拼回尺寸）', () => {
  const c = { pageUrls: ['/a.png', '/b.png', '/c.png'], pageGroups: [{ s: 0, n: 2, w: 2000, h: 3400 }, { s: 2, n: 1, w: 1500, h: 2000 }] };
  S.apply(c);
  assert.deepEqual(c.pageUrls, ['/a.png?read=1', '/c.png?read=1']);
  assert.deepEqual(c.pageSlices, [['/a.png?read=1', '/b.png?read=1'], ['/c.png?read=1']]);
  assert.deepEqual(JSON.parse(JSON.stringify(c.pageGroupDims)), [{ w: 2000, h: 3400 }, { w: 1500, h: 2000 }]);
  assert.equal(S.logicalCount(c), 2);
});

test('physicalToLogical / anchorOf：组内映射、越界钳制与无分组恒等', () => {
  const c = slicedComic();
  assert.deepEqual([0, 1, 2, 3, 99].map(p => S.physicalToLogical(c, p)), [0, 0, 1, 1, 1]);
  assert.equal(S.physicalToLogical(c, -5), 0);
  assert.deepEqual([0, 1, 5, -1].map(l => S.anchorOf(c, l)), [0, 2, 2, 0]);
  const plain = { pageUrls: ['/a.png', '/b.png'] };
  assert.equal(S.physicalToLogical(plain, 1), 1);
  assert.equal(S.anchorOf(plain, 1), 1);
});

test('rowPagesHtml：单页为 img，切片页为 .rp-slice 容器（--ar + data-slice）', () => {
  const c = { pageUrls: ['/a.png?x=1', '/b.png', '/c.png'], pageGroups: [{ s: 0, n: 2, w: 2000, h: 3400 }, { s: 2, n: 1, w: 1500, h: 2000 }] };
  S.apply(c);
  const html = S.rowPagesHtml(c, [0, 1]);
  assert.match(html, /^<div class="rp-slice" data-page="0" style="--ar:1\.700000">/);
  assert.ok(html.includes('src="/a.png?x=1&amp;read=1"'));
  assert.ok(html.includes('src="/b.png?read=1"'));
  assert.equal((html.match(/data-slice="1"/g) || []).length, 2);
  assert.ok(html.endsWith('<img src="/c.png?read=1" alt="" data-page="1">'));
  assert.ok(S.rowPagesHtml(c, [1, 0]).startsWith('<img src="/c.png?read=1"'));
});

test('buildRowNodes / sameRowPages：切片页节点结构与 decode 完成信号', async () => {
  const c = slicedComic();
  const built = S.buildRowNodes(c, [0, 1]);
  assert.equal(built.nodes.length, 2);
  const box = built.nodes[0];
  assert.equal(box.className, 'rp-slice');
  assert.equal(box.dataset.page, '0');
  assert.equal(box.style._v['--ar'], '1.700000');
  assert.equal(box.children.length, 2);
  assert.equal(box.children[0].dataset.slice, '1');
  assert.equal(box.children[1].src, '/b.png?read=1');
  const img = built.nodes[1];
  assert.equal(img.tagName, 'IMG');
  assert.equal(img.dataset.page, '1');
  assert.equal(img.src, '/c.png?read=1');
  let done = false;
  await built.ready.then(() => { done = true; });
  assert.ok(done);
  assert.equal(S.sameRowPages({ children: built.nodes }, [0, 1]), true);
  assert.equal(S.sameRowPages({ children: built.nodes }, [1, 0]), false);
  assert.equal(S.sameRowPages({ children: built.nodes }, [0]), false);
});

test('scrollGroupsHtml：切片组内无缝合并、跨组独立 .rgroup，远处延迟加载', () => {
  const dims = [];
  let c = { pageUrls: [], pageGroups: [] };
  for (let i = 0; i < 4; i++) {
    c.pageUrls.push(`/p${i}a.png`, `/p${i}b.png`);
    c.pageGroups.push({ s: i * 2, n: 2, w: 2000, h: 3400 });
  }
  S.apply(c);
  const html = S.scrollGroupsHtml(c, 0);
  assert.equal((html.match(/class="rgroup"/g) || []).length, 4);
  assert.equal((html.match(/class="rpage sliced loaded"/g) || []).length, 4);
  assert.ok(html.includes('<div class="rgroup" data-group="0"><div class="rpage sliced loaded" style="--ar:1.700000"><img src="/p0a.png?read=1" alt="" data-page="0" data-slice="1" loading="eager" decoding="async"><img src="/p0b.png?read=1"'));
  assert.equal((html.match(/loading="eager"/g) || []).length, 4, '当前组与下一组共 2 逻辑页 × 2 切片');
  assert.equal((html.match(/loading="lazy"/g) || []).length, 4, '其余 2 逻辑页懒加载');
  const mixed = slicedComic();
  const mhtml = S.scrollGroupsHtml(mixed, 0);
  assert.ok(mhtml.includes('<div class="rgroup" data-group="1"><div class="rpage"><img src="/c.png?read=1" alt="" data-page="1" loading="eager" decoding="async"></div></div>'));
});

test('preloadNeighbors：按逻辑页预载前后邻页的所有切片', () => {
  loaded.length = 0;
  S.preloadNeighbors(slicedComic(), 0, 1);
  assert.deepEqual(loaded.map(i => i.src), ['/c.png?read=1']);
  loaded.length = 0;
  const dims = [];
  let c = { pageUrls: [], pageGroups: [] };
  for (let i = 0; i < 4; i++) {
    c.pageUrls.push(`/p${i}a.png`, `/p${i}b.png`);
    c.pageGroups.push({ s: i * 2, n: 2, w: 2000, h: 3400 });
  }
  S.apply(c);
  S.preloadNeighbors(c, 1, 1);
  assert.deepEqual(loaded.map(i => i.src), ['/p2a.png?read=1', '/p2b.png?read=1', '/p0a.png?read=1', '/p0b.png?read=1']);
});

test('静态接线：阅读器/详情/书签/裁剪/样式/加载顺序与 modules.json 登记', () => {
  const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const ui = read('public/js/reader-ui.js');
  for (const s of [
    'window.IceDaySlices.scrollGroupsHtml(reader.comic, scr.group)',
    'window.IceDaySlices.apply(c)',
    'window.IceDaySlices.physicalToLogical(c, start)',
    'S.sameRowPages(box, order)',
    'S.buildRowNodes(reader.comic, order)',
    'S.rowPagesHtml(reader.comic, order)',
    'S.preloadNeighbors(reader.comic, reader.index, step)'
  ]) assert.ok(ui.includes(s), s);
  assert.ok(!ui.includes('flipPageImgs') && !ui.includes('sameFlipImgs'), '旧物理页取图逻辑已移除');
  assert.ok(read('public/js/reader.js').includes('window.IceDaySlices.anchorOf(reader.comic, page)'));
  const rb = read('public/js/reader-bookmarks.js');
  assert.ok(rb.includes('window.IceDaySlices.physicalToLogical(reader.comic, bm.page)'));
  assert.ok(rb.includes('window.IceDaySlices.anchorOf(reader.comic, sel)'));
  assert.ok(rb.includes('prev ? { id: prev.id, reason }'), '已有书签按 id 更新，避免组内重复');
  const rc = read('public/js/reader-ctx.js');
  assert.equal((rc.match(/window\.IceDaySlices\.anchorOf\(reader\.comic, pageIndex\)/g) || []).length, 3);
  assert.ok(read('public/js/reader-crop.js').includes("img.closest('.rp-slice,.rpage.sliced')"));
  const dt = read('public/js/detail.js');
  assert.ok(dt.includes('window.IceDaySlices.physicalToLogical(c, progRaw)'));
  assert.ok(dt.includes('c.logicalPageCount || c.pageCount'));
  const bm = read('public/js/bookmarks.js');
  assert.ok(bm.includes('b.logicalPage != null ? b.logicalPage : b.page'));
  assert.ok(bm.includes('c.logicalPageCount || c.pageCount'));
  const html = read('public/index.html');
  const at = html.indexOf('/js/reader-slices.js');
  assert.ok(at > 0 && at < html.indexOf('/js/reader.js'), 'reader-slices 必须在 reader.js 之前加载');
  const mod = JSON.parse(read('public/js/modules.json'));
  assert.ok(mod.files['reader-slices.js'], 'modules.json 已登记');
  assert.deepEqual(mod.files['reader-slices.js'].exports, []);
  const css = read('public/styles/reader.css');
  assert.ok(css.includes('.rp-slice{') && css.includes('.rgroup .rpage.sliced{'));
});
