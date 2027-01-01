'use strict';
/**
 * L2 回归测试：合集显示在本地书库（隔离沙盒，真实 HTTP）：
 *  - 真实数据里 createBundle / 自动合集生成的合集记录没有 folderRoot / path（虚拟记录），
 *    此前 inFolder 只按 folderRoot/path 判定，导致 379 个合集在子书库文件夹视图、库内搜索、
 *    书库计数里全部消失，只能在「合集」标签里看到。
 *  - 现在合集归属跟随成员所在书库：无 folderRoot 的合集必须出现在 folder 列表与库内搜索里，
 *    成员仍不单独显示；书库徽标/属性作品数与列表一致；停用书库时合集随成员一起隐藏。
 *  - 沙盒把 src/ 复制到临时目录运行，所有读写只落在沙盒 data/，不触碰真实 data/。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createSandbox } = require('../helpers/sandbox');

let sb;

test.before(async () => {
  sb = createSandbox();
  // 沙盒夹具默认给合集写了 folderRoot；真实数据里合集没有自身目录，这里删掉模拟真实数据。
  const libFile = path.join(sb.dir, 'data', 'library.json');
  const lib = JSON.parse(fs.readFileSync(libFile, 'utf8'));
  const b1 = lib.comics.find(c => c.id === 't-bundle-1');
  assert.ok(b1 && b1.isBundle, '夹具应含合集 t-bundle-1');
  delete b1.folderRoot;
  fs.writeFileSync(libFile, JSON.stringify(lib, null, 1), 'utf8');
  await sb.start();
});

test.after(async () => {
  try { await sb.api('POST', '/api/flush', {}); } catch (_) {}
  await sb.stop();
  sb.cleanup();
});

const folderUrl = (extra = '') => '/api/comics?folder=' + encodeURIComponent(sb.libRoot) + extra;

test('BL-01 无 folderRoot 的合集出现在本地书库文件夹列表，成员仍不单独显示', async () => {
  const r = await sb.api('GET', folderUrl());
  assert.equal(r.status, 200);
  const ids = r.json.items.map(c => c.id);
  assert.ok(ids.includes('t-bundle-1'), '无 folderRoot 的合集应出现在书库文件夹视图');
  assert.ok(ids.includes('t-bundle-sel'), '带 folderRoot 的历史合集仍应出现');
  assert.ok(ids.includes('t-normal-a'), '普通作品不受影响');
  const members = sb.fixtures.members.b1.map(m => m.id);
  assert.equal(members.filter(id => ids.includes(id)).length, 0, '合集成员不应单独出现在书库');
});

test('BL-02 本地书库内搜索能搜到合集（folder + q）', async () => {
  const r = await sb.api('GET', folderUrl('&q=' + encodeURIComponent('三成员合集')));
  assert.equal(r.status, 200);
  const ids = r.json.items.map(c => c.id);
  assert.ok(ids.includes('t-bundle-1'), '库内搜索应能搜到没有自身目录的合集');
});

test('BL-03 侧栏书库徽标计数与书库属性「收录作品」和文件夹列表 total 一致', async () => {
  const list = await sb.api('GET', folderUrl());
  const boot = await sb.api('GET', '/api/bootstrap');
  assert.equal(boot.status, 200);
  const folder = (boot.json.folders || []).find(f => f.path.toLowerCase() === sb.libRoot.toLowerCase());
  assert.ok(folder, 'bootstrap 应含沙盒书库');
  assert.equal(folder.count, list.json.total, '书库徽标计数应包含合集并与列表 total 一致');
  const info = await sb.api('POST', '/api/library/info', { path: sb.libRoot });
  assert.equal(info.status, 200);
  assert.equal(info.json.comics, list.json.total, '书库属性收录作品数应与列表 total 一致');
});

test('BL-04 停用书库后合集随成员一起隐藏，重新启用即恢复', async () => {
  const off = await sb.api('POST', '/api/library/enabled', { path: sb.libRoot, enabled: false });
  assert.equal(off.status, 200);
  const inFolder = await sb.api('GET', folderUrl());
  assert.equal(inFolder.json.items.map(c => c.id).includes('t-bundle-1'), false, '停用书库后合集不应留在该库列表');
  const all = await sb.api('GET', '/api/comics');
  assert.equal(all.json.items.map(c => c.id).includes('t-bundle-1'), false, '停用书库后合集不应出现在本地库总列表');
  const on = await sb.api('POST', '/api/library/enabled', { path: sb.libRoot, enabled: true });
  assert.equal(on.status, 200);
  const back = await sb.api('GET', folderUrl());
  assert.ok(back.json.items.map(c => c.id).includes('t-bundle-1'), '重新启用书库后合集应恢复显示');
});
