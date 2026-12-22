'use strict';

/**
 * 作者别名等效（中括号双名字）：
 * 完整原标题里常见「[社团 (作者)]」「[圈名 (笔名)]」这种中括号内套一层括号的作者段。
 * 只要其中一个名字命中了本地作者库或本次抓取到的作者名，就认定两个名字是同一作者：
 *  - 把另一个名字补进该作者名下全部作品的 authors（只补缺，不覆盖已有写法）；
 *  - 在等效标签（store.addEquivalentGroup）登记两者搜索等效——不是合并，不折叠写入；
 *  - 搜索任一个名字都能搜到只标了另一个名字的作品（searchHay 通过 aliasesOf 展开）。
 * 匹配只认归一后完全相等（nameKey），不做模糊包含，宁可不做也不误配。
 * 严格 1:1 配对（防漫刊合集/多作者误配）：等效组只允许两个名字；一个名字在候选里
 * 只要出现过 ≥2 个不同配对对象就整组判歧义跳过（不链式合并、不扩组），因为漫刊/合集
 * 常有多个作者，超过两个名字基本不是同一作者；一般而言一个作者只有一个别名。
 * 独立模块：读写数据由调用方（store 实时钩子 / 存量回填脚本）负责落盘。
 */

const { nameKey, splitNameSegments, isNoiseSegment } = require('./scanner');

// 并列多作者常见分隔符：A、B / A, B / A & B / A×B / A+B / A/B。宁可跳过也不把多人当一人。
const MULTI_NAME_RE = /[、,，/／×＋+&＆]/;
// 杂志/期号形态（如「COMIC プルメロ 2013年7月號」「コミックゼロス #62」），不是作者名。
const ISSUE_RE = /\d{4}\s*年|\d{1,2}\s*月\s*[号號]|vol\.?\s*\d+|#\s*\d+/i;
const BRACKET_CHAR_RE = /[\[\]【】()（）{}〔〕]/;
const INNER_RE = /^(.*?)[（(]([^()（）]+)[)）]\s*$/;

/**
 * 从完整原标题中提取「中括号内两个名字」作者段：[外层 (内层)]。
 * 保守过滤：汉化组/翻译说明/批次号/分级版本等噪音段、纯数字内层、外层再套括号、
 * 并列多名字（A、B / A, B）一律跳过，避免把社团名或多人并列误配成别名。
 * @returns {{outer:string, inner:string}[]}
 */
function extractAuthorPairs(title) {
  const out = [];
  const seen = new Set();
  for (const seg of splitNameSegments(String(title || ''))) {
    if (!seg || seg.type !== 'block') continue;
    const content = String(seg.text || '').replace(/\s+/g, ' ').trim();
    if (!content || isNoiseSegment(content)) continue;
    const m = content.match(INNER_RE);
    if (!m) continue;
    const outer = String(m[1] || '').trim();
    const inner = String(m[2] || '').trim();
    if (!outer || !inner || outer.length < 2 || inner.length < 2) continue;
    if (BRACKET_CHAR_RE.test(outer) || BRACKET_CHAR_RE.test(inner)) continue;
    if (isNoiseSegment(outer) || isNoiseSegment(inner)) continue;
    // 「黄金紳士倶楽部 (41)」这类内层是期数/序号，不是作者名。
    if (/^\d{1,4}$/.test(inner)) continue;
    // 杂志期号形态（「COMIC プルメロ 2013年7月號」）不是作者名。
    if (ISSUE_RE.test(outer) || ISSUE_RE.test(inner)) continue;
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

/** 本地作者写法统计：nameKey -> Map(原始写法 -> 出现次数)，跳过失联与合集本体。 */
function buildAuthorIndex(comics) {
  const map = new Map();
  for (const c of (Array.isArray(comics) ? comics : [])) {
    if (!c || c.lost || c.isBundle) continue;
    for (const a of (Array.isArray(c.authors) ? c.authors : [])) {
      const raw = String(a || '').trim();
      const k = nameKey(raw);
      if (!k) continue;
      let forms = map.get(k);
      if (!forms) { forms = new Map(); map.set(k, forms); }
      forms.set(raw, (forms.get(raw) || 0) + 1);
    }
  }
  return map;
}

/**
 * 同一作者名（归一后的 key）在本地库中出现最多的写法；没有时退回原标题写法。
 * 带括号/残缺括号的历史脏写法（如「wakamaker(」「(しおこんぶ)」）不作为补全写法，
 * 优先使用库中不带括号的干净写法，其次用原标题里的字面写法。
 */
function chooseForm(index, key, fallback) {
  const fb = String(fallback || '').trim();
  const forms = index && index.get(key);
  if (!forms || !forms.size) return fb;
  const clean = [...forms.entries()].filter(([form]) => !/[\[\]()（）【】{}〔〕]/.test(form));
  const pool = clean.length ? clean : [];
  if (!pool.length) return fb;
  let best = '', bestCount = -1, bestLen = 0;
  for (const [form, n] of pool) {
    const len = form.length;
    if (n > bestCount || (n === bestCount && len < bestLen)) { best = form; bestCount = n; bestLen = len; }
  }
  return best || fb;
}

/** 无序作者对签名（按归一 key）。 */
function pairSig(ko, ki) { return ko < ki ? ko + '||' + ki : ki + '||' + ko; }

/**
 * 歧义作者名：严格 1:1，一个名字只能有一个配对对象；只要它在候选对里
 * 与 ≥2 个不同名字配对过，就判为歧义，涉及它的对全部跳过。
 * 这样既拦住「多作者社团/漫刊合集」（一个圈名配多个作者），也拦住链式扩组
 * （A↔B、A↔C 把三个名字串成一组）；宁可不做也不把不同作者串在一起。
 * @param {{outer:string, inner:string}[]} pairs 已命中的候选对
 * @returns {Set<string>} 歧义的 nameKey 集合
 */
function ambiguousNamesFrom(pairs) {
  const partners = new Map();
  const seen = new Set();
  for (const p of (Array.isArray(pairs) ? pairs : [])) {
    if (!p) continue;
    const ko = nameKey(p.outer), ki = nameKey(p.inner);
    if (!ko || !ki || ko === ki) continue;
    const sig = pairSig(ko, ki);
    if (seen.has(sig)) continue;
    seen.add(sig);
    if (!partners.has(ko)) partners.set(ko, new Set());
    partners.get(ko).add(ki);
    if (!partners.has(ki)) partners.set(ki, new Set());
    partners.get(ki).add(ko);
  }
  const amb = new Set();
  for (const [k, set] of partners) if (set.size > 1) amb.add(k);
  return amb;
}

/** 过滤掉涉及歧义名字的配对（宁可不做，不要错配）。 */
function filterUnambiguousPairs(pairs, ambiguous) {
  return (Array.isArray(pairs) ? pairs : []).filter(p => {
    if (!p) return false;
    const ko = nameKey(p.outer), ki = nameKey(p.inner);
    if (!ko || !ki || ko === ki) return false;
    return !ambiguous.has(ko) && !ambiguous.has(ki);
  });
}

/** 作品手工排除的作者（excludedMeta.authors）：既有精确小写比对，也有归一比对。 */
function excludedSetOf(c) {
  const ex = c && c.excludedMeta && Array.isArray(c.excludedMeta.authors) ? c.excludedMeta.authors : [];
  const set = new Set();
  for (const x of ex) {
    const s = String(x || '').trim();
    if (!s) continue;
    set.add(s.toLowerCase());
    const k = nameKey(s);
    if (k) set.add(k);
  }
  return set;
}

/** 实时抓取时读作者索引（按数据版本缓存，避免批量抓取每部都全库重建）。 */
function getAuthorIndex(store) {
  const cache = store && store._authorAliasIndex;
  if (cache && cache.rev === store.revision && cache.comics === store.data.comics) return cache.map;
  const map = buildAuthorIndex(store.data.comics);
  store._authorAliasIndex = { rev: store.revision, comics: store.data.comics, map };
  return map;
}

function invalidateIndex(store) {
  if (store) delete store._authorAliasIndex;
}

/**
 * 对已确认命中的作者对执行补全 + 登记等效（纯逻辑，不落盘）。
 * @param {object[]} comics 作品数组
 * @param {{outer:string, inner:string}[]} pairs 已命中的作者段
 * @param {{index?:Map, addGroup?:(field:string,a:string,b:string)=>boolean}} opts
 * @returns {{added:number, changedComics:number, groups:number, pairs:{a:string,b:string}[]}}
 */
function applyPairsToComics(comics, pairs, opts = {}) {
  const index = opts.index || buildAuthorIndex(comics);
  const addGroup = typeof opts.addGroup === 'function' ? opts.addGroup : null;
  const prepared = [];
  const seen = new Set();
  for (const p of (Array.isArray(pairs) ? pairs : [])) {
    if (!p) continue;
    const ko = nameKey(p.outer), ki = nameKey(p.inner);
    if (!ko || !ki || ko === ki) continue;
    const sig = pairSig(ko, ki);
    if (seen.has(sig)) continue;
    seen.add(sig);
    const formA = chooseForm(index, ko, p.outer);
    const formB = chooseForm(index, ki, p.inner);
    if (!formA || !formB || nameKey(formA) === nameKey(formB)) continue;
    prepared.push({ ko, ki, formA, formB });
  }
  const result = { added: 0, changedComics: 0, groups: 0, pairs: [] };
  for (const pr of prepared) {
    if (addGroup && addGroup('authors', pr.formA, pr.formB)) {
      result.groups++;
      result.pairs.push({ a: pr.formA, b: pr.formB });
    }
  }
  if (!prepared.length || !Array.isArray(comics)) return result;
  for (const c of comics) {
    if (!c || c.lost || c.isBundle) continue;
    const arr = c.authors;
    if (!Array.isArray(arr) || !arr.length) continue;
    const keys = new Set();
    for (const a of arr) { const k = nameKey(a); if (k) keys.add(k); }
    const ex = excludedSetOf(c);
    let touched = false;
    for (const pr of prepared) {
      const hasA = keys.has(pr.ko), hasB = keys.has(pr.ki);
      if (hasA === hasB) continue; // 两个都有，或两个都没有：不动
      const missKey = hasA ? pr.ki : pr.ko;
      const missForm = hasA ? pr.formB : pr.formA;
      if (keys.has(missKey)) continue;
      if (ex.size && (ex.has(missKey) || ex.has(missForm.toLowerCase()))) continue; // 尊重手工排除
      if (arr.length >= 10) continue; // 与 applyMetadata 的作者数量上限一致
      arr.push(missForm);
      keys.add(missKey);
      result.added++;
      touched = true;
    }
    if (touched) result.changedComics++;
  }
  return result;
}

/** 全库候选作者对里的歧义名字集合（按数据版本缓存，避免批量抓取逐部重建）。 */
function getAmbiguousNames(store, index) {
  const cache = store && store._authorAliasAmbiguity;
  if (cache && cache.rev === store.revision && cache.comics === store.data.comics) return cache.set;
  const pairs = [];
  for (const c of (store.data.comics || [])) {
    if (!c || c.lost || c.isBundle || !c.folderName) continue;
    for (const p of extractAuthorPairs(c.folderName)) {
      const ko = nameKey(p.outer), ki = nameKey(p.inner);
      if (!ko || !ki || ko === ki) continue;
      if (index.has(ko) || index.has(ki)) pairs.push(p);
    }
  }
  const set = ambiguousNamesFrom(pairs);
  store._authorAliasAmbiguity = { rev: store.revision, comics: store.data.comics, set };
  return set;
}

/**
 * 抓取写入后的实时钩子（由 metadata.applyMetadata 末尾调用）：
 * 用抓取到的完整原标题 + 本次抓取作者名 / 本地作者库判定双名字作者段，命中即补全并登记等效。
 */
function applyAfterFetch(comic, meta) {
  let store;
  try { store = require('./store'); } catch (_) { return null; }
  if (!store || !store.data || !Array.isArray(store.data.comics)) return null;
  if (typeof store.addEquivalentGroup !== 'function') return null;
  const title = (meta && meta.title) || (comic && comic.folderName) || (comic && comic.title) || '';
  const pairs = extractAuthorPairs(title);
  if (!pairs.length) return null;
  const index = getAuthorIndex(store);
  const fetched = new Set();
  for (const a of (meta && Array.isArray(meta.authors) ? meta.authors : [])) {
    for (const part of String(a || '').split(/[、,，]/)) {
      const k = nameKey(part);
      if (k) fetched.add(k);
    }
  }
  const rawQualified = [];
  for (const p of pairs) {
    const ko = nameKey(p.outer), ki = nameKey(p.inner);
    if (!ko || !ki || ko === ki) continue;
    if (index.has(ko) || index.has(ki) || fetched.has(ko) || fetched.has(ki)) rawQualified.push(p);
  }
  if (!rawQualified.length) return null;
  // 歧义保护：全库里同一名字配对过多个不同名字（多作者社团/合集）时不做等效认定。
  const ambiguous = getAmbiguousNames(store, index);
  const qualified = filterUnambiguousPairs(rawQualified, ambiguous);
  if (!qualified.length) return null;
  const r = applyPairsToComics(store.data.comics, qualified, {
    index,
    addGroup: (field, a, b) => store.addEquivalentGroup(field, a, b)
  });
  if (r.added || r.groups) {
    invalidateIndex(store);
    if (typeof store.saveSoon === 'function') store.saveSoon();
  }
  return r;
}

/**
 * 存量回填（单轮，不做连锁扩散）：以当前本地作者库为命中依据，
 * 扫描所有作品完整标题里的 [A (B)] 段，命中即登记等效并给作者名下全部作品补名字。
 * @returns {{pairs:number, groups:number, added:number, changedComics:number, qualified:{outer:string,inner:string}[]}}
 */
function backfillAuthorAliases(comics, equivalentTags) {
  const list = Array.isArray(comics) ? comics : [];
  const index = buildAuthorIndex(list);
  const rawPairs = [];
  for (const c of list) {
    if (!c || c.lost || c.isBundle) continue;
    const title = c.folderName || c.title || '';
    if (!title) continue;
    for (const p of extractAuthorPairs(title)) {
      const ko = nameKey(p.outer), ki = nameKey(p.inner);
      if (!ko || !ki || ko === ki) continue;
      if (index.has(ko) || index.has(ki)) rawPairs.push(p);
    }
  }
  // 歧义名字（多作者社团/合集）不参与等效认定，避免把不同作者串成一个组。
  const ambiguous = ambiguousNamesFrom(rawPairs);
  const pairs = filterUnambiguousPairs(rawPairs, ambiguous);
  // 等效组登记器（纯数组，不依赖 store 实例）
  const groups = Array.isArray(equivalentTags) ? equivalentTags : [];
  const addGroup = (field, a, b) => addEquivalentToArray(groups, field, a, b);
  const r = applyPairsToComics(list, pairs, { index, addGroup });
  return {
    ...r,
    qualified: rawPairs,
    used: pairs,
    skippedAmbiguous: rawPairs.length - pairs.length,
    ambiguousNames: [...ambiguous],
    equivalentTags: groups
  };
}

/**
 * 登记一对等效名字（严格 1:1）：只有两个名字都不属于任何已有组时才新增一组。
 * 任一名字已有配对对象，或一对名字落在两个不同组里，一律拒绝，绝不合并扩组
 * （防止漫刊合集/多作者被链式串成三人以上等效组）。返回是否新增了一组。
 */
function addEquivalentToArray(groups, field, a, b) {
  const ka = nameKey(a), kb = nameKey(b);
  if (!ka || !kb || ka === kb) return false;
  for (const g of groups) {
    if (!g || g.field !== field || !Array.isArray(g.names)) continue;
    if (g.names.some(n => { const k = nameKey(n); return k === ka || k === kb; })) return false;
  }
  groups.push({ field, names: [a, b], createdAt: new Date().toISOString() });
  return true;
}

module.exports = {
  extractAuthorPairs,
  buildAuthorIndex,
  applyPairsToComics,
  applyAfterFetch,
  backfillAuthorAliases,
  addEquivalentToArray,
  ambiguousNamesFrom,
  filterUnambiguousPairs
};
