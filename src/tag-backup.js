/* IceDay 后端 · tag-backup.js
 * 删除标签前自动备份（library.json + user.json + meta.json），保留 30 天。
 * 独立于每日/手动/升级备份（src/data-backup.js）：写在其备份根目录下的 tag-deletes/ 子目录，
 * 不参与每日备份额度与轮转；过期由本模块按 meta.createdAt 清理，只删自己命名的目录。
 * 约束：备份失败只记日志，绝不阻断用户删除标签；3 秒内的连续删除请求只留 1 份（批量删多条时
 * 留的是这一批操作之前的完整现场）。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const dataBackup = require('./data-backup');
const { DATA_FILE, USER_FILE, META_FIELDS } = require('./store/shared');

const RETENTION_DAYS = 30;
const RETENTION_MS = RETENTION_DAYS * 86400000;
const DEBOUNCE_MS = 3000;
const SNAPSHOT_RE = /^\d{8}-\d{6}(?:-\d+)?$/;
const ACTION_TEXT = {
  meta: '作品编辑删标签',
  'bundle-tag': '合集删标签',
  'ignored-add': '设为无效标签并清理',
  'ignored-purge': '全库清理无效标签',
  'tag-rename': '标签改名',
  'tag-merge': '合并标签'
};

let lastAt = 0;
let lastDir = '';
let busy = false;

function tagBackupRoot() {
  return path.join(dataBackup.backupRoot(), 'tag-deletes');
}

function readMeta(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) || {}; }
  catch (_) { return {}; }
}

function createdMs(name, meta) {
  const t = Date.parse((meta && meta.createdAt) || '');
  if (Number.isFinite(t) && t > 0) return t;
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(String(name || ''));
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : 0;
}

/** 清理超过 30 天的删除标签前备份；只处理 tag-deletes 下符合快照命名的目录。 */
function pruneExpiredTagBackups(now = Date.now()) {
  const root = tagBackupRoot();
  let names = [];
  try { names = fs.readdirSync(root); } catch (_) { return 0; }
  let removed = 0;
  for (const name of names) {
    if (!SNAPSHOT_RE.test(name)) continue;
    const dir = path.join(root, name);
    try { if (!fs.statSync(dir).isDirectory()) continue; } catch (_) { continue; }
    const t = createdMs(name, readMeta(dir));
    if (!t || now - t < RETENTION_MS) continue;
    try { fs.rmSync(dir, { recursive: true, force: true }); removed++; }
    catch (e) { console.warn(`[IceDay] 清理过期删除标签备份失败（${name}）：${e.message}`); }
  }
  return removed;
}

/** 作品 meta 保存是否会丢掉已有标签：请求里少了现有某个值就算（替换/改名也按最保守口径备份）。 */
function metaDeletesTag(c, body) {
  if (!c || !body) return '';
  for (const k of META_FIELDS) {
    if (!Array.isArray(body[k])) continue;
    const after = new Set(body[k].map(x => String(x).trim()).filter(Boolean));
    const before = (Array.isArray(c[k]) ? c[k] : []).map(x => String(x).trim()).filter(Boolean);
    if (before.some(x => !after.has(x))) return k;
  }
  return '';
}

/**
 * 删除标签前备份当前数据（先 flushSave，保证快照是磁盘上的最新数据）。
 * 3 秒内的后续删除请求复用上一份备份；返回备份目录，失败返回 null（不抛错、不阻断删除）。
 */
function backupBeforeTagDelete({ action = '', detail = '' } = {}) {
  const now = Date.now();
  if (lastDir && now - lastAt < DEBOUNCE_MS && fs.existsSync(lastDir)) return lastDir;
  if (busy) return lastDir || null;
  busy = true;
  try {
    const store = require('./store');
    try { store.flushSave(); } catch (_) {}
    pruneExpiredTagBackups(now);
    const dir = dataBackup.createSnapshot({
      libraryFile: DATA_FILE,
      userFile: USER_FILE,
      root: tagBackupRoot(),
      // 按天数保留由 pruneExpiredTagBackups 负责；这里给一个不会触发按份数轮转的上限。
      keep: Number.MAX_SAFE_INTEGER,
      extra: {
        reason: 'tag-delete',
        action: String(action || ''),
        actionText: ACTION_TEXT[action] || '删除标签',
        detail: String(detail || '').slice(0, 200),
        note: '删除标签前自动备份',
        retentionDays: RETENTION_DAYS
      }
    });
    if (dir) { lastDir = dir; lastAt = now; }
    return dir;
  } catch (e) {
    console.warn('[IceDay] 删除标签前备份失败：' + (e.message || e));
    return null;
  } finally { busy = false; }
}

/** 列出未过期的删除标签前备份（按时间倒序）。调用方需要时先 pruneExpiredTagBackups 清理过期目录。 */
function listTagBackups(now = Date.now()) {
  const root = tagBackupRoot();
  const out = [];
  let names = [];
  try { names = fs.readdirSync(root); } catch (_) { return out; }
  for (const name of names) {
    if (!SNAPSHOT_RE.test(name)) continue;
    const dir = path.join(root, name);
    try { if (!fs.statSync(dir).isDirectory()) continue; } catch (_) { continue; }
    if (!dataBackup.isValidLibrary(path.join(dir, 'library.json'))) continue;
    const meta = readMeta(dir);
    const t = createdMs(name, meta);
    if (t && now - t >= RETENTION_MS) continue;
    let bytes = 0;
    for (const f of ['library.json', 'user.json']) {
      try { bytes += fs.statSync(path.join(dir, f)).size; } catch (_) {}
    }
    out.push({
      name,
      kind: 'tag-deletes',
      createdAt: meta.createdAt || (t ? new Date(t).toISOString() : ''),
      createdMs: t,
      action: meta.action || '',
      actionText: meta.actionText || ACTION_TEXT[meta.action] || '删除标签',
      detail: meta.detail || '',
      note: meta.note || '',
      bytes,
      expiresAt: t ? new Date(t + RETENTION_MS).toISOString() : ''
    });
  }
  return out.sort((a, b) => (b.createdMs - a.createdMs) || (a.name < b.name ? 1 : -1));
}

module.exports = {
  RETENTION_DAYS,
  ACTION_TEXT,
  tagBackupRoot,
  pruneExpiredTagBackups,
  metaDeletesTag,
  backupBeforeTagDelete,
  listTagBackups
};
