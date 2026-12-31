/* IceDay 后端 · bundle-cover.js（叶子模块）
 * 合集/成员封面自愈：成员目录改名、首图被删后重建合集封面并作废旧缩略图缓存。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { isImage } = require('./util');
const { collectPages } = require('./scanner');
const { dropThumb } = require('./thumbs');
const { isAllowed } = require('./media-roots');

const coverHealAt = new WeakMap();
/**
 * 合集本体没有自己的文件夹与封面文件，封面沿用第一话；成员目录改名后旧封面路径会失效，
 * 这里按 bundleIds 重新取第一张有效成员封面（规则与 createBundle/editBundle 一致）。
 * 第一部作品的第一页被删时，先把它的封面纠正到目录里的新第一页再取用，
 * 不能因为旧路径失效就直接跳到第二部作品去拿封面。
 * @returns {boolean} 是否更新了合集封面
 */
function refreshBundleCover(b) {
  if (!b || !b.isBundle || !Array.isArray(b.bundleIds)) return false;
  // 手动固定的合集封面（阅读页「设为合集封面」）：来源分册仍在合集且图片有效就保留，
  // 不按第一话覆盖；来源分册被移出/删除或文件失效时清掉固定标记，退回第一话封面。
  if (b.coverPinnedBy) {
    const srcId = b.coverPinnedBy;
    const usable = b.bundleIds.includes(srcId) && b.cover
      && fs.existsSync(b.cover) && isImage(b.cover) && isAllowed(b.cover);
    if (usable) return false;
    delete b.coverPinnedBy;
    const firstMember = b.bundleIds.length ? store.comic(b.bundleIds[0]) : null;
    if (firstMember && !firstMember.lost) healMemberCover(firstMember);
    let fallback = '';
    for (const id of b.bundleIds) {
      const m = store.comic(id);
      if (m && !m.lost && m.cover && fs.existsSync(m.cover)) { fallback = m.cover; break; }
    }
    if (fallback !== b.cover) { b.cover = fallback; dropThumb(b.id); }
    else b.cover = fallback;
    return true;
  }
  const first = b.bundleIds.length ? store.comic(b.bundleIds[0]) : null;
  if (first && !first.lost) healMemberCover(first);
  let cover = '';
  for (const id of b.bundleIds) {
    const m = store.comic(id);
    if (m && !m.lost && m.cover && fs.existsSync(m.cover)) { cover = m.cover; break; }
  }
  if (!cover || cover === b.cover) return false;
  b.cover = cover;
  // 合集自身的缩略图缓存是旧封面的，必须一并作废，否则 /thumb 继续返回旧图。
  dropThumb(b.id);
  return true;
}
/**
 * 成员作品封面纠正：现场重扫目录，把已失效的封面换成当前第一页。
 * @returns {boolean} 封面是否发生了变化（变了就作废旧缩略图缓存并落盘）
 */
function healMemberCover(c) {
  if (!c || c.lost || c.isBundle) return false;
  if (!c.path || !fs.existsSync(c.path)) return false;
  if (c.cover && fs.existsSync(c.cover)) return false;
  // 目录里确实找不到替代图时才节流；成功换到新封面后不节流，下次删图能立刻再次纠正。
  const now = Date.now();
  if (now - (coverHealAt.get(c) || 0) < 2000) return false;
  try {
    const { pages, chapters } = collectPages(c.path);
    const first = (pages || []).find(p => isImage(p) && isAllowed(p));
    if (!first) { coverHealAt.set(c, now); return false; }
    const changed = !c.cover || path.resolve(first) !== path.resolve(c.cover);
    c.cover = first;
    if (pages.length) { c.pageCount = pages.length; c.chapters = chapters; }
    coverHealAt.delete(c);
    // 旧缩略图对应的还是上一张封面（甚至已删页），留着会让 /thumb 继续返回旧图。
    if (changed) dropThumb(c.id);
    // 封面被删后自动换成新的第一页：节流落盘，避免每次请求封面都重新扫一遍目录。
    try { store.saveSoon(); } catch (_) {}
    return changed;
  } catch (_) { coverHealAt.set(c, now); return false; /* 扫描失败就保持原样，交给调用方的回退逻辑 */ }
}
/**
 * 数据被外部改动（例如在客户端运行时用脚本重命名了文件夹并改了 library.json），
 * 运行中的客户端内存里可能还留着旧封面路径，卡片就会裂图。
 * 请求封面时按当前 path 现场重扫一次、只在内存里纠正，不写库（写库交给下次正常保存）。
 */
function healStaleCover(c) {
  if (!c || c.lost) return;
  // 合集没有自己的目录，封面来自第一话：成员目录改名/首图被删后旧路径会失效，按成员现状重新取封面。
  if (c.isBundle) {
    if (refreshBundleCover(c)) {
      coverHealAt.delete(c);
      try { store.saveSoon(); } catch (_) {}
    }
    return;
  }
  healMemberCover(c);
}

module.exports = { refreshBundleCover, healMemberCover, healStaleCover };
