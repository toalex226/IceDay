'use strict';
/** Store 作品写入、无效标签黑名单索引/清理与标签推荐搜索。 */
const { nowISO } = require('../util');
const { tagKey, ignoredKey } = require('../tag-normalize');
const { META_FIELDS } = require('./shared');

class StoreIgnoredMixin {
  upsertComic(comic, opts = {}) {
    const i = this.data.comics.findIndex(c => c.id === comic.id);
    if (i >= 0) { this.data.comics[i] = Object.assign({}, this.data.comics[i], comic); this._idIndex = null; }
    else this.data.comics.push(comic);
    // 批量导入时先只改内存，整批结束由 finalize 阶段统一 save()，避免逐本整库写盘。
    if (!opts.deferred) this.save();
    return this.comic(comic.id);
  }

  get ignoredTags() { return this.data.ignoredTags || []; }

  /** 按字段建立一次 Set 索引；数据版本或清单数组变化时才重建。
   *  用 ignoredKey（严格逐字符同名，仅去首尾空白）而不是 tagKey：
   *  黑名单是「一模一样」的整条标签删除，绝不做任何归一或模糊匹配，否则「ntr?」会封死「NTR」。 */
  ignoredIndex() {
    const arr = this.ignoredTags;
    if (this._ignoredByField && this._ignoredRev === this._rev && this._ignoredArr === arr && this._ignoredLen === arr.length) return this._ignoredByField;
    const byField = new Map();
    for (const t of arr) {
      const key = ignoredKey(t.name);
      if (!META_FIELDS.includes(t.field) || !key) continue;
      if (!byField.has(t.field)) byField.set(t.field, new Set());
      byField.get(t.field).add(key);
    }
    this._ignoredByField = byField;
    this._ignoredRev = this._rev;
    this._ignoredArr = arr;
    this._ignoredLen = arr.length;
    return byField;
  }

  /** 无效标签按字段匹配：同字段内逐字符完全一致（仅去首尾空白），1:1 对应，不做任何归一。 */
  isIgnoredTag(field, name) {
    const key = ignoredKey(name);
    if (!key) return false;
    return !!this.ignoredIndex().get(field)?.has(key);
  }

  /** 找出命中的无效标签条目（错误提示要能告诉用户到底撞了哪一条）。 */
  findIgnoredTag(field, name) {
    const key = ignoredKey(name);
    if (!key) return null;
    return this.ignoredTags.find(t => t && t.field === field && ignoredKey(t.name) === key) || null;
  }

  /** 过滤掉某字段里的无效标签，保留原写法；不修改传入数组。 */
  stripIgnored(field, values) {
    return (Array.isArray(values) ? values : []).filter(v => !this.isIgnoredTag(field, v));
  }

  /**
   * 单部作品过一遍无效标签库：命中就删。是否允许写回由全局 ignoredTags 决定
   * （applyMetadata / 手工添加 / suggestTags 都会查它），不再逐部登记 excludedMeta。
   * 批量重抓时每抓完一部就调一次，代价只和这部作品的字段有关，不必等收尾再全库扫一遍。
   * @returns {number} 实际删掉的条目数
   */
  stripIgnoredFrom(comic) {
    if (!comic) return 0;
    const byField = this.ignoredIndex();
    if (!byField.size) return 0;
    let removed = 0;
    for (const [field, keys] of byField) {
      const arr = comic[field];
      if (!Array.isArray(arr) || !arr.length) continue;
      const keyOf = x => ignoredKey(x);
      const drop = arr.filter(x => keys.has(keyOf(x)));
      if (!drop.length) continue;
      comic[field] = arr.filter(x => !keys.has(keyOf(x)));
      removed += drop.length;
      // 全局无效标签由 ignoredTags 统一拦截（suggestTags / 手工添加 / 每次抓取都查它），
      // 这里不再往每部作品重复登记 excludedMeta。excludedMeta 只保留「这一部手动删过的值」：
      // 旧逻辑给全库每部作品各抄一份全局清单，25 万条、约 4.8MB，是 library.json 膨胀的主因。
    }
    if (byField.has('tags')) {
      const keys = byField.get('tags');
      this.data.shelfTags = (this.data.shelfTags || []).filter(t => !keys.has(ignoredKey(t)));
    }
    return removed;
  }

  /**
   * 把一个标签加入无效标签库，并立刻从全库对应字段里清掉。
   * 匹配规则：同字段内逐字符完全一致（仅去首尾空白），1:1 同名才删；不做任何归一、包含或模糊匹配。
   * 之后自动抓取不会再写回来（由 ignoredTags 拦截，不再逐部登记 excludedMeta）。
   * @returns {{comics:number, removed:number}} 受影响作品数 / 实际删掉的条目数
   */
  purgeIgnoredTag(field, name) {
    if (!META_FIELDS.includes(field)) return { comics: 0, removed: 0 };
    const key = ignoredKey(name);
    if (!key) return { comics: 0, removed: 0 };
    let comics = 0, removed = 0;
    for (const c of this.data.comics) {
      // 不逐部作品登记 excludedMeta：全局清单 ignoredTags 已经保证以后抓不回来，
      // 逐部抄一份只会让数据文件随「作品数 × 无效标签数」膨胀。
      const arr = c[field];
      if (!Array.isArray(arr) || !arr.length) continue;
      const drop = arr.filter(x => ignoredKey(x) === key);
      if (!drop.length) continue;
      c[field] = arr.filter(x => ignoredKey(x) !== key);
      comics++; removed += drop.length;
    }
    // 自建标签栏与左栏快捷入口也不能再留着这个标签（否则点开是个死入口）。
    if (field === 'tags') {
      this.data.shelfTags = (this.data.shelfTags || []).filter(t => ignoredKey(t) !== key);
    }
    this.data.pinTags = (this.data.pinTags || [])
      .filter(x => !(x.field === field && ignoredKey(x.tag) === key));
    return { comics, removed };
  }

  /** 按当前无效标签库把全库重新扫一遍（添加新书库 / 批量抓取后调用，保证不留残渣）。
   *  单次遍历同时处理所有黑名单条目：按字段归组后逐部比对，避免「每条黑名单扫一遍全库」。 */
  purgeIgnoredAll() {
    const byField = this.ignoredIndex();
    if (!byField.size) return { comics: 0, removed: 0 };
    let comics = 0, removed = 0;
    for (const c of this.data.comics) {
      let touched = false;
      for (const [field, keys] of byField) {
        // 只删标签，不再全库登记排除（全局 ignoredTags 已覆盖，逐部登记纯属冗余）。
        const arr = c[field];
        if (Array.isArray(arr) && arr.length) {
          const drop = arr.filter(x => keys.has(ignoredKey(x)));
          if (drop.length) {
            c[field] = arr.filter(x => !keys.has(ignoredKey(x)));
            removed += drop.length; touched = true;
          }
        }
      }
      if (touched) comics++;
    }
    if (byField.has('tags')) {
      const keys = byField.get('tags');
      this.data.shelfTags = (this.data.shelfTags || []).filter(t => !keys.has(ignoredKey(t)));
    }
    // 左栏快捷入口同步清掉：按字段+名称匹配，避免留下点开没作品的死入口。
    this.data.pinTags = (this.data.pinTags || [])
      .filter(x => !(byField.has(x.field) && byField.get(x.field).has(ignoredKey(x.tag))));
    return { comics, removed };
  }

  /* 标签改名/合并已统一到上面的 mergeTags（按规范化 key 匹配、自动登记别名），这里不再保留旧实现。 */

  /**
   * 相关标签推荐（协同过滤）：以本作「其它元字段」的值为线索，在全库找含有相同线索的作品，
   * 把它们在该字段上的值作为候选。命中线索越多的作品贡献权重越高。
   * 例：本作登场人物有 a 而原作为空 → 同样有人物 a 的作品原作多为 b → 推荐 b。
   * 本字段已有的值、无效标签、本作手动删过的值都不再推荐。
   * @returns {Array<{name:string, weight:number, count:number, via:string[]}>}
   */
  suggestTags(comicId, field, limit = 12) {
    const FIELDS = ['tags', 'authors', 'characters', 'works'];
    if (!FIELDS.includes(field)) return [];
    const self = this.comic(comicId);
    if (!self) return [];
    // 线索：其它字段的值（同字段内按规范化 key 去重），保留规范写法用于说明。
    const clues = [];
    for (const f of FIELDS) {
      if (f === field) continue;
      for (const v of (Array.isArray(self[f]) ? self[f] : [])) {
        const label = this.resolveAlias(f, v);
        const key = this.canonicalKey(f, label);
        if (!key) continue;
        if (!clues.some(x => x.field === f && x.key === key)) clues.push({ field: f, key, label });
      }
    }
    if (!clues.length) return [];
    const own = new Set();
    for (const x of (Array.isArray(self[field]) ? self[field] : [])) own.add(this.canonicalKey(field, x));
    for (const x of (self.excludedMeta?.[field] || [])) own.add(this.canonicalKey(field, x));

    const found = new Map();
    for (const o of this.data.comics) {
      if (o === self || o.id === self.id) continue;
      const target = Array.isArray(o[field]) ? o[field] : [];
      if (!target.length) continue;
      const hit = [];
      for (const clue of clues) {
        const arr = Array.isArray(o[clue.field]) ? o[clue.field] : [];
        if (arr.some(x => this.canonicalKey(clue.field, x) === clue.key)) hit.push(clue);
      }
      if (!hit.length) continue;
      const once = new Set();
      for (const v of target) {
        const name = this.resolveAlias(field, v);
        const key = this.canonicalKey(field, name);
        if (!key || own.has(key) || once.has(key)) continue;
        if (this.isIgnoredTag(field, name)) continue;
        once.add(key);
        let e = found.get(key);
        if (!e) { e = { name, weight: 0, count: 0, via: new Set() }; found.set(key, e); }
        e.weight += hit.length;
        e.count += 1;
        for (const h of hit) e.via.add(h.label);
      }
    }
    return [...found.values()]
      .map(e => ({ name: e.name, weight: e.weight, count: e.count, via: [...e.via].slice(0, 3) }))
      .sort((a, b) => b.weight - a.weight || b.count - a.count || String(a.name ?? '').localeCompare(String(b.name ?? '')))
      .slice(0, Math.max(1, Math.min(30, Number(limit) || 12)));
  }

  /**
   * 按输入关键词搜索书库里已经存在的标签（用于添标签弹窗防自创/重复写法）。
   * 只从 facets 的已有标签池里选（已排除无效标签/失联/停用书库），再排除本作已有与已排除项。
   * 匹配：归一化（NFKC 全半角、大小写、首尾/内部空格）后精确 → 前缀 → 包含/反向包含 → 近似编辑距离；
   * 同一匹配层级内按使用作品数排序。返回原文写法，点选后应原样添加。
   */
  searchExistingTags(comicId, field, query, limit = 30) {
    const FIELDS = ['tags', 'authors', 'characters', 'works'];
    if (!FIELDS.includes(field)) return [];
    const self = this.comic(comicId);
    if (!self) return [];
    const rawQ = String(query ?? '').trim();
    if (!rawQ) return [];
    const norm = s => tagKey(s) || String(s ?? '').trim().toLowerCase();
    // 输入本身若是别名（如「扶他」→「扶她」），直接解析到规范 key 命中已有标签。
    const nq = this.canonicalKey(field, rawQ) || norm(rawQ);
    if (!nq) return [];
    const own = new Set();
    const selfView = this.withBundleTags(self);
    for (const v of (Array.isArray(selfView[field]) ? selfView[field] : [])) {
      const k = this.canonicalKey(field, v); if (k) own.add(k);
    }
    for (const x of (self.excludedMeta?.[field] || [])) own.add(this.canonicalKey(field, x));
    const editDist = (a, b) => {
      const m = a.length, n = b.length;
      if (!m) return n; if (!n) return m;
      if (Math.abs(m - n) > 3) return 99;
      let prev = Array.from({ length: n + 1 }, (_, j) => j);
      for (let i = 1; i <= m; i++) {
        const cur = [i];
        let rowMin = i;
        for (let j = 1; j <= n; j++) {
          const cost = a[i - 1] === b[j - 1] ? 0 : 1;
          const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
          cur.push(v); if (v < rowMin) rowMin = v;
        }
        if (rowMin > 3) return 99;
        prev = cur;
      }
      return prev[n];
    };
    const pool = (this.facets()[field] || []);
    const best = new Map(); // normKey -> chosen { name, count, score }
    for (const t of pool) {
      const name = String(t.name || '').trim();
      const key = t.key || norm(name);
      if (!name || !key || own.has(key)) continue;
      let score = 0, tier = 0;
      if (key === nq) { score = 1000; tier = 5; }
      else if (key.startsWith(nq)) { score = 800; tier = 4; }
      else if (nq.startsWith(key) && key.length >= 2) { score = 720; tier = 3; }
      else if (key.includes(nq)) { score = 600; tier = 2; }
      else if (nq.includes(key) && key.length >= 2) { score = 520; tier = 1; }
      else if (nq.length >= 2) {
        const maxLen = Math.max(nq.length, key.length);
        const dist = editDist(nq, key);
        const allow = maxLen <= 3 ? 1 : maxLen <= 6 ? 2 : 3;
        if (dist <= allow) { score = 300 - dist * 50; tier = -1; }
      }
      if (!score) continue;
      const count = Number(t.count) || 0;
      const item = { name, count, score };
      const prev = best.get(key);
      let better = !prev;
      if (prev) {
        if (item.score !== prev.score) better = item.score > prev.score;
        else {
          const aExact = item.name === rawQ ? 1 : 0, pExact = prev.name === rawQ ? 1 : 0;
          better = aExact !== pExact ? aExact > pExact : count > prev.count;
        }
      }
      if (better) best.set(key, item);
    }
    return [...best.values()]
      .sort((a, b) => b.score - a.score || b.count - a.count || String(a.name).localeCompare(String(b.name)))
      .slice(0, Math.max(1, Math.min(60, Number(limit) || 30)))
      .map(e => ({ name: e.name, weight: e.score, count: e.count, via: [] }));
  }

  /** 从无效标签库移除一条（只解除限制）；顺带清掉旧版残留的同名 excludedMeta 登记，下次抓取才能重新写回。 */
  releaseIgnoredTag(field, name) {
    const key = ignoredKey(name);
    const before = this.ignoredTags.length;
    this.data.ignoredTags = this.ignoredTags.filter(t => !(t.field === field && ignoredKey(t.name) === key));
    if (!META_FIELDS.includes(field) || !key) return before !== this.ignoredTags.length;
    for (const c of this.data.comics) {
      const ex = c.excludedMeta?.[field];
      if (!Array.isArray(ex) || !ex.length) continue;
      const next = ex.filter(x => ignoredKey(x) !== key);
      if (next.length === ex.length) continue;
      if (next.length) c.excludedMeta[field] = next;
      else {
        delete c.excludedMeta[field];
        if (!Object.keys(c.excludedMeta).length) delete c.excludedMeta;
      }
    }
    return before !== this.ignoredTags.length;
  }

}

module.exports = StoreIgnoredMixin.prototype;
