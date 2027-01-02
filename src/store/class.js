'use strict';
/** Store 类构造：初始化目录、恢复临时文件、加载数据、执行启动归一化与作品数据包自动应用。 */
const fs = require('fs');
const { DATA_DIR, DATA_FILE, USER_FILE } = require('./shared'); const upgradeBackup = require('../upgrade-backup'); const dataBackup = require('../data-backup');
class Store {
  constructor() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    // 上次保存若卡在 rename（Windows 文件占用 / 进程被强关），tmp 里是比正式文件更新的数据，先恢复。
    this.recoverTmp();
    let upSnap = null;
    try { upSnap = upgradeBackup.checkUpgradeBackup()?.snapshot; } catch (e) { console.warn('[IceDay] 升级备份检查失败：' + e.message); }
    this.data = this.load();
    // 每天首次启动（或跨天首次写盘）时把当前磁盘数据留一份轮转快照，供异常/误操作回滚。
    this._snapshotDay = '';
    this._snapshotDaily();
    // 高频写盘节流：翻页进度等只在内存改，攒一批后再落盘，避免每次同步序列化整个库。
    this._saveTimer = null;
    this._dirty = false;
    // 派生数据缓存：bootstrap/facets 等只在数据变更后重算一次。
    this._rev = 0;
    this._facetsCache = null;
    this._facetsRev = -1;
    this._statsCache = null;
    this._statsRev = -1;
    // 无效标签索引：标签云、抓取清洗都会高频查询，不能每次都线性扫整张清单。
    this._ignoredByField = null; this._ignoredRev = -1; this._ignoredArr = null; this._ignoredLen = -1;
    // 别名表索引：字段 -> (别名 key -> 规范名) / (规范 key -> 别名写法列表)
    this._aliasIndexCache = null; this._aliasRev = -1; this._aliasArr = null; this._aliasLen = -1;
    let dirty = this.compactExcludedMeta();
    if (this.ensureFirstOpenedAt()) dirty = true;
    if (this.normalizeTitles()) dirty = true;
    if (this.normalizeCollections()) dirty = true;
    if (this.normalizeLocalTags()) dirty = true;
    if (this.normalizeHistoryLimit()) dirty = true;
    if (this.normalizeHistoryPages()) dirty = true;
    if (this.normalizeLegacyBg()) dirty = true;
    if (this.normalizeLegacyAuthorTags()) dirty = true;
    if (this.freezeReviewShowIfFull()) dirty = true;
    // 旧版 library.json 首次拆分或相对路径迁移前受保护备份（若本轮已建升级备份则复用）并立即原子落盘。
    if (this._needPathRefMigration) {
      if (!upSnap) try { dataBackup.createSnapshot({ libraryFile: DATA_FILE, userFile: USER_FILE, keep: Number.MAX_SAFE_INTEGER, extra: { reason: 'upgrade', to: upgradeBackup.appVersion(), note: '相对路径格式迁移前自动备份' } }); } catch (_) {}
      dirty = true;
    }
    if (dirty || this._needSplitSave) this.save();
    // 启动时自动应用作品数据包（data/works-meta.json）：对方解压后什么都不用做。
    try {
      const r = require('../works-meta').applyWorksMeta(this);
      if (r && (r.updated || r.bundlesCreated)) {
        console.log(`[IceDay] 作品数据包已自动应用：匹配 ${r.matched}/${r.total} 部，补充 ${r.updated} 部，重建合集 ${r.bundlesCreated} 个`);
      }
    } catch (e) {
      console.warn('[IceDay] 应用作品数据包失败：' + e.message);
    }
  }
}

module.exports = Store;
