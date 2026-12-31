'use strict';
/** Store 作品/书库/收藏夹/左栏标签管理、facets 去重视图与 stats 统计聚合。 */
const fs = require('fs');
const path = require('path');
const { nowISO, idFrom } = require('../util');
const { tagKey } = require('../tag-normalize');
const { detachByIds } = require('../bundles');
const { META_FIELDS } = require('./shared');

class StoreLibraryMixin {
  /** 删除合集/作品后的自愈：
   *  1) 被删的若是合集本身，先释放它的全部成员（清 inBundleId），否则成员会留下
   *     一个指向不存在合集的 inBundleId，从书库/首页/统计里永久消失。
   *  2) 被删的若是普通作品，从所属合集的分册清单里摘掉，避免留下失效分册；
   *     只剩 0/1 部时合集失去意义，自动解散并把剩余那部放回书库。 */
  detachBundleMembers(ids) {
    const set = new Set(ids.map(String));
    let changed = false;
    // 1) 删除合集本身：先解放其成员。
    for (const c of this.data.comics) {
      if (!c.isBundle || !set.has(String(c.id))) continue;
      if (detachByIds(this, c.bundleIds, c.id)) changed = true;
    }
    // 2) 删除普通作品：从各合集分册里摘掉。
    for (const c of this.data.comics) {
      if (!c.isBundle || !Array.isArray(c.bundleIds)) continue;
      const next = c.bundleIds.filter(id => !set.has(id));
      if (next.length === c.bundleIds.length) continue;
      c.bundleIds = next;
      changed = true;
      // 只剩 0/1 部时合集失去意义，直接解散，剩余那部也回到书库。
      if (next.length < 2) {
        detachByIds(this, next, c.id);
        this.data.comics = this.data.comics.filter(x => x.id !== c.id);
      }
    }
    return changed;
  }

  removeComic(id) {
    const before = this.data.comics.length;
    const detached = this.detachBundleMembers([id]);
    this.data.comics = this.data.comics.filter(c => c.id !== id);
    if (this.data.comics.length !== before || detached) this.save();
    return before - this.data.comics.length;
  }

  removeComics(ids) {
    const set = new Set(ids.map(String));
    const detached = this.detachBundleMembers(ids);
    const before = this.data.comics.length;
    this.data.comics = this.data.comics.filter(c => !set.has(c.id));
    const removed = before - this.data.comics.length;
    if (removed || detached) this.save();
    return removed;
  }

  addFolder(p, opts = {}) {
    if (!this.data.folders.some(f => f.path.toLowerCase() === p.toLowerCase())) {
      this.data.folders.push({ path: p, addedAt: nowISO(), enabled: true });
      if (!opts.deferred) this.save();
    }
  }

  /**
   * 书库是否参与展示。enabled 缺省视为 true（兼容旧数据，不重写 library.json）。
   * 停用的书库只从「显示层」屏蔽，作品记录、标签、评分一概保留，随时可重新启用。
   */
  isFolderEnabled(f) {
    return !f || f.enabled !== false;
  }

  /** 作品是否落在某个已停用的书库下（Windows 大小写不敏感，兼容 / 与 \）。 */
  comicInDisabledFolder(c) {
    const disabled = this.data.folders.filter(f => f.enabled === false);
    if (!disabled.length) return false;
    const p = String(c.folderRoot || path.dirname(c.path || '') || '').toLowerCase();
    const cp = String(c.path || '').toLowerCase();
    return disabled.some(f => {
      const r = String(f.path || '').toLowerCase();
      if (!r) return false;
      const hit = x => x === r || x.startsWith(r + path.sep) || x.startsWith(r + '/');
      return hit(p) || hit(cp);
    });
  }

  /** 启用 / 停用书库。检视库等由程序管理的库不允许停用。 */
  setFolderEnabled(p, enabled) {
    const f = this.folderByPath(p);
    if (!f) throw new Error('书库不存在');
    if (f.isDuplicates || f.isFailed) throw new Error('该库由程序管理，不能停用');
    f.enabled = enabled === false ? false : true;
    this.save(); // _rev++ → visible/query/facets/stats/boot 缓存一并失效
    return f;
  }

  /**
   * 按前端给出的完整路径顺序重排书库（左侧导航拖拽排序用）。
   * 必须是「当前书库集合的完整排列」：数量一致、无重复、不缺项，否则拒绝，
   * 避免前端漏传导致书库被误删。顺序即 data.folders 数组顺序。
   */
  reorderFolders(paths) {
    const norm = p => String(p || '').toLowerCase();
    const cur = this.data.folders;
    const wanted = (paths || []).map(norm);
    const current = cur.map(f => norm(f.path));
    if (wanted.length !== current.length || new Set(wanted).size !== current.length) return false;
    if (current.some(p => !wanted.includes(p))) return false;
    const byPath = new Map(cur.map(f => [norm(f.path), f]));
    this.data.folders = wanted.map(p => byPath.get(p));
    this.save();
    return true;
  }

  /** 按路径取书库条目（Windows 大小写不敏感）。 */
  folderByPath(p) {
    const key = String(p || '').toLowerCase();
    return this.data.folders.find(f => f.path.toLowerCase() === key) || null;
  }

  /**
   * 按前端给出的完整「路径 + 层级」列表重排/升级书库导航。
   * 层级：1 = 左侧一级导航项，2 = 「本地库」下的二级项（默认）。
   * 必须覆盖当前全部书库且不重复，避免前端漏传导致书库丢失。
   */
  setFolderTree(items) {
    const norm = p => String(p || '').toLowerCase();
    const cur = this.data.folders;
    if (!Array.isArray(items) || items.length !== cur.length) return false;
    const paths = items.map(x => norm(x && x.path));
    if (new Set(paths).size !== cur.length) return false;
    if (cur.some(f => !paths.includes(norm(f.path)))) return false;
    if (items.some(x => ![1, 2].includes(Number(x && x.level)))) return false;
    const byPath = new Map(cur.map(f => [norm(f.path), f]));
    this.data.folders = items.map(x => {
      const f = byPath.get(norm(x.path));
      f.level = Number(x.level) === 1 ? 1 : 2;
      return f;
    });
    this.save();
    return true;
  }

  /** 只改导航层级，不改顺序。 */
  setFolderLevel(p, level) {
    const f = this.folderByPath(p);
    if (!f) throw new Error('书库不存在');
    f.level = Number(level) === 1 ? 1 : 2;
    this.save();
    return f;
  }

  /**
   * 重命名书库在软件里的显示名：只改内存数据里的 name 字段，
   * 绝不动磁盘文件夹真实名称、也不改任何作品路径。
   */
  renameFolderDisplay(p, name) {
    const f = this.folderByPath(p);
    if (!f) throw new Error('书库不存在');
    const n = String(name || '').trim();
    if (!n) throw new Error('显示名称不能为空');
    if (n.length > 40) throw new Error('显示名称不能超过 40 个字符');
    f.name = n;
    this.save();
    return f;
  }

  /**
   * 书库文件夹被整体移动到别处后，批量更新书库根路径与所有作品里指向它的路径。
   * 只在磁盘移动成功后调用；章节是 {name,start,count} 结构，不含路径，无需处理。
   */
  relocateFolder(oldPath, newPath) {
    const f = this.folderByPath(oldPath);
    if (!f) throw new Error('书库不存在');
    const oldKey = String(oldPath).toLowerCase();
    const rep = p => {
      if (!p || typeof p !== 'string') return p;
      const k = p.toLowerCase();
      if (k === oldKey) return newPath;
      if (k.startsWith(oldKey + '\\') || k.startsWith(oldKey + '/')) return newPath + p.slice(oldPath.length);
      return p;
    };
    f.path = newPath;
    let comics = 0;
    for (const c of this.data.comics) {
      let hit = false;
      for (const key of ['path', 'folderPath', 'cover', 'folderRoot', 'originalPath', 'recycledPath']) {
        if (!c[key]) continue;
        const next = rep(c[key]);
        if (next !== c[key]) hit = true;
        c[key] = next;
      }
      if (hit) comics++;
    }
    this.save();
    return { folder: f, comics };
  }

  collection(id) { return this.data.collections.find(c => c.id === id); }
  addCollection(name) {
    const n = String(name || '').trim();
    if (!n) throw new Error('收藏夹名称不能为空');
    if (this.data.collections.some(c => c.name.toLowerCase() === n.toLowerCase())) throw new Error('已存在同名收藏夹');
    const c = { id: idFrom('collection:' + n + ':' + nowISO() + Math.random()), name: n, createdAt: nowISO() };
    this.data.collections.push(c);
    this.save();
    return c;
  }
  renameCollection(id, name) {
    const c = this.collection(id);
    if (!c || c.builtin) throw new Error('该收藏夹不能重命名');
    const n = String(name || '').trim();
    if (!n) throw new Error('收藏夹名称不能为空');
    if (this.data.collections.some(x => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) throw new Error('已存在同名收藏夹');
    c.name = n; this.save(); return c;
  }
  /** 删除自建收藏夹：其中的收藏作品移回默认收藏夹。 */
  removeCollection(id) {
    const c = this.collection(id);
    if (!c || c.builtin) throw new Error('默认收藏夹不能删除');
    let movedBack = 0;
    for (const x of this.data.comics) if (x.favorite && x.collectionId === id) { x.collectionId = 'default'; movedBack++; }
    this.data.collections = this.data.collections.filter(x => x.id !== id);
    this.save();
    return movedBack;
  }
  /**
   * 按前端给出的完整 id 顺序重排收藏夹（左侧导航收藏夹拖拽排序用）。
   * 必须是当前收藏夹集合的完整排列：数量一致、无重复、不缺项，否则拒绝，
   * 避免前端漏传导致收藏夹丢失。顺序即 data.collections 数组顺序。
   */
  setCollectionOrder(ids) {
    const cur = this.data.collections || [];
    const wanted = (Array.isArray(ids) ? ids : []).map(x => String(x || ''));
    if (wanted.length !== cur.length || new Set(wanted).size !== cur.length) return false;
    const byId = new Map(cur.map(c => [c.id, c]));
    if (wanted.some(id => !byId.has(id))) return false;
    this.data.collections = wanted.map(id => byId.get(id));
    this.save();
    return true;
  }

  addShelfTag(tag) {
    if (this.isIgnoredTag('tags', tag)) return;
    if (!this.data.shelfTags.some(t => t.toLowerCase() === tag.toLowerCase())) {
      this.data.shelfTags.push(tag);
      this.save();
    }
  }

  removeShelfTag(tag) {
    this.data.shelfTags = this.data.shelfTags.filter(t => t.toLowerCase() !== tag.toLowerCase());
    this.save();
  }

  /** 左栏「我的标签」拖动排序：只接受字符串键并去重，不要求与当前标签完全一致（新增/删除的键自然忽略）。 */
  setTagOrder(order) {
    if (!Array.isArray(order)) return false;
    const clean = [...new Set(order.map(x => String(x || '').trim()).filter(Boolean))];
    this.data.tagOrder = clean;
    this.save();
    return true;
  }

  /** 左栏快捷标签：同一 tag+field 只留一条（不同字段可同名，如「作者A」与「标签A」）。 */
  addPinTag(tag, field) {
    const t = String(tag || '').trim();
    if (!t || !META_FIELDS.includes(field)) return false;
    if (this.isIgnoredTag(field, t)) return false;
    if ((this.data.pinTags || []).some(x => x.field === field && String(x.tag).toLowerCase() === t.toLowerCase())) return false;
    this.data.pinTags = [...(this.data.pinTags || []), { tag: t, field }];
    this.save();
    return true;
  }

  removePinTag(tag, field) {
    this.data.pinTags = (this.data.pinTags || [])
      .filter(x => !(x.field === field && String(x.tag).toLowerCase() === String(tag || '').toLowerCase()));
    this.save();
  }

  /** 四类元数据的去重视图（按版本号缓存）：分类标签 / 作者 / 登场人物 / 原作。
   *  按规范化 key 聚合：NTR/ntr、（松果）/松果 视为同一个标签，计数合并；
   *  名称取该组使用最多的写法；variants 保留组内所有写法及各自计数（相似标签库展示/统一写法用）。
   *  无效标签在任何字段都不进入候选。 */
  facets() {
    if (this._facetsCache && this._facetsRev === this._rev) return this._facetsCache;
    const buckets = { tags: new Map(), authors: new Map(), characters: new Map(), works: new Map() };
    for (const c of this.data.comics) {
      if (c.lost || c.inBundleId || c.inFailed) continue; // 失联/合集成员/失败件不计入标签云
      if (this.comicInDisabledFolder(c)) continue; // 已停用书库的作品不计入标签云
      // 合集的标签是成员并集，标签云与筛选要按继承后的结果计数。
      const cc = this.withBundleTags(c);
      for (const field of Object.keys(buckets)) {
        const map = buckets[field];
        const seen = new Set(); // 同一部作品内重复/变体只计一次
        for (const v of cc[field] || []) {
          const name = String(this.resolveAlias(field, v) ?? '').trim();
          if (!name || this.isIgnoredTag(field, name)) continue;
          const key = tagKey(name) || name.toLowerCase();
          if (!key || seen.has(key)) continue;
          seen.add(key);
          let g = map.get(key);
          if (!g) { g = { count: 0, variants: new Map() }; map.set(key, g); }
          g.count++;
          g.variants.set(name, (g.variants.get(name) || 0) + 1);
        }
      }
    }
    // 同 key 多种写法并列为同一展示名时：计数相同优先选不带首尾括号/标点、写法更短的那个
    // （如「松果」优于「（松果）」），避免标签云与下拉框显示一个带括号的怪名字。
    const edgeSym = n => (/^[\p{P}\p{S}\s]/u.test(n) || /[\p{P}\p{S}\s]$/u.test(n)) ? 1 : 0;
    const finalize = map => [...map.entries()]
      .map(([key, g]) => {
        const variants = [...g.variants.entries()]
          .map(([name, count]) => ({ name, count }))
          .sort((a, b) => b.count - a.count || edgeSym(a.name) - edgeSym(b.name)
            || String(a.name).length - String(b.name).length || String(a.name).localeCompare(String(b.name)));
        return { name: variants[0].name, count: g.count, key, variants };
      })
      .sort((a, b) => b.count - a.count || String(a.name ?? '').localeCompare(String(b.name ?? '')));
    this._facetsCache = {
      tags: finalize(buckets.tags), authors: finalize(buckets.authors),
      characters: finalize(buckets.characters), works: finalize(buckets.works)
    };
    this._facetsRev = this._rev;
    return this._facetsCache;
  }

  /** 统计聚合：多次 reduce/filter 合并为一次遍历，按版本号缓存。recycleCount 由调用层实时覆盖。 */
  stats(deleteDir) {
    if (this._statsCache && this._statsRev === this._rev) return this._statsCache;
    let comics = 0, pages = 0, favorites = 0, lost = 0, reviews = 0;
    for (const c of this.data.comics) {
      if (this.comicInDisabledFolder(c)) continue; // 已停用书库的作品完全屏蔽，不计入任何统计
      // 失联作品已从磁盘消失且默认隐藏：只单独计入 lost，绝不进入作品数/页数/收藏等统计。
      // 有 recycledPath 的是真回收站条目，不算失联（回收站数量由 listRecycle 单独提供）。
      if (c.lost) { if (!c.recycledPath) lost++; continue; }
      if (c.inBundleId) continue; // 合集成员已整合成一部，不重复计入作品/页数/收藏
      if (c.inFailed) continue;   // 抓取失败件只挂在失败栏，不算书库里的可见作品
      comics++;
      pages += c.pageCount || 0;
      if (c.favorite) favorites++;
      reviews += (c.reviews || []).length;
    }
    let missingFolders = 0;
    for (const f of this.data.folders) if (!fs.existsSync(f.path)) missingFolders++;
    this._statsCache = {
      comics, pages, favorites, lost, missingFolders,
      bookmarks: this.data.bookmarks.length, deleteDir, reviews
    };
    this._statsRev = this._rev;
    return this._statsCache;
  }
}

module.exports = StoreLibraryMixin.prototype;
