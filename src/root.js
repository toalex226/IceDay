'use strict';
/**
 * IceDay 动态应用根目录定位（叶子模块）：
 * 向上查找同时含 package.json 与 server.js 的目录，不写死 `..` / `../..` 层级；
 * 兼容任意本地源码目录、深层子模块与便携版 resources/app。
 */
const fs = require('fs');
const path = require('path');

function findAppRoot(startDir) {
  const override = String(process.env.ICEDAY_APP_ROOT || '').trim();
  if (override) {
    try {
      const resolved = path.resolve(override);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) return resolved;
    } catch (_) {}
  }
  let cur = path.resolve(startDir || __dirname);
  while (true) {
    if (fs.existsSync(path.join(cur, 'package.json')) && fs.existsSync(path.join(cur, 'server.js'))) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.resolve(startDir || __dirname, '..');
}

/** 便携版外层安装目录检测（.../resources/app 且外层存在 IceDay.exe 时返回外层目录，否则等于 APP_ROOT）。 */
function detectInstallRoot(appRoot) {
  try {
    if (path.basename(appRoot).toLowerCase() === 'app') {
      const resDir = path.dirname(appRoot);
      if (path.basename(resDir).toLowerCase() === 'resources') {
        const outer = path.dirname(resDir);
        if (fs.existsSync(path.join(outer, 'IceDay.exe')) || fs.existsSync(path.join(outer, 'electron.exe'))) {
          return outer;
        }
      }
    }
  } catch (_) {}
  return appRoot;
}

const APP_ROOT = findAppRoot(__dirname);
const INSTALL_ROOT = detectInstallRoot(APP_ROOT);

module.exports = { findAppRoot, detectInstallRoot, APP_ROOT, INSTALL_ROOT };
