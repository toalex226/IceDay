/* IceDay 后端 · app-paths.js（叶子模块）
 * 程序目录保护：软件安装目录内的程序/缓存目录绝不是漫画；duplicates/、delete/、failed/ 里才是真作品。
 */
'use strict';
const path = require('path');
const { APP_ROOT, isAppDir, isUnder } = require('./util');
const { FAILED_DIR } = require('./failed');

const DUP_DIR = path.join(APP_ROOT, 'duplicates');
const DEL_DIR = path.join(APP_ROOT, 'delete');

/** 软件安装目录内的程序/缓存目录绝不是漫画；duplicates/ 与 delete/ 里才是真作品。 */
/** 软件安装目录内的程序/缓存目录绝不是漫画；duplicates/ 与 delete/ 里才是真作品。 */
function isReservedAppPath(p) {
  return isAppDir(p) && !isUnder(p, DUP_DIR) && !isUnder(p, DEL_DIR) && !isUnder(p, FAILED_DIR);
}

module.exports = { DUP_DIR, DEL_DIR, isReservedAppPath };
