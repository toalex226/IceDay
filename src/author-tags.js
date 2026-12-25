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
 *    · 顿号并列是多个独立作者：「A、B」→ [A, B]，「A、B (C、D)」→ [A, B, C, D]（括号内外都拆）；
 *    · 括号内逗号并列（「(A, B)」）沿用既有拆分；
 *    · 首尾孤立/残缺括号（「(A)]」「A)」）剥掉，只保留名字。
 *  - normalizeAuthorTags(list, max)：拆分、按 nameKey 去重保序、限长。
 *  - normalizeAuthorTagsForTitle(list, titles, max)：在 normalizeAuthorTags 基础上，
 *    用完整原标题的「[社团 (作者)]」段把被空格拆开的连续碎片（如 Heavy / Bunny / Addiction）
 *    合并回完整作者名（如 Heavy Bunny Addiction）；社团/作者名里的空格属于名字本身，绝不按空格拆人。
 *  - fillAuthorsFromTitle(authors, titles, ...)：用原标题括号段补作者标签；顿号并列的多名字段
 *    只把各名字作为独立作者标签补齐，不判断谁对应谁、不登记别名/等效/配对关系。
 *
 * 只做保守拆分：顿号是明确的作者并列分隔符；其它并列符号（逗号、斜杠、×、＋、& 等）、
 * 期号/纯数字内层、嵌套或残缺括号一律原样保留，宁可不拆也不误拆。其它字段（tags/characters/works）不走这里。
 */

const { nameKey, simNameKey, splitNameSegments, isNoiseSegment } = require('./scanner');

// 「外层(内层)」：只认整串最后收尾的一层括号，内层不能再含括号。
const INNER_RE = /^(.*?)[（(]([^()（）]+)[)）]\s*$/;
// 外层里出现其它括号（嵌套、前后多段括号）视为脏数据，不拆。
const OUTER_BRACKET_RE = /[\[\]【】()（）{}〔〕]/;
// 并列多作者分隔符：宁可保留原串，也不把多人当一人或拆错（括号外的 A、B 写法）。
const MULTI_NAME_RE = /[、,，/／×＋+&＆]/;
// 括号内并列的作者名分隔符（「(來鈍、椎茸宮どんこ)」这类整条被包住的写法）。
const MULTI_SPLIT_RE = /[、,，]/;
// 顿号并列：括号内外出现顿号都表示多个独立作者（拆成独立标签，不做任何配对/别名关联）。
const AUTHOR_SEP_RE = /、/;
// 除顿号外的其它并列/组合符号（逗号、斜杠、×、＋、& 等）：保守起见不拆，避免把名字拆错。
const UNSUPPORTED_MULTI_RE = /[,，/／×＋+&＆]/;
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

// 作者名内部可能自带的符号（如「ごん。」）；与顿号紧邻时说明这个顿号属于名字本身，不是并列分隔。
const NAME_SYMBOL_CHARS = '。、，,.．！!？?…‥・：:；;';
function isNameSymbol(ch) {
  return !!ch && NAME_SYMBOL_CHARS.includes(ch);
}

/**
 * 按分隔符拆分，但只拆两侧紧邻非空白字符都不是符号的分隔符。
 * 「ごん。、黒斎」的顿号前是句号 → 不拆，整串视为一个作者名；
 * 「A、B」「A、B、C」「(A, B)」的分隔符两侧是名字 → 正常拆。
 */
function splitListBySymbols(s, sepRe) {
  const str = trimName(s);
  if (!str) return [];
  const out = [];
  let start = 0;
  for (let i = 0; i < str.length; i++) {
    if (!sepRe.test(str[i])) continue;
    let p = i - 1;
    while (p >= start && /\s/.test(str[p])) p--;
    let q = i + 1;
    while (q < str.length && /\s/.test(str[q])) q++;
    const prev = p >= start ? str[p] : '';
    const next = q < str.length ? str[q] : '';
    if (isNameSymbol(prev) || isNameSymbol(next)) continue;
    out.push(trimName(str.slice(start, i)));
    start = i + 1;
  }
  out.push(trimName(str.slice(start)));
  return out.filter(Boolean);
}

/** 按顿号拆成独立名字（只拆两侧不紧邻其它符号的顿号；名字里的符号与空格保持原样）。 */
function splitAuthorList(s) {
  return splitListBySymbols(s, /、/);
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
 *  - 顿号并列（括号内外）→ 每个名字各自独立：「A、B」→ [A, B]，「A、B (C、D)」→ [A, B, C, D]；
 *  - 整条被括号包住「(作者)」→ [作者]（去掉括号只留作者名，含全角/方括号/【】）；
 *  - 括号内逗号并列「(A, B)」→ [A, B]（沿用原有写法）；
 *  - 首尾残留的孤立括号（「(A)]」「A)」「(A」）→ 剥掉只留名字；
 *  - 其它（含歧义/脏写法）→ [原串]。
 * 顿号并列只做独立拆分，不建立任何「谁对应谁 / 谁是谁别名」的配对关系。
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
    // 整条被括号包住且不含嵌套括号：沿用既有「顿号/逗号并列」拆分（同样不拆紧邻其它符号的分隔符）。
    if (!ANY_BRACKET_RE.test(s) && MULTI_SPLIT_RE.test(s)) {
      const parts = splitListBySymbols(s, MULTI_SPLIT_RE);
      if (parts.length > 1) return parts;
    }
  }
  // 「社团 (作者)」结构（可带顿号并列）：括号内外都按顿号拆成独立作者名，不做配对。
  const m = s.match(INNER_RE);
  if (m) {
    const outerRaw = trimName(m[1]);
    const innerRaw = trimName(m[2]);
    const parts = [...splitAuthorList(outerRaw), ...splitAuthorList(innerRaw)];
    if (outerRaw.length >= 2 && innerRaw.length >= 2 && parts.length >= 2
      && !OUTER_BRACKET_RE.test(outerRaw) && !OUTER_BRACKET_RE.test(innerRaw)
      && !UNSUPPORTED_MULTI_RE.test(outerRaw) && !UNSUPPORTED_MULTI_RE.test(innerRaw)
      && !PURE_NUM_RE.test(innerRaw) && !ISSUE_RE.test(outerRaw) && !ISSUE_RE.test(innerRaw)) {
      const out = [], seen = new Set();
      for (const p of parts) {
        const key = nameKey(p);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(p);
      }
      if (out.length) return out;
    }
  }
  if (unwrapped) return [s];
  // 不含任何括号的纯并列写法「A、B」：顿号两边各自独立成作者标签。
  if (!ANY_BRACKET_RE.test(s) && AUTHOR_SEP_RE.test(s)) {
    const parts = splitAuthorList(s);
    if (parts.length > 1) return parts;
  }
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

/** 按 nameKey 去重保序（保留先出现的写法），空名丢弃。 */
function dedupeNames(list) {
  const out = [], seen = new Set();
  for (const raw of (Array.isArray(list) ? list : [])) {
    const name = trimName(raw);
    const key = nameKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/**
 * 用完整原标题的「[社团 (作者)]」段，把作者列表里被空格拆开的连续碎片合并回完整名。
 * 只处理：完整名（社团名或作者名）含空格，且列表中连续若干项按 nameKey 拼接后与完整名完全相等；
 * 例：标题 `[Heavy Bunny Addiction (うさぎなごむ)]` + 列表 `Heavy,Bunny,Addiction,(うさぎなごむ)`
 *     → `Heavy Bunny Addiction,うさぎなごむ`。
 * 没有标题作者段的普通多作者列表不合并，避免把真的多个作者误并成一个。
 * @param {string[]} list 已规范化的作者列表
 * @param {string|string[]} titles 完整原标题（可多个）
 * @returns {string[]}
 */
function mergeTitleAuthorFragments(list, titles) {
  let out = dedupeNames(list);
  if (!out.length) return out;
  const pairs = [];
  for (const t of (Array.isArray(titles) ? titles : [titles]).filter(Boolean)) {
    for (const p of extractAuthorPairs(t)) pairs.push(p);
  }
  if (!pairs.length) return out;
  for (const p of pairs) {
    for (const full of [p.outer, p.inner]) {
      const parts = trimName(full).split(' ').filter(Boolean);
      if (parts.length < 2) continue;
      const fullKey = nameKey(full);
      if (!fullKey) continue;
      let merged = false;
      for (let i = 0; i + parts.length <= out.length && !merged; i++) {
        const slice = out.slice(i, i + parts.length);
        if (slice.map(nameKey).join('') !== fullKey) continue;
        out = dedupeNames([...out.slice(0, i), full, ...out.slice(i + parts.length)]);
        merged = true;
      }
      if (merged) continue;
    }
  }
  return out;
}

/**
 * 作品抓取/降噪记忆专用的作者规范化：
 *  1) 先按 splitAuthorTag 去括号、拆「社团(作者)」并去重限长；
 *  2) 再按完整原标题的「[社团 (作者)]」段合并被空格拆开的连续碎片（社团名带空格属于一个作者）。
 * @param {string[]} list 原始作者标签列表
 * @param {string|string[]} titles 完整原标题（可多个）
 * @param {number} [max=10]
 * @returns {string[]}
 */
function normalizeAuthorTagsForTitle(list, titles, max = 10) {
  const limit = Math.max(1, Number(max) || 10);
  // 多取一些候选，避免碎片占满上限导致真正的完整名被截掉。
  const normalized = normalizeAuthorTags(list, Math.max(limit, 20));
  return mergeTitleAuthorFragments(normalized, titles).slice(0, limit);
}

/**
 * 从完整原标题的括号段里提取「社团(作者)」结构（与拆分共用同一套保守过滤）。
 * 只取外层/内层都是单个名字的段（顿号并列的多名字段由 extractAuthorNameGroups 处理）。
 * 只用于把被空格拆开的作者碎片合并回完整名，不登记别名、不当作同一人。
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
 * 从完整原标题的括号段提取独立作者名组（顿号并列时逐个拆开，如「[A、B (C、D)]」→ [A,B,C,D]）。
 * 只用于把名字当独立作者标签补进作品；不判断谁和谁配对、不登记别名/等效关系。
 * 除顿号外的并列符号、期号/纯数字内层、嵌套/残缺括号仍保守跳过。
 * @param {string} title 完整原标题或文件夹名
 * @returns {string[][]}
 */
function extractAuthorNameGroups(title) {
  const out = [];
  const seen = new Set();
  for (const seg of splitNameSegments(String(title || ''))) {
    if (!seg || seg.type !== 'block') continue;
    const content = trimName(seg.text);
    if (!content || isNoiseSegment(content)) continue;
    const m = content.match(INNER_RE);
    if (!m) continue;
    const outerRaw = trimName(m[1]);
    const innerRaw = trimName(m[2]);
    if (outerRaw.length < 2 || innerRaw.length < 2) continue;
    if (OUTER_BRACKET_RE.test(outerRaw) || OUTER_BRACKET_RE.test(innerRaw)) continue;
    if (isNoiseSegment(outerRaw) || isNoiseSegment(innerRaw)) continue;
    if (PURE_NUM_RE.test(innerRaw) || ISSUE_RE.test(outerRaw) || ISSUE_RE.test(innerRaw)) continue;
    if (UNSUPPORTED_MULTI_RE.test(outerRaw) || UNSUPPORTED_MULTI_RE.test(innerRaw)) continue;
    const names = [];
    for (const raw of [...splitAuthorList(outerRaw), ...splitAuthorList(innerRaw)]) {
      if (!raw || isNoiseSegment(raw)) continue;
      const key = simNameKey(raw);
      if (!key || names.some(x => simNameKey(x) === key)) continue;
      names.push(raw);
    }
    if (names.length < 2) continue;
    const sig = names.map(simNameKey).sort().join('||');
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(names);
  }
  return out;
}

/**
 * 只取标题头部（正文开始之前）的「社团 (作者)」括号段作者名，如
 * `[AXZ (あおそら)] 作品名 (ワンピース) [中国翻訳]` → ['AXZ', 'あおそら']。
 * 正文之后的括号（原作/版本/汉化）不参与，避免把作品名或原作名当作者。
 * 漏写右方括号的 `[AXZ (あおそら) 作品名 ...` 由 scanner.splitNameSegments 先补全再切。
 * @param {string} title 完整原标题或文件夹名
 * @returns {string[]}
 */
function leadingAuthorNames(title) {
  const out = [], seen = new Set();
  for (const seg of splitNameSegments(String(title || ''))) {
    if (!seg || seg.type !== 'block') {
      const t = trimName(seg && seg.text);
      if (t && !isNoiseSegment(t)) break; // 正文开始
      continue;
    }
    const content = trimName(seg.text);
    if (!content || isNoiseSegment(content)) continue;
    const m = content.match(INNER_RE);
    if (!m) continue;
    const outerRaw = trimName(m[1]);
    const innerRaw = trimName(m[2]);
    if (outerRaw.length < 2 || innerRaw.length < 2) continue;
    if (OUTER_BRACKET_RE.test(outerRaw) || OUTER_BRACKET_RE.test(innerRaw)) continue;
    if (isNoiseSegment(outerRaw) || isNoiseSegment(innerRaw)) continue;
    if (PURE_NUM_RE.test(innerRaw) || ISSUE_RE.test(outerRaw) || ISSUE_RE.test(innerRaw)) continue;
    if (UNSUPPORTED_MULTI_RE.test(outerRaw) || UNSUPPORTED_MULTI_RE.test(innerRaw)) continue;
    for (const raw of [...splitAuthorList(outerRaw), ...splitAuthorList(innerRaw)]) {
      if (!raw || isNoiseSegment(raw)) continue;
      const key = simNameKey(raw);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(raw);
    }
  }
  return out.slice(0, 10);
}

/**
 * 合并旧版误拆的作者片段：按完整标题作者段取新规则下保留顿号的整名（如「ごん。、黒斎」），
 * 若当前作者列表里正好是它被拆开的各片段（「ごん。」「黒斎」），就合并回整名（放在原最先片段处）。
 * 只处理新规则下整串一个作者名的情况；其它作者与顺序原样保留；幂等。
 * @param {string[]} authors
 * @param {string|string[]} titles
 * @returns {string[]}
 */
function mergeSplitSymbolAuthors(authors, titles) {
  let out = dedupeNames(authors);
  if (!out.length) return out;
  for (const title of (Array.isArray(titles) ? titles : [titles]).filter(Boolean)) {
    for (const names of extractAuthorNameGroups(title)) {
      for (const joined of names) {
        if (!joined || !joined.includes('、')) continue;
        // 新规则下该拆的并列（分隔符两侧都是正常名字字符）不在这里处理。
        if (splitAuthorList(joined).length !== 1) continue;
        const parts = joined.split('、').map(trimName).filter(Boolean);
        if (parts.length < 2) continue;
        const partKeys = parts.map(simNameKey);
        if (partKeys.some(k => !k)) continue;
        const idxs = [];
        for (const k of partKeys) {
          const i = out.findIndex((x, j) => !idxs.includes(j) && simNameKey(x) === k);
          if (i < 0) { idxs.length = 0; break; }
          idxs.push(i);
        }
        if (!idxs.length) continue;
        const joinedKey = simNameKey(joined);
        if (out.some(x => simNameKey(x) === joinedKey)) {
          out = out.filter((_, i) => !idxs.includes(i));
          continue;
        }
        const first = Math.min(...idxs);
        const rest = out.filter((_, i) => !idxs.includes(i));
        out = dedupeNames([...rest.slice(0, first), joined, ...rest.slice(first)]);
      }
    }
  }
  return out;
}

/**
 * 用原标题的「社团(作者)」段把作品缺失的独立作者标签补上：
 *  - 仅当作品已有作者里命中该段中的任一名字（按 simNameKey 精确匹配）时才补其余名字；
 *  - 一个都不认识时不补（避免把作品名/原作名当作者）；
 *  - 顿号并列的多个名字各自作为独立标签按原顺序补齐；不配对、不登记别名、不登记等效关系。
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
  const keys = new Set(out.map(simNameKey).filter(Boolean));
  const list = (Array.isArray(titles) ? titles : [titles]).filter(Boolean);
  const add = name => {
    const k = simNameKey(name);
    if (!k || keys.has(k) || out.length >= limit) return;
    if (blocked && (blocked.has(nameKey(name)) || blocked.has(k))) return;
    keys.add(k);
    out.push(name);
  };
  for (const title of list) {
    for (const names of extractAuthorNameGroups(title)) {
      if (!names.some(n => keys.has(simNameKey(n)))) continue;
      for (const n of names) add(n); // 独立补齐，不做任何配对/别名关联
    }
  }
  return out;
}

/* ---------------- 作者同音异写（假名 ↔ 罗马字）：あおそら ↔ Aosora ---------------- */

// 平假名 → 赫本式罗马字（小写、无空格）基础表与拗音表。
const KANA_BASE = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo',
  や: 'ya', ゆ: 'yu', よ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro',
  わ: 'wa', を: 'o', ん: 'n',
  が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po',
  ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o',
  ゃ: 'ya', ゅ: 'yu', ょ: 'yo', ゎ: 'wa', ゔ: 'vu'
};
const KANA_DIGRAPH = {
  きゃ: 'kya', きゅ: 'kyu', きょ: 'kyo', しゃ: 'sha', しゅ: 'shu', しょ: 'sho',
  ちゃ: 'cha', ちゅ: 'chu', ちょ: 'cho', にゃ: 'nya', にゅ: 'nyu', にょ: 'nyo',
  ひゃ: 'hya', ひゅ: 'hyu', ひょ: 'hyo', みゃ: 'mya', みゅ: 'myu', みょ: 'myo',
  りゃ: 'rya', りゅ: 'ryu', りょ: 'ryo', ぎゃ: 'gya', ぎゅ: 'gyu', ぎょ: 'gyo',
  じゃ: 'ja', じゅ: 'ju', じょ: 'jo', びゃ: 'bya', びゅ: 'byu', びょ: 'byo',
  ぴゃ: 'pya', ぴゅ: 'pyu', ぴょ: 'pyo', ふぁ: 'fa', ふぃ: 'fi', ふぇ: 'fe', ふぉ: 'fo',
  てぃ: 'ti', でぃ: 'di', うぃ: 'wi', うぇ: 'we', うぉ: 'wo',
  ゔぁ: 'va', ゔぃ: 'vi', ゔぇ: 've', ゔぉ: 'vo'
};
const KANA_ONLY_RE = /^[\u3041-\u3096\u30a1-\u30fa\u30fc\s]+$/;
const LATIN_NAME_RE = /^[A-Za-z][A-Za-z .'-]*$/;

/** 纯假名（平假名/片假名/长音符）作者名 → 赫本式罗马字小写；不是纯假名返回 ''。 */
function kanaToRomaji(raw) {
  const s = trimName(raw);
  if (!s || !KANA_ONLY_RE.test(s)) return '';
  const hira = s.replace(/[\u30a1-\u30f6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
  let out = '';
  for (let i = 0; i < hira.length; i++) {
    const ch = hira[i];
    if (/\s/.test(ch)) continue;
    if (ch === 'ー') {
      const prev = out[out.length - 1];
      if (!prev) return '';
      out += prev;
      continue;
    }
    if (ch === 'っ') {
      const r = KANA_DIGRAPH[hira.slice(i + 1, i + 3)] || KANA_BASE[hira[i + 1] || ''] || '';
      if (!r) return '';
      out += r[0];
      continue;
    }
    const two = hira.slice(i, i + 2);
    if (KANA_DIGRAPH[two]) { out += KANA_DIGRAPH[two]; i++; continue; }
    if (KANA_BASE[ch]) { out += KANA_BASE[ch]; continue; }
    return '';
  }
  return out;
}

/** 作者名的读音键：纯假名经赫本罗马字、纯拉丁名去符号转小写；两者读音相同得到同一个键。 */
function readingKeyOf(name) {
  const s = trimName(name);
  if (!s) return '';
  if (KANA_ONLY_RE.test(s)) {
    const r = kanaToRomaji(s);
    return r.length >= 2 ? 'r:' + r : '';
  }
  if (LATIN_NAME_RE.test(s)) {
    const r = s.toLowerCase().replace(/[^a-z]/g, '');
    return r.length >= 2 ? 'r:' + r : '';
  }
  return '';
}

/**
 * 同音异写作者补齐：读音相同（赫本罗马字相等）的假名写法与罗马字写法是同一作者，
 * 出现一种写法时把另一种也补进作者列表（如 あおそら → 同时有 Aosora）。
 *  - 只补「库里已经出现过的写法」（pool），不凭空生成罗马字拼写，不做长音/训令等模糊归并；
 *  - 只把假名写法与罗马字写法互相补齐，不合并同文字体系内的近似写法；
 *  - 只对传入的已有作者补，不连锁扩散；尊重 excludedMeta（blocked）、上限 max；按 simNameKey 去重。
 * @param {string[]} authors 已规范化的作者列表
 * @param {string[]} pool 库内已有作者写法池（按出现次数降序更优先）
 * @param {number} [max=10]
 * @param {string[]|Set<string>} [blocked] 不允许新增的作者名（excludedMeta.authors）
 * @returns {string[]}
 */
function expandReadingAliases(authors, pool, max = 10, blocked = null) {
  const limit = Math.max(1, Number(max) || 10);
  const out = normalizeAuthorTags(authors, limit);
  if (!out.length) return out;
  const blockedKeys = new Set();
  for (const b of (Array.isArray(blocked) ? blocked : (blocked ? [...blocked] : []))) {
    const n = trimName(b);
    if (!n) continue;
    blockedKeys.add(nameKey(n));
    blockedKeys.add(simNameKey(n));
    blockedKeys.add(n.toLowerCase());
  }
  const entries = [];
  for (const raw of (Array.isArray(pool) ? pool : [])) {
    const n = trimName(raw);
    if (!n) continue;
    const key = readingKeyOf(n);
    if (key) entries.push({ name: n, key, kana: KANA_ONLY_RE.test(n) });
  }
  const ownKeys = new Set(out.map(simNameKey).filter(Boolean));
  for (const cur of out.slice()) {
    const ck = readingKeyOf(cur);
    if (!ck) continue;
    const curKana = KANA_ONLY_RE.test(cur);
    for (const e of entries) {
      if (out.length >= limit) return out;
      if (e.key !== ck || e.kana === curKana) continue;
      const ek = simNameKey(e.name);
      if (!ek || ownKeys.has(ek)) continue;
      if (blockedKeys.has(nameKey(e.name)) || blockedKeys.has(ek) || blockedKeys.has(e.name.toLowerCase())) continue;
      ownKeys.add(ek);
      out.push(e.name);
    }
  }
  return out;
}

module.exports = { splitAuthorTag, normalizeAuthorTags, normalizeAuthorTagsForTitle, extractAuthorPairs, extractAuthorNameGroups, leadingAuthorNames, fillAuthorsFromTitle, mergeSplitSymbolAuthors, kanaToRomaji, readingKeyOf, expandReadingAliases };
