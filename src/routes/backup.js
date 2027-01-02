/* IceDay 后端路由 · backup.js
 * 数据备份：查看备份状态与最近快照、手动立即备份、打开备份目录。
 * 升级强制备份由 src/upgrade-backup.js 在 Store 启动时执行，本路由只负责设置页展示与手动操作。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const dataBackup = require('../data-backup');
const { DATA_FILE, USER_FILE } = require('../store/shared');
const store = require('../store');
const { sendJson } = require('../util');

function snapshotInfo(s) {
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(path.join(s.dir, 'meta.json'), 'utf8')) || {}; } catch (_) {}
  let bytes = 0;
  for (const name of ['library.json', 'user.json']) {
    try { bytes += fs.statSync(path.join(s.dir, name)).size; } catch (_) {}
  }
  return {
    name: s.name,
    createdAt: meta.createdAt || '',
    reason: meta.reason || 'daily',
    from: meta.from || '',
    to: meta.to || '',
    note: meta.note || '',
    bytes,
    protected: meta.reason === 'upgrade'
  };
}

function backupStatus() {
  const root = dataBackup.backupRoot();
  const snapshots = dataBackup.listSnapshots(root).map(snapshotInfo);
  return {
    dir: root,
    keep: dataBackup.DEFAULT_KEEP,
    enabled: store.settings.autoBackup !== false,
    envOverride: !!String(process.env.ICEDAY_BACKUP_DIR || '').trim(),
    count: snapshots.length,
    latest: snapshots[0] || null,
    snapshots: snapshots.slice(0, 12)
  };
}

module.exports = async function handleBackup(req, res, u, body) {
  const p = u.pathname;
  const method = req.method.toUpperCase();

  /** 设置页「数据备份」卡片：备份目录、最近快照、自动备份开关状态。 */
  if (p === '/api/backup' && method === 'GET') {
    return sendJson(res, 200, backupStatus());
  }

  /** 立即备份一份当前数据（包含最新内存数据；不受每日自动备份开关限制）。 */
  if (p === '/api/backup/run' && method === 'POST') {
    try {
      store.flushSave();
      const dir = dataBackup.createSnapshot({
        libraryFile: DATA_FILE,
        userFile: USER_FILE,
        root: dataBackup.backupRoot(),
        keep: dataBackup.DEFAULT_KEEP,
        extra: { reason: 'manual', note: '手动立即备份' }
      });
      if (!dir) return sendJson(res, 400, { error: '当前没有可备份的作品库，或写入备份目录失败' });
      return sendJson(res, 200, { ok: true, name: path.basename(dir), dir, status: backupStatus() });
    } catch (e) {
      return sendJson(res, 400, { error: '备份失败：' + (e.message || '') });
    }
  }

  /** 打开备份目录（仅桌面客户端可用，与导出目录行为一致）。 */
  if (p === '/api/backup/open' && method === 'POST') {
    try {
      const el = process.versions.electron ? require('electron') : null;
      if (!el || !el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件夹' });
      const root = dataBackup.backupRoot();
      fs.mkdirSync(root, { recursive: true });
      await el.shell.openPath(root);
      return sendJson(res, 200, { ok: true, dir: root });
    } catch (e) {
      return sendJson(res, 400, { error: '打开备份目录失败：' + (e.message || '') });
    }
  }

  return false;
};
