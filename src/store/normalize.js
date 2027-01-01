'use strict';
/** Store 启动归一化与旧数据迁移（标题校正、收藏夹、历史页数、作者标签与旧背景清理）。 */
const fs = require('fs');
const path = require('path');
const { nowISO } = require('../util');
const { parseFolderName, repairTitle, nameKey } = require('../scanner');
const { tagKey } = require('../tag-normalize');
const { normalizeAuthorTags, fillAuthorsFromTitle, mergeSplitSymbolAuthors, expandReadingAliases } = require('../author-tags');
const { DATA_DIR, DATA_FILE, REVIEW_SHOW_MAX } = require('./shared');

class StoreNormalizeMixin {
  /** 首次打开时间：年度报告第一页「已使用软件多少年」依赖；已有库用 library.json.createdAt 回填一次。 */
  ensureFirstOpenedAt() {
    const v = String(this.data.firstOpenedAt || '').trim();
    if (v && Number.isFinite(Date.parse(v))) return false;
    const fallback = String(this.data.createdAt || '').trim();
    this.data.firstOpenedAt = fallback && Number.isFinite(Date.parse(fallback)) ? fallback : nowISO();
    return true;
  }

  /** 个人中心「我的书评」固定名单：user.reviewShow 未设置（自动跟随最新 10 条）且当前书评总数已满 10 条时，
   *  按 GET /api/profile 同样的口径（全部作品含失联、createdAt 倒序）把当时最新的 10 条写入 user.reviewShow。
   *  之后新增书评只进编辑态候选、不顶替这 10 条；已有显式名单（用户手动固定/调整过）或不足 10 条时不动。
   *  返回 true 表示写入了固定名单（需落盘）。 */
  freezeReviewShowIfFull() {
    const user = (this.data.user && typeof this.data.user === 'object' && !Array.isArray(this.data.user))
      ? this.data.user : (this.data.user = {});
    if (Array.isArray(user.reviewShow)) return false;
    const all = [];
    for (const c of this.data.comics || []) for (const r of c.reviews || []) if (r && r.id) all.push(r);
    if (all.length < REVIEW_SHOW_MAX) return false;
    all.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    user.reviewShow = all.slice(0, REVIEW_SHOW_MAX).map(r => String(r.id));
    return true;
  }

  /** 收藏夹兼容：确保内置夹存在，旧收藏记录归入默认收藏夹。 */
  normalizeCollections() {
    let changed = false;
    const cs = this.data.collections;
    if (!Array.isArray(cs) || !cs.length) { this.data.collections = [{ id: 'default', name: '默认收藏夹', builtin: true }]; changed = true; }
    if (!this.data.collections.some(c => c.id === 'default')) {
      this.data.collections.unshift({ id: 'default', name: '默认收藏夹', builtin: true }); changed = true;
    }
    const ids = new Set(this.data.collections.map(c => c.id));
    for (const c of this.data.comics) {
      if (c.favorite && (!c.collectionId || !ids.has(c.collectionId))) {
        c.collectionId = 'default'; changed = true;
      } else if (!c.favorite && c.collectionId) {
        delete c.collectionId; changed = true;
      }
    }
    return changed;
  }

  /**
   * 修复旧版抓取/扫描时写进书名的括号标签和禁漫号（如
   * 「ESTEST个人汉化 C104 超斬開 TER 作品名 オリジナル DL版」）。
   * 只删除能从文件夹名括号里证实的标签，不动手工改过的书名、评分与书评。
   */
  normalizeTitles() {
    let changed = false;
    const rows = [];
    for (const c of this.data.comics || []) {
      if (!c.folderName || c.metaSource === 'manual' || typeof c.title !== 'string') continue;
      const oldTitle = c.title, oldCode = c.code || '';
      const meta = parseFolderName(c.folderName);
      const fixed = repairTitle(c.title, c.folderName);
      if (fixed && fixed !== c.title) { c.title = fixed; changed = true; }
      // 旧版把英文尾巴误当编号，或漏记 3~4 位老编号（如 _8118、675）：按命名规则一并纠正/补全。
      const badOld = oldCode !== meta.code && /^[A-Za-z]{1,4}[-_]?\d{3,10}$/.test(oldCode);
      if (meta.code && /^\d+$/.test(meta.code) && (!oldCode || badOld)) { c.code = meta.code; changed = true; }
      if (c.title !== oldTitle) rows.push(`${oldTitle} → ${c.title}`);
      else if (c.code !== oldCode) rows.push(`[禁漫号] ${oldCode} → ${c.code}（${c.title}）`);
    }
    if (changed) {
      this.writeTitleRepairReport(rows);
      console.log(`[IceDay] 已按命名规则校正 ${rows.length} 个作品名，清单见 data/作品名校正清单.txt`);
    }
    return changed;
  }

  /** 校正前留一份 JSON 备份，并把改动清单写到 data/作品名校正清单.txt。 */
  writeTitleRepairReport(rows) {
    try {
      fs.copyFileSync(DATA_FILE, DATA_FILE + '.titlefix.bak');
    } catch (_) {}
    try {
      const text = [
        'IceDay 作品名校正清单',
        '生成时间：' + nowISO(),
        `本次校正 ${rows.length} 项。规则：括号内容一律视为标签；括号外文本为作品名；末尾数字为禁漫号。`,
        '',
        ...rows
      ].join('\r\n');
      fs.writeFileSync(path.join(DATA_DIR, '作品名校正清单.txt'), text, 'utf8');
    } catch (_) {}
  }

  /** 旧版本把文件夹名括号内容当标签；清掉本地来源的这类伪标签，手工/在线来源不动。
   *  保护：有 metaFetchedAt（明确抓取过）或 metaSource=online 的记录，标签是真实抓取结果，
   *  即使来源字段被扫描降级成 local 也绝不清空——否则一次刷新就会把全库标签抹掉。 */
  normalizeLocalTags() {
    let changed = false;
    for (const c of this.data.comics || []) {
      if (c.metaFetchedAt || c.metaSource === 'online' || c.metaSource === 'manual' || c.metaSource === 'bundle' || c.metaSource === 'imported') continue;
      if ((!c.metaSource || c.metaSource === 'local') && Array.isArray(c.tags) && c.tags.length) {
        c.tags = []; changed = true;
      }
    }
    return changed;
  }

  /**
   * 阅读历史扩展为 3 页 × 64 本（最多 192 本）后，把旧版默认保留量 50 一次性升到 192；
   * 只迁移一次，之后用户在设置里手动调小会被保留。
   */
  normalizeHistoryLimit() {
    const s = this.data.settings;
    if (!s || s.historyLimitVersion === 2) return false;
    const n = Number(s.historyLimit);
    s.historyLimit = (!Number.isFinite(n) || n === 50) ? 192 : Math.max(1, Math.min(192, Math.round(n)));
    s.historyLimitVersion = 2;
    return true;
  }

  /**
   * 阅读历史保留按页计（每页 64 本、1–3 页，与 api-shared 同规则）：
   * 旧数据只有 historyLimit（按本）时向上取整折算成页；historyLimit 同步写成「页数 × 64」的派生值，
   * 兼容仍按本读取旧字段的调用方。旧版 50 本默认值已先由 normalizeHistoryLimit 升到 192（=3 页）。
   */
  normalizeHistoryPages() {
    const s = this.data.settings;
    if (!s) return false;
    const beforePages = s.historyPages, beforeLimit = s.historyLimit;
    const hasPages = s.historyPages !== undefined && s.historyPages !== null && s.historyPages !== '' && Number.isFinite(Number(s.historyPages));
    if (hasPages) {
      s.historyPages = Math.max(1, Math.min(3, Math.round(Number(s.historyPages))));
    } else {
      const hasLimit = s.historyLimit !== undefined && s.historyLimit !== null && s.historyLimit !== '' && Number.isFinite(Number(s.historyLimit));
      s.historyPages = hasLimit ? Math.max(1, Math.min(3, Math.ceil(Number(s.historyLimit) / 64))) : 3;
    }
    s.historyLimit = s.historyPages * 64;
    return s.historyPages !== beforePages || s.historyLimit !== beforeLimit;
  }

  /**
   * 库内已有作者写法池（按出现次数降序），供「假名 ↔ 罗马字同音同作者」识别使用：
   * 收集所有作品的 authors 与作者等效组里的名字；只补库里出现过的写法，不凭空造拼写。
   */
  authorNamePool() {
    const cnt = new Map();
    for (const c of (this.data.comics || [])) {
      for (const a of ((c && c.authors) || [])) {
        const n = String(a == null ? '' : a).trim();
        if (n) cnt.set(n, (cnt.get(n) || 0) + 1);
      }
    }
    for (const g of this.equivalentTags) {
      if (!g || g.field !== 'authors' || !Array.isArray(g.names)) continue;
      for (const n of g.names) {
        const s = String(n == null ? '' : n).trim();
        if (s && !cnt.has(s)) cnt.set(s, 0);
      }
    }
    return [...cnt.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(x => x[0]);
  }

  /**
   * 同音异写作者补齐（规则唯一实现在 author-tags.js#expandReadingAliases）：
   * 读音相同（赫本罗马字相等）的假名/罗马字写法是同一作者，出现其一就把另一种也补进作者列表，
   * 如 あおそら → 同时有 Aosora。尊重 excludedMeta（blocked）与作者上限。
   */
  expandAuthorReadingAliases(list, max = 10, blocked = null) {
    return expandReadingAliases(list, this.authorNamePool(), max, blocked);
  }

  /**
   * 作者标签存量规范化：
   *  1) 把旧数据里的「社团(作者)」复合写法拆成两个独立作者标签；
   *  2) 按完整原标题的 [社团 (作者)] 段，把作品里已有其一的另一个独立作者标签补齐
   *     （只补作品已认识的名字，尊重 excludedMeta.authors，不登记任何等效关系）。
   * 规则唯一来源是 author-tags.js；幂等；只动 authors 字段。
   */
  normalizeLegacyAuthorTags() {
    const list = Array.isArray(this.data.comics) ? this.data.comics : [];
    let changed = false;
    // 两处已确认等价的作者写法：只保留规范写法一个标签（别名供未来抓取 canonicalizeList 折叠）。
    // 仅当库内某部作品同时存在两种写法时才补记别名，清理干净后不再重复补，尊重用户以后手动删别名。
    const dupPairs = [['烧肉食べたい', '焼肉食べたい'], ['Dramus', 'ドラムス']];
    for (const [alias, canonical] of dupPairs) {
      const ka = tagKey(alias), kc = tagKey(canonical);
      const bothSeen = list.some(c => Array.isArray(c && c.authors)
        && c.authors.some(x => tagKey(x) === ka) && c.authors.some(x => tagKey(x) === kc));
      if (bothSeen && !this.tagAliases.some(a => a && a.field === 'authors' && tagKey(a.alias) === ka)) {
        this.data.tagAliases = [...this.tagAliases, { field: 'authors', alias, canonical, createdAt: nowISO() }];
        this._aliasRev = -1;
        changed = true;
      }
    }
    for (const c of list) {
      if (!c || !Array.isArray(c.authors) || !c.authors.length) continue;
      const next = normalizeAuthorTags(c.authors, 10);
      if (next.length === c.authors.length && next.every((x, i) => x === c.authors[i])) continue;
      c.authors = next;
      changed = true;
    }
    // 旧版把名字自带符号旁的顿号也当并列拆开（如 ごん。、黒斎 → ごん。 + 黒斎）：按标题作者段合并回整名。
    for (const c of list) {
      if (!c || !Array.isArray(c.authors) || !c.authors.length) continue;
      const titles = [c.folderName, c.title].filter(Boolean);
      if (!titles.length) continue;
      const next = mergeSplitSymbolAuthors(c.authors, titles);
      if (next.length === c.authors.length && next.every((x, i) => x === c.authors[i])) continue;
      c.authors = next;
      changed = true;
    }
    for (const c of list) {
      if (!c || !Array.isArray(c.authors) || !c.authors.length) continue;
      const titles = [c.folderName, c.title].filter(Boolean);
      if (!titles.length) continue;
      const excluded = new Set((c.excludedMeta?.authors || []).map(nameKey).filter(Boolean));
      const next = fillAuthorsFromTitle(c.authors, titles, 10, excluded);
      if (next.length === c.authors.length && next.every((x, i) => x === c.authors[i])) continue;
      c.authors = next;
      changed = true;
    }
    for (const c of list) {
      if (!c || !Array.isArray(c.authors) || !c.authors.length) continue;
      const out = [], aliasKeys = new Set();
      let aliasHit = false;
      for (const raw of c.authors) {
        const resolved = String(this.resolveAlias('authors', raw) ?? '').trim();
        if (!resolved) continue;
        const key = tagKey(resolved) || resolved.toLowerCase();
        if (resolved !== raw) {
          // 只折叠别名带来的重复：同一规范写法已经在列表里就跳过。
          aliasHit = true;
          if (aliasKeys.has(key) || out.some(x => (tagKey(x) || x.toLowerCase()) === key)) continue;
          aliasKeys.add(key); out.push(resolved);
        } else {
          // 非别名写法原样保留（不顺手合并其他繁简/近似重复作者）。
          if (aliasKeys.has(key)) continue;
          out.push(raw);
        }
      }
      if (!aliasHit) continue;
      if (out.length === c.authors.length && out.every((x, i) => x === c.authors[i])) continue;
      c.authors = out;
      changed = true;
    }
    return changed;
  }

  /** 顶部栏背景区域已移除：清掉旧数据里遗留的 topBg* 字段，避免废弃配置继续写回 user.json。 */
  normalizeLegacyBg() {
    const s = this.data.settings;
    if (!s) return false;
    let changed = false;
    for (const k of Object.keys(s)) {
      if (/^topBg[A-Z]/.test(k)) { delete s[k]; changed = true; }
    }
    return changed;
  }

}

module.exports = StoreNormalizeMixin.prototype;
