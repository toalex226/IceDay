'use strict';

/* 添加书库的独立阶段（管道-过滤器）。
 * 每个阶段只接收 ctx、只写 ctx；失败由管道捕获到 stageErrors，不中断后续阶段。 */
const { applyFetched, importArchive, parseMetadataAny } = require('./services/import-edit');
const archive = require('./archive');
const { comicFromEntry, enrich } = require('./metadata');
const { loadScanIndex, scanRoot } = require('./scanner');
const { normalizePath } = require('./util');
const { previewEntry } = require('./services/media');
const { sameWork } = require('./work-identity');
const store = require('./store');
const { writeFailureList } = require('./failed');
const { applyWorksMeta, buildWorkMetaLookup, applyWorkMetaItem } = require('./works-meta');
const { syncAutoBundles } = require('./auto-bundles');
const { markUnfetched } = require('./failed');
const checkpoint = require('./import-checkpoint'); const pathRef = require('./path-ref');

const stage = (name, run) => ({ name, run });

function syncEntryAfterRename(e, comic) {
  if (!e || !comic || !comic.path) return;
  e.path = comic.path; e.folderPath = comic.path;
  if (comic.folderName) e.folderName = comic.folderName;
  if (comic.cover) e.cover = comic.cover;
  if (Number.isFinite(comic.pageCount)) e.pageCount = comic.pageCount;
  if (Array.isArray(comic.chapters)) e.chapters = comic.chapters;
}

function knownMap() {
  const map = new Map();
  for (const c of store.comics) {
    if (!c.path || c.lost) continue;
    map.set(String(c.path).replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase(), c);
  }
  return map;
}

/** discover：预览已扫过则直接用缓存；否则补一次扫描（只扫一次全量）。 */
async function discoverStage(ctx) {
  const root = normalizePath(ctx.root);
  if (!ctx.entries) {
    const scanIndex = ctx.scanIndex || loadScanIndex(store);
    const scanned = scanRoot(root, {
      scanIndex,
      known: ctx.known || knownMap(),
      onIndex: idx => { for (const k of Object.keys(idx)) scanIndex[k] = idx[k]; }
    });
    ctx.entries = scanned.entries || [];
    ctx.bundles = scanned.bundles || [];
    ctx.previewErrors = scanned.errors || [];
    ctx.scanIndex = scanIndex;
  }
  if (!ctx.archives && ctx.extractArchives) ctx.archives = archive.listArchives(root);
  if (!ctx.archives) ctx.archives = [];
  ctx.result.discovered = { entries: ctx.entries.length, bundles: ctx.bundles.length, archives: ctx.archives.length, scanReused: !!ctx.scanReused };
}

async function validateStage(ctx) {
  if (ctx.previewErrors.length && !ctx.entries.length) {
    ctx.warnings.push(...ctx.previewErrors);
    ctx.result.empty = true;
  }
  if (!ctx.root) ctx.warnings.push('书库路径为空');
}

/** archive：逐包解压；失败只记录；联网熔断后不再抓取。 */
async function archiveStage(ctx) {
  const results = [];
  for (const a of ctx.archives) {
    if (ctx.cancelRequested) break;
    if (ctx.processedDirs.includes(a.path)) continue; // 断点续跑：已处理过的压缩包跳过
    try {
      // 添加流程的抓取资格由 add 路由判定（在线开关 + 抓取插件 + 扩展桥接连接）；任一不满足即离线导入。
      const onlineDisabled = !ctx.onlineAllowed || ctx.onlineDisabled;
      const r = await importArchive(a, ctx.root, ctx.settings, true, {
        deferred: true,
        onlineDisabled,
        onlineNotEnabled: !ctx.onlineAllowed,
        skipReason: ctx.bridgeOffline ? '抓取扩展未连接，跳过自动抓取' : '',
        onBlocked: ctx.onBlocked
      });
      results.push(r);
      if (r.archiveToDelete) ctx.pendingArchiveDeletes.push(r.archiveToDelete);
      if (r.status === 'failed') ctx.failedItems.push({ name: r.name, reason: r.reason });
      ctx.processedDirs.push(a.path);
    } catch (e) {
      results.push({ name: a.name, status: 'error', reason: (e && e.message) || String(e) });
    }
    checkpoint.save(ctx);
  }
  ctx.archiveResults = results;
  const arc = {
    total: results.length,
    ok: results.filter(a => a.status === 'ok').length,
    failed: results.filter(a => a.status === 'failed').length,
    error: results.filter(a => a.status === 'error').length,
    duplicate: results.filter(a => a.status === 'duplicate').length,
    nocode: results.filter(a => a.status === 'nocode').length,
    items: results
  };
  ctx.archivesSummary = arc;
  ctx.result.archives = arc;
}

/** transform：构造作品草稿、可选联网抓取、清无效标签；不写磁盘。 */
async function transformStage(ctx) {
  const drafts = [], added = [], skipped = [];
  const seen = [];
  // 先读本地作品数据（data/works-meta.json + 本次书库根）：命中且有数据的作品只入书架，不联网抓取。
  const worksMeta = buildWorkMetaLookup(ctx.entries || [], { roots: ctx.root ? [ctx.root] : [] });
  let unfetched = 0;
  for (const e of ctx.entries) {
    if (ctx.cancelRequested) break;
    if (ctx.processedDirs.includes(e.path)) continue; // 断点续跑：已处理过的目录跳过
    try {
      if (store.comics.some(c => c.archiveImported && c.path === e.path)) { ctx.processedDirs.push(e.path); continue; }
      const batchHit = seen.find(x => sameWork(e, x));
      const batchConflict = batchHit ? { id: '', title: batchHit.title, folderName: batchHit.folderName } : null;
      const lost = store.comics.find(c => c.lost && (c.id === e.id || sameWork(e, c)));
      if (lost) {
        const fresh = comicFromEntry(e);
        Object.assign(lost, {
          path: fresh.path, folderPath: fresh.path, folderName: fresh.folderName,
          cover: fresh.cover, pageCount: fresh.pageCount, chapters: fresh.chapters, folderRoot: ctx.root
        });
        delete lost.lost; delete lost.recycledPath; delete lost.recycledAt;
        seen.push(e); added.push(previewEntry(e)); ctx.processedDirs.push(e.path);
        continue;
      }
      // 跨书库搬家认领：旧路径已从磁盘消失时原地更新归属与路径，不跳过为重复
      if (!batchConflict) {
        const fk = String(e.folderName || '').trim().toLowerCase();
        const cands = store.comics.filter(c => !c.lost && !c.isBundle && ((fk && String(c.folderName || '').trim().toLowerCase() === fk) || sameWork(e, c)));
        if (pathRef.tryAdoptMovedWork(store, e, ctx.root, cands)) {
          seen.push(e); added.push(previewEntry(e)); ctx.processedDirs.push(e.path); continue;
        }
      }
      // 重复件一律跳过、留给导入后的检视库清单处理，不覆盖已有正主。
      const existing = batchConflict || store.comics.find(c => !c.lost && (c.id === e.id || sameWork(e, c)));
      if (existing) { skipped.push(previewEntry(e, batchConflict || existing)); ctx.processedDirs.push(e.path); continue; }

      const comic = comicFromEntry(e);
      if (ctx.html) {
        const meta = parseMetadataAny(ctx.html, comic.code);
        if (meta) {
          applyFetched(comic, meta, 'html', { replaceLists: true });
          if (meta.publishDate) comic.publishDate = meta.publishDate;
        }
      }
      // 作品数据优先：命中条目的字段按既有合并规则写入，有数据的作品不再联网抓取（也不改文件夹名）。
      let localMeta = false;
      for (const item of worksMeta.itemsFor(e)) {
        if (!worksMeta.hasData(item)) continue;
        applyWorkMetaItem(store, comic, item);
        localMeta = true;
      }
      // 默认插件未加载或本次已熔断时完全离线；一次失控后不再对任何作品重试。
      // 只有在线开关打开、抓取插件启用且扩展桥接已连接的添加流程才抓取；其余离线入库。
      if (!localMeta && ctx.onlineAllowed && !ctx.onlineDisabled) {
        const beforePath = comic.path;
        await enrich(comic, { settings: ctx.settings, onBlocked: ctx.onBlocked, deferSave: true });
        if (comic.path && comic.path !== beforePath) syncEntryAfterRename(e, comic);
      }
      store.stripIgnoredFrom(comic);
      // 没有禁漫号、没开在线抓取、联网熔断或抓取无结果 → 没有经过抓取的空壳不能当正常作品入库，
      // 打上失败标记归入「抓取失败库」（文件仍在原书库）。
      const unfetchedReason = markUnfetched(comic, {
        onlineAllowed: ctx.onlineAllowed,
        onlineDisabled: ctx.onlineDisabled,
        bridgeOffline: !!ctx.bridgeOffline
      });
      if (unfetchedReason) {
        unfetched++;
        ctx.failedItems.push({ name: comic.title || comic.folderName || comic.path, reason: unfetchedReason });
      }
      comic.folderRoot = ctx.root;
      drafts.push(comic);
      seen.push(e); added.push(previewEntry(e)); ctx.processedDirs.push(e.path);
    } catch (err) {
      ctx.failedItems.push({ name: e.folderName || e.path, reason: (err && err.message) || String(err) });
      ctx.processedDirs.push(e.path);
    }
    checkpoint.save(ctx);
  }
  ctx.comics = drafts; ctx.added = added; ctx.skipped = skipped;
  ctx.result.added = added.length; ctx.result.skipped = skipped.length; ctx.result.unfetched = unfetched;
}

/** persist：批量改内存，不写盘（写放大抑制）。 */
async function persistStage(ctx) {
  for (const comic of ctx.comics) {
    if (ctx.cancelRequested) break;
    store.upsertComic(comic, { deferred: true });
  }
  if (ctx.root && !store.folders.some(f => f.path.toLowerCase() === ctx.root.toLowerCase())) {
    store.addFolder(ctx.root, { deferred: true });
  }
}

/** finalize：整批一次落盘，再删除已入库压缩包、写失败名单、清检查点。 */
async function finalizeStage(ctx) {
  const purged = store.purgeIgnoredAll();
  const autoBundles = syncAutoBundles(store, ctx.bundles || []);
  // 作品数据：固定 data/works-meta.json + 启用中的书库根（含本次新添加的根）里发现的作品数据文件。
  // persist 阶段已把 ctx.root 加入 store.folders；这里再兜底并入一次，防止取消/断点导致根未登记。
  const metaRoots = store.folders
    .filter(f => !f.isDuplicates && !f.isFailed && store.isFolderEnabled(f))
    .map(f => f.path);
  if (ctx.root && !metaRoots.some(r => String(r || '').toLowerCase() === String(ctx.root).toLowerCase())) metaRoots.push(ctx.root);
  const worksMeta = applyWorksMeta(store, { deferred: true, roots: metaRoots });
  const saved = store.save();
  if (!saved) ctx.warnings.push('书库写入失败，最新数据保留在临时文件，下次启动会恢复');
  if (ctx.failedItems.length || worksMeta.rescued) writeFailureList();
  for (const archivePath of ctx.pendingArchiveDeletes) {
    try { require('fs').unlinkSync(archivePath); } catch (e) { if (e.code !== 'ENOENT') ctx.warnings.push('删除原压缩包失败：' + e.message); }
  }
  if (ctx.cancelRequested) checkpoint.save(ctx); // 取消保留检查点供续跑；正常完成才清除
  else checkpoint.clear(ctx.root);
  ctx.result.purged = purged.removed; ctx.result.autoBundles = autoBundles; ctx.result.worksMeta = worksMeta;
  ctx.result.saved = saved; ctx.result.root = ctx.root; ctx.result.conflicts = ctx.skipped; ctx.result.entries = ctx.added;
}

function list() {
  return [
    stage('discover', discoverStage),
    stage('validate', validateStage),
    stage('archive', archiveStage),
    stage('transform', transformStage),
    stage('persist', persistStage),
    stage('finalize', finalizeStage)
  ];
}

module.exports = { list, discoverStage, validateStage, archiveStage, transformStage, persistStage, finalizeStage };
