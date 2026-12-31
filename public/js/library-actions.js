/* IceDay 前端 · library-actions.js
 * 书库动作（删除/回收站域）：删除决策弹窗、取消收藏与移入回收站、详情页移动收藏夹。
 * 导入域见 actions-import.js，合集域见 actions-bundle.js；旧全局函数名保持不变。
 */
'use strict';

/* ---------------- 删除 / 取消收藏 / 回收站 ---------------- */
const RECYCLE_HINT = '如果不希望删除的本子占据本地内存，请到左栏「回收站」清空；也可以在那里一键还原作品。';
function knownComic(id) {
  const pools = [state.comics, state.detail?.id === id ? [state.detail] : [],
    ...Object.values(state.home || {}).filter(Array.isArray), state.profile?.favorites || []];
  for (const p of pools) { const c = p.find(x => x.id === id); if (c) return c; }
  return null;
}
function namesOf(ids) {
  return ids.slice(0, 3).map(id => `「${esc(knownComic(id)?.title || id)}」`).join('、') + (ids.length > 3 ? ` 等 ${ids.length} 部` : '');
}
/** 统一决策弹窗：返回 'unfavorite' | 'recycle' | null */
function askRemove(ids) {
  return new Promise(resolve => {
    const isLost = id => { const c = knownComic(id); return !!(c && c.lost && !c.recycledPath && !c.inRecycle); };
    const isBundle = id => !!knownComic(id)?.isBundle;
    // 合集单列：删除合集 = 连同其中全部成员一起移入回收站，不走「仅取消收藏」/失联分类
    const bundles = ids.filter(isBundle);
    const rest = ids.filter(id => !isBundle(id));
    const favs = rest.filter(id => !isLost(id) && knownComic(id)?.favorite);
    const others = rest.filter(id => !isLost(id) && !knownComic(id)?.favorite);
    const lost = rest.filter(isLost);
    const bundleMembers = bundles.reduce((n, id) => n + (knownComic(id)?.bundleCount || 0), 0);
    let body = `<div class="rm-list">`;
    if (bundles.length) body += `<div><b>合集 ${bundles.length} 个</b>：${namesOf(bundles)}<br><span class="hint" style="margin:0">删除会连同合集里的全部 <b>${bundleMembers}</b> 部成员作品一起移入回收站，合集记录一并移除；之后可在回收站把成员逐部还原（合集壳不会重建）</span></div>`;
    if (favs.length) body += `<div><b>收藏作品 ${favs.length} 部</b>：${namesOf(favs)}<br><span class="hint" style="margin:0">可选「仅取消收藏」，本地文件夹与全部数据不变</span></div>`;
    if (others.length) body += `<div><b>其他作品 ${others.length} 部</b>：${namesOf(others)}<br><span class="hint" style="margin:0">一律移入回收站，保留书评与阅读进度，在回收站里仍可打开阅读</span></div>`;
    if (lost.length) body += `<div><b>失联作品 ${lost.length} 部</b>：${namesOf(lost)}<br><span class="hint" style="margin:0">本地文件夹已不存在（书库缺失），将直接移除记录，不进回收站</span></div>`;
    body += `</div><div class="hint">移入回收站会把漫画文件夹移到 <b>delete/</b>，书评、标签与阅读记录都会保留；在回收站里仍可阅读、可打开本地文件夹，还原后回到书库。失联作品只移除软件内的记录，不碰磁盘。${RECYCLE_HINT}</div>`;
    const recycleCount = others.length + bundleMembers;
    const okLabel = favs.length ? '全部移入回收站' : (recycleCount ? `移入回收站 (${recycleCount})` : `移除记录 (${lost.length})`);
    const foot = `<span class="spacer"></span><button class="btn" id="delCancel">取消</button>` +
      (favs.length ? `<button class="btn primary" id="delUnfav">仅取消收藏</button>` : '') +
      `<button class="btn danger-solid" id="delRecycle">${okLabel}</button>`;
    modal('删除作品', body, foot);
    const done = v => { pendingConfirm = null; closeModal(); resolve(v); };
    pendingConfirm = () => done(null);
    $('#delCancel').onclick = () => done(null);
    if (favs.length) $('#delUnfav').onclick = () => done('unfavorite');
    $('#delRecycle').onclick = () => done('recycle');
    document.querySelector('.modal-close').onclick = () => done(null);
  });
}
async function applyRemove(ids, action) {
  const isLost = id => { const c = knownComic(id); return !!(c && c.lost && !c.recycledPath && !c.inRecycle); };
  const isBundle = id => !!knownComic(id)?.isBundle;
  const rest = ids.filter(id => !isBundle(id));
  const lost = rest.filter(isLost);
  const favs = rest.filter(id => !isLost(id) && knownComic(id)?.favorite);
  const others = rest.filter(id => !isLost(id) && !knownComic(id)?.favorite);
  // 失联作品（文件夹已不存在）不走回收站，直接移除记录；合集 id 交给后端展开为全部成员移入回收站
  const toRecycle = action === 'recycle' ? ids.filter(id => !isLost(id)) : (action === 'unfavorite' ? others : []);
  const toUnfav = action === 'unfavorite' ? favs : [];
  let unfavorited = 0, moved = 0, purged = 0, failed = [], bundles = [];
  if (toUnfav.length) unfavorited = (await api('/api/comics/unfavorite', { method: 'POST', body: { ids: toUnfav } })).unfavorited;
  if (toRecycle.length) {
    const r = await api('/api/comics/recycle', { method: 'POST', body: { ids: toRecycle } });
    moved = r.moved; failed = r.failed || [];
    purged += (r.dropped || []).length; // 后端发现文件夹已不存在，直接移除了记录
    bundles = r.bundles || [];
  }
  if (lost.length) purged += (await api('/api/comics/purge-lost', { method: 'POST', body: { ids: lost } })).removed;
  closeReader();
  await bootstrap();
  if (moved || unfavorited || purged || failed.length || bundles.length) {
    const parts = [];
    if (unfavorited) parts.push(`已取消收藏 <b>${unfavorited}</b> 部`);
    if (moved) parts.push(`已移入回收站 <b>${moved}</b> 部，书评保留`);
    if (bundles.length) parts.push(`已移除合集 <b>${bundles.length}</b> 个：${esc(bundles.slice(0, 3).join('、'))}${bundles.length > 3 ? ' 等' : ''}（成员随合集一并删除）`);
    if (purged) parts.push(`已移除失联记录 <b>${purged}</b> 部（本地文件夹已不存在，未改动磁盘）`);
    if (failed.length) parts.push(`<span style="color:#d9534f">${failed.length} 部失败：${esc(failed.map(f => f.title + '(' + f.error + ')').join('；'))}</span>`);
    modal('操作完成', `<div class="hint" style="margin:0 0 8px;font-size:13px">${parts.join('<br>')}</div>` +
      (moved || bundles.length ? `<div class="hint">${RECYCLE_HINT}<br>在回收站点「还原」即可自动放回原书库并恢复阅读。</div>` : ''),
      `<span class="spacer"></span><button class="btn primary" data-close>知道了</button>`, true);
  }
  return { unfavorited, moved, purged, bundles };
}
async function deleteComic(id) {
  try {
    if (!knownComic(id)) state.comics.push(await api('/api/comics/' + encodeURIComponent(id)));
    const action = await askRemove([id]);
    if (!action) return;
    const wasDetail = state.view === 'detail';
    // 在合集分册详情里删除时记下所属合集：删到只剩 <2 部后端会解散合集壳，
    // 回退一层会落在已失效的合集详情，需要再退一层回到点进合集前的那一页。
    const bundleId = wasDetail && state.bundleMemberId === id ? (state.detail?.bundleInfo?.id || '') : '';
    const r = await applyRemove([id], action);
    state.selected.delete(id);
    // 详情里删掉这本书后，回到进来之前那一页（含原来的页码），不要留在已失效的详情页。
    if (wasDetail && (r.moved || r.purged)) {
      await goBack();
      // 合集还在 → 停在合集详情看剩余分册；合集已解散 → 再退一层回到进入合集前的那一页。
      if (bundleId && state.view === 'detail' && state.comicId === bundleId) {
        let bundleAlive = true;
        try { await api('/api/comics/' + encodeURIComponent(bundleId)); }
        catch (_) { bundleAlive = false; }
        if (!bundleAlive) await goBack();
      }
    }
  } catch (e) { toast(e.message); }
}

/** 详情页「移动」：直接弹出收藏夹选择，不跳到收藏夹页面。 */
async function moveDetailToCollection(c) {
  if (c.lost) return toast('该作品已失联，无法移动');
  const cols = state.boot?.collections || [];
  const body = `<div class="hint" style="margin:0 0 10px">把「${esc(c.title)}」移动到哪个收藏夹？</div>` +
    `<div class="fav-pick">${cols.map(x => `<button class="btn" data-movecol="${esc(x.id)}">${esc(x.name)}</button>`).join('')}</div>`;
  modal('移动作品', body, '<span class="spacer"></span><button class="btn" data-close>取消</button>', true);
  document.querySelectorAll('[data-movecol]').forEach(btn => btn.onclick = async () => {
    const target = btn.dataset.movecol, name = btn.textContent.trim();
    closeModal();
    try {
      if (c.favorite) await api('/api/comics/move', { method: 'POST', body: { ids: [c.id], collectionId: target } });
      else await api(`/api/comics/${c.id}/favorite`, { method: 'POST', body: { value: true, collectionId: target } });
      await bootstrap(); await render();
      toast(`已移动到「${name}」`);
    } catch (e) { toast(e.message); }
  });
}

// P3 前端边界：新代码使用 window.IceDay.<域> 命名空间；旧全局函数保留兼容。
window.IceDay = window.IceDay || {};
window.IceDay.actionsDelete = { knownComic, namesOf, askRemove, applyRemove, deleteComic, moveDetailToCollection };
