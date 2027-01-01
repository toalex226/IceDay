/* IceDay 后端共享子模块 · search-query.js
 * 搜索查询唯一权威：简单搜索（全文词 AND，支持 -词 排除；禁漫号字段只做 1:1 精确匹配、不参与包含）
 * 与复杂搜索（/标签 + 本地标题文本，支持 - 排除）。
 * 纯本地解析与匹配，不联网、不读写 data；store 由调用方显式传入，避免与 api-shared 循环依赖。
 */
'use strict';

const { splitBilingualTitle } = require('./util');
const { toSimplified } = require('./zh-convert');
const { tagKey } = require('./tag-normalize');

/** 搜索归一化：NFKC 把全角问号/英数字/半角片假名折成统一写法，再去掉标点与符号
 *  （「」、？/?、・、_、[] 等），折叠空白并小写。
 *  同一系列的分册标题常混用全角「？」与半角「?」、有无引号、有无副标题，
 *  逐字包含匹配会把「搜索完整标题」变成只命中其中一部，所以两边都要归一化。 */
function normSearch(v) {
  return toSimplified(String(v ?? '').normalize('NFKC')).toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, '').replace(/\s+/g, ' ').trim();
}

/** 搜索原文归一化是长库查询的主要 CPU 开销：同一部作品只在数据版本变化后重算。
 *  hay 供简单搜索（全字段），title 供复杂搜索的无 / 文本段（仅本地文件夹标题名），
 *  codes 供纯数字禁漫号词的 1:1 精确匹配。 */
let index = { rev: -1, hay: new Map(), title: new Map(), codes: new Map(), field: new Map() };
function resetIndex() { index = { rev: -1, hay: new Map(), title: new Map(), codes: new Map(), field: new Map() }; }
function ensureIndex(rev) {
  if (index.rev !== rev) index = { rev, hay: new Map(), title: new Map(), codes: new Map(), field: new Map() };
  return index;
}
/** 搜索栏字段白名单：与详情页四类标签一一对应（作者/原作/登场人物/分类标签）。 */
const SEARCH_FIELD_KEYS = ['authors', 'works', 'characters', 'tags'];

/** 禁漫号词判定与 1:1 比较键：纯数字（可带 JM 前缀）的词按禁漫号查询处理，
 *  只与 code 精确相等比较，不做子串包含/模糊匹配；键只去首尾空白、JM 前缀与前导零。 */
function isCodeTerm(w) {
  return /^(?:jm)?\d+$/i.test(String(w ?? '').trim());
}
function codeKey(v) {
  return String(v ?? '').trim().replace(/^JM/i, '').replace(/^0+(?=\d)/, '');
}

const escRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 本地文件夹名约定为「标题_禁漫号」或「标题_第N話_禁漫号」：进入包含匹配前必须剥掉末尾禁漫号，
 *  否则搜「2」会因 `_1490202` 这类后缀命中；标题本身含的数字保留。 */
function folderTitleText(c) {
  const raw = String((c && c.folderName) || '');
  if (!raw) return '';
  const cands = [...new Set([String((c && c.code) || '').trim(), codeKey(c && c.code)].filter(Boolean))];
  // 无 code 字段的历史记录：按命名约定兜底识别末尾 3~10 位禁漫号（与 scanner 解析口径一致）
  if (!cands.length) {
    const m = /(?:[_\-]|^)(?:JM)?(\d{3,10})\s*$/i.exec(raw);
    if (m) cands.push(m[1]);
  }
  for (const code of cands) {
    const re = new RegExp('(?:[_\\-\\s]*第\\s*\\d+\\s*[話话章回卷])?[\\s_\\-]*' + escRe(code) + '\\s*$', 'i');
    if (re.test(raw)) return raw.replace(re, '').trim();
  }
  return raw;
}

/** 作品（含合集成员）的禁漫号精确键集合：普通作品取自身 code；合集壳没有 code，
 *  取成员的 code（成员不单独显示，搜成员禁漫号要能找到所属合集）。只用于 1:1 精确比较。 */
function codeKeysOf(c, store, rev) {
  const idx = ensureIndex(rev);
  const cacheKey = c.id || c;
  if (idx.codes.has(cacheKey)) return idx.codes.get(cacheKey);
  const keys = new Set();
  const own = codeKey(c.code);
  if (own) keys.add(own);
  if (c.isBundle && Array.isArray(c.bundleIds) && store && typeof store.comic === 'function') {
    for (const id of c.bundleIds) {
      const m = store.comic(id);
      const k = m && codeKey(m.code);
      if (k) keys.add(k);
    }
  }
  idx.codes.set(cacheKey, keys);
  return keys;
}

/** 合集的可检索文本：成员只在合集详情里单独列出，但搜成员的分册标题、简介时
 *  应能找到所属合集（合集壳本身没有 code / folderName）。
 *  只并入标题等文本，不并入禁漫号（成员 code 由 codeKeysOf 做 1:1 精确匹配）；
 *  成员的 tags/authors 等元数据仍由 store.withBundleTags 统一派生，避免绕过别名与无效标签库口径。
 *  store 缺省或成员缺失时安全跳过。 */
function bundleMemberTexts(c, store, titleOnly = false) {
  if (!c || !c.isBundle || !Array.isArray(c.bundleIds) || !store || typeof store.comic !== 'function') return [];
  const out = [];
  for (const id of c.bundleIds) {
    const m = store.comic(id);
    if (!m) continue;
    const b = splitBilingualTitle(m.title);
    out.push(b.title, b.altTitle, m.altTitle, folderTitleText(m));
    if (!titleOnly) out.push(m.description, m.uploader);
  }
  return out;
}

function searchHay(c, store, rev) {
  const idx = ensureIndex(rev);
  const cacheKey = c.id || c; // 正常记录用 id；测试/临时对象没有 id 时按对象身份区分
  if (idx.hay.has(cacheKey)) return idx.hay.get(cacheKey);
  // 双语标题：中文主名和日文原名分别进检索池，两个名字都能搜到；
  // 用空格隔开而不是整串归一，避免归一化去掉竖线后产生跨段误命中。
  const bilingual = splitBilingualTitle(c.title);
  // 元数据展开：原文 + 别名解析后的规范写法 + 该规范标签的所有别名（如「扶她」展开出「扶他」），
  // 这样搜索框搜别名能命中只标了规范标签的作品；后续统一 normSearch 归一大小写/标点。
  const meta = [];
  for (const f of ['tags', 'authors', 'characters', 'works']) {
    for (const v of (c[f] || [])) {
      const raw = String(v ?? '');
      if (!raw) continue;
      meta.push(raw);
      const resolved = store.resolveAlias(f, raw);
      if (resolved && resolved !== raw) meta.push(resolved);
      for (const a of store.aliasesOf(f, resolved || raw)) meta.push(a);
    }
  }
  const hay = normSearch([bilingual.title, bilingual.altTitle, c.altTitle,
    folderTitleText(c), c.description, c.uploader, ...meta, ...bundleMemberTexts(c, store)].join(' '));
  idx.hay.set(cacheKey, hay);
  return hay;
}

/** 复杂搜索文本段专用检索池：只含本地文件夹标题名（解析后 title、双语 altTitle、剥离禁漫号后的 folderName），
 *  不含 tags / authors / characters / works / code / description / uploader；
 *  合集额外并入成员的标题文本，便于按分册标题搜到合集。 */
function titleHay(c, rev, store = null) {
  const idx = ensureIndex(rev);
  const cacheKey = c.id || c;
  if (idx.title.has(cacheKey)) return idx.title.get(cacheKey);
  const bilingual = splitBilingualTitle(c.title);
  const hay = normSearch([bilingual.title, bilingual.altTitle, c.altTitle, folderTitleText(c),
    ...bundleMemberTexts(c, store, true)].join(' '));
  idx.title.set(cacheKey, hay);
  return hay;
}

/** 简单搜索分词：按空白切词；词首 ASCII '-' 的词进 exclude（全字段 hay 里不得出现），其余进 include。
 *  连字符只在词首才是排除运算符，普通词里的连字符（如 Re-零）仍按旧规则被归一化去掉而不拆词。 */
function parseSimpleQuery(raw) {
  const s = String(raw ?? '');
  const include = [], exclude = [];
  for (const tok of s.trim().split(/\s+/).filter(Boolean)) {
    let neg = false, body = tok;
    if (tok.length > 1 && tok[0] === '-') { neg = true; body = tok.slice(1); }
    const words = normSearch(body).split(' ').filter(Boolean);
    for (const w of words) (neg ? exclude : include).push(w);
  }
  // 纯标点关键词归一化后会变空，此时退回字面匹配，别突然放开成全库。
  if (!include.length && !exclude.length) {
    const lit = s.toLowerCase().trim();
    if (lit) include.push(lit);
  }
  return { include, exclude };
}

function queryTerms(q) {
  return parseSimpleQuery(q).include;
}

/** 简单搜索：全字段多词 AND，并支持 -词 排除（词首 '-' 的词不得命中）。
 *  命中条件 = 禁漫号 1:1 精确相等（纯数字/可带 JM 前缀的词，合集含成员 code）
 *  或 其余字段（标题/标签/作者/简介/去号后的文件夹标题等）包含该词；
 *  禁漫号本身不参与包含匹配：搜「2」会命中名字含 2 的作品与 code 恰好为 2 的作品，
 *  但不会仅因 code 为 12/20/1490202 而命中。q 可以是原始字符串，也可以是
 *  parseSearchQuery 返回的 simple 解析结果；terms 可复用于 include。 */
function matchSimple(c, q, terms = null, store = null, rev = 0) {
  if (!q) return true;
  let parsed;
  if (typeof q === 'object') parsed = q;
  else {
    const p = parseSearchQuery(q);
    parsed = p.mode === 'complex' ? parseSimpleQuery(q) : p;
  }
  if (parsed && parsed.mode === 'complex') parsed = parseSimpleQuery(parsed.q);
  const include = Array.isArray(terms) ? terms : (parsed.include || []);
  const exclude = parsed.exclude || [];
  const needCodes = include.some(isCodeTerm) || exclude.some(isCodeTerm);
  const codes = needCodes ? codeKeysOf(c, store, rev) : null;
  const hit = w => ((isCodeTerm(w) && codes.has(codeKey(w))) || searchHay(c, store, rev).includes(w));
  if (!include.every(hit)) return false;
  return exclude.every(w => !hit(w));
}

/** 指定字段的检索池：原文 + 别名解析后的规范写法 + 规范标签的全部别名，
 *  与 searchHay 的元数据展开同口径；按字段与数据版本缓存，避免长库逐条重算。 */
function fieldHay(c, field, store, rev) {
  const idx = ensureIndex(rev);
  if (!idx.field.has(field)) idx.field.set(field, new Map());
  const sub = idx.field.get(field);
  const cacheKey = c.id || c;
  if (sub.has(cacheKey)) return sub.get(cacheKey);
  const parts = [];
  for (const v of (c[field] || [])) {
    const raw = String(v ?? '');
    if (!raw) continue;
    parts.push(raw);
    const resolved = store?.resolveAlias?.(field, raw);
    if (resolved && resolved !== raw) parts.push(resolved);
    for (const a of (store?.aliasesOf?.(field, resolved || raw) || [])) parts.push(a);
  }
  const hay = normSearch(parts.join(' '));
  sub.set(cacheKey, hay);
  return hay;
}

/** 搜索栏字段包含匹配：只在指定字段内做归一化包含（沿用简单搜索的多词 AND 与 -词 排除）。
 *  字段模式不做禁漫号 1:1 精确匹配、不触发 / 与 + 复杂语法；非法字段回落简单搜索。 */
function matchField(c, q, field, store, rev = 0) {
  if (!q) return true;
  if (!SEARCH_FIELD_KEYS.includes(field)) return matchSimple(c, q, null, store, rev);
  const parsed = parseSimpleQuery(q);
  const hay = fieldHay(c, field, store, rev);
  if (!parsed.include.every(w => hay.includes(w))) return false;
  return parsed.exclude.every(w => !hay.includes(w));
}

/** 搜索查询解析唯一入口。
 *  - 无 / 且无 +：simple 模式，按空白切词，词首 - 为排除词（匹配全字段）；
 *  - 含 / 或 +：complex 模式，+ 与 - 是并列运算符（+ 包含、- 排除，可连续/可缺省前项），
 *    每段内 / 之后是标签条件（规范化 key 精确匹配，含别名），/ 之前是标题文本条件（只搜本地文件夹标题名）；
 *  - -/标签 排除该标签，-文本 排除本地标题含该文本的作品（neg 子句取反）；
 *  - 纯符号/空段/没有任何有效条件时退回 simple，绝不放开成全库。 */
function parseSearchQuery(q) {
  const raw = String(q ?? '');
  if (!raw.includes('/') && !raw.includes('+')) {
    const sp = parseSimpleQuery(raw);
    return { mode: 'simple', q: raw, clauses: [], include: sp.include, exclude: sp.exclude };
  }
  const clauses = [];
  const pushText = (s, neg) => {
    const text = s.trim();
    if (!text) return;
    const terms = (normSearch(text) || text.toLowerCase().trim()).split(' ').filter(Boolean);
    if (terms.length) clauses.push({ kind: 'text', neg: !!neg, text, terms });
  };
  const pushTag = (s, neg) => { const text = s.trim(); if (text) clauses.push({ kind: 'tag', neg: !!neg, text }); };
  // 先把 + / - 当并列运算符切成带包含/排除符号的片段；段内再按 / 区分标题文本与标签。
  const parts = [];
  let cur = '', neg = false;
  const flush = () => { if (cur.trim()) parts.push({ seg: cur, neg }); cur = ''; };
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '+' || ch === '-') { flush(); neg = ch === '-'; }
    else cur += ch;
  }
  flush();
  for (const part of parts) {
    let rest = part.seg.trim(), tagMode = false;
    while (rest) {
      const i = rest.indexOf('/');
      if (i < 0) { tagMode ? pushTag(rest, part.neg) : pushText(rest, part.neg); break; }
      const before = rest.slice(0, i);
      if (before) tagMode ? pushTag(before, part.neg) : pushText(before, part.neg);
      tagMode = true;
      rest = rest.slice(i + 1);
    }
  }
  if (clauses.length) return { mode: 'complex', q: raw, clauses };
  const sp = parseSimpleQuery(raw);
  return { mode: 'simple', q: raw, clauses: [], include: sp.include, exclude: sp.exclude };
}

/** 复杂搜索：所有子句都要命中；neg 子句要求「不命中」（标签按 canonicalKey 含别名与合集继承标签，
 *  文本只在 titleHay 里按全部 terms 命中判定，排除文本时也只按本地标题排除、不扫元数据）。 */
function matchComplex(c, parsed, store, rev) {
  const title = titleHay(c, rev, store);
  let tagKeys = null;
  const getTagKeys = () => {
    if (tagKeys !== null) return tagKeys;
    tagKeys = new Set();
    for (const t of (c.tags || [])) {
      const k = store.canonicalKey('tags', t);
      if (k) tagKeys.add(k);
    }
    return tagKeys;
  };
  for (const cl of parsed.clauses) {
    let hit;
    if (cl.kind === 'tag') {
      const want = store.canonicalKey('tags', cl.text);
      hit = !!(want && getTagKeys().has(want));
    } else {
      hit = cl.terms.every(w => title.includes(w));
    }
    if (cl.neg ? hit : !hit) return false;
  }
  return true;
}

module.exports = {
  SEARCH_FIELD_KEYS, normSearch, queryTerms, parseSimpleQuery, searchHay, titleHay, fieldHay,
  parseSearchQuery, matchSimple, matchField, matchComplex, resetIndex
};
