'use strict';

/**
 * 作品文件夹「切分」核心模块：把一个平铺图片的作品目录按话拆进子文件夹
 * （一话一个子目录），供 scanner.collectPages 直接派生 chapters。
 *
 * 两种切分依据（同一套校验/执行/撤销链路）：
 *  1. firstPage：按文件名里的「每话第一页」后缀（默认 `_001.<ext>`，可为正则）自动定位边界；
 *     第一个文件（如封面）归入第 1 话。
 *  2. counts：用户逐话给出页数（最后一项可写 `rest`/`剩余` 吃掉余下所有页），按自然序累计切分。
 *
 * 安全约束：只移动图片、保留原文件名；目标子目录已存在则拒绝；先写移动清单再搬，
 * 中途失败将已搬文件回滚；清单落在 data/split-manifests/，支持按清单撤销还原。
 * 本模块只改磁盘文件并返回结果，不读写书库记录（调用方切完刷新该作品的封面/章节即可）。
 */

const fs = require('fs');
const path = require('path');
const { isImage, naturalCompare, nowISO, idFrom, APP_ROOT } = require('./util');
const { safeFolderName } = require('./archive');

const MANIFEST_DIR = path.join(APP_ROOT, 'data', 'split-manifests');
const FIRST_PAGE_RE = /_001\.[A-Za-z0-9]+$/;
const REMAINDER_RE = /^(?:rest|remaining|remainder|剩余|剩下|余下|剩下所有|其余)$/i;

function isRemainder(v) {
  return v === null || v === undefined || v === '' || v === 0 || v === '0' || REMAINDER_RE.test(String(v).trim());
}

function padNum(n) {
  return String(n).padStart(2, '0');
}

/** 读取目录下直属图片（自然序），沿用 scanner 的图片判定与隐藏文件过滤。 */
function listDirectImages(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (e) { throw new Error('读取作品目录失败：' + (e && e.message || e)); }
  return entries
    .filter(e => e.isFile() && !e.name.startsWith('.') && isImage(e.name))
    .map(e => e.name)
    .sort(naturalCompare);
}

function hasSubDirs(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return false; }
  return entries.some(e => e.isDirectory() && !e.name.startsWith('.'));
}

function listOtherEntries(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return []; }
  return entries
    .filter(e => !e.isFile() || e.name.startsWith('.') || !isImage(e.name))
    .filter(e => !(e.isDirectory() && !e.name.startsWith('.')))
    .map(e => e.name);
}

/** 生成/校验子目录名；自定义名过一遍项目统一的 Windows 安全化。 */
function normalizeEpisodeName(raw) {
  const name = safeFolderName(String(raw == null ? '' : raw));
  if (!name || name === '.' || name === '..') throw new Error('话名无效：' + JSON.stringify(raw));
  return name;
}

/**
 * 由「起始位置 + 连续段」构造段落表，统一编号与命名。
 * @param {number[]} starts 各话起始图片下标（严格递增，第一个必须为 0）
 * @param {number} total 图片总数
 * @param {object} opts { startNumber, pad, labels }
 */
function buildEpisodes(starts, total, opts = {}) {
  const list = Array.isArray(starts) ? starts.slice() : [];
  if (!list.length || list[0] !== 0) throw new Error('切分起始位置必须从第 1 张图片开始');
  for (let i = 1; i < list.length; i++) {
    if (!(list[i] > list[i - 1] && list[i] < total)) throw new Error('切分位置不合法：' + list[i]);
  }
  const startNumber = Number.isFinite(Number(opts.startNumber)) ? Math.max(1, Math.floor(Number(opts.startNumber))) : 1;
  const labels = Array.isArray(opts.labels) ? opts.labels : null;
  if (labels && labels.length !== list.length) {
    throw new Error(`话名数量（${labels.length}）与切分出的 ${list.length} 话不一致`);
  }
  if (!labels && list.length + startNumber - 1 > 9999) throw new Error('话数过多，无法编号');
  const eps = list.map((start, i) => {
    const end = i + 1 < list.length ? list[i + 1] : total;
    const count = end - start;
    if (count <= 0) throw new Error('空话：第 ' + (startNumber + i) + ' 话没有图片');
    const rawName = labels ? labels[i] : ('第' + padNum(startNumber + i) + '话');
    return { name: normalizeEpisodeName(rawName), start, end, count };
  });
  const seen = new Set();
  for (const ep of eps) {
    const key = ep.name.toLowerCase();
    if (seen.has(key)) throw new Error('话名重复：' + ep.name);
    seen.add(key);
  }
  return eps;
}

/** 依据 `_001` 后缀定位每话第一页；第 1 张（如封面）固定归第 1 话。 */
function planByFirstPage(files, opts = {}) {
  const list = Array.isArray(files) ? files.slice() : [];
  if (list.length < 2) throw new Error('目录里图片不足 2 张，无需切分');
  const re = opts.pattern instanceof RegExp ? opts.pattern : FIRST_PAGE_RE;
  const hits = [];
  for (let i = 0; i < list.length; i++) {
    if (re.test(list[i])) hits.push(i);
  }
  if (!hits.length) throw new Error('没有检测到每话第一页标记，无法按此规律切分');
  // 第 1 话之前的前置文件（如 `0001_封面.jpg`）与它自己的 `_001` 同属第 1 话；
  // 之后的每个 `_001` 才是新一话的起点。
  const first = hits[0];
  const starts = [0, ...hits.filter(i => i > first)];
  if (starts.length < 2) throw new Error('只检测到 1 话的起始标记，没有可切分的下一话');
  return { episodes: buildEpisodes(starts, list.length, opts), boundaries: starts.slice(1) };
}

/** 按用户逐话报的页数切分：累计页数必须正好覆盖全部图片；最后一项可写「剩余」。 */
function planByPageCounts(files, counts, opts = {}) {
  const list = Array.isArray(files) ? files.slice() : [];
  const nums = Array.isArray(counts) ? counts.slice() : [];
  if (list.length < 2) throw new Error('目录里图片不足 2 张，无需切分');
  if (!nums.length) throw new Error('请至少给出一话的页数');
  const total = list.length;
  const starts = [0];
  let used = 0;
  for (let i = 0; i < nums.length; i++) {
    const raw = nums[i];
    const last = i === nums.length - 1;
    let n;
    if (isRemainder(raw)) {
      if (!last) throw new Error(`第 ${i + 1} 话给了「剩余」，只能写在最后一话`);
      n = total - used;
      if (n <= 0) throw new Error('前面各话页数已用完全部图片，「剩余」没有可分页');
    } else {
      n = Number(raw);
      if (!Number.isFinite(n) || n <= 0 || Math.floor(n) !== n) {
        throw new Error(`第 ${i + 1} 话页数不合法：${JSON.stringify(raw)}`);
      }
      if (used + n > total) {
        throw new Error(`页数超出：第 ${i + 1} 话要 ${n} 页，但前面已用 ${used} 页，目录共 ${total} 页`);
      }
    }
    if (i > 0) starts.push(used);
    used += n;
  }
  if (used !== total) {
    throw new Error(`页数总和 ${used} 与图片总数 ${total} 不一致（差 ${total - used} 页）；最后一话可写「剩余」吃掉余数`);
  }
  return { episodes: buildEpisodes(starts, total, opts), boundaries: starts.slice(1) };
}

/**
 * 只读预览：扫描作品目录并生成切分计划（不移动任何文件）。
 * @param {string} dir 作品目录
 * @param {object} opts { strategy:'firstPage'|'counts', counts, labels, startNumber, pattern }
 */
function planFolder(dir, opts = {}) {
  const abs = path.resolve(String(dir || ''));
  if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error('作品目录不存在：' + dir);
  if (hasSubDirs(abs)) throw new Error('目录里已有子文件夹，可能已经切分过');
  const files = listDirectImages(abs);
  if (!files.length) throw new Error('目录里没有图片');
  const strategy = opts.strategy === 'counts' ? 'counts' : 'firstPage';
  const plan = strategy === 'counts'
    ? planByPageCounts(files, opts.counts, opts)
    : planByFirstPage(files, opts);
  return {
    dir: abs,
    strategy,
    total: files.length,
    files,
    episodes: plan.episodes,
    nonImages: listOtherEntries(abs)
  };
}

function writeManifest(manifestDir, manifest) {
  fs.mkdirSync(manifestDir, { recursive: true });
  const file = path.join(manifestDir, manifest.id + '.json');
  const tmp = file + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 1), 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

function readManifest(manifestOrId, opts = {}) {
  const manifestDir = opts.manifestDir || MANIFEST_DIR;
  let file = String(manifestOrId || '');
  if (!/[\\/]/.test(file) && !/\.json$/i.test(file)) file = path.join(manifestDir, file + '.json');
  file = path.resolve(file);
  if (!fs.existsSync(file)) throw new Error('切分记录不存在：' + manifestOrId);
  let m;
  try { m = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { throw new Error('切分记录损坏：' + (e && e.message || e)); }
  if (!m || !m.dir || !Array.isArray(m.episodes)) throw new Error('切分记录格式不正确');
  return { manifest: m, file };
}

/**
 * 执行切分：按计划创建子目录并把图片移进去；移动前先落盘清单，失败自动回滚已搬文件。
 * @param {object} plan planFolder() 的返回值
 * @param {object} opts { id, manifestDir }
 */
function executeSplit(plan, opts = {}) {
  if (!plan || !plan.dir || !Array.isArray(plan.episodes) || !Array.isArray(plan.files)) {
    throw new Error('缺少有效的切分计划，请先预览');
  }
  const dir = path.resolve(plan.dir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('作品目录不存在：' + dir);
  if (hasSubDirs(dir)) throw new Error('目录里已有子文件夹，可能已经切分过');
  // 预览后目录若发生变化（增删/改名），按旧计划切会漏页/错位：直接拒绝，要求重新预览。
  const nowFiles = listDirectImages(dir);
  if (nowFiles.length !== plan.files.length || nowFiles.some((n, i) => n !== plan.files[i])) {
    throw new Error('目录内容在预览后发生变化，请重新预览再切分');
  }
  const total = nowFiles.length;
  // 校验计划：连续覆盖全部图片、无重叠无遗漏、子目录不存在、重名（不区分大小写）拒绝。
  const names = new Set();
  let cursor = 0;
  for (const ep of plan.episodes) {
    if (!ep || !ep.name) throw new Error('切分计划缺少话名');
    const name = normalizeEpisodeName(ep.name);
    if (ep.start !== cursor || !(ep.count > 0) || ep.end !== ep.start + ep.count) {
      throw new Error('切分计划不连续或页码不匹配：' + name);
    }
    if (cursor + ep.count > total) throw new Error('切分计划超出图片总数：' + name);
    const key = name.toLowerCase();
    if (names.has(key)) throw new Error('话名重复：' + name);
    names.add(key);
    const dest = path.join(dir, name);
    if (fs.existsSync(dest)) throw new Error('目标子文件夹已存在：' + name);
    if (!dest.startsWith(dir + path.sep)) throw new Error('目标路径越界：' + name);
    cursor += ep.count;
  }
  if (cursor !== total) throw new Error(`切分计划只覆盖 ${cursor}/${total} 张图片`);

  const manifestDir = opts.manifestDir || MANIFEST_DIR;
  const id = opts.id ? String(opts.id) : idFrom(dir.toLowerCase());
  const existing = path.join(manifestDir, id + '.json');
  if (fs.existsSync(existing)) {
    try {
      const old = JSON.parse(fs.readFileSync(existing, 'utf8'));
      if (old && old.status === 'done') throw new Error('该目录已有未撤销的切分记录，请先撤销后再切分');
    } catch (e) {
      if (/未撤销的切分记录/.test(e.message || '')) throw e;
      // 损坏/旧记录不阻止，但保留备份后再覆盖。
      try { fs.copyFileSync(existing, existing + '.pre-resplit-' + Date.now() + '.bak'); } catch (_) {}
    }
  }
  const manifest = {
    version: 1,
    id,
    dir,
    createdAt: nowISO(),
    status: 'moving',
    total,
    episodes: plan.episodes.map(ep => ({
      name: normalizeEpisodeName(ep.name),
      start: ep.start,
      count: ep.count,
      files: nowFiles.slice(ep.start, ep.start + ep.count)
    }))
  };
  const manifestFile = writeManifest(manifestDir, manifest);

  const created = [];
  const moved = [];
  try {
    for (const ep of manifest.episodes) {
      const dest = path.join(dir, ep.name);
      fs.mkdirSync(dest);
      created.push(dest);
      for (const file of ep.files) {
        const from = path.join(dir, file);
        const to = path.join(dest, file);
        fs.renameSync(from, to);
        moved.push({ from, to });
      }
    }
  } catch (e) {
    // 回滚：把已移动的图片按逆序搬回根目录，删除本次新建的空子目录。
    let rollbackFailed = 0;
    for (let i = moved.length - 1; i >= 0; i--) {
      try { fs.renameSync(moved[i].to, moved[i].from); } catch (_) { rollbackFailed++; }
    }
    for (let i = created.length - 1; i >= 0; i--) {
      try { if (fs.existsSync(created[i])) fs.rmdirSync(created[i]); } catch (_) {}
    }
    try {
      manifest.status = rollbackFailed ? 'rollback-incomplete' : 'rolled-back';
      manifest.rolledBackAt = nowISO();
      manifest.rollbackFailed = rollbackFailed;
      writeManifest(manifestDir, manifest);
    } catch (_) {}
    const err = new Error('切分失败' + (rollbackFailed ? `（${rollbackFailed} 个文件未能自动回滚，请查看切分记录）` : '，已回滚') + '：' + (e && e.message || e));
    err.rollbackFailed = rollbackFailed;
    throw err;
  }

  manifest.status = 'done';
  manifest.doneAt = nowISO();
  writeManifest(manifestDir, manifest);
  return {
    id,
    dir,
    manifestPath: manifestFile,
    total: moved.length,
    leftover: listOtherEntries(dir), // 非图片文件保持原位，仅提示
    episodes: manifest.episodes.map(ep => ({ name: ep.name, start: ep.start, count: ep.count }))
  };
}

/** 撤销切分：按清单把图片搬回根目录、删掉空子目录，并标记记录为已撤销。 */
function undoSplit(manifestOrId, opts = {}) {
  const { manifest, file } = readManifest(manifestOrId, opts);
  if (manifest.status !== 'done') throw new Error('该切分记录状态不是已完成（' + (manifest.status || '未知') + '），无法撤销');
  const dir = path.resolve(manifest.dir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('作品目录不存在：' + dir);
  // 先完整校验再搬：根目录若有同名文件、或话目录里缺文件，拒绝撤销避免覆盖/丢件。
  for (const ep of manifest.episodes) {
    const epDir = path.join(dir, ep.name);
    for (const name of ep.files || []) {
      const src = path.join(epDir, name);
      const dest = path.join(dir, name);
      if (!fs.existsSync(src)) throw new Error('缺少待还原文件：' + ep.name + '/' + name);
      if (fs.existsSync(dest)) throw new Error('根目录已存在同名文件，拒绝覆盖：' + name);
    }
    for (const name of fs.existsSync(epDir) ? fs.readdirSync(epDir) : []) {
      if (!(ep.files || []).includes(name)) throw new Error('话目录里出现未登记文件，拒绝撤销：' + ep.name + '/' + name);
    }
  }
  const moved = [];
  try {
    for (const ep of manifest.episodes) {
      const epDir = path.join(dir, ep.name);
      for (const name of ep.files || []) {
        const from = path.join(epDir, name);
        const to = path.join(dir, name);
        fs.renameSync(from, to);
        moved.push({ from, to });
      }
    }
  } catch (e) {
    for (let i = moved.length - 1; i >= 0; i--) {
      try { fs.renameSync(moved[i].to, moved[i].from); } catch (_) {}
    }
    throw new Error('撤销切分失败，已恢复原状：' + (e && e.message || e));
  }
  for (const ep of manifest.episodes) {
    try { fs.rmdirSync(path.join(dir, ep.name)); } catch (_) {}
  }
  manifest.status = 'undone';
  manifest.undoneAt = nowISO();
  writeManifest(opts.manifestDir || MANIFEST_DIR, manifest);
  return { id: manifest.id, dir, restored: moved.length, manifestPath: file };
}

module.exports = {
  MANIFEST_DIR,
  FIRST_PAGE_RE,
  listDirectImages,
  planByFirstPage,
  planByPageCounts,
  planFolder,
  executeSplit,
  undoSplit,
  readManifest
};
