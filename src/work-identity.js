'use strict';

/** 作品身份判定：两份条目是否重复（名称相同或禁漫号相同）与标题分册关系解析。
 *  核心（导入去重、媒体/扫描、书库刷新）与重复检视库插件（plugins/duplicate-review/domain.js）共用，
 *  属于作品身份规则，不属于检视库功能，因此留在核心。
 */

const normTitle = t => String(t || '').trim().toLowerCase();
const normCode = c => String(c || '').trim().toUpperCase();

/** 全角数字转半角 + 统一空白，供分册解析使用。 */
const normSeq = s => String(s || '').trim().toLowerCase()
  .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
  .replace(/[\s　]+/g, ' ');
const SEQ_UNIT = '(?:話|话|巻|卷|章|部|集|篇|回)';
const SEQ_NUM = '(?:[0-9]{1,3}|[一二三四五六七八九十百]+)';

/**
 * 解析标题尾部的「明确分册序号」，返回 { base, seq }；不是明确分册则返回 null。
 * 支持的写法：作品名 1 / 作品名1 / 作品名 二 / 作品名二 / 作品名第二部 / 第2卷 …
 * 只认结尾的序号，且剥离后的前缀至少 2 字，避免把「R18」这类误当分册。
 */
function sequelInfo(title) {
  const t = normSeq(title);
  if (!t) return null;
  let m = t.match(new RegExp('(?:[\\s·・\\-–—_]+|第)(' + SEQ_NUM + ')\\s*' + SEQ_UNIT + '?\\s*$'));
  if (!m) m = t.match(new RegExp('(' + SEQ_NUM + ')\\s*' + SEQ_UNIT + '?\\s*$'));
  if (!m) return null;
  const base = t.slice(0, m.index).replace(/[\s·・\-–—_第]+$/g, '').trim();
  if (base.length < 2) return null;
  return { base, seq: m[1] };
}

/** 两部标题是否为「同一前缀 + 不同明确分册」（第一部/第二部、1/2、一/二 …）。 */
function isSequelPair(a, b) {
  const sa = sequelInfo(a), sb = sequelInfo(b);
  return !!sa && !!sb && sa.base === sb.base && sa.seq !== sb.seq;
}

/** 两份条目是否重复：名称相同或禁漫号相同（禁漫号须非空）。
 *  例外：同合集的不同分集（同 inBundleId 或 albumId、禁漫号都非空且不同）不算重复；
 *  标题呈明确分册关系（同前缀 + 1/2 或 一/二 等不同序号）也不算重复。
 *  前缀相同但后缀不清晰的情况仍判重，留给用户比对。 */
function sameWork(a, b) {
  const ba = String(a.inBundleId || '').trim(), bb = String(b.inBundleId || '').trim();
  const ca = normCode(a.code), cb = normCode(b.code);
  // 同一合集里的不同分册（禁漫号不同）是合集本来就要收的不同作品，不能当重复副本。
  if (ba && bb && ba === bb && ca && cb && ca !== cb) return '';
  // 同一合集的不同分集（albumId 相同、分集禁漫号不同）明确不算重复，即便标题一样。
  const aa = String(a.albumId || '').trim(), ab = String(b.albumId || '').trim();
  if (aa && ab && aa === ab && ca && cb && ca !== cb) return '';
  if (isSequelPair(a.title, b.title)) return '';
  const ta = normTitle(a.title), tb = normTitle(b.title);
  const titleSame = !!ta && ta === tb;
  const codeSame = !!ca && ca === cb;
  if (!titleSame && !codeSame) return '';
  return titleSame && codeSame ? '名称与禁漫号均相同' : (titleSame ? '名称相同' : '禁漫号相同');
}

module.exports = { normTitle, normCode, normSeq, sequelInfo, isSequelPair, sameWork };
