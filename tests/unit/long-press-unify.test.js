'use strict';
/**
 * 长按拖动阈值统一（LPU-01~03）：
 * 所有长按拖动入口（书库卡片、历史/失败/检视卡片、书签卡片、左栏标签排序、详情标签拖出、
 * 收藏夹排序、书库导航排序）进入长按态的时间必须与书库卡片一致（30ms），且只有一个阈值常量。
 * 用 node:vm 真实加载 public/js/drag.js，桩 document/setTimeout，模拟 mousedown 捕获真正登记的延迟。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..', '..');
const DRAG = path.join(ROOT, 'public', 'js', 'drag.js');
const EXPECT_MS = 30;

function loadDrag() {
  const handlers = [];
  const delays = [];
  const ctx = {
    state: { selectMode: false, bookmarks: { items: [{ id: 'bm1', comicId: 'c1', comic: { id: 'c1', title: '书签作品', lost: false } }] } },
    knownComic: () => ({ id: 'x1', title: '作品' }),
    window: { addEventListener() {} },
    document: {
      addEventListener(type, fn) { if (type === 'mousedown') handlers.push(fn); },
      querySelectorAll: () => [],
      querySelector: () => null,
      body: { classList: { add() {}, remove() {} }, appendChild() {} },
      createElement: () => ({ classList: { add() {}, remove() {} }, style: {}, innerHTML: '' }),
    },
    setTimeout(fn, ms) { delays.push(ms); return delays.length; },
    clearTimeout() {},
  };
  vm.runInNewContext(fs.readFileSync(DRAG, 'utf8'), ctx, { filename: 'drag.js' });
  assert.equal(handlers.length, 1, 'drag.js 应只登记一个 mousedown 分发器');
  return { mousedown: handlers[0], delays };
}

/** 模拟按下：只有 wanted 选择器命中，其余 closest 一律 null（模拟「无其它可拖元素」的页面）。 */
function press({ mousedown, delays }, wanted, el) {
  delays.length = 0;
  const target = { closest: sel => (sel === wanted ? el : null) };
  mousedown({ button: 0, target, clientX: 10, clientY: 10 });
  assert.equal(delays.length, 1, `按下 ${wanted} 应登记 1 个长按定时器`);
  return delays[0];
}

test('LPU-01 左栏标签/收藏夹/书库导航与详情标签长按阈值统一为书库卡片的 30ms', () => {
  const env = loadDrag();
  assert.equal(press(env, '#tagList .tag-chip[data-tagkey]', { dataset: { tagkey: 'k1', tag: '标签' } }), EXPECT_MS, '左栏标签排序');
  assert.equal(press(env, '.chip[data-searchtag]', { dataset: { searchtag: 't1', kind: 'tags' } }), EXPECT_MS, '详情页标签拖出');
  assert.equal(press(env, '.nav-subs-favorites [data-collection]', { dataset: { collection: 'col1' } }), EXPECT_MS, '左栏收藏夹排序');
  assert.equal(press(env, '[data-navfolder]', { dataset: { navfolder: '/lib/a' } }), EXPECT_MS, '左侧书库导航排序');
});

test('LPU-02 书库卡片/历史失败检视卡片/书签卡片保持 30ms（基准）', () => {
  const env = loadDrag();
  assert.equal(press(env, '.card[data-read]', { dataset: { read: 'x1' } }), EXPECT_MS, '书库卡片');
  assert.equal(press(env, '.card[data-drag-card]', { dataset: { dragCard: 'x1' } }), EXPECT_MS, '历史/失败/检视卡片');
  assert.equal(press(env, '.bm-card,.bm-row', { querySelector: sel => (sel === '[data-bmread]' ? { dataset: { bmread: 'bm1' } } : null) }), EXPECT_MS, '书签卡片');
});

test('LPU-03 drag.js 只有一个长按阈值常量且 7 处定时器全部引用它', () => {
  const src = fs.readFileSync(DRAG, 'utf8');
  const defs = src.match(/const LONG_PRESS_MS\s*=\s*(\d+)\s*;/g) || [];
  assert.equal(defs.length, 1, 'LONG_PRESS_MS 只能定义一次');
  assert.equal(Number(defs[0].match(/(\d+)/)[1]), EXPECT_MS);
  const timers = (src.match(/d\.timer\s*=\s*setTimeout\([^\n]*/g) || []);
  assert.equal(timers.length, 7, '应有 7 处长按定时器');
  assert.ok(timers.every(x => /LONG_PRESS_MS\);\s*$/.test(x)), '7 处长按定时器都必须引用 LONG_PRESS_MS：' + timers.join(' | '));
});
