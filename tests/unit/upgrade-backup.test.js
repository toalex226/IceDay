'use strict';
/**
 * L1 升级强制备份测试（全部在临时目录运行，不触碰真实 data/ 或 Documents）：
 *  - 首次安装空库只记录版本、不建空备份；同版本不重复
 *  - 老用户已有书库但无版本记录 → 强制升级备份；版本变化 → 新建升级备份并记录 from/to
 *  - 当天已有日常快照时升级仍新建升级备份；升级快照不被轮转清理
 *  - autoBackup=false 时 _snapshotDaily 直接跳过
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dataBackup = require('../../src/data-backup');
const upgradeBackup = require('../../src/upgrade-backup');
const persistProto = require('../../src/store/persist');

function mkTmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-upgrade-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function writeFile(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8');
}
function readMeta(snapshotDir) { return JSON.parse(fs.readFileSync(path.join(snapshotDir, 'meta.json'), 'utf8')); }
function setupFiles(dir) {
  const lib = path.join(dir, 'library.json');
  const user = path.join(dir, 'user.json');
  writeFile(lib, { version: 1, comics: [{ id: 'c1', title: '测试作品' }] });
  writeFile(user, { schema: 1, settings: { autoBackup: true } });
  return { lib, user };
}

test('U-01 首次安装空库只记录版本，不创建空备份；同版本不重复触发', (t) => {
  const dir = mkTmp(t);
  const lib = path.join(dir, 'missing-library.json');
  const user = path.join(dir, 'user.json');
  const root = path.join(dir, 'backups');
  const stateFile = path.join(dir, 'app-version.json');
  writeFile(user, { schema: 1 });

  let r = upgradeBackup.checkUpgradeBackup({ version: '1.0.0', libraryFile: lib, userFile: user, root, file: stateFile });
  assert.equal(r.changed, true);
  assert.equal(r.snapshot, null);
  assert.equal(dataBackup.listSnapshots(root).length, 0);
  assert.equal(fs.existsSync(root), false, '空库首次安装不应创建备份目录');
  const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(st.lastVersion, '1.0.0');
  assert.equal(st.previousVersion, '');

  r = upgradeBackup.checkUpgradeBackup({ version: '1.0.0', libraryFile: lib, userFile: user, root, file: stateFile });
  assert.equal(r.changed, false);
  assert.equal(r.snapshot, null);
  assert.equal(dataBackup.listSnapshots(root).length, 0);
});

test('U-02 老用户已有书库但无版本记录强制备份；再次升级记录 from/to 并生成新快照', (t) => {
  const dir = mkTmp(t);
  const { lib, user } = setupFiles(dir);
  const root = path.join(dir, 'backups');
  const stateFile = path.join(dir, 'app-version.json');

  let r = upgradeBackup.checkUpgradeBackup({
    version: '0.46.0', libraryFile: lib, userFile: user, root, keep: 5, file: stateFile,
    now: new Date(2027, 0, 1, 10, 0, 0)
  });
  assert.equal(r.changed, true);
  assert.ok(r.snapshot, '已有书库的老用户首次运行时必须强制备份');
  const meta1 = readMeta(r.snapshot);
  assert.equal(meta1.reason, 'upgrade');
  assert.equal(meta1.from, '');
  assert.equal(meta1.to, '0.46.0');
  assert.ok(meta1.note.includes('0.46.0'));
  assert.ok(fs.existsSync(path.join(r.snapshot, 'library.json')));
  assert.ok(fs.existsSync(path.join(r.snapshot, 'user.json')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.snapshot, 'library.json'), 'utf8')), JSON.parse(fs.readFileSync(lib, 'utf8')));
  let st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(st.lastVersion, '0.46.0');
  assert.equal(st.previousVersion, '');

  // 同版本再次启动：不重复建备份
  r = upgradeBackup.checkUpgradeBackup({ version: '0.46.0', libraryFile: lib, userFile: user, root, keep: 5, file: stateFile });
  assert.equal(r.changed, false);
  assert.equal(r.snapshot, null);
  assert.equal(dataBackup.listSnapshots(root).length, 1);

  // 再升级到 0.47.0
  r = upgradeBackup.checkUpgradeBackup({
    version: '0.47.0', libraryFile: lib, userFile: user, root, keep: 5, file: stateFile,
    now: new Date(2027, 0, 2, 10, 0, 0)
  });
  assert.equal(r.changed, true);
  assert.ok(r.snapshot);
  const meta2 = readMeta(r.snapshot);
  assert.equal(meta2.reason, 'upgrade');
  assert.equal(meta2.from, '0.46.0');
  assert.equal(meta2.to, '0.47.0');
  st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(st.lastVersion, '0.47.0');
  assert.equal(st.previousVersion, '0.46.0');
  assert.equal(dataBackup.listSnapshots(root).length, 2);
});

test('U-03 当天已有日常快照时升级仍新建升级快照；升级快照跨轮转保留，手动快照标 manual', (t) => {
  const dir = mkTmp(t);
  const { lib, user } = setupFiles(dir);
  const root = path.join(dir, 'backups');
  const stateFile = path.join(dir, 'app-version.json');

  const daily = dataBackup.createSnapshot({ libraryFile: lib, userFile: user, root, keep: 10, now: new Date(2027, 0, 5, 9, 0, 0) });
  assert.ok(daily);
  assert.equal(readMeta(daily).reason, undefined, '日常快照不带 reason');

  const upRes = upgradeBackup.checkUpgradeBackup({
    version: '0.47.0', libraryFile: lib, userFile: user, root, keep: 2, file: stateFile,
    now: new Date(2027, 0, 5, 10, 0, 0)
  });
  assert.equal(upRes.changed, true);
  assert.ok(upRes.snapshot);
  assert.equal(readMeta(upRes.snapshot).reason, 'upgrade');
  assert.ok(fs.existsSync(daily), '同一天已有的日常快照不应被升级备份覆盖');

  for (let day = 6; day <= 9; day++) {
    assert.ok(dataBackup.createSnapshot({ libraryFile: lib, userFile: user, root, keep: 2, now: new Date(2027, 0, day, 9, 0, 0) }));
  }
  const snaps = dataBackup.listSnapshots(root);
  const upgradeSnaps = snaps.filter(s => { try { return readMeta(s.dir).reason === 'upgrade'; } catch (_) { return false; } });
  const dailySnaps = snaps.filter(s => !upgradeSnaps.includes(s));
  assert.equal(upgradeSnaps.length, 1, '升级快照必须跨轮转保留');
  assert.equal(upgradeSnaps[0].name, path.basename(upRes.snapshot));
  assert.equal(dailySnaps.length, 2, '普通日常快照按 keep=2 轮转');
  assert.deepEqual(dailySnaps.map(s => s.name.slice(0, 8)), ['20270109', '20270108']);

  const manual = dataBackup.createSnapshot({
    libraryFile: lib, userFile: user, root, keep: 2, now: new Date(2027, 0, 10, 9, 0, 0),
    extra: { reason: 'manual', note: '手动立即备份' }
  });
  const manualMeta = readMeta(manual);
  assert.equal(manualMeta.reason, 'manual');
  assert.equal(manualMeta.note, '手动立即备份');
  const after = dataBackup.listSnapshots(root);
  assert.ok(after.some(s => s.name === path.basename(upRes.snapshot)), '手动备份后的轮转也不能清掉升级快照');
});

test('U-04 autoBackup=false 时 _snapshotDaily 直接跳过且不创建备份目录', (t) => {
  const dir = mkTmp(t);
  const prev = process.env.ICEDAY_BACKUP_DIR;
  t.after(() => {
    if (prev === undefined) delete process.env.ICEDAY_BACKUP_DIR;
    else process.env.ICEDAY_BACKUP_DIR = prev;
  });
  const root = path.join(dir, 'backups-env');
  process.env.ICEDAY_BACKUP_DIR = root;

  const fake = { settings: { autoBackup: false }, _snapshotDay: '' };
  persistProto._snapshotDaily.call(fake);
  assert.equal(fs.existsSync(root), false);
  assert.equal(fake._snapshotDay, '');
});
