/* IceDay 前端 · actions-bundle.js
 * 书库动作（合集域）：合集制作/编辑弹窗、分册候选搜索与拖拽排序、保存与解散。
 * 从 library-actions.js 按域拆出；旧全局函数名保持不变，新代码可通过 window.IceDay.actionsBundle 访问。
 */
'use strict';

// 跨域取删除域的作品查找：经 window.IceDay 命名空间调用，避免新增裸全局跨文件调用。
const findComic = id => window.IceDay.actionsDelete.knownComic(id);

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
    const c = findComic(id);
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
  const dragName = d.names?.[d.ids[from]] || findComic(d.ids[from])?.title || d.ids[from];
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
    ghost.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;margin:0;pointer-events:none;z-index:var(--z-drag)`;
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
    if (state.view === 'detail' && state.comicId === d.editId) go('library', {}, true);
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
    go('library', {}, true);
  } catch (e) { toast(e.message); }
}
async function bundleFromSelection() {
  const ids = [...state.selected].filter(id => !findComic(id)?.isBundle);
  if (ids.length < 2) return toast('请至少选择 2 部作品（合集不能套合集）');
  state.selectMode = false; state.selected.clear();
  await openBundleEditor('');
  state.bundleDraft.ids = ids;
  paintBundleChosen();
}

// P3 前端边界：新代码使用 window.IceDay.<域> 命名空间；旧全局函数保留兼容。
window.IceDay = window.IceDay || {};
window.IceDay.actionsBundle = {
  openBundleEditor, loadBundleCandidates, paintBundleEditor, paintBundleChosen,
  setupBundleDrag, startBundleRowDrag, paintBundleCandidates, saveBundle, dissolveCurrentBundle, bundleFromSelection
};
