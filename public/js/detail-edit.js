/* IceDay 前端 · detail-edit.js
 * 详情编辑模式：封面旋转/镜像/右侧拖拽宽度、标签批量删除、勾选编辑。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/** 把后端返回的旋转/镜像同步到所有本地缓存池：knownComic 会优先命中 state.comics，
 *  不同步的话第二次点击仍按旧值计算，表现成「按钮只能用一次」。 */
function syncCoverTransform(id, rotate, mirror) {
  const pools = [state.comics, state.detail?.id === id ? [state.detail] : [],
    ...Object.values(state.home || {}).filter(Array.isArray), state.profile?.favorites || []];
  for (const p of pools) for (const c of (p || [])) {
    if (c && c.id === id) { c.coverRotate = rotate; c.coverMirror = mirror; }
  }
}
/** 调整封面方向：左右转各按 90° 步进并循环，镜像按钮独立开关；保存到作品记录。 */
async function setCoverTransform(id, patch) {
  try {
    const r = await api('/api/comics/' + encodeURIComponent(id) + '/cover', { method: 'POST', body: patch });
    syncCoverTransform(id, r.rotate, !!r.mirror);
    await go('detail', { comicId: id }, true);
    toast('封面方向已更新');
  } catch (e) { toast('调整失败：' + (e.message || '未知错误')); }
}

/* ---------------- 详情：编辑模式（封面缩放 + 标签批量编辑） ---------------- */
/** 编辑模式的宽度钳制：160–1200px，与后端 /cover 的保存范围一致。 */
function clampCoverW(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.max(160, Math.min(1200, Math.round(n))) : 0;
}
/** 当前窗口下封面列能真正变宽的上限：留够信息栏最小可读宽度，
 *  否则手柄继续往右拖也没有视觉变化（死区），甚至把信息栏挤成 0 宽。 */
function maxCoverWidth() {
  const content = $('#content'), detail = document.querySelector('#content .detail');
  if (!content) return 1200;
  const cs = getComputedStyle(content);
  const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const gap = parseFloat(detail ? getComputedStyle(detail).columnGap : 0) || 30;
  // 合集是三栏（封面 + 分册 + 信息栏），旧公式只按普通作品两栏预留 280px，
  // 合集会被多挤出 280px + 一道 gap，信息栏压到很窄，进而触发下游的降宽回拉造成闪烁。
  const bundle = !!(detail?.classList.contains('has-bundle') || state.detail?.isBundle);
  // 多话作品宽屏右侧有常驻章节目录栏（252px + gap），编辑拉封面宽度时一并预留；
  // ≤1280px 时目录栏已折到整行，不再占用列宽。
  const chapterSide = !bundle && !!detail?.classList.contains('has-chapters') && window.innerWidth > 1280;
  const reserve = bundle ? gap * 2 + 280 + 340 : gap + 280 + (chapterSide ? 252 + gap : 0);
  return Math.max(160, Math.min(1200, Math.floor(content.clientWidth - pad - reserve)));
}
/** 超宽封面 / 旋转态尺寸：按「当前封面列实际宽度」重算 --cov-rot-w 与比例。
 *  编辑模式拖动宽度时也要调用，否则旋转过的封面尺寸停在拖动前的旧值上。 */
function syncCoverGeometry(detail, knownWidth) {
  const cover = detail?.querySelector(':scope > .detail-cover');
  if (!cover) return;
  const img = cover.querySelector(':scope > img, :scope .bundle-sheet.sheet-0');
  const w = img?.naturalWidth, h = img?.naturalHeight;
  if (!w || !h) return;
  const ratio = w / h;
  const rot = coverState(state.detail).rot;
  const shown = (rot === 90 || rot === 270) ? 1 / ratio : ratio;
  detail.classList.toggle('wide-cover', shown > 1.1);
  const sRatio = String(shown);
  if (detail.style.getPropertyValue('--wide-cover-ratio') !== sRatio)
    detail.style.setProperty('--wide-cover-ratio', sRatio);
  // 拖动时直接传刚写入的宽度，避免这里 read 触发强制同步重排（写→读→写是掉帧/闪烁的根源）。
  const availW = Number.isFinite(knownWidth) && knownWidth > 0
    ? knownWidth : cover.getBoundingClientRect().width;
  // 注意：CSS 变量值是 "340px"，Number() 会得到 NaN，必须用 parseFloat。
  const customW = parseFloat(detail.style.getPropertyValue('--cov-w')) || 0;
  const cap = customW || (detail.classList.contains('wide-cover') ? 470 : 340);
  const rotW = availW > 0 ? Math.min(cap, availW / shown) : cap;
  const sRotW = rotW.toFixed(2) + 'px';
  if (detail.style.getPropertyValue('--cov-rot-w') !== sRotW)
    detail.style.setProperty('--cov-rot-w', sRotW);
}
let coverWidthRaf = 0, coverWidthPending = null;
/** 立即落地一次待应用的宽度（拖动结束时调用，避免最后一帧被丢掉）。 */
function flushCoverWidth() {
  if (coverWidthRaf) { cancelAnimationFrame(coverWidthRaf); coverWidthRaf = 0; }
  if (coverWidthPending) { const p = coverWidthPending; coverWidthPending = null; applyDetailCoverWidth(p); }
}
/** 更新封面宽度样式：只在值真的变化时写 DOM，减少整页重排。 */
function applyDetailCoverWidth({ eff }) {
  const detail = document.querySelector('#content .detail.editing');
  if (!detail) return;
  const cur = detail.style.getPropertyValue('--cov-w');
  if (eff) {
    if (cur !== eff + 'px') detail.style.setProperty('--cov-w', eff + 'px');
  } else if (cur) detail.style.removeProperty('--cov-w');
  detail.classList.toggle('custom-w', !!eff);
  // 这里绝不再「实测信息栏宽度后回拉 --cov-w」：写入样式紧接着读 getBoundingClientRect
  // 会强制同步重排；上限统一由 maxCoverWidth() 在 setDetailCoverWidth 里一次算准，此函数只负责落地。
  syncCoverGeometry(detail, eff);
}
/** 封面宽度：编辑模式里只改草稿和即时样式，点「完成编辑」才落盘。
 *  一帧内的多次 pointermove 合并成一次样式更新，避免每步整页重排导致闪烁。 */
function setDetailCoverWidth(v) {
  const w = clampCoverW(v);
  if (!state.detailEditing || !state.detailDraft) return;
  const eff = w ? Math.min(w, maxCoverWidth()) : 0;
  if (state.detailDraft.width === eff && !coverWidthPending) return;
  state.detailDraft.width = eff;
  coverWidthPending = { eff };
  if (coverWidthRaf) return;
  coverWidthRaf = requestAnimationFrame(() => {
    coverWidthRaf = 0;
    const p = coverWidthPending; coverWidthPending = null;
    if (p) applyDetailCoverWidth(p);
  });
}
function toggleDetailEdit() {
  if (state.detailEditing) return saveDetailEdit();
  if (!state.detail || state.detail.lost) return toast('失联作品无法编辑');
  state.detailEditing = true;
  state.detailEditId = null; // 强制重新取草稿
  return render();
}
function cancelDetailEdit() {
  state.detailEditing = false; state.detailEditId = null; state.detailDraft = null; state.detailPicked = null;
  return render();
}
const DETAIL_PICK_FIELDS = ['works', 'characters', 'tags', 'authors'];
/** "完成编辑"：保存作品名与封面宽度并退出；标签删除在勾选时就已即时落库。 */
async function saveDetailEdit() {
  const c = state.detail, draft = state.detailDraft;
  if (!c || !draft) return cancelDetailEdit();
  const width = clampCoverW(draft.width);
  const title = String(draft.title ?? '').trim();
  if (!c.isBundle && !title) return toast('作品名不能为空');
  let renamedFolder = false;
  try {
    if (!c.isBundle && title !== c.title) {
      const r = await api('/api/comics/' + encodeURIComponent(c.id) + '/meta',
        { method: 'POST', body: { title, renameFolder: true } });
      renamedFolder = !!r?.renamedFolder;
    }
    if (width !== (Number(c.coverW) || 0)) {
      await api('/api/comics/' + encodeURIComponent(c.id) + '/cover',
        { method: 'POST', body: { width: width || null } });
    }
    state.detailEditing = false; state.detailEditId = null; state.detailDraft = null; state.detailPicked = null;
    await go('detail', { comicId: c.id }, true);
    toast(renamedFolder ? '编辑完成，作品名与文件夹已更新' : '编辑完成');
  } catch (e) { toast('保存失败：' + (e.message || '未知错误')); }
}
/** 切换一颗标签 chip 的勾选状态，只更新这一颗与计数，不重绘整页。 */
function toggleDetailPick(field, name) {
  if (!state.detailEditing || !state.detailPicked?.[field]) return;
  const set = state.detailPicked[field];
  set.has(name) ? set.delete(name) : set.add(name);
  const chip = document.querySelector(`#content [data-pickfield="${CSS.escape(field)}"][data-picktag="${CSS.escape(name)}"]`);
  if (chip) {
    chip.classList.toggle('on', set.has(name));
    const box = chip.querySelector('.pick-box');
    if (box) box.textContent = set.has(name) ? '✓' : '';
  }
  updateDetailPickCount();
}
function updateDetailPickCount() {
  const n = DETAIL_PICK_FIELDS.reduce((s, f) => s + (state.detailPicked?.[f]?.size || 0), 0);
  const btn = $('#detailPickDelete');
  if (btn) btn.disabled = n === 0;
}
/** 清空当前勾选的标签（不修改书库数据）。 */
function clearDetailPicks() {
  if (!state.detailEditing || !state.detailPicked) return;
  for (const f of DETAIL_PICK_FIELDS) state.detailPicked[f] = new Set();
  document.querySelectorAll('#content [data-picktag]').forEach(chip => {
    chip.classList.remove('on');
    const box = chip.querySelector('.pick-box');
    if (box) box.textContent = '';
  });
  updateDetailPickCount();
}
/** 勾选当前作品四类字段的全部标签（清空由「清空」按钮负责）。 */
function selectAllPicks() {
  if (!state.detailEditing || !state.detailPicked || !state.detail) return;
  const c = state.detail;
  for (const f of DETAIL_PICK_FIELDS) {
    state.detailPicked[f] = new Set(visibleMeta(c[f], f));
  }
  document.querySelectorAll('#content [data-picktag]').forEach(chip => {
    const on = state.detailPicked[chip.dataset.pickfield]?.has(chip.dataset.picktag);
    chip.classList.toggle('on', !!on);
    const box = chip.querySelector('.pick-box');
    if (box) box.textContent = on ? '✓' : '';
  });
  updateDetailPickCount();
}
/**
 * 删除标签前的统一询问：默认只删当前范围；勾选后把值登记为「无效标签」，
 * 由 /api/ignored-tags 把全库其他作品同字段的同名值一起清掉，并防止抓取写回。
 * @param {{field:string,names:string[]}[]} jobs 按字段分组的待删值
 * @param {string} scopeHtml 当前作用域的说明（内部常量，已是安全 HTML）
 * @returns {Promise<{ignore:boolean}|null>} 取消返回 null
 */
function askDeleteTagOptions(jobs, scopeHtml) {
  const label = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
  const rows = jobs.map(({ field, names }) => `<div class="form-row del-tag-row"><label>${esc(label[field] || field)}</label>
    <div class="del-tag-list">${names.map(n => `<span class="chip">${esc(n)}</span>`).join('')}</div></div>`).join('');
  const body = `<div class="hint del-tag-scope">即将从${scopeHtml}删除以下值：</div>
    ${rows}
    <label class="del-ignore-opt" for="delTagIgnore"><input type="checkbox" id="delTagIgnore">
      <span><b>标记为无效标签，并应用到全库其他作品</b>
      <small>勾选后这些值会加入「无效标签库」：全库所有作品在<b>相同字段</b>上的同名值都会被删除，左栏自建标签也会移除，之后抓取不会再写回。可在设置页「无效标签库」解除。</small></span></label>`;
  const count = jobs.reduce((s, j) => s + j.names.length, 0);
  return new Promise(resolve => {
    modal('删除标签', body,
      '<span class="spacer"></span><button class="btn" id="dtCancel">取消</button><button class="btn danger-solid" id="dtOk">确认删除</button>', count <= 4);
    const done = v => { pendingConfirm = null; closeModal(); resolve(v); };
    pendingConfirm = () => done(null);
    $('#dtCancel').onclick = () => done(null);
    $('#dtOk').onclick = () => done({ ignore: !!$('#delTagIgnore')?.checked });
    document.querySelector('.modal-close').onclick = () => done(null);
  });
}
/** 把多个字段的待删值登记为无效标签（顺带全库清理），返回受影响作品数 / 清除条数。 */
async function markTagsIgnored(jobs) {
  let comics = 0, removed = 0;
  for (const { field, names } of jobs) {
    const r = await api('/api/ignored-tags', { method: 'POST', body: { field, names } });
    comics += r.comics || 0; removed += r.removed || 0;
  }
  return { comics, removed };
}
/** 批量删除勾选的标签：普通作品走 /meta 整体写回，合集逐字段走 /bundleMeta remove。 */
async function deletePickedTags() {
  if (!state.detailEditing || !state.detailPicked || !state.detail) return;
  const c = state.detail;
  const jobs = DETAIL_PICK_FIELDS.filter(f => state.detailPicked[f].size).map(f => ({ field: f, names: [...state.detailPicked[f]] }));
  if (!jobs.length) return toast('请先勾选要删除的标签');
  const label = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
  const choice = await askDeleteTagOptions(jobs, c.isBundle ? '<b>这个合集的所有分册</b>' : '<b>这部作品</b>');
  if (!choice) return;
  try {
    let affected = null;
    if (choice.ignore) {
      affected = await markTagsIgnored(jobs);
    } else if (c.isBundle) {
      const url = '/api/comics/' + encodeURIComponent(c.id) + '/bundleMeta';
      for (const { field, names } of jobs) {
        for (const name of names) {
          await api(url, { method: 'POST', body: { op: 'remove', field, value: name } });
        }
      }
    } else {
      const payload = {};
      for (const { field, names } of jobs) {
        const cur = visibleMeta(c[field], field);
        payload[field] = cur.filter(x => !names.some(n => n.toLowerCase() === String(x).toLowerCase()));
      }
      await api('/api/comics/' + encodeURIComponent(c.id) + '/meta', { method: 'POST', body: payload });
    }
    const total = jobs.reduce((s, j) => s + j.names.length, 0);
    for (const f of DETAIL_PICK_FIELDS) state.detailPicked[f].clear();
    await refreshBootMeta(); // 标签库候选来自启动快照，删完要立刻同步
    await go('detail', { comicId: c.id }, true); // 重绘后回到编辑态（state.detailEditing 仍为 true）
    toast(choice.ignore
      ? `删除成功：已标记 ${total} 个无效标签，全库 ${affected.comics} 部作品共清除 ${affected.removed} 处`
      : `删除成功：已删除 ${total} 个${jobs.length === 1 ? label[jobs[0].field] : '标签'}`);
  } catch (e) { toast('删除失败：' + (e.message || '未知错误')); }
}
/** 绑定编辑模式的封面拖拽手柄（每次 render 后调用）；宽度仅通过封面右侧手柄调整。 */
function setupDetailEdit() {
  const titleInput = $('#detailTitleInput');
  if (titleInput) {
    // 作品名输入框随内容伸缩：输入多少就长多少，不横跨整条信息栏。
    const fitTitle = () => {
      const cs = getComputedStyle(titleInput);
      const canvas = fitTitle._canvas || (fitTitle._canvas = document.createElement('canvas'));
      const ctx = canvas.getContext('2d');
      ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
        + (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
      const text = titleInput.value || '';
      const measured = Math.ceil(ctx.measureText(text).width) + pad + 6;
      // 上限取标题行可用宽度（减去右侧按钮组），而不是当前 .detail-title 的宽度（会随输入一起变小）
      const head = titleInput.closest('.detail-head');
      const actions = head?.querySelector('.detail-head-actions');
      const avail = head ? head.clientWidth - (actions ? actions.getBoundingClientRect().width : 0) - 36 : 600;
      const maxW = Math.max(160, avail);
      titleInput.style.width = Math.min(maxW, Math.max(120, measured)) + 'px';
    };
    fitTitle();
    titleInput.oninput = () => {
      fitTitle();
      if (state.detailEditing && state.detailDraft) state.detailDraft.title = titleInput.value;
    };
  }
  const detail = document.querySelector('#content .detail.editing');
  const handle = $('#coverResizeHandle');
  if (!detail || !handle) return;
  let startX = 0, startW = 0;
  handle.onpointerdown = e => {
    e.preventDefault();
    startX = e.clientX;
    // 一律以「当前视觉列宽」起步，草稿值可能被窗口上限钳过，直接用它会导致第一帧跳变。
    startW = Math.round(detail.querySelector('.detail-cover')?.getBoundingClientRect().width) || 340;
    handle.setPointerCapture(e.pointerId);
    detail.classList.add('resizing');
    document.body.classList.add('cover-resizing'); // 拖动期间禁选中，避免蓝底选区闪动
    const move = ev => setDetailCoverWidth(startW + (ev.clientX - startX));
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      detail.classList.remove('resizing');
      document.body.classList.remove('cover-resizing');
      flushCoverWidth();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  };
}
