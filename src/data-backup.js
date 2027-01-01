'use strict';

/**
 * 数据自动备份（滚动快照轮转）：
 *  - 默认目录：Documents/IceDayBackups（可用环境变量 ICEDAY_BACKUP_DIR 覆盖，测试/自定义用）。
 *  - 每份快照 = library.json + user.json + meta.json；写入临时目录并校验 JSON 有效后才改名为正式快照。
 *  - 每天一份，保留最近 N 份（默认 5）；轮转只删除本模块命名的快照目录，绝不碰同目录其他文件。
 *  - 供 store.js 在数据文件损坏时找到最近一份有效快照。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const SNAPSHOT_RE = /^\d{8}-\d{6}(?:-\d+)?$/;
const DEFAULT_KEEP = 5;
const LIB_NAME = 'library.json';
const USER_NAME = 'user.json';

function documentsDir() {
  try {
    const el = require('electron');
    if (el && el.app && typeof el.app.getPath === 'function') {
      const d = el.app.getPath('documents');
      if (d) return d;
    }
  } catch (_) { /* 非 Electron（测试/命令行） */ }
  return path.join(os.homedir(), 'Documents');
}

/** 备份根目录：环境变量优先，否则 Documents/IceDayBackups。 */
function backupRoot() {
  const env = String(process.env.ICEDAY_BACKUP_DIR || '').trim();
  if (env) return env;
  return path.join(documentsDir(), 'IceDayBackups');
}

/** 本地日期 YYYYMMDD（与快照目录名前缀一致）。 */
function dayStamp(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

function fullStamp(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${dayStamp(d)}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function readJson(file) {
  try { return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8')) }; }
  catch (e) { return { ok: false, error: e.message }; }
}

/** 合法的作品库：JSON 对象且 comics 是非空数组（空库/损坏快照都不算可恢复备份）。 */
function isValidLibrary(file) {
  const r = readJson(file);
  const v = r.value;
  return r.ok && v && typeof v === 'object' && !Array.isArray(v)
    && Array.isArray(v.comics) && v.comics.length > 0;
}

function isValidUser(file) {
  const r = readJson(file);
  const v = r.value;
  return r.ok && v && typeof v === 'object' && !Array.isArray(v);
}

/** 按时间倒序列出本模块生成的快照目录。 */
function listSnapshots(root = backupRoot()) {
  let names;
  try { names = fs.readdirSync(root); } catch (_) { return []; }
  const out = [];
  for (const n of names) {
    if (!SNAPSHOT_RE.test(n)) continue;
    const dir = path.join(root, n);
    try { if (!fs.statSync(dir).isDirectory()) continue; } catch (_) { continue; }
    out.push({ name: n, dir });
  }
  return out.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
}

/** 这一天是否已有快照（同一天启动/跨天只保留一份）。 */
function hasSnapshotOn(day, root = backupRoot()) {
  if (!day) return false;
  return listSnapshots(root).some(s => s.name.slice(0, 8) === day);
}

function pruneSnapshots(root, keep = DEFAULT_KEEP) {
  const isProtected = dir => { const m = readJson(path.join(dir, 'meta.json')); return !!(m.ok && m.value && m.value.reason === 'upgrade'); };
  const all = listSnapshots(root).filter(s => !isProtected(s.dir));
  for (const s of all.slice(Math.max(1, keep))) {
    try { fs.rmSync(s.dir, { recursive: true, force: true }); }
    catch (e) { console.warn(`[IceDay] 清理旧自动备份失败（${s.name}）：${e.message}`); }
  }
}
/**
 * 创建一份快照。library 必须存在且有效（有作品）；user 存在时才带。
 * 返回快照目录，失败或不满足条件返回 null（仅告警，绝不抛错影响主流程）。
 */
function createSnapshot({ libraryFile, userFile, root = backupRoot(), keep = DEFAULT_KEEP, now = new Date(), extra = null } = {}) {
  if (!libraryFile || !isValidLibrary(libraryFile)) return null;
  try {
    fs.mkdirSync(root, { recursive: true });
    let name = fullStamp(now);
    let seq = 1;
    while (fs.existsSync(path.join(root, name))) name = `${fullStamp(now)}-${seq++}`;
    const tmp = path.join(root, `.tmp-${name}-${process.pid}`);
    const finalDir = path.join(root, name);
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp, { recursive: true });
      fs.copyFileSync(libraryFile, path.join(tmp, LIB_NAME));
      if (!isValidLibrary(path.join(tmp, LIB_NAME))) throw new Error('library.json 校验失败');
      const files = { [LIB_NAME]: true };
      if (userFile && fs.existsSync(userFile)) {
        fs.copyFileSync(userFile, path.join(tmp, USER_NAME));
        if (!isValidUser(path.join(tmp, USER_NAME))) throw new Error('user.json 校验失败');
        files[USER_NAME] = true;
      }
      fs.writeFileSync(path.join(tmp, 'meta.json'), JSON.stringify({
        createdAt: now.toISOString(), app: 'IceDay', files, ...(extra && typeof extra === 'object' ? extra : {})
      }, null, 2), 'utf8');
      fs.renameSync(tmp, finalDir);
      pruneSnapshots(root, keep);
      return finalDir;
    } catch (e) {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
      console.warn(`[IceDay] 自动备份失败（${name}）：${e.message}`);
      return null;
    }
  } catch (e) {
    console.warn(`[IceDay] 自动备份失败：${e.message}`);
    return null;
  }
}

/** 在所有快照中找最近一份指定文件有效（validate 通过）的记录。 */
function latestValidSnapshot({ fileName, validate, root = backupRoot() } = {}) {
  if (!fileName) return null;
  for (const s of listSnapshots(root)) {
    const file = path.join(s.dir, fileName);
    if (!fs.existsSync(file)) continue;
    const r = readJson(file);
    if (!r.ok) continue;
    try { if (validate && !validate(r.value)) continue; } catch (_) { continue; }
    return { name: s.name, dir: s.dir, file, value: r.value };
  }
  return null;
}

module.exports = {
  DEFAULT_KEEP,
  backupRoot,
  dayStamp,
  fullStamp,
  listSnapshots,
  hasSnapshotOn,
  createSnapshot,
  latestValidSnapshot,
  isValidLibrary,
  isValidUser
};
