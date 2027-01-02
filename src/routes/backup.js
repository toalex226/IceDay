/* IceDay 后端路由 · backup.js
 * 数据备份：备份状态与最近快照、手动立即备份、打开备份目录、备份列表与一键还原。
 * 业务实现在 src/backup-restore.js（总览与还原）与 src/tag-backup.js（删除标签前备份），
 * 升级强制备份由 src/upgrade-backup.js 在 Store 启动时执行；本文件只做 HTTP 适配。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const dataBackup = require('../data-backup');
const { DATA_FILE, USER_FILE } = require('../store/shared');
const store = require('../store');
const { backupStatus, restorableList, restoreBackup } = require('../backup-restore');
const { sendJson } = require('../util');

module.exports = async function handleBackup(req, res, u, body) {
  const p = u.pathname;
  const method = req.method.toUpperCase();

  /** 设置页「数据备份」卡片：备份目录、最近快照、自动备份开关状态。 */
  if (p === '/api/backup' && method === 'GET') {
    return sendJson(res, 200, backupStatus());
  }

  /** 备份还原列表：常规备份（每日/手动/升级/还原前）+ 删除标签前备份。 */
  if (p === '/api/backup/restore' && method === 'GET') {
    return sendJson(res, 200, restorableList());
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

  /** 还原选中备份：先自动备份当前数据，再写回并重载内存数据。 */
  if (p === '/api/backup/restore' && method === 'POST') {
    try {
      const r = restoreBackup({ kind: body && body.kind, name: body && body.name });
      return sendJson(res, 200, { ...r, status: backupStatus() });
    } catch (e) {
      return sendJson(res, 400, { error: (e && e.message) || '还原失败' });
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
