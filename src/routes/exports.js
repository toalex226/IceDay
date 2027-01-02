/* IceDay 后端路由 · exports.js
 * 数据打包与本地文件产出：生成作品数据 / 用户数据 zip，列出 exports/ 产物，打开目录、定位与删除。
 * 由 src/api.js 按顺序调度；业务代码统一从 api-shared 取共享能力。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { sendJson } = require('../util');
const store = require('../store');
const wp = require('../works-package');

module.exports = async function handleExports(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();

  /** 顶栏「打包」：生成数据包到 exports/。 */
  if (p === '/api/package' && method === 'POST') {
    try {
      store.flushSave(); // 先把内存里最新数据落盘，再按最新内存生成包
      return sendJson(res, 200, wp.createPackage(store, body.type));
    } catch (e) {
      return sendJson(res, 400, { error: e.message || '打包失败' });
    }
  }

  /** 设置页「本地文件产出」：目录路径 + 产物列表。 */
  if (p === '/api/exports' && method === 'GET') {
    try {
      return sendJson(res, 200, wp.listExports());
    } catch (e) {
      return sendJson(res, 400, { error: '读取导出目录失败：' + (e.message || '') });
    }
  }

  /** 打开 exports/ 目录；带 name 时在文件夹中选中该文件（仅桌面客户端可用）。 */
  if (p === '/api/exports/open' && method === 'POST') {
    try {
      const el = process.versions.electron ? require('electron') : null;
      if (!el || !el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件夹' });
      fs.mkdirSync(wp.EXPORTS_DIR, { recursive: true });
      const name = String(body.name || '').trim();
      if (name) {
        const fp = wp.exportFile(name);
        if (!fp) return sendJson(res, 404, { error: '导出文件不存在' });
        if (el.shell.showItemInFolder) el.shell.showItemInFolder(fp);
        else await el.shell.openPath(path.dirname(fp));
        return sendJson(res, 200, { ok: true, path: fp });
      }
      await el.shell.openPath(wp.EXPORTS_DIR);
      return sendJson(res, 200, { ok: true, path: wp.EXPORTS_DIR });
    } catch (e) {
      return sendJson(res, 400, { error: '打开目录失败：' + (e.message || '') });
    }
  }

  /** 删除单个导出文件（只允许 exports/ 内的 zip；前端先二次确认）。 */
  if (p === '/api/exports/delete' && method === 'POST') {
    const fp = wp.exportFile(body.name);
    if (!fp) return sendJson(res, 404, { error: '导出文件不存在' });
    try {
      fs.unlinkSync(fp);
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendJson(res, 400, { error: '删除失败：' + (e.message || '') });
    }
  }

  return false;
};
