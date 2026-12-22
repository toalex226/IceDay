/* IceDay 前端 · selection.js
 * 作品多选模式：批量移动/压缩转发/删除、转发页、回收站操作、卡片收藏菜单。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

function selectBar() {
  const n = state.selected.size;
  const cols = state.boot?.collections || [];
  return `<div class="delete-bar select-bar"><b>选择模式</b><span class="db-hint">框选或点圆圈选择当前页作品，选择后可删除、移动或压缩转发</span>
    <span class="spacer"></span><span class="sel-count">已选 <b id="selCount">${n}</b> 部</span>
    <button class="btn small" id="selAll">全选</button>
    <button class="btn small" id="bundleSelected" ${n >= 2 ? '' : 'disabled'}>做成合集</button>
    <span class="sel-actions-label">操作：</span>
    <button class="btn small danger-solid" id="delSelected" ${n ? '' : 'disabled'}>删除</button>
    <select class="bar-select" id="moveTargetSel" title="移动到选中的收藏夹">${cols.map(c => `<option value="${esc(c.id)}" ${c.id === state.moveTarget ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
    <button class="btn small primary" id="moveSelected" ${n && cols.length ? '' : 'disabled'}>移动</button>
    <button class="btn small" id="compressSelected" ${n ? '' : 'disabled'}>压缩转发</button>
    <button class="btn small" id="exitSelect">退出</button></div>`;
}
function enterSelectMode(kind = 'delete') {
  // 失败库 / 检视库都有自己的专用操作栏，保留独立入口
  if (kind === 'failed' || kind === 'dup') {
    state.selectMode = true; state.selectKind = kind; state.selected.clear(); render();
    return;
  }
  // 详情页只有一部作品：直接对这部作品操作，不要跳到书库/收藏夹第一页再让用户找。
  if (state.view === 'detail' && state.detail) return deleteComic(state.detail.id);
  if (['settings', 'recycle'].includes(state.view)) {
    const b = [...state.backStack].reverse().find(x => x.view !== 'detail' && x.view !== state.view);
    return go(b?.view || 'library', { page: b?.page || 1, folderPath: b?.folderPath || '', tag: b?.tag || '', collectionId: b?.collectionId || '', q: b?.q || '' });
  }
  state.selectMode = true; state.selectKind = 'delete'; state.selected.clear();
  render();
}
function exitSelectMode() {
  state.selectMode = false; state.selected.clear(); render();
}
/** 失败库选择模式：只对选中的那几部动手，不必整库清掉。 */
function failedSelectBar() {
  const n = state.selected.size;
  return `<div class="delete-bar"><b>选择模式</b><span class="db-hint">框选或点圆圈选择作品，可只移出/只重抓所选（文件本来就在原书库，移出不会移动文件）</span>
    <span class="spacer"></span><span class="sel-count">已选 <b id="selCount">${n}</b> 部</span>
    <button class="btn small" id="selAll">全选本页</button>
    <button class="btn small" id="failedRetrySel" ${n ? '' : 'disabled'}>重抓所选</button>
    <button class="btn small primary" id="failedRestoreSel" ${n ? '' : 'disabled'}>移出所选</button>
    <button class="btn small" id="exitSelect">退出</button></div>`;
}
/** 重复检视库选择模式：批量移出（移回各自原书库）或删除；这里不需要「移动 / 压缩转发 / 做成合集」。 */
function dupSelectBar() {
  const n = state.selected.size;
  return `<div class="delete-bar dup-select-bar"><b>选择模式</b><span class="db-hint">框选或点圆圈选择检视库里的作品；可批量移回原书库或删除，移回只搬文件夹，原书库里的正主不受影响</span>
    <span class="spacer"></span><span class="sel-count">已选 <b id="selCount">${n}</b> 部</span>
    <button class="btn small" id="selAll">全选本页</button>
    <button class="btn small primary" id="dupRestoreSel" ${n ? '' : 'disabled'}>移出所选</button>
    <button class="btn small danger-solid" id="delSelected" ${n ? '' : 'disabled'}>删除所选</button>
    <button class="btn small" id="exitSelect">退出</button></div>`;
}
function moveBar() {
  const n = state.selected.size;
  const cols = state.boot?.collections || [];
  return `<div class="delete-bar move-bar"><b>移动模式</b><span class="db-hint">框选或点圆圈选择收藏作品，再选择目标收藏夹</span>
    <span class="spacer"></span><span class="sel-count">已选 <b id="selCount">${n}</b> 部</span>
    <button class="btn small" id="selAll">全选</button>
    <select class="bar-select" id="moveTargetSel">${cols.map(c => `<option value="${esc(c.id)}" ${c.id === state.moveTarget ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
    <button class="btn small primary" id="moveSelected" ${n ? '' : 'disabled'}>移动选中</button>
    <button class="btn small" id="exitSelect">退出</button></div>`;
}
async function moveSelected() {
  const ids = [...state.selected];
  if (!ids.length) return;
  const targetSel = $('#moveTargetSel');
  const target = targetSel?.value || state.moveTarget || state.boot?.collections?.[0]?.id;
  if (!target) return toast('请先创建一个收藏夹');
  state.moveTarget = target;
  try {
    const r = await api('/api/comics/move', { method: 'POST', body: { ids, collectionId: target } });
    state.selectMode = false; state.selected.clear();
    await bootstrap(); await render();
    const name = state.boot.collections.find(c => c.id === target)?.name || '';
    toast(`已移动 ${r.moved} 部到「${name}」` + (r.failed?.length ? `，${r.failed.length} 部失败` : ''));
  } catch (e) { toast(e.message); }
}
/** 把选中作品压缩成带密码的 zip（伪装成 .png），存到转发页。 */
async function compressSelected() {
  const ids = [...state.selected];
  if (!ids.length) return;
  if (!await askConfirm('压缩转发', `<div style="font-size:13px;color:#666;line-height:1.9">将把选中的 <b>${ids.length}</b> 部作品文件夹压缩成一个加密 zip，并伪装成 <b>.png</b> 文件存到「转发作品」。<br>压缩密码取「设置 → 安全设置 → 压缩设置」里的默认密码；没设则不加密。<br>原作品不会被删除或改动。</div>`, '开始压缩')) return;
  busyOn('正在压缩，请稍候…', true);
  try {
    const r = await api('/api/forward/create', { method: 'POST', body: { ids } });
    busyOff();
    state.selectMode = false; state.selected.clear();
    toast(`已压缩：${r.entry.name}（${(r.entry.size / 1048576).toFixed(1)}MB）`);
    if (state.view === 'forward') render();
  } catch (e) { busyOff(); toast('压缩失败：' + e.message); }
}
/** 查看转发包包含的作品（用元数据里的作品清单，稳定可读）。 */
async function showForwardContents(id) {
  try {
    const r = await api('/api/forward/contents', { method: 'POST', body: { id, password: '' } });
    const list = r.entry?.comics || [];
    const body = list.length
      ? `<div class="fwd-content-list">${list.map(c => `<div class="fwd-content-item"><b>${esc(c.title || c.id)}</b><small>${esc(c.path || '')}</small></div>`).join('')}</div>`
      : '<div class="hint">该压缩包没有记录作品清单</div>';
    modal(`包含作品 · ${r.entry?.name || id}`, body, `<span class="spacer"></span><button class="btn" data-close>关闭</button>`);
  } catch (e) { toast(e.message); }
}
/** 在文件管理器中定位压缩包。 */
async function revealForward(id) {
  try {
    const r = await api('/api/forward/reveal', { method: 'POST', body: { id } });
    toast('已打开压缩包所在目录');
  } catch (e) { toast(e.message); }
}
/** 删除转发包（含元数据），二次确认。 */
async function deleteForwardItem(id) {
  if (!await askConfirm('删除转发包', '<div style="font-size:13px;color:#666">删除后压缩包文件与记录都会移除，<b>原作品不受影响</b>。确定删除？</div>', '删除')) return;
  try {
    await api('/api/forward/delete', { method: 'POST', body: { id } });
    toast('已删除转发包');
    render();
  } catch (e) { toast(e.message); }
}
function toggleSelect(id) {
  state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id);
  updateSelectionUI();
}
function updateSelectionUI() {
  document.querySelectorAll('.card.selectable').forEach(el => {
    const on = state.selected.has(el.dataset.sel);
    el.classList.toggle('selected', on);
    el.querySelector('.select-dot')?.classList.toggle('on', on);
  });
  const n = state.selected.size;
  const c = $('#selCount');
  if (c) c.textContent = n;
  // 统一选择栏：三个动作按钮按是否选中启停
  const acts = ['#delSelected', '#moveSelected', '#compressSelected', '#bundleSelected'];
  for (const sel of acts) {
    const b = $(sel);
    if (!b) continue;
    if (sel === '#bundleSelected') b.disabled = n < 2;
    else if (sel === '#moveSelected') b.disabled = !n || !$('#moveTargetSel')?.value;
    else b.disabled = !n;
  }
  const bs = $('#bundleSelected');
  if (bs) bs.disabled = n < 2;
  // 失败库选择栏：没选任何作品时两个动作都不可点
  const fr = $('#failedRestoreSel'), fx = $('#failedRetrySel');
  if (fr) { fr.disabled = !n; fr.textContent = n ? `移出所选 (${n})` : '移出所选'; }
  if (fx) { fx.disabled = !n; fx.textContent = n ? `重抓所选 (${n})` : '重抓所选'; }
  // 检视库选择栏：没有选中时两个动作都不可点，移出按钮带上已选数量
  const dr = $('#dupRestoreSel');
  if (dr) { dr.disabled = !n; dr.textContent = n ? `移出所选 (${n})` : '移出所选'; }
}
/** 检视库选择模式：把所选作品批量移回各自原本所属的书库（误判纠正），正主不受影响。 */
async function restoreSelectedDuplicates() {
  const ids = [...state.selected];
  if (!ids.length) return toast('请先选择要移出的作品');
  const yes = await askConfirm('移出重复检视库',
    `<div style="font-size:13px;color:#666;line-height:1.9">把已勾选的 <b>${ids.length}</b> 部作品移回各自原本所属的书库（原位置还在就放回原位置，不在了就放到那个书库根目录），并从重复检视库移除。<br><b>原书库里的正主不受影响</b>，书评与阅读进度都会保留。</div>`, '移出所选');
  if (!yes) return;
  try {
    const r = await withBusy((async () => {
      const out = await api('/api/duplicates/restore', { method: 'POST', body: { ids } });
      state.selectMode = false; state.selected.clear();
      await bootstrap(); await render();
      return out;
    })(), '正在移回原书库…', true);
    const failed = r.failed || [];
    toast(`已移出重复检视库 ${(r.restored || []).length} 部` + (failed.length ? `，${failed.length} 部失败：${failed.map(f => f.error).join('；')}` : ''));
  } catch (e) { toast(e.message); }
}
async function deleteSelected() {
  const ids = [...state.selected];
  if (!ids.length) return;
  // 检视库是真实文件夹（duplicates/），通用删除接口按原书库路径处理会不对，走专用接口。
  if (isDupFolder()) {
    const names = ids.map(id => knownComic(id)?.title || id);
    const yes = await askConfirm('删除检视库作品',
      `<div style="font-size:13px;color:#666;line-height:1.9">已勾选 <b>${ids.length}</b> 部：${esc(names.slice(0, 5).join('、'))}${names.length > 5 ? ' 等' : ''}<br>
      有实体文件夹的移入<b>回收站</b>（可还原或彻底删除），没有实体的纯影子记录只移除软件内记录；<b>原书库里的正主不受影响</b>。</div>`,
      '确认删除');
    if (!yes) return;
    try {
      const r = await withBusy((async () => {
        const out = await api('/api/duplicates/delete', { method: 'POST', body: { ids } });
        state.selectMode = false; state.selected.clear();
        await bootstrap(); await render();
        return out;
      })(), '正在移入回收站…', true);
      const n = (r.deleted?.length || 0) + (r.removed?.length || 0);
      toast(`已删除 ${n} 部${r.removed?.length ? `（其中 ${r.removed.length} 部无实体，仅清记录）` : ''}${r.failed?.length ? `，${r.failed.length} 部失败` : ''}`);
    } catch (e) { toast(e.message); }
    return;
  }
  const action = await askRemove(ids);
  if (!action) return;
  try {
    await applyRemove(ids, action);
    state.selectMode = false; state.selected.clear();
    await render();
  } catch (e) { toast(e.message); }
}
/** 书库文件夹已从磁盘消失时，刷新后可一键移除这些书库及记录（不碰磁盘）。 */
function askRemoveMissingFolders(missing) {
  return new Promise(resolve => {
    const body = `<div class="rm-list"><div><b>检测到 ${missing.length} 个书库缺失</b>：本地文件夹已不存在，软件内的记录无法继续阅读。</div>
      <div>${missing.map(f => `<div class="missing-folder">${esc(f.path)} <span>${f.count} 部记录</span></div>`).join('')}</div></div>
      <div class="hint">移除只清理软件内的书库与作品记录，不会删除磁盘文件；如果文件夹只是被移动，请先「添加」重新指向新位置。</div>`;
    modal('书库缺失', body, `<span class="spacer"></span><button class="btn" id="mfLater">稍后处理</button><button class="btn danger-solid" id="mfRemove">移除缺失书库</button>`, true);
    const done = async v => {
      pendingConfirm = null; closeModal();
      if (v) {
        const r = await api('/api/library/remove-missing', { method: 'POST' });
        await bootstrap(); await render();
        toast(`已移除 ${r.folders.length} 个缺失书库、${r.removed} 部记录`);
      }
      resolve(v);
    };
    pendingConfirm = () => done(false);
    $('#mfLater').onclick = () => done(false);
    $('#mfRemove').onclick = () => done(true);
    document.querySelector('.modal-close').onclick = () => done(false);
  });
}

/* ---------------- 回收站视图：还原 / 彻底删除 / 清空 ---------------- */
function askConfirm(title, body, okLabel) {
  return new Promise(resolve => {
    modal(title, body, `<span class="spacer"></span><button class="btn" id="cfCancel">取消</button><button class="btn danger-solid" id="cfOk">${esc(okLabel)}</button>`, true);
    const done = v => { pendingConfirm = null; closeModal(); resolve(v); };
    pendingConfirm = () => done(false);
    $('#cfCancel').onclick = () => done(false);
    $('#cfOk').onclick = () => done(true);
    document.querySelector('.modal-close').onclick = () => done(false);
  });
}
async function restoreRecycle(ids) {
  if (!ids.length) return toast('没有可还原的作品');
  try {
    const r = await api('/api/recycle/restore', { method: 'POST', body: { ids } });
    await bootstrap(); await render();
    toast(`已还原 ${r.moved} 部作品` + (r.failed?.length ? `，${r.failed.length} 部失败：${r.failed.map(f => f.error).join('；')}` : ''));
  } catch (e) { toast(e.message); }
}
async function purgeRecycle(ids) {
  const all = !ids;
  const n = all ? (state.recycle?.count || 0) : ids.length;
  if (!n) return toast('回收站是空的');
  const title = all ? '清空回收站' : '彻底删除作品';
  const ok = await askConfirm(title,
    `<div style="font-size:13px;color:#666;line-height:1.9">将<b style="color:#d9534f">永久删除</b> ${n} 个条目在 <b>delete/</b> 里的漫画文件夹，并移除对应的书名、书评与阅读记录。<br>此操作不可撤销，删除后释放磁盘空间。</div>`,
    all ? '清空回收站' : '彻底删除');
  if (!ok) return;
  try {
    const r = await api('/api/recycle/purge', { method: 'POST', body: all ? {} : { ids } });
    await bootstrap(); await render();
    toast(`已彻底删除 ${r.removed} 个条目` + (r.failed?.length ? `，${r.failed.length} 个失败` : ''));
  } catch (e) { toast(e.message); }
}
/* ---------------- 收藏到指定收藏夹 ---------------- */
async function toggleFavorite(id, e) {
  const c = knownComic(id);
  const cols = state.boot?.collections || [];
  if (c?.favorite || cols.length <= 1) {
    const wasFav = !!c?.favorite;
    try {
      await api(`/api/comics/${id}/favorite`, { method: 'POST', body: wasFav ? { value: false } : { value: true } });
      await bootstrap();
      toast(wasFav ? '已取消收藏' : '已收藏');
    } catch (err) { toast(err.message); }
    return;
  }
  openFavMenu(id, e);
}
function openFavMenu(id, e) {
  closeMenus();
  const cols = state.boot.collections;
  const m = document.createElement('div');
  m.className = 'fav-menu';
  m.style.left = Math.max(8, Math.min(e.clientX || 100, innerWidth - 190)) + 'px';
  m.style.top = Math.max(8, Math.min((e.clientY || 100) + 6, innerHeight - cols.length * 34 - 50)) + 'px';
  m.innerHTML = '<div class="fav-menu-head">收藏到</div>' +
    cols.map(c => `<button data-favtarget="${esc(c.id)}">${ic.fav}<span>${esc(c.name)}</span></button>`).join('');
  document.body.appendChild(m);
  m.querySelectorAll('[data-favtarget]').forEach(b => b.onclick = async () => {
    const cid = b.dataset.favtarget, name = b.querySelector('span').textContent;
    closeMenus();
    try {
      await api(`/api/comics/${id}/favorite`, { method: 'POST', body: { value: true, collectionId: cid } });
      await bootstrap(); toast('已收藏到「' + name + '」');
    } catch (err) { toast(err.message); }
  });
}
