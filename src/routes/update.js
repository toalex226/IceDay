/* IceDay 后端路由 · update.js
 * 关于页「版本更新」的 HTTP 适配：
 *   GET  /api/update/integrity        检查更新时自动校验本地程序文件是否与 GitHub 官方同版本一致
 *   POST /api/update/download         启动下载最新（或指定 tag）Windows 便携版并自动校验，body { tag? }
 *   GET  /api/update/download/status  查询当前下载任务进度/结果（单进程单任务）
 *   POST /api/update/open             在文件管理器中定位已下载并通过校验的安装包
 * 具体实现在 src/update-download.js，本文件只做 HTTP 适配。
 */
'use strict';

const path = require('path');
const { downloadPortableUpdate } = require('../update-download');
const { checkLocalIntegrity } = require('../local-integrity');
const { sendJson } = require('../util');

let updateJob = null;
let jobSeq = 0;

function jobView() {
  if (!updateJob) return null;
  const { id, phase, tag, name, received, total, result, error } = updateJob;
  return { id, phase, tag, name, received, total, percent: total ? Math.min(100, Math.floor((received * 100) / total)) : 0, result, error };
}

async function runUpdateJob(id, tag) {
  let r = null;
  try {
    r = await downloadPortableUpdate({
      tag,
      onProgress: p => {
        if (!updateJob || updateJob.id !== id) return;
        updateJob.phase = 'downloading';
        updateJob.received = Number(p.received) || 0;
        updateJob.total = Number(p.total) || updateJob.total;
      }
    });
  } catch (e) {
    r = { ok: false, reason: 'download', message: (e && e.message) || '下载失败' };
  }
  if (!updateJob || updateJob.id !== id) return;
  if (r && r.ok) {
    updateJob.phase = 'done';
    updateJob.tag = r.tag || updateJob.tag;
    updateJob.name = r.name || updateJob.name;
    updateJob.received = Number(r.size) || updateJob.received;
    updateJob.total = Number(r.size) || updateJob.total;
    updateJob.result = r;
  } else {
    updateJob.phase = 'error';
    updateJob.error = (r && r.message) || '下载失败';
    updateJob.name = (r && r.name) || updateJob.name;
    updateJob.result = r || null;
  }
}

module.exports = async function handleUpdate(req, res, u, body) {
  const p = u.pathname;
  const method = req.method.toUpperCase();

  if (p === '/api/update/integrity' && method === 'GET') {
    let r = null;
    try { r = await checkLocalIntegrity(); }
    catch (e) { r = { ok: false, reason: 'internal', message: (e && e.message) || '本地文件校验失败' }; }
    return sendJson(res, 200, r);
  }

  if (p === '/api/update/download/status' && method === 'GET') {
    return sendJson(res, 200, { job: jobView() });
  }

  if (p === '/api/update/download' && method === 'POST') {
    const active = updateJob && (updateJob.phase === 'resolving' || updateJob.phase === 'downloading');
    if (active) return sendJson(res, 200, { started: false, job: jobView() });
    const tag = String((body && body.tag) || '').trim();
    const id = ++jobSeq;
    updateJob = { id, phase: 'resolving', tag, name: '', received: 0, total: 0, result: null, error: '' };
    runUpdateJob(id, tag);
    return sendJson(res, 200, { started: true, job: jobView() });
  }

  if (p === '/api/update/open' && method === 'POST') {
    const fp = updateJob && updateJob.result && updateJob.result.ok ? updateJob.result.filePath : '';
    if (!fp) return sendJson(res, 400, { error: '还没有已下载并通过校验的安装包' });
    try {
      const el = process.versions.electron ? require('electron') : null;
      if (!el || !el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件夹' });
      if (el.shell.showItemInFolder) el.shell.showItemInFolder(fp);
      else await el.shell.openPath(path.dirname(fp));
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendJson(res, 400, { error: '打开文件夹失败：' + ((e && e.message) || '') });
    }
  }
};
