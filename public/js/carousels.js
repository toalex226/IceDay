/* IceDay 前端 · carousels.js
 * 详情横向轮播：相似推荐与合集分册的拖动、进度条、自动切换。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 详情：相似推荐滚动 ---------------- */
let recTimer = null, recDragging = false, recResumeAt = 0;
/** 用户主动拖动推荐进度条 / 横向滚动后，2 秒内不自动推进轮播。 */
function markRecManual() { recResumeAt = Date.now() + 2000; }
function recStep() {
  const vp = $('#recViewport');
  const first = vp?.querySelector('.card');
  return first ? first.getBoundingClientRect().width + 20 : 20; // 与 .rec-track 的 gap 一致
}
/** 判定点：最左侧那张卡片滑出视口超过 60% 才算进入下一部，只隐藏 40% 仍算它自己。 */
function recIndex() {
  const vp = $('#recViewport'), step = recStep();
  if (!vp || !step) return 0;
  return Math.max(0, Math.floor(vp.scrollLeft / step + 0.4));
}
function recSync() {
  const vp = $('#recViewport'), range = $('#recRange'), count = $('#recCount');
  if (!vp) return;
  const step = recStep(), idx = recIndex(), n = vp.querySelectorAll('.card').length;
  const per = pageCols();
  // 滑块按连续滚动进度走，像传送带上的指针，不按整格跳。
  if (range && step) {
    const max = Number(range.max) || 0;
    range.value = Math.max(0, Math.min(max, vp.scrollLeft / step));
  }
  if (count) count.textContent = `${idx + 1}–${Math.min(n, idx + per)} / ${n}`;
}
function recGo(index) {
  const vp = $('#recViewport'), step = recStep();
  if (!vp || !step) return;
  const max = Math.max(0, vp.scrollWidth - vp.clientWidth);
  const target = Math.max(0, Math.min(index, Math.ceil(max / step))) * step;
  vp.scrollTo({ left: target, behavior: 'smooth' });
  recSync();
}
/** 详情页超宽封面适配：宽高比明显>1 的长条封面（如 1280×528），
 *  按「普通竖版封面的显示高度」等比放大完整显示，横向挤占信息栏空间；
 *  合集时分册列表降到每行 2 部让出宽度。窄屏（<=1340px）回退竖版布局避免溢出。 */
function adaptWideCover() {
  const detail = document.querySelector('#content .detail');
  if (!detail) return;
  // 单部作品是封面直系 img；合集是 bundle-stack 里的 sheet-0，两张都可能是超宽条幅
  const img = detail.querySelector(':scope > .detail-cover > img, :scope > .detail-cover .bundle-sheet.sheet-0');
  if (!img) return;
  // 宽度调整时复用同一套几何计算，旋转态封面才会跟着列宽走。
  if (img.complete) syncCoverGeometry(detail);
  else img.addEventListener('load', () => syncCoverGeometry(detail), { once: true });
}
function setupRecommendCarousel() {
  const vp = $('#recViewport');
  recDragging = false;
  if (!vp) { if (recTimer) { clearInterval(recTimer); recTimer = null; } return; }
  const range = $('#recRange');
  if (range) {
    // 像传送带一样跟手连续滑动：进度条的值就是要滚到第几部（可为小数），直接换算成像素，不整格跳。
    range.oninput = () => {
      markRecManual();
      const step = recStep();
      if (!step) return;
      vp.scrollLeft = Number(range.value) * step;
      recSync();
    };
    range.onpointerdown = e => {
      recDragging = true; markRecManual();
      try { range.setPointerCapture(e.pointerId); } catch (_) {}
    };
    // 松手后仍保留 2 秒冷却：拖动刚结束就自动推进会把手感打断。
    const endDrag = () => { recDragging = false; markRecManual(); };
    range.onpointerup = endDrag;
    range.onpointercancel = endDrag;
    range.onchange = endDrag;
    range.onblur = () => { recDragging = false; };
  }
  const prev = $('#recPrev'), next = $('#recNext');
  if (prev) prev.onclick = () => recGo(recIndex() - 1);
  if (next) next.onclick = () => recGo(recIndex() + 1);
  // 滚动监听按帧节流：不需要每像素都判断判定点，一帧最多算一次。
  let recScrollRaf = 0;
  vp.addEventListener('scroll', () => {
    if (recScrollRaf) return;
    recScrollRaf = requestAnimationFrame(() => { recScrollRaf = 0; recSync(); });
  }, { passive: true });
  // 直接在画面上按住拖动 / 横向滚轮也算主动干预，同样给 2 秒冷却。
  vp.addEventListener('pointermove', e => { if (e.buttons) markRecManual(); }, { passive: true });
  vp.addEventListener('wheel', markRecManual, { passive: true });
  if (recTimer) clearInterval(recTimer);
  recTimer = setInterval(() => {
    const box = $('#recViewport');
    if (!box) { clearInterval(recTimer); recTimer = null; return; }
    if (recDragging || Date.now() < recResumeAt || document.hidden) return;
    const step = recStep(), max = Math.max(0, box.scrollWidth - box.clientWidth);
    if (max <= 1 || !step) return;
    // 自动翻页也按同一个判定点推进：隐藏超过 60% 才算下一部，到末尾平滑回到开头。
    const cur = recIndex(), total = Math.round(max / step);
    recGo(cur >= total ? 0 : cur + 1);
  }, 2000);
  recSync();
}

/* ---------------- 详情：合集分册横向滑动 ---------------- */
/** 一张分册卡的宽度（含间距），用于箭头翻页与可见数量计算。 */
function bundleStep() {
  const vp = $('#bundleViewport');
  const first = vp?.querySelector('.bundle-part');
  return first ? first.getBoundingClientRect().width + 14 : 0; // 与 .bundle-part-viewport 的 gap 一致
}
/** 同步进度条与计数；没有溢出（不需要滑动）时整条控件隐藏。 */
function bundleSync() {
  const vp = $('#bundleViewport'), nav = $('#bundleNav');
  const range = $('#bundleRange'), count = $('#bundleCount');
  if (!vp) return;
  const max = Math.max(0, vp.scrollWidth - vp.clientWidth);
  const overflow = max > 2;
  if (nav) nav.style.display = overflow ? '' : 'none';
  // 不需要滑动时，"横向滑动查看"这句提示也没有意义。
  const hint = $('#bundleParts .bundle-parts-head .hint');
  if (hint) hint.style.display = overflow ? '' : 'none';
  if (!overflow) { if (range) range.value = '0'; return; }
  if (range) range.value = String(Math.max(0, Math.min(1, vp.scrollLeft / max)));
  const step = bundleStep() || 1;
  const n = vp.querySelectorAll('.bundle-part').length;
  const idx = Math.max(0, Math.min(n - 1, Math.round(vp.scrollLeft / step)));
  const per = Math.max(1, Math.floor((vp.clientWidth + 14) / step));
  if (count) count.textContent = `${idx + 1}–${Math.min(n, idx + per)} / ${n}`;
}
function setupBundleCarousel() {
  const vp = $('#bundleViewport');
  if (!vp) return;
  const range = $('#bundleRange');
  const maxScroll = () => Math.max(0, vp.scrollWidth - vp.clientWidth);
  const snapTo = (idx, smooth = true) => {
    const step = bundleStep() || 1;
    const target = Math.max(0, Math.min(maxScroll(), idx * step));
    vp.scrollTo({ left: target, behavior: smooth ? 'smooth' : 'auto' });
  };
  // 卡片按住拖动的临时状态
  let drag = null;
  if (range) {
    // 跟手连续滑动：进度条的值就是滚动比例，不做整卡跳。
    range.oninput = () => {
      vp.scrollLeft = Number(range.value) * maxScroll();
      bundleSync();
    };
  }
  const move = dir => snapTo(Math.round(vp.scrollLeft / (bundleStep() || 1)) + dir);
  const prev = $('#bundlePrev'), next = $('#bundleNext');
  if (prev) prev.onclick = () => move(-1);
  if (next) next.onclick = () => move(1);

  // 按住拖动：像翻卡片一样跟手平移；松手按「力度」（位移或速度）决定扣到下一部还是回原位。
  vp.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, left: vp.scrollLeft, id: e.pointerId, moved: false,
      lastX: e.clientX, lastT: performance.now(), vx: 0 };
  });
  vp.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) > 4) {
      drag.moved = true;
      vp.classList.add('dragging');
      try { vp.setPointerCapture(e.pointerId); } catch (_) {}
    }
    if (!drag.moved) return;
    const now = performance.now(), dt = now - drag.lastT;
    if (dt > 0) drag.vx = (e.clientX - drag.lastX) / dt; // px/ms，正=向右拖=往回翻
    drag.lastX = e.clientX; drag.lastT = now;
    vp.scrollLeft = drag.left - dx;
  });
  const endDrag = e => {
    if (!drag) return;
    const d = drag; drag = null;
    if (!d.moved) return;
    state._bundleDragAt = performance.now(); // 拖过就不算点击，避免松手时误进某一部详情
    const step = bundleStep() || 1;
    const from = Math.round(d.left / step);
    // 正数=向左拖=往后翻一部；拖过半张或甩得快都算「拖了一下」。
    const dragged = (d.left - vp.scrollLeft) / step;
    let delta = Math.round(dragged);
    if (!delta && (Math.abs(dragged) > 0.15 || Math.abs(d.vx) > 0.35)) delta = Math.sign(dragged || d.vx);
    vp.classList.remove('dragging');
    // 平滑滑到整卡位置：松手后上一部顺势滑出视野（被遮住），而不是「啪」地弹到下一部。
    snapTo(from + delta);
  };
  vp.addEventListener('pointerup', endDrag);
  vp.addEventListener('pointercancel', endDrag);

  // 滚动监听按帧节流，一帧最多同步一次。
  let raf = 0;
  vp.addEventListener('scroll', () => {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; bundleSync(); });
  }, { passive: true });
  // 窗口尺寸变化会改变是否溢出，重测一次（旧的监听先摘掉，避免累积）。
  if (state._bundleResize) window.removeEventListener('resize', state._bundleResize);
  state._bundleResize = bundleSync;
  window.addEventListener('resize', bundleSync);
  // 封面是懒加载的，晚一帧再测一次尺寸，避免首次误判为「不需要滑动」。
  requestAnimationFrame(bundleSync);
  bundleSync();
}
