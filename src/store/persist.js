'use strict';
/** Store 数据加载、每日轮转快照与损坏备份恢复。 */
const fs = require('fs');
const path = require('path');
const { nowISO } = require('../util');
const { nameKey } = require('../scanner');
const { tagKey } = require('../tag-normalize'); const pathRef = require('../path-ref');
const { DEFAULT_HABIT_ID, HABIT_IDS } = require('../habits');
const dataBackup = require('../data-backup');
const { DATA_DIR, DATA_FILE, USER_FILE, BACKUP_KEEP, USER_TOP_KEYS, USER_COMIC_KEYS, META_FIELDS, DEFAULT, verifyJsonFile, renameWithRetry } = require('./shared');

class StorePersistMixin {
  /**
   * 每天最多创建一份自动备份快照（保留最近 BACKUP_KEEP 份，默认在 Documents/IceDayBackups）。
   * 同一天已存在快照就直接跳过；没有有效作品库（新用户/空库）时不创建。
   */
  _snapshotDaily() {
    const day = dataBackup.dayStamp(new Date());
    if (this.settings.autoBackup === false || this._snapshotDay === day) return;
    try {
      const root = dataBackup.backupRoot();
      if (dataBackup.hasSnapshotOn(day, root)) { this._snapshotDay = day; return; }
      const dir = dataBackup.createSnapshot({ libraryFile: DATA_FILE, userFile: USER_FILE, root, keep: BACKUP_KEEP });
      if (dir) {
        this._snapshotDay = day;
        console.log(`[IceDay] 已创建自动备份：${dir}`);
      }
    } catch (e) { console.warn('[IceDay] 自动备份失败：' + e.message); }
  }

  /**
   * 数据文件损坏时的自动恢复：先备份损坏文件（.corrupt-*.bak），
   * 再从最近一份有效自动备份复制回正式路径；无可用备份/恢复失败返回 null（绝不静默覆盖）。
   */
  _recoverFileFromBackup(file, fileName, validate) {
    try {
      if (fs.existsSync(file)) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        try { fs.copyFileSync(file, `${file}.corrupt-${stamp}.bak`); } catch (_) {}
      }
    } catch (_) {}
    const snap = dataBackup.latestValidSnapshot({ fileName, validate, root: dataBackup.backupRoot() });
    if (!snap) return null;
    try {
      const tmp = `${file}.restore.${process.pid}`;
      fs.copyFileSync(snap.file, tmp);
      if (!verifyJsonFile(tmp, validate)) throw new Error('备份内容校验失败');
      renameWithRetry(tmp, file);
      console.warn(`[IceDay] ${fileName} 损坏，已从自动备份恢复：${snap.name}/${fileName}（损坏文件已另存为 .corrupt-*.bak）`);
      return snap.value;
    } catch (e) {
      console.warn(`[IceDay] 从自动备份恢复 ${fileName} 失败：${e.message}`);
      try { fs.unlinkSync(`${file}.restore.${process.pid}`); } catch (_) {}
      return null;
    }
  }

  load() {
    let raw = null;
    try {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed;
    } catch (_) { raw = null; }
    // 文件不存在（全新库）按空库；存在但解析失败或缺少 comics 数组时，从最近一份有效自动备份恢复。
    if (fs.existsSync(DATA_FILE) && (!raw || !Array.isArray(raw.comics))) {
      const recovered = this._recoverFileFromBackup(DATA_FILE, 'library.json',
        v => !!v && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.comics));
      if (recovered) raw = recovered;
    }
    if (!raw) raw = {};
    // 用户数据：优先读 data/user.json；没有时从旧 library.json 的字段迁移（首次启动自动拆分）。
    let user = null;
    if (fs.existsSync(USER_FILE)) {
      try {
        const u = JSON.parse(fs.readFileSync(USER_FILE, 'utf8'));
        if (u && typeof u === 'object' && !Array.isArray(u)) user = u;
        else throw new Error('内容不是 JSON 对象');
      } catch (e) {
        // user.json 损坏：先备份损坏文件并尝试从最近自动备份恢复；绝不静默覆盖。
        console.warn('[IceDay] user.json 解析失败：' + e.message);
        user = this._recoverFileFromBackup(USER_FILE, 'user.json',
          v => !!v && typeof v === 'object' && !Array.isArray(v));
        if (!user) console.warn('[IceDay] user.json 没有可用的自动备份，损坏文件已另存为 .corrupt-*.bak');
      }
    }
    const hasLegacy = USER_TOP_KEYS.some(k => k in raw) ||
      (Array.isArray(raw.comics) && raw.comics.some(c => USER_COMIC_KEYS.some(k => k in c)));
    if (!user && hasLegacy) {
      try {
        if (fs.existsSync(DATA_FILE)) {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-');
          fs.copyFileSync(DATA_FILE, DATA_FILE + '.bak-split-' + stamp + '.bak');
        }
      } catch (_) {}
      this._needSplitSave = true;
      console.log('[IceDay] 检测到旧版数据：正在把用户数据拆分到 data/user.json（原 library.json 已备份为 .bak-split-*.bak）');
    }
    try {
      const d = Object.assign(DEFAULT(), raw);
      // user.json 优先：顶层用户字段与作品上的行为字段都以它为准。
      if (user) {
        for (const k of USER_TOP_KEYS) if (user[k] !== undefined) d[k] = user[k];
        const map = (user.comics && typeof user.comics === 'object' && !Array.isArray(user.comics)) ? user.comics : {};
        for (const c of (Array.isArray(d.comics) ? d.comics : [])) {
          for (const k of USER_COMIC_KEYS) delete c[k];
          const rec = map[c.id];
          if (rec && typeof rec === 'object') for (const k of USER_COMIC_KEYS) if (rec[k] !== undefined) c[k] = rec[k];
        }
      }
      d.settings = Object.assign(DEFAULT().settings, (user && user.settings) || raw.settings || {});
      // 旧抓取插件前端曾把模板占位符直接当 input value，保存设置后会把站点地址/搜索模板/代理/禁漫账号
      // 写成字面量（例如 ${...}）。只识别这四条精确的旧占位符，修好后空串会回落到程序内默认值。
      {
        const bad = {
          metadataBaseUrl: "${esc(s.metadataBaseUrl || 'https://18comic.vip')}",
          metadataSearchPath: "${esc(s.metadataSearchPath || '/search/photos?search_query={code}')}",
          proxy: "${esc(s.proxy || '')}",
          jmUser: "${esc(s.jmUser || '')}"
        };
        for (const [k, v] of Object.entries(bad)) if (d.settings[k] === v) d.settings[k] = '';
      }
      if (!HABIT_IDS.has(d.settings.defaultHabitId)) d.settings.defaultHabitId = DEFAULT_HABIT_ID;
      if (!Array.isArray(d.settings.harmonySecurityQuestions)) d.settings.harmonySecurityQuestions = [''];
      if (!Array.isArray(d.settings.harmonySecurityAnswers)) d.settings.harmonySecurityAnswers = [''];
      // 密保问题由旧的固定 3 道改为可增删：规整成等长、逐行对应的变长数组，
      // 剔除「问题与答案都空」的空行；一道都没设置时只留 1 行（默认只有一个问题）。
      {
        const qs = d.settings.harmonySecurityQuestions, as = d.settings.harmonySecurityAnswers;
        const rows = [];
        for (let i = 0, n = Math.max(qs.length, as.length); i < n; i++) {
          const q = String(qs[i] ?? '').trim(), a = String(as[i] ?? '').trim();
          if (q || a) rows.push([q, a]);
        }
        if (!rows.length) rows.push(['', '']);
        d.settings.harmonySecurityQuestions = rows.map(r => r[0]);
        d.settings.harmonySecurityAnswers = rows.map(r => r[1]);
      }
      if (!Array.isArray(d.settings.harmonyExemptTags)) d.settings.harmonyExemptTags = [];
      // 搜索历史：加载旧数据时补齐，去空/去重/限长，避免历史脏数据越积越多。
      d.settings.searchHistory = Array.isArray(d.settings.searchHistory)
        ? [...new Set(d.settings.searchHistory.map(x => String(x ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120)).filter(Boolean))].slice(0, 30)
        : [];
      // 九宫格手势密码已移除：旧数据若停在 gesture，手势序列不是合法数字密码，
      // 留着会永远校验不过，直接清掉旧密码并复位为 pin。
      if (d.settings.harmonyPassType === 'gesture') d.settings.harmonyPass = '';
      d.settings.harmonyPassType = 'pin';
      d.settings.harmonyDefaultOn = !!d.settings.harmonyDefaultOn;
      if (!Array.isArray(d.readerThemes)) d.readerThemes = [];
      if (!Array.isArray(d.bookmarks)) d.bookmarks = [];
      // 阅读统计：旧数据缺字段补零，非数字/负数一律归零，避免把脏值带进累计；
      // daily/log/views 是年度报告 2027 起的明细，必须原样保留并归一化，不能重建对象丢掉。
      {
        const rs = (d.readStats && typeof d.readStats === 'object' && !Array.isArray(d.readStats)) ? d.readStats : {};
        const num = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };
        const normList = v => Array.isArray(v)
          ? [...new Set(v.map(x => String(x ?? '').trim()).filter(Boolean))].slice(0, 12) : [];
        const next = { seconds: num(rs.seconds), pages: num(rs.pages) };
        if (rs.daily && typeof rs.daily === 'object' && !Array.isArray(rs.daily)) {
          const daily = {};
          for (const [day, v] of Object.entries(rs.daily)) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !v || typeof v !== 'object') continue;
            daily[day] = { seconds: num(v.seconds), pages: num(v.pages) };
          }
          next.daily = daily;
        }
        next.log = Array.isArray(rs.log)
          ? rs.log.filter(x => x && typeof x === 'object' && x.t && x.c).map(x => ({
            t: String(x.t).slice(0, 40), c: String(x.c).slice(0, 80),
            s: num(x.s), p: num(x.p), tags: normList(x.tags), authors: normList(x.authors)
          })) : [];
        next.views = Array.isArray(rs.views)
          ? rs.views.filter(x => x && typeof x === 'object' && x.t && x.c).map(x => ({
            t: String(x.t).slice(0, 40), c: String(x.c).slice(0, 80)
          })) : [];
        this._trimReadLog(next);
        d.readStats = next;
      }
      // Ehentai-Tag 绑定关系：必须是普通对象，脏值一律重置为空表。
      d.ehBindings = (d.ehBindings && typeof d.ehBindings === 'object' && !Array.isArray(d.ehBindings)) ? d.ehBindings : {};
      // 左栏快捷标签：只留合法字段与名称，按 tag+field 去重；旧数据没有就是空。
      d.pinTags = (Array.isArray(d.pinTags) ? d.pinTags : [])
        .filter(t => t && META_FIELDS.includes(t.field) && String(t.tag || '').trim())
        .map(t => ({ tag: String(t.tag).trim(), field: t.field }))
        .filter((t, i, arr) => arr.findIndex(x => x.field === t.field && x.tag.toLowerCase() === t.tag.toLowerCase()) === i);
      // 无效标签库：只保留合法字段名，防止旧数据/手改把清理逻辑带偏。
      d.ignoredTags = (Array.isArray(d.ignoredTags) ? d.ignoredTags : [])
        .filter(t => t && META_FIELDS.includes(t.field) && String(t.name || '').trim())
        .map(t => ({ field: t.field, name: String(t.name).trim(), createdAt: t.createdAt || nowISO() }));
      // 相似标签库别名：只保留合法字段与非空名称，同字段同别名只留最后一条。
      {
        const seenAlias = new Set();
        const aliases = [];
        for (const a of (Array.isArray(d.tagAliases) ? d.tagAliases : [])) {
          if (!a || !META_FIELDS.includes(a.field)) continue;
          const alias = String(a.alias || '').trim(), canonical = String(a.canonical || '').trim();
          const ak = tagKey(alias);
          if (!alias || !canonical || !ak || tagKey(canonical) === ak) continue;
          const k = a.field + '|' + ak;
          if (seenAlias.has(k)) continue;
          seenAlias.add(k);
          aliases.push({ field: a.field, alias, canonical, createdAt: a.createdAt || nowISO() });
        }
        d.tagAliases = aliases;
      }
      // 等效标签：只保留合法字段、至少两个不同名字的组；同名去重，含交集的组合并为一组。
      {
        const groups = [];
        for (const g of (Array.isArray(d.equivalentTags) ? d.equivalentTags : [])) {
          if (!g || !META_FIELDS.includes(g.field) || !Array.isArray(g.names)) continue;
          const names = [];
          const keys = new Set();
          for (const raw of g.names) {
            const n = String(raw || '').trim();
            const k = nameKey(n);
            if (!n || !k || keys.has(k)) continue;
            keys.add(k);
            names.push(n);
          }
          if (names.length < 2) continue;
          // 与已有组共享名字时合并，避免同一名字同时属于两个等效组。
          const hit = [];
          for (let i = 0; i < groups.length; i++) {
            if (groups[i].field !== g.field) continue;
            const gk = groups[i]._keys || (groups[i]._keys = new Set(groups[i].names.map(nameKey)));
            if (names.some(n => gk.has(nameKey(n)))) hit.push(i);
          }
          if (!hit.length) {
            groups.push({ field: g.field, names, createdAt: g.createdAt || nowISO(), _keys: keys });
          } else {
            const keep = groups[hit[0]];
            for (const n of names) {
              const k = nameKey(n);
              if (!keep._keys.has(k)) { keep._keys.add(k); keep.names.push(n); }
            }
            for (let i = hit.length - 1; i >= 1; i--) { groups.splice(hit[i], 1); }
          }
        }
        d.equivalentTags = groups.map(g => ({ field: g.field, names: g.names, createdAt: g.createdAt }));
      }
      const mig = pathRef.decodeLibraryData(d);
      if (mig.needsMigration) this._needPathRefMigration = true;
      return d;
    } catch (_) {
      return DEFAULT();
    }
  }

}

module.exports = StorePersistMixin.prototype;
