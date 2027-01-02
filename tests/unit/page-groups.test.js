'use strict';
/**
 * page-groups 单元测试：整页被竖向切成「高块 + 余条」的只读识别与逻辑页映射。
 *  - 纯函数 detectPageGroups：典型 48 组、24px 余条、余条逐页不同、混有整页、各种阈值边界与反例
 *  - 真实 PNG 目录（os.tmpdir 临时目录）：pageGroupsOfDir 识别、缓存命中、首尾变化失效、不足页/不存在目录
 *  - pageGroupsFor：作品记录解析目录；合集/空目录/失联返回 null
 *  - logicalIndexOf：组内物理页映射与越界钳制
 * 不访问真实书库目录，并断言真实 data/library.json、data/user.json 未被改动。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { detectPageGroups, pageGroupsOfDir, pageGroupsFor, logicalIndexOf } = require('../../src/page-groups');

const ROOT = path.resolve(__dirname, '..', '..');
const sha = file => { try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch (_) { return ''; } };
const DATA_BEFORE = { lib: sha(path.join(ROOT, 'data', 'library.json')), user: sha(path.join(ROOT, 'data', 'user.json')) };

/** 最小 PNG 头：imageSize 只读前 24 字节（签名 + IHDR 宽高）。 */
function png(w, h, extra = 0) {
  const b = Buffer.alloc(24 + extra);
  b[0] = 0x89; b[1] = 0x50; b[2] = 0x4e; b[3] = 0x47; b[4] = 0x0d; b[5] = 0x0a; b[6] = 0x1a; b[7] = 0x0a;
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}
/** 用尺寸列表走纯函数（不落盘）：sizeOf 按文件名 p<下标>.png 取对应尺寸。 */
function detectDims(dims) {
  return detectPageGroups(
    dims.map((_, i) => `p${i}.png`),
    p => { const d = dims[Number(p.slice(1).split('.')[0])]; return d ? { w: d[0], h: d[1] } : null; }
  );
}
function pairDims(pairs, cw, ch, rw, rh) {
  const out = [];
  for (let i = 0; i < pairs; i++) out.push([cw, ch], [rw, rh]);
  return out;
}
function makeDir(t, dims) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-pg-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} });
  dims.forEach((d, i) => fs.writeFileSync(path.join(dir, String(i + 1).padStart(3, '0') + '.png'), png(d[0], d[1], d[2] || 0)));
  return dir;
}

test('detectPageGroups：典型 48 组 3000×3600 + 3000×597 识别为 48 个逻辑页', () => {
  const info = detectDims(pairDims(48, 3000, 3600, 3000, 597));
  assert.equal(info.logicalCount, 48);
  assert.equal(info.pairs, 48);
  assert.equal(info.groups.length, 48);
  assert.deepEqual(info.groups[0], { s: 0, n: 2, w: 3000, h: 4197 });
  assert.deepEqual(info.groups[47], { s: 94, n: 2, w: 3000, h: 4197 });
});

test('detectPageGroups：极窄余条（24px）与逐页不同余条都能拼回', () => {
  assert.equal(detectDims(pairDims(9, 2591, 3600, 2591, 24)).logicalCount, 9);
  const vary = [];
  for (let i = 0; i < 12; i++) vary.push([3000, 3600], [3000, 685 + (i % 5) * 19]);
  const info = detectDims(vary);
  assert.equal(info.logicalCount, 12);
  assert.equal(info.groups[3].h, 3600 + 685 + 3 * 19);
});

test('detectPageGroups：混有未切整页时整页单独成组', () => {
  const dims = [...pairDims(3, 2000, 3000, 2000, 400), [1400, 2000]];
  const info = detectDims(dims);
  assert.equal(info.logicalCount, 4);
  assert.deepEqual(info.groups[3], { s: 6, n: 1, w: 1400, h: 2000 });
});

test('detectPageGroups：阈值边界（含等号可配、越界不配）', () => {
  assert.equal(detectDims(pairDims(3, 2000, 2200, 2000, 300)).pairs, 3, '高块恰 2200 可配');
  assert.equal(detectDims(pairDims(3, 2000, 2199, 2000, 300)), null, '高块不足 2200 不配');
  assert.equal(detectDims(pairDims(3, 2000, 3200, 2000, 600)).pairs, 3, '拼回比例恰 1.9 可配');
  assert.equal(detectDims(pairDims(3, 2000, 3200, 2000, 650)), null, '拼回比例超 1.9 不配');
  assert.equal(detectDims(pairDims(3, 2400, 3000, 2400, 1350)).pairs, 3, '余条恰 45% 可配');
  assert.equal(detectDims(pairDims(3, 2400, 3000, 2400, 1400)), null, '余条超 45% 不配');
  assert.equal(detectDims(pairDims(3, 2000, 3600, 2000, 300)), null, '高块高/宽超 1.7 不配');
});

test('detectPageGroups：同一部混有两种宽度批次（如多篇拼盘）也能逐对识别', () => {
  const dims = [...pairDims(3, 2591, 3600, 2591, 24), ...pairDims(2, 3000, 3600, 3000, 597), [2150, 3035]];
  const info = detectDims(dims);
  assert.equal(info.pairs, 5);
  assert.equal(info.logicalCount, 6);
  assert.deepEqual(info.groups[0], { s: 0, n: 2, w: 2591, h: 3624 });
  assert.deepEqual(info.groups[3], { s: 6, n: 2, w: 3000, h: 4197 });
  assert.deepEqual(info.groups[5], { s: 10, n: 1, w: 2150, h: 3035 });
});

test('detectPageGroups：普通作品、页数不足、尺寸缺失、占位/对数不足均返回 null', () => {
  assert.equal(detectDims(Array.from({ length: 8 }, () => [2000, 2800])), null, '整页作品不误判');
  assert.equal(detectDims(pairDims(2, 2000, 3000, 2000, 400)), null, '页数不足 6');
  const bad = pairDims(4, 2000, 3000, 2000, 400).map((d, i) => i === 3 ? null : d);
  assert.equal(detectPageGroups(bad.map((_, i) => `p${i}.png`), p => { const d = bad[Number(p.slice(1).split('.')[0])]; return d ? { w: d[0], h: d[1] } : null; }), null, '任一页尺寸读不出');
  assert.equal(detectPageGroups([], () => ({ w: 1, h: 1 })), null, '空页表');
  assert.equal(detectDims([...pairDims(2, 2000, 3000, 2000, 400), [900, 1300], [900, 1300]]), null, '只配成 2 对不足 3 对');
  const mixed = [...pairDims(3, 2000, 3000, 2000, 400), ...Array.from({ length: 5 }, () => [1000, 1400])];
  assert.equal(detectDims(mixed), null, '被切页面只占 6/11 < 60%');
});

test('logicalIndexOf：组内物理页映射到同一逻辑页，越界钳到末页', () => {
  const info = { groups: [{ s: 0, n: 2 }, { s: 2, n: 2 }, { s: 4, n: 1 }], logicalCount: 3 };
  assert.deepEqual([0, 1, 2, 3, 4, 5, 99].map(p => logicalIndexOf(info, p)), [0, 0, 1, 1, 2, 2, 2]);
  assert.equal(logicalIndexOf(info, -3), 0);
  assert.equal(logicalIndexOf(null, 5), 5, '无分组恒等');
  assert.equal(logicalIndexOf({ groups: [] }, 3), 3);
});

test('pageGroupsOfDir：真实 PNG 目录识别、缓存命中、首张页变化后失效', t => {
  const dir = makeDir(t, pairDims(3, 2000, 3000, 2000, 400));
  const info = pageGroupsOfDir(dir);
  assert.equal(info.logicalCount, 3);
  assert.equal(info.pairs, 3);
  assert.deepEqual(info.groups[0], { s: 0, n: 2, w: 2000, h: 3400 });
  assert.strictEqual(pageGroupsOfDir(dir), info, '目录未变时命中同一缓存对象');
  const pages = fs.readdirSync(dir).sort().map(n => path.join(dir, n));
  assert.strictEqual(pageGroupsOfDir(dir, pages), info, '传入已收集页路径共用缓存');
  fs.writeFileSync(path.join(dir, '001.png'), png(2000, 100, 64));
  assert.equal(pageGroupsOfDir(dir), null, '首张页尺寸/大小变化使缓存失效并重算');
  assert.equal(pageGroupsOfDir(path.join(dir, 'not-here')), null);
  assert.equal(pageGroupsOfDir(''), null);
  const short = makeDir(t, pairDims(2, 2000, 3000, 2000, 400));
  assert.equal(pageGroupsOfDir(short), null, '不足 6 页不识别');
});

test('pageGroupsFor：作品记录目录解析，合集/空目录/失联返回 null', t => {
  const dir = makeDir(t, pairDims(3, 2000, 3000, 2000, 400));
  assert.equal(pageGroupsFor({ path: dir }).logicalCount, 3);
  assert.equal(pageGroupsFor({ isBundle: true, path: dir }), null);
  assert.equal(pageGroupsFor({ path: '' }), null);
  assert.equal(pageGroupsFor({ lost: true, path: dir }), null);
  assert.equal(pageGroupsFor(null), null);
});

test('未触碰真实 data/library.json 与 data/user.json', () => {
  assert.equal(sha(path.join(ROOT, 'data', 'library.json')), DATA_BEFORE.lib);
  assert.equal(sha(path.join(ROOT, 'data', 'user.json')), DATA_BEFORE.user);
});
