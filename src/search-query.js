/* IceDay 后端共享子模块 · search-query.js
 * 搜索查询唯一权威：简单搜索（全文词 AND，支持 -词 排除）与复杂搜索（/标签 + 本地标题文本，支持 - 排除）。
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
 *  hay 供简单搜索（全字段），title 供复杂搜索的无 / 文本段（仅本地文件夹标题名）。 */
let index = { rev: -1, hay: new Map(), title: new Map() };
function resetIndex() { index = { rev: -1, hay: new Map(), title: new Map() }; }

function searchHay(c, store, rev) {
  if (index.rev !== rev) index = { rev, hay: new Map(), title: new Map() };
  const cacheKey = c.id || c; // 正常记录用 id；测试/临时对象没有 id 时按对象身份区分
  if (index.hay.has(cacheKey)) return index.hay.get(cacheKey);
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
    c.folderName, c.code, c.description, c.uploader, ...meta].join(' '));
  index.hay.set(cacheKey, hay);
  return hay;
}

/** 复杂搜索文本段专用检索池：只含本地文件夹标题名（解析后 title、双语 altTitle、原始 folderName），
 *  不含 tags / authors / characters / works / code / description / uploader。 */
function titleHay(c, rev) {
  if (index.rev !== rev) index = { rev, hay: new Map(), title: new Map() };
  const cacheKey = c.id || c;
  if (index.title.has(cacheKey)) return index.title.get(cacheKey);
  const bilingual = splitBilingualTitle(c.title);
  const hay = normSearch([bilingual.title, bilingual.altTitle, c.altTitle, c.folderName].join(' '));
  index.title.set(cacheKey, hay);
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

/** 简单搜索：全字段多词 AND，并支持 -词 排除（词首 '-' 的词不得出现在全字段 hay 中）。
 *  q 可以是原始字符串，也可以是 parseSearchQuery 返回的 simple 解析结果；terms 可复用于 include。 */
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
  const hay = searchHay(c, store, rev);
  if (!include.every(w => hay.includes(w))) return false;
  return exclude.every(w => !hay.includes(w));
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
  const title = titleHay(c, rev);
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
  normSearch, queryTerms, parseSimpleQuery, searchHay, titleHay, parseSearchQuery, matchSimple, matchComplex, resetIndex
};
