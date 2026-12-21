/* IceDay 后端路由 · library.js
 * 书库根目录：浏览/选择、预览、添加、刷新扫描。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const {
  applyFetched,
  archive,
  browseFolders,
  comicFromEntry,
  enrich,
  healDuplicates,
  importArchive,
  loadScanIndex,
  normalizePath,
  nowISO,
  parseMetadataAny,
  pickDialog,
  previewEntry,
  previewRoots,
  sameWork,
  scanRoot,
  sendJson,
  store
} = require('../api-shared');
const { applyWorksMeta } = require('../works-meta');
const { syncAutoBundles, cleanupStaleAutoBundles } = require('../auto-bundles');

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
    const { entries, errors, bundles } = scanRoot(root);
    if (root) previewRoots.add(root.toLowerCase());
    const seen = [];
    const items = entries.map(e => {
      const prev = seen.find(x => sameWork(e, x));
      if (!prev) seen.push({ id: e.id, title: e.title, code: e.code, folderName: e.folderName });
      return previewEntry(e, prev ? { ...prev, inBatch: true } : null);
    });
    const archiveList = archive.listArchives(root).map(a => ({ name: a.name, code: a.code, size: a.size }));
    const bundleList = (bundles || []).map(b => ({ title: b.title, folderName: b.folderName, count: b.entryIds.length }));
    return sendJson(res, 200, {
      root, errors, entries: items, archives: archiveList,
      archiveCount: archiveList.length,
      bundles: bundleList,
      bundleCount: bundleList.length,
      conflictCount: items.filter(x => x.conflict).length
    });
  }

  if (p === '/api/library/add' && method === 'POST') {
    const root = normalizePath(body.path);
    const skipDuplicates = body.skipDuplicates !== false;
    const settings = { ...store.settings, onlineMetadata: !!body.onlineMetadata || store.settings.onlineMetadata };

    // 新增步骤：书库里若有禁漫号压缩包，先解压 → 抓取 → 按作品名重命名 → 入库。
    // 该流程全自动，不弹确认（用户已确认）；抓不到的先解压并归入失败库。
    let archives = [];
    if (body.extractArchives !== false) {
      const list = archive.listArchives(root);
      for (const a of list) archives.push(await importArchive(a, root, settings, skipDuplicates));
    }

    // 压缩包解压后文件夹已落盘，重新扫描一次即可把它们当作普通作品处理；
    // importArchive 里已入库并打了 archiveImported 标记，这里只补尚未收录的其他文件夹。
    const { entries, errors, bundles } = scanRoot(root);
    if (errors.length && !entries.length) return sendJson(res, 400, { error: errors.join('; ') });
    const added = [], skipped = [];
    const addedEntries = [];
    for (const e of entries) {
      // 已由压缩包流程入库的文件夹：绝不重复抓取，否则会把抓好的作品名/标签冲掉。
      if (store.comics.some(c => c.archiveImported && c.path === e.path)) continue;
      const batchHit = addedEntries.find(x => sameWork(e, x));
      const batchConflict = batchHit ? { id: '', title: batchHit.title, folderName: batchHit.folderName } : null;
      // 从回收站还原的文件夹：恢复原来的失联记录，保留评分/书评等数据
      const lost = store.comics.find(c => c.lost && (c.id === e.id || sameWork(e, c)));
      if (lost) {
        const fresh = comicFromEntry(e);
        Object.assign(lost, {
          path: fresh.path, folderPath: fresh.path, folderName: fresh.folderName,
          cover: fresh.cover, pageCount: fresh.pageCount, chapters: fresh.chapters, folderRoot: root
        });
        delete lost.lost; delete lost.recycledPath; delete lost.recycledAt;
        store.save();
        addedEntries.push(e);
        added.push(previewEntry(e));
        continue;
      }
      const existing = batchConflict || store.comics.find(c => !c.lost && (c.id === e.id || sameWork(e, c)));
      if (existing) {
        if (skipDuplicates || !body.overwrite) { skipped.push(previewEntry(e, batchConflict)); continue; }
      }
      let comic = comicFromEntry(e);
      if (body.html) {
        const meta = parseMetadataAny(body.html, comic.code);
        applyFetched(comic, meta, 'html', { replaceLists: true });
        if (meta.publishDate) comic.publishDate = meta.publishDate;
      }
      await enrich(comic, { settings });
      store.stripIgnoredFrom(comic);
      comic.folderRoot = root;
      const item = previewEntry(e);
      store.upsertComic(comic);
      addedEntries.push(e);
      added.push(item);
    }
    store.addFolder(root);
    const arc = { total: archives.length, ok: archives.filter(a => a.status === 'ok').length,
      failed: archives.filter(a => a.status === 'failed').length,
      error: archives.filter(a => a.status === 'error').length,
      duplicate: archives.filter(a => a.status === 'duplicate').length,
      nocode: archives.filter(a => a.status === 'nocode').length, items: archives };
    // 新入库的作品立刻按无效标签库清一次（黑名单对新增内容同样生效）。
    const purged = store.purgeIgnoredAll();
    if (purged.removed) store.save();
    // 大文件夹 + 多个含图小文件夹：自动把大文件夹建/更新为合集，小文件夹作为成员作品。
    const autoBundles = syncAutoBundles(store, bundles);
    if (autoBundles.changed) store.save();
    // 新入库/恢复的作品立刻按作品数据包（data/works-meta.json）补一次元数据：
    // 对方解压数据包后再添加书库，这次扫描完就自动填好标签，无需重启。
    const worksMeta = applyWorksMeta(store);
    return sendJson(res, 200, { added: added.length + arc.ok + arc.failed, skipped: skipped.length + arc.duplicate,
      entries: added, conflicts: skipped, root, archives: arc, purged: purged.removed, worksMeta, autoBundles });
  }

  /** 刷新书库：重新扫描已添加的根目录，发现新作品并同步已有作品的磁盘派生信息。 */
  if (p === '/api/library/refresh' && method === 'POST') {
    const settings = { ...store.settings };
    const result = { scanned: 0, added: 0, updated: 0, restored: 0, lost: 0, skipped: 0, unchanged: 0, archives: null, errors: [] };
    let changed = false;

    // 把「添加书库」里的压缩包解压流程合并进来：刷新即自动解压新丢进书库的压缩包，
    // 抓到名字就用「作品名_禁漫号」入库，抓不到的归入失败库，原包按用户选择删除。
    const archiveRuns = [];
    for (const f of store.folders) {
      if (f.isDuplicates || f.isFailed) continue;
      if (!store.isFolderEnabled(f)) continue; // 停用的书库不扫描、不解压，作品记录原样保留
      const list = archive.listArchives(f.path);
      for (const a of list) {
        try { archiveRuns.push(await importArchive(a, f.path, settings, true)); }
        catch (e) { archiveRuns.push({ name: a.name, ok: false, status: 'error', reason: e.message || '解压失败' }); }
      }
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

    // 预建索引：把"每部作品遍历全库"降为 O(1)/O(命中数) 查找，这是刷新卡顿的主因。
    const byId = new Map(), lostById = new Map(), byKey = new Map();
    // 路径索引：文件夹改过名时记录 id 仍由旧名派生，只按 id 会认不出「这其实还是同一份文件」，
    // 于是又新建一条记录，库里就出现两条指向同一文件夹的作品。
    const byPath = new Map();
    const pathKey = p => String(p || '').replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
    const keyOf = c => {
      const keys = [];
      const t = String(c.title || '').trim().toLowerCase();
      const code = String(c.code || '').trim().toUpperCase();
      if (t) keys.push('T:' + t);
      if (code) keys.push('C:' + code);
      return keys;
    };
    const indexComic = c => {
      byId.set(c.id, c);
      if (c.path) byPath.set(pathKey(c.path), c);
      if (c.lost) { lostById.set(c.id, c); return; }
      for (const k of keyOf(c)) {
        let arr = byKey.get(k);
        if (!arr) byKey.set(k, arr = []);
        if (!arr.includes(c)) arr.push(c);
      }
    };
    for (const c of store.comics) indexComic(c);
    // 按"名称或禁漫号"找非失联作品（与 sameWork 语义一致，只查索引命中的少数候选）。
    const findByWork = e => {
      const seen = new Set();
      for (const k of keyOf(e)) for (const c of (byKey.get(k) || [])) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        if (sameWork(e, c)) return c;
      }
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
            const numericFolder = /^\d{4,9}$/.test(String(e.folderName || '').trim());
            const hasRealTitle = !!byIdHit.title && !/^\d+$/.test(String(byIdHit.title).trim());
            if (!numericFolder || !hasRealTitle) {
              disk.title = e.title;
              disk.code = e.code || '';
            }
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
            cover: fresh.cover, pageCount: fresh.pageCount, chapters: fresh.chapters, folderRoot: root
          });
          delete lost.lost; delete lost.recycledPath; delete lost.recycledAt; delete lost.lostAt;
          lostById.delete(lost.id); indexComic(lost);
          addedEntries.push(e); result.restored++; changed = true;
          continue;
        }

        // 不同路径但名称/禁漫号相同：按现有规则视为重复，不覆盖已有记录
        if (findByWork(e)) { result.skipped++; continue; }

        const comic = comicFromEntry(e);
        await enrich(comic, { settings });
        store.stripIgnoredFrom(comic);
        comic.folderRoot = root;
        store.comics.push(comic); indexComic(comic);
        addedEntries.push(e); result.added++; changed = true;
      }
    }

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
      if (c.isBundle || c.lost || c.inDuplicates || c.inFailed) continue;
      const fr = String(c.folderRoot || '').toLowerCase();
      if (!fr || !successRoots.includes(fr)) continue; // 不属于本次成功扫描的库，跳过
      if (seenIds.has(c.id)) continue;
      // id 因文件夹改名/移动而变化时，按名称或禁漫号兜底认领，避免真身被误标失联
      if (seenEntries.some(e => sameWork(e, c))) continue;
      c.lost = true; c.lostAt = nowISO(); result.lost++; changed = true;
    }

    // 刷新时一并自愈检视库：修裂图封面、把失去正主的孤儿转正、清理已消失的失联记录。
    try {
      const heal = healDuplicates();
      result.healedCovers = heal.repairedCovers;
      result.promoted = heal.promoted;
      result.droppedLost = heal.droppedLost;
      if (heal.repairedCovers || heal.promoted || heal.droppedLost) changed = true;
    } catch (e) { result.errors.push('检视库自愈失败：' + e.message); }

    // 新扫进来的作品可能自带无效标签（老记录没有旧版逐部排除登记），统一清一次。
    const purged = store.purgeIgnoredAll();
    if (purged.removed) { changed = true; result.purged = purged.removed; }
    if (indexChanged) changed = true;
    result.cached = result.unchanged; // 命中签名缓存、跳过逐页读取的作品数
    if (changed) store.save(); // 整批只写一次盘
    // 刷新扫描出新作品（或首次放入作品数据包）后，再按 data/works-meta.json 补一次元数据与合集。
    result.worksMeta = applyWorksMeta(store);
    // 封面统一走 /thumb 按需生成（列表分页已对当前页优先生成），
    // 不再因刷新就把全库 2500+ 部排进高优队列，避免刷完仍持续吃磁盘 I/O 造成卡顿。
    return sendJson(res, 200, result);
  }
  return false;
};
