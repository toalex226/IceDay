'use strict';
/**
 * L1 数据备份模块测试（纯临时目录，不触碰真实 data/ 与 Documents）：
 *  - createSnapshot 校验有效作品库、生成 library/user/meta、同秒重名后缀
 *  - 轮转只清理普通日常快照，reason=upgrade 永久保留；非快照文件不碰
 *  - listSnapshots / hasSnapshotOn / latestValidSnapshot 损坏跳过
 *  - ICEDAY_BACKUP_DIR 覆盖备份根目录
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const backup = require('../../src/data-backup');

function mkTmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-backup-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function writeFile(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, 'utf8'); }
function writeValidFiles(dir) {
  const lib = path.join(dir, 'library.json');
  const user = path.join(dir, 'user.json');
  writeFile(lib, JSON.stringify({ version: 1, comics: [{ id: 'c1', title: '测试作品' }] }));
  writeFile(user, JSON.stringify({ schema: 1, settings: { autoBackup: true } }));
  return { lib, user };
}
function readMeta(snapshotDir) { return JSON.parse(fs.readFileSync(path.join(snapshotDir, 'meta.json'), 'utf8')); }

test('D-01 createSnapshot 拒绝缺失/空库/损坏库；有效库生成 library+user+meta 并处理同秒重名', (t) => {
  const dir = mkTmp(t);
  const root = path.join(dir, 'backups');
  const lib = path.join(dir, 'library.json');
  const user = path.join(dir, 'user.json');

  assert.equal(backup.createSnapshot({ libraryFile: path.join(dir, 'missing.json'), root }), null);
  writeFile(lib, JSON.stringify({ version: 1, comics: [] }));
  assert.equal(backup.createSnapshot({ libraryFile: lib, root }), null, '空库不生成备份');
  writeFile(lib, '{broken json');
  assert.equal(backup.createSnapshot({ libraryFile: lib, root }), null, '损坏库不生成备份');
  assert.equal(fs.existsSync(root), false, '校验失败时不应创建备份目录');

  const { lib: goodLib, user: goodUser } = writeValidFiles(dir);
  const now = new Date('2027-01-01T10:00:00');
  const s1 = backup.createSnapshot({ libraryFile: goodLib, userFile: goodUser, root, now });
  assert.ok(s1);
  assert.equal(path.basename(s1), '20270101-100000');
  assert.ok(fs.existsSync(path.join(s1, 'library.json')));
  assert.ok(fs.existsSync(path.join(s1, 'user.json')));
  const meta = readMeta(s1);
  assert.equal(meta.createdAt, now.toISOString());
  assert.equal(meta.app, 'IceDay');
  assert.deepEqual(meta.files, { 'library.json': true, 'user.json': true });

  const s2 = backup.createSnapshot({ libraryFile: goodLib, userFile: goodUser, root, now });
  assert.equal(path.basename(s2), '20270101-100000-1', '同秒快照应加序号后缀，不覆盖上一份');

  const s3 = backup.createSnapshot({
    libraryFile: goodLib, userFile: goodUser, root, now: new Date('2027-01-01T10:01:00'),
    extra: { reason: 'upgrade', from: '0.45.0', to: '0.46.0', note: '升级备份' }
  });
  const meta3 = readMeta(s3);
  assert.equal(meta3.reason, 'upgrade');
  assert.equal(meta3.from, '0.45.0');
  assert.equal(meta3.to, '0.46.0');
  assert.equal(meta3.note, '升级备份');

  const s4 = backup.createSnapshot({ libraryFile: goodLib, root, now: new Date('2027-01-01T10:02:00') });
  assert.ok(fs.existsSync(path.join(s4, 'library.json')));
  assert.equal(fs.existsSync(path.join(s4, 'user.json')), false, '未提供 user 文件时快照只含 library');
  assert.deepEqual(readMeta(s4).files, { 'library.json': true });
});

test('D-02 轮转保留最近 N 份日常快照，升级快照与无关文件不被清理', (t) => {
  const dir = mkTmp(t);
  const root = path.join(dir, 'backups');
  const { lib, user } = writeValidFiles(dir);
  writeFile(path.join(root, 'keep-me.txt'), 'not a snapshot');
  fs.mkdirSync(path.join(root, 'notes'), { recursive: true });

  const up = backup.createSnapshot({
    libraryFile: lib, userFile: user, root, keep: 10, now: new Date(2027, 0, 1, 8, 0, 0),
    extra: { reason: 'upgrade', from: '0.1', to: '0.2' }
  });
  const d2 = backup.createSnapshot({ libraryFile: lib, userFile: user, root, keep: 10, now: new Date(2027, 0, 2, 9, 0, 0) });
  const d3 = backup.createSnapshot({ libraryFile: lib, userFile: user, root, keep: 10, now: new Date(2027, 0, 3, 9, 0, 0) });
  const d4 = backup.createSnapshot({ libraryFile: lib, userFile: user, root, keep: 2, now: new Date(2027, 0, 4, 9, 0, 0) });
  assert.ok(up && d2 && d3 && d4);

  const names = backup.listSnapshots(root).map(s => s.name);
  assert.ok(names.includes(path.basename(up)), '升级快照不得被轮转删除');
  assert.ok(names.includes(path.basename(d4)) && names.includes(path.basename(d3)), '最近的日常快照应保留');
  assert.equal(names.includes(path.basename(d2)), false, '超出 keep 的旧日常快照应清理');
  assert.equal(names.length, 3);
  assert.equal(readMeta(up).reason, 'upgrade');
  assert.ok(fs.existsSync(path.join(root, 'keep-me.txt')));
  assert.ok(fs.existsSync(path.join(root, 'notes')));
});

test('D-03 列表/同日判断/最近有效快照：损坏或空库快照被跳过', (t) => {
  const dir = mkTmp(t);
  const root = path.join(dir, 'backups');
  const { lib, user } = writeValidFiles(dir);
  const sOld = backup.createSnapshot({ libraryFile: lib, userFile: user, root, now: new Date(2027, 0, 1, 10, 0, 0) });
  const sNew = backup.createSnapshot({ libraryFile: lib, userFile: user, root, now: new Date(2027, 0, 2, 10, 0, 0) });
  assert.ok(sOld && sNew);

  const day2 = backup.dayStamp(new Date(2027, 0, 2, 23, 59, 59));
  assert.equal(backup.hasSnapshotOn(day2, root), true);
  assert.equal(backup.hasSnapshotOn(backup.dayStamp(new Date(2027, 0, 3, 0, 0, 1)), root), false);
  assert.equal(backup.hasSnapshotOn('', root), false);

  // 最新一份的 library.json 变成空库（仍是合法 JSON）→ 校验应跳过它，退回较早有效快照
  writeFile(path.join(sNew, 'library.json'), JSON.stringify({ version: 1, comics: [] }));
  const validate = v => !!v && typeof v === 'object' && Array.isArray(v.comics) && v.comics.length > 0;
  let latest = backup.latestValidSnapshot({ fileName: 'library.json', validate, root });
  assert.equal(latest.name, path.basename(sOld));

  // 再把较早一份写成损坏 JSON → 没有有效快照
  writeFile(path.join(sOld, 'library.json'), '{broken');
  latest = backup.latestValidSnapshot({ fileName: 'library.json', validate, root });
  assert.equal(latest, null);
  assert.equal(backup.latestValidSnapshot({ fileName: 'meta.json', validate: () => true, root }).name, path.basename(sNew));
});

test('D-04 ICEDAY_BACKUP_DIR 覆盖备份根目录并去除首尾空白', (t) => {
  const dir = mkTmp(t);
  const prev = process.env.ICEDAY_BACKUP_DIR;
  t.after(() => {
    if (prev === undefined) delete process.env.ICEDAY_BACKUP_DIR;
    else process.env.ICEDAY_BACKUP_DIR = prev;
  });
  process.env.ICEDAY_BACKUP_DIR = '  ' + dir + '  ';
  assert.equal(backup.backupRoot(), dir);
});
