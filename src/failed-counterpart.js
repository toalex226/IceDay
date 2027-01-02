'use strict';
/**
 * 抓取失败库副本排除：库里已有同一部已处理作品（译名版 / 分卷副本 / 抓取改名后的另一份目录）时，
 * 另一份本地空壳不再被反复塞进失败库。
 */
const path = require('path');
/** 匹配用归一化：忽略大小写、空白与标点符号。 */
function matchKey(s) {
  return String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}
/** 纯数字编号须落在数字边界外（防 10320 命中 510320），其余保持包含匹配。 */
function hasKey(hay, key) {
  if (!hay || !key || !hay.includes(key)) return false; if (!/^\d+$/.test(key)) return true;
  for (let i = hay.indexOf(key); i >= 0; i = hay.indexOf(key, i + 1)) if (!/\d/.test(hay[i - 1] || '') && !/\d/.test(hay[i + key.length] || '')) return true;
  return false;
}
let cpIndexCache = { stamp: '', list: [] };
/** 已处理作品（有抓取来源/抓取时间/标签/作者）的标题、译名、目录名索引，按 store 版本缓存。 */
function processedCounterparts(store) {
  const stamp = (store.comics ? store.comics.length : 0) + ':' + (store._rev || 0);
  if (cpIndexCache.stamp === stamp) return cpIndexCache.list;
  const list = [];
  for (const c of (store.comics || [])) {
    if (!c || c.inFailed || c.lost || c.inDuplicates || c.isBundle) continue;
    const processed = !!c.metaFetchedAt || (c.metaSource && c.metaSource !== 'local')
      || (Array.isArray(c.tags) && c.tags.length) || (Array.isArray(c.authors) && c.authors.length);
    if (!processed) continue;
    const fn = matchKey(c.folderName || path.basename(c.path || ''));
    const t = matchKey(c.title);
    const a = matchKey(c.altTitle);
    if (fn.length < 4 && t.length < 4) continue;
    list.push({ fn, t, a, pc: c.pageCount || 0 });
  }
  cpIndexCache = { stamp, list };
  return list;
}
/**
 * 库里是否已有同一部作品的已处理记录。
 * 两条判定：① 本件目录名整体出现在已处理件目录名里；② 标题对应且页数相同。
 */
function hasProcessedCounterpart(store, comic) {
  if (!comic) return false;
  const cf = matchKey(comic.folderName || path.basename(comic.path || ''));
  const ct = matchKey(comic.title);
  const pc = comic.pageCount || 0;
  for (const it of processedCounterparts(store)) {
    if (cf.length >= 4 && it.fn && hasKey(it.fn, cf)) return true;
    if (pc > 0 && it.pc === pc && ct.length >= 4) {
      if (it.t && (it.t === ct || (it.t.length >= 4 && hasKey(it.t, ct)))) return true;
      if (it.a && hasKey(it.a, ct)) return true;
    }
  }
  return false;
}
/** 是否为「本地空壳」：没有任何抓取来源/抓取时间/标签/作者/人物/原作。 */
function isUnprocessedShell(c) {
  if (!c) return false;
  if (String(c.metaSource || 'local') !== 'local' || c.metaFetchedAt) return false;
  for (const k of ['tags', 'authors', 'characters', 'works']) {
    if (Array.isArray(c[k]) && c[k].length) return false;
  }
  return true;
}
module.exports = { matchKey, hasProcessedCounterpart, isUnprocessedShell };
