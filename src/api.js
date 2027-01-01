/* IceDay 后端 · API 入口
 * 负责读取请求体并按顺序调度各业务路由；具体实现见 services/* 与 routes/*.js。
 * 说明：`handle()` 仍是所有 /api/* 请求的唯一入口，媒体与缩略图服务由 services/media 提供。
 */
'use strict';

const { readBody, sendJson } = require('./util');
const { serveMedia, serveThumb } = require('./services/media');
const { applyFetched, canAdoptFetchedCode } = require('./services/import-edit');
const { renameComicFolderToTitle, renameComicFolderForFetched } = require('./comic-rename');
const { displayTitleOf } = require('./display-title');
const { testJmLogin, fetchOnline } = require('./metadata');

// 顺序与拆分前 handle() 内的 if 链一致，避免同名路径的匹配优先级发生变化。
const sections = [
  require('./routes/plugins'),
  require('./routes/system'),
  require('./routes/comics'),
  require('./routes/comics-actions'),
  require('./routes/comic-actions'),
  require('./routes/library'),
  require('./routes/history-failed'),
  require('./routes/library-nav'),
  require('./routes/exports'),
  require('./routes/forward'),
  require('./routes/library-ops'),
  require('./routes/tags'),
  require('./routes/settings'), require('./routes/backup'), require('./routes/update'),
  require('./routes/backgrounds'),
  require('./routes/year-report'),
  require('./routes/stats'),
  require('./routes/integrations')
];

async function handle(req, res, u) {
  const p = u.pathname;
  const method = req.method.toUpperCase();
  // 背景图片上传走原始二进制请求体（不受 JSON 8MB 限制，也不做 JSON.parse）；
  // 其余接口保持原来的 JSON 解析。
  const rawBgUpload = p === '/api/settings/bg-image' && method === 'POST'
    && /^(image\/|application\/octet-stream)/i.test(String(req.headers['content-type'] || ''));
  const body = (method === 'POST' || method === 'PATCH' || method === 'PUT') && !rawBgUpload ? await readBody(req) : {};

  for (const section of sections) {
    const handled = await section(req, res, u, body, rawBgUpload);
    if (handled || res.headersSent) return; // 路由已写出响应（包含流式响应）或插件已接管
  }
  return sendJson(res, 404, { error: '未找到接口：' + p });
}

module.exports = {
  handle,
  serveMedia,
  serveThumb,
  // 插件通过这里复用主程序共用的底层能力，避免复制文件夹改名/元数据写回逻辑。
  helpers: {
    applyFetched,
    canAdoptFetchedCode,
    renameComicFolderToTitle,
    renameComicFolderForFetched,
    displayTitleOf,
    testJmLogin,
    fetchOnline
  }
};
