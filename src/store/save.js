'use strict';
/** Store 原子落盘、节流写盘、阅读统计与只读访问器 / 合集派生标签。 */
const fs = require('fs');
const path = require('path');
const { nowISO } = require('../util');
const { tagKey, ignoredKey } = require('../tag-normalize');
const { DATA_DIR, DATA_FILE, USER_FILE, META_FIELDS, writeDurableSync, verifyJsonFile, renameWithRetry, splitForDisk } = require('./shared');

class StoreSaveMixin {
  /**
   * 一次性精简旧数据：无效标签现在由全局 ignoredTags 统一拦截，不需要给每部作品各抄一份。
   * 旧版把 96 条全局无效标签写进 2696 部作品的 excludedMeta，共 258851/258863 条冗余登记，
   * 让 library.json 凭空多出约 4.7MB。这里只删「与全局清单同字段同名」的登记；
   * 用户单独删过、且不在全局清单里的值会原样保留。改动前自动留一份 .bak。
   */
  compactExcludedMeta() {
    const byField = new Map();
    for (const t of (this.data.ignoredTags || [])) {
      const key = ignoredKey(t.name);
      if (!META_FIELDS.includes(t.field) || !key) continue;
      if (!byField.has(t.field)) byField.set(t.field, new Set());
      byField.get(t.field).add(key);
    }
    if (!byField.size) return false;
    let changed = false, removed = 0, comics = 0;
    for (const c of this.data.comics || []) {
      const ex = c.excludedMeta;
      if (!ex || typeof ex !== 'object' || Array.isArray(ex)) continue;
      let touched = false;
      for (const [field, keys] of byField) {
        const arr = ex[field];
        if (!Array.isArray(arr) || !arr.length) continue;
        const next = arr.filter(x => !keys.has(ignoredKey(x)));
        if (next.length === arr.length) continue;
        removed += arr.length - next.length;
        if (next.length) ex[field] = next; else delete ex[field];
        touched = true;
      }
      if (!Object.keys(ex).length) delete c.excludedMeta;
      if (touched) { comics++; changed = true; }
    }
    if (!changed) return false;
    try { if (fs.existsSync(DATA_FILE)) fs.copyFileSync(DATA_FILE, DATA_FILE + '.excluded-compact.bak'); } catch (_) {}
    console.log(`[IceDay] 已精简 ${comics} 部作品里 ${removed} 条重复的无效标签登记（全局清单已覆盖，原文件见 .excluded-compact.bak）`);
    return true;
  }

  /**
   * 启动时恢复上次未落盘的数据：每个进程用独立 tmp，崩溃/占用后会留下比正式文件更新的快照。
   * 只恢复「mtime 更新且 JSON 有效且含作品」的 tmp；恢复前先备份正式文件，绝不静默丢弃数据。
   */
  recoverTmp() {
    let names;
    try { names = fs.readdirSync(DATA_DIR); } catch (_) { return; }
    const mainStat = fs.existsSync(DATA_FILE) ? fs.statSync(DATA_FILE) : null;
    const candidates = names.filter(n => n.startsWith('library.json.tmp'))
      .map(n => path.join(DATA_DIR, n))
      .filter(p => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } })
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    for (const file of candidates) {
      try {
        const stat = fs.statSync(file);
        if (mainStat && stat.mtimeMs <= mainStat.mtimeMs) continue; // 旧残留，保留不删
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!parsed || !Array.isArray(parsed.comics) || !parsed.comics.length) continue;
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const bak = DATA_FILE + '.pre-recover-' + stamp + '.bak';
        if (fs.existsSync(DATA_FILE)) fs.copyFileSync(DATA_FILE, bak);
        fs.renameSync(file, DATA_FILE);
        console.warn(`[IceDay] 已恢复上次未落盘的数据：${path.basename(file)}（原文件备份为 ${path.basename(bak)}）`);
        break;
      } catch (e) {
        console.warn(`[IceDay] 恢复 ${path.basename(file)} 失败：${e.message}`);
      }
    }
  }

  /** 原子写 data/user.json（tmp + fsync + 回读 JSON 校验 + 重命名，Windows 占用时短暂重试）。 */
  _writeUserFile(user) {
    const tmp = USER_FILE + '.tmp.' + process.pid;
    const json = JSON.stringify(user);
    const valid = v => !!v && typeof v === 'object' && !Array.isArray(v);
    try {
      writeDurableSync(tmp, json);
      if (!verifyJsonFile(tmp, valid)) throw new Error('写入后回读校验失败');
      renameWithRetry(tmp, USER_FILE);
      return true;
    } catch (e) {
      if (e && ['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'EAGAIN'].includes(e.code)) {
        // rename 持续被占用：回退直接覆盖写入（同样 fsync + 校验）。
        try {
          writeDurableSync(USER_FILE, json);
          if (!verifyJsonFile(USER_FILE, valid)) throw new Error('回退写入校验失败');
          try { fs.unlinkSync(tmp); } catch (_) {}
          console.warn(`[IceDay] 保存回退：user.json rename 持续失败（${e.code}），已直接覆盖写入`);
          return true;
        } catch (e2) {
          console.error(`[IceDay] 保存用户数据失败：${e2.message}；最新数据已保留在 ${path.basename(tmp)}`);
          return false;
        }
      }
      console.error(`[IceDay] 保存用户数据失败：${e.message}；最新数据已保留在 ${path.basename(tmp)}`);
      return false;
    }
  }

  /** 立即落盘（唯一真正写磁盘的入口），并推进数据版本号使派生缓存失效。 */
  save() {
    if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
    this._dirty = false;
    this._rev++;
    // 跨天后第一次写盘前先补一份当日自动备份（软件长期不关时靠这里）。
    this._snapshotDaily();
    // 拆成两份：先写用户数据（user.json），再写作品库（library.json，不含任何用户字段）。
    // 顺序保证中途失败时最坏只是作品库偏旧，用户数据绝不丢。
    const { lib, user } = splitForDisk(this.data);
    if (!this._writeUserFile(user)) return false;
    // 进程独立 tmp：两个实例同时保存不会互相覆盖同一个 library.json.tmp。
    const tmp = DATA_FILE + '.tmp.' + process.pid;
    // JSON 是程序数据而非人工排版文档：紧凑写盘不改变任何值，能省下约四分之一体积，
    // 也减少每次保存时的字符串分配与磁盘写入。旧文件会在下一次正常保存时自动转为紧凑格式。
    const json = JSON.stringify(lib);
    const libCount = Array.isArray(lib.comics) ? lib.comics.length : 0;
    const valid = v => !!v && typeof v === 'object' && !Array.isArray(v)
      && Array.isArray(v.comics) && v.comics.length === libCount;
    try {
      writeDurableSync(tmp, json);
      // 写入后回读校验：JSON 无效或作品数对不上时绝不 rename 覆盖原文件。
      if (!verifyJsonFile(tmp, valid)) throw new Error('写入后回读校验失败（JSON 无效或作品数不一致）');
      renameWithRetry(tmp, DATA_FILE);
      return true;
    } catch (e) {
      if (e && ['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'EAGAIN'].includes(e.code)) {
        // 仍被占用：直接覆盖目标文件；成功就清掉 tmp。这是极端回退，正常路径永远走 rename。
        try {
          writeDurableSync(DATA_FILE, json);
          if (!verifyJsonFile(DATA_FILE, valid)) throw new Error('回退写入校验失败');
          try { fs.unlinkSync(tmp); } catch (_) {}
          console.warn(`[IceDay] 保存回退：rename 持续失败（${e.code}），已直接覆盖写入 library.json`);
          return true;
        } catch (e2) {
          // 绝不因写盘失败让主进程崩掉；最新数据完整保留在 tmp，下次启动 recoverTmp() 会自动恢复。
          console.error(`[IceDay] 保存失败：${e2.message}；最新数据已保留在 ${path.basename(tmp)}，下次启动会自动恢复`);
          return false;
        }
      }
      // 校验失败或其它写盘错误：原数据文件未被改动，最新数据仍在内存中。
      console.error(`[IceDay] 保存失败：${e.message}；原数据文件未改动`);
      try { fs.unlinkSync(tmp); } catch (_) {}
      return false;
    }
  }

  /**
   * 延迟合并写盘：只标记脏数据，delay 毫秒内的多次调用合并为一次 save。
   * 用于阅读进度这类高频、可容忍秒级延迟的写入；关键数据仍走 save() 立即落盘。
   */
  saveSoon(delay = 1200) {
    this._dirty = true;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => { this._saveTimer = null; if (this._dirty) this.save(); }, delay);
    if (this._saveTimer.unref) this._saveTimer.unref();
  }

  /** 有未落盘改动时立即写入（退出/关闭阅读器前调用，保证进度不丢）。 */
  flushSave() {
    if (this._dirty || this._saveTimer) this.save();
  }

  /**
   * 累计阅读统计（阅读时长秒数 + 翻页数）。前端周期性上报增量，这里只做归一化与合并。
   * 单次上报设上限，避免异常/乱传把统计写成天文数字；返回合并后的快照供前端核对。
   * meta：{ view, comicId, tags, authors }。年度报告 2027 起按 log/views 精确统计，
   * 不回溯拆分历史累计 seconds/pages；log 只保留近两年，防止 user.json 无界增长。
   */
  addReadStats(seconds, pages, meta = {}) {
    const num = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };
    const rs = this.data.readStats || (this.data.readStats = { seconds: 0, pages: 0 });
    const addSec = Math.min(num(seconds), 86400);
    const addPages = Math.min(num(pages), 100000);
    rs.seconds = (Number.isFinite(rs.seconds) && rs.seconds > 0 ? rs.seconds : 0) + addSec;
    rs.pages = (Number.isFinite(rs.pages) && rs.pages > 0 ? rs.pages : 0) + addPages;
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const now = nowISO();
    const m = meta && typeof meta === 'object' ? meta : {};
    const comicId = String(m.comicId || '').trim().slice(0, 80);
    // 年度报告按自然年统计：daily 按本地日期累加，从本次生效起记录；
    // 历史累计的 seconds/pages 无法回溯拆分到具体某一天，报告里另作「累计至今」参考。
    if (addSec > 0 || addPages > 0) {
      const daily = rs.daily && typeof rs.daily === 'object' && !Array.isArray(rs.daily) ? rs.daily : (rs.daily = {});
      const slot = daily[day] && typeof daily[day] === 'object' ? daily[day] : (daily[day] = { seconds: 0, pages: 0 });
      slot.seconds = (Number(slot.seconds) > 0 ? Math.floor(Number(slot.seconds)) : 0) + addSec;
      slot.pages = (Number(slot.pages) > 0 ? Math.floor(Number(slot.pages)) : 0) + addPages;
      if (comicId) {
        const listOf = v => Array.isArray(v)
          ? [...new Set(v.map(x => String(x ?? '').trim()).filter(Boolean))].slice(0, 12) : [];
        const log = Array.isArray(rs.log) ? rs.log : (rs.log = []);
        log.push({ t: now, c: comicId, s: addSec, p: addPages, tags: listOf(m.tags), authors: listOf(m.authors) });
      }
    }
    if (m.view && comicId) {
      const views = Array.isArray(rs.views) ? rs.views : (rs.views = []);
      const last = views[views.length - 1];
      // 5 秒内同一作品重复上报只算一次，避免并发 flush 把观看次数翻倍。
      const t = Date.parse(now);
      if (!last || last.c !== comicId || Math.abs(t - Date.parse(String(last.t || ''))) > 5000) {
        views.push({ t: now, c: comicId });
      }
    }
    if (Array.isArray(rs.log) || Array.isArray(rs.views)) this._trimReadLog(rs);
    this.saveSoon();
    return { seconds: rs.seconds, pages: rs.pages };
  }

  /** 只保留近两年的阅读明细（按片段时间年份），上限 30000 条；daily 同样按两年裁剪。 */
  _trimReadLog(rs) {
    const minYear = new Date().getFullYear() - 1;
    const keep = arr => {
      const out = arr.filter(x => x && Number(String(x.t || '').slice(0, 4)) >= minYear);
      return out.length > 30000 ? out.slice(-30000) : out;
    };
    if (Array.isArray(rs.log)) rs.log = keep(rs.log);
    if (Array.isArray(rs.views)) rs.views = keep(rs.views);
    if (rs.daily && typeof rs.daily === 'object') {
      for (const k of Object.keys(rs.daily)) if (Number(k.slice(0, 4)) < minYear) delete rs.daily[k];
    }
  }

  get readStats() { return this.data.readStats || { seconds: 0, pages: 0 }; }

  get revision() { return this._rev; }

  get comics() { return this.data.comics; }
  get folders() { return this.data.folders; }
  get shelfTags() { return this.data.shelfTags; }
  get collections() { return this.data.collections; }
  get bookmarks() { return this.data.bookmarks; }
  get settings() { return this.data.settings; }

  /**
   * 按 id 取作品。列表/合集并集/批量抓取里这是最高频的查找（单次搜索可达数千次），
   * 线性 find 会让耗时随库规模线性增长。这里用惰性 Map 索引：数组被整体替换（filter 赋值）
   * 或长度变化（push/splice）时自动重建，其余情况直接命中。元素字段被原地修改不影响索引
   * （索引存的是对象引用，改的是同一对象）。
   */
  comic(id) {
    const arr = this.data.comics;
    if (!this._idIndex || this._idIndexArr !== arr || this._idIndexLen !== arr.length) {
      const m = new Map();
      for (const c of arr) if (!m.has(c.id)) m.set(c.id, c);
      this._idIndex = m; this._idIndexArr = arr; this._idIndexLen = arr.length;
    }
    return this._idIndex.get(id);
  }

  /**
   * 合集的标签/作者/登场人物/作品全部继承自它包含的每一部作品（并集，去重保序）。
   * 读时派生：成员的元数据后续更新、加入或移出，合集的标签立刻跟着变，不需要回写磁盘。
   * 普通作品原样返回同一个对象（零拷贝），只有合集会拿到一份派生副本。
   */
  withBundleTags(c) {
    if (!c || !c.isBundle || !Array.isArray(c.bundleIds)) return c;
    const out = Object.assign({}, c);
    for (const k of ['tags', 'authors', 'characters', 'works']) {
      // 并集按规范化 key 去重：NTR / ntr、（松果）/ 松果 视为同一标签；别名解析到规范写法。
      // 无效标签库里的条目（严格同名）不进入合集派生标签。
      const seen = new Set(), arr = [];
      for (const id of c.bundleIds) {
        const m = this.comic(id);
        for (const v of (m && Array.isArray(m[k]) ? m[k] : [])) {
          if (this.isIgnoredTag(k, v)) continue;
          const name = this.resolveAlias(k, v);
          const key = this.canonicalKey(k, name);
          if (!key || seen.has(key)) continue;
          seen.add(key); arr.push(name);
        }
      }
      out[k] = arr;
    }
    // 合集自动带「合集」标签：标签云、详情标签栏、标签筛选都能一次找出所有合集。
    // 只在读时派生，不写回磁盘——成员增删后仍由并集实时维护。
    if (!(out.tags || []).some(t => tagKey(t) === tagKey('合集')) && !this.isIgnoredTag('tags', '合集')) {
      out.tags = ['合集', ...(out.tags || [])];
    }
    return out;
  }

}

module.exports = StoreSaveMixin.prototype;
