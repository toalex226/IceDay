'use strict';
/** Store 标签规范化、别名映射、等效标签组、合并与相似标签查询。 */
const { nowISO } = require('../util');
const { nameKey } = require('../scanner');
const { tagKey, ignoredKey, findSimilarGroups, similarity } = require('../tag-normalize');
const { normalizeAuthorTags } = require('../author-tags');
const { META_FIELDS } = require('./shared');

class StoreTagsMixin {
  /* ---------------- 标签规范化 / 别名（相似标签库） ---------------- */

  get tagAliases() { return Array.isArray(this.data.tagAliases) ? this.data.tagAliases : []; }

  get equivalentTags() { return Array.isArray(this.data.equivalentTags) ? this.data.equivalentTags : []; }

  /** 某个名字所在的等效组（返回组内全部名字）；没有时返回空数组。 */
  equivalentGroup(field, name) {
    const k = nameKey(name);
    if (!k || !META_FIELDS.includes(field)) return [];
    for (const g of this.equivalentTags) {
      if (!g || g.field !== field || !Array.isArray(g.names)) continue;
      if (g.names.some(n => nameKey(n) === k)) return g.names;
    }
    return [];
  }

  /**
   * 登记一对等效名字（仅搜索等同，不参与 resolveAlias/canonicalizeList 折叠写入）。
   * 严格 1:1：只有两个名字都不属于任何已有组时才新增一组；任一名字已有配对对象就拒绝，
   * 不再合并/扩大已有组（避免漫刊合集、多作者被链式串成三人以上的等效组）。
   */
  addEquivalentGroup(field, nameA, nameB) {
    if (!META_FIELDS.includes(field)) return false;
    const a = String(nameA || '').trim(), b = String(nameB || '').trim();
    const ka = nameKey(a), kb = nameKey(b);
    if (!a || !b || !ka || !kb || ka === kb) return false;
    const list = this.equivalentTags;
    for (const g of list) {
      if (!g || g.field !== field || !Array.isArray(g.names)) continue;
      if (g.names.some(n => { const k = nameKey(n); return k === ka || k === kb; })) return false;
    }
    this.data.equivalentTags = [...list, { field, names: [a, b], createdAt: nowISO() }];
    return true;
  }

  /** 解除等效：删除包含该名字的整组（已补进作品的作者标签不回退）。 */
  removeEquivalentGroup(field, name) {
    const k = nameKey(name);
    if (!k || !META_FIELDS.includes(field)) return 0;
    const list = this.equivalentTags;
    const next = list.filter(g => !(g && g.field === field && Array.isArray(g.names) && g.names.some(n => nameKey(n) === k)));
    const removed = list.length - next.length;
    if (removed) this.data.equivalentTags = next;
    return removed;
  }

  /**
   * 别名索引（按数据版本与数组变化缓存）：
   *  - byField：field -> Map(aliasKey -> canonical 原文)
   *  - byCanonical：field -> Map(canonicalKey -> [alias 原文...])，搜索时用于把别名加入检索池
   */
  aliasIndex() {
    const arr = this.tagAliases;
    if (this._aliasIndexCache && this._aliasRev === this._rev && this._aliasArr === arr && this._aliasLen === arr.length) {
      return this._aliasIndexCache;
    }
    const byField = new Map(), byCanonical = new Map();
    for (const a of arr) {
      if (!a || !META_FIELDS.includes(a.field)) continue;
      const alias = String(a.alias || '').trim(), canonical = String(a.canonical || '').trim();
      const key = tagKey(alias), ck = tagKey(canonical);
      if (!key || !canonical || !ck || key === ck) continue;
      if (!byField.has(a.field)) byField.set(a.field, new Map());
      byField.get(a.field).set(key, canonical);
      if (!byCanonical.has(a.field)) byCanonical.set(a.field, new Map());
      const cm = byCanonical.get(a.field);
      const list = cm.get(ck);
      if (list) { if (!list.includes(alias)) list.push(alias); }
      else cm.set(ck, [alias]);
    }
    this._aliasIndexCache = { byField, byCanonical };
    this._aliasRev = this._rev;
    this._aliasArr = arr;
    this._aliasLen = arr.length;
    return this._aliasIndexCache;
  }

  /** 沿别名链解析到最终规范写法（带环保护）；没有别名时返回去空格的原文。 */
  resolveAlias(field, name) {
    let cur = String(name == null ? '' : name).trim();
    if (!cur || !META_FIELDS.includes(field)) return cur;
    const map = this.aliasIndex().byField.get(field);
    if (!map || !map.size) return cur;
    const seen = new Set();
    for (let i = 0; i < 8; i++) {
      const key = tagKey(cur);
      if (!key || seen.has(key)) break;
      seen.add(key);
      const next = map.get(key);
      if (!next || next === cur) break;
      cur = next;
    }
    return cur;
  }

  /** 标签身份键：解析别名后再做确定性归一；大小写、括号、全半角差异自然合并。 */
  canonicalKey(field, name) {
    const resolved = this.resolveAlias(field, name);
    return tagKey(resolved) || resolved.toLowerCase();
  }

  /** 某个规范标签对应的所有别名写法（搜索扩展用），并合并等效标签组内其它名字。 */
  aliasesOf(field, name) {
    const out = [];
    const map = this.aliasIndex().byCanonical.get(field);
    if (map && map.size) {
      const key = tagKey(this.resolveAlias(field, name));
      for (const a of ((key && map.get(key)) || [])) if (!out.includes(a)) out.push(a);
    }
    const self = nameKey(name);
    for (const n of this.equivalentGroup(field, name)) {
      if (nameKey(n) !== self && !out.includes(n)) out.push(n);
    }
    return out;
  }

  /**
   * 搜索词命中了哪些别名（前端提示「已按同义标签…匹配」）。
   * 归一化后：等于别名、包含别名，或输入不少于 2 字且是别名的片段。
   */
  matchAliasHints(q) {
    const nq = tagKey(q);
    if (!nq || nq.length < 2 || !this.tagAliases.length) return [];
    const out = [];
    for (const a of this.tagAliases) {
      if (!a || !META_FIELDS.includes(a.field)) continue;
      const ak = tagKey(a.alias);
      if (!ak) continue;
      if (nq === ak || nq.includes(ak) || (ak.length >= 2 && ak.includes(nq) && nq.length >= 2)) {
        const canonical = this.resolveAlias(a.field, a.alias);
        if (tagKey(canonical) === ak) continue;
        if (!out.some(x => x.field === a.field && x.alias === a.alias)) {
          out.push({ field: a.field, alias: a.alias, canonical });
        }
        if (out.length >= 3) break;
      }
    }
    return out;
  }

  /** 把一组标签按别名解析 + 规范化 key 去重（保序、保留首个规范写法）。 */
  canonicalizeList(field, list) {
    if (!Array.isArray(list)) return [];
    // 作者标签：先拆分「社团(作者)」复合写法（author-tags.js 唯一规则），再走别名/去重。
    const source = field === 'authors' ? normalizeAuthorTags(list, 10) : list;
    const out = [], seen = new Set();
    for (const raw of source) {
      const name = String(this.resolveAlias(field, raw) ?? '').trim();
      if (!name) continue;
      const key = tagKey(name) || name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key); out.push(name);
    }
    return out;
  }

  /**
   * 合并 / 改名前统一入口：把 from 列表合并到 to。
   *  - 作品字段按规范化 key 匹配 from/to（NTR/ntr 等同键写法一并统一为 to），去重保序；
   *  - 字段为 tags 时同步左栏自建标签，快捷入口与无效标签库也同步清理/改写；
   *  - 不同 key 的源标签自动登记别名（alias -> to），后续抓取/导入/添加会解析成 to，不再分裂；
   *  - 别名链自动折叠，避免 A→B→C。
   * @returns {{comics:number, renamed:number, deduped:number, aliases:number, shelfChanged:number, to:string}}
   */
  mergeTags(field, fromNames, toName) {
    const empty = { comics: 0, renamed: 0, deduped: 0, aliases: 0, shelfChanged: 0, to: '' };
    if (!META_FIELDS.includes(field)) return empty;
    const toRaw = String(toName || '').trim();
    if (!toRaw) return empty;
    // 目标本身若是别名，解析到最终规范名，避免生成 A→B→C 的链。
    const to = this.resolveAlias(field, toRaw);
    const toKey = tagKey(to) || to.toLowerCase();
    const rawFrom = [...new Set((Array.isArray(fromNames) ? fromNames : [fromNames])
      .map(x => String(x ?? '').trim()).filter(Boolean))];
    const src = [];
    for (const f of rawFrom) {
      const name = this.resolveAlias(field, f) || f;
      const key = tagKey(name) || name.toLowerCase();
      if (!key || key === toKey) continue;
      if (!src.some(x => x.key === key)) src.push({ name, key });
    }
    const fromKeys = new Set(src.map(x => x.key));
    let comics = 0, renamed = 0, deduped = 0;
    for (const c of this.data.comics) {
      const arr = c[field];
      if (!Array.isArray(arr) || !arr.length) continue;
      let hit = false, rn = 0;
      const out = [], seen = new Set();
      for (const x of arr) {
        const name = this.resolveAlias(field, x) || String(x ?? '').trim();
        const key = tagKey(name) || name.toLowerCase();
        const isFrom = fromKeys.has(key), isTo = key === toKey;
        if (isFrom || isTo) hit = true;
        // 同 key 异写法（如「（松果）」→「松果」）也算改名处数，方便回执给出准确数量。
        if (isFrom || (isTo && String(x ?? '').trim() !== to)) rn++;
        const val = (isFrom || isTo) ? to : name;
        const vk = (isFrom || isTo) ? toKey : key;
        if (!vk || seen.has(vk)) continue;
        seen.add(vk); out.push(val);
      }
      if (!hit) continue;
      const changed = arr.length !== out.length || arr.some((x, i) => String(x ?? '') !== out[i]);
      if (!changed) continue;
      renamed += rn;
      deduped += Math.max(0, arr.length - out.length);
      c[field] = out;
      comics++;
    }
    // 左栏自建标签 / 快捷入口 / 无效标签库同步
    let shelfChanged = 0;
    const mapName = raw => {
      const s = String(raw ?? '').trim();
      if (!s) return '';
      return fromKeys.has(tagKey(s) || s.toLowerCase()) ? to : s;
    };
    if (field === 'tags' && Array.isArray(this.data.shelfTags)) {
      const out = [], seen = new Set();
      let ch = 0;
      for (const t of this.data.shelfTags) {
        const mapped = mapName(t);
        const k = tagKey(mapped) || mapped.toLowerCase();
        if (!k || seen.has(k)) { ch++; continue; }
        seen.add(k);
        if (mapped !== String(t ?? '').trim()) ch++;
        out.push(mapped);
      }
      if (ch) { this.data.shelfTags = out; shelfChanged = ch; }
    }
    if (Array.isArray(this.data.pinTags)) {
      const out = [], seen = new Set();
      let ch = 0;
      for (const p of this.data.pinTags) {
        if (!p || p.field !== field) { out.push(p); continue; }
        const raw = String(p.tag ?? '').trim();
        const mapped = mapName(raw);
        const k = tagKey(mapped) || mapped.toLowerCase();
        if (!k || seen.has(k)) { ch++; continue; }
        seen.add(k);
        if (mapped !== raw) ch++;
        out.push({ ...p, tag: mapped });
      }
      if (ch) this.data.pinTags = out;
    }
    if (Array.isArray(this.data.ignoredTags)) {
      const before = this.data.ignoredTags.length;
      const fromIgnored = new Set(src.map(s => ignoredKey(s.name)));
      this.data.ignoredTags = this.data.ignoredTags.filter(t => {
        if (!t || t.field !== field) return true;
        return !fromIgnored.has(ignoredKey(t.name));
      });
      if (before !== this.data.ignoredTags.length) shelfChanged++;
    }
    // 登记别名（覆盖旧映射并折叠链）
    let aliasesAdded = 0;
    let aliases = this.tagAliases.slice();
    for (const s of src) {
      const next = [];
      for (const a of aliases) {
        if (!a || a.field !== field) { next.push(a); continue; }
        const ak = tagKey(a.alias) || String(a.alias || '').trim().toLowerCase();
        const ck = tagKey(a.canonical) || String(a.canonical || '').trim().toLowerCase();
        if (ak === s.key || ak === toKey) continue; // 同一别名的旧映射直接覆盖
        if (ck === s.key) { next.push({ ...a, canonical: to }); continue; } // 链折叠到新目标
        next.push(a);
      }
      next.push({ field, alias: s.name, canonical: to, createdAt: nowISO() });
      aliases = next;
      aliasesAdded++;
    }
    // 同字段同别名 key 去重（保留最后写入）
    const dedup = new Map();
    for (const a of aliases) {
      if (!a || !META_FIELDS.includes(a.field)) continue;
      const ak = tagKey(a.alias);
      if (!ak) continue;
      dedup.set(a.field + '|' + ak, a);
    }
    this.data.tagAliases = [...dedup.values()];
    // 合并后旧写法不再存在：清理同字段里涉及 from / to 的等效组（作者以外的字段一般没有等效组）。
    if (Array.isArray(this.data.equivalentTags)) {
      const dropKeys = new Set([...src.map(s => s.key), toKey]);
      const eqBefore = this.data.equivalentTags.length;
      this.data.equivalentTags = this.data.equivalentTags.filter(g => {
        if (!g || g.field !== field || !Array.isArray(g.names)) return true;
        return !g.names.some(n => dropKeys.has(tagKey(n) || String(n || '').trim().toLowerCase()));
      });
      if (this.data.equivalentTags.length !== eqBefore) shelfChanged++;
    }
    return { comics, renamed, deduped, aliases: aliasesAdded, shelfChanged, to };
  }

  /** 兼容旧调用：重命名视为合并到目标名（同样登记别名、按 key 匹配）。 */
  renameTag(field, fromNames, toName) {
    return this.mergeTags(field, fromNames, toName);
  }

  /** 单独登记一条别名（合集批量改名等局部合并用）：覆盖同别名旧映射、折叠链，不全局改作品。 */
  rememberTagAlias(field, alias, canonical) {
    if (!META_FIELDS.includes(field)) return false;
    const a = String(alias || '').trim();
    const c = String(this.resolveAlias(field, canonical) || canonical || '').trim();
    if (!a || !c) return false;
    const ak = tagKey(a), ck = tagKey(c);
    if (!ak || !ck || ak === ck) return false;
    const next = [];
    for (const x of this.tagAliases) {
      if (!x || x.field !== field) { next.push(x); continue; }
      const xk = tagKey(x.alias), xck = tagKey(x.canonical);
      if (xk === ak || xk === ck) continue;
      if (xck === ak) { next.push({ ...x, canonical: c }); continue; }
      next.push(x);
    }
    next.push({ field, alias: a, canonical: c, createdAt: nowISO() });
    this.data.tagAliases = next;
    return true;
  }

  /** 解除一条别名（不恢复已合并的作品数据，只让后续抓取不再把该写法转换）。 */
  removeTagAlias(field, alias) {
    const key = tagKey(alias);
    if (!META_FIELDS.includes(field) || !key) return 0;
    const before = this.tagAliases.length;
    this.data.tagAliases = this.tagAliases.filter(a => !(a.field === field && tagKey(a.alias) === key));
    return before - this.data.tagAliases.length;
  }

  /** 相似标签库：返回疑似重复分组 + 同 key 多种写法信息。 */
  similarTagGroups(field) {
    if (!META_FIELDS.includes(field)) return { field, groups: [], variantGroups: [] };
    const items = this.facets()[field] || [];
    const variantGroups = items
      .filter(t => (t.variants || []).length > 1)
      .map(t => ({ key: t.key, name: t.name, count: t.count, variants: t.variants }));
    const pool = items.map(t => ({ name: t.name, count: t.count, key: t.key || tagKey(t.name) }));
    return { field, groups: findSimilarGroups(pool), variantGroups };
  }

  /**
   * 按一个主标签找相似候选（合并标签页右侧用）：复用 facets，O(n) 只和主标签比较。
   *  - 同 key 的其它写法（如「松果」与「（松果）」）直接列为候选（语义完全相同）；
   *  - 其它 key 用 similarity 判定，带原因（prefix/contains/similar）与分数，按分数、作品数排序。
   * 主标签本身与无效标签不进入结果（facets 已排除无效标签）。
   */
  similarTagsTo(field, seedName) {
    if (!META_FIELDS.includes(field)) return [];
    const raw = String(seedName || '').trim();
    const seed = this.resolveAlias(field, raw) || raw;
    const seedKey = tagKey(seed);
    if (!seedKey) return [];
    const items = this.facets()[field] || [];
    const out = [];
    for (const t of items) {
      if (!t || !t.name) continue;
      const key = t.key || tagKey(t.name);
      if (!key) continue;
      if (key === seedKey) {
        for (const v of (t.variants || [])) {
          if (!v || !v.name || tagKey(v.name) !== seedKey || v.name === seed) continue;
          out.push({ name: v.name, count: Number(v.count) || 0, reason: 'variant', score: 1 });
        }
        continue;
      }
      const s = similarity(seedKey, key);
      if (!s) continue;
      out.push({ name: t.name, count: Number(t.count) || 0, reason: s.reason, score: Number(s.score.toFixed(2)) });
    }
    out.sort((a, b) => b.score - a.score || b.count - a.count || String(a.name).localeCompare(String(b.name)));
    return out;
  }

}

module.exports = StoreTagsMixin.prototype;
