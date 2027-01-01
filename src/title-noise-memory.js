'use strict';

/**
 * 标题降噪记忆（2026-12-23 新建）。
 *
 * 用户约定：每抓取一个完整原标题，就记录一条「完整原标题 → 降噪显示名」的降噪记忆；
 * 对某标题降噪拿不准（严格模式未能生成可信显示名）时，记入疑问清单并反馈给用户分析，
 * 抓取流程本身绝不因疑问停下或失败。
 *
 * 本模块只负责记录、持久化与导出，不参与标题降噪计算：
 *  - 降噪规则唯一权威仍是 `src/scanner.js#pickTitleFromName` 与 `src/api-shared.js#displayTitleOf`；
 *  - 记忆文件：`data/title-noise-memory.json`（按原标题去重，重复抓取累加 count）；
 *  - 疑问文件：`data/title-noise-doubts.json` + 可读清单 `data/标题降噪疑问清单.txt`；
 *  - 不修改作品库任何字段，不进入 `library.json`。
 *
 * 抓取侧只通过 `src/api-shared.js#renameComicFolderForFetched()` 调一次 `record()`（所有 JM 抓取入口共用）；
 * 批量状态/前端只读 `stats()`；沙箱测试用 `create(tempDir)` 隔离，不碰真实 data/。
 */

const fs = require('fs');
const path = require('path'); const { APP_ROOT } = require('./root');
const { normalizeAuthorTagsForTitle } = require('./author-tags');

const MEMORY_FILE = 'title-noise-memory.json';
const DOUBTS_FILE = 'title-noise-doubts.json';
const DOUBTS_TXT = '标题降噪疑问清单.txt';
const MEMORY_VERSION = 1;
const SAVE_DELAY_MS = 1000;
const BRACKET_RE = /[\[\]【】()（）{}〔〕]/;

/** 原标题 / 显示名的记忆键：只做空白归一，不改写任何字符（不同写法算不同条目）。 */
function titleKey(raw) {
  return String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
}

/** （作者清洗规则归 author-tags.js 唯一权威，这里不再保留本地副本。） */

/** 写 JSON：先写临时文件再原子改名；改名失败回退直接覆盖，避免 Windows 占用导致写丢。 */
function writeJson(file, obj) {
  const json = JSON.stringify(obj);
  const tmp = file + '.tmp.' + process.pid;
  try {
    fs.writeFileSync(tmp, json, 'utf8');
    try {
      fs.renameSync(tmp, file);
    } catch (_) {
      fs.writeFileSync(file, json, 'utf8');
      try { fs.unlinkSync(tmp); } catch (_e) { /* 已清理 */ }
    }
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_e) { /* 无残留 */ }
    throw e;
  }
}

/** 严格模式拿不准时的疑问说明（给用户看的，简短可操作）。 */
function doubtReason(originalTitle) {
  if (!BRACKET_RE.test(String(originalTitle || ''))) return '清洗后未得到可用作品名（疑似纯噪音/纯编号）';
  return '严格模式拿不准作品名（括号段多候选或无法确认作者段），已保留原标题未改显示名';
}

/**
 * 创建一份独立的标题降噪记忆（生产用默认 data/，测试用临时目录）。
 * @param {string} dataDir 存放记忆文件的数据目录（通常是项目 data/）
 */
function createTitleNoiseMemory(dataDir) {
  const dir = dataDir || path.join(APP_ROOT, 'data');
  const memoryPath = path.join(dir, MEMORY_FILE);
  const doubtsPath = path.join(dir, DOUBTS_FILE);
  const doubtsTxtPath = path.join(dir, DOUBTS_TXT);

  let loaded = false;
  const memory = new Map(); // key(原标题) -> 记忆条目
  const doubts = new Map(); // key(原标题) -> 疑问条目
  let updatedAt = '';
  let saveTimer = null;
  let dirty = false;

  function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    try {
      const mj = JSON.parse(fs.readFileSync(memoryPath, 'utf8'));
      for (const e of Array.isArray(mj.entries) ? mj.entries : []) {
        if (!e || !e.key || !e.originalTitle) continue;
        memory.set(String(e.key), e);
      }
      if (mj.updatedAt) updatedAt = String(mj.updatedAt);
    } catch (_) { /* 首次使用或文件损坏：按空记忆继续，保存时会重建 */ }
    try {
      const dj = JSON.parse(fs.readFileSync(doubtsPath, 'utf8'));
      for (const d of Array.isArray(dj.items) ? dj.items : []) {
        if (!d || !d.key || !d.originalTitle) continue;
        doubts.set(String(d.key), d);
      }
      if (dj.updatedAt && !updatedAt) updatedAt = String(dj.updatedAt);
    } catch (_) { /* 没有疑问文件是正常情况 */ }
  }

  function doubtsSorted() {
    return [...doubts.values()].sort((a, b) => String(b.lastAt || '').localeCompare(String(a.lastAt || '')));
  }

  /** 写疑问 JSON + 可读文本清单（都是小文件，新疑问出现时立即落盘以便及时反馈）。 */
  function writeDoubtsNow() {
    const now = new Date().toISOString();
    updatedAt = now;
    const list = doubtsSorted();
    try {
      fs.mkdirSync(dir, { recursive: true });
      writeJson(doubtsPath, {
        version: MEMORY_VERSION, kind: 'title-noise-doubts', updatedAt: now, items: list
      });
      const lines = [];
      lines.push('标题降噪疑问清单（抓取时自动记录；抓取不会停下来，请逐条帮我分析）');
      lines.push('说明：严格模式拿不准作品名时保留原标题不改显示名；每条含完整原标题、当前显示名、作者与原因。');
      lines.push('更新时间：' + now + '　共 ' + list.length + ' 条');
      lines.push('');
      list.forEach((d, i) => {
        lines.push((i + 1) + '. [' + (d.code || '') + '] ' + d.originalTitle);
        lines.push('   显示名：' + (d.displayTitle || '（未生成，保留原标题）'));
        lines.push('   作者：' + ((d.authors || []).join('、') || '（无）'));
        lines.push('   原因：' + (d.reason || ''));
        lines.push('   最近出现：' + (d.lastAt || '') + (Number(d.count) > 1 ? '（累计 ' + d.count + ' 次）' : ''));
        lines.push('');
      });
      fs.writeFileSync(doubtsTxtPath, lines.join('\n'), 'utf8');
    } catch (e) {
      console.error('保存标题降噪疑问清单失败', e && e.message);
    }
  }

  /** 保存记忆 + 疑问（记忆大文件，仅在节流到期 / flush / 新疑问时写）。 */
  function saveNow() {
    ensureLoaded();
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!dirty) return;
    dirty = false;
    const now = new Date().toISOString();
    updatedAt = now;
    try {
      fs.mkdirSync(dir, { recursive: true });
      writeJson(memoryPath, {
        version: MEMORY_VERSION, kind: 'title-noise-memory', updatedAt: now,
        entries: [...memory.values()]
      });
    } catch (e) {
      console.error('保存标题降噪记忆失败', e && e.message);
    }
    writeDoubtsNow();
  }

  function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; saveNow(); }, SAVE_DELAY_MS);
    if (typeof saveTimer.unref === 'function') saveTimer.unref();
  }

  /**
   * 记录一次抓取到的完整原标题的降噪结果；疑问（空显示名）同时写入疑问清单。
   * @param {{comicId?:string, code?:string, originalTitle?:string, authors?:string[], displayTitle?:string}} input
   * @returns {{key:string, doubt:boolean, entry:object}|null}
   */
  function record(input) {
    ensureLoaded();
    const originalTitle = titleKey(input && input.originalTitle);
    const code = String((input && input.code) || '').trim();
    if (!originalTitle || !code) return null;
    const displayTitle = titleKey(input && input.displayTitle);
    // 作者按唯一规则清洗：括号别名去掉（(松竜)→松竜）、社团名带空格整体保留（Heavy Bunny Addiction 不拆）。
    const authors = normalizeAuthorTagsForTitle(input && input.authors, [originalTitle], 10);
    const now = new Date().toISOString();
    const doubt = !displayTitle;
    const reason = doubt ? doubtReason(originalTitle) : '';
    const key = originalTitle;

    const prev = memory.get(key);
    const entry = prev || { key, originalTitle, firstAt: now, count: 0 };
    entry.originalTitle = originalTitle;
    entry.displayTitle = displayTitle;
    entry.doubt = doubt;
    entry.reason = reason;
    entry.authors = authors;
    entry.code = code;
    entry.comicId = String((input && input.comicId) || '');
    entry.count = (Number(entry.count) || 0) + 1;
    entry.lastAt = now;
    memory.set(key, entry);

    if (doubt) {
      const dprev = doubts.get(key);
      const item = dprev || { key, originalTitle, firstAt: now, count: 0 };
      item.originalTitle = originalTitle;
      item.displayTitle = '';
      item.reason = reason;
      item.authors = authors;
      item.code = code;
      item.comicId = entry.comicId;
      item.count = (Number(item.count) || 0) + 1;
      item.lastAt = now;
      doubts.set(key, item);
      // 疑问及时反馈：疑问 JSON + 文本清单立即落盘；记忆 JSON 走节流。
      writeDoubtsNow();
      dirty = true;
      scheduleSave();
    } else {
      dirty = true;
      scheduleSave();
    }
    return { key, doubt, entry };
  }

  function stats() {
    ensureLoaded();
    return {
      memoryCount: memory.size,
      doubtCount: doubts.size,
      updatedAt: updatedAt || '',
      doubtsFile: 'data/' + DOUBTS_TXT,
      memoryFile: 'data/' + MEMORY_FILE,
      recentDoubts: doubtsSorted().slice(0, 5).map(d => ({
        code: d.code || '',
        originalTitle: d.originalTitle || '',
        displayTitle: d.displayTitle || '',
        reason: d.reason || '',
        authors: d.authors || [],
        lastAt: d.lastAt || '',
        count: Number(d.count) || 0
      }))
    };
  }

  function getDoubts() {
    ensureLoaded();
    return doubtsSorted();
  }

  function getEntries(limit) {
    ensureLoaded();
    const arr = [...memory.values()].sort((a, b) => String(b.lastAt || '').localeCompare(String(a.lastAt || '')));
    return Number(limit) > 0 ? arr.slice(0, Number(limit)) : arr;
  }

  function flush() {
    ensureLoaded();
    if (dirty) saveNow();
  }

  return { record, stats, getDoubts, getEntries, flush, memoryPath, doubtsPath, doubtsTxtPath };
}

const defaultStore = createTitleNoiseMemory(path.join(APP_ROOT, 'data'));

module.exports = {
  create: createTitleNoiseMemory,
  record: defaultStore.record,
  stats: defaultStore.stats,
  getDoubts: defaultStore.getDoubts,
  getEntries: defaultStore.getEntries,
  flush: defaultStore.flush
};
