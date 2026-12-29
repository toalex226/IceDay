/* IceDay 前端 · library-actions.js
 * 书库动作：添加菜单/导入、重复提示、删除/移入回收站、收藏夹、合集编辑与拖拽排序。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 添加（系统原生选择器） ---------------- */
function closeMenus() { document.querySelectorAll('.menu,.add-menu,.fav-menu,.reader-menu,.nav-menu').forEach(x => x.remove()); navMenu = null; }
function openAddMenu() {
  closeMenus();
  const m = document.createElement('div');
  m.className = 'add-menu';
  m.innerHTML = '<button id="addFolderOpt">添加本地文件夹</button><button id="addFileOpt">打开本地文件</button>';
  const bar = $('.topbar');
  bar.appendChild(m);
  // 菜单从「添加」按钮正下方弹出：水平居中对齐按钮；右缘最多到按钮右缘，避免压到右边头像区域。
  const btn = $('#addBtn'), br = btn?.getBoundingClientRect(), barR = bar.getBoundingClientRect();
  if (br && barR.width) {
    const w = m.offsetWidth || 148;
    let left = br.left - barR.left + br.width / 2 - w / 2;
    left = Math.min(left, br.right - barR.left - w, barR.width - w - 8);
    left = Math.max(8, left);
    m.style.left = left + 'px';
    m.style.top = Math.max(4, br.bottom - barR.top + 6) + 'px';
  }
  $('#addFolderOpt').onclick = () => { closeMenus(); addLocalFolder(); };
  $('#addFileOpt').onclick = () => { closeMenus(); addLocalFile(); };
}
async function addLocalFolder() {
  try {
    const r = await api('/api/fs/pick-folder', { method: 'POST', body: {} });
    if (r.canceled || !r.path) return;
    await importPath(r.path);
  } catch (e) { toast(e.message); }
}
async function addLocalFile() {
  try {
    const r = await api('/api/fs/pick-file', { method: 'POST', body: {} });
    if (r.canceled || !r.path) return;
    await importPath(r.dir || r.path);
  } catch (e) { toast(e.message); }
}
/** 选择完文件夹后立即加载全部漫画；仅在出现重名时才询问。 */
async function importPath(folder) {
  toast('正在检查书库…');
  try {
    const pv = await withBusy(api('/api/library/preview', { method: 'POST', body: { path: folder } }), '正在检查书库…');
    if (pv.errors?.length && !pv.entries?.length) return toast(pv.errors.join('; '));
    // 有压缩包时告知将要发生的自动处理（全自动，不额外要求确认）。
    if (pv.archiveCount) toast(`检测到 ${pv.archiveCount} 个压缩包，正在解压并按禁漫号抓取作品名…`);
    if (pv.bundleCount) toast(`检测到 ${pv.bundleCount} 个合集文件夹，正在自动整理成合集…`);
    const cancel = () => api('/api/library/import/cancel', { method: 'POST', body: { sessionId: pv.sessionId } });
    // 重复不在导入前询问，统一到导入后的检视库清单；在线抓取由后端默认关闭的插件控制。
    const r = await withBusy(api('/api/library/add', {
      method: 'POST',
      body: {
        path: folder, sessionId: pv.sessionId,
        extractArchives: pv.archiveCount > 0 // 没有压缩包就别再逐个子目录扫一遍解压名单
      }
    }), pv.archiveCount ? '正在解压并加载漫画…' : '正在加载漫画…', false, cancel);
    await withBusy(bootstrap(), '正在整理书库…');
    go('library');
    if (r.canceled) {
      toast('已取消导入，已写入的数据保留；下次添加同一文件夹可从检查点续跑');
      return;
    }
    let msg = r.added ? `已加载 ${r.added} 部漫画${r.unfetched ? `（其中 ${r.unfetched} 部未抓到元数据，已归入抓取失败库）` : ''}${r.skipped ? `，跳过 ${r.skipped} 部重复` : ''}` : '没有找到新的漫画文件夹';
    if (r.archives?.total) {
      const a = r.archives;
      const bits = [];
      if (a.ok) bits.push(`解压并改名 ${a.ok}`);
      if (a.failed) bits.push(`抓取失败 ${a.failed}（已解压，归到失败库，重抓成功会自动改名）`);
      if (a.error) bits.push(`解压失败 ${a.error}`);
      if (a.duplicate) bits.push(`已存在跳过 ${a.duplicate}`);
      if (a.nocode) bits.push(`无禁漫号 ${a.nocode}`);
      msg += '；压缩包：' + (bits.join('、') || '无');
    }
    const ab = r.autoBundles;
    if (ab && (ab.created || ab.migrated || ab.updated)) {
      msg += `；自动合集 ${ab.created + ab.migrated + ab.updated} 个`;
    }
    if (r.onlineDisabled) msg += '；网络或站点异常，后续作品本次未再联网抓取';
    toast(msg);
    await offerDuplicateCleanup(); // 统一在这里给重复清单，确认后移入 duplicates/
  } catch (e) { toast(e.message); }
}

/* ---------------- 重复作品：清单 + 移入 duplicates/ 检视 ---------------- */
/** 扫描重复文件夹，弹出带勾选的清单；确认后把勾选的移入 duplicates/。
 *  manual=true 表示用户从检视库手动点「检测重复」：没有结果时给明确提示，不静默关闭。 */
async function offerDuplicateCleanup(manual = false) {
  try {
    const r = await withBusy(api('/api/duplicates'), '正在检测重复作品…', false);
    if (!r.pendingCount) {
      if (manual) toast('没有检测到重复作品（同一合集里禁漫号不同的分册不算重复）');
      return;
    }
    const ids = await askDuplicateMove(r.pending);
    if (!ids || !ids.length) return;
    // 跨盘搬运大文件夹要时间：立即显示全屏转圈遮罩，移入与刷新完成前不让界面像卡死一样没反应。
    const res = await withBusy((async () => {
      const out = await api('/api/duplicates/move', { method: 'POST', body: { ids } });
      if (out.moved.length) await bootstrap();
      return out;
    })(), '正在移入重复检视库…', true);
    const notes = [`已移入 ${res.moved.length} 个重复文件夹到 duplicates/ 供检视`];
    const leftBundle = (res.moved || []).filter(x => x.fromBundleTitle).length;
    const dissolved = (res.moved || []).filter(x => x.bundleDissolved).length;
    if (leftBundle) notes.push(`其中 ${leftBundle} 部已从所属合集移出`);
    if (dissolved) notes.push(`${dissolved} 个合集不足 2 部已自动解散`);
    if (res.removed) notes.push(`移除 ${res.removed} 条重复记录`);
    if (res.failed.length) notes.push(`${res.failed.length} 个移动失败`);
    toast(notes.join('，'));
  } catch (e) { toast('重复检测失败：' + e.message); }
}
/** 勾选清单弹窗，返回要移走的 id 数组（取消为空数组）。 */
function askDuplicateMove(items) {
  return new Promise(resolve => {
    const inBundleCount = items.filter(it => it.bundleTitle).length;
    const rows = items.map(it => `<label class="dup-row"><input type="checkbox" class="dup-check" value="${esc(it.id)}" checked>
      <span class="dup-main"><b>${esc(it.title)}</b>${it.code ? ` <span class="dup-code">${esc(it.code)}</span>` : ''}
        <span class="hint" style="margin:0">${esc(it.reason)} · 与「${esc(it.matchTitle || '已收录作品')}」重复${it.pageCount ? ` · ${it.pageCount} 页` : ''}${it.bundleTitle ? ` · 在合集「${esc(it.bundleTitle)}」中` : ''}</span>
        <span class="dup-path">${esc(it.path)}</span></span></label>`).join('');
    const body = `<div class="hint" style="margin:0 0 10px">检测到以下 <b>${items.length}</b> 个重复文件夹（名称或禁漫号与已收录作品相同）。勾选确认后会把它们<b>移动到项目内 duplicates/ 目录</b>，方便你集中检视；正主作品与其书评不受影响。</div>
      ${inBundleCount ? `<div class="hint" style="margin:0 0 10px"><b>其中 ${inBundleCount} 部目前属于合集</b>：移入检视库时会同步从对应合集移出；合集不足 2 部时自动解散，剩余分册恢复独立显示。</div>` : ''}
      <div class="dup-list">${rows}</div>
      <label class="dup-all"><input type="checkbox" id="dupAll" checked> 全选</label>`;
    const foot = `<span class="spacer"></span><button class="btn" id="dupMoveCancel">稍后处理</button><button class="btn primary" id="dupMoveOk">移入选中的文件夹</button>`;
    modal('重复作品清单', body, foot);
    const done = v => { pendingConfirm = null; closeModal(); resolve(v); };
    pendingConfirm = () => done([]);
    const picks = () => [...document.querySelectorAll('.dup-check:checked')].map(x => x.value);
    $('#dupAll').onchange = e => document.querySelectorAll('.dup-check').forEach(x => { x.checked = e.target.checked; });
    $('#dupMoveCancel').onclick = () => done([]);
    $('#dupMoveOk').onclick = () => done(picks());
    document.querySelector('.modal-close').onclick = () => done([]);
  });
}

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
    const isLost = id => !!knownComic(id)?.lost;
    const favs = ids.filter(id => !isLost(id) && knownComic(id)?.favorite);
    const others = ids.filter(id => !isLost(id) && !knownComic(id)?.favorite);
    const lost = ids.filter(isLost);
    let body = `<div class="rm-list">`;
    if (favs.length) body += `<div><b>收藏作品 ${favs.length} 部</b>：${namesOf(favs)}<br><span class="hint" style="margin:0">可选「仅取消收藏」，本地文件夹与全部数据不变</span></div>`;
    if (others.length) body += `<div><b>其他作品 ${others.length} 部</b>：${namesOf(others)}<br><span class="hint" style="margin:0">一律移入回收站，保留书评并标记「关联漫画已失联」</span></div>`;
    if (lost.length) body += `<div><b>失联作品 ${lost.length} 部</b>：${namesOf(lost)}<br><span class="hint" style="margin:0">本地文件夹已不存在（书库缺失），将直接移除记录，不进回收站</span></div>`;
    body += `</div><div class="hint">移入回收站会把漫画文件夹移到 <b>delete/</b>，书评、标签与阅读记录都会保留；作品本身不再可阅读。失联作品只移除软件内的记录，不碰磁盘。${RECYCLE_HINT}</div>`;
    const okLabel = favs.length ? '全部移入回收站' : (others.length ? `移入回收站 (${others.length})` : `移除记录 (${lost.length})`);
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
  const isLost = id => !!knownComic(id)?.lost;
  const lost = ids.filter(isLost);
  const favs = ids.filter(id => !isLost(id) && knownComic(id)?.favorite);
  const others = ids.filter(id => !isLost(id) && !knownComic(id)?.favorite);
  // 失联作品（文件夹已不存在）不走回收站，直接移除记录
  const toRecycle = action === 'recycle' ? ids.filter(id => !isLost(id)) : (action === 'unfavorite' ? others : []);
  const toUnfav = action === 'unfavorite' ? favs : [];
  let unfavorited = 0, moved = 0, purged = 0, failed = [];
  if (toUnfav.length) unfavorited = (await api('/api/comics/unfavorite', { method: 'POST', body: { ids: toUnfav } })).unfavorited;
  if (toRecycle.length) {
    const r = await api('/api/comics/recycle', { method: 'POST', body: { ids: toRecycle } });
    moved = r.moved; failed = r.failed || [];
    purged += (r.dropped || []).length; // 后端发现文件夹已不存在，直接移除了记录
  }
  if (lost.length) purged += (await api('/api/comics/purge-lost', { method: 'POST', body: { ids: lost } })).removed;
  closeReader();
  await bootstrap();
  if (moved || unfavorited || purged || failed.length) {
    const parts = [];
    if (unfavorited) parts.push(`已取消收藏 <b>${unfavorited}</b> 部`);
    if (moved) parts.push(`已移入回收站 <b>${moved}</b> 部，书评保留`);
    if (purged) parts.push(`已移除失联记录 <b>${purged}</b> 部（本地文件夹已不存在，未改动磁盘）`);
    if (failed.length) parts.push(`<span style="color:#d9534f">${failed.length} 部失败：${esc(failed.map(f => f.title + '(' + f.error + ')').join('；'))}</span>`);
    modal('操作完成', `<div class="hint" style="margin:0 0 8px;font-size:13px">${parts.join('<br>')}</div>` +
      (moved ? `<div class="hint">${RECYCLE_HINT}<br>在回收站点「还原」即可自动放回原书库并恢复阅读。</div>` : ''),
      `<span class="spacer"></span><button class="btn primary" data-close>知道了</button>`, true);
  }
  return { unfavorited, moved, purged };
}
async function deleteComic(id) {
  try {
    if (!knownComic(id)) state.comics.push(await api('/api/comics/' + encodeURIComponent(id)));
    const action = await askRemove([id]);
    if (!action) return;
    const wasDetail = state.view === 'detail';
    const r = await applyRemove([id], action);
    state.selected.delete(id);
    // 详情里删掉这本书后，回到进来之前那一页（含原来的页码），不要留在已失效的详情页。
    if (wasDetail && (r.moved || r.purged)) goBack();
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
/* ---------------- 合集：制作 / 编辑 / 分册 / 解散 ---------------- */
/** 合集制作/编辑弹窗：名称 + 有序分册列表 + 可搜索的作品候选。 */
async function openBundleEditor(editId = '', selfId = '') {
  try {
    const bundle = editId ? await api('/api/comics/' + encodeURIComponent(editId)) : null;
    const ids = bundle?.bundleItems ? bundle.bundleItems.map(m => m.id) : [];
    // 分册标题单独记一份：成员作品未必在当前页/详情/首页/收藏等内存池里，
    // 只靠 knownComic 会查不到而退回显示内部 id（那一串十六进制）。
    const names = {};
    for (const m of (bundle?.bundleItems || [])) if (m?.id && m.title) names[m.id] = m.title;
    // 从作品详情页「制作合集」：本体自动作为第 1 部，候选里就不再重复出现它。
    if (!editId && selfId && !ids.includes(selfId)) ids.unshift(selfId);
    if (!editId && selfId && state.detail?.id === selfId && state.detail.title) names[selfId] = state.detail.title;
    const draft = {
      editId,
      selfId,
      title: bundle?.title || '',
      ids,
      names,
      candidates: [], q: '', source: 'library'
    };
    state.bundleDraft = draft;
    paintBundleEditor();
    await loadBundleCandidates('');
  } catch (e) { toast(e.message); }
}
async function loadBundleCandidates(q) {
  const d = state.bundleDraft;
  if (!d) return;
  const seq = (d.candSeq = (d.candSeq || 0) + 1);
  const source = d.source === 'favorite' ? 'favorite' : 'library';
  try {
    const r = await api('/api/bundles/candidates?source=' + source + '&q=' + encodeURIComponent(q) + '&except=' + encodeURIComponent(d.editId) + '&self=' + encodeURIComponent(d.selfId || '') + '&limit=80');
    if (state.bundleDraft !== d || d.candSeq !== seq) return;
    d.candidates = r.items;
    for (const c of r.items) if (c?.id && c.title) d.names[c.id] = c.title;
    paintBundleChosen();
    paintBundleCandidates();
  } catch (e) { toast(e.message); }
}
function paintBundleEditor() {
  const d = state.bundleDraft;
  if (!d) return;
  const body = `<div class="bundle-editor">
    <div class="form-row"><label>合集名称</label><input type="text" id="bundleTitle" maxlength="120" value="${esc(d.title)}" placeholder="例如：海贼王 全彩版"></div>
    <div class="bundle-sec"><b>分册顺序（第 1 部在最前）</b><span class="hint" style="margin:0">也可点 ↑↓ 调整，点 × 移出合集${d.editId ? '；移到只剩 1 部会自动解散合集，作品回到书库（不会删除）' : ''}</span></div>
    <div class="bundle-drag-tip" id="bundleDragTip">按住左侧 ⋮⋮ 手柄上下拖动调整顺序（会高亮插入位置）</div>
    <div id="bundleChosen" class="bundle-chosen"></div>
    <div class="bundle-sec bundle-src-sec">
      <div class="bundle-src-tabs" role="tablist">
        <button type="button" class="bundle-src-tab${d.source === 'favorite' ? '' : ' active'}" data-bsrc="library" role="tab" aria-selected="${d.source === 'favorite' ? 'false' : 'true'}">从书库添加作品</button>
        <button type="button" class="bundle-src-tab${d.source === 'favorite' ? ' active' : ''}" data-bsrc="favorite" role="tab" aria-selected="${d.source === 'favorite' ? 'true' : 'false'}">从收藏夹添加作品</button>
      </div>
    </div>
    <input type="search" id="bundleSearch" class="bundle-search" placeholder="${d.source === 'favorite' ? '搜索收藏的作品名或禁漫号' : '搜索作品名或禁漫号'}" value="${esc(d.q)}">
    <div id="bundleCands" class="bundle-cands"></div>
  </div>`;
  const foot = `<span class="spacer"></span><button class="btn" data-close>取消</button>
    <button class="btn primary" id="bundleSave">${d.editId ? '保存合集' : '创建合集'}</button>`;
  modal(d.editId ? '编辑合集' : '制作合集', body, foot, false, '', { strictClose: true });
  paintBundleChosen();
  const input = $('#bundleTitle');
  input.oninput = e => { d.title = e.target.value; };
  const search = $('#bundleSearch');
  let timer;
  search.oninput = e => {
    clearTimeout(timer); d.q = e.target.value;
    timer = setTimeout(() => loadBundleCandidates(d.q), 250);
  };
  const editor = search.closest('.bundle-editor');
  editor.querySelectorAll('[data-bsrc]').forEach(tab => {
    tab.onclick = () => {
      const next = tab.dataset.bsrc === 'favorite' ? 'favorite' : 'library';
      if (d.source === next) return;
      d.source = next;
      editor.querySelectorAll('[data-bsrc]').forEach(t => {
        const on = t.dataset.bsrc === next;
        t.classList.toggle('active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      search.placeholder = next === 'favorite' ? '搜索收藏的作品名或禁漫号' : '搜索作品名或禁漫号';
      d.candidates = [];
      const box = $('#bundleCands');
      if (box) box.innerHTML = '<div class="hint" style="margin:0">加载中…</div>';
      clearTimeout(timer);
      loadBundleCandidates(d.q);
    };
  });
  $('#bundleSave').onclick = saveBundle;
}
function paintBundleChosen() {
  const d = state.bundleDraft, box = $('#bundleChosen');
  if (!d || !box) return;
  box.innerHTML = d.ids.length ? d.ids.map((id, i) => {
    const c = knownComic(id);
    const name = d.names?.[id] || c?.title || id;
    // 整行可拖拽重排：按住左侧把手上下拖动即可换位，不必再一步步按 ↑↓。
    // 注意不要用 HTML5 原生 draggable——它会跟页面其它拖拽抢事件，出现消失/闪烁。
    return `<div class="bundle-row" data-bdrag="${i}"><span class="br-grip" title="按住拖动调整顺序">⋮⋮</span><span class="br-no">${i + 1}</span><span class="br-name">${esc(name)}</span>
      <button class="br-btn" data-bmove="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''} title="上移">↑</button>
      <button class="br-btn" data-bmove="${i}" data-dir="1" ${i === d.ids.length - 1 ? 'disabled' : ''} title="下移">↓</button>
      <button class="br-btn danger" data-bremove="${i}" title="移出">×</button></div>`;
  }).join('') : `<div class="hint" style="margin:0">${d.editId
    ? '已移出全部分册，保存时会解散合集，作品回到书库'
    : '还没有选作品，请在下面搜索并添加（至少 2 部）。'}</div>`;
  setupBundleDrag();
}
/** 分册顺序拖拽：自己用 pointer 事件实现，不碰 HTML5 原生 DnD。
 *  原生 draggable 会接管鼠标、跟页面其它拖拽抢事件，表现为行消失/闪烁/和别的组件串联；
 *  这里只移动「幽灵行 + 插入线」，原列表布局始终不动，所以不会抖。 */
function setupBundleDrag() {
  const box = $('#bundleChosen');
  if (!box) return;
  box.querySelectorAll('.bundle-row').forEach(row => {
    row.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;             // 只认左键
      // 只有左侧 ⋮⋮ 手柄能发起拖拽：点行身、文字、↑↓× 按钮都不会误触排序。
      if (!e.target.closest('.br-grip')) return;
      startBundleRowDrag(e, row, box);
    });
  });
}

function startBundleRowDrag(e, row, box) {
  const d = state.bundleDraft;
  if (!d || d.ids.length < 2) return;
  e.preventDefault();
  e.stopPropagation();
  const rows = [...box.querySelectorAll('.bundle-row')];
  const from = Number(row.dataset.bdrag);
  const startY = e.clientY;
  const startX = e.clientX;
  const rect = row.getBoundingClientRect();
  const TIP_IDLE = '按住左侧 ⋮⋮ 手柄上下拖动调整顺序（会高亮插入位置）';
  const tip = $('#bundleDragTip');
  const dragName = d.names?.[d.ids[from]] || knownComic(d.ids[from])?.title || d.ids[from];
  let slot = from, lastY = startY, raf = 0, active = false, paintedSlot = -1;
  let ghost = null, marker = null;

  // 插入槽位：0=第1行前，i=第i行前，n=最后一行后。
  const slotAt = y => {
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) return i;
    }
    return rows.length;
  };
  // 去掉被拖走的那一行后，它最终落在列表里的 0 基下标。
  const finalIndex = s => (s > from ? s - 1 : s);
  function paintTip(s) {
    if (!tip) return;
    const fi = finalIndex(s);
    const same = fi === from;
    tip.classList.add('on');
    tip.classList.toggle('same', same);
    tip.textContent = same
      ? `「${dragName}」保持原位（第 ${from + 1} 位），松手不会移动`
      : `正在拖动「${dragName}」→ 松手后插入为第 ${fi + 1} 位`;
  }
  const paintMarker = s => {
    if (!marker || s === paintedSlot) return; // 落点没变就不重写，避免每帧都动 DOM
    paintedSlot = s;
    const br = box.getBoundingClientRect();
    const y = (s >= rows.length
      ? rows[rows.length - 1].getBoundingClientRect().bottom
      : rows[s].getBoundingClientRect().top) - br.top + box.scrollTop;
    marker.style.transform = `translateY(${Math.max(0, y)}px)`;
    // 原位 / 紧邻原位不会改变顺序：插入线降级为灰色，避免误以为会移动。
    marker.classList.toggle('same', finalIndex(s) === from);
    paintTip(s);
  };
  // 超过 6px 才真正开始拖：只按住手柄或轻微抖动不会闪出淡影/进入拖拽状态。
  const begin = () => {
    active = true;
    ghost = row.cloneNode(true);
    ghost.className = 'bundle-row bundle-ghost';
    ghost.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;margin:0;pointer-events:none;z-index:10001`;
    document.body.appendChild(ghost);
    row.classList.add('dragging'); // 原位留淡影占位，布局不塌
    marker = document.createElement('div');
    marker.className = 'bundle-drop-line';
    box.appendChild(marker);
    document.body.classList.add('bundle-dragging');
    paintMarker(slot);
  };
  const autoScroll = () => {
    const br = box.getBoundingClientRect(), edge = 28;
    if (lastY < br.top + edge) box.scrollTop -= 12;
    else if (lastY > br.bottom - edge) box.scrollTop += 12;
  };
  const frame = () => {
    raf = 0;
    if (!active) return;
    ghost.style.transform = `translateY(${lastY - startY}px)`;
    autoScroll();
    slot = slotAt(lastY);
    paintMarker(slot);
  };
  const onMove = ev => {
    lastY = ev.clientY;
    if (!active) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
      begin();
    }
    if (!raf) raf = requestAnimationFrame(frame);
  };
  const finish = ev => {
    row.removeEventListener('pointermove', onMove);
    row.removeEventListener('pointerup', finish);
    row.removeEventListener('pointercancel', finish);
    if (raf) cancelAnimationFrame(raf);
    if (ghost) ghost.remove();
    if (marker) marker.remove();
    row.classList.remove('dragging');
    document.body.classList.remove('bundle-dragging');
    if (tip) { tip.classList.remove('on', 'same'); tip.textContent = TIP_IDLE; }
    try { row.releasePointerCapture?.(ev.pointerId); } catch (_) {}
    if (!active) return;                               // 只是按住/单击，什么都不做
    if (slot === from || slot === from + 1) return;    // 原地或紧邻原位，不动
    const [moved] = d.ids.splice(from, 1);
    d.ids.splice(slot > from ? slot - 1 : slot, 0, moved);
    paintBundleChosen();
  };
  try { row.setPointerCapture(e.pointerId); } catch (_) {}
  row.addEventListener('pointermove', onMove);
  row.addEventListener('pointerup', finish);
  row.addEventListener('pointercancel', finish);
}
function paintBundleCandidates() {
  const d = state.bundleDraft, box = $('#bundleCands');
  if (!d || !box) return;
  const list = d.candidates || [];
  const empty = d.source === 'favorite'
    ? (d.q ? '收藏夹里没有匹配的作品，换个关键词试试。' : '收藏夹里还没有可添加的作品（失联、重复件、合集与已在其他合集的作品不会出现）。')
    : '没有找到作品，换个关键词试试。';
  box.innerHTML = list.length ? list.map(c =>
    `<div class="bundle-row cand"><span class="br-name">${esc(c.title)}${c.code ? ` <small>${esc(c.code)}</small>` : ''}</span>
      <button class="br-btn" data-badd="${esc(c.id)}" ${d.ids.includes(c.id) ? 'disabled' : ''}>${d.ids.includes(c.id) ? '已加' : '+ 添加'}</button></div>`).join('')
    : `<div class="hint" style="margin:0">${empty}</div>`;
}
async function saveBundle() {
  const d = state.bundleDraft;
  if (!d) return;
  // 编辑合集时成员不足 2 部：合集已不成立，直接按「完成」走解散，
  // 所有作品回到书库（只清 inBundleId、删合集记录，不删作品/文件夹），
  // 不再提示「至少需要 2 部」。新建合集仍保留该提示。
  if (d.editId && d.ids.length < 2) {
    let r;
    try {
      r = await api('/api/bundles/dissolve', { method: 'POST', body: { id: d.editId } });
    } catch (e) { return toast(e.message); }
    closeModal(); state.bundleDraft = null;
    await bootstrap();
    toast(r.message || '已解散合集，作品已回到书库');
    if (state.view === 'detail' && state.comicId === d.editId) go('library');
    return;
  }
  if (d.ids.length < 2) return toast('至少需要 2 部作品才能制作合集');
  const fromDetail = state.view === 'detail' && state.comicId ? state.comicId : '';
  try {
    const r = await api(d.editId ? '/api/bundles/edit' : '/api/bundles', {
      method: 'POST', body: { id: d.editId, title: d.title.trim(), ids: d.ids }
    });
    closeModal(); state.bundleDraft = null;
    toast(r.message || '合集已保存');
    if (fromDetail && r.bundle?.id) {
      // 只刷新导航数据，不走 bootstrap→render：来源作品此时已成为合集成员，
      // 再 render 它会被「成员自动跳合集」的规则重定向，打乱返回栈。
      state.boot = await api('/api/bootstrap');
      renderNav(); renderTags();
      // 进入合集详情，不把来源作品记进返回栈/「返回上一本」链：
      // 它是成员，回到它会被弹回合集，看起来就是「点返回没反应」。返回应落到原列表页。
      return go('detail', { comicId: r.bundle.id, _noNest: true }, true);
    }
    await bootstrap();
  } catch (e) { toast(e.message); }
}
async function dissolveCurrentBundle() {
  const c = state.detail;
  if (!c?.isBundle) return;
  const yes = await askConfirm('解散合集', `<div style="font-size:13px;color:#666;line-height:1.9">解散「${esc(c.title)}」后，其中 ${c.bundleItems?.length || 0} 部作品会全部回到书库，可正常单独阅读。<br><b>不会删除任何作品或本地文件夹</b>；合集本身的书评会一并移除。</div>`, '解散合集');
  if (!yes) return;
  try {
    const r = await api('/api/bundles/dissolve', { method: 'POST', body: { id: c.id } });
    await bootstrap();
    toast(r.message);
    go('library');
  } catch (e) { toast(e.message); }
}
async function bundleFromSelection() {
  const ids = [...state.selected].filter(id => !knownComic(id)?.isBundle);
  if (ids.length < 2) return toast('请至少选择 2 部作品（合集不能套合集）');
  state.selectMode = false; state.selected.clear();
  await openBundleEditor('');
  state.bundleDraft.ids = ids;
  paintBundleChosen();
}
