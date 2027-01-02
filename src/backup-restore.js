/* IceDay 后端 · backup-restore.js
 * 数据备份总览与还原（设置页「数据备份」卡片的后端）：
 *  - backupStatus()：常规备份状态（沿用原 /api/backup 响应结构）；
 *  - restorableList()：常规备份 + 删除标签前备份（tag-deletes，顺带清理过期目录）；
 *  - restoreBackup({kind,name})：校验快照 → 当前数据自动备份一份（pre-restore）→ 原子写回
 *    library.json/user.json → 重载内存 store（递增 _rev 让 facets/stats/visible 等缓存失效）。
 * 还原只改软件数据，不动磁盘上的作品文件夹；任何一步失败都尽力回滚到还原前。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const dataBackup = require('./data-backup');
const tagBackup = require('./tag-backup');
const { DATA_FILE, USER_FILE, verifyJsonFile, renameWithRetry } = require('./store/shared');

const NAME_RE = /^\d{8}-\d{6}(?:-\d+)?$/;
const KIND_ROOTS = {
  snapshots: () => dataBackup.backupRoot(),
  'tag-deletes': () => tagBackup.tagBackupRoot()
};

function readMeta(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) || {}; }
  catch (_) { return {}; }
}

function bytesOf(dir) {
  let bytes = 0;
  for (const name of ['library.json', 'user.json']) {
    try { bytes += fs.statSync(path.join(dir, name)).size; } catch (_) {}
  }
  return bytes;
}

/** 常规备份快照摘要（设置页卡片与还原列表共用同一口径）。 */
function snapshotInfo(s) {
  const meta = readMeta(s.dir);
  return {
    name: s.name,
    kind: 'snapshots',
    createdAt: meta.createdAt || '',
    reason: meta.reason || 'daily',
    from: meta.from || '',
    to: meta.to || '',
    note: meta.note || '',
    bytes: bytesOf(s.dir),
    protected: meta.reason === 'upgrade'
  };
}

function backupStatus() {
  const store = require('./store');
  const root = dataBackup.backupRoot();
  const snapshots = dataBackup.listSnapshots(root).map(snapshotInfo);
  return {
    dir: root,
    keep: dataBackup.DEFAULT_KEEP,
    enabled: store.settings.autoBackup !== false,
    envOverride: !!String(process.env.ICEDAY_BACKUP_DIR || '').trim(),
    count: snapshots.length,
    latest: snapshots[0] || null,
    snapshots: snapshots.slice(0, 12)
  };
}

/** 可还原清单：常规备份（最多 30 份）+ 删除标签前备份（先清掉超过 30 天的）。 */
function restorableList() {
  try { tagBackup.pruneExpiredTagBackups(); } catch (_) {}
  const snapshots = dataBackup.listSnapshots(dataBackup.backupRoot()).map(snapshotInfo).slice(0, 30);
  return {
    dir: dataBackup.backupRoot(),
    tagDir: tagBackup.tagBackupRoot(),
    retentionDays: tagBackup.RETENTION_DAYS,
    snapshots,
    tagDeletes: tagBackup.listTagBackups()
  };
}

/** 用磁盘上刚还原好的数据重建内存状态；递增 _rev 让依赖版本的派生缓存全部失效。 */
function reloadStore() {
  const store = require('./store');
  if (store._saveTimer) { clearTimeout(store._saveTimer); store._saveTimer = null; }
  store._dirty = false;
  store.data = store.load();
  store._rev = (store._rev || 0) + 1;
  store._facetsCache = null;
  store._facetsRev = -1;
  store._statsCache = null;
  store._statsRev = -1;
  store._ignoredByField = null;
  store._ignoredRev = -1;
  store._ignoredArr = null;
  store._ignoredLen = -1;
  store._aliasIndexCache = null;
  store._aliasRev = -1;
  store._aliasArr = null;
  store._aliasLen = -1;
  store._idIndex = null;
}

/** 复制备份文件到 data/：先写进程独立 tmp，回读 JSON 校验通过再原子重命名覆盖。 */
function copyInto(fromFile, toFile, validate, label) {
  const tmp = `${toFile}.restore.${process.pid}`;
  fs.copyFileSync(fromFile, tmp);
  try {
    if (!verifyJsonFile(tmp, validate)) throw new Error(`${label} 校验失败`);
    renameWithRetry(tmp, toFile);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

/**
 * 还原一份备份。返回 { ok, kind, name, label, restoredComics, safetyBackup }；失败抛错（已尽力回滚）。
 */
function restoreBackup({ kind = '', name = '' } = {}) {
  const k = String(kind || '');
  const rootFn = KIND_ROOTS[k];
  if (!rootFn) throw new Error('不支持的备份类型');
  const n = String(name || '');
  if (!NAME_RE.test(n)) throw new Error('备份名称无效');
  const root = rootFn();
  const dir = path.join(root, n);
  if (path.dirname(dir) !== root) throw new Error('备份路径无效');
  const libFile = path.join(dir, 'library.json');
  const userFile = path.join(dir, 'user.json');
  if (!fs.existsSync(dir) || !dataBackup.isValidLibrary(libFile)) {
    throw new Error('这份备份已不存在或内容损坏，无法还原');
  }
  const hasUser = fs.existsSync(userFile);
  if (hasUser && !dataBackup.isValidUser(userFile)) throw new Error('备份里的用户数据损坏，无法还原');

  const store = require('./store');
  store.flushSave();
  // 还原前先把当前数据完整备份一份（keep 给大数，避免触发按份数轮转把旧备份删掉）。
  const safe = dataBackup.createSnapshot({
    libraryFile: DATA_FILE,
    userFile: USER_FILE,
    root: dataBackup.backupRoot(),
    keep: Number.MAX_SAFE_INTEGER,
    extra: { reason: 'pre-restore', note: `还原「${n}」前自动备份`, restoring: `${k}/${n}` }
  });
  const label = k === 'snapshots' ? '常规备份' : '删除标签前备份';
  const validLib = v => !!v && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.comics);
  const validUser = v => !!v && typeof v === 'object' && !Array.isArray(v);
  let libDone = false, userDone = false;
  try {
    copyInto(libFile, DATA_FILE, validLib, 'library.json');
    libDone = true;
    if (hasUser) {
      copyInto(userFile, USER_FILE, validUser, 'user.json');
      userDone = true;
    }
    reloadStore();
    const restoredComics = (store.comics || []).length;
    return {
      ok: true,
      kind: k,
      name: n,
      label,
      restoredComics,
      safetyBackup: safe ? path.basename(safe) : '',
      safetyDir: safe || ''
    };
  } catch (e) {
    // 写回中途失败：用还原前自动备份把 data 文件换回去，再重载内存，避免磁盘与内存不一致。
    try {
      if (libDone && safe) copyInto(path.join(safe, 'library.json'), DATA_FILE, validLib, 'library.json');
      if (userDone && safe) {
        const prevUser = path.join(safe, 'user.json');
        if (fs.existsSync(prevUser)) copyInto(prevUser, USER_FILE, validUser, 'user.json');
      }
      reloadStore();
    } catch (_) {}
    throw new Error('还原失败：' + ((e && e.message) || ''));
  }
}

module.exports = { snapshotInfo, backupStatus, restorableList, restoreBackup };
