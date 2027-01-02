/* IceDay 后端 · page-groups.js
 * 只读识别「整页被竖向切成 高块 + 余条」的漫画，并给出逻辑页分组（阅读器显示层合并用）。
 * 不改任何磁盘文件；结果只在内存缓存，按目录签名 + 页数 + 首尾页 mtime/size 校验失效。
 */
'use strict';
const fs = require('fs');
const { collectPages, folderStamp } = require('./scanner');
const { imageSize } = require('./reader-pages');
const { readableDirOf } = require('./recycle-path');

const MIN_PAGES = 6;      // 太短的作品不参与识别，避免偶然相邻页误配
const MIN_CAP_H = 2200;   // 高块（被切下来的上半截）最低高度
const CAP_RATIO_MIN = 0.85, CAP_RATIO_MAX = 1.7; // 高块 高/宽
const REM_MAX = 0.45;     // 余条高度上限 = 高块高度 × 该比例
const PAGE_RATIO_MIN = 0.85, PAGE_RATIO_MAX = 1.9; // 拼回整页 高/宽
const MIN_PAIRS = 3;      // 至少配成 3 对才算整部按同一规则切片
const PAIR_COVERAGE = 0.6; // 被切页面占比下限（pairs*2 / 总页数），低于此不认为整部切片

/**
 * 纯函数：paths 为物理页绝对路径（自然序）。返回 { groups:[{s,n,w,h}], logicalCount, pairs } 或 null。
 * groups 按逻辑页顺序列出物理起始下标 s、包含切片数 n 与拼回后的像素宽高；未切片的页 n=1。
 * 允许同一部作品混有不同宽度的批次（如多篇拼盘），只要相邻同宽且满足「高块 + 余条」特征即可配对。
 */
function detectPageGroups(paths, sizeOf = imageSize) {
  if (!Array.isArray(paths) || paths.length < MIN_PAGES) return null;
  const n = paths.length;
  const dims = paths.map(p => { try { return sizeOf(p); } catch (_) { return null; } });
  if (dims.some(d => !d || !d.w || !d.h)) return null;
  const groups = [];
  let pairs = 0;
  for (let i = 0; i < n;) {
    const a = dims[i], b = dims[i + 1];
    if (b && a.w === b.w && a.h >= MIN_CAP_H) {
      const ra = a.h / a.w, r = (a.h + b.h) / a.w;
      if (ra >= CAP_RATIO_MIN && ra <= CAP_RATIO_MAX && b.h <= a.h * REM_MAX
        && r >= PAGE_RATIO_MIN && r <= PAGE_RATIO_MAX) {
        groups.push({ s: i, n: 2, w: a.w, h: a.h + b.h });
        pairs++; i += 2; continue;
      }
    }
    groups.push({ s: i, n: 1, w: a.w, h: a.h });
    i++;
  }
  if (pairs < MIN_PAIRS || pairs * 2 < n * PAIR_COVERAGE) return null;
  return { groups, logicalCount: groups.length, pairs };
}

const CACHE = new Map();
const CACHE_MAX = 200;

function statTag(file) {
  try {
    const st = fs.statSync(file);
    return st.size + ':' + Math.round(st.mtimeMs);
  } catch (_) { return ''; }
}

/** 目录级识别（带内存缓存）；pagesIn 可传入已收集的物理页路径避免重复 readdir。 */
function pageGroupsOfDir(dir, pagesIn) {
  if (!dir) return null;
  let pages = pagesIn;
  if (!Array.isArray(pages)) {
    try { pages = collectPages(dir).pages || []; } catch (_) { pages = []; }
  }
  if (pages.length < MIN_PAGES) return null;
  const stamp = folderStamp(dir) + '|' + pages.length + '|' + statTag(pages[0]) + '|' + statTag(pages[pages.length - 1]);
  const hit = CACHE.get(dir);
  if (hit && hit.stamp === stamp) return hit.info;
  let info = null;
  try { info = detectPageGroups(pages); } catch (_) { info = null; }
  CACHE.delete(dir);
  CACHE.set(dir, { stamp, info });
  if (CACHE.size > CACHE_MAX) CACHE.delete(CACHE.keys().next().value);
  return info;
}

/** 作品记录 → 分组信息；合集（无自身目录）与失联返回 null。 */
function pageGroupsFor(c) {
  if (!c || c.isBundle) return null;
  const dir = readableDirOf(c);
  return dir ? pageGroupsOfDir(dir) : null;
}

/** 物理页下标 → 逻辑页下标（无分组时恒等；越界钳到最后一页）。 */
function logicalIndexOf(info, physical) {
  const p = Math.max(0, Number(physical) || 0);
  if (!info || !Array.isArray(info.groups) || !info.groups.length) return p;
  const gs = info.groups;
  const last = gs[gs.length - 1];
  if (p >= last.s + last.n) return gs.length - 1;
  for (let i = 0; i < gs.length; i++) if (p < gs[i].s + gs[i].n) return i;
  return gs.length - 1;
}

module.exports = { detectPageGroups, pageGroupsOfDir, pageGroupsFor, logicalIndexOf };
