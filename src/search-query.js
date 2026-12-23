/* IceDay 后端共享子模块 · search-query.js
 * 搜索查询唯一权威：简单搜索（全文词 AND）与复杂搜索（/标签 + 本地标题文本交集）。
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

function queryTerms(q) {
  // 纯标点关键词归一化后会变空，此时退回字面匹配，别突然放开成全库。
  return (normSearch(q) || String(q ?? '').toLowerCase().trim()).split(' ').filter(Boolean);
}

/** 简单搜索：全字段多词 AND，保持原有行为逐字不变。 */
function matchSimple(c, q, terms = null, store = null, rev = 0) {
  if (!q) return true;
  const hay = searchHay(c, store, rev);
  return (terms || queryTerms(q)).every(w => hay.includes(w));
}

/** 运算符号仅 / 与 +（普通标点如，、&、-、＋ 等都不算）：
 *  / 开头的段为标签条件（tags 字段按规范化 key 精确匹配，含别名）；
 *  其余段为标题文本条件（只搜本地文件夹标题名，不扫元数据字段）；
 *  + 表示交集（所有条件 AND）。无任何运算符号即 simple，原样走简单搜索。 */
function parseSearchQuery(q) {
  const raw = String(q ?? '');
  if (!raw.includes('/') && !raw.includes('+')) return { mode: 'simple', q: raw, clauses: [] };
  const clauses = [];
  const pushText = s => {
    const text = s.trim();
    const terms = (normSearch(text) || text.toLowerCase().trim()).split(' ').filter(Boolean);
    if (terms.length) clauses.push({ kind: 'text', text, terms });
  };
  const pushTag = s => { const text = s.trim(); if (text) clauses.push({ kind: 'tag', text }); };
  // 按 + 切交集段；段内每个 / 之后的内容一律是标签，/ 之前是标题文本。
  for (const seg of raw.split('+')) {
    let rest = seg.trim(), tagMode = false;
    while (rest) {
      const i = rest.indexOf('/');
      if (i < 0) { tagMode ? pushTag(rest) : pushText(rest); break; }
      const before = rest.slice(0, i);
      if (before) tagMode ? pushTag(before) : pushText(before);
      tagMode = true;
      rest = rest.slice(i + 1);
    }
  }
  // 纯符号 / 空标签段：没有任何有效条件时退回简单搜索，绝不放开成全库。
  return clauses.length ? { mode: 'complex', q: raw, clauses } : { mode: 'simple', q: raw, clauses: [] };
}

/** 复杂搜索：所有条件交集。c.tags 由调用方经 store.withBundleTags 派生（合集继承标签）。 */
function matchComplex(c, parsed, store, rev) {
  const title = titleHay(c, rev);
  let tagKeys = null;
  for (const cl of parsed.clauses) {
    if (cl.kind === 'tag') {
      if (tagKeys === null) {
        tagKeys = new Set();
        for (const t of (c.tags || [])) {
          const k = store.canonicalKey('tags', t);
          if (k) tagKeys.add(k);
        }
      }
      const want = store.canonicalKey('tags', cl.text);
      if (!want || !tagKeys.has(want)) return false;
    } else {
      for (const w of cl.terms) if (!title.includes(w)) return false;
    }
  }
  return true;
}

module.exports = {
  normSearch, queryTerms, searchHay, titleHay, parseSearchQuery, matchSimple, matchComplex, resetIndex
};
