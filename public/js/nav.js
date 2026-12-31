/* IceDay 前端 · nav.js
 * 抓取失败库操作、书库右键菜单、文件夹导航动作、左键框选。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------- 批量抓取失败件 ---------- */
async function restoreFailedItems(ids) {
  if (!ids?.length) return toast('没有需要放回的作品');
  const yes = await askConfirm('移出失败栏', `<div style="font-size:13px;color:#666;line-height:1.9">把 <b>${ids.length}</b> 部作品从「抓取失败库」里移出，<b>文件本来就在原书库，不会被移动</b>；书评与进度都保留，失败原因会从名单里移除。移出后不会再被自动归入失败库（手动重抓成功则恢复普通作品）。</div>`, '移出失败栏');
  if (!yes) return;
  try {
    const r = await api('/api/failed/restore', { method: 'POST', body: { ids } });
    state.selectMode = false; state.selected.clear();
    await bootstrap(); await render();
    toast(`已移出失败栏 ${r.restored.length} 部（文件留在原书库）` + (r.failed.length ? `，${r.failed.length} 部失败：${r.failed.map(f => f.error).join('；')}` : ''));
  } catch (e) { toast(e.message); }
}
/** 失败栏重抓：清标记 → 回到待抓取列表 → 启动批量抓取，并跳到设置页看进度。
 *  传 ids 时只重抓这几部（选择模式下「重抓所选」），不传则整库。 */
async function retryFailedItems(ids) {
  toast('正在检查禁漫登录态…（可选，登不上也会照常匿名抓取）');
  try {
    const body = Array.isArray(ids) && ids.length ? { ids } : {};
    const r = await api('/api/failed/retry', { method: 'POST', body });
    if (!r.started) return toast(r.message || '没有需要重抓的作品');
    state.selectMode = false; state.selected.clear();
    toast(`已移出失败栏 ${r.restored || 0} 部，开始重抓 ${r.total} 部`);
    await bootstrap();
    // 直接落到「设置 → 额外设置 → 批量抓取元数据 JMComic」二级页，用户不用自己翻分类找进度。
    await gotoSettingsCard('setBatch', 'extra');
    const sc = $('#batchScope'); if (sc) sc.value = 'failed';
    refreshBatchStatus(); // 卡片刚挂载，先把当前进度/状态栏画出来，别等第一次轮询
    stopBatchPoll();
    batchPollTimer = setInterval(pollBatchFetch, 1200);
  } catch (e) {
    // 登录预检失败要看得见：跳到批量抓取元数据页把原因写在状态栏，而不是 toast 一闪而过。
    try { await gotoSettingsCard('setBatch', 'extra'); } catch (_) {}
    const st = $('#batchStatus');
    if (st) st.innerHTML = '<span style="color:#c0392b">重抓失败作品无法开始：' + esc(e.message || '未知错误')
      + '<br>网络/VPN 恢复后重试；或清空禁漫账号走匿名抓取。</span>';
    toast(e.message);
  }
}
async function openFailedList() {
  try { await api('/api/failed/open-list', { method: 'POST', body: {} }); }
  catch (e) { toast(e.message); }
}
async function openFailedLocation() {
  try { await api('/api/failed/open', { method: 'POST', body: {} }); }
  catch (e) { toast(e.message); }
}

/* ---------- 书库导航项右键菜单：属性 / 显示名 / 层级 / 位置 ---------- */
let navMenu = null;
function closeNavMenu() { navMenu?.remove(); navMenu = null; }
function openNavMenu(p, x, y) {
  closeMenus();
  const f = (state.boot?.folders || []).find(x2 => x2.path === p);
  if (!f) return;
  const lv = f.level || 2;
  const m = document.createElement('div');
  m.className = 'nav-menu';
  m.dataset.path = p;
  m.innerHTML = `<div class="nav-menu-head">${esc(f.name || pathName(p))}<small>真实文件夹：${esc(pathName(p))}</small></div>
    <button data-navact="rename">重命名（仅软件显示名）</button>
    <div class="nav-menu-sep"></div>
    <button data-navact="up" ${lv === 1 ? 'disabled' : ''}>提升为一级导航</button>
    <button data-navact="down" ${lv === 2 ? 'disabled' : ''}>移到本地库（二级）</button>
    <button data-navact="move">移动至其他位置…</button>
    <div class="nav-menu-sep"></div>
    <button data-navact="info">查看占据空间</button>
    <button data-navact="locate">打开文件夹位置</button>`;
  document.body.appendChild(m);
  navMenu = m;
  const r = m.getBoundingClientRect();
  Object.assign(m.style, {
    left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px',
    top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px'
  });
}
/* 收藏夹条目右键菜单：重命名 / 新建 / 删除（默认收藏夹内置，只保留新建） */
function openCollectionMenu(id, x, y) {
  closeMenus();
  const c = id ? (state.boot?.collections || []).find(x2 => x2.id === id) : null;
  if (id && !c) return;
  const builtin = !!c?.builtin;
  const m = document.createElement('div');
  m.className = 'nav-menu';
  m.dataset.coll = c ? c.id : '';
  m.innerHTML = c
    ? `<div class="nav-menu-head">${esc(c.name || '收藏夹')}<small>${builtin ? '默认收藏夹（内置，不可重命名或删除）' : '收藏夹 · 右键管理'}</small></div>
       <button data-collact="rename" ${builtin ? 'disabled' : ''}>重命名收藏夹</button>
       <button data-collact="new">新建收藏夹</button>
       <div class="nav-menu-sep"></div>
       <button data-collact="delete" ${builtin ? 'disabled' : ''}>删除收藏夹</button>`
    : `<div class="nav-menu-head">收藏夹<small>管理左侧收藏夹</small></div>
       <button data-collact="new">新建收藏夹</button>`;
  document.body.appendChild(m);
  navMenu = m;
  const r = m.getBoundingClientRect();
  Object.assign(m.style, {
    left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px',
    top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px'
  });
}
document.addEventListener('contextmenu', e => {
  if (e.target.closest?.('#overlay,#reader,.nav-menu')) return;
  // 收藏夹条目与收藏夹标题行优先走收藏夹菜单，绝不落到本地库书库文件夹菜单。
  const coll = e.target.closest?.('[data-collection]');
  const favHead = coll ? null : e.target.closest?.('.nav-item[data-view="favorites"]');
  const nav = (coll || favHead) ? null : e.target.closest?.('[data-navfolder]');
  if (!coll && !favHead && !nav) { closeNavMenu(); return; }
  e.preventDefault(); e.stopPropagation();
  if (coll) openCollectionMenu(coll.dataset.collection, e.clientX, e.clientY);
  else if (favHead) openCollectionMenu('', e.clientX, e.clientY);
  else openNavMenu(nav.dataset.navfolder, e.clientX, e.clientY);
}, true);
document.addEventListener('mousedown', e => {
  if (navMenu && !e.target.closest('.nav-menu')) closeNavMenu();
}, true);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeNavMenu(); }, true);
document.addEventListener('click', e => {
  const cact = e.target.closest?.('[data-collact]');
  if (cact) {
    if (cact.disabled) return;
    e.preventDefault(); e.stopPropagation();
    const id = navMenu?.dataset.coll || '';
    const action = cact.dataset.collact;
    closeNavMenu();
    const flow = window.IceDay?.actionsCollection || {};
    if (action === 'new') return flow.newCollectionFlow?.();
    if (action === 'rename') return flow.renameCollectionFlow?.(id);
    if (action === 'delete') return flow.deleteCollectionFlow?.(id);
    return;
  }
  const act = e.target.closest?.('[data-navact]');
  if (!act || act.disabled) return;
  e.preventDefault(); e.stopPropagation();
  const p = navMenu?.dataset.path || '';
  const action = act.dataset.navact;
  closeNavMenu();
  navAction(action, p).catch(err => toast(err.message || '操作失败'));
}, true);

async function refreshFolderNav() { await bootstrap(); renderNav(); }
async function navAction(action, p) {
  if (action === 'rename') {
    const f = (state.boot?.folders || []).find(x => x.path === p);
    promptModal('重命名书库', '软件中显示的名称（不会改动磁盘文件夹真实名称）', f?.name || pathName(p), async v => {
      try {
        await api('/api/library/rename', { method: 'POST', body: { path: p, name: v } });
        await refreshFolderNav();
        if (state.view === 'folder' && state.folderPath === p) render();
        toast('显示名称已更新：' + v);
      } catch (e) { toast(e.message); }
    });
    return;
  }
  if (action === 'up' || action === 'down') {
    const level = action === 'up' ? 1 : 2;
    await api('/api/library/level', { method: 'POST', body: { path: p, level } });
    await refreshFolderNav();
    toast(level === 1 ? '已提升为一级书库' : '已移为本地库下的二级书库');
    return;
  }
  if (action === 'move') {
    const pick = await api('/api/fs/pick-folder', { method: 'POST', body: {} });
    if (pick.canceled || !pick.path) return;
    const yes = await askConfirm('移动书库文件夹', '<div style="font-size:13px;color:#666;line-height:1.9">' +
      `把 <b>${esc(p)}</b> 整体移动到 <b>${esc(pick.path)}</b> 下：磁盘文件夹名保持不变，软件里所有作品路径、封面路径会自动同步。<br>移动后原位置将不再有这个文件夹。</div>`, '确认移动');
    if (!yes) return;
    const r = await api('/api/library/move', { method: 'POST', body: { path: p, parent: pick.path } });
    await bootstrap();
    if (state.folderPath === p || state.folderPath.startsWith(p + '\\') || state.folderPath.startsWith(p + '/')) go('library');
    else { renderNav(); await render(); }
    toast(`已移动到 ${r.path}，同步 ${r.moved} 部作品`);
    return;
  }
  if (action === 'info') {
    // 占用体积分片遍历磁盘：立刻显示转圈加载页与「取消」，点取消立即中断统计，不弹属性窗。
    const token = makeCancelToken();
    const r = await withBusy(api('/api/library/info', { method: 'POST', body: { path: p, cancelToken: token } }),
      '正在统计占用空间…', true, () => cancelOperation(token));
    if (r.canceled) { toast('已取消统计占用空间'); return; }
    const row = (k, v) => `<div class="pv-row"><span>${k}</span><b>${v}</b></div>`;
    const body = `<div class="hint" style="margin:-4px 0 12px">书库「${esc(r.name)}」的属性（显示名可改，真实文件夹名不变）</div>` +
      row('软件显示名', esc(r.name)) + row('真实文件夹名', esc(r.realName)) +
      row('导航层级', r.level === 1 ? '一级（顶层导航）' : '二级（本地库下）') +
      row('收录作品', r.comics + ' 部') +
      row('占用空间', r.exists ? fmtBytes(r.bytes) + (r.truncated ? '（部分统计）' : '') : '文件夹已不存在') +
      row('文件 / 子目录', r.exists ? r.files + ' 个文件 / ' + r.dirs + ' 个子目录' : '—') +
      `<div class="form-row" style="margin-top:12px"><label>磁盘路径</label><input type="text" id="navInfoPath" readonly value="${esc(r.path)}"></div>` +
      (r.error ? `<div class="hint">部分目录无法读取：${esc(r.error)}</div>` : '');
    modal('书库属性', body, `<span class="spacer"></span><button class="btn" id="navInfoCopy">复制路径</button><button class="btn primary" id="navInfoOpen">打开文件位置</button><button class="btn" data-close>关闭</button>`, true);
    $('#navInfoCopy').onclick = async () => {
      try { await navigator.clipboard.writeText(r.path); toast('路径已复制'); }
      catch (_) { $('#navInfoPath').select(); document.execCommand?.('copy'); toast('路径已复制'); }
    };
    $('#navInfoOpen').onclick = async () => {
      try { await api('/api/library/reveal', { method: 'POST', body: { path: p } }); }
      catch (e) { toast(e.message); }
    };
    return;
  }
  if (action === 'locate') {
    await api('/api/library/reveal', { method: 'POST', body: { path: p } });
    toast('已在文件管理器中定位');
  }
}

/* 左键按住框选 */
let boxSel = null, suppressClick = false;
document.addEventListener('mousedown', e => {
  if (!state.selectMode || e.button !== 0 || !e.target.closest('#content')) return;
  if (e.target.closest('button,input,.delete-bar,#overlay,#reader')) return;
  boxSel = { x: e.clientX, y: e.clientY, active: false };
  e.preventDefault();
});
document.addEventListener('mousemove', e => {
  if (!boxSel) return;
  if (!boxSel.active && Math.hypot(e.clientX - boxSel.x, e.clientY - boxSel.y) > 6) {
    boxSel.active = true;
    const d = document.createElement('div'); d.id = 'dragBox'; document.body.appendChild(d);
  }
  if (!boxSel.active) return;
  const r = { l: Math.min(boxSel.x, e.clientX), t: Math.min(boxSel.y, e.clientY),
    w: Math.abs(e.clientX - boxSel.x), h: Math.abs(e.clientY - boxSel.y) };
  const d = $('#dragBox');
  Object.assign(d.style, { left: r.l + 'px', top: r.t + 'px', width: r.w + 'px', height: r.h + 'px' });
  boxSel.rect = r;
});
document.addEventListener('mouseup', () => {
  if (!boxSel) return;
  if (boxSel.active) {
    const r = boxSel.rect;
    document.querySelectorAll('.card.selectable').forEach(el => {
      const b = el.getBoundingClientRect();
      if (b.left < r.l + r.w && b.right > r.l && b.top < r.t + r.h && b.bottom > r.t) state.selected.add(el.dataset.sel);
    });
    updateSelectionUI();
    suppressClick = true;
    setTimeout(() => suppressClick = false, 60);
    $('#dragBox')?.remove();
  }
  boxSel = null;
});
