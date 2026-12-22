'use strict';

/**
 * 作者标签规范化（仅 authors 字段）。
 *
 * 站点与历史数据常把「社团名(作者名)」写成一条作者标签，如
 * 「ディオゲネスクラブ(灰川ヘムレン)」；但社团名与作者名是两个独立身份，
 * 合在一条里会导致作者标签与合集成员并集对不上，也会被误当成同一作者的两个写法。
 * 本模块是作者标签拆分规则的唯一权威实现：
 *  - splitAuthorTag(raw)：一条作者拆成 1~N 个独立名字；
 *    · 「A(B)」→ [A, B]；「(A)」→ [A]（整条被括号包住时去掉括号只留作者名）；
 *    · 括号内并列多个作者（「(A、B)」）拆成各自独立标签；
 *    · 首尾孤立/残缺括号（「(A)]」「A)」）剥掉，只保留名字。
 *  - normalizeAuthorTags(list, max)：拆分、按 nameKey 去重保序、限长。
 *
 * 只做保守拆分：联合作者分隔符（A、B / A, B 等，括号外）、期号/纯数字内层、嵌套或残缺括号
 * 一律原样保留，宁可不拆也不误拆。其它字段（tags/characters/works）不走这里。
 */

const { nameKey, splitNameSegments, isNoiseSegment } = require('./scanner');

// 「外层(内层)」：只认整串最后收尾的一层括号，内层不能再含括号。
const INNER_RE = /^(.*?)[（(]([^()（）]+)[)）]\s*$/;
// 外层里出现其它括号（嵌套、前后多段括号）视为脏数据，不拆。
const OUTER_BRACKET_RE = /[\[\]【】()（）{}〔〕]/;
// 并列多作者分隔符：宁可保留原串，也不把多人当一人或拆错（括号外的 A、B 写法）。
const MULTI_NAME_RE = /[、,，/／×＋+&＆]/;
// 括号内并列的作者名分隔符（「(來鈍、椎茸宮どんこ)」这类整条被包住的写法）。
const MULTI_SPLIT_RE = /[、,，]/;
// 成对包裹整条作者名的括号种类。
const WRAP_PAIRS = [['(', ')'], ['（', '）'], ['[', ']'], ['【', '】'], ['〔', '〕'], ['{', '}'], ['《', '》']];
// 杂志期号形态（「COMIC 2013年7月號」「Vol.3」「#62」），不是作者名。
const ISSUE_RE = /\d{4}\s*年|vol\.?\s*\d+|#\s*\d+/i;
const PURE_NUM_RE = /^\d{1,4}$/;
// 仅由首尾残留括号组成的噪声。
const LEAD_BRACKETS_RE = /^[\s(（\[【〔{《]+/;
const TRAIL_BRACKETS_RE = /[\s)）\]】〕}》]+$/;
const ANY_BRACKET_RE = /[()（）\[\]【】〔〕{}《》]/;

function trimName(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

/**
 * 若整串恰好被一对同种括号包住（首括号的配对括号就是末字符），返回括号内文本；
 * 「(A)(B)」这种首括号在中途就闭合的不算，避免误吞。
 * @param {string} s
 * @returns {string|null}
 */
function wrappedInner(s) {
  for (const [open, close] of WRAP_PAIRS) {
    if (!s.startsWith(open) || !s.endsWith(close)) continue;
    let depth = 0;
    let closedEarly = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === open) depth++;
      else if (ch === close) {
        depth--;
        if (depth === 0 && i < s.length - 1) { closedEarly = true; break; }
      }
    }
    if (!closedEarly && depth === 0) return s.slice(open.length, s.length - close.length);
  }
  return null;
}

/**
 * 把一条作者标签拆成独立名字：
 *  - 「社团(作者)」→ [社团, 作者]（保留原顺序，括号内容去掉外层括号）；
 *  - 整条被括号包住「(作者)」→ [作者]（去掉括号只留作者名，含全角/方括号/【】）；
 *  - 括号内并列「(A、B)」→ [A, B]；
 *  - 首尾残留的孤立括号（「(A)]」「A)」「(A」）→ 剥掉只留名字；
 *  - 其它（含歧义/脏写法）→ [原串]。
 * @param {string} raw
 * @returns {string[]}
 */
function splitAuthorTag(raw) {
  const original = trimName(raw);
  if (!original) return [];
  let s = original;
  let unwrapped = false;
  for (let i = 0; i < 4; i++) {
    const inner = wrappedInner(s);
    if (inner == null) break;
    const t = trimName(inner);
    if (!t) break;
    s = t;
    unwrapped = true;
  }
  if (!s) return [];
  if (unwrapped) {
    // 括号里是期号/纯数字的，不当作者名，保持原样交给上层过滤。
    if (PURE_NUM_RE.test(s) || ISSUE_RE.test(s)) return [original];
    if (MULTI_SPLIT_RE.test(s)) {
      const parts = s.split(MULTI_SPLIT_RE).map(trimName).filter(Boolean);
      if (parts.length > 1) return parts;
    }
  }
  // 去掉外层括号后如果还剩「A(B)」结构（如「【cior（Ken-1）】」），继续按社团(作者)拆。
  const m = s.match(INNER_RE);
  if (m) {
    const outer = trimName(m[1]);
    const inner = trimName(m[2]);
    if (outer.length >= 2 && inner.length >= 2 && !OUTER_BRACKET_RE.test(outer)
      && !MULTI_NAME_RE.test(outer) && !MULTI_NAME_RE.test(inner)
      && !PURE_NUM_RE.test(inner) && !ISSUE_RE.test(outer) && !ISSUE_RE.test(inner)) {
      if (nameKey(outer) === nameKey(inner)) return [inner];
      return [outer, inner];
    }
  }
  if (unwrapped) return [s];
  // 首尾孤立/残缺括号：剥掉后若内部不再有括号残片，就只保留作者名。
  const cleaned = s.replace(LEAD_BRACKETS_RE, '').replace(TRAIL_BRACKETS_RE, '').trim();
  if (cleaned && cleaned !== s && !ANY_BRACKET_RE.test(cleaned)) return [cleaned];
  return [original];
}

/**
 * 规范化作者列表：逐条拆分、按 nameKey 去重（保留先出现的写法），最多 max 个。
 * @param {string[]} list
 * @param {number} [max=10] 与 applyMetadata 的作者数量上限一致
 * @returns {string[]}
 */
function normalizeAuthorTags(list, max = 10) {
  const limit = Math.max(1, Number(max) || 10);
  const out = [], seen = new Set();
  for (const raw of (Array.isArray(list) ? list : [])) {
    for (const name of splitAuthorTag(raw)) {
      const key = nameKey(name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(name);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/**
 * 从完整原标题的括号段里提取「社团(作者)」结构（与拆分共用同一套保守过滤）。
 * 只用于给已有作者标签的作品补齐另一个独立作者标签，不登记别名、不当作同一人。
 * @param {string} title 完整原标题或文件夹名
 * @returns {{outer:string, inner:string}[]}
 */
function extractAuthorPairs(title) {
  const out = [];
  const seen = new Set();
  for (const seg of splitNameSegments(String(title || ''))) {
    if (!seg || seg.type !== 'block') continue;
    const content = trimName(seg.text);
    if (!content || isNoiseSegment(content)) continue;
    const m = content.match(INNER_RE);
    if (!m) continue;
    const outer = trimName(m[1]);
    const inner = trimName(m[2]);
    if (outer.length < 2 || inner.length < 2) continue;
    if (OUTER_BRACKET_RE.test(outer) || OUTER_BRACKET_RE.test(inner)) continue;
    if (isNoiseSegment(outer) || isNoiseSegment(inner)) continue;
    if (PURE_NUM_RE.test(inner) || ISSUE_RE.test(outer) || ISSUE_RE.test(inner)) continue;
    if (MULTI_NAME_RE.test(outer) || MULTI_NAME_RE.test(inner)) continue;
    const ko = nameKey(outer), ki = nameKey(inner);
    if (!ko || !ki || ko === ki) continue;
    const sig = ko < ki ? ko + '||' + ki : ki + '||' + ko;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push({ outer, inner });
  }
  return out;
}

/**
 * 用原标题的「社团(作者)」段把作品缺失的另一个独立作者标签补上：
 *  - 仅当作品作者里已有该括号段中的一个名字（按 nameKey 精确匹配）时才补另一个；
 *  - 两个都不认识时不补（避免把作品名/原作名当作者）；补出的名字不登记等效。
 * @param {string[]} authors 已规范化的作者列表
 * @param {string|string[]} titles 原标题 / 文件夹名（可多个）
 * @param {number} [max=10]
 * @param {Set<string>} [blocked] 不允许新增的 nameKey 集合（如用户手工排除的作者）
 * @returns {string[]}
 */
function fillAuthorsFromTitle(authors, titles, max = 10, blocked = null) {
  const limit = Math.max(1, Number(max) || 10);
  const out = normalizeAuthorTags(authors, limit);
  if (!out.length) return out;
  const keys = new Set(out.map(nameKey).filter(Boolean));
  const list = (Array.isArray(titles) ? titles : [titles]).filter(Boolean);
  const add = name => {
    const k = nameKey(name);
    if (!k || keys.has(k) || out.length >= limit) return;
    if (blocked && blocked.has(k)) return;
    keys.add(k);
    out.push(name);
  };
  for (const title of list) {
    for (const p of extractAuthorPairs(title)) {
      const ko = nameKey(p.outer), ki = nameKey(p.inner);
      const hasO = keys.has(ko), hasI = keys.has(ki);
      if (hasO && !hasI) add(p.inner);
      else if (hasI && !hasO) add(p.outer);
    }
  }
  return out;
}

module.exports = { splitAuthorTag, normalizeAuthorTags, extractAuthorPairs, fillAuthorsFromTitle };
