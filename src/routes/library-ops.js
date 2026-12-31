/* IceDay 后端路由 · library-ops.js
 * 书库整体操作：移动目录、移除书库、移除缺失书库、移出失联记录。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const { folderEntry } = require('../services/read-models');
const fs = require('fs');
const { isAppDir, isUnder, normalizePath, sendJson } = require('../util');
const path = require('path');
const store = require('../store');
const { uniqueDest, moveFolderSync } = require('../fsmove');

module.exports = async function handleLibraryOps(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();


  /** 右键菜单：把书库文件夹整体移动到其他位置，并同步所有作品路径。 */
  if (p === '/api/library/move' && method === 'POST') {
    const src = normalizePath(body.path);
    const parent = normalizePath(body.parent);
    const f = folderEntry(src);
    if (!f) return sendJson(res, 404, { error: '书库不存在' });
    if (f.isDuplicates) return sendJson(res, 400, { error: '重复检视库由程序管理，不能整体移动' });
    if (!parent || !fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) {
      return sendJson(res, 400, { error: '目标文件夹不存在' });
    }
    if (isUnder(parent, src)) return sendJson(res, 400, { error: '不能移动到书库自身内部' });
    if (isAppDir(parent)) return sendJson(res, 400, { error: '不能移动到程序目录内' });
    if (!fs.existsSync(src)) return sendJson(res, 400, { error: '原书库文件夹已不存在' });
    const dest = uniqueDest(path.join(parent, path.basename(src)));
    if (dest.toLowerCase() === src.toLowerCase()) return sendJson(res, 200, { ok: true, path: src, moved: 0 });
    try {
      moveFolderSync(src, dest);
      try {
        const r = store.relocateFolder(src, dest);
        return sendJson(res, 200, { ok: true, path: dest, moved: r.comics });
      } catch (e) {
        // 数据更新失败时把文件夹搬回去，避免只剩一半状态
        try { moveFolderSync(dest, src); } catch (_) { /* 尽力回滚 */ }
        throw e;
      }
    } catch (e) { return sendJson(res, 400, { error: '移动失败：' + (e.message || '') }); }
  }

  /** 启用 / 停用书库：只在显示层屏蔽，作品记录、标签、评分一概不动，可随时恢复。 */
  if (p === '/api/library/enabled' && method === 'POST') {
    const root = normalizePath(body.path);
    const f = folderEntry(root);
    if (!f) return sendJson(res, 404, { error: '书库不存在' });
    if (f.isDuplicates || f.isFailed) return sendJson(res, 400, { error: '该库由程序管理，不能停用' });
    const enabled = body.enabled !== false;
    try {
      const updated = store.setFolderEnabled(root, enabled);
      return sendJson(res, 200, { path: updated.path, enabled: store.isFolderEnabled(updated) });
    } catch (e) { return sendJson(res, 400, { error: e.message || '操作失败' }); }
  }

  if (p === '/api/library/remove' && method === 'POST') {
    const root = normalizePath(body.path);
    const before = store.comics.length;
    store.data.comics = store.comics.filter(c => !(c.folderRoot || '').toLowerCase().startsWith(root.toLowerCase()));
    store.data.folders = store.folders.filter(f => f.path.toLowerCase() !== root.toLowerCase());
    store.save();
    return sendJson(res, 200, { removed: before - store.comics.length });
  }

  /** 书库文件夹已从磁盘消失时，允许一键移除这些书库及其记录（不碰磁盘）。 */
  if (p === '/api/library/remove-missing' && method === 'POST') {
    const missing = store.folders.filter(f => !fs.existsSync(f.path));
    if (!missing.length) return sendJson(res, 200, { removed: 0, folders: [] });
    const paths = missing.map(f => f.path.toLowerCase());
    const before = store.comics.length;
    store.data.comics = store.comics.filter(c => !paths.some(r => (c.folderRoot || '').toLowerCase().startsWith(r)));
    store.data.folders = store.folders.filter(f => !paths.includes(f.path.toLowerCase()));
    store.save();
    return sendJson(res, 200, { removed: before - store.comics.length, folders: missing.map(f => f.path) });
  }

  /** 失联作品（本地文件夹已不存在）直接移除记录，不尝试移入回收站。 */
  if (p === '/api/comics/purge-lost' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const set = new Set(ids);
    // all=true 时清理全部失联记录（用于设置页一键清理）；否则只清理传入的 id。
    // 只处理「文件夹从书库消失」的失联记录；有 recycledPath 的是真回收站条目，由回收站自己清空。
    const targets = store.comics.filter(c => c.lost && !c.recycledPath && (body.all === true || set.has(c.id))).map(c => c.id);
    return sendJson(res, 200, { removed: store.removeComics(targets) });
  }
  return false;
};
