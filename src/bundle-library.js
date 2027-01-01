'use strict';
/**
 * 作品/合集所属书库判定的唯一实现。
 *
 * 书库归属（inFolder、停用书库屏蔽等）统一走这里，不在业务模块各自比较 folderRoot/path：
 *  - 普通作品：自身 folderRoot（没有则取 path 的父目录）与 path；
 *  - 合集是虚拟记录（没有自己的目录，createBundle / 自动合集都不写 folderRoot）：
 *    归属跟随成员所在目录（任一成员在某书库即算在），成员全部缺失时才退回自身遗留的
 *    folderRoot / autoBundleSource——否则合集只会在「合集」标签里出现，进不了本地书库。
 * 本模块不依赖 store / bundles-service，可被 store 与 read-models 同时引用而不产生循环依赖。
 */
const path = require('path');

/** 目录键：小写、统一斜杠、去结尾分隔符（Windows 大小写不敏感，/ 与 \ 等价）。 */
function dirKey(p) {
  return String(p || '').trim().toLowerCase().replace(/[\\/]+/g, '/').replace(/\/+$/, '');
}

/** 路径/目录是否落在某书库根下（含根本身）。 */
function pathInRoot(p, root) {
  const x = dirKey(p), r = dirKey(root);
  return !!x && !!r && (x === r || x.startsWith(r + '/'));
}

/**
 * 作品所属书库的目录线索：
 * 普通作品 = 自身 folderRoot/path；合集 = 各成员同口径目录（跳过缺失与嵌套合集），
 * 成员全缺失时退回合集自身的 folderRoot / autoBundleSource。
 * @returns {string[]} 用于 pathInRoot 比对的目录/路径列表
 */
function libraryDirsOf(store, comic) {
  const dirs = [];
  if (!comic) return dirs;
  const add = v => { const s = String(v || '').trim(); if (s) dirs.push(s); };
  const addOwn = c => {
    add(c.folderRoot || (c.path ? path.dirname(c.path) : ''));
    add(c.path);
  };
  if (!comic.isBundle) { addOwn(comic); return dirs; }
  for (const id of (Array.isArray(comic.bundleIds) ? comic.bundleIds : [])) {
    const m = store && typeof store.comic === 'function' ? store.comic(String(id)) : null;
    if (!m || m === comic || m.isBundle) continue;
    addOwn(m);
  }
  if (dirs.length) return dirs;
  addOwn(comic);
  add(comic.autoBundleSource);
  return dirs;
}

module.exports = { dirKey, pathInRoot, libraryDirsOf };
