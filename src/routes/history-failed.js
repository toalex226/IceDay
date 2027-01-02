/* IceDay 后端路由 · history-failed.js
 * 阅读历史与抓取失败库：列表、状态、还原、定位失败名单。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const { FAILED_LIST_FILE, failedStatus, listFailed, restoreFailed, writeFailureList } = require('../failed');
const { HISTORY_PAGE_SIZE, clampHistoryPages, publicComic } = require('../services/read-models');
const path = require('path');
const { sendJson } = require('../util');
const store = require('../store');
const { visibleComics } = require('../services/bundles-service');

module.exports = async function handleHistoryFailed(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();

  /* ---------- 阅读历史：最近读过的作品，按最后阅读时间倒序 ---------- */
  if (p === '/api/history' && method === 'GET') {
    // 历史只做内存过滤 + publicComic（不扫目录、不取 pageUrls），最多 3 页（192 本）不影响启动或翻页速度。
    const pages = clampHistoryPages(store.settings.historyPages);
    const limit = pages * HISTORY_PAGE_SIZE;
    const items = visibleComics()
      // 失联作品打不开（文件夹已进回收站）；合集成员/失败件/重复件已由 visibleComics() 统一排除。
      .filter(c => c.lastRead && !c.lost)
      .sort((a, b) => String(b.lastRead).localeCompare(String(a.lastRead)))
      .slice(0, limit)
      .map(c => publicComic(c));
    return sendJson(res, 200, { total: items.length, items, limit, pages });
  }

  /* ---------- 批量抓取失败件 ---------- */
  if (p === '/api/failed/list' && method === 'GET') return sendJson(res, 200, listFailed());
  if (p === '/api/failed/status' && method === 'GET') return sendJson(res, 200, failedStatus());
  if (p === '/api/failed/restore' && method === 'POST') return sendJson(res, 200, restoreFailed(body.ids, { dismiss: true }));
  if (p === '/api/failed/open' && method === 'POST') {
    try {
      const el = process.versions.electron ? require('electron') : null;
      if (!el || !el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件' });
      const file = writeFailureList();
      if (el.shell.showItemInFolder) el.shell.showItemInFolder(file);
      else await el.shell.openPath(path.dirname(file));
      return sendJson(res, 200, { ok: true, path: path.dirname(file), listFile: FAILED_LIST_FILE });
    } catch (e) { return sendJson(res, 400, { error: '打开名单位置失败：' + (e.message || '') }); }
  }
  if (p === '/api/failed/open-list' && method === 'POST') {
    try {
      const el = process.versions.electron ? require('electron') : null;
      if (!el || !el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件' });
      const file = writeFailureList();
      await el.shell.openPath(file);
      return sendJson(res, 200, { ok: true, path: file });
    } catch (e) { return sendJson(res, 400, { error: '打开失败名单失败：' + (e.message || '') }); }
  }
  return false;
};
