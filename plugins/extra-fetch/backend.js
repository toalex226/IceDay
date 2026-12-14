'use strict';

/**
 * 额外功能插件后端：批量抓取 / 自动抓取编排。
 * 只有插件目录存在时才会被 src/plugin-manager.js 加载；删除目录后这些接口全部 404。
 * 共用的底层能力（元数据写回、文件夹改名等）来自主程序导出的 helpers，功能状态与编排在插件内。
 */
const path = require('path');
const store = require('../../src/store');
const { sendJson, nowISO, isAppDir, isUnder, APP_ROOT } = require('../../src/util');
const { fetchOnline, testJmLogin } = require('../../src/metadata');
const { writeFailureList, markFailed, restoreFailed, LIST_FILE: FAILED_LIST_FILE } = require('../../src/failed');
const api = require('../../src/api');
const { applyFetched, renameComicFolderToTitle, displayTitleOf } = api.helpers;

const DUP_DIR = path.join(APP_ROOT, 'duplicates');
const DEL_DIR = path.join(APP_ROOT, 'delete');
const FAILED_DIR = path.join(APP_ROOT, 'failed');
function isReservedAppPath(p) {
  return isAppDir(p) && !isUnder(p, DUP_DIR) && !isUnder(p, DEL_DIR) && !isUnder(p, FAILED_DIR);
}

const batchFetch = {
  running: false, total: 0, done: 0, updated: 0, failed: 0, markedFailed: 0, returnedToFailed: 0,
  bundled: 0, ignoredStripped: 0, refreshMissed: 0, errors: [], startedAt: '', startedMs: 0,
  aborted: '', canceled: false, cancelRequested: false, scope: 'pending', current: '', recent: [], prevFailed: [], loginNote: ''
};

function manualTagged() {
  return store.comics.filter(c => !c.lost && !c.inFailed && !c.inBundleId && c.code
    && !c.metaFetchedAt && c.metaSource === 'manual' && (c.tags || []).length);
}
function batchPending() {
  const codeTitle = c => /^(?:JM)?[0-9]{4,9}$/i.test(String(c.title || '').trim());
  return store.comics.filter(c => !c.lost && !c.inFailed && !c.inBundleId && c.code && !c.metaFetchedAt
    && (c.metaSource !== 'online' || codeTitle(c))
    && !(c.metaSource === 'manual' && (c.tags || []).length));
}
function batchFailedTargets() { return store.comics.filter(c => c.inFailed && !c.lost && c.code); }
function manualTaggedAny() {
  return store.comics.filter(c => !c.lost && !c.inFailed && !c.isBundle && c.code
    && !c.metaFetchedAt && c.metaSource === 'manual' && (c.tags || []).length);
}
function batchAllTargets(includeManual = false) {
  return store.comics.filter(c => !c.lost && !c.inFailed && !c.isBundle && !c.inDuplicates && c.code
    && (includeManual || !(c.metaSource === 'manual' && (c.tags || []).length)));
}
function batchStatus() {
  const elapsedMs = batchFetch.running && batchFetch.startedMs ? Date.now() - batchFetch.startedMs : 0;
  const speed = elapsedMs > 2000 && batchFetch.done ? batchFetch.done / (elapsedMs / 1000) : 0;
  const remaining = speed > 0 && batchFetch.total > batchFetch.done
    ? Math.ceil((batchFetch.total - batchFetch.done) / speed) : 0;
  return {
    running: batchFetch.running, total: batchFetch.total, done: batchFetch.done,
    updated: batchFetch.updated, failed: batchFetch.failed, markedFailed: batchFetch.markedFailed,
    returnedToFailed: batchFetch.returnedToFailed || 0, bundled: batchFetch.bundled || 0,
    errors: batchFetch.errors.slice(-5), startedAt: batchFetch.startedAt, aborted: batchFetch.aborted || '',
    canceled: batchFetch.canceled, scope: batchFetch.scope || 'pending', loginNote: batchFetch.loginNote || '',
    purged: batchFetch.purged || 0, current: batchFetch.current || '', recent: batchFetch.recent.slice(-6),
    elapsedMs, speed: Number(speed.toFixed(2)), etaSec: remaining,
    pending: batchPending().length, failedPending: batchFailedTargets().length, listFile: FAILED_LIST_FILE,
    allPending: batchAllTargets(false).length, allPendingWithManual: batchAllTargets(true).length,
    ignoredStripped: batchFetch.ignoredStripped || 0, refreshMissed: batchFetch.refreshMissed || 0,
    manualSkipped: manualTagged().length,
    failedCount: store.comics.filter(c => c.inFailed).length
  };
}

function applyFetchedForBatch(comic, meta, source, options = { replaceLists: true }) {
  return applyFetched(comic, meta, source, {
    ...options,
    onIgnored: n => { batchFetch.ignoredStripped = (batchFetch.ignoredStripped || 0) + n; }
  });
}

async function optionalJmLogin() {
  if (!(store.settings.jmUser && store.settings.jmPass)) return '';
  try {
    const lg = await testJmLogin(store.settings, { reuse: true });
    if (lg && lg.ok) return '';
    const why = (lg && (lg.loginError || lg.error)) || '登录态不可用';
    return '未登录（' + why + '）：本次按匿名 / 抓取窗口抓取，部分登录才可见的字段可能缺失；'
      + '账号或网络恢复后再抓一次即可补齐。';
  } catch (e) {
    return '登录预检异常（' + (e.message || '未知') + '）：本次按匿名 / 抓取窗口抓取。';
  }
}

function startBatch(targets, scope = 'pending', extra = {}) {
  Object.assign(batchFetch, {
    running: true, total: targets.length, done: 0, updated: 0, failed: 0, markedFailed: 0, returnedToFailed: 0, bundled: 0,
    ignoredStripped: 0, refreshMissed: 0, purged: 0, errors: [], startedAt: nowISO(), startedMs: Date.now(),
    aborted: '', canceled: false, cancelRequested: false, scope, current: '', recent: [],
    loginNote: String(extra.loginNote || ''),
    prevFailed: Array.isArray(extra.prevFailed) ? extra.prevFailed : []
  });
  runBatchFetch(targets).catch(e => {
    batchFetch.running = false;
    batchFetch.errors.push({ error: e.message || '批量抓取异常' });
  });
  return { started: true, total: targets.length, scope, loginNote: String(extra.loginNote || '') };
}
function startFailedRetry(ids, loginNote = '') {
  const allFailed = batchFailedTargets();
  const want = new Set((Array.isArray(ids) && ids.length ? ids : allFailed.map(c => c.id)).map(String));
  const targets = allFailed.filter(c => want.has(String(c.id)));
  if (!targets.length) return { started: false, total: 0, scope: 'failed', message: '失败库里没有可重抓的作品' };
  const prevFailed = targets.map(c => ({ id: c.id, reason: c.failedReason || '抓取失败' }));
  const r = restoreFailed(targets.map(c => c.id));
  return { ...startBatch(targets, 'failed', { prevFailed, loginNote }), restored: r.restored.length };
}

async function runBatchFetch(targets) {
  let consecutiveNotFound = 0, consecutiveError = 0, nextProbeAt = 5;
  let unverifiedMarked = [], siteConfirmed = false;
  const succeeded = new Set();
  const probeCodes = store.comics
    .filter(c => c.code && c.metaFetchedAt && !c.lost && !c.inFailed)
    .sort((a, b) => String(b.metaFetchedAt || '').localeCompare(String(a.metaFetchedAt || '')))
    .slice(0, 3).map(c => c.code);
  const siteAlive = async () => {
    for (const code of probeCodes) {
      try { if (await fetchOnline(code, store.settings, { strict: true, force: true })) return true; }
      catch (_) { /* 换下一个探针 */ }
    }
    return false;
  };
  let lastSaveAt = Date.now();
  const flush = force => {
    if (force || Date.now() - lastSaveAt >= 1500) { store.save(); lastSaveAt = Date.now(); }
  };
  const dropUnverified = () => {
    if (!unverifiedMarked.length) return 0;
    let n = 0;
    if (!siteConfirmed) {
      try { n = restoreFailed(unverifiedMarked).restored.length; } catch (e) { console.error('撤销误标失败', e.message); }
      batchFetch.markedFailed = Math.max(0, (batchFetch.markedFailed || 0) - n);
    }
    unverifiedMarked = [];
    return n;
  };
  const rollbackFailedRetry = () => {
    const prev = new Map((batchFetch.prevFailed || []).map(p => [String(p.id), p.reason]));
    let back = 0;
    for (const c of targets) {
      if (succeeded.has(String(c.id))) continue;
      const reason = prev.get(String(c.id));
      if (reason === undefined || c.inFailed) continue;
      try { markFailed([c.id], reason, { deferred: true }); back++; } catch (e) { console.error('回滚失败库重抓失败', e.message); }
    }
    batchFetch.returnedToFailed = back;
    return back;
  };
  const finish = () => {
    batchFetch.current = ''; batchFetch.running = false;
    const p = store.purgeIgnoredAll ? store.purgeIgnoredAll() : { removed: 0 };
    batchFetch.purged = p.removed || 0;
    flush(true);
    try { writeFailureList(); } catch (e) { console.error('重写失败名单出错', e.message); }
    try { require('../../src/fetch-window').close(); } catch (_) {}
    try { require('../../src/browser-cdp').releaseWorker(); } catch (_) {}
  };
  for (const c of targets) {
    if (batchFetch.cancelRequested) {
      batchFetch.canceled = true; batchFetch.aborted = '已手动取消';
      rollbackFailedRetry(); finish(); return;
    }
    const label = c.title || c.folderName || c.code;
    batchFetch.current = `${label}（${c.code}）`;
    const startedMs = Date.now();
    try {
      const remote = await fetchOnline(c.code, store.settings, { strict: true, force: true, batch: true });
      if (!remote) throw new Error('未解析到作品信息');
      applyFetchedForBatch(c, remote, 'online', { replaceLists: true });
      c.metaFetchedAt = nowISO();
      if (remote.publishDate) c.publishDate = remote.publishDate;
      if (remote.code) c.code = remote.code;
      if (batchFetch.scope !== 'all' && (batchFetch.scope === 'failed' || c.archiveImported) && remote.title) {
        const renamed = renameComicFolderToTitle(c, remote.title);
        if (renamed) {
          c.archiveImported = true;
          c.title = displayTitleOf(remote.title, c.code) || c.title;
        }
      }
      batchFetch.updated++;
      succeeded.add(String(c.id));
      consecutiveNotFound = 0; consecutiveError = 0;
      const reNote = remote.redirectedFrom && remote.albumId ? `（站点已改号：${remote.redirectedFrom} → ${remote.albumId}）` : '';
      batchFetch.recent.push({ ok: true, title: label, code: c.code, ms: Date.now() - startedMs, detail: (remote.title || '已抓到字段') + reNote });
    } catch (e) {
      batchFetch.failed++;
      const err = e.message || '抓取失败';
      batchFetch.errors.push({ id: c.id, title: c.title || c.folderName, code: c.code, error: err });
      batchFetch.recent.push({ ok: false, title: label, code: c.code, ms: Date.now() - startedMs, detail: err });
      const siteLevel = !!e.siteFailure || /HTTP 403|请求超时|被拦截|站点暂不可达|Cloudflare|触发了验证|不是作品页|没有返回任何作品链接|网络不可用/i.test(err);
      const notFound = /搜不到禁漫号|没有禁漫号.*详情页/i.test(err);
      if (siteLevel) {
        const dropped = dropUnverified();
        const back = rollbackFailedRetry();
        const netDown = /网络|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|socket hang up|fetch failed|请求超时|不可达/i.test(err);
        batchFetch.aborted = netDown
          ? `网络中断（或站点暂时不可达），已停止本次抓取：${err.slice(0, 120)}。已抓到并保存的部分都保留，没抓到的作品仍在待抓取列表，网络恢复后再点「开始批量抓取」会从中断处继续。`
            + (dropped ? `另有 ${dropped} 部因站点中断尚未确认的失败件已放回待抓取列表。` : '')
            + (back ? `本次从「抓取失败库」重抓的 ${back} 部未完成，已原样放回失败库。` : '')
          : err;
        finish(); return;
      }
      if (notFound) { consecutiveNotFound++; consecutiveError = 0; }
      else { consecutiveNotFound = 0; consecutiveError++; }
      const probeDue = (notFound && consecutiveNotFound >= nextProbeAt) || (!notFound && consecutiveError >= 3);
      if (probeDue) {
        if (await siteAlive()) {
          consecutiveNotFound = 0; consecutiveError = 0; nextProbeAt = 15; siteConfirmed = true;
          unverifiedMarked = [];
          batchFetch.recent.push({ ok: true, title: '站点复核', code: '', ms: 0,
            detail: '已抓成功的作品复核通过：站点可访问，连续失败的作品按「不存在」记入失败库，继续往后抓' });
        } else {
          const streak = notFound ? `最近 ${consecutiveNotFound} 部都提示「站点上搜不到禁漫号」` : `最近 ${consecutiveError} 部连续抓取失败`;
          dropUnverified(); rollbackFailedRetry();
          batchFetch.aborted = `连续抓取失败（${streak}），且用库里已抓成功的作品复核也不通，判断为网络中断、站点地址失效或页面改版，已停止。`;
          finish(); return;
        }
      }
      if (batchFetch.scope === 'all') {
        batchFetch.refreshMissed = (batchFetch.refreshMissed || 0) + 1;
      } else {
        try {
          const r = markFailed([c.id], err, { deferred: true });
          batchFetch.markedFailed += r.marked.length;
          unverifiedMarked.push(c.id);
        } catch (markErr) { console.error('归类失败件失败', markErr.message); }
      }
    }
    batchFetch.done++;
    if (batchFetch.recent.length > 12) batchFetch.recent = batchFetch.recent.slice(-12);
    flush();
  }
  finish();
}

async function handle(req, res, u, body) {
  const p = u.pathname, method = req.method.toUpperCase();
  if (p === '/api/metadata/batch-status' && method === 'GET') {
    sendJson(res, 200, batchStatus()); return true;
  }
  if (p === '/api/metadata/batch-fetch' && method === 'POST') {
    if (batchFetch.running) sendJson(res, 409, { error: '批量抓取正在进行中' }); return true;
    const loginNote = await optionalJmLogin();
    if (body.scope === 'failed') sendJson(res, 200, startFailedRetry(body.ids, loginNote)); return true;
    if (body.scope === 'all') {
      const targets = batchAllTargets(!!body.includeManual);
      if (!targets.length) sendJson(res, 200, {
        started: false, total: 0, scope: 'all',
        message: '没有可重抓的作品（没有禁漫号、失联、失败库里的作品都跳过；手动标注的默认也跳过）'
      }); return true;
      sendJson(res, 200, startBatch(targets, 'all', { loginNote })); return true;
    }
    const targets = batchPending();
    if (!targets.length) sendJson(res, 200, { started: false, total: 0, scope: 'pending', message: '没有需要抓取的作品（已抓取过的、以及你自己打过标签的都自动跳过）' }); return true;
    sendJson(res, 200, startBatch(targets, 'pending', { loginNote })); return true;
  }
  if (p === '/api/failed/retry' && method === 'POST') {
    if (batchFetch.running) sendJson(res, 409, { error: '批量抓取正在进行中，请稍候' }); return true;
    const loginNote = await optionalJmLogin();
    sendJson(res, 200, startFailedRetry(body.ids, loginNote)); return true;
  }
  if (p === '/api/metadata/batch-cancel' && method === 'POST') {
    if (!batchFetch.running) sendJson(res, 200, { canceled: false, message: '当前没有正在进行的批量抓取' }); return true;
    batchFetch.cancelRequested = true;
    sendJson(res, 200, { canceled: true, message: '已请求取消，当前这一部抓完后即停止' }); return true;
  }
  return null;
}

module.exports = function create() { return { handle, batchStatus }; };
