/* IceDay 后端 · comic-rename.js（叶子模块）
 * 抓取成功后的目录命名与改名：完整原标题_禁漫号；id 不变，只改磁盘目录名与派生字段。
 * 不依赖 metadata.js（由 metadata 调用本模块），因此不形成循环依赖。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { collectPages, parseFolderName, pickTitlesFromName } = require('./scanner');
const folderNaming = require('./folder-naming');
const titleNoiseMemory = require('./title-noise-memory');
const { normalizeAuthorTagsForTitle } = require('./author-tags');
const { uniqueDest, moveFolderSync } = require('./fsmove');
const { isReservedAppPath } = require('./app-paths');
const { refreshBundleCover } = require('./bundle-cover');
const { displayTitleOf } = require('./display-title');

/** 用户约定的入库命名：完整原标题_禁漫号（分集带 chapterMarker 时为 完整原标题_第N話_禁漫号）；
 * 规则唯一实现在 folder-naming.js。 */
function titledFolderName(title, code, chapterMarker) {
  return folderNaming.folderNameOf(title, code, chapterMarker);
}
/** 分集显示名里的「（第N話）」尾缀只在界面显示用；拆回原标题给目录命名时去掉。 */
function stripChapterDisplayMarker(title, marker) {
  const t = String(title || '').trim();
  const m = String(marker || '').trim();
  if (!m) return t;
  const esc = m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const out = t.replace(new RegExp('\\s*（' + esc + '）\\s*$'), '').trim();
  return out || t;
}
/**
 * 抓取成功后把本地文件夹重命名为「完整原标题_禁漫号」
 * （用户要求：整个原标题原样保留，包含括号标签；降噪只用于界面显示名）。
 * 只改磁盘目录名与该 comic 的派生字段，id 保持不变（书签/合集/书评都按 id 引用）。
 * 改名失败只记日志、不影响已经抓取成功的元数据。
 */
function renameComicFolderToTitle(c, originalTitle, chapterMarker) {
  const marker = chapterMarker !== undefined ? String(chapterMarker || '').trim() : String(c.chapterMarker || '').trim();
  const name = titledFolderName(originalTitle, c.code, marker);
  // 合集成员也要能改名：合集记录按 id 引用成员，磁盘目录改名不会打断引用。
  // 之前跳过 inBundleId 的作品，导致误编成 1496/1497 的压缩包作品永远停在纯数字目录名。
  if (!name || !c.path || c.lost || isReservedAppPath(c.path)) return false;
  const cur = path.basename(c.path);
  if (cur === name) return false; // 已经是作品名，不动
  if (!fs.existsSync(c.path) || !fs.statSync(c.path).isDirectory()) return false;
  const dest = uniqueDest(path.join(path.dirname(c.path), name));
  if (dest === c.path) return false;
  const oldDir = c.path;
  const oldCover = c.cover || '';
  try {
    moveFolderSync(c.path, dest);
    const { pages, chapters } = collectPages(dest);
    c.path = dest; c.folderPath = dest; c.folderName = path.basename(dest);
    // folderRoot 不变（同一父目录），id 不变（引用稳定性）。
    if (pages.length) { c.cover = pages[0]; c.pageCount = pages.length; c.chapters = chapters; }
    // 合集封面：未固定时沿用第一话；手动固定的合集封面若来自这个分册，先把固定页路径跟到新目录，
    // 再刷新相关合集封面（路径失效时 refreshBundleCover 会清标记回退第一话）。
    for (const b of (store.data.comics || [])) {
      if (!b || !b.isBundle || !Array.isArray(b.bundleIds)) continue;
      if (b.coverPinnedBy === c.id && b.cover) {
        const rel = path.relative(oldDir, b.cover);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
          const nextCover = path.join(dest, rel);
          if (fs.existsSync(nextCover)) b.cover = nextCover;
        }
      }
      if (b.bundleIds[0] === c.id || b.coverPinnedBy === c.id || (oldCover && b.cover === oldCover)) refreshBundleCover(b);
    }
    c.renamedFrom = cur;
    // 改名只换目录名/路径，不改变「这份重复已经被用户处理过」的结论：不清理 duplicateHandled。
    // 之前在这里删标记，导致合集成员/误判还原的副本在抓取改名后被重新判重、再次弹进检视库。
    return true;
  } catch (e) {
    console.error('重命名文件夹失败（元数据已保存）', c.id, e.message);
    return false;
  }
}
/**
 * 抓取成功后的统一改名入口（所有抓取/刷新/添加入口都走这里）：
 *  - 本地文件夹名 = 「完整原标题_禁漫号」：直接取站点完整原标题（不降噪），
 *    交 folder-naming.js#folderNameOf 落地；
 *  - 界面显示标题 = displayTitleOf() 降噪后的作品名（按作者段排除作者/社团块）；
 *  - 没有禁漫号或没有原标题时不改名；显示名拿不准时保留原标题显示，但文件夹仍按完整原标题命名。
 * 合集本体跳过；改名失败只记日志并返回 renamed:false，不影响已抓取的元数据。
 */
function renameComicFolderForFetched(c, remote) {
  const res = { renamed: false, name: '', folderName: (c && c.folderName) || '' };
  if (!c || c.isBundle) return res;
  const meta = typeof remote === 'string' ? { title: remote } : (remote || {});
  const code = String(c.code || meta.code || '').trim();
  if (!code) return res;
  // 分集规范显示名「原标题（第N話）」已由 metadata 生成；目录命名的原标题取 chapterBaseTitle，
  // 没有时从显示名剥掉「（第N話）」尾缀，避免把界面话序括号带进文件夹名。
  // 站点原始完整标题（siteRawTitle）直接用于目录命名：原串已含分集信息（如「… | 第2話 無修正版」），
  // 不再拆开重拼、也不再叠加 _第N話_；界面显示名仍按原规则降噪，不受影响。
  const marker = String(meta.chapterMarker || c.chapterMarker || '').trim();
  const fallbackTitle = stripChapterDisplayMarker(meta.title || c.title || '', marker);
  const baseTitle = folderNaming.originalTitleOf(meta.chapterBaseTitle || fallbackTitle);
  const siteRaw = folderNaming.originalTitleOf(meta.siteRawTitle || '');
  // 站点分集页 h1 为「完整原标题 | 第N話 分集名」；目录命名按用户口径「第几话在前、然后是原标题」，
  // 把 | 右侧的话序/分集标签移到最前，原标题与分集名一字不删，末尾仍由 folderNameOf 保留 _禁漫号。
  const parts = siteRaw.split(/\s*\|\s*/);
  const ordered = parts.length === 2 && /^第\s*\d+\s*[話话章回卷]/.test(parts[1])
    ? parts[1] + ' | ' + parts[0]
    : siteRaw;
  const originalTitle = ordered || baseTitle;
  const folderMarker = siteRaw ? '' : marker;
  // 作者统一走 author-tags 规则：去掉括号别名（(松竜)→松竜）、带空格的社团名整体保留（不拆成多个作者）。
  const authors = normalizeAuthorTagsForTitle(meta.authors || c.authors || [], [baseTitle], 10);
  const name = marker && meta.title
    ? String(meta.title).replace(/\s+/g, ' ').trim()
    : displayTitleOf(baseTitle, code, authors, { strict: true });
  res.name = name;
  // 双语副标题：中文当主标题显示，日文原标题存 altTitle 显示在下方；已有副标题不覆盖。
  const pair = marker ? null : pickTitlesFromName(baseTitle, code, { authors, strict: true });
  const folderAlt = c.folderName ? (parseFolderName(c.folderName).altTitle || '') : '';
  const alt = (pair && pair.altTitle) || folderAlt;
  if (alt) {
    res.altTitle = alt;
    if (name && !c.altTitle) c.altTitle = alt;
  }
  if (!originalTitle) return res;
  // 每个抓取到的完整原标题都记入「标题降噪记忆」；严格模式拿不准（name 为空）另记疑问清单并导出清单，
  // 供用户逐条分析。记录失败只记日志，绝不影响抓取/改名结果。
  try {
    titleNoiseMemory.record({ comicId: c.id, code, originalTitle: baseTitle, authors, displayTitle: name });
  } catch (e) {
    console.error('记录标题降噪记忆失败', e && e.message);
  }
  res.renamed = renameComicFolderToTitle(c, originalTitle, folderMarker);
  res.folderName = c.folderName || res.folderName;
  return res;
}

module.exports = { titledFolderName, stripChapterDisplayMarker, renameComicFolderToTitle, renameComicFolderForFetched };
