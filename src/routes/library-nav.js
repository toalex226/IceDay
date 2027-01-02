/* IceDay 后端路由 · library-nav.js
 * 左侧书库导航：排序、显示名、层级、属性、定位，以及定位作品目录。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const { collectPages } = require('../scanner');
const { folderEntry, folderStats, inFolder } = require('../services/read-models');
const { visibleComics } = require('../services/bundles-service');
const fs = require('fs'), path = require('path');
const { isUnder, normalizePath, sendJson } = require('../util');
const store = require('../store');
const { isCanceled, releaseToken } = require('../cancel');
const { readableDirOf, localPathOf } = require('../recycle-path');
const { isReservedAppPath } = require('../app-paths');

module.exports = async function handleLibraryNav(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();


  /** 左侧导航拖拽：重排顺序 + 改变层级（1 一级 / 2 本地库下二级）。 */
  if (p === '/api/library/reorder' && method === 'POST') {
    let ok;
    if (Array.isArray(body.items)) {
      ok = store.setFolderTree(body.items.map(x => ({ path: x && x.path, level: x && x.level })));
    } else {
      ok = store.reorderFolders(Array.isArray(body.paths) ? body.paths.map(String) : []);
    }
    if (!ok) return sendJson(res, 400, { error: '书库顺序无效（与当前书库不一致），请刷新后重试' });
    return sendJson(res, 200, { ok: true,
      folders: store.folders.map(f => f.path),
      tree: store.folders.map(f => ({ path: f.path, level: f.level || 2 })) });
  }

  /** 只改导航显示名，不触碰磁盘文件夹真实名称。 */
  if (p === '/api/library/rename' && method === 'POST') {
    const root = normalizePath(body.path);
    if (!folderEntry(root)) return sendJson(res, 404, { error: '书库不存在' });
    try {
      const f = store.renameFolderDisplay(root, body.name);
      return sendJson(res, 200, { ok: true, path: f.path, name: f.name });
    } catch (e) { return sendJson(res, 400, { error: e.message || '重命名失败' }); }
  }

  /** 右键菜单：提升为一级 / 收回二级。 */
  if (p === '/api/library/level' && method === 'POST') {
    const root = normalizePath(body.path);
    if (!folderEntry(root)) return sendJson(res, 404, { error: '书库不存在' });
    try {
      const f = store.setFolderLevel(root, body.level);
      return sendJson(res, 200, { ok: true, path: f.path, level: f.level || 2 });
    } catch (e) { return sendJson(res, 400, { error: e.message || '层级调整失败' }); }
  }

  /** 右键菜单：书库属性（占用空间、真实文件夹名、作品数、当前层级）。 */
  if (p === '/api/library/info' && method === 'POST') {
    const root = normalizePath(body.path);
    const f = folderEntry(root);
    if (!f) return sendJson(res, 404, { error: '书库不存在' });
    const exists = fs.existsSync(root);
    const token = String(body.cancelToken || '');
    const stats = exists ? await folderStats(root, () => isCanceled(token)) : { bytes: 0, files: 0, dirs: 0, truncated: false, canceled: false, error: '' };
    return sendJson(res, 200, {
      path: root,
      name: f.name || path.basename(root),
      realName: path.basename(root),
      level: f.level || 2,
      isDuplicates: !!f.isDuplicates,
      exists,
      comics: (f.isDuplicates ? store.comics : visibleComics()).filter(c => !c.lost && inFolder(c, root)).length,
      ...stats
    });
    releaseToken(token);
  }

  /** 右键菜单：在系统文件管理器中定位书库文件夹。 */
  if (p === '/api/library/reveal' && method === 'POST') {
    const root = normalizePath(body.path);
    if (!folderEntry(root)) return sendJson(res, 404, { error: '书库不存在' });
    try {
      const el = process.versions.electron ? require('electron') : null;
      if (!el || !el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件夹' });
      await el.shell.showItemInFolder(root);
      return sendJson(res, 200, { ok: true, path: root });
    } catch (e) { return sendJson(res, 400, { error: '打开文件夹失败：' + (e.message || '') }); }
  }

  /** 详情页：在系统文件管理器中定位某部作品的本地文件夹。 */
  if (p === '/api/comics/reveal' && method === 'POST') {
    const c = store.comic(String(body.id || ''));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    // 回收站里文件夹仍在的条目定位到 delete/ 里的实际位置；只有真失联才报失联。
    if (!readableDirOf(c)) return sendJson(res, 400, { error: '该作品本地文件夹已失联' });
    const target = normalizePath(localPathOf(c));
    if (isReservedAppPath(target)) return sendJson(res, 400, { error: '不能打开软件程序目录' });
    if (!fs.existsSync(target)) return sendJson(res, 404, { error: '本地文件夹不存在' });
    try {
      const el = process.versions.electron ? require('electron') : null;
      if (!el || !el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件夹' });
      await el.shell.showItemInFolder(target);
      return sendJson(res, 200, { ok: true, path: target });
    } catch (e) { return sendJson(res, 400, { error: '打开文件夹失败：' + (e.message || '') }); }
  }
  /** 阅读器右键菜单：在系统文件管理器中定位某一页图片文件。
   *  只按作品 id + 页下标在后端重新解析，不接受客户端传任意路径；目标必须落在作品目录内。 */
  if (p === '/api/comics/reveal-page' && method === 'POST') {
    const c = store.comic(String(body.id || ''));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    if (!readableDirOf(c)) return sendJson(res, 400, { error: '该作品本地文件夹已失联' });
    const dir = normalizePath(readableDirOf(c));
    if (isReservedAppPath(dir)) return sendJson(res, 400, { error: '不能打开软件程序目录' });
    const rawPage = String(body.page ?? '').trim();
    if (!/^\d+$/.test(rawPage)) return sendJson(res, 400, { error: '页码无效' });
    const page = Number(rawPage);
    const pages = collectPages(dir).pages || [];
    if (page >= pages.length) return sendJson(res, 404, { error: '该页不存在' });
    const target = normalizePath(pages[page]);
    if (!isUnder(target, dir)) return sendJson(res, 400, { error: '该页不在作品目录内' });
    if (!fs.existsSync(target)) return sendJson(res, 404, { error: '本地图片文件不存在' });
    try {
      const el = process.versions.electron ? require('electron') : null;
      if (!el || !el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件位置' });
      await el.shell.showItemInFolder(target);
      return sendJson(res, 200, { ok: true, path: target });
    } catch (e) { return sendJson(res, 400, { error: '打开该页本地路径失败：' + (e.message || '') }); }
  }
  return false;
};
