'use strict';
/**
 * P0 · POST /api/comics/recycle 接口测试（R-01~R-22）
 * 运行：node --test tests/api/recycle.test.js（或 npm run test:api）
 * 全部在系统临时目录沙盒内执行，真实 data/ 只读并前后比对 SHA-256。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { createSandbox, realDataHashes } = require('../helpers/sandbox');

let sb, port, fx, hashesBefore;
const rec = (id) => sb.readDisk().lib.comics.find(c => c.id === id);
const urec = (id) => sb.readDisk().usr.comics?.[id] || {};
const recycleList = async () => (await sb.api('GET', '/api/recycle')).json.items;

test.before(async () => {
  hashesBefore = realDataHashes();
  sb = createSandbox();
  fx = sb.fixtures;
  port = await sb.start();
});
test.after(async () => {
  try { await sb.api('POST', '/api/flush', {}); } catch (_) {}
  await sb.stop();
  sb.cleanup();
  const after = realDataHashes();
  assert.deepEqual(after, hashesBefore, '真实 data/library.json 与 data/user.json 不得被测试改动');
});

test('R-01 普通作品移入回收站', async () => {
  const A = fx.A;
  const r = await sb.api('POST', '/api/comics/recycle', { ids: [A.id] });
  assert.equal(r.status, 200);
  assert.equal(r.json.moved, 1);
  assert.deepEqual(r.json.recycled, [A.title]);
  assert.deepEqual(r.json.failed, []);
  assert.ok(fs.existsSync(path.join(sb.deleteDir, A.folderName)), '文件夹应在 delete/');
  assert.ok(!fs.existsSync(A.path), '原路径应消失');
  const c = rec(A.id);
  assert.equal(c.lost, true);
  assert.equal(c.recycledPath, '@app/delete/' + A.folderName);
  assert.ok(!c.favorite && !c.collectionId);
  const list = await recycleList();
  assert.ok(list.some(x => x.id === A.id), '回收站列表应含 A');
});

test('R-02 删除 3 成员合集级联成员并移除合集', async () => {
  const B = fx.B1, ms = fx.members.b1;
  const r = await sb.api('POST', '/api/comics/recycle', { ids: [B.id] });
  assert.equal(r.status, 200);
  assert.equal(r.json.moved, 3);
  assert.deepEqual(r.json.bundles, [B.title]);
  assert.equal(r.json.recycled.length, 3);
  for (const m of ms) {
    assert.ok(fs.existsSync(path.join(sb.deleteDir, m.folderName)), m.folderName + ' 应在 delete/');
    assert.ok(!fs.existsSync(m.path));
    const c = rec(m.id);
    assert.equal(c.lost, true);
    assert.equal(Boolean(c.inBundleId), false, '成员 inBundleId 应清空');
  }
  assert.ok(!rec(B.id), '合集记录应移除');
  const g = await sb.api('GET', '/api/comics/' + B.id);
  assert.equal(g.status, 404);
});

test('R-03 合集内收藏成员一并取消收藏并清 collectionId', async () => {
  const m = fx.members.b1[1];
  const c = rec(m.id);
  assert.ok(!c.favorite && !c.collectionId, '收藏与收藏夹归属应清除');
  assert.ok(!urec(m.id).favorite && !urec(m.id).collectionId);
});

test('R-04 合集内失败库成员回收后清失败字段', async () => {
  const B = fx.BF, ms = fx.members.bf;
  const r = await sb.api('POST', '/api/comics/recycle', { ids: [B.id] });
  assert.equal(r.status, 200);
  assert.equal(r.json.moved, 2);
  for (const m of ms) {
    const c = rec(m.id);
    assert.equal(c.lost, true);
    assert.ok(!c.inFailed && !c.failedReason, '失败字段应清除');
  }
  const failedDir = path.join(sb.dir, 'failed');
  if (fs.existsSync(failedDir)) for (const f of fs.readdirSync(failedDir)) {
    const txt = fs.readFileSync(path.join(sb.dir, 'failed', f), 'utf8');
    for (const m of ms) assert.ok(!txt.includes(m.folderName), '失败名单不应残留 ' + m.folderName);
  }
});

test('R-05 混选合集 + 成员 + 普通作品去重只移一次', async () => {
  const B = fx.BSEL, ms = fx.members.sel, C = fx.C;
  const r = await sb.api('POST', '/api/comics/recycle', { ids: [B.id, ms[0].id, C.id] });
  assert.equal(r.status, 200);
  assert.equal(r.json.moved, 4);
  assert.deepEqual(r.json.bundles, [B.title]);
  for (const it of [...ms, C]) assert.ok(fs.existsSync(path.join(sb.deleteDir, it.folderName)));
});

test('R-06 空 ids / 缺失 ids 不报错', async () => {
  for (const body of [{ ids: [] }, {}, { ids: [] }]) {
    const r = await sb.api('POST', '/api/comics/recycle', body);
    assert.equal(r.status, 200);
    assert.equal(r.json.moved, 0);
    assert.deepEqual(r.json.recycled, []);
    assert.deepEqual(r.json.failed, []);
  }
});

test('R-07 不存在的 id 进 failed 不 500', async () => {
  const r = await sb.api('POST', '/api/comics/recycle', { ids: ['not-exist-id'] });
  assert.equal(r.status, 200);
  assert.equal(r.json.moved, 0);
  assert.equal(r.json.failed.length, 1);
  assert.equal(r.json.failed[0].id, 'not-exist-id');
  assert.equal(r.json.failed[0].error, '记录不存在');
});

test('R-08 合集成员文件夹缺失走 dropped 并移除记录', async () => {
  const B = fx.BD, ms = fx.members.bd;
  const r = await sb.api('POST', '/api/comics/recycle', { ids: [B.id] });
  assert.equal(r.status, 200);
  assert.ok(r.json.dropped.includes(ms[0].title));
  assert.equal(r.json.moved, 1);
  assert.equal(rec(ms[0].id), undefined, '缺失成员记录应移除');
  const m2 = rec(ms[1].id);
  assert.equal(m2.lost, true);
  assert.ok(!rec(B.id));
});

test('R-09 合集含已失联成员：跳过回收并清归属', async () => {
  const B = fx.BL, ms = fx.members.bl;
  const r = await sb.api('POST', '/api/comics/recycle', { ids: [B.id] });
  assert.equal(r.status, 200);
  assert.equal(r.json.moved, 1);
  assert.ok(!r.json.recycled.includes(ms[0].title));
  assert.ok(!rec(B.id));
  assert.ok(!rec(ms[0].id).inBundleId, '已失联成员 inBundleId 也应清空');
  assert.equal(rec(ms[0].id).lost, true);
});

test('R-10 成员路径不在书库内：进 failed、仍留在书库并解除合集', async () => {
  const B = fx.BO, ms = fx.members.bo;
  const r = await sb.api('POST', '/api/comics/recycle', { ids: [B.id] });
  assert.equal(r.status, 200);
  assert.equal(r.json.moved, 1);
  assert.equal(r.json.failed.length, 1);
  assert.equal(r.json.failed[0].id, ms[0].id);
  assert.match(r.json.failed[0].error, /路径不在已添加的书库内/);
  assert.ok(fs.existsSync(ms[0].path), '越界成员文件夹不得移动');
  const c = rec(ms[0].id);
  assert.ok(!Boolean(c.inBundleId) && !c.lost, '解除合集后仍在书库可见');
  assert.ok(!rec(B.id));
});

test('R-11 成员路径在程序目录：进 failed 且磁盘不动', async () => {
  const B = fx.BP, ms = fx.members.bp;
  const store = require(path.join(sb.dir, 'src', 'store.js'));
  const m = store.comic(ms[0].id);
  const appDir = path.join(sb.dir, 'data', 'fakecomic');
  m.path = appDir; m.folderPath = appDir;
  store.save();
  const r = await sb.api('POST', '/api/comics/recycle', { ids: [B.id] });
  assert.equal(r.status, 200);
  assert.equal(r.json.moved, 1);
  assert.equal(r.json.failed.length, 1);
  assert.match(r.json.failed[0].error, /软件程序目录/);
  assert.ok(fs.existsSync(appDir), '程序目录不得移动');
  assert.ok(!rec(ms[0].id).inBundleId);
});

test('R-12 空合集删除只移除合集记录', async () => {
  const B = fx.BEMPTY;
  const r = await sb.api('POST', '/api/comics/recycle', { ids: [B.id] });
  assert.equal(r.status, 200);
  assert.equal(r.json.moved, 0);
  assert.deepEqual(r.json.bundles, [B.title]);
  assert.ok(!rec(B.id));
});

test('R-13 含已回收成员的合集只回收仍在合集内的成员', async () => {
  const B = fx.BR, ms = fx.members.br;
  const r = await sb.api('POST', '/api/comics/recycle', { ids: [B.id] });
  assert.equal(r.status, 200);
  assert.equal(r.json.moved, 2);
  assert.deepEqual(r.json.bundles, [B.title]);
  assert.ok(!rec(ms[0].id).inBundleId, '已回收成员 inBundleId 不应残留');
  for (const m of ms) assert.ok(!rec(m.id)?.inBundleId);
});

test('R-14 同时删除两个合集', async () => {
  const r = await sb.api('POST', '/api/comics/recycle', { ids: [fx.B2A.id, fx.B2B.id] });
  assert.equal(r.status, 200);
  assert.equal(r.json.moved, 4);
  assert.equal(r.json.bundles.length, 2);
  assert.ok(r.json.bundles.includes(fx.B2A.title) && r.json.bundles.includes(fx.B2B.title));
  assert.ok(!rec(fx.B2A.id) && !rec(fx.B2B.id));
});

test('R-15 删除合集后逐部还原，合集壳不重建', async () => {
  const B = fx.BRS, ms = fx.members.brs;
  const d = await sb.api('POST', '/api/comics/recycle', { ids: [B.id] });
  assert.equal(d.json.moved, 2);
  const r = await sb.api('POST', '/api/recycle/restore', { ids: ms.map(m => m.id) });
  assert.equal(r.status, 200);
  assert.equal(r.json.moved, 2);
  for (const m of ms) {
    const c = rec(m.id);
    assert.ok(fs.existsSync(path.join(sb.libRoot, m.folderName)));
    assert.ok(!c.lost && !c.recycledPath && !c.recycledAt);
    assert.equal(Boolean(c.inBundleId), false);
  }
  assert.ok(!rec(B.id), '合集壳不应重建');
});

test('R-16 回收站彻底删除单个成员', async () => {
  const ms = fx.members.brs; // R-15 已还原回合集外的两部独立作品
  const d = await sb.api('POST', '/api/comics/recycle', { ids: [ms[1].id] });
  assert.equal(d.json.moved, 1);
  const pg = await sb.api('POST', '/api/recycle/purge', { ids: [ms[1].id] });
  assert.equal(pg.status, 200);
  assert.equal(pg.json.removed, 1);
  assert.ok(!fs.existsSync(path.join(sb.deleteDir, ms[1].folderName)));
  assert.equal(rec(ms[1].id), undefined);
  assert.ok(rec(ms[0].id) && !rec(ms[0].id).lost, '另一部不受影响');
});

test('R-17 解散合集只清归属不动文件夹', async () => {
  const B = fx.BDIS, ms = fx.members.dis;
  const r = await sb.api('POST', '/api/bundles/dissolve', { id: B.id });
  assert.equal(r.status, 200);
  for (const m of ms) {
    assert.ok(fs.existsSync(m.path), '文件夹不得移动');
    const c = rec(m.id);
    assert.ok(c && !c.lost && !Boolean(c.inBundleId));
  }
  assert.ok(!rec(B.id));
  assert.ok(!(await recycleList()).some(x => ms.some(m => m.id === x.id)));
});

test('R-18 取消收藏只清 favorite 并保留记录', async () => {
  const F = fx.F;
  const r = await sb.api('POST', '/api/comics/unfavorite', { ids: [F.id] });
  assert.equal(r.status, 200);
  assert.equal(r.json.unfavorited, 1);
  assert.ok(fs.existsSync(F.path));
  const c = rec(F.id);
  assert.ok(!c.favorite && !c.collectionId);
  assert.ok(!c.lost);
});

test('R-19 非数组 ids 与非法 JSON 不崩', async () => {
  let r = await sb.api('POST', '/api/comics/recycle', { ids: 'x' });
  assert.equal(r.status, 200);
  assert.equal(r.json.moved, 0);
  r = await sb.api('POST', '/api/comics/recycle', {});
  assert.equal(r.status, 200);
  r = await sb.api('POST', '/api/comics/recycle', '{bad json');
  assert.ok(r.status >= 400 && r.status < 600);
  assert.ok(r.json && typeof r.json.error === 'string');
  const alive = await sb.api('GET', '/api/recycle');
  assert.equal(alive.status, 200);
});

test('R-20 删除合集后重启重读：记录与落盘一致', async () => {
  const B = fx.BPS, ms = fx.members.ps;
  const r = await sb.api('POST', '/api/comics/recycle', { ids: [B.id] });
  assert.equal(r.json.moved, 2);
  const disk = sb.readDisk();
  assert.ok(!disk.lib.comics.some(c => c.id === B.id), 'library.json 不应再有合集记录');
  for (const m of ms) {
    const c = disk.lib.comics.find(x => x.id === m.id);
    assert.ok(c && c.lost === true && !Boolean(c.inBundleId));
  }
  const script = `const s=require(${JSON.stringify(path.join(sb.dir, 'src', 'store.js'))});const o={bundle:!!s.comic(${JSON.stringify(B.id)}),members:${JSON.stringify(ms.map(m => m.id))}.map(id=>{const c=s.comic(id);return {lost:!!c.lost,inBundleId:c.inBundleId||null};})};process.stdout.write('RESULT'+JSON.stringify(o));`;
  const out = cp.execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', env: Object.assign({}, process.env, { ICEDAY_BACKUP_DIR: path.join(sb.dir, 'backups') }) });
  const json = JSON.parse(out.slice(out.indexOf('RESULT') + 6));
  assert.equal(json.bundle, false);
  assert.deepEqual(json.members, [{ lost: true, inBundleId: null }, { lost: true, inBundleId: null }]);
});

test('R-21 同一合集连续删除两次幂等', async () => {
  const B = fx.BIM, ms = fx.members.im;
  const r1 = await sb.api('POST', '/api/comics/recycle', { ids: [B.id] });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.moved, 2);
  const r2 = await sb.api('POST', '/api/comics/recycle', { ids: [B.id] });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.moved, 0);
  assert.ok(r2.json.failed.some(f => f.id === B.id && f.error === '记录不存在'));
  const dirs = fs.readdirSync(sb.deleteDir).filter(n => ms.some(m => m.folderName === n));
  assert.equal(dirs.length, 2, 'delete/ 每个成员只有一份');
  assert.ok(!rec(B.id), '合集不得复活');
});

test('R-22 已在回收站的记录再次传入被跳过', async () => {
  const m = fx.members.b1[0];
  const r = await sb.api('POST', '/api/comics/recycle', { ids: [m.id] });
  assert.equal(r.status, 200);
  assert.equal(r.json.moved, 0);
  assert.ok(!r.json.recycled.includes(m.title));
  const c = rec(m.id);
  assert.equal(c.lost, true);
  assert.equal(c.recycledPath, '@app/delete/' + m.folderName);
  const copies = fs.readdirSync(sb.deleteDir).filter(n => n === m.folderName).length;
  assert.equal(copies, 1);
});

test('R-23 回收站条目仍可读：详情可读字段、媒体与封面可访问、本地路径不报失联', async () => {
  const m = fx.members.b1[0]; // R-22 已回收，文件夹在 delete/
  await sb.api('POST', '/api/comics/recycle', { ids: [m.id] }); // 幂等：单独跑本用例时也能进回收站
  const c = rec(m.id);
  assert.equal(c.lost, true);
  const d = await sb.api('GET', '/api/comics/' + m.id);
  assert.equal(d.status, 200);
  assert.equal(d.json.lost, true, 'lost 语义保持（不在书库显示）');
  assert.equal(d.json.inRecycle, true);
  assert.equal(d.json.canRead, true);
  assert.equal(d.json.localPath, path.join(sb.deleteDir, m.folderName));
  assert.equal(c.recycledPath, '@app/delete/' + m.folderName);
  assert.equal(d.json.pageUrls.length, 2, '回收站文件夹里的页要能读');
  assert.ok(d.json.coverUrl.startsWith('/thumb?id='), '封面应回退到有效封面');
  const th = await sb.api('GET', d.json.coverUrl);
  assert.equal(th.status, 200, '缩略图/封面原图应可访问');
  const page = await sb.api('GET', d.json.pageUrls[0]);
  assert.equal(page.status, 200, '原图 /media 应放行回收站目录');
  const list = await sb.api('GET', '/api/comics?ids=1');
  assert.ok(!list.json.ids.includes(m.id), '回收站条目仍不得出现在书库列表');
  const rv = await sb.api('POST', '/api/comics/reveal', { id: m.id });
  assert.equal(rv.status, 400);
  assert.ok(!/失联/.test(rv.json.error || ''), '回收站里的目录不应报失联：' + rv.json.error);
  assert.ok(/仅桌面客户端|打开文件夹失败/.test(rv.json.error || ''), '应已通过路径校验，只差桌面环境');
  const rp = await sb.api('POST', '/api/comics/reveal-page', { id: m.id, page: 0 });
  assert.equal(rp.status, 400);
  assert.ok(!/失联/.test(rp.json.error || ''), '回收站里的页不应报失联：' + rp.json.error);
  const bm = await sb.api('POST', '/api/bookmarks', { comicId: m.id, page: 0, reason: '回收站书签' });
  assert.equal(bm.status, 200, '可读即可加书签');
});

test('R-24 回收站文件夹被手工删除后回退为真失联', async () => {
  const m = fx.members.b1[0]; // 已在回收站的条目（幂等：单独跑时先回收）
  await sb.api('POST', '/api/comics/recycle', { ids: [m.id] });
  const c = rec(m.id);
  const absRec = path.join(sb.deleteDir, m.folderName);
  assert.ok(c.lost && c.recycledPath === '@app/delete/' + m.folderName && fs.existsSync(absRec));
  fs.rmSync(absRec, { recursive: true, force: true });
  const d = await sb.api('GET', '/api/comics/' + m.id);
  assert.equal(d.status, 200);
  assert.equal(d.json.lost, true);
  assert.equal(d.json.inRecycle, false);
  assert.equal(d.json.canRead, false);
  assert.equal(d.json.pageUrls.length, 0);
  assert.equal(d.json.coverUrl, '');
  const rv = await sb.api('POST', '/api/comics/reveal', { id: m.id });
  assert.ok(/失联/.test(rv.json.error || ''), '文件夹真没了才报失联');
});
