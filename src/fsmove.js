'use strict';

/**
 * 文件夹搬运公共实现：重名落点、同步搬运、异步搬运。
 * 归档 / 失败库 / 回收站 / 书库整体移动 / 重复检视库都从这里引用，
 * 不在业务模块里再复制一份搬运逻辑，避免只改到其中一个入口。
 */
const fs = require('fs');

/** 目标已存在时追加 " (2)"、" (3)"…，避免覆盖已有文件夹。 */
function uniqueDest(base) {
  let dest = base, i = 2;
  while (fs.existsSync(dest)) { dest = base + ' (' + i + ')'; i++; }
  return dest;
}

/** 同步搬运：同盘 rename；跨盘或权限受限时退回「复制成功后再删源」，保证不丢数据。 */
function moveFolderSync(src, dest) {
  try { fs.renameSync(src, dest); }
  catch (e) {
    if (!['EXDEV', 'EPERM', 'EACCES'].includes(e.code)) throw e;
    fs.cpSync(src, dest, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

/**
 * 异步搬运：HTTP 服务跑在 Electron 主进程，同步复制大文件夹会冻结窗口；
 * 异步版走 libuv 线程池，复制失败时清掉半成品目标目录，不留残留。
 */
async function moveFolderAsync(src, dest) {
  try {
    await fs.promises.rename(src, dest);
  } catch (e) {
    if (!['EXDEV', 'EPERM', 'EACCES'].includes(e.code)) throw e;
    try {
      await fs.promises.cp(src, dest, { recursive: true, force: true });
    } catch (err) {
      try { await fs.promises.rm(dest, { recursive: true, force: true }); } catch (_) {}
      throw err;
    }
    await fs.promises.rm(src, { recursive: true, force: true });
  }
}

module.exports = { uniqueDest, moveFolderSync, moveFolderAsync };
