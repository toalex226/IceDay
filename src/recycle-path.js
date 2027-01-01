/* IceDay 后端 · recycle-path.js（叶子模块）
 * 回收站条目的有效路径与可读性判定（单一权威）：
 * - lost=true 且 recycledPath 位于 delete/ 且文件夹仍在 → 仍可阅读、可定位，只是不在书库显示；
 * - 只有文件夹不存在（或没有 recycledPath）才是真正的「失联」。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { isImage, APP_ROOT } = require('./util');
const { collectPages } = require('./scanner');

const RECYCLE_DIR = path.join(APP_ROOT, 'delete');

/** 路径是否直接位于回收站目录（delete/ 直属条目）。 */
function inRecycleDir(p) {
  if (!p) return false;
  return path.dirname(String(p)).toLowerCase() === RECYCLE_DIR.toLowerCase();
}

/** 记录是否属于「文件夹仍在回收站里」的条目（区别于文件夹已消失的真失联记录）。 */
function inRecycle(c) {
  return !!(c && c.lost && c.recycledPath && inRecycleDir(c.recycledPath) && fs.existsSync(c.recycledPath));
}

/** 当前可读取的漫画目录：正常作品用 c.path，回收站里仍在的条目用 recycledPath；真失联返回 ''。 */
function readableDirOf(c) {
  if (!c) return '';
  if (!c.lost) return c.path || '';
  return inRecycle(c) ? c.recycledPath : '';
}

function canRead(c) { return !!readableDirOf(c); }

/** 当前能定位到的本地路径：回收站条目指向 delete/ 里的实际位置，其余沿用 c.path。 */
function localPathOf(c) {
  return readableDirOf(c) || (c && (c.recycledPath || c.path)) || '';
}

/** 当前有效封面：回收站条目的封面随文件夹移入 delete/ 后按相对路径映射；
 *  原封面不在或无法映射时退回新目录里的第一张图片；真失联返回 ''。 */
function effectiveCoverOf(c) {
  if (!c) return '';
  if (!c.lost) return c.cover || '';
  const dir = readableDirOf(c);
  if (!dir) return '';
  const fallback = () => {
    try { return (collectPages(dir).pages || []).find(p => isImage(p)) || ''; } catch (_) { return ''; }
  };
  if (c.cover) {
    if (fs.existsSync(c.cover)) return c.cover;
    const orig = c.path || '';
    const rel = orig ? path.relative(orig, c.cover) : '';
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      const mapped = path.join(dir, rel);
      if (fs.existsSync(mapped) && isImage(mapped)) return mapped;
    }
  }
  return fallback();
}

module.exports = { RECYCLE_DIR, inRecycleDir, inRecycle, readableDirOf, canRead, localPathOf, effectiveCoverOf };
