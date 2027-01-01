'use strict';
/**
 * L2 数据备份接口测试（隔离沙盒，真实 HTTP）：
 *  - 沙盒首次启动（无 app-version.json 且已有书库）自动生成升级强制备份
 *  - GET /api/backup 返回备份目录/开关/最近快照与 protected 标记
 *  - POST /api/backup/run 生成 reason=manual 快照且不挤掉升级快照
 *  - 设置 autoBackup=false/true 与备份状态联动并持久化
 *  - 全程真实 data/library.json、user.json 前后 SHA-256 不变
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createSandbox, realDataHashes } = require('../helpers/sandbox');
const PKG_VERSION = require('../../package.json').version;

let sb, port, hashesBefore;

test.before(async () => {
  hashesBefore = realDataHashes();
  sb = createSandbox();
  port = await sb.start();
});

test.after(async () => {
  try { await sb.api('POST', '/api/flush', {}); } catch (_) {}
  await sb.stop();
  sb.cleanup();
  assert.deepEqual(realDataHashes(), hashesBefore, '真实 data/library.json 与 data/user.json 不得被测试改动');
});

test('B-01 沙盒首次启动自动生成升级强制备份，GET /api/backup 字段完整', async () => {
  assert.ok(port > 0);
  const r = await sb.api('GET', '/api/backup');
  assert.equal(r.status, 200);
  const b = r.json;
  assert.equal(b.dir, process.env.ICEDAY_BACKUP_DIR);
  assert.equal(b.enabled, true);
  assert.equal(b.keep, 5);
  assert.equal(b.envOverride, true);
  assert.ok(b.count >= 1);
  assert.equal(b.latest.reason, 'upgrade');
  assert.equal(b.latest.protected, true);
  assert.equal(b.latest.to, PKG_VERSION);
  assert.equal(b.latest.from, '');
  assert.ok(b.latest.note.includes(PKG_VERSION));
  assert.ok(b.latest.bytes > 0);
  assert.ok(b.snapshots.length >= 1);
  const snapDir = path.join(b.dir, b.latest.name);
  assert.ok(fs.existsSync(path.join(snapDir, 'library.json')));
  assert.ok(fs.existsSync(path.join(snapDir, 'user.json')));
  assert.ok(fs.existsSync(path.join(snapDir, 'meta.json')));
  assert.ok(Array.isArray(JSON.parse(fs.readFileSync(path.join(snapDir, 'library.json'), 'utf8')).comics));
});

test('B-02 手动立即备份生成 reason=manual 快照，保留升级快照并落盘有效数据', async () => {
  const before = await sb.api('GET', '/api/backup');
  const r = await sb.api('POST', '/api/backup/run', {});
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.ok(r.json.name);
  assert.equal(r.json.status.enabled, true);
  const snap = r.json.status.snapshots.find(s => s.name === r.json.name);
  assert.ok(snap, '返回的状态里应包含新生成的手动快照');
  assert.equal(snap.reason, 'manual');
  assert.equal(snap.note, '手动立即备份');
  assert.equal(snap.protected, false);
  const dir = path.join(r.json.status.dir, r.json.name);
  const libSnap = JSON.parse(fs.readFileSync(path.join(dir, 'library.json'), 'utf8'));
  assert.ok(Array.isArray(libSnap.comics) && libSnap.comics.length > 0, '备份的作品库应包含作品');
  assert.ok(fs.existsSync(path.join(dir, 'user.json')));
  assert.ok(r.json.status.snapshots.some(s => s.reason === 'upgrade' && s.protected), '手动备份不得挤掉升级快照');
  const after = await sb.api('GET', '/api/backup');
  assert.equal(after.json.count, before.json.count + 1);
  assert.equal(after.json.latest.name, r.json.name);
});

test('B-03 设置页 autoBackup 开关与 /api/backup enabled 联动并落盘', async () => {
  const off = await sb.api('POST', '/api/settings', { autoBackup: false });
  assert.equal(off.status, 200);
  assert.equal(off.json.settings.autoBackup, false);
  let b = await sb.api('GET', '/api/backup');
  assert.equal(b.status, 200);
  assert.equal(b.json.enabled, false);
  const disk = sb.readDisk();
  assert.equal(disk.usr.settings.autoBackup, false, 'autoBackup=false 应写入沙盒 user.json');

  // 非布尔值按布尔归一：0 → false、1 → true
  const zero = await sb.api('POST', '/api/settings', { autoBackup: 0 });
  assert.equal(zero.json.settings.autoBackup, false);
  const one = await sb.api('POST', '/api/settings', { autoBackup: 1 });
  assert.equal(one.json.settings.autoBackup, true);
  b = await sb.api('GET', '/api/backup');
  assert.equal(b.json.enabled, true);
});

test('B-04 备份接口方法/路径未命中时不会误返回备份数据', async () => {
  const r = await sb.api('GET', '/api/backup/run');
  assert.notEqual(r.status, 200);
  assert.ok(r.json && typeof r.json.error === 'string');
});
