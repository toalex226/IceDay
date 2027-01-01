'use strict';

/* 添加书库的检查点：原子写 + 断点续跑 + 取消标志。
 * 只记录阶段与轻量字段，不存 entries/ comics 等大对象。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = path.join(require('./root').APP_ROOT, 'data', 'import-checkpoint.json');

function rootKey(root) {
  return crypto.createHash('sha1').update(String(root || '').toLowerCase()).digest('hex').slice(0, 16);
}

function read() {
  try {
    const obj = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
  } catch (_) { return null; }
}

/** 原子写入（临时文件 + rename，带短暂重试；失败不抛，只返回 false）。 */
function write(data) {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp.' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1), 'utf8');
    let lastErr = null;
    for (let i = 0; i < 8; i++) {
      try { fs.renameSync(tmp, FILE); return true; }
      catch (e) {
        lastErr = e;
        if (!['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'EAGAIN'].includes(e.code)) break;
        const until = Date.now() + 40;
        while (Date.now() < until) { /* 同步等待，导入本身就是同步写盘 */ }
      }
    }
    try { fs.unlinkSync(tmp); } catch (_) {}
    if (lastErr) console.warn('[IceDay] 导入检查点写入失败：' + lastErr.message);
    return false;
  } catch (e) { console.warn('[IceDay] 导入检查点写入失败：' + e.message); return false; }
}

function snapshot(ctx) {
  return {
    sessionId: ctx.sessionId || '',
    root: ctx.root || '',
    rootKey: rootKey(ctx.root),
    stage: ctx.stage || '',
    completedStages: ctx.completedStages || [],
    processedDirs: ctx.processedDirs || [],
    failedItems: ctx.failedItems || [],
    cancelRequested: !!ctx.cancelRequested,
    onlineDisabled: !!ctx.onlineDisabled,
    blockReason: ctx.blockReason || '',
    updatedAt: new Date().toISOString()
  };
}

function save(ctx) { return write(snapshot(ctx)); }

function clear(root) {
  const cur = read();
  if (cur && root && cur.rootKey !== rootKey(root)) return false;
  try { fs.unlinkSync(FILE); return true; } catch (_) { return false; }
}

module.exports = { FILE, rootKey, read, write, snapshot, save, clear };
