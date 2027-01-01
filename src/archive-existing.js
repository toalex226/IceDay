'use strict';
/* IceDay 后端 · archive-existing.js
 * 压缩包解压前的磁盘残留检查：书库根目录下是否已经有同禁漫号的文件夹
 *（旧版解压后未入库的残留、或手动放好的已解压文件夹）。
 * 命中时 importArchive 应按重复件处理并删除压缩包，绝不能再次解压生成 (2)/(3) 副本。
 */
const fs = require('fs');
const path = require('path');
const { collectPages } = require('./scanner');

/**
 * 在 root 一级目录里找「名字带同一禁漫号且含有可读图片」的文件夹。
 * 命名兼容：`标题_123`、`标题_123 (2)`、`123`、`123 (2)`。
 * 有多个时优先无 (N) 后缀的、名字更短的。找不到返回 ''。
 */
function findExistingCodeFolder(root, code) {
  const target = String(code || '').trim();
  if (!root || !target) return '';
  const esc = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(?:^|[\\s_])' + esc + '(?:\\s*\\(\\d+\\))?$');
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { return ''; }
  const names = entries
    .filter(e => e.isDirectory() && re.test(e.name))
    .map(e => e.name)
    .sort((a, b) => (/\(\d+\)$/.test(a) ? 1 : 0) - (/\(\d+\)$/.test(b) ? 1 : 0) || a.length - b.length);
  for (const name of names) {
    const full = path.join(root, name);
    try {
      if (collectPages(full).pages.length > 0) return full;
    } catch (_) { /* 读不了的目录当不存在，继续找下一个 */ }
  }
  return '';
}

module.exports = { findExistingCodeFolder };
