'use strict';
/**
 * 版本升级保护：记录上次运行的版本，版本变化且已有作品库时强制创建一份升级备份。
 * 升级备份带 meta.reason='upgrade'，data-backup 的轮转清理会跳过它（不会被日常 5 份挤掉）。
 * 版本记录存 data/app-version.json；首次安装空库只记录版本，不创建空备份。
 */
const fs = require('fs');
const path = require('path');
const dataBackup = require('./data-backup');
const { DATA_FILE, USER_FILE, BACKUP_KEEP } = require('./store/shared');

function appVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(require('./root').APP_ROOT, 'package.json'), 'utf8'));
    return String(pkg.version || '').trim() || 'unknown';
  } catch (_) { return 'unknown'; }
}

function defaultStateFile() { return path.join(path.dirname(DATA_FILE), 'app-version.json'); }

function readLastVersion(file = defaultStateFile()) {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8'));
    return String((o && o.lastVersion) || '').trim();
  } catch (_) { return ''; }
}

function writeLastVersion(version, from, file = defaultStateFile()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ lastVersion: version, previousVersion: from || '', updatedAt: new Date().toISOString() }, null, 2), 'utf8');
}

/** 版本变化时强制备份（不受 autoBackup 开关影响）。返回 { changed, from, to, snapshot }。 */
function checkUpgradeBackup({ version = appVersion(), now = new Date(), libraryFile = DATA_FILE, userFile = USER_FILE, root = dataBackup.backupRoot(), keep = BACKUP_KEEP, file = defaultStateFile() } = {}) {
  if (!version) return { changed: false, from: '', to: '', snapshot: null };
  const last = readLastVersion(file);
  if (last === version) return { changed: false, from: last, to: version, snapshot: null };
  let snapshot = null;
  if (dataBackup.isValidLibrary(libraryFile)) {
    const from = last || '旧版本';
    snapshot = dataBackup.createSnapshot({
      libraryFile, userFile, root, keep, now,
      extra: { reason: 'upgrade', from: last || '', to: version, note: `版本升级强制备份：${from} → ${version}` }
    });
    if (snapshot) console.log(`[IceDay] 检测到版本变化（${from} → ${version}），已强制备份数据：${snapshot}`);
    else console.warn(`[IceDay] 版本升级强制备份失败（${from} → ${version}）`);
  }
  try { writeLastVersion(version, last, file); }
  catch (e) { console.warn('[IceDay] 写入版本记录失败：' + e.message); }
  return { changed: true, from: last, to: version, snapshot };
}

module.exports = { appVersion, defaultStateFile, readLastVersion, writeLastVersion, checkUpgradeBackup };
