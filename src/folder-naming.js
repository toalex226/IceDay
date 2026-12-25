'use strict';

/**
 * 本地文件夹命名规则唯一权威（2026-12-22 收口）。
 *
 * 用户约定：重命名本地文件夹 = 「完整原标题」+ 下划线 + 禁漫号；
 * 分集作品带话序标记时为「完整原标题_第N話_禁漫号」（2026-12-25 收口）。
 *  - 完整原标题保留站点标题 / 压缩包名里的全部内容（含 [社团 (作者)]、[汉化组] 等括号段），
 *    只做空白归一与文件系统安全化；不在这里做作品名降噪（降噪只影响界面显示名）。
 *  - 禁漫号始终留在末尾；标题过长时只截断原标题部分，绝不截掉 `_第N話_禁漫号`。
 *  - 所有命名入口（刷新/解压压缩包、单部抓取、批量待抓取/失败库/全库重抓、添加书库自动抓取、
 *    详情编辑改名）都调用 folderNameOf()，不允许在别处自己拼 `_编号`。
 */

const archive = require('./archive');

const MAX_FOLDER_NAME = 120;

/** 完整原标题归一：去首尾空白、压缩连续空白；保留括号与标点原样。 */
function originalTitleOf(raw) {
  return String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
}

/**
 * 生成入库文件夹名：`完整原标题_禁漫号`；分集作品传 chapterMarker（如 `第1話`）时
 * 生成 `完整原标题_第N話_禁漫号`。话序标记是独立的一段：不会和标题里原有的数字混在一起，
 * 也绝不会被截断或顶掉末尾的 `_禁漫号`。
 * @param {string} title 完整原标题（站点原标题 / 压缩包解析标题 / 用户手填标题）
 * @param {string} code 禁漫号
 * @param {string} [chapterMarker] 话序标记，如 `第1話`
 * @returns {string} 已做 Windows 安全化的文件夹名
 */
function folderNameOf(title, code, chapterMarker) {
  const t = originalTitleOf(title);
  const c = String(code == null ? '' : code).trim();
  const marker = String(chapterMarker == null ? '' : chapterMarker).trim();
  const tail = [marker, c].filter(Boolean).join('_');
  if (!t) return archive.safeFolderName(tail);
  if (!tail || t === c || t === marker) return archive.safeFolderName(t);
  const fullSuffix = '_' + tail;
  let base = t;
  if (base.endsWith(fullSuffix)) base = base.slice(0, -fullSuffix.length).trim();
  else if (c && base.endsWith('_' + c)) base = base.slice(0, -(c.length + 1)).trim();
  else if (marker && base.endsWith('_' + marker)) base = base.slice(0, -(marker.length + 1)).trim();
  if (!base) return archive.safeFolderName(tail);
  // 给 `_第N話_禁漫号` 预留位置：先按总上限截断原标题部分，再做安全化。
  const maxBase = Math.max(1, MAX_FOLDER_NAME - fullSuffix.length);
  if (base.length > maxBase) base = base.slice(0, maxBase).trim();
  if (!base) return archive.safeFolderName(tail);
  return archive.safeFolderName(base + fullSuffix);
}

module.exports = { originalTitleOf, folderNameOf, MAX_FOLDER_NAME };
