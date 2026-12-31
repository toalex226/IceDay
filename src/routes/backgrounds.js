/* IceDay 后端路由 · backgrounds.js
 * 背景图片与历史背景：上传/读取/删除、历史列表/文件/范围/清理。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const { BG_AREAS, BG_ID_RE, BG_MIME_EXT, bgAreaName, bgExtOk, bgHistoryAdd, bgHistoryFile, bgHistoryFind, bgHistoryPayload, bgHistoryRead, bgHistoryRemove, bgImagePath, publicSettings, readRaw } = require('../services/backgrounds');
const { MIME, pickDialog } = require('../services/media');
const fs = require('fs');
const path = require('path');
const { sendJson } = require('../util');
const store = require('../store');

module.exports = async function handleBackgrounds(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();


  /* ---------- 分区背景图片：内容区 / 左侧导航，各自上传 / 读取 / 清除 ---------- */
  // 区域参数必须命中白名单（空值沿用旧行为按内容区处理）；已移除的顶部栏与乱填值一律拒绝，避免误改内容区。
  const badArea = value => { const a = String(value ?? ''); return !!a && !Object.hasOwn(BG_AREAS, a); };
  if (p === '/api/settings/bg-image' && method === 'POST') {
    if (badArea(u.searchParams.get('area'))) return sendJson(res, 400, { error: '未知的背景区域' });
    const area = bgAreaName(u.searchParams.get('area'));
    const cfg = BG_AREAS[area];
    let ext = '';
    let buf = null;
    let nameHint = '';
    if (rawBgUpload) {
      // 浏览器/Electron 渲染进程的原生文件选择：前端直接以二进制上传，不依赖系统对话框接口。
      const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      try { nameHint = decodeURIComponent(String(req.headers['x-file-name'] || '')); } catch (_) { nameHint = ''; }
      ext = path.extname(nameHint).toLowerCase();
      if (!ext) ext = path.extname(String(u.searchParams.get('ext') || '')).toLowerCase();
      if (!ext) ext = BG_MIME_EXT[ct] || '';
      if (!bgExtOk(ext)) return sendJson(res, 400, { error: '请选择 jpg / png / webp / gif / bmp / avif 图片' });
      try { buf = await readRaw(req, 20 * 1024 * 1024); }
      catch (e) {
        return sendJson(res, e.message === 'too-large' ? 413 : 400,
          { error: e.message === 'too-large' ? '图片超过 20MB，请换一张小一些的' : '读取上传图片失败：' + e.message });
      }
      if (!buf.length) return sendJson(res, 400, { error: '图片内容为空' });
    } else {
      // 兼容旧调用：没有二进制请求体时仍弹系统文件选择框。
      const picked = await pickDialog('image');
      if (picked.error) return sendJson(res, 400, { error: picked.error });
      if (picked.canceled || !picked.path) return sendJson(res, 200, { canceled: true });
      nameHint = path.basename(picked.path);
      ext = path.extname(picked.path).toLowerCase();
      if (!bgExtOk(ext)) {
        return sendJson(res, 400, { error: '请选择 jpg / png / webp / gif / bmp / avif 图片' });
      }
      let size = 0;
      try { size = fs.statSync(picked.path).size; } catch (_) { return sendJson(res, 400, { error: '无法读取该图片' }); }
      if (size > 20 * 1024 * 1024) return sendJson(res, 400, { error: '图片超过 20MB，请换一张小一些的' });
      try { buf = fs.readFileSync(picked.path); } catch (_) { return sendJson(res, 400, { error: '无法读取该图片' }); }
    }
    if (ext === '.jpeg' || ext === '.jfif') ext = '.jpg';
    // 图片内容复制进本地历史缓存，设置里只存 id：原文件删除/改名都不会影响已保存的背景。
    let item;
    try { item = bgHistoryAdd(buf, ext, nameHint || (cfg.file + ext)); }
    catch (e) { return sendJson(res, 500, { error: '保存背景图片失败：' + e.message }); }
    // 旧图不删：留在历史里随时可重新应用；换图不再覆盖上一张。
    store.settings[cfg.image] = item.id;
    store.settings[cfg.mode] = 'image';
    store.save();
    return sendJson(res, 200, { canceled: false, area, image: item.id, settings: publicSettings(), history: bgHistoryPayload() });
  }
  if (p === '/api/settings/bg-image' && method === 'GET') {
    if (badArea(u.searchParams.get('area'))) return sendJson(res, 400, { error: '未知的背景区域' });
    const fp = bgImagePath(u.searchParams.get('area'));
    if (!fp || !fs.existsSync(fp)) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    return fs.createReadStream(fp).pipe(res);
  }
  if (p === '/api/settings/bg-image' && method === 'DELETE') {
    if (badArea(u.searchParams.get('area'))) return sendJson(res, 400, { error: '未知的背景区域' });
    const area = bgAreaName(u.searchParams.get('area'));
    const cfg = BG_AREAS[area];
    // 只解除应用，不删缓存文件：历史记录保留，之后仍可重新应用。
    store.settings[cfg.image] = '';
    if (store.settings[cfg.mode] === 'image') store.settings[cfg.mode] = 'default';
    store.save();
    return sendJson(res, 200, { area, settings: publicSettings(), history: bgHistoryPayload() });
  }

  /* ---------- 历史背景缓存：查看 / 预览 / 应用 / 单条删除 / 按需清除 ---------- */
  if (p === '/api/settings/bg-history' && method === 'GET') {
    return sendJson(res, 200, bgHistoryPayload());
  }
  if (p === '/api/settings/bg-history/file' && method === 'GET') {
    const item = bgHistoryFind(u.searchParams.get('id'));
    const fp = item ? bgHistoryFile(item) : '';
    if (!fp || !fs.existsSync(fp)) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[item.ext] || 'application/octet-stream',
      'Content-Length': item.size,
      'Cache-Control': 'private, max-age=86400'
    });
    return fs.createReadStream(fp).pipe(res);
  }
  if (p === '/api/settings/bg-history/scope' && method === 'POST') {
    if (badArea(body.area)) return sendJson(res, 400, { error: '未知的背景区域' });
    const area = bgAreaName(body.area), cfg = BG_AREAS[area];
    const item = bgHistoryFind(body.id);
    const fp = item ? bgHistoryFile(item) : '';
    if (!item || !fp || !fs.existsSync(fp)) return sendJson(res, 404, { error: '这张历史背景已不存在，请刷新列表' });
    const on = !!body.on;
    if (on) {
      // 勾选即「替换」该区域的图，不是叠加使用；其它图在这个区域的勾选会随 usedBy 自动解除。
      store.settings[cfg.image] = item.id;
      store.settings[cfg.mode] = 'image';
    } else if (String(store.settings[cfg.image] || '') === item.id) {
      // 取消勾选只解除这张图；该区域若已经换成别的图，就不动它。
      store.settings[cfg.image] = '';
      if (store.settings[cfg.mode] === 'image') store.settings[cfg.mode] = 'default';
    }
    store.save();
    return sendJson(res, 200, { area, on, settings: publicSettings(), history: bgHistoryPayload() });
  }
  if (p === '/api/settings/bg-history' && method === 'DELETE') {
    const all = u.searchParams.get('all') === '1';
    const unused = u.searchParams.get('unused') === '1';
    const id = String(u.searchParams.get('id') || '');
    let ids = [];
    if (all) ids = bgHistoryRead().items.map(x => x.id);
    else if (unused) {
      const used = new Set();
      for (const cfg of Object.values(BG_AREAS)) {
        const v = String(store.settings[cfg.image] || '');
        if (v) used.add(v);
      }
      ids = bgHistoryRead().items.filter(x => !used.has(x.id)).map(x => x.id);
    } else {
      if (!BG_ID_RE.test(id)) return sendJson(res, 400, { error: '历史记录编号无效' });
      ids = [id];
    }
    const out = bgHistoryRemove(ids);
    return sendJson(res, 200, Object.assign({ ok: true }, out, { settings: publicSettings(), history: bgHistoryPayload() }));
  }
  return false;
};
