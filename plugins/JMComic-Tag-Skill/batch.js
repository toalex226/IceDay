'use strict';

/**
 * JMComic-Tag-Skill 批量 / 自动抓取模块。
 * 由同插件 backend.js 在加载时引入；插件未安装或未加载时这些接口全部 404。
 * 共用的底层能力（元数据写回、文件夹改名等）来自主程序，批量编排与状态留在插件内。
 */
const path = require('path');
const fs = require('fs');
const store = require('../../src/store');
const { sendJson, nowISO, isAppDir, isUnder, APP_ROOT } = require('../../src/util');
const { fetchOnline } = require('../../src/metadata');
const { writeFailureList, markFailed, restoreFailed, LIST_FILE: FAILED_LIST_FILE } = require('../../src/failed');
const api = require('../../src/api');
const { cancelToken, releaseToken } = require('../../src/cancel');
const titleNoiseMemory = require('../../src/title-noise-memory');
const { applyFetched, renameComicFolderForFetched, displayTitleOf } = api.helpers;

const DUP_DIR = path.join(APP_ROOT, 'duplicates');
const DEL_DIR = path.join(APP_ROOT, 'delete');
const FAILED_DIR = path.join(APP_ROOT, 'failed');
function isReservedAppPath(p) {
  return isAppDir(p) && !isUnder(p, DUP_DIR) && !isUnder(p, DEL_DIR) && !isUnder(p, FAILED_DIR);
}

// 全库重抓（scope=all）断点：每处理完一部就记下作品 id；站点中断/手动取消后再次开始只补没处理过的。
// 只在 scope=all 使用；正常跑完会清掉，下次全库重抓重新从头发起。文件在 data/ 下，已被 .gitignore 忽略。
const ALL_PROGRESS_FILE = path.join(APP_ROOT, 'data', 'batch-all-progress.json');
function readAllProgress() {
  try {
    const j = JSON.parse(fs.readFileSync(ALL_PROGRESS_FILE, 'utf8'));
    if (j && j.scope === 'all' && Array.isArray(j.attempted)) return j;
  } catch (_) { /* 没有断点或文件损坏：当作新任务 */ }
  return null;
}
function saveAllProgress(attempted, startedAt) {
  try {
    fs.writeFileSync(ALL_PROGRESS_FILE, JSON.stringify({
      scope: 'all', startedAt: startedAt || nowISO(), updatedAt: nowISO(), attempted
    }), 'utf8');
  } catch (e) { console.error('保存全库重抓断点失败', e.message); }
}
function clearAllProgress() {
  try { fs.unlinkSync(ALL_PROGRESS_FILE); } catch (_) { /* 本来就没有 */ }
}

/** DLsite 正版链接自动补抓：懒加载 dlsite-link 插件，仅在其启用且暴露 autoLinkComic 时搜索；
 *  已有 dlsiteUrl 不覆盖，异常吞掉不阻断标签抓取。只返回状态，改数据由调用方写 c.dlsiteUrl。 */
async function attachDlsiteLink(comic) {
  if (!comic || comic.isBundle || comic.lost || comic.inDuplicates) return { attempted: false };
  if (String(comic.dlsiteUrl || '').trim()) return { attempted: false };
  let handler = null;
  try {
    const pm = require('../../src/plugin-manager');
    handler = pm && typeof pm.handler === 'function' ? pm.handler('dlsite-link') : null;
  } catch (_) { return { attempted: false }; }
  if (!handler || typeof handler.autoLinkComic !== 'function') return { attempted: false };
  let r;
  try { r = await handler.autoLinkComic(comic); }
  catch (e) { return { attempted: true, linked: false, network: true, error: (e && e.message) || 'DLsite 搜索失败' }; }
  if (r && r.ok && r.url) {
    comic.dlsiteUrl = r.url;
    return { attempted: true, linked: true, url: r.url };
  }
  return { attempted: true, linked: false, reason: (r && r.reason) || '', network: !!(r && r.network) };
}

const batchFetch = {
  running: false, total: 0, done: 0, updated: 0, failed: 0, markedFailed: 0, returnedToFailed: 0,
  bundled: 0, ignoredStripped: 0, refreshMissed: 0, renamed: 0, errors: [], startedAt: '', startedMs: 0,
  aborted: '', canceled: false, cancelRequested: false, scope: 'pending', current: '', recent: [], prevFailed: [], loginNote: '',
  attempted: null, cancelId: ''
};

/** 作品不在任何合集里：合并原先散落在 manualTagged / batchPending 里的取反写法，语义不变。 */
function notInBundle(c) { return c.inBundleId ? false : true; }

function manualTagged() {
  return store.comics.filter(c => !c.lost && !c.inFailed && notInBundle(c) && c.code
    && !c.metaFetchedAt && c.metaSource === 'manual' && (c.tags || []).length);
}
function batchPending() {
  const codeTitle = c => /^(?:JM)?[0-9]{4,9}$/i.test(String(c.title || '').trim());
  // 待抓取只按「是否已经抓到元数据」判定：还没抓过，或抓过但标题仍只有纯禁漫号（缺作品名）。
  // 与来源无关——压缩包导入件在添加/刷新书库时已自动抓取改名，失败的直接进失败库，由失败库重抓处理。
  // failedDismissed：用户手动移出失败库并忽略的作品，不再进自动抓取的待抓取列表。
  return store.comics.filter(c => !c.lost && !c.inFailed && !c.failedDismissed && notInBundle(c) && c.code && !c.metaFetchedAt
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
  const noise = titleNoiseMemory.stats();
  return {
    running: batchFetch.running, total: batchFetch.total, done: batchFetch.done,
    updated: batchFetch.updated, failed: batchFetch.failed, markedFailed: batchFetch.markedFailed,
    returnedToFailed: batchFetch.returnedToFailed || 0, bundled: batchFetch.bundled || 0,
    renamed: batchFetch.renamed || 0,
    errors: batchFetch.errors.slice(-5), startedAt: batchFetch.startedAt, aborted: batchFetch.aborted || '',
    canceled: batchFetch.canceled, scope: batchFetch.scope || 'pending', loginNote: batchFetch.loginNote || '',
    purged: batchFetch.purged || 0, current: batchFetch.current || '', recent: batchFetch.recent.slice(-6),
    elapsedMs, speed: Number(speed.toFixed(2)), etaSec: remaining,
    pending: batchPending().length, failedPending: batchFailedTargets().length, listFile: FAILED_LIST_FILE,
    allPending: batchAllTargets(false).length, allPendingWithManual: batchAllTargets(true).length,
    ignoredStripped: batchFetch.ignoredStripped || 0, refreshMissed: batchFetch.refreshMissed || 0,
    manualSkipped: manualTagged().length,
    failedCount: store.comics.filter(c => c.inFailed).length,
    // 标题降噪记忆：累计记录多少种完整原标题；拿不准的标题记疑问清单（抓取不停）。
    noiseMemoryCount: noise.memoryCount,
    noiseDoubtCount: noise.doubtCount,
    noiseDoubtsRecent: noise.recentDoubts,
    noiseDoubtsFile: noise.doubtsFile,
    // 全库重抓断点：已记录处理过的作品数（0 = 没有未完成的可续抓任务）
    checkpointCount: batchFetch.running ? (batchFetch.attempted || []).length : ((readAllProgress() || {}).attempted || []).length
  };
}

function applyFetchedForBatch(comic, meta, source, options = { replaceLists: true }) {
  return applyFetched(comic, meta, source, {
    ...options,
    onIgnored: n => { batchFetch.ignoredStripped = (batchFetch.ignoredStripped || 0) + n; }
  });
}

// 不在开跑前做任何登录预检：testJmLogin 内部会 stopJmWorker + 重建 worker，
// 与首部抓取的 ensureJmWorker 抢同一个单例，会杀掉在途请求、让抓取卡住或失败。
// 登录态由第一部抓取自己走 ensureJmWorker 完成（fetchOnline 里已有），无需预热。
// 保留此空函数只是占位，避免改动两处调用点。
function warmJmLogin() { /* 无副作用：登录交给抓取流程自己完成 */ }

/** 全库重抓开跑前只读确认禁漫登录态：不新建/不关闭窗口、不刷新/不跳转页面。
 *  未登录时拒绝开跑，避免整批抓取全失败后把作品误记进断点；非桌面窗口模式不拦。 */
async function checkBatchLogin() {
  try {
    const fw = require('../../src/fetch-window');
    const st = fw.status();
    if (!st || !st.available) return { checked: false, ok: true };
    const base = String(store.settings.metadataBaseUrl || 'https://18comic.vip')
      .split(/[,，\s]+/).map(s => s.trim()).filter(Boolean)[0] || 'https://18comic.vip';
    // 优先看抓取窗口当前页面是否已登录（站点现在用 AVS / 页面会话，不再总是下发旧的
    // ipb_member_id；loginState 只读、不导航/不关窗）；读不到页面痕迹再看登录 Cookie。
    try {
      const state = await fw.loginState(base);
      if (state && state.loggedIn) return { checked: true, ok: true, base, via: state.via || '' };
    } catch (_) { /* 页面读不到就退回 Cookie 判断 */ }
    const ok = !!(await fw.hasLogin(base));
    return { checked: true, ok, base };
  } catch (_) { return { checked: false, ok: true }; }
}

function startBatch(targets, scope = 'pending', extra = {}) {
  Object.assign(batchFetch, {
    running: true, total: targets.length, done: 0, updated: 0, failed: 0, markedFailed: 0, returnedToFailed: 0, bundled: 0,
    ignoredStripped: 0, refreshMissed: 0, renamed: 0, purged: 0, errors: [], startedAt: nowISO(), startedMs: Date.now(),
    aborted: '', canceled: false, cancelRequested: false, scope, current: '', recent: [],
    cancelId: require('../../src/cancel').createToken(),
    loginNote: String(extra.loginNote || ''),
    prevFailed: Array.isArray(extra.prevFailed) ? extra.prevFailed : [],
    attempted: Array.isArray(extra.attempted) ? extra.attempted.map(String) : null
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
  // 全库重抓（scope=all）只做两件事：按「完整原标题_禁漫号」重命名本地文件夹 + 更新降噪后的界面显示标题。
  // 不写回标签/作者/人物/原作/简介/封面色/来源/抓取时间等任何现有元数据（用户要求，避免站点数据覆盖本地整理结果）。
  const renameOnly = batchFetch.scope === 'all';
  const attempted = renameOnly ? new Set((batchFetch.attempted || []).map(String)) : null;
  const markAttempted = id => { if (attempted) attempted.add(String(id)); };
  let consecutiveNotFound = 0, consecutiveError = 0, nextProbeAt = 5;
  let dlsiteNetFail = 0;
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
    if (force || Date.now() - lastSaveAt >= 1500) {
      store.save(); lastSaveAt = Date.now();
      if (renameOnly && attempted) saveAllProgress([...attempted], batchFetch.startedAt);
      try { titleNoiseMemory.flush(); } catch (_) { /* 记忆落盘失败不影响抓取 */ }
    }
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
  const finish = completed => {
    batchFetch.current = ''; batchFetch.running = false;
    const p = renameOnly ? { removed: 0 } : (store.purgeIgnoredAll ? store.purgeIgnoredAll() : { removed: 0 });
    batchFetch.purged = p.removed || 0;
    flush(true);
    // 全库重抓正常跑完（没有中断/取消）才清掉断点；中断保留，下次开始时跳过已处理的作品。
    if (renameOnly && completed) clearAllProgress();
    try { writeFailureList(); } catch (e) { console.error('重写失败名单出错', e.message); }
    // 不再关闭抓取窗口：窗口里是用户的禁漫登录态，批量结束/取消后必须留在原地，
    // 否则下一次又变成未登录。要关窗口由用户手动点关闭（/api/browser/close）。
    try { require('../../src/browser-cdp').releaseWorker(); } catch (_) {}
    releaseToken(batchFetch.cancelId); batchFetch.cancelId = '';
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
      const remote = await fetchOnline(c.code, store.settings, {
        strict: true, force: true, batch: true, cancelToken: batchFetch.cancelId
      });
      if (!remote) throw new Error('未解析到作品信息');
      const wasManual = c.metaSource === 'manual';
      // 全库重抓只改文件夹名与显示标题，不碰其它元数据；待抓取/失败库重抓才写回完整抓取结果。
      if (!renameOnly) {
        applyFetchedForBatch(c, remote, 'online', { replaceLists: true });
        c.metaFetchedAt = nowISO();
        if (remote.publishDate) c.publishDate = remote.publishDate;
        if (remote.code) c.code = remote.code;
      }
      // 所有抓取范围（待抓取 / 失败库 / 全库重抓）成功后都按统一规则改名：本地目录 =「完整原标题_禁漫号」。
      // 失败只记日志、不影响其它数据；已经是目标名时 helper 内部跳过，不会重复改名。
      let renamedNow = false;
      try {
        const rename = renameComicFolderForFetched(c, remote);
        renamedNow = !!rename.renamed;
        if (renamedNow) batchFetch.renamed++;
        // 抓到标题后按「作者段/作品名段」重新判定作品名：非手工标题一律按新规则纠正；
        // 手工改名（metaSource=manual）保留用户命名（本地文件夹仍按抓取结果改名）。
        // 严格模式：rename.name 为空表示没抓到可信作品名，宁可保留原标题也不乱写。
        const fetchedName = rename.name;
        if (fetchedName && !wasManual) c.title = fetchedName;
      } catch (renameErr) { console.error('批量抓取后重命名文件夹失败（元数据已保留）', c.id, renameErr && renameErr.message); }
      // 标签抓取成功后顺带补搜 DLsite 正版链接（全库重抓只改名不写元数据，不补链）；
      // DLsite 连续 3 次网络错误后本批剩余作品跳过补链，避免整批被超时拖慢。
      if (!renameOnly && dlsiteNetFail < 3) {
        const dl = await attachDlsiteLink(c);
        if (dl.attempted && dl.network) dlsiteNetFail++;
        else if (dl.attempted) dlsiteNetFail = 0;
      }
      batchFetch.updated++;
      succeeded.add(String(c.id));
      markAttempted(c.id);
      consecutiveNotFound = 0; consecutiveError = 0;
      const reNote = remote.redirectedFrom && remote.albumId ? `（站点已改号：${remote.redirectedFrom} → ${remote.albumId}）` : '';
      const renameDone = renamedNow ? `；已重命名：${c.folderName}` : '';
      batchFetch.recent.push({ ok: true, title: label, code: c.code, ms: Date.now() - startedMs, detail: (remote.title || '已抓到字段') + renameDone + reNote });
    } catch (e) {
      // 取消时正在抓的这一部立即中断：不计失败、不入失败库、不写半截元数据，已完成作品在 finish() 中落盘。
      if (e && e.canceled) {
        batchFetch.canceled = true; batchFetch.aborted = '已手动取消';
        rollbackFailedRetry(); finish(false); return;
      }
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
        markAttempted(c.id);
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
  finish(true);
}

async function handle(req, res, u, body) {
  const p = u.pathname, method = req.method.toUpperCase();
  if (p === '/api/metadata/batch-status' && method === 'GET') {
    sendJson(res, 200, batchStatus()); return true;
  }
  if (p === '/api/metadata/title-noise' && method === 'GET') {
    // 标题降噪记忆/疑问清单查看接口（抓取过程中也能读）。
    const st = titleNoiseMemory.stats();
    sendJson(res, 200, { ...st, doubts: titleNoiseMemory.getDoubts() });
    return true;
  }
  if (p === '/api/metadata/batch-fetch' && method === 'POST') {
    if (batchFetch.running) { sendJson(res, 409, { error: '批量抓取正在进行中' }); return true; }
    // 登录预检放后台，不再阻塞开跑（抓取内部会复用同一 worker 的登录态）。
    warmJmLogin();
    const loginNote = '';
    if (body.scope === 'failed') { sendJson(res, 200, startFailedRetry(body.ids, loginNote)); return true; }
    if (body.scope === 'all') {
      // 全库重抓只改名 + 更新显示标题，不改任何标签/作者等元数据，所以手动标注作品也一并处理。
      // 有上次中断留下的断点就跳过已处理过的作品（续抓）；没有断点则从全库开始。
      const prog = readAllProgress();
      const attempted = prog ? prog.attempted.map(String) : [];
      const doneIds = new Set(attempted);
      const targets = batchAllTargets(true).filter(c => !doneIds.has(String(c.id)));
      if (!targets.length) {
        if (prog) clearAllProgress();
        sendJson(res, 200, {
          started: false, total: 0, scope: 'all',
          message: prog ? '全库重抓已全部处理完（已清理上次中断的断点记录）' : '没有可重抓的作品（没有禁漫号、失联、失败库里的作品都跳过）'
        });
        return true;
      }
      // 未登录直接开跑会是整批 album_missing 并把作品错误写进断点：先只读检查 Cookie，未登录就停下来等用户登录。
      const login = await checkBatchLogin();
      if (login.checked && !login.ok) {
        sendJson(res, 200, {
          started: false, total: 0, scope: 'all', needLogin: true,
          message: '未检测到禁漫登录态：请先在抓取窗口完成登录（不会关闭、刷新或跳转该窗口），登录成功后再开始全库重抓。'
        });
        return true;
      }
      sendJson(res, 200, { ...startBatch(targets, 'all', { loginNote, attempted }), resumed: attempted.length });
      return true;
    }
    const targets = batchPending();
    if (!targets.length) {
      sendJson(res, 200, { started: false, total: 0, scope: 'pending', message: '没有需要抓取的作品（已抓取过的、以及你自己打过标签的都自动跳过）' });
      return true;
    }
    sendJson(res, 200, startBatch(targets, 'pending', { loginNote })); return true;
  }
  if (p === '/api/failed/retry' && method === 'POST') {
    if (batchFetch.running) { sendJson(res, 409, { error: '批量抓取正在进行中，请稍候' }); return true; }
    warmJmLogin();
    sendJson(res, 200, startFailedRetry(body.ids, '')); return true;
  }
  if (p === '/api/metadata/batch-cancel' && method === 'POST') {
    if (!batchFetch.running) { sendJson(res, 200, { canceled: false, message: '当前没有正在进行的批量抓取' }); return true; }
    batchFetch.cancelRequested = true;
    cancelToken(batchFetch.cancelId); // 立即掐断正在抓的那一部（在途 HTTP / jmcomic 子进程），已抓完的落盘
    sendJson(res, 200, { canceled: true, message: '已取消，正在抓的这一部已中断，已完成的部分已保存' }); return true;
  }
  return null;
}

module.exports = function create() { return { handle, batchStatus, attachDlsiteLink }; };
