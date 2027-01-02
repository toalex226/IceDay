/* IceDay 前端 · reader.js
 * 阅读器状态与核心：习惯/自动阅读、缩放、滚动对齐、进度条。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- reader ---------------- */
let reader = null;
// 合集顺序播放：{ bundleId, items: [{id,title,order}], idx }；null 表示普通单本阅读
let seqMode = null;
let seqTipTimer = 0, seqBusy = false;
const HABIT_DIRS = [['ltr', '从左到右'], ['rtl', '从右到左'], ['down', '向下阅读']];
const HABIT_PAGES = [['1', 1, '单页'], ['2', 2, '双页']];
function habitList() { return state.boot?.readerHabits || []; }
function habitById(id) { return habitList().find(h => h.id === id) || habitList()[0] || { id: '1-ltr', pages: 1, direction: 'ltr', name: '单页 · 从左到右' }; }
/** 作品单独设置优先，否则跟随设置页的默认习惯。 */
function currentHabitId() { return reader?.comic.habitId || state.boot?.settings?.defaultHabitId || '1-ltr'; }
function habit() {
  const h = habitById(currentHabitId());
  // 向下阅读固定单页（连续长卷），旧数据里的 2-down 也按单页渲染
  if (h.direction !== 'down' || h.pages === 1) return h;
  const single = habitList().find(x => x && x.id === '1-down');
  return single && single.direction === 'down' && single.pages === 1
    ? single : { id: '1-down', pages: 1, direction: 'down', name: '单页 · 向下阅读' };
}
function habitStep() { const h = habit(); return h.direction === 'down' ? 1 : (h.pages || 1); }
function groupStart(i) {
  const step = habitStep(), last = Math.floor((reader.comic.pageUrls.length - 1) / step) * step;
  return Math.max(0, Math.min(Math.floor(i / step) * step, last));
}
const AUTO_STEPS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]; // 常用档位：最低 1s、最高 10s
const AUTO_MIN = 1, AUTO_MAX = 60; // 自定义输入允许超出常用档位
const autoRead = { on: false, left: 0, timer: null };
function autoInterval() {
  const n = Number(state.boot?.settings?.autoReadInterval) || 5;
  return Math.max(AUTO_MIN, Math.min(AUTO_MAX, Math.round(n)));
}
function updateAutoBtn() {
  const b = $('#rAuto'); if (!b) return;
  b.textContent = autoRead.on ? `自动阅读 ${autoRead.left}s` : '自动阅读';
  b.classList.toggle('active', autoRead.on);
}
/** 只停止计时并同步开关文案，不重建菜单（用于菜单内部操作）。 */
function haltAutoRead(msg) {
  clearInterval(autoRead.timer); autoRead.timer = null; autoRead.on = false; autoRead.left = 0;
  updateAutoBtn();
  const t = $('#rAutoToggle'); if (t) { t.textContent = '开启自动阅读'; t.classList.remove('active'); }
  if (msg) toast(msg);
}
function stopAutoRead(msg) {
  const wasOn = autoRead.on;
  haltAutoRead();
  if (wasOn && document.querySelector('.auto-menu') && $('#rAuto')) openReaderAutoMenu($('#rAuto'), true);
  if (msg) toast(msg);
}
function startAutoRead() {
  clearInterval(autoRead.timer);
  autoRead.on = true; autoRead.left = autoInterval();
  updateAutoBtn();
  autoRead.timer = setInterval(() => {
    if (!reader) return stopAutoRead();
    if (habit().direction === 'down') {
      const s = scrollEl();
      // 已滚到底：顺序播放接下一部，否则停止
      if (!s || s.scrollTop >= maxScroll() - 1) {
        if (seqMode && seqMode.idx < seqMode.items.length - 1) { seqGo(1); return; }
        return stopAutoRead('已读到最后一页，自动阅读已停止');
      }
      autoRead.left--;
      if (autoRead.left <= 0) {
        autoRead.left = autoInterval();
        // 向下阅读是连续长卷：每次往下一屏（按像素滚动），不再整页跳
        animateTo(Math.min(maxScroll(), s.scrollTop + s.clientHeight), 360);
      }
      updateAutoBtn();
      return;
    }
    const step = habitStep(), last = Math.floor((reader.comic.pageUrls.length - 1) / step) * step;
    if (reader.index >= last) {
      // 顺序播放中读到本作最后一页：自动接下一部，不打断阅读。
      if (seqMode && seqMode.idx < seqMode.items.length - 1) { seqGo(1); return; }
      return stopAutoRead('已读到最后一页，自动阅读已停止');
    }
    autoRead.left--;
    if (autoRead.left <= 0) { autoRead.left = autoInterval(); show(reader.index + step, true); }
    updateAutoBtn();
  }, 1000);
}
/** 非自动触发的翻页视作用户操作，直接退出自动阅读。 */
function interruptAutoRead() { if (autoRead.on) haltAutoRead('已进行其他操作，自动阅读已停止'); }
async function setAutoInterval(n, btn) {
  const raw = Number(n);
  if (String(n).trim() === '' || !Number.isFinite(raw) || raw < AUTO_MIN || raw > AUTO_MAX) {
    return toast(`请输入 ${AUTO_MIN}–${AUTO_MAX} 之间的整数秒`);
  }
  n = Math.max(AUTO_MIN, Math.min(AUTO_MAX, Math.round(raw)));
  state.boot.settings.autoReadInterval = n;
  api('/api/settings', { method: 'POST', body: { autoReadInterval: n } }).catch(() => {});
  if (autoRead.on) { autoRead.left = n; updateAutoBtn(); }
  openReaderAutoMenu(btn, true); toast(`翻页间隔已设为 ${n} 秒`);
}
function placeReaderMenu(m, btn) {
  const r = btn.getBoundingClientRect();
  m.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
  m.style.top = (r.bottom + 6) + 'px';
  $('#reader').appendChild(m);
}
/** 阅读器工具栏菜单：再次点击同一个按钮直接收起；force 用于设置变更后刷新菜单。 */
function openReaderMenuToggled(kind, btn, build, force = false) {
  const old = $(`#reader .reader-menu[data-menufor="${kind}"]`);
  if (old && !force) { old.remove(); return false; }
  closeMenus();
  const m = build();
  if (!m) return false;
  m.dataset.menufor = kind;
  placeReaderMenu(m, btn);
  return true;
}
function openReaderAutoMenu(btn, force = false) {
  return openReaderMenuToggled('auto', btn, () => {
  const cur = autoInterval();
  const m = document.createElement('div');
  m.className = 'reader-menu auto-menu';
  m.innerHTML = `<button id="rAutoToggle" class="${autoRead.on ? 'active' : ''}">${autoRead.on ? '停止自动阅读' : '开启自动阅读'}</button>
    <div class="menu-label">翻页间隔（秒）</div>
    <div class="iv-grid">${AUTO_STEPS.map(n => `<button data-autointerval="${n}" class="${cur === n ? 'active' : ''}">${n}s</button>`).join('')}</div>
    <div class="menu-label">自定义间隔（可输入 ${AUTO_MIN}–${AUTO_MAX} 秒）</div>
    <div class="iv-custom"><input id="rAutoCustom" type="number" min="${AUTO_MIN}" max="${AUTO_MAX}" step="1" value="${cur}" placeholder="秒数" title="自定义秒数"><button id="rAutoApply">应用</button></div>
    <div class="menu-hint">任意操作都会退出自动阅读${currentHotkey() ? ' · 快捷键 ' + esc(hotkeyLabel(currentHotkey())) : ''}<br>到最后一页会自动停止</div>`;
  return m;
  }, force);
}
function habitDirHint(dir) {
  return dir === 'rtl' ? '← 下一页 · → 上一页 · 滚轮翻页'
    : dir === 'down' ? '↓ 平滑下滚 · ↑ 平滑上滚（滚轮 / 长按）'
      : '→ 下一页 · ← 上一页 · 滚轮翻页';
}
/* ----- 向下阅读：连续长卷，浏览器原生滚动 + 翻页/自动阅读平滑过渡 ----- */
const KEY_HOLD_DELAY = 220;  // 按住方向键多久后进入缓慢连续滚动（等首次过渡动画走完）
const KEY_HOLD_SPEED = 14;   // 连续滚动每帧像素（约 1.2~1.5 秒过一屏）
// snap：本次滚动动画的目标是否为某一页页首；-1 表示按像素滚动（如自动阅读每次一屏）
const scr = { raf: 0, driving: false, group: 0, tops: [], from: 0, to: 0, t0: 0, dur: 0, snap: -1 };
const flipWheelState = { last: 0, accum: 0, pages: 0 }; // 左右翻页习惯下的滚轮状态
/* ---- Ctrl + 滚轮缩放漫画：以鼠标为锚点，放大后可拖动平移 ---- */
const ZOOM_MIN = 0.5, ZOOM_MAX = 5;
const readerZoom = { z: 1, x: 0, y: 0 };
const zoomDrag = { on: false, moved: false, x0: 0, y0: 0, sx: 0, sy: 0 };
let zoomDragBound = false;
function clampZoom(z) { return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z)); }
function applyZoom() {
  const layer = $('#rZoomLayer'), st = $('#rStage'), z = readerZoom.z;
  if (layer) layer.style.transform = (z === 1 && !readerZoom.x && !readerZoom.y)
    ? '' : `translate(${readerZoom.x}px, ${readerZoom.y}px) scale(${z})`;
  if (st) st.classList.toggle('zoomed', z > 1.001);
  const info = $('#rZoomInfo');
  if (info) { info.textContent = Math.round(z * 100) + '%'; info.hidden = z > 0.999 && z < 1.001; }
}
function resetZoom() { readerZoom.z = 1; readerZoom.x = 0; readerZoom.y = 0; zoomDrag.on = false; zoomDrag.moved = false; applyZoom(); }
function zoomBy(factor) {
  const old = readerZoom.z, nz = clampZoom(old * factor), k = nz / old;
  if (Math.abs(nz - old) < 0.0001) return;
  readerZoom.z = nz;
  // 缩小到 100% 以下时画面自动居中，不需要（也无法）平移；复位交给按钮 / Ctrl+0。
  if (nz <= 1) { readerZoom.x = 0; readerZoom.y = 0; }
  else { readerZoom.x *= k; readerZoom.y *= k; }
  applyZoom();
}
/** Ctrl+滚轮：鼠标指针下的画面点缩放前后保持不动，缩放手感与看图软件一致。 */
function zoomAt(e) {
  const st = $('#rStage'); if (!st) return;
  const r = st.getBoundingClientRect();
  const mx = e.clientX - (r.left + r.width / 2);
  const my = e.clientY - (r.top + r.height / 2);
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? r.height : 1;
  const old = readerZoom.z;
  const nz = clampZoom(old * Math.exp(-e.deltaY * unit * 0.002));
  if (Math.abs(nz - old) < 0.0001) return;
  const px = (mx - readerZoom.x) / old, py = (my - readerZoom.y) / old;
  readerZoom.z = nz;
  if (nz <= 1) { readerZoom.x = 0; readerZoom.y = 0; }
  else { readerZoom.x = mx - nz * px; readerZoom.y = my - nz * py; }
  applyZoom();
}
/** 放大后按住拖动平移；拖动结束拦下那次 click，避免误翻页。 */
function onZoomDragMove(e) {
  if (!zoomDrag.on) return;
  if (e.buttons === 0) return onZoomDragEnd(); // 指针在窗口外松开时收尾，避免拖拽状态卡住
  const dx = e.clientX - zoomDrag.x0, dy = e.clientY - zoomDrag.y0;
  if (!zoomDrag.moved && Math.hypot(dx, dy) < 4) return;
  zoomDrag.moved = true;
  readerZoom.x = zoomDrag.sx + dx; readerZoom.y = zoomDrag.sy + dy;
  applyZoom();
  $('#rStage')?.classList.add('dragging');
}
function onZoomDragEnd() {
  if (!zoomDrag.on) return;
  zoomDrag.on = false;
  $('#rStage')?.classList.remove('dragging');
}
function bindZoomDrag() {
  const st = $('#rStage'); if (!st) return;
  st.addEventListener('mousedown', e => {
    if (!reader || readerZoom.z <= 1.001 || e.button !== 0) return;
    zoomDrag.on = true; zoomDrag.moved = false;
    zoomDrag.x0 = e.clientX; zoomDrag.y0 = e.clientY;
    zoomDrag.sx = readerZoom.x; zoomDrag.sy = readerZoom.y;
  });
  st.addEventListener('click', e => {
    if (!zoomDrag.moved) return;
    e.stopPropagation(); e.preventDefault(); zoomDrag.moved = false;
  }, true);
  if (!zoomDragBound) { // 全局监听只挂一次，避免每次开阅读器重复绑定
    zoomDragBound = true;
    document.addEventListener('mousemove', onZoomDragMove);
    document.addEventListener('mouseup', onZoomDragEnd);
  }
}
const hold = { dir: 0, raf: 0, start: 0, last: 0 };
let progressAt = 0, lastProgressPage = -1;

/* ---- 阅读统计：阅读时长（秒）与翻页数 ----
 * 开阅读器开始计时，页面隐藏时暂停，关阅读器/定时把增量上报后端累加。
 * 只上报「本次新增」的增量并携带作品/标签/作者，后端统一累加，避免多标签页互相覆盖。
 * 年度报告 2027 起按这些片段统计单日最长、时段、最爱标签等，故 comicId/tags/authors 必须随片段落盘。 */
const readTrack = { active: false, lastTick: 0, seconds: 0, pages: 0, lastPage: -1, timer: 0, flushing: false,
  comicId: '', tags: [], authors: [] };
const READ_FLUSH_MS = 15000; // 每 15 秒落盘一次，异常退出最多丢 15 秒
function readTrackMeta() {
  const c = reader && reader.comic;
  return c
    ? { id: String(c.id || ''), tags: Array.isArray(c.tags) ? c.tags.slice(0, 12) : [], authors: Array.isArray(c.authors) ? c.authors.slice(0, 8) : [] }
    : { id: '', tags: [], authors: [] };
}
function readTrackFlush() {
  if (!readTrack.active || readTrack.flushing) return Promise.resolve();
  if (!readTrack.seconds && !readTrack.pages) return Promise.resolve();
  const seconds = readTrack.seconds, pages = readTrack.pages;
  readTrack.seconds = 0; readTrack.pages = 0; // 先清零：失败时下面再滚回去，下个周期重试
  readTrack.flushing = true;
  const body = {
    seconds, pages,
    comicId: readTrack.comicId, tags: readTrack.tags, authors: readTrack.authors,
    at: new Date().toISOString()
  };
  return api('/api/read-stats', { method: 'POST', body })
    .catch(() => { readTrack.seconds += seconds; readTrack.pages += pages; })
    .finally(() => { readTrack.flushing = false; });
}
function readTrackStart() {
  const meta = readTrackMeta();
  if (readTrack.active) {
    if (readTrack.comicId === meta.id) return;
    // 顺序播放直接切下一部：先把上一部的片段落盘，再按新作品重新计时。
    readTrackFlush();
    readTrack.active = false;
    clearInterval(readTrack.timer); readTrack.timer = 0;
  }
  readTrack.active = true;
  readTrack.comicId = meta.id; readTrack.tags = meta.tags; readTrack.authors = meta.authors;
  readTrack.lastTick = Date.now();
  readTrack.seconds = 0; readTrack.pages = 0;
  readTrack.lastPage = -1;
  clearInterval(readTrack.timer);
  readTrack.timer = setInterval(() => {
    if (!readTrack.active) return;
    const now = Date.now(), delta = now - readTrack.lastTick;
    readTrack.lastTick = now;
    // 页面隐藏（切标签/最小化）时不计阅读时长，但 lastTick 已推进，不会回来后一次补算。
    if (!document.hidden && delta > 0 && delta < 60000) readTrack.seconds += Math.floor(delta / 1000);
    readTrackFlush();
  }, READ_FLUSH_MS);
  // 打开阅读器记一次观看事件（第九页「反复看得最多」的数据源）。
  if (meta.id) api('/api/read-stats', { method: 'POST', body: { view: true, comicId: meta.id } }).catch(() => {});
}
function readTrackPage(index) {
  if (!readTrack.active) return;
  if (readTrack.lastPage === -1) { readTrack.lastPage = index; return; } // 首次进入不按「翻页」计
  if (index === readTrack.lastPage) return;
  readTrack.pages += Math.abs(index - readTrack.lastPage); // 按实际跨越的页数计，来回翻也如实累计
  readTrack.lastPage = index;
}
function readTrackStop() {
  if (!readTrack.active) return;
  clearInterval(readTrack.timer); readTrack.timer = 0;
  // 关阅读器前把最后这段时长（距上次 tick 不足一个周期的零头）也补上，再在 active 仍为 true 时落盘。
  const now = Date.now(), delta = now - readTrack.lastTick;
  if (!document.hidden && delta > 0 && delta < 60000) readTrack.seconds += Math.floor(delta / 1000);
  readTrackFlush();
  readTrack.active = false;
}
// 页面隐藏/关闭时立即落盘，尽量不丢已读时长。
document.addEventListener('visibilitychange', () => { if (document.hidden) readTrackFlush(); });
window.addEventListener('beforeunload', () => { readTrackFlush(); });

function scrollEl() { return $('#rScroll'); }
function groupCount() { return reader ? Math.ceil(reader.comic.pageUrls.length / habitStep()) : 0; }
function clampGroup(g) { return Math.max(0, Math.min(groupCount() - 1, Math.round(g))); }
function maxScroll() { const s = scrollEl(); return s ? Math.max(0, s.scrollHeight - s.clientHeight) : 0; }
function setScreenHeight() { const p = $('#rPages'), s = scrollEl(); if (p && s) p.style.setProperty('--screen-h', s.clientHeight + 'px'); }
function refreshTops() {
  const s = scrollEl(), p = $('#rPages'); if (!s || !p) return;
  // 用布局 offsetTop 而非 getBoundingClientRect：缩放层的 transform 会把 rect 放大 z 倍，
  // 而 scrollTop 始终按布局坐标计，两者混算会让按组滚动定位错页。offsetTop 不受 transform 影响。
  const base = p.offsetTop;
  scr.tops = [...p.children].map(el => el.offsetTop - base);
}
/** 连续长卷里某页图片加载完成（或失败）：撤掉一屏占位高度；
 *  整页在视口上方时按高度变化补偿 scrollTop，当前阅读内容不跳动。 */
function settleScrollPage(rgroup, rpage) {
  if (!rgroup || !rpage || rpage.classList.contains('loaded')) return;
  const s = scrollEl(), p = $('#rPages');
  if (habit().direction !== 'down' || !s || !p) { rpage.classList.add('loaded'); return; }
  const beforeScroll = s.scrollTop;
  const beforeTop = rgroup.offsetTop - p.offsetTop;
  const beforeH = rgroup.offsetHeight;
  rpage.classList.add('loaded');
  // 先读 offsetTop 触发布局，再读 scrollTop：内容变短时浏览器会先把 scrollTop 钳到新底部
  const afterTop = rgroup.offsetTop - p.offsetTop;
  const afterScroll = s.scrollTop;
  const clamped = Math.abs(afterScroll - beforeScroll) > 0.5;
  const ahead = beforeTop + beforeH <= beforeScroll + 1;
  const d = afterTop - beforeTop;
  if (!clamped) {
    if (ahead) {
      if (d) {
        s.scrollTop = Math.max(0, beforeScroll + d);
        if (scr.raf) scr.from += d;
      }
    } else if (beforeTop <= beforeScroll && beforeScroll < beforeTop + beforeH) {
      // 占位期间正滚到本页空白区，图片加载后变矮：回到本页页首而不是直接跳到下一页
      if (beforeScroll > afterTop + rgroup.offsetHeight) s.scrollTop = afterTop;
    }
  }
  refreshTops();
  if (scr.raf) {
    if (scr.snap >= 0) scr.to = Math.min(scr.tops[scr.snap] ?? scr.to, maxScroll());
    else if (ahead && !clamped && d) scr.to = Math.min(scr.to + d, maxScroll());
    else scr.to = Math.min(scr.to, maxScroll());
  } else syncVisibleGroup();
}
function cancelScrollAnim() {
  if (scr.raf) { cancelAnimationFrame(scr.raf); scr.raf = 0; }
  scr.driving = false; scr.snap = -1;
}
function visibleGroup() {
  const s = scrollEl(); if (!s) return 0;
  if (!scr.tops.length) return 0;
  // 已滚到底：最后一页比一屏矮时也判为最后一页
  if (s.scrollTop > 0 && s.scrollTop >= maxScroll() - 1) return clampGroup(scr.tops.length - 1);
  // 连续长卷以视口顶部边缘所在页为当前页：短页不会因视口中心落到下一页而误判
  const edge = s.scrollTop + 4;
  let g = 0;
  for (let k = 0; k < scr.tops.length; k++) { if (scr.tops[k] <= edge) g = k; else break; }
  return clampGroup(g);
}
function maybeProgress(page, force = false) {
  const now = performance.now();
  if (!force && lastProgressPage !== -1 && now - progressAt < 400) return Promise.resolve();
  progressAt = now;
  if (lastProgressPage === page) return Promise.resolve();
  lastProgressPage = page;
  // 返回 Promise：阅读退出后要等这一页落盘，再刷新详情，避免读到旧进度。
  return api('/api/comics/' + reader.comic.id + '/progress', { method: 'POST', body: { page: window.IceDaySlices.anchorOf(reader.comic, page) } }).catch(() => {});
}
/* ---- 阅读进度条：拖动 / 点击翻页，拖动时实时换页但不逐页落盘 ---- */
const seekDrag = { on: false, group: -1 };
/** 从右到左阅读时进度条整条镜像：右端为第 1 页，向左拖动才是往后翻。 */
function seekRtl() { return !!reader && habit().direction === 'rtl'; }
function seekTotal() { return reader ? Math.max(1, groupCount()) : 1; }
function seekRatio(g) { const n = seekTotal(); return n <= 1 ? 1 : Math.max(0, Math.min(1, g / (n - 1))); }
function seekGroupFromX(clientX) {
  const t = $('#rSeekTrack'); if (!t) return 0;
  const r = t.getBoundingClientRect();
  const raw = (clientX - r.left) / (r.width || 1);
  const p = seekRtl() ? 1 - raw : raw; // RTL：右端为起点，往左推进
  return clampGroup(Math.round(Math.max(0, Math.min(1, p)) * (seekTotal() - 1)));
}
function seekTip(g) {
  const n = reader.comic.pageUrls.length, step = habitStep();
  const a = g * step + 1, b = Math.min(a + step - 1, n);
  return (b > a ? `${a}-${b}` : `${a}`) + ` / ${n} 页`;
}
/** 画进度条；tipText 为空则隐藏气泡，tipX 是轨道内像素坐标。 */
function paintSeek(ratio, tipX, tipText) {
  const fill = $('#rSeekFill'), thumb = $('#rSeekThumb'), tip = $('#rSeekTip'), seek = $('#rSeek');
  const rtl = seekRtl();
  // RTL 时填充从右端长起、滑块贴右端定位，视觉方向与拖动方向一致。
  if (fill) { fill.style.width = (ratio * 100) + '%'; fill.style.left = rtl ? 'auto' : '0'; fill.style.right = rtl ? '0' : 'auto'; }
  if (thumb) {
    thumb.style.left = rtl ? 'auto' : (ratio * 100) + '%';
    thumb.style.right = rtl ? (ratio * 100) + '%' : 'auto';
    thumb.style.transform = rtl ? 'translate(50%,-50%)' : 'translate(-50%,-50%)';
  }
  if (tip) {
    tip.hidden = !tipText;
    if (tipText) {
      tip.textContent = tipText;
      const t = $('#rSeekTrack');
      if (t) {
        const w = t.getBoundingClientRect().width || 1, off = t.offsetLeft; // 轨道两侧有 24px 内边距
        tip.style.left = Math.max(off + 48, Math.min(off + w - 48, off + (tipX || 0))) + 'px';
      }
    }
  }
  if (seek) seek.classList.toggle('dragging', seekDrag.on);
}
/** 由显示页变化驱动；拖动中滑块跟随鼠标，不被 show() 回写。 */
function updateSeek() {
  if (!reader || seekDrag.on) return;
  paintSeek(seekRatio(Math.round(reader.index / habitStep())));
}
function seekTo(g) {
  g = clampGroup(g);
  if (g === seekDrag.group) return;
  seekDrag.group = g;
  // fromAuto=true 避免实时换页时反复弹「自动阅读已停止」；instant=true 跳过滚动动画。
  show(g * habitStep(), true, true);
}
function bindSeek() {
  const seek = $('#rSeek'), track = $('#rSeekTrack');
  if (!seek || !track) return;
  const xInTrack = clientX => {
    const r = track.getBoundingClientRect();
    return Math.max(0, Math.min(r.width || 1, clientX - r.left));
  };
  seek.addEventListener('pointerdown', e => {
    if (!reader || e.button !== 0) return;
    e.preventDefault(); // 阻止兼容性的 mousedown，避免后续事件被当成普通点击
    // 拖动进度条时自动阅读不推进（与轮播进度条一致的要求）
    if (autoRead.on) stopAutoRead('已进行其他操作，自动阅读已停止');
    seekDrag.on = true; seekDrag.group = -1;
    try { seek.setPointerCapture(e.pointerId); } catch (_) {}
    const g = seekGroupFromX(e.clientX), x = xInTrack(e.clientX);
    paintSeek(seekRatio(g), x, seekTip(g));
    seekTo(g);
  });
  seek.addEventListener('pointermove', e => {
    if (!reader) return;
    const g = seekGroupFromX(e.clientX), x = xInTrack(e.clientX);
    if (seekDrag.on) {
      e.preventDefault();
      paintSeek(seekRatio(g), x, seekTip(g));
      seekTo(g); // 实时换页：只在目标组变化时触发一次 show
    } else {
      // 仅悬停预览：填充与滑块保持真实进度，只显示目标页码
      paintSeek(seekRatio(Math.round(reader.index / habitStep())), x, seekTip(g));
    }
  });
  const end = e => {
    if (!seekDrag.on) return;
    const g = seekGroupFromX(e.clientX);
    seekDrag.on = false; seekDrag.group = -1;
    show(g * habitStep(), true, true); // 最终定位；此时 flushProgress 不再被拦，一次性写入进度
    paintSeek(seekRatio(g));
    try { seek.releasePointerCapture(e.pointerId); } catch (_) {}
  };
  seek.addEventListener('pointerup', end);
  seek.addEventListener('pointercancel', end);
  seek.addEventListener('pointerleave', () => {
    if (seekDrag.on) return;
    paintSeek(seekRatio(Math.round(reader.index / habitStep())));
  });
}
// 拖动过程中不逐页写进度，松手由 end 里的 show() 落盘一次。
function flushProgress() { return (reader && !seekDrag.on) ? maybeProgress(reader.index, true) : Promise.resolve(); }
/** 底部提示里标明进度条方向，避免从右到左阅读时误以为往右拖才是前进。 */
function seekDirHint() { return seekRtl() ? ' · 进度条向左拖前进' : ''; }
/** 每次重建阅读舞台（如切换阅读习惯）都同步进度条方向并立即重画。 */
function syncSeekDirection() {
  const seek = $('#rSeek'); if (!seek) return;
  const rtl = seekRtl();
  seek.classList.toggle('rtl', rtl);
  seek.title = rtl
    ? '从右到左阅读：右端是第 1 页，向左拖动进度条可往后翻页；点击任意位置可直接跳转'
    : '拖动进度条翻页；点击任意位置可直接跳转';
  updateSeek();
}
/** 信息栏、页码输入、进度与书签按钮跟随当前显示的一组。 */
function updatePageInfo(index) {
  readTrackPage(index);
  const urls = reader.comic.pageUrls, b = Math.min(index + habitStep() - 1, urls.length - 1);
  $('#rCount').textContent = b > index ? `${index + 1}-${b + 1} / ${urls.length}` : `${index + 1} / ${urls.length}`;
  $('#rTotal').textContent = `/ ${urls.length}`;
  $('#rPage').value = index + 1;
  maybeProgress(index);
  updateBookmarkBtn();
  updateSeek();
}
function syncVisibleGroup() {
  if (!reader || habit().direction !== 'down') return;
  const g = visibleGroup();
  // 平滑滚动动画进行中 scr.group 保持目标页，避免中途翻页的目标被视口中途位置改写
  if (!scr.raf) scr.group = g;
  if (reader.index !== g * habitStep()) { reader.index = g * habitStep(); updatePageInfo(reader.index); }
  else if (lastProgressPage === -1) updatePageInfo(reader.index);
}
function animateTo(to, dur, snap) {
  cancelScrollAnim();
  const s = scrollEl(); if (!s) return;
  to = Math.max(0, Math.min(to, maxScroll()));
  const from = s.scrollTop;
  if (dur === 0 || Math.abs(to - from) < 1) { s.scrollTop = to; syncVisibleGroup(); flushProgress(); return; }
  scr.from = from; scr.to = to; scr.t0 = performance.now(); scr.dur = dur; scr.driving = true;
  scr.snap = typeof snap === 'number' ? snap : -1;
  const tick = now => {
    const s2 = scrollEl();
    if (!s2) { scr.raf = 0; scr.driving = false; scr.snap = -1; return; }
    const p = Math.min(1, (now - scr.t0) / scr.dur);
    const e = p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    scr.driving = true;
    s2.scrollTop = scr.from + (scr.to - scr.from) * e;
    syncVisibleGroup();
    if (p < 1) scr.raf = requestAnimationFrame(tick);
    else { scr.raf = 0; scr.driving = false; scr.snap = -1; syncVisibleGroup(); flushProgress(); }
  };
  scr.raf = requestAnimationFrame(tick);
}
function scrollToGroup(g, dur) {
  if (habit().direction !== 'down') return;
  g = clampGroup(g);
  const s = scrollEl(); if (!s) return;
  if (scr.tops.length !== groupCount()) refreshTops();
  scr.group = g;
  const to = Math.min(scr.tops[g] ?? 0, maxScroll());
  const d = dur === 0 ? 0 : (dur ?? Math.min(700, Math.max(260, 260 + Math.abs(to - s.scrollTop) / Math.max(1, s.clientHeight) * 150)));
  animateTo(to, d, g);
}
function scrollByGroups(d) {
  hideSeqTip(); // 翻页就让「已自动切换」提示消失
  if (seqMode && seqAtEdge(d)) { seqGo(d); return; }
  return scrollToGroup(scr.group + d);
}
/** 左右翻页习惯的滚轮：下滚=下一页，上滚=上一页；同一手势惯性最多翻两页。 */
const FLIP_WHEEL_MERGE = 90;
const FLIP_WHEEL_UNIT = 100;
function onFlipWheel(e) {
  const now = performance.now(), dir = e.deltaY > 0 ? 1 : -1;
  const fresh = now - flipWheelState.last > FLIP_WHEEL_MERGE;
  if (fresh) { flipWheelState.accum = 0; flipWheelState.pages = 1; flip(dir); }
  flipWheelState.last = now;
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? (window.innerHeight || 800) : 1;
  flipWheelState.accum += Math.abs(e.deltaY) * unit;
  const want = Math.min(2, Math.max(1, Math.floor(flipWheelState.accum / FLIP_WHEEL_UNIT)));
  if (want > flipWheelState.pages) {
    for (let k = flipWheelState.pages; k < want; k++) flip(dir);
    flipWheelState.pages = want;
  }
}
/** 短按平滑过渡一屏，按住则进入缓慢连续滚动。 */
function startKeyHold(dir) {
  if (hold.dir === dir && hold.raf) return;
  stopKeyHold();
  hold.dir = dir; hold.start = performance.now(); hold.last = hold.start;
  scrollByGroups(dir);
  const loop = now => {
    if (!hold.dir || !reader || habit().direction !== 'down') { hold.raf = 0; return; }
    const dt = Math.min(48, now - hold.last); hold.last = now;
    if (now - hold.start > KEY_HOLD_DELAY && !scr.raf) {
      const s = scrollEl(); if (!s) { hold.raf = 0; return; }
      s.scrollTop = Math.max(0, Math.min(maxScroll(), s.scrollTop + dir * KEY_HOLD_SPEED * dt / 16.7));
      syncVisibleGroup(); scr.group = visibleGroup();
    }
    hold.raf = requestAnimationFrame(loop);
  };
  hold.raf = requestAnimationFrame(loop);
}
function stopKeyHold() {
  hold.dir = 0;
  if (hold.raf) { cancelAnimationFrame(hold.raf); hold.raf = 0; }
  if (reader && habit().direction === 'down' && scrollEl()) { if (!scr.raf) scr.group = visibleGroup(); flushProgress(); }
}
