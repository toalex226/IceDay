'use strict';
/**
 * 文件夹搬运删源失败后的安全回滚/补回逻辑：
 *  - 源与复制前完全一致（只是删不掉）→ 撤销刚复制出来的 dest，保持原样；
 *  - 源已被删掉一部分 → 把 dest 补回源，再删 dest；
 *  - 两种都做不到 → 保留完整的 dest，由调用方按失败处理。
 */
const fs = require('fs');
const path = require('path');

/** 统计目录内文件数与总字节数：用于判断「删源失败后源是否还原封不动」。 */
function dirStats(dir) {
  let files = 0, bytes = 0;
  const walk = d => {
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        files++;
        try { bytes += fs.statSync(p).size; } catch (_) {}
      }
    }
  };
  walk(dir);
  return { files, bytes };
}

function settleFailedRemoveSync(src, dest, before) {
  const after = dirStats(src);
  if (after.files === before.files && after.bytes === before.bytes) {
    try {
      fs.rmSync(dest, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      return 'removed-dest';
    } catch (_) { return 'kept-dest'; }
  }
  try {
    fs.cpSync(dest, src, { recursive: true });
    fs.rmSync(dest, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    return 'restored-src';
  } catch (_) { return 'kept-dest'; }
}

async function settleFailedRemoveAsync(src, dest, before) {
  const after = dirStats(src);
  if (after.files === before.files && after.bytes === before.bytes) {
    try {
      await fs.promises.rm(dest, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      return 'removed-dest';
    } catch (_) { return 'kept-dest'; }
  }
  try {
    await fs.promises.cp(dest, src, { recursive: true });
    await fs.promises.rm(dest, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    return 'restored-src';
  } catch (_) { return 'kept-dest'; }
}

function removeSourceOrRollbackSync(src, dest) {
  const before = dirStats(src);
  try {
    fs.rmSync(src, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (rmErr) {
    try { settleFailedRemoveSync(src, dest, before); } catch (_) {}
    throw rmErr;
  }
}

async function removeSourceOrRollbackAsync(src, dest) {
  const before = dirStats(src);
  try {
    await fs.promises.rm(src, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (rmErr) {
    try { await settleFailedRemoveAsync(src, dest, before); } catch (_) {}
    throw rmErr;
  }
}

module.exports = {
  dirStats, settleFailedRemoveSync, settleFailedRemoveAsync,
  removeSourceOrRollbackSync, removeSourceOrRollbackAsync
};
