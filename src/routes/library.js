/* IceDay 后端路由 · library.js
 * 书库根目录：浏览/选择、预览、添加、刷新扫描。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const { applyFetched, importArchive, parseMetadataAny } = require('../services/import-edit');
const archive = require('../archive');
const { browseFolders, loadScanIndex, scanRoot } = require('../scanner');
const { comicFromEntry, enrich } = require('../metadata');
const { sameWork } = require('../work-identity');
const dupLink = require('../duplicate-review-link');
const { normalizePath, nowISO, sendJson } = require('../util');
const { pickDialog, previewEntry } = require('../services/media');
const { previewRoots } = require('../media-roots');
const store = require('../store');
const pluginManager = require('../plugin-manager');
const { applyWorksMeta } = require('../works-meta');
const { syncAutoBundles, cleanupStaleAutoBundles } = require('../auto-bundles');
const { markUnfetched } = require('../failed');
const { createSession, getSession, cancelSession, releaseSession, runPipeline } = require('../import-pipeline');
const { isCanceled, releaseToken } = require('../cancel'); const pathRef = require('../path-ref');

module.exports = async function handleLibrary(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();


  if (p === '/api/fs/browse' && method === 'POST') {
    return sendJson(res, 200, browseFolders(body.path));
  }

  if ((p === '/api/fs/pick-folder' || p === '/api/fs/pick-file') && method === 'POST') {
    const r = await pickDialog(p === '/api/fs/pick-folder' ? 'folder' : 'file');
    if (r.error) return sendJson(res, 400, { error: r.error });
    return sendJson(res, 200, r);
  }

  if (p === '/api/library/preview' && method === 'POST') {
    const root = normalizePath(body.path);
    // 预览阶段就按签名缓存扫一次；添加阶段直接复用这份结果，不再全量重扫。
    const scanIndex = loadScanIndex(store);
    const known = new Map();
    for (const c of store.comics) {
      if (!c.path || c.lost) continue;
      known.set(String(c.path).replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase(), c);
    }
    const { entries, errors, bundles } = scanRoot(root, {
      scanIndex, known, onIndex: idx => { for (const k of Object.keys(idx)) scanIndex[k] = idx[k]; }
    });
    if (root) previewRoots.add(root.toLowerCase());
    const seen = [];
    const items = entries.map(e => {
      const prev = seen.find(x => sameWork(e, x));
      if (!prev) seen.push({ id: e.id, title: e.title, code: e.code, folderName: e.folderName });
      return previewEntry(e, prev ? { ...prev, inBatch: true } : null);
    });
    const archiveListFull = archive.listArchives(root);
    const archiveList = archiveListFull.map(a => ({ name: a.name, code: a.code, size: a.size }));
    const bundleList = (bundles || []).map(b => ({ title: b.title, folderName: b.folderName, count: b.entryIds.length }));
    const rebindSuggestion = pathRef.suggestRebind(store, root);
    const ctx = createSession(root, { entries, bundles, archives: archiveListFull, scanIndex, errors }, { persist: false });
    return sendJson(res, 200, {
      root, errors, entries: items, archives: archiveList, archiveCount: archiveList.length,
      bundles: bundleList, bundleCount: bundleList.length, conflictCount: items.filter(x => x.conflict).length,
      rebindSuggestion, sessionId: ctx.sessionId
    });
  }

  // 取消导入：只置标志，阶段间/逐本前检查；已写数据与检查点保留，可续跑。
  if (p === '/api/library/import/cancel' && method === 'POST') {
    const ok = cancelSession(body.sessionId);
    return sendJson(res, ok ? 200 : 404, { ok, message: ok ? '已请求取消' : '导入会话不存在' });
  }

  if (p === '/api/library/add' && method === 'POST') {
    const root = normalizePath(body.path);
    // 沿用预览会话里的扫描结果；没有会话时由 discover 阶段补一次扫描。
    const ctx = getSession(body.sessionId) || createSession(root, {});
    ctx.root = root;
    ctx.settings = { ...store.settings };
    // 添加书库抓取资格：在线开关注入 + 抓取插件启用 + 浏览器扩展桥接页已连接（说明用户有抓取需求）。
    // 任一不满足本次就离线入库；刷新流程仍走自己的判定，不受此处影响。
    const fetchPluginOn = pluginManager.isEnabled('JMComic-Tag-Skill') || pluginManager.isEnabled('Ehentai-Tag');
    const bridgeOnline = !!require('../extension-bridge').status().online;
    ctx.bridgeOffline = !!(ctx.settings.onlineMetadata && fetchPluginOn && !bridgeOnline);
    ctx.onlineAllowed = !!(ctx.settings.onlineMetadata && fetchPluginOn && bridgeOnline);
    ctx.html = body.html || '';
    ctx.extractArchives = body.extractArchives !== false;
    const result = await runPipeline(ctx);
    releaseSession(ctx.sessionId);
    return sendJson(res, 200, result);
  }

  /** 刷新书库：重新扫描已添加的根目录，发现新作品并同步已有作品的磁盘派生信息。 */
  if (p === '/api/library/refresh' && method === 'POST') {
    const cancelId = String(body.cancelToken || '');
    const isCanceledNow = () => isCanceled(cancelId);
    let canceled = false;
    // 取消时只落盘已完成的工作，跳过依赖「整轮扫完」的失联检测/自动合集清理，避免把未扫到的误标失联。
    const finishRefresh = () => {
      if (cancelId) releaseToken(cancelId);
      if (changed) store.save();
      result.canceled = canceled;
      return sendJson(res, 200, result);
    };
    const settings = { ...store.settings };
    // 刷新与添加同判定：在线开关 + 禁漫/Ehentai 任一插件启用；一次失控熔断本次剩余联网。
    const onlineAllowed = !!(settings.onlineMetadata
      && (pluginManager.isEnabled('JMComic-Tag-Skill') || pluginManager.isEnabled('Ehentai-Tag')));
    let onlineDisabled = false;
    let blockReason = '';
    const onBlocked = reason => { onlineDisabled = true; blockReason = String(reason || ''); };
    const result = { scanned: 0, added: 0, updated: 0, restored: 0, lost: 0, skipped: 0, unchanged: 0, unfetched: 0, archives: null, errors: [] };
    let changed = false;

    // 把「添加书库」里的压缩包解压流程合并进来：刷新即自动解压新丢进书库的压缩包，
    // 抓到名字就用「作品名_禁漫号」入库，抓不到的归入失败库，原包按用户选择删除。
    const archiveRuns = [];
    for (const f of store.folders) {
      if (canceled || isCanceledNow()) { canceled = true; break; }
      if (f.isDuplicates || f.isFailed) continue;
      if (!store.isFolderEnabled(f)) continue; // 停用的书库不扫描、不解压，作品记录原样保留
      const list = archive.listArchives(f.path);
      for (const a of list) {
        if (canceled || isCanceledNow()) { canceled = true; break; }
        try {
          archiveRuns.push(await importArchive(a, f.path, settings, true, {
            onlineDisabled: !onlineAllowed || onlineDisabled, onlineNotEnabled: !onlineAllowed, onBlocked
          }));
        } catch (e) { archiveRuns.push({ name: a.name, ok: false, status: 'error', reason: e.message || '解压失败' }); }
      }
      if (canceled) break;
    }
    if (canceled) {
      result.archives = archiveRuns.length ? {
        total: archiveRuns.length,
        ok: archiveRuns.filter(a => a.status === 'ok').length,
        failed: archiveRuns.filter(a => a.status === 'failed').length,
        duplicate: archiveRuns.filter(a => a.status === 'duplicate').length,
        nocode: archiveRuns.filter(a => a.status === 'nocode').length,
        error: archiveRuns.filter(a => a.status === 'error').length,
        items: archiveRuns
      } : null;
      return finishRefresh();
    }
    if (archiveRuns.length) {
      result.archives = {
        total: archiveRuns.length,
        ok: archiveRuns.filter(a => a.status === 'ok').length,
        failed: archiveRuns.filter(a => a.status === 'failed').length,
        duplicate: archiveRuns.filter(a => a.status === 'duplicate').length,
        nocode: archiveRuns.filter(a => a.status === 'nocode').length,
        error: archiveRuns.filter(a => a.status === 'error').length,
        items: archiveRuns
      };
      // importArchive 内部已逐条 save；只有真正解压入库/失败的才需要标记，
      // 全是「已有跳过」时不必再写一次整个库。
      if (archiveRuns.some(a => ['ok', 'failed', 'error'].includes(a.status))) changed = true;
    }

    // 预建索引：O(1)/O(命中数) 查找；byFolderName 用于跨书库搬家及时认领。
    const byId = new Map(), lostById = new Map(), byKey = new Map(), byPath = new Map(), byFolderName = new Map();
    const pathKey = p => String(p || '').replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
    const keyOf = c => { const keys = [], t = String(c.title || '').trim().toLowerCase(), code = String(c.code || '').trim().toUpperCase(); if (t) keys.push('T:' + t); if (code) keys.push('C:' + code); return keys; };
    const isAutoBundle = c => !!(c && c.isBundle && c.autoBundleSource);
    const indexComic = c => {
      byId.set(c.id, c);
      if (c.path) byPath.set(pathKey(c.path), c);
      if (c.lost) { lostById.set(c.id, c); return; }
      if (isAutoBundle(c)) return;
      const fk = String(c.folderName || '').trim().toLowerCase();
      if (fk && !c.isBundle) { let fa = byFolderName.get(fk); if (!fa) byFolderName.set(fk, fa = []); if (!fa.includes(c)) fa.push(c); }
      for (const k of keyOf(c)) { let arr = byKey.get(k); if (!arr) byKey.set(k, arr = []); if (!arr.includes(c)) arr.push(c); }
    };
    for (const c of store.comics) indexComic(c);
    const findAllByWork = e => {
      const seen = new Set(), out = [];
      for (const c of (byFolderName.get(String(e.folderName || '').trim().toLowerCase()) || [])) if (!seen.has(c.id)) { seen.add(c.id); out.push(c); }
      for (const k of keyOf(e)) for (const c of (byKey.get(k) || [])) if (!seen.has(c.id) && sameWork(e, c)) { seen.add(c.id); out.push(c); }
      return out;
    };
    const findByWork = e => {
      const seen = new Set();
      for (const k of keyOf(e)) for (const c of (byKey.get(k) || [])) { if (seen.has(c.id)) continue; seen.add(c.id); if (sameWork(e, c)) return c; }
      return null;
    };
    const findLostByWork = e => {
      const direct = lostById.get(e.id);
      if (direct) return direct;
      for (const c of store.comics) if (c.lost && sameWork(e, c)) return c; // 失联数量通常很小
      return null;
    };

    const successRoots = []; // 本次成功扫描的库根（小写），失联检测只针对这些库
    const seenIds = new Set(); // 本次磁盘上实际见到的作品 id
    const seenEntries = []; // 本次所有 entry，用于 id 变化时按名称/禁漫号兜底，避免误判失联
    const scannedBundles = []; // 本次扫描到的「大文件夹套小文件夹」合集容器
    // 增量扫描：签名索引 + 按路径定位已有记录，命中时复用页数/封面/章节，不再逐页读目录。
    const scanIndex = loadScanIndex(store);
    const knownByPath = new Map();
    for (const c of store.comics) if (c.path) knownByPath.set(pathKey(c.path), c);
    let indexChanged = false;

    for (const f of store.folders) {
      if (canceled || isCanceledNow()) { canceled = true; break; }
      if (f.isDuplicates || f.isFailed) continue; // 检视库/失败库由自身逻辑管理，不参与普通书库刷新
      if (!store.isFolderEnabled(f)) continue; // 停用的书库不扫描：既不新增作品，也不把里面的作品误标失联
      const root = f.path;
      const rootKey = pathKey(root) + '/';
      const { entries, errors, bundles } = scanRoot(root, {
        scanIndex,
        known: knownByPath,
        onIndex: fresh => {
          // 只替换本库名下的签名，避免一个库扫完把其他库的缓存冲掉。
          for (const k of Object.keys(scanIndex)) if (k.startsWith(rootKey) && !(k in fresh)) { delete scanIndex[k]; indexChanged = true; }
          for (const [k, v] of Object.entries(fresh)) {
            if (!scanIndex[k] || scanIndex[k].stamp !== v.stamp) indexChanged = true;
            scanIndex[k] = v;
          }
        }
      });
      if (errors.length) { result.errors.push(...errors); continue; } // 整库失败：跳过该库，避免误判整库失联
      successRoots.push(root.toLowerCase());
      if (bundles && bundles.length) scannedBundles.push(...bundles);
      const addedEntries = []; // 同一批扫描里的重复作品只收一部
      for (const e of entries) {
        // 每 20 部让出事件循环，确保 /api/cancel 能被处理；取消立即停，不继续扫剩余作品
        if (result.scanned % 20 === 0) {
          if (isCanceledNow()) { canceled = true; break; }
          await new Promise(r => setImmediate(r));
          if (isCanceledNow()) { canceled = true; break; }
        }
        result.scanned++;
        seenIds.add(e.id);
        seenEntries.push(e);
        if (addedEntries.some(x => sameWork(e, x))) { result.skipped++; continue; }

        // 直接用对象引用改字段，循环结束统一落盘；不再逐条 upsert（每条都会全量写 3.1MB）。
        // 先按 id 认；id 对不上但路径一模一样（文件夹改过名）也认这条，绝不新建第二条。
        const byIdHit = byId.get(e.id) || byPath.get(pathKey(e.path));
        if (byIdHit) {
          // 磁盘上真有这个文件夹了，但记录还是失联态（同名同路径回来）：就地恢复，
          // 保留评分、书评、收藏、进度，不要把这条当成「新扫到的作品」另开一条。
          const wasLost = !!byIdHit.lost;
          if (wasLost) {
            delete byIdHit.lost; delete byIdHit.lostAt;
            delete byIdHit.recycledPath; delete byIdHit.recycledAt;
            lostById.delete(byIdHit.id);
            result.restored++; changed = true;
          }
          const disk = { path: e.path, folderPath: e.path, folderName: e.folderName, cover: e.cover, pageCount: e.pageCount, chapters: e.chapters, folderRoot: root };
          // 标题/禁漫号以文件夹名为准重新解析（用户手工或在线抓取改过的保留）。
          // 关键防护：纯数字文件夹名（如 1028965）只是禁漫号，不是作品名；
          // 已抓过、有真实作品名的记录不能被它打回「数字标题 + 空标签」的空壳。
          if (!byIdHit.metaSource || byIdHit.metaSource === 'local') {
            const numericFolder = /^\d{3,10}$/.test(String(e.folderName || '').trim());
            const hasRealTitle = !!byIdHit.title && !/^\d+$/.test(String(byIdHit.title).trim());
            if (!numericFolder || !hasRealTitle) {
              disk.title = e.title;
              disk.altTitle = e.altTitle || '';
              disk.code = e.code || '';
            }
          }
          // 双语副标题：主标题与本次解析一致的在线记录补上日文副标题；手工标题不动。
          if (byIdHit.metaSource && byIdHit.metaSource !== 'local' && byIdHit.metaSource !== 'manual'
            && e.altTitle && !byIdHit.altTitle && String(byIdHit.title || '').trim() === String(e.title || '').trim()) {
            disk.altTitle = e.altTitle;
          }
          if (Object.keys(disk).some(k => JSON.stringify(byIdHit[k]) !== JSON.stringify(disk[k]))) {
            Object.assign(byIdHit, disk); indexComic(byIdHit); result.updated++; changed = true;
          } else if (!wasLost) result.unchanged++;
          continue;
        }

        // 文件夹重新出现：恢复失联记录（同名/同号也认），保留评分、书评、收藏、进度
        const lost = findLostByWork(e);
        if (lost) {
          const fresh = comicFromEntry(e);
          Object.assign(lost, {
            path: fresh.path, folderPath: fresh.path, folderName: fresh.folderName,
            cover: fresh.cover, pageCount: fresh.pageCount, chapters: fresh.chapters, folderRoot: root,
            altTitle: fresh.altTitle || lost.altTitle || ''
          });
          delete lost.lost; delete lost.recycledPath; delete lost.recycledAt; delete lost.lostAt;
          lostById.delete(lost.id); indexComic(lost);
          addedEntries.push(e); result.restored++; changed = true;
          continue;
        }

        // 跨书库搬家及时认领：旧路径已从磁盘消失、新路径落在当前书库 → 原地更新归属与路径，保留全部数据
        const moved = pathRef.tryAdoptMovedWork(store, e, root, findAllByWork(e));
        if (moved) {
          seenIds.add(moved.id); indexComic(moved); addedEntries.push(e);
          result.updated++; result.relocated = (result.relocated || 0) + 1; changed = true;
          continue;
        }
        // 不同路径但名称/禁漫号相同且旧目录仍在：视为重复，不覆盖已有记录
        if (findByWork(e)) { result.skipped++; continue; }

        const comic = comicFromEntry(e);
        if (onlineAllowed && !onlineDisabled) {
          const beforePath = comic.path;
          try {
            await enrich(comic, { settings, onBlocked, deferSave: true, cancelToken: cancelId });
          } catch (e) {
            if (e && e.canceled) { canceled = true; break; } // 正在抓的这一部立刻中断，不入库、不标失败
            throw e;
          }
          // 禁漫抓取成功会把目录改名为「作品名_禁漫号」：同步扫描条目，后续重复/失联检测与返回值都用新路径。
          if (comic.path && comic.path !== beforePath) {
            e.path = comic.path; e.folderPath = comic.path;
            if (comic.folderName) e.folderName = comic.folderName;
            if (comic.cover) e.cover = comic.cover;
            if (Number.isFinite(comic.pageCount)) e.pageCount = comic.pageCount;
            if (Array.isArray(comic.chapters)) e.chapters = comic.chapters;
          }
        }
        store.stripIgnoredFrom(comic);
        const unfetchedReason = markUnfetched(comic, { onlineAllowed, onlineDisabled });
        if (unfetchedReason) result.unfetched++;
        comic.folderRoot = root;
        store.comics.push(comic); indexComic(comic);
        addedEntries.push(e); result.added++; changed = true;
      }
      if (canceled) break;
    }
    if (canceled) return finishRefresh();

    // 自动合集：大文件夹下多个含图小文件夹，各自作为作品，大文件夹名做合集名。
    // 必须在失联检测前执行：旧版把大文件夹当单部作品的记录会原地迁成合集，避免被误标失联。
    const autoBundles = syncAutoBundles(store, scannedBundles);
    if (autoBundles.changed) changed = true;
    const staleAuto = cleanupStaleAutoBundles(store, successRoots, scannedBundles.map(b => b.key));
    if (staleAuto.changed) changed = true;
    result.autoBundles = {
      created: autoBundles.created, updated: autoBundles.updated, migrated: autoBundles.migrated,
      skipped: autoBundles.skipped, dissolved: staleAuto.dissolved, names: autoBundles.names
    };

    // 失联检测：本次成功扫描的书库里，库中有记录但磁盘没见到的作品 → 标记失联（保留数据，隐藏，回来可自动恢复）。
    for (const c of store.comics) {
      if (c.isBundle || c.lost || c.inDuplicates) continue;
      const fr = String(c.folderRoot || '').toLowerCase();
      if (!fr || !successRoots.includes(fr)) continue; // 不属于本次成功扫描的库，跳过
      if (seenIds.has(c.id)) continue;
      // id 因文件夹改名/移动而变化时，按名称或禁漫号兜底认领，避免真身被误标失联
      if (seenEntries.some(e => sameWork(e, c))) continue;
      c.lost = true; c.lostAt = nowISO(); result.lost++; changed = true;
      // 失败件目录已不存在：标失联时一并清掉失败标记，避免失败库/徽标继续挂着空壳。
      if (c.inFailed) {
        delete c.inFailed; delete c.failedReason; delete c.failedAt;
        delete c.failedOriginalPath; delete c.failedOriginalRoot;
      }
    }

    // 刷新时一并自愈检视库：修裂图封面、把失去正主的孤儿转正、清理已消失的失联记录。
    try {
      const heal = await dupLink.healDuplicates();
      result.healedCovers = heal.repairedCovers;
      result.promoted = heal.promoted;
      result.droppedLost = heal.droppedLost;
      if (heal.repairedCovers || heal.promoted || heal.droppedLost) changed = true;
    } catch (e) { result.errors.push('检视库自愈失败：' + e.message); }

    // 新扫进来的作品可能自带无效标签（老记录没有旧版逐部排除登记），统一清一次。
    const purged = store.purgeIgnoredAll();
    if (purged.removed) { changed = true; result.purged = purged.removed; }
    if (indexChanged) changed = true;
    if (onlineDisabled) { result.onlineDisabled = true; result.blockReason = blockReason; }
    result.cached = result.unchanged; // 命中签名缓存、跳过逐页读取的作品数
    if (result.unfetched) { try { require('../failed').writeFailureList(); } catch (_) {} }
    if (cancelId) releaseToken(cancelId);
    if (changed) store.save(); // 整批只写一次盘
    // 刷新扫描出新作品（或首次放入作品数据包）后，再按 data/works-meta.json 与书库里发现的作品数据文件补一次元数据与合集。
    // 只读启用中的普通书库根（检视库/失败库/停用书库不参与）；作品数据文件可放书库根目录或「作品数据」子目录。
    const metaRoots = store.folders
      .filter(f => !f.isDuplicates && !f.isFailed && store.isFolderEnabled(f))
      .map(f => f.path);
    result.worksMeta = applyWorksMeta(store, { roots: metaRoots });
    if (result.worksMeta && result.worksMeta.rescued) {
      try { require('../failed').writeFailureList(); } catch (_) {}
    }
    // 封面统一走 /thumb 按需生成（列表分页已对当前页优先生成），
    // 不再因刷新就把全库 2500+ 部排进高优队列，避免刷完仍持续吃磁盘 I/O 造成卡顿。
    return sendJson(res, 200, result);
  }
  return false;
};
