/* IceDay 后端路由 · forward.js
 * 转发压缩包：列表、创建、查看内容、删除、定位。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const forward = require('../forward');
const fs = require('fs');
const path = require('path');
const { sendJson } = require('../util');
const store = require('../store');

module.exports = async function handleForward(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();


  /* ---------- 转发压缩包：选中作品打成带密码 zip，伪装成 .png ---------- */
  if (p === '/api/forward/list' && method === 'GET') {
    return sendJson(res, 200, { items: forward.listForwards() });
  }
  if (p === '/api/forward/create' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    if (!ids.length) return sendJson(res, 400, { error: '请先选择要压缩的作品' });
    const comics = ids.map(id => store.comic(id)).filter(Boolean);
    if (!comics.length) return sendJson(res, 400, { error: '选中的作品不存在' });
    // 密码用设置里的默认值；留空则不加密。
    const password = String(store.settings.zipPass || '');
    try {
      const entry = await forward.createForward(comics, password);
      return sendJson(res, 200, { ok: true, entry });
    } catch (e) { return sendJson(res, 500, { error: '压缩失败：' + (e.message || '') }); }
  }
  if (p === '/api/forward/contents' && method === 'POST') {
    const id = String(body.id || '');
    const password = String(body.password || store.settings.zipPass || '');
    try {
      const r = await forward.listForwardContents(id, password);
      return sendJson(res, 200, { ok: true, entry: r.entry, files: r.files });
    } catch (e) { return sendJson(res, 400, { error: e.message }); }
  }
  if (p === '/api/forward/delete' && method === 'POST') {
    const id = String(body.id || '');
    if (!/^[A-Za-z0-9._-]+$/.test(id)) return sendJson(res, 400, { error: '转发包 id 无效' });
    const ok = forward.deleteForward(id);
    return sendJson(res, 200, { ok });
  }
  if (p === '/api/forward/reveal' && method === 'POST') {
    const id = String(body.id || '');
    const item = forward.listForwards().find(x => x.id === id);
    if (!item) return sendJson(res, 404, { error: '转发包不存在' });
    const fp = path.join(forward.FORWARD_DIR, item.name);
    if (!fs.existsSync(fp)) return sendJson(res, 404, { error: '压缩包文件已丢失' });
    try {
      const el = process.versions.electron ? require('electron') : null;
      if (!el || !el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件夹' });
      await el.shell.showItemInFolder(fp);
      return sendJson(res, 200, { ok: true, path: fp });
    } catch (e) { return sendJson(res, 400, { error: '打开文件夹失败：' + (e.message || '') }); }
  }
  return false;
};
