'use strict';

/**
 * 本地文件夹命名规则唯一权威（2026-12-22 收口）。
 *
 * 用户约定：重命名本地文件夹 = 「完整原标题」+ 下划线 + 禁漫号。
 *  - 完整原标题保留站点标题 / 压缩包名里的全部内容（含 [社团 (作者)]、[汉化组] 等括号段），
 *    只做空白归一与文件系统安全化；不在这里做作品名降噪（降噪只影响界面显示名）。
 *  - 禁漫号始终留在末尾；标题过长时只截断原标题部分，绝不截掉 `_禁漫号`。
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
 * 生成入库文件夹名：`完整原标题_禁漫号`。
 * @param {string} title 完整原标题（站点原标题 / 压缩包解析标题 / 用户手填标题）
 * @param {string} code 禁漫号
 * @returns {string} 已做 Windows 安全化的文件夹名
 */
function folderNameOf(title, code) {
  const t = originalTitleOf(title);
  const c = String(code == null ? '' : code).trim();
  if (!t) return archive.safeFolderName(c);
  if (!c || t === c) return archive.safeFolderName(t);
  const suffix = '_' + c;
  let base = t;
  if (t.endsWith(suffix)) base = t.slice(0, -suffix.length).trim();
  if (!base) return archive.safeFolderName(c);
  // 给 `_禁漫号` 预留位置：先按总上限截断原标题部分，再做安全化。
  const maxBase = Math.max(1, MAX_FOLDER_NAME - suffix.length);
  if (base.length > maxBase) base = base.slice(0, maxBase).trim();
  if (!base) return archive.safeFolderName(c);
  return archive.safeFolderName(base + suffix);
}

module.exports = { originalTitleOf, folderNameOf, MAX_FOLDER_NAME };
