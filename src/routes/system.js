/* IceDay 后端路由 · system.js
 * 系统基础接口：bootstrap、落盘、缩略图回填、阅读背景方案。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const {
  THUMBS_DIR,
  bootstrapPayload,
  fs,
  healStaleCover,
  idFrom,
  nowISO,
  publicSettings,
  sendJson,
  store,
  thumbPath
} = require('../api-shared');
const { cacheStats: thumbCacheStats, clearCache: clearThumbCache, thumbFresh, writeThumbMeta } = require('../thumbs');
const readerPages = require('../reader-pages');
const changelog = require('../changelog');
const { cancelToken, releaseToken } = require('../cancel');

module.exports = async function handleSystem(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();


  if (p === '/api/bootstrap' && method === 'GET') {
    return sendJson(res, 200, bootstrapPayload());
  }

  // 关于页「功能介绍」：直接读取项目自带的 CHANGELOG.md，不访问 GitHub，离线可用。
  if (p === '/api/about/features' && method === 'GET') {
    try { return sendJson(res, 200, changelog.readFeatures()); }
    catch (e) { return sendJson(res, 500, { error: '读取开发历史失败：' + (e.message || '文件不可用') }); }
  }

  // 前端点加载页「取消」时调用：标记该 token 对应的操作取消；耗时循环分片让出事件循环后即可感知。
  if (p === '/api/cancel' && method === 'POST') {
    const token = String(body.token || '');
    return sendJson(res, 200, { ok: !!token, canceled: cancelToken(token) });
  }

  // 关闭阅读器时调用：把节流中的进度立即落盘。
  if (p === '/api/flush' && method === 'POST') {
    const wasDirty = store._dirty;
    store.flushSave();
    return sendJson(res, 200, { flushed: !!wasDirty });
  }

  // 前端回填缩略图：/thumb 缺缓存时流式回退原图，前端用已解码的图在画布上缩到 176px 宽并导出 WebP 后传回。
  // 生成放在渲染进程（浏览器图像解码天然异步），主进程不再被 nativeImage 同步解码卡住。
  if (p === '/api/thumb' && method === 'POST') {
    const id = String(body.id || '');
    const c = store.comic(id);
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || !c) return sendJson(res, 404, { error: '作品不存在' });
    const m = /^data:image\/webp;base64,(.+)$/s.exec(String(body.webp || ''));
    if (!m) return sendJson(res, 400, { error: '只接受 webp dataURL' });
    let buf;
    try { buf = Buffer.from(m[1], 'base64'); } catch (_) { buf = null; }
    // 176px WebP 封面正常只有几 KB；超半 MB 或不是 RIFF/WEBP 魔数的一律拒绝。
    if (!buf || buf.length < 64 || buf.length > 512 * 1024 || buf.length < 12
      || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
      return sendJson(res, 400, { error: '图片数据无效' });
    }
    healStaleCover(c);
    const src = (c.cover && fs.existsSync(c.cover)) ? c.cover : '';
    if (!src) return sendJson(res, 200, { ok: true, skipped: true }); // 封面已不存在：不缓存旧图
    const fp = thumbPath(id);
    // 已有缓存只在仍对应当前封面时复用（幂等）；旧封面被删/替换后覆盖重写。
    if (!fs.existsSync(fp) || !thumbFresh(id, src)) {
      try {
        fs.mkdirSync(THUMBS_DIR, { recursive: true });
        const tmp = fp + '.tmp';
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, fp);
        writeThumbMeta(id, src);
      } catch (e) { return sendJson(res, 500, { error: '写入缩略图失败：' + e.message }); }
    }
    return sendJson(res, 200, { ok: true });
  }

  // 关于页「清理缓存」：只统计/清理两类可自动重建的缓存——封面缩略图（data/thumbs）与阅读页降采样（data/page-cache）。
  // 书库、收藏、书评、进度、原图、设置与凭据等用户数据一律不动；删除后浏览/阅读时按需重建。
  if (p === '/api/cache' && method === 'GET') {
    const t = thumbCacheStats();
    const g = readerPages.cacheStats();
    const thumbs = { count: t.count, bytes: t.bytes };
    const pages = { count: g.count, bytes: g.bytes };
    return sendJson(res, 200, { thumbs, pages, totalBytes: thumbs.bytes + pages.bytes });
  }
  if (p === '/api/cache/clear' && method === 'POST') {
    const before = thumbCacheStats().bytes + readerPages.cacheStats().bytes;
    const thumbsRemoved = clearThumbCache();
    const pagesRemoved = readerPages.clearCache();
    const after = thumbCacheStats().bytes + readerPages.cacheStats().bytes;
    return sendJson(res, 200, {
      ok: true,
      removed: thumbsRemoved + pagesRemoved,
      thumbsRemoved,
      pagesRemoved,
      freed: Math.max(0, before - after)
    });
  }

  if (p === '/api/reader-themes' && method === 'GET') {
    return sendJson(res, 200, { themes: store.data.readerThemes });
  }
  if (p === '/api/reader-themes' && method === 'POST') {
    const name = String(body.name || '').trim();
    const color = String(body.color || '').trim();
    if (!name) return sendJson(res, 400, { error: '方案名称不能为空' });
    if (!/^#[0-9a-f]{6}$/i.test(color)) return sendJson(res, 400, { error: '颜色格式不正确' });
    let t = store.data.readerThemes.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (t) t.color = color;
    else {
      t = { id: idFrom('reader-theme:' + name + ':' + nowISO() + Math.random()), name, color, createdAt: nowISO() };
      store.data.readerThemes.push(t);
    }
    store.save();
    return sendJson(res, 200, { themes: store.data.readerThemes, theme: t });
  }
  if (p === '/api/reader-themes' && method === 'DELETE') {
    const id = String(u.searchParams.get('id') || '');
    const before = store.data.readerThemes.length;
    store.data.readerThemes = store.data.readerThemes.filter(x => x.id !== id);
    if (store.settings.readerThemeId === id) store.settings.readerThemeId = '';
    if (store.data.readerThemes.length !== before) store.save();
    return sendJson(res, 200, { themes: store.data.readerThemes });
  }
  if (p === '/api/reader-themes/apply' && method === 'POST') {
    const t = store.data.readerThemes.find(x => x.id === String(body.id || ''));
    if (!t) return sendJson(res, 404, { error: '方案不存在' });
    Object.assign(store.settings, { readerBg: t.color, readerBgEnabled: true, readerThemeId: t.id });
    store.save();
    return sendJson(res, 200, { settings: publicSettings(), themes: store.data.readerThemes });
  }
  return false;
};
