'use strict';

/**
 * 标签规范化与相似检测（纯函数，无三方依赖）。
 *
 * 核心思想：把「标签展示名」和「标签身份（规范化键）」分开。
 *  - tagKey：确定性归一（NFKC 全半角、大小写、空白、括号/标点等装饰符号）。
 *    「（松果）」与「松果」、「NTR」与「ntr」的 key 相同，读取层据此自动视作同一个标签。
 *  - 语义差异（如「扶他」/「扶她」）无法自动判断，由别名表人工合并，这里只负责找出疑似重复供人确认。
 */

const { toSimplified } = require('./zh-convert');

const META_FIELDS = ['tags', 'authors', 'characters', 'works'];

/**
 * 标签规范化键：
 *  - NFKC 统一全角/半角；
 *  - 小写（NTR / ntr 视为同一标签）；
 *  - 去掉 Unicode 标点与符号（括号、引号、书名号、间隔号、下划线等）及所有空白。
 * 纯符号标签（如 ♥ / ★）去符号后为空，退化为原文小写，绝不能都变成空串而互相合并。
 */
function tagKey(raw) {
  // 繁简归一放在 NFKC 之后、去标点之前：只影响匹配键，「後宮」与「后宫」同键；展示名保持原文。
  const s = toSimplified(String(raw == null ? '' : raw).normalize('NFKC').trim());
  if (!s) return '';
  const stripped = s.toLowerCase().replace(/[\p{P}\p{S}]/gu, '').replace(/[\s\u3000]+/g, '');
  if (stripped) return stripped;
  return 'sym:' + s.toLowerCase().replace(/\s+/g, ' ');
}

/** 受限编辑距离：超过 limit 立即返回 limit + 1，避免长标签全量计算。 */
function editDistance(a, b, limit = 99) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  if (Math.abs(m - n) > limit) return limit + 1;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > limit) return limit + 1;
    prev = cur;
  }
  return prev[n];
}

/**
 * 无效标签（黑名单）专用匹配键：严格 1:1 同名匹配。
 *
 * 只去除首尾空白（输入/存储时不可见的脏空格），其余逐字符完全一致：
 * 不做全半角、繁简、大小写、标点、内部空白任何归一，也不做包含 / 前后缀 / 模糊匹配。
 * 「ntr?」只匹配「ntr?」，绝不会碰「NTR」「ntr」「ntr？」；「神作！！！」不会碰「神作」。
 * 无效标签的功能就是「匹配一模一样的标签，并从全库全部删除」。
 */
function ignoredKey(raw) {
  return String(raw == null ? '' : raw).trim();
}

/**
 * 两个不同 key 的标签相似度（0=不相似，0.6~0.95=疑似重复）。
 * 规则：包含/前后缀优先；编辑距离（短标签只容忍 1 个字符差异，长标签最多 2~3）。
 */
function similarity(aKey, bKey) {
  if (!aKey || !bKey || aKey === bKey) return null;
  if (aKey.startsWith('sym:') || bKey.startsWith('sym:')) return null;
  const maxLen = Math.max(aKey.length, bKey.length);
  if (maxLen < 2) return null;
  const short = aKey.length <= bKey.length ? aKey : bKey;
  const long = short === aKey ? bKey : aKey;
  let score = 0, reason = '';
  if (short.length >= 2) {
    if (long.startsWith(short) || long.endsWith(short)) { score = 0.86; reason = 'prefix'; }
    else if (long.includes(short) && long.length - short.length <= 6) { score = 0.72; reason = 'contains'; }
  }
  const limit = maxLen <= 4 ? 1 : maxLen <= 8 ? 2 : 3;
  const d = editDistance(aKey, bKey, limit);
  if (d <= limit) {
    // 2~4 字短标签差 1 个字（扶他/扶她）是强信号；同样长度的长标签按比例给分。
    const s = maxLen <= 4 ? (d === 1 ? 0.82 : 0.58) : Math.max(0.6, 0.95 - d / maxLen);
    if (s > score) { score = s; reason = 'similar'; }
  }
  return score >= 0.6 ? { score, reason } : null;
}

/**
 * 在一组已按 key 去重的标签里找出疑似重复分组。
 * @param {Array<{name:string,count:number,key?:string}>} items
 * @returns {Array<{score:number,reasons:string[],items:Array}>}
 */
function findSimilarGroups(items, opts = {}) {
  const maxGroups = Math.max(1, Number(opts.maxGroups) || 60);
  const maxGroupSize = Math.max(2, Number(opts.maxGroupSize) || 8);
  const pool = (Array.isArray(items) ? items : [])
    .map(it => ({ ...it, key: it.key || tagKey(it.name) }))
    .filter(it => it.name && it.key);
  const n = pool.length;
  if (n < 2) return [];
  const parent = Array.from({ length: n }, (_, i) => i);
  const size = new Array(n).fill(1);
  const find = x => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const edges = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const s = similarity(pool[i].key, pool[j].key);
      if (s) edges.push({ i, j, score: s.score, reason: s.reason });
    }
  }
  // 高分边优先合并；限制单组规模，避免通过传递关系滚成一大坨误报。
  edges.sort((a, b) => b.score - a.score);
  for (const e of edges) {
    const a = find(e.i), b = find(e.j);
    if (a === b) continue;
    if (size[a] + size[b] > maxGroupSize) continue;
    if (size[a] < size[b]) { parent[a] = b; size[b] += size[a]; }
    else { parent[b] = a; size[a] += size[b]; }
  }
  // 汇总每个组：成员、最高分、理由
  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, { items: [], score: 0, reasons: new Set() });
    groups.get(r).items.push(pool[i]);
  }
  for (const e of edges) {
    const g = groups.get(find(e.i));
    if (!g) continue;
    if (e.score > g.score) g.score = e.score;
    g.reasons.add(e.reason);
  }
  return [...groups.values()]
    .filter(g => g.items.length >= 2)
    .map(g => ({
      score: Number(g.score.toFixed(2)),
      reasons: [...g.reasons],
      items: g.items.slice().sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name)))
    }))
    .sort((a, b) => b.score - a.score || b.items.reduce((s, x) => s + x.count, 0) - a.items.reduce((s, x) => s + x.count, 0))
    .slice(0, maxGroups);
}

module.exports = { META_FIELDS, tagKey, ignoredKey, editDistance, similarity, findSimilarGroups };
