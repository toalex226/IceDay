'use strict';

/* 添加书库管道：会话注册、检查点恢复、阶段编排与失败隔离。
 * 每个阶段只通过 ctx 通信；任一阶段抛错只记 stageErrors，后续阶段继续。 */
const checkpoint = require('./import-checkpoint');
const stages = require('./import-stages');

const sessions = new Map();
let seq = 0;

function createSession(root, data = {}, opts = {}) {
  const ctx = {
    sessionId: 'imp-' + Date.now().toString(36) + '-' + (++seq),
    root: String(root || ''),
    stage: '',
    completedStages: [],
    processedDirs: [],
    failedItems: [],
    stageErrors: {},
    warnings: [],
    cancelRequested: false,
    onlineDisabled: false,
    blockReason: '',
    onBlocked: null,
    settings: data.settings || {},
    onlineAllowed: !!data.onlineAllowed,
    html: data.html || '',
    extractArchives: data.extractArchives !== false,
    entries: data.entries || null,
    bundles: data.bundles || [],
    archives: data.archives || null,
    scanIndex: data.scanIndex || null,
    known: data.known || null,
    previewErrors: data.errors || [],
    scanReused: !!(data.entries && data.entries.length),
    comics: [],
    added: [],
    skipped: [],
    archiveResults: [],
    pendingArchiveDeletes: [],
    result: {}
  };
  // 同路径上次未完成的检查点：恢复轻量状态，重进时从断点继续（entries 可能重新扫描）。
  const old = checkpoint.read();
  if (old && old.rootKey === checkpoint.rootKey(ctx.root) && !old.completedStages.includes('finalize')) {
    ctx.sessionId = old.sessionId || ctx.sessionId;
    ctx.completedStages = old.completedStages || [];
    ctx.processedDirs = old.processedDirs || [];
    ctx.failedItems = old.failedItems || [];
    // 用户重新点添加即视为继续：清掉上一次的取消标志，但保留已处理目录与熔断状态。
    ctx.cancelRequested = false;
    ctx.onlineDisabled = !!old.onlineDisabled;
    ctx.blockReason = old.blockReason || '';
  }
  ctx.onBlocked = reason => {
    if (ctx.onlineDisabled) return;
    ctx.onlineDisabled = true;
    ctx.blockReason = String(reason || 'online blocked');
    checkpoint.save(ctx);
  };
  sessions.set(ctx.sessionId, ctx);
  if (opts.persist !== false) checkpoint.save(ctx);
  return ctx;
}

function getSession(id) { return id ? sessions.get(String(id)) || null : null; }

function cancelSession(id) {
  const ctx = getSession(id);
  if (ctx) {
    ctx.cancelRequested = true;
    checkpoint.save(ctx);
    return true;
  }
  // 进程重启后的检查点：直接写文件里的标志，下次 createSession 会恢复。
  const cp = checkpoint.read();
  if (cp && cp.sessionId === String(id)) {
    cp.cancelRequested = true;
    checkpoint.write(cp);
    return true;
  }
  return false;
}

function releaseSession(id) { sessions.delete(String(id)); }

async function runPipeline(ctx) {
  const list = stages.list();
  for (const st of list) {
    // 取消后跳过后续业务阶段，但仍执行 persist/finalize，把已处理的数据落盘并清检查点。
    if (ctx.cancelRequested && !['persist', 'finalize'].includes(st.name)) {
      ctx.result.canceled = true;
      continue;
    }
    ctx.stage = st.name;
    try {
      await st.run(ctx);
    } catch (e) {
      ctx.stageErrors[st.name] = (e && e.message) || String(e);
    }
    if (!ctx.completedStages.includes(st.name)) ctx.completedStages.push(st.name);
    checkpoint.save(ctx);
    if (ctx.cancelRequested) { ctx.result.canceled = true; break; }
  }
  if (ctx.cancelRequested) ctx.result.canceled = true;
  ctx.result.stageErrors = ctx.stageErrors;
  ctx.result.warnings = ctx.warnings;
  ctx.result.checkpoint = ctx.cancelRequested || ctx.result.canceled ? ctx.sessionId : '';
  ctx.result.sessionId = ctx.sessionId;
  ctx.result.onlineDisabled = ctx.onlineDisabled;
  ctx.result.blockReason = ctx.blockReason;
  return ctx.result;
}

module.exports = { createSession, getSession, cancelSession, releaseSession, runPipeline, sessions };
