/* IceDay 前端 · drag.js
 * 卡片/导航项/标签拖拽：拖动收藏、导航排序、标签固定到左栏。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';
const LONG_PRESS_MS = 30; // 所有长按拖动进入阈值统一取书库卡片的 30ms
/* ---------------- 长按卡片拖到侧栏收藏夹 ---------------- */
let cardDrag = null;
function startCardDrag(d) {
  d.active = true;
  suppressClick = true;
  const c = d.kind === 'bookmark' ? d.bmComic : knownComic(d.id);
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost';
  ghost.innerHTML = `${ic.fav}<span>${esc(c?.title || '')}</span><em>${d.kind === 'bookmark'
    ? (d.bmComic?.inBundleId ? '该作品在合集里，不能单独收藏' : '拖到左侧收藏夹收藏')
    : d.noMerge ? '拖到左侧收藏夹收藏' : cardDragHint(d.id, '')}</em>`;
  document.body.appendChild(ghost);
  d.ghost = ghost;
  document.body.classList.add('card-dragging');
  $('.sidebar').classList.remove('collapsed');
  state.expanded.favorites = true;
  renderNav();
  Object.assign(ghost.style, { left: (d.x + 14) + 'px', top: (d.y + 14) + 'px' });
  if ((state.boot?.collections || []).length < 2) toast('先点侧栏「收藏夹」旁的 + 新建一个收藏夹');
}
function cancelCardDrag() {
  const d = cardDrag;
  if (!d) return;
  clearTimeout(d.timer); cardDrag = null;
  if (!d.active) return;
  d.ghost?.remove();
  document.body.classList.remove('card-dragging');
  document.querySelectorAll('.drop-target').forEach(x => x.classList.remove('drop-target'));
  document.querySelectorAll('.card.merge-target').forEach(x => x.classList.remove('merge-target'));
  setTimeout(() => { suppressClick = false; }, 90);
}
/** 拖动提示：随落点变化（收藏夹提示由 mousemove 单独给；卡片/合集落点说明这次松手会怎么合并）。 */
function cardDragHint(sourceId, targetId) {
  if (!targetId) return '拖到左侧收藏夹收藏，或拖到作品/合集上合并';
  const src = knownComic(sourceId);
  const dst = knownComic(targetId);
  if (src?.isBundle && dst?.isBundle) return '松手叠到它上面（这组合集排在它前面）';
  if (src?.isBundle) return '松手叠到它上面（这组合集排在它前面）';
  if (dst?.isBundle) return '松手叠到它上面（排在这个合集最前）';
  return '松手叠到它上面，合并为合集';
}
/** 松手在另一张卡片/合集上：交给后端一次完成合并（只改合集归属，不删除任何作品或文件）。 */
async function applyCardMerge(sourceId, targetId) {
  try {
    const r = await api('/api/bundles/merge', { method: 'POST', body: { sourceId, targetId } });
    await bootstrap();
    toast(r.message || '已合并为合集');
  } catch (e) { toast(e.message); }
}
async function applyCardDrag(id, collectionId, extraComic) {
  // 书签页的 comic 是数据快照（带 favorite/collectionId/inBundleId），优先用它判断收藏/移动。
  const c = extraComic || knownComic(id) || null;
  if (c?.inBundleId) return toast('这部作品在合集里，不能单独收藏；请对合集操作');
  if (c?.favorite && (c.collectionId || 'default') === collectionId) return toast('作品已在该收藏夹');
  try {
    if (c?.favorite) await api('/api/comics/move', { method: 'POST', body: { ids: [id], collectionId } });
    else await api(`/api/comics/${id}/favorite`, { method: 'POST', body: { value: true, collectionId } });
    await bootstrap();
    const name = state.boot.collections.find(x => x.id === collectionId)?.name || '';
    toast(`已${c?.favorite ? '移动' : '收藏'}到「${name}」`);
  } catch (e) { toast(e.message); }
}
let navDrag = null;
let collDrag = null; // 左栏收藏夹条目长按拖动排序
let tagPinDrag = null; // 详情页标签长按拖到左栏「我的标签」
let tagSortDrag = null; // 左栏「我的标签」内部长按拖动排序
document.addEventListener('mousedown', e => {
  if (e.button !== 0 || state.selectMode) return;
  // 左栏「我的标签」芯片：长按拖动排序（避开 × 删除按钮）。
  const tagChip = e.target.closest('#tagList .tag-chip[data-tagkey]');
  if (tagChip && !e.target.closest('.x')) {
    const d = { key: tagChip.dataset.tagkey, x: e.clientX, y: e.clientY, active: false, over: '', after: false, moved: false };
    d.timer = setTimeout(() => startTagSortDrag(d), LONG_PRESS_MS);
    tagSortDrag = d;
    return;
  }
  // 详情页标签：长按后可拖到左栏做快捷入口（避开删除 × 与编辑态勾选 chip）。
  const chip = e.target.closest('.chip[data-searchtag]');
  if (chip && !e.target.closest('.chip-del,.chip-edit,.chip.pick')) {
    const d = { tag: chip.dataset.searchtag, field: chip.dataset.kind || 'tags', x: e.clientX, y: e.clientY, active: false, over: false, moved: false };
    d.timer = setTimeout(() => startTagPinDrag(d), LONG_PRESS_MS);
    tagPinDrag = d;
    return;
  }
  // 左栏收藏夹条目：长按拖动排序（避开条目里的删除 ×）。
  const collEl = e.target.closest('.nav-subs-favorites [data-collection]');
  if (collEl && !e.target.closest('.nav-del')) {
    if (e.target.closest('#overlay,#reader,.recycle-row,.delete-bar')) return;
    const d = { id: collEl.dataset.collection, x: e.clientX, y: e.clientY, active: false, over: '', after: false, moved: false };
    d.timer = setTimeout(() => startCollDrag(d), LONG_PRESS_MS);
    collDrag = d;
    return;
  }
  // 书库导航项本身是 button，必须先于下面的 button 排除判断处理。
  const nav = e.target.closest('[data-navfolder]');
  if (nav) {
    if (e.target.closest('#overlay,#reader,.recycle-row,.delete-bar')) return;
    const d = { path: nav.dataset.navfolder, x: e.clientX, y: e.clientY, active: false, over: '', after: false, moved: false };
    d.timer = setTimeout(() => startNavDrag(d), LONG_PRESS_MS);
    navDrag = d;
    return;
  }
  if (e.target.closest('button,input,select,#overlay,#reader,.recycle-row,.delete-bar')) return;
  // 书签页（卡片墙 .bm-card / 列表 .bm-row）：长按后拖到左栏收藏夹，拖的是书签对应的作品。
  // 失联 / 记录已移除的书签不参与拖拽，点击行为保持不变。
  const bmEl = e.target.closest('.bm-card,.bm-row');
  if (bmEl) {
    const bmId = bmEl.querySelector('[data-bmread]')?.dataset.bmread || '';
    const bm = (state.bookmarks?.items || []).find(x => x.id === bmId);
    const bc = bm?.comic;
    if (!bm || !bc || bc.lost) return;
    const d = { kind: 'bookmark', bmId, bmComic: bc, id: bm.comicId, x: e.clientX, y: e.clientY, active: false, target: '', mergeTarget: '' };
    d.timer = setTimeout(() => startCardDrag(d), LONG_PRESS_MS);
    cardDrag = d;
    return;
  }
  // 阅读历史 / 抓取失败库 / 重复检视库卡片：没有 data-read，只支持拖到左栏收藏夹，不参与合并。
  const plain = e.target.closest('.card[data-drag-card]');
  if (plain) {
    const id = plain.dataset.dragCard || '';
    if (!id) return;
    const c = knownComic(id);
    if (c?.lost) return;
    const d = { id, x: e.clientX, y: e.clientY, active: false, target: '', mergeTarget: '', noMerge: true };
    d.timer = setTimeout(() => startCardDrag(d), LONG_PRESS_MS);
    cardDrag = d;
    return;
  }
  const card = e.target.closest('.card[data-read]');
  if (!card) return;
  const d = { id: card.dataset.read, x: e.clientX, y: e.clientY, active: false, target: '', mergeTarget: '' };
  d.timer = setTimeout(() => startCardDrag(d), LONG_PRESS_MS);
  cardDrag = d;
});
document.addEventListener('mousemove', e => {
  const d = cardDrag;
  if (!d) return;
  if (!d.active) {
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 14) { clearTimeout(d.timer); cardDrag = null; }
    return;
  }
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) d.moved = true;
  Object.assign(d.ghost.style, { left: (e.clientX + 14) + 'px', top: (e.clientY + 14) + 'px' });
  document.querySelectorAll('.drop-target').forEach(x => x.classList.remove('drop-target'));
  document.querySelectorAll('.card.merge-target').forEach(x => x.classList.remove('merge-target'));
  const under = document.elementFromPoint(e.clientX, e.clientY);
  let el = under?.closest('[data-collection]');
  if (!el && under?.closest('.nav-subs-favorites')) {
    const items = [...document.querySelectorAll('.nav-subs-favorites [data-collection]')];
    for (const x of items) if (!el || Math.abs(x.getBoundingClientRect().top + x.getBoundingClientRect().height / 2 - e.clientY)
      < Math.abs(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2 - e.clientY)) el = x;
  }
  d.mergeTarget = '';
  if (el) { el.classList.add('drop-target'); d.target = el.dataset.collection; }
  else {
    d.target = '';
    // 书签只支持拖到收藏夹，不参与作品/合集合并落点。
    if (d.kind === 'bookmark') { const em0 = d.ghost?.querySelector('em'); if (em0) em0.textContent = d.bmComic?.inBundleId ? '该作品在合集里，不能单独收藏' : '拖到左侧收藏夹收藏'; return; }
    // 阅读历史/失败库/检视库卡片同样只支持收藏夹落点。
    if (d.noMerge) { const em0 = d.ghost?.querySelector('em'); if (em0) em0.textContent = '拖到左侧收藏夹收藏'; return; }
    // 卡片落点：只认 #content 里带 data-read 的正常/合集卡片（失联卡片、选择模式、推荐位都不参与），排除拖动自身。
    const cardEl = under?.closest('#content .card[data-read]');
    const tid = cardEl?.dataset.read || '';
    if (tid && tid !== d.id) { cardEl.classList.add('merge-target'); d.mergeTarget = tid; }
  }
  const em = d.ghost?.querySelector('em');
  if (em) em.textContent = d.target ? '松手放到左侧收藏夹' : cardDragHint(d.id, d.mergeTarget);
});
document.addEventListener('mouseup', () => {
  const d = cardDrag;
  if (!d) return;
  clearTimeout(d.timer); cardDrag = null;
  if (!d.active) return;
  d.ghost?.remove();
  document.body.classList.remove('card-dragging');
  document.querySelectorAll('.drop-target').forEach(x => x.classList.remove('drop-target'));
  document.querySelectorAll('.card.merge-target').forEach(x => x.classList.remove('merge-target'));
  const target = d.target;
  const mergeTarget = d.mergeTarget || '';
  // 长按阈值很短：若只是按住后原地松手（没真正拖动），仍按普通点击处理，避免吃掉「打开阅读」
  if (!d.moved && !target && !mergeTarget) { suppressClick = false; return; }
  setTimeout(() => { suppressClick = false; }, 90);
  if (target) applyCardDrag(d.id, target, d.kind === 'bookmark' ? d.bmComic : null);
  else if (mergeTarget) applyCardMerge(d.id, mergeTarget);
});
document.addEventListener('dragstart', e => { if (cardDrag || navDrag || collDrag || tagSortDrag) e.preventDefault(); });
window.addEventListener('blur', () => { cancelCardDrag(); cancelNavDrag(); cancelCollDrag(); cancelTagSortDrag(); });

/* ---------- 左侧书库导航项：长按拖动排序 ---------- */
function clearNavDropMarks() {
  document.querySelectorAll('[data-navfolder].drop-before,[data-navfolder].drop-after')
    .forEach(el => el.classList.remove('drop-before', 'drop-after'));
  document.querySelectorAll('#navMain .nav-row.drop-as-sub').forEach(el => el.classList.remove('drop-as-sub'));
}
function endNavDragVisuals(d) {
  d.ghost?.remove();
  document.body.classList.remove('nav-dragging');
  document.querySelectorAll('[data-navfolder]').forEach(el => el.classList.remove('drop-before', 'drop-after', 'dragging'));
  clearNavDropMarks();
}
function startNavDrag(d) {
  d.active = true;
  suppressClick = true;
  const f = (state.boot?.folders || []).find(x => x.path === d.path);
  const name = f?.name || pathName(d.path);
  d.fromLevel = f?.level || 2;
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost nav-drag-ghost';
  ghost.innerHTML = `${ic.folder}<span>${esc(name)}</span><em>${d.fromLevel === 1 ? '一级' : '二级'} · 拖动调整顺序/层级</em>`;
  document.body.appendChild(ghost);
  d.ghost = ghost;
  document.body.classList.add('nav-dragging');
  // 折叠时先展开，保证排序目标可见；DOM 重建无妨，后面只按 data-navfolder 定位
  if (!state.expanded.library) { state.expanded.library = true; renderNav(); }
  document.querySelectorAll('[data-navfolder]').forEach(el => {
    if (el.dataset.navfolder === d.path) el.classList.add('dragging');
  });
  Object.assign(ghost.style, { left: (d.x + 14) + 'px', top: (d.y + 14) + 'px' });
}
function cancelNavDrag() {
  const d = navDrag;
  if (!d) return;
  clearTimeout(d.timer); navDrag = null;
  if (!d.active) return;
  endNavDragVisuals(d);
  setTimeout(() => { suppressClick = false; }, 90);
}
async function applyNavDrag(d) {
  const folders = state.boot?.folders || [];
  const list = folders.map(f => f.path);
  if (!list.includes(d.path) || !d.over || d.over === d.path) return;
  const levels = new Map(folders.map(f => [f.path, f.level || 2]));
  const rest = list.filter(p => p !== d.path);
  const level = [1, 2].includes(d.level) ? d.level : (levels.get(d.path) || 2);
  let idx = -1;
  if (d.over.startsWith('@')) {
    // 拖到「本地库」标题/二级区域 = 收回二级；拖到导航空白处 = 提升一级
    if (d.over === '@library') {
      idx = rest.findIndex(p => (levels.get(p) || 2) === 2);
      if (idx < 0) idx = rest.length;
    } else idx = rest.length;
  } else {
    const at = rest.indexOf(d.over);
    if (at >= 0) idx = at + (d.after ? 1 : 0);
  }
  if (idx < 0) return;
  rest.splice(idx, 0, d.path);
  const items = rest.map(p => ({ path: p, level: p === d.path ? level : (levels.get(p) || 2) }));
  const unchanged = folders.every((f, i) => f.path === items[i].path && (f.level || 2) === items[i].level);
  if (unchanged) return;
  try {
    await api('/api/library/reorder', { method: 'POST', body: { items } });
    await bootstrap();
    renderNav();
    toast(level !== (d.fromLevel || 2)
      ? (level === 1 ? '已提升为一级书库' : '已移为本地库下的二级书库')
      : '书库顺序已保存');
  } catch (e) { toast(e.message); renderNav(); }
}
document.addEventListener('mousemove', e => {
  const d = navDrag;
  if (!d) return;
  if (!d.active) {
    // 长按未满就大幅移动：视为普通点击/划过，取消拖拽
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 14) { clearTimeout(d.timer); navDrag = null; }
    return;
  }
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) d.moved = true;
  Object.assign(d.ghost.style, { left: (e.clientX + 14) + 'px', top: (e.clientY + 14) + 'px' });
  clearNavDropMarks();
  d.over = ''; d.after = false; d.level = 0;
  const under = document.elementFromPoint(e.clientX, e.clientY);
  const el = under?.closest?.('[data-navfolder]');
  if (el) {
    const r = el.getBoundingClientRect();
    d.over = el.dataset.navfolder;
    d.level = Number(el.dataset.navlevel) || 2;
    d.after = e.clientY > r.top + r.height / 2;
    if (d.over !== d.path) el.classList.add(d.after ? 'drop-after' : 'drop-before');
  } else if (under?.closest?.('[data-view="library"],.nav-subs-library')) {
    d.over = '@library'; d.level = 2;
    const row = document.querySelector('#navMain [data-view="library"]')?.closest('.nav-row');
    row?.classList.add('drop-as-sub');
  } else if (under?.closest?.('#navMain')) {
    d.over = '@nav'; d.level = 1;
  }
  if (d.ghost?.querySelector('em')) {
    const lv = [1, 2].includes(d.level) ? d.level : (d.fromLevel || 2);
    d.ghost.querySelector('em').textContent = lv !== (d.fromLevel || 2)
      ? (lv === 1 ? '→ 提升为一级' : '→ 收回二级') : '拖动调整顺序/层级';
  }
});
document.addEventListener('mouseup', () => {
  const d = navDrag;
  if (!d) return;
  clearTimeout(d.timer); navDrag = null;
  if (!d.active) return; // 长按未满松手：按普通点击处理
  endNavDragVisuals(d);
  // 长按后原地松手（没真正拖动）：仍按普通点击打开书库
  if (!d.moved && !d.over) { suppressClick = false; return; }
  setTimeout(() => { suppressClick = false; }, 90);
  if (d.over) applyNavDrag(d);
});

/* ---------- 左侧收藏夹条目：长按拖动排序 ---------- */
function clearCollDropMarks() {
  document.querySelectorAll('.nav-subs-favorites [data-collection].drop-before,.nav-subs-favorites [data-collection].drop-after')
    .forEach(el => el.classList.remove('drop-before', 'drop-after'));
}
function endCollDragVisuals(d) {
  d.ghost?.remove();
  document.body.classList.remove('coll-dragging');
  document.querySelectorAll('.nav-subs-favorites [data-collection]').forEach(el => el.classList.remove('drop-before', 'drop-after', 'dragging'));
}
function startCollDrag(d) {
  d.active = true;
  suppressClick = true;
  const c = (state.boot?.collections || []).find(x => x.id === d.id);
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost nav-drag-ghost';
  ghost.innerHTML = `${ic.fav}<span>${esc(c?.name || '收藏夹')}</span><em>拖动调整收藏夹顺序</em>`;
  document.body.appendChild(ghost);
  d.ghost = ghost;
  document.body.classList.add('coll-dragging');
  if (!state.expanded.favorites) { state.expanded.favorites = true; renderNav(); }
  document.querySelectorAll('.nav-subs-favorites [data-collection]').forEach(el => {
    if (el.dataset.collection === d.id) el.classList.add('dragging');
  });
  Object.assign(ghost.style, { left: (d.x + 14) + 'px', top: (d.y + 14) + 'px' });
}
async function applyCollDrag(d) {
  const cols = state.boot?.collections || [];
  const list = cols.map(c => c.id);
  if (!list.includes(d.id) || !d.over || d.over === d.id) return;
  const rest = list.filter(id => id !== d.id);
  const at = rest.indexOf(d.over);
  if (at < 0) return;
  rest.splice(at + (d.after ? 1 : 0), 0, d.id);
  if (rest.every((id, i) => id === list[i])) return;
  try {
    const r = await api('/api/collections/reorder', { method: 'POST', body: { ids: rest } });
    state.boot.collections = r.collections || [];
    renderNav();
    toast('收藏夹顺序已保存');
  } catch (e) { toast(e.message); renderNav(); }
}
function cancelCollDrag() {
  const d = collDrag;
  if (!d) return;
  clearTimeout(d.timer); collDrag = null;
  if (!d.active) return;
  endCollDragVisuals(d);
  setTimeout(() => { suppressClick = false; }, 90);
}
document.addEventListener('mousemove', e => {
  const d = collDrag;
  if (!d) return;
  if (!d.active) {
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 14) { clearTimeout(d.timer); collDrag = null; }
    return;
  }
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) d.moved = true;
  Object.assign(d.ghost.style, { left: (e.clientX + 14) + 'px', top: (e.clientY + 14) + 'px' });
  clearCollDropMarks();
  d.over = ''; d.after = false;
  const under = document.elementFromPoint(e.clientX, e.clientY);
  const el = under?.closest?.('.nav-subs-favorites [data-collection]');
  if (el) {
    const r = el.getBoundingClientRect();
    d.over = el.dataset.collection;
    d.after = e.clientY > r.top + r.height / 2;
    if (d.over !== d.id) el.classList.add(d.after ? 'drop-after' : 'drop-before');
  }
});
document.addEventListener('mouseup', () => {
  const d = collDrag;
  if (!d) return;
  clearTimeout(d.timer); collDrag = null;
  if (!d.active) return;
  endCollDragVisuals(d);
  if (!d.moved && !d.over) { suppressClick = false; return; }
  setTimeout(() => { suppressClick = false; }, 90);
  if (d.over) applyCollDrag(d);
});

/* ---------- 详情页标签 → 左栏快捷入口 / 其它标签字段（长按拖动） ---------- */
// 四个可互相拖放的标签字段（详情页 .field[data-tagfield]）；禁漫号等非标签字段不参与。
// 拖到其它标签字段＝移动（来源字段移除）；拖到左栏「我的标签」＝固定快捷入口（不影响作品字段）。
const TAG_FIELD_FULL = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
function startTagPinDrag(d) {
  d.active = true;
  suppressClick = true;
  const kind = PIN_FIELD_LABEL[d.field] || '标签';
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost nav-drag-ghost tag-pin-ghost';
  ghost.innerHTML = `<em>${kind}</em><span>${esc(d.tag)}</span><small>拖到「我的标签」固定；拖到其它字段移动</small>`;
  document.body.appendChild(ghost);
  d.ghost = ghost;
  document.body.classList.add('tag-pin-dragging');
  Object.assign(ghost.style, { left: (d.x + 14) + 'px', top: (d.y + 14) + 'px' });
}
function endTagPinDragVisuals(d) {
  d.ghost?.remove();
  document.body.classList.remove('tag-pin-dragging');
  $('#tagSection')?.classList.remove('tag-pin-target');
  document.querySelectorAll('.field.tag-field-target').forEach(x => x.classList.remove('tag-field-target'));
}
function cancelTagPinDrag() {
  const d = tagPinDrag;
  if (!d) return;
  clearTimeout(d.timer); tagPinDrag = null;
  if (!d.active) return;
  endTagPinDragVisuals(d);
  setTimeout(() => { suppressClick = false; }, 90);
}
document.addEventListener('mousemove', e => {
  const d = tagPinDrag;
  if (!d) return;
  if (!d.active) {
    // 长按未满就大幅移动：当普通点击/划过，取消拖拽（让 chip 正常点开搜索）
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 14) { clearTimeout(d.timer); tagPinDrag = null; }
    return;
  }
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) d.moved = true;
  Object.assign(d.ghost.style, { left: (e.clientX + 14) + 'px', top: (e.clientY + 14) + 'px' });
  const under = document.elementFromPoint(e.clientX, e.clientY);
  d.over = !!(under && under.closest('#tagSection'));
  // 其它标签字段落点：只能拖到「不同于来源字段」的那三个字段行上。
  const fieldEl = under ? under.closest('.field[data-tagfield]') : null;
  const target = fieldEl && fieldEl.dataset.tagfield !== d.field ? fieldEl.dataset.tagfield : '';
  d.overField = target;
  document.querySelectorAll('.field.tag-field-target').forEach(x => { if (!target || x !== fieldEl) x.classList.remove('tag-field-target'); });
  if (target && fieldEl) fieldEl.classList.add('tag-field-target');
  $('#tagSection')?.classList.toggle('tag-pin-target', d.over);
  const small = d.ghost?.querySelector('small');
  if (small) small.textContent = target ? `松手从「${TAG_FIELD_FULL[d.field] || d.field}」移到「${TAG_FIELD_FULL[target] || target}」`
    : d.over ? '松手即建立快捷入口' : '拖到「我的标签」固定；拖到其它字段移动';
});
/** 把标签从来源字段剪切到另一个标签字段（来源字段不再保留）。
 *  先加进目标字段，确认成功（未被无效标签库拦截）后才从来源字段移除；
 *  目标已有同名标签时跳过添加、只移除来源；目标拒绝/失败时来源保持不动。
 *  普通作品走 /meta 整字段保存（来源被删值自动登记 excludedMeta）；
 *  合集走 /bundleMeta 的 add → remove，同步到所有分册。 */
async function moveTagToField(toField, tag, fromField) {
  const toLabel = TAG_FIELD_FULL[toField] || toField;
  const fromLabel = TAG_FIELD_FULL[fromField] || fromField || '原字段';
  const c = state.detail;
  if (!c || state.view !== 'detail') return;
  const key = x => String(x).trim().toLowerCase();
  const k = key(tag);
  const src = Array.isArray(c[fromField]) ? c[fromField] : [];
  const cur = Array.isArray(c[toField]) ? c[toField] : [];
  const inSource = src.some(x => key(x) === k);
  const alreadyTo = cur.some(x => key(x) === k);
  if (alreadyTo && !inSource) { toast(`这部作品已经有这个${toLabel}了：${tag}`); return; }
  try {
    // 1) 目标字段还没有：先加到目标（失败或按无效标签丢弃则来源不动）。
    if (!alreadyTo) {
      if (c.isBundle) {
        await api(`/api/comics/${encodeURIComponent(c.id)}/bundleMeta`, { method: 'POST', body: { op: 'add', field: toField, value: tag } });
      } else {
        const done = await api(`/api/comics/${encodeURIComponent(c.id)}/meta`, { method: 'POST', body: { [toField]: [...cur, tag] } });
        if (Array.isArray(done?.ignoredDropped) && done.ignoredDropped.length) {
          toast(`「${tag}」已设为无效标签，不能移到${toLabel}（仍保留在${fromLabel}）`);
          return;
        }
      }
    }
    // 2) 目标已确认加上：从来源字段移除（剪切）。
    if (inSource) {
      try {
        if (c.isBundle) {
          await api(`/api/comics/${encodeURIComponent(c.id)}/bundleMeta`, { method: 'POST', body: { op: 'remove', field: fromField, value: tag } });
        } else {
          const rest = src.filter(x => key(x) !== k);
          const done2 = await api(`/api/comics/${encodeURIComponent(c.id)}/meta`, { method: 'POST', body: { [fromField]: rest } });
          if (Array.isArray(done2?.ignoredDropped) && done2.ignoredDropped.length) {
            toast(`已移到${toLabel}，但从${fromLabel}移除时被拦截：${tag}`);
            await refreshDetail();
            return;
          }
        }
      } catch (err) {
        toast(`已加到${toLabel}，但从${fromLabel}移除失败：` + (err.message || '未知错误'));
        await refreshDetail();
        return;
      }
    }
    await refreshDetail();
    if (alreadyTo) toast(`已从${fromLabel}移除「${tag}」（${toLabel}已有）`);
    else if (c.isBundle) toast(`已把「${tag}」移到合集所有分册的${toLabel}（从${fromLabel}移除）`);
    else toast(`已把「${tag}」从${fromLabel}移到${toLabel}`);
  } catch (e) { toast('移动失败：' + (e.message || '未知错误')); }
}
document.addEventListener('mouseup', async () => {
  const d = tagPinDrag;
  if (!d) return;
  clearTimeout(d.timer); tagPinDrag = null;
  if (!d.active) return; // 未长按：按普通点击处理
  endTagPinDragVisuals(d);
  if (!d.moved) { suppressClick = false; return; } // 长按后原地松手：仍按普通点击
  setTimeout(() => { suppressClick = false; }, 90);
  if (d.overField) { await moveTagToField(d.overField, d.tag, d.field); return; }
  if (!d.over) return;
  try {
    const r = await api('/api/pin-tags', { method: 'POST', body: { tag: d.tag, field: d.field } });
    state.boot.pinTags = r.pinTags;
    renderTags();
    toast(r.added ? `已把「${d.tag}」固定到左栏（${PIN_FIELD_LABEL[d.field] || d.field}）` : '该快捷入口已存在');
  } catch (e) { toast('添加快捷入口失败：' + (e.message || '未知错误')); }
});
window.addEventListener('blur', cancelTagPinDrag);
document.addEventListener('dragstart', e => { if (tagPinDrag?.active) e.preventDefault(); });

/* ---------- 左栏「我的标签」：长按拖动排序 ---------- */
function clearTagSortMarks() {
  document.querySelectorAll('#tagList .tag-chip.drop-before,#tagList .tag-chip.drop-after')
    .forEach(el => el.classList.remove('drop-before', 'drop-after'));
}
function endTagSortDragVisuals(d) {
  d.ghost?.remove();
  document.body.classList.remove('tag-sort-dragging');
  clearTagSortMarks();
  document.querySelectorAll('#tagList .tag-chip.dragging').forEach(el => el.classList.remove('dragging'));
}
function cancelTagSortDrag() {
  const d = tagSortDrag;
  if (!d) return;
  clearTimeout(d.timer); tagSortDrag = null;
  if (!d.active) return;
  endTagSortDragVisuals(d);
  setTimeout(() => { suppressClick = false; }, 90);
}
function startTagSortDrag(d) {
  d.active = true;
  suppressClick = true;
  const chip = document.querySelector(`#tagList .tag-chip[data-tagkey="${CSS.escape(d.key)}"]`);
  const name = chip?.dataset.tag || d.key;
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost nav-drag-ghost tag-sort-ghost';
  ghost.innerHTML = `<span>${esc(name)}</span><em>拖动调整顺序</em>`;
  document.body.appendChild(ghost);
  d.ghost = ghost;
  document.body.classList.add('tag-sort-dragging');
  chip?.classList.add('dragging');
  Object.assign(ghost.style, { left: (d.x + 14) + 'px', top: (d.y + 14) + 'px' });
}
async function applyTagSortDrag(d) {
  const chips = [...document.querySelectorAll('#tagList .tag-chip[data-tagkey]')];
  const keys = chips.map(el => el.dataset.tagkey);
  const from = keys.indexOf(d.key), over = keys.indexOf(d.over);
  if (from < 0 || over < 0 || from === over) return;
  const rest = keys.filter(k => k !== d.key);
  const at = rest.indexOf(d.over);
  if (at < 0) return;
  rest.splice(at + (d.after ? 1 : 0), 0, d.key);
  if (rest.every((k, i) => k === keys[i])) return;
  try {
    const r = await api('/api/tag-order', { method: 'POST', body: { order: rest } });
    state.boot.tagOrder = r.tagOrder || rest;
    renderTags();
    toast('标签顺序已保存');
  } catch (e) { toast(e.message || '标签排序失败'); renderTags(); }
}
document.addEventListener('mousemove', e => {
  const d = tagSortDrag;
  if (!d) return;
  if (!d.active) {
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 14) { clearTimeout(d.timer); tagSortDrag = null; }
    return;
  }
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) d.moved = true;
  Object.assign(d.ghost.style, { left: (e.clientX + 14) + 'px', top: (e.clientY + 14) + 'px' });
  clearTagSortMarks();
  d.over = ''; d.after = false;
  const under = document.elementFromPoint(e.clientX, e.clientY);
  const el = under?.closest?.('#tagList .tag-chip[data-tagkey]');
  if (el) {
    const r = el.getBoundingClientRect();
    d.over = el.dataset.tagkey;
    // 芯片可能换行：同一行按水平中点判左右，跨行按垂直中点判上下
    const sameRow = e.clientY >= r.top && e.clientY <= r.bottom;
    d.after = sameRow ? (e.clientX > r.left + r.width / 2) : (e.clientY > r.top + r.height / 2);
    if (d.over !== d.key) el.classList.add(d.after ? 'drop-after' : 'drop-before');
  }
});
document.addEventListener('mouseup', () => {
  const d = tagSortDrag;
  if (!d) return;
  clearTimeout(d.timer); tagSortDrag = null;
  if (!d.active) return;
  endTagSortDragVisuals(d);
  if (!d.moved && !d.over) { suppressClick = false; return; }
  setTimeout(() => { suppressClick = false; }, 90);
  if (d.over && d.over !== d.key) applyTagSortDrag(d);
});
document.addEventListener('dragstart', e => { if (tagSortDrag?.active) e.preventDefault(); });
