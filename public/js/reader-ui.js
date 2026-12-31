/* IceDay 前端 · reader-ui.js
 * 阅读器界面：舞台构建、全屏、打开/关闭、书签、合集连续阅读、离开清理。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* 左右翻页防闪：递增 token 作废旧解码回调；每次重建舞台时也 +1，
 * 保证切书/切习惯后不会把上一本已解码的图塞进新舞台。 */
let flipDecodeToken = 0;

function buildReaderStage() {
  flipDecodeToken++;
  closeReaderCtxMenu();
  const h = habit(), vert = h.direction === 'down';
  syncSeekDirection(); // 阅读方向可能刚变过，进度条要跟着镜像
  // 向下阅读是连续长卷：不铺覆盖式点击热区（否则会挡住右侧滚动条），点击翻页交给舞台点击处理
  const hits = vert
    ? ''
    : `<div class="reader-hit left" data-flip="${h.direction === 'rtl' ? 1 : -1}"></div><div class="reader-hit right" data-flip="${h.direction === 'rtl' ? -1 : 1}"></div>`;
  const st = $('#rStage');
  if (!st) return;
  cancelScrollAnim(); stopKeyHold();
  flipWheelState.last = 0; flipWheelState.accum = 0; flipWheelState.pages = 0;
  st.classList.toggle('down', vert);
  // 向下阅读固定按阅读区宽度铺开长卷（适应宽度），无需再切换「适应宽度 / 适应屏幕」
  const fitBtn = $('#rFit'); if (fitBtn) fitBtn.hidden = vert;
  if (vert) {
    const urls = reader.comic.pageUrls, groups = [];
    // 向下固定单页（连续长卷）：一页一个 .rgroup，高度随图片原比例展开
    for (let g = 0; g < urls.length; g++) {
      groups.push(`<div class="rgroup" data-group="${g}"><div class="rpage"><img src="${esc(urls[g])}" alt="" data-page="${g}" loading="${Math.abs(g - scr.group) <= 1 ? 'eager' : 'lazy'}" decoding="async"></div></div>`);
    }
    st.innerHTML = `<div class="rzoom-layer" id="rZoomLayer"><div class="reader-scroll" id="rScroll"><div class="reader-pages col scroll one" id="rPages">${groups.join('')}</div></div></div>`;
    const sc = scrollEl();
    sc.onscroll = () => { if (!scr.driving && !hold.raf) cancelScrollAnim(); syncVisibleGroup(); };
    sc.onpointerdown = () => { if (scr.raf) cancelScrollAnim(); }; // 用户拖动滚动条/点击时由用户接管滚动，停掉自动过渡
    st.querySelectorAll('#rPages img').forEach(im => {
      const grp = im.closest('.rgroup'), page = im.closest('.rpage');
      const done = () => settleScrollPage(grp, page);
      im.addEventListener('load', done, { once: true });
      im.addEventListener('error', done, { once: true });
    });
    setScreenHeight(); refreshTops();
  } else {
    st.innerHTML = `<div class="rzoom-layer" id="rZoomLayer"><div class="reader-pages row ${h.pages === 2 ? 'two' : 'one'}" id="rPages"></div></div>${hits}`;
    scr.tops = [];
  }
  applyZoom(); // 重建内容层后恢复当前缩放
  const hint = $('#rFootHint'); if (hint) hint.textContent = habitDirHint(h.direction) + seekDirHint() + ' · Ctrl+滚轮缩放 · Esc 退出';
}
/* ---- 全屏沉浸模式：F11 切换；上下栏收起，鼠标移到对应边缘再滑出 ---- */
let readerFull = false, fullBarTimer = 0;
function setReaderFull(on) {
  if (!reader) return;
  const el = $('#reader'); if (!el) return;
  readerFull = !!on;
  clearTimeout(fullBarTimer);
  el.classList.toggle('full', readerFull);
  el.classList.remove('show-top', 'show-bottom'); // 进入与退出都先收起
  // 上下栏脱离文档流后画面高度变了：等一帧重算页高 / 分组位置，再按当前页重新定位
  requestAnimationFrame(() => {
    if (!reader) return;
    setScreenHeight(); refreshTops();
    show(reader.index, true, true);
    applyZoom();
  });
  toast(readerFull ? '已进入全屏：F11 或 Esc 退出，鼠标移到上 / 下边缘可唤出工具栏' : '已退出全屏');
}
function onFullPointerMove(e) {
  if (!readerFull || !reader) return;
  const el = $('#reader'); if (!el) return;
  clearTimeout(fullBarTimer);
  // 指针停在已唤出的栏上（点按钮、拖进度条）时保持显示，不收起
  if (e.target instanceof Element && e.target.closest('.reader-bar,.reader-seek,.reader-foot')) return;
  const top = e.clientY <= 72, bottom = e.clientY >= window.innerHeight - 110;
  if (top) el.classList.add('show-top');
  if (bottom) el.classList.add('show-bottom');
  if (!top || !bottom) {
    fullBarTimer = setTimeout(() => {
      if (!top) el.classList.remove('show-top');
      if (!bottom) el.classList.remove('show-bottom');
    }, 420);
  }
}
document.addEventListener('pointermove', onFullPointerMove, { passive: true });
// 兜底：若 Electron/Chromium 自己把 F11 或 Esc 当成系统全屏处理了，同步沉浸模式的开关状态。
document.addEventListener('fullscreenchange', () => {
  if (!reader) return;
  const on = !!document.fullscreenElement;
  if (on !== readerFull) setReaderFull(on);
});
async function openReader(id, page = null, opts = {}) {
  stopAutoRead(); closeMenus(); closeReaderCtxMenu();
  // 顺序播放切换下一部时保持全屏状态，避免中途退出全屏；普通打开仍回到普通模式。
  if (!opts.keepFull) {
    readerFull = false; clearTimeout(fullBarTimer);
    $('#reader').classList.remove('full', 'show-top', 'show-bottom'); // 防止上一部残留全屏状态
  }
  const c = await api('/api/comics/' + encodeURIComponent(id));
  // 合集成员仍带真实文件夹、可被阅读入口命中；但按统一入口原则，外部入口（书签/推荐等）
  // 命中成员时改弹它所属合集主作品页。只有正在该成员详情页内点「开始阅读」才放行；
  // 顺序播放切部时用 opts.allowMember 放行。
  if (c.bundleInfo?.id && !opts.allowMember && !(state.view === 'detail' && state.comicId === id)) {
    $('#reader').hidden = true;
    return go('detail', { comicId: c.bundleInfo.id });
  }
  if (c.lost || !c.pageUrls?.length) { toast('关联漫画已失联，无法阅读'); return false; }
  // 单独从合集的某一分册进入阅读：自动补上该合集的顺序播放上下文，
  // 读到末页会像「顺序播放」一样接下一部（退出阅读器即结束）。
  if (!seqMode && c.bundleInfo?.id) {
    try {
      const b = await api('/api/comics/' + encodeURIComponent(c.bundleInfo.id));
      const items = (b.bundleItems || []).slice().sort((x, y) => (x.order || 0) - (y.order || 0));
      const at = items.findIndex(m => String(m.id) === String(c.id));
      if (at >= 0 && items.length > 1) {
        seqMode = { bundleId: b.id, items: items.map(m => ({ id: m.id, title: m.title, order: m.order })), idx: at };
      }
    } catch (_) { /* 合集读不到就按单本阅读 */ }
  }
  // 阅读器请求带上 read=1：超大页由后端降采样缓存，避免每页下载/解码几十 MB 原图。
  c.pageUrls = c.pageUrls.map(u => u + (u.includes('?') ? '&' : '?') + 'read=1');
  reader = { comic: c, index: 0 };
  readTrackStart(); // 阅读统计：本次阅读会话开始计时
  readTrack.lastPage = -1; // 换部作品时重置翻页基准：切书不算翻页
  scr.group = 0; scr.tops = []; lastProgressPage = -1; progressAt = 0;
  const r = $('#reader'); r.hidden = false;
  r.innerHTML = `<div class="reader-bar"><button id="rBack">‹ 返回</button><span class="rtitle">${esc(c.title)}</span>
    <span class="rspacer"></span><span id="rCount"></span><button id="rZoomInfo" class="rzoom-info" hidden title="按住 Ctrl + 滚轮缩放漫画；放大后可拖动平移。点击复位到 100%">100%</button><button id="rBookmark" title="为当前页添加书签">书签</button><button id="rHabit">习惯</button><button id="rAuto" title="${esc(currentHotkey() ? '自动阅读快捷键：' + hotkeyLabel(currentHotkey()) : '可在设置里配置自动阅读快捷键')}">自动阅读</button><button id="rBg">背景</button><button id="rHq" class="${hqOn() ? 'active' : ''}" title="高清化：锐化画面、提升对比度，让线条和文字更清晰（可随时开关）">高清</button><button id="rFit">适应宽度</button></div>
    <div class="reader-stage" id="rStage"></div>
    <div class="reader-seek" id="rSeek" title="拖动进度条翻页；点击任意位置可直接跳转">
      <div class="rseek-track" id="rSeekTrack"><div class="rseek-fill" id="rSeekFill"></div><div class="rseek-thumb" id="rSeekThumb"></div></div>
      <div class="rseek-tip" id="rSeekTip" hidden></div>
    </div>
    <div class="reader-foot"><span id="rFootHint"></span><input id="rPage" type="number" min="1"><span id="rTotal"></span></div>`;
  $('#rBack').onclick = closeReader;
  $('#rStage').onclick = e => {
    const hit = e.target.closest('.reader-hit'); if (hit) return flip(Number(hit.dataset.flip));
    if (!reader || habit().direction !== 'down') return;
    const sc = scrollEl(); if (!sc) return;
    // 连续长卷：点在右侧原生滚动条区域只滚动，不当作点击翻页
    const r = sc.getBoundingClientRect(), bar = sc.offsetWidth - sc.clientWidth;
    if (bar > 0 && e.clientX >= r.right - bar - 1 && e.clientX <= r.right) return;
    const rr = $('#rStage').getBoundingClientRect();
    flip(e.clientY - rr.top < rr.height * 0.5 ? -1 : 1); // 上半区上一页页首，下半区下一页页首
  };
  $('#rStage').onwheel = e => {
    // 按住 Ctrl（Mac 用 Command）时滚轮只缩放漫画：不翻页，也不触发浏览器整页缩放。
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); return zoomAt(e); }
    // 向下阅读是连续长卷：滚轮交给浏览器原生连续滚动，不再逐屏翻页
    if (habit().direction === 'down') { if (scr.raf) cancelScrollAnim(); return; }
    e.preventDefault();
    onFlipWheel(e); // 左右翻页习惯仍用滚轮翻页
  };
  $('#rPage').onchange = e => show(Number(e.target.value) - 1);
  $('#rHq').onclick = () => setHq(!hqOn());
  $('#rFit').onclick = () => {
    const s = $('#rStage'); s.classList.toggle('fit');
    const sc = scrollEl();
    if (sc) { cancelScrollAnim(); stopKeyHold(); setScreenHeight(); refreshTops(); scrollToGroup(scr.group, 0); }
    else s.scrollTop = 0;
    $('#rFit').textContent = s.classList.contains('fit') ? '适应屏幕' : '适应宽度';
  };
  resetZoom();
  bindZoomDrag();
  bindSeek();
  applyHq();
  buildReaderStage();
  // page 未指定：从上次读到的页续读；显式传 0（顺序播放下一部 / 「从头开始」）仍从第 1 页进。
  // page < 0：从「最后一屏」进入——顺序播放往前翻上一部时落在它的结尾。
  let start = (page === null || page === undefined) ? (Number(c.progress) || 0) : page;
  if (start < 0) {
    const step = habitStep(), n = c.pageUrls.length;
    start = Math.max(0, Math.floor((n - 1) / step) * step);
  }
  // show() 内部 groupStart 会把越界页数钳到最后一屏，页数变了也不会跳空。
  show(start, false, true);
  applyReaderBg();
  return true;
}
function openReaderHabitMenu(btn, force = false) {
  return openReaderMenuToggled('habit', btn, () => {
  const h = habit(), custom = !!reader?.comic.habitId, down = h.direction === 'down';
  const m = document.createElement('div');
  m.className = 'reader-menu habit-menu';
  m.innerHTML = `<div class="menu-label">每屏页数</div>
    <div class="habit-grid">${HABIT_PAGES.map(([id, , name]) => `<button data-habitpages="${id}" class="${String(h.pages) === id ? 'active' : ''}"${down && id === '2' ? ' disabled title="向下阅读固定单页"' : ''}>${name}</button>`).join('')}</div>
    <div class="menu-label">阅读方向</div>
    <div class="habit-grid three">${HABIT_DIRS.map(([id, name]) => `<button data-habitdir="${id}" class="${h.direction === id ? 'active' : ''}">${name}</button>`).join('')}</div>
    <div class="menu-hint">当前：${esc(h.name)}（${custom ? '本部单独设置' : '跟随默认'}）${down ? ' · 向下阅读固定单页' : ''}</div>
    <button id="rHabitReset" ${custom ? '' : 'disabled style="color:#777"'}>恢复默认习惯</button>`;
  return m;
  }, force);
}
/** 高清化开关：锐化 + 提对比的显示层增强，不改变原图；偏好持久化到设置。 */
function hqOn() { return !!state.boot?.settings?.readerHq; }
function applyHq() {
  const r = $('#reader'); if (!r) return;
  r.classList.toggle('hq-on', hqOn());
  const b = $('#rHq'); if (b) { b.classList.toggle('active', hqOn()); b.title = hqOn() ? '高清化：已开启，点击关闭' : '高清化：锐化画面、提升对比度，让线条和文字更清晰'; }
}
async function setHq(on) {
  const next = !!on;
  try {
    const r = await api('/api/settings', { method: 'POST', body: { readerHq: next } });
    state.boot.settings.readerHq = !!r.settings.readerHq;
  } catch (_) { state.boot.settings.readerHq = next; }
  applyHq();
  toast(next ? '高清化已开启' : '高清化已关闭');
}
async function applyComicHabit(id) {
  if (!reader) return;
  const comicId = reader.comic.id;
  try {
    const r = await api('/api/comics/' + comicId + '/habit', { method: 'POST', body: { habitId: id } });
    // 请求期间可能已退出阅读器或打开别的作品，丢弃过期结果
    if (!reader || reader.comic.id !== comicId) return;
    reader.comic.habitId = r.habitId || '';
    buildReaderStage();
    show(reader.index, false, true);
    openReaderHabitMenu($('#rHabit'), true);
    toast(id ? `本部已设为「${habit().name}」` : '已恢复默认习惯');
  } catch (e) { toast(e.message); }
}
/** 阅读页改习惯时只动一个维度，另一维度沿用当前值；向下阅读固定单页。 */
function habitIdFrom(pages, dir) { return (dir === 'down' ? '1' : pages) + '-' + dir; }
async function setDefaultHabit(pages, dir) {
  const cur = habitById(state.boot.settings.defaultHabitId);
  const id = habitIdFrom(pages || String(cur.pages), dir || cur.direction);
  if (id === state.boot.settings.defaultHabitId) return;
  try {
    const r = await api('/api/settings', { method: 'POST', body: { defaultHabitId: id } });
    state.boot.settings.defaultHabitId = r.settings.defaultHabitId;
    const h = habitById(id);
    const curLabel = $('#habitCurrent'); if (curLabel) curLabel.textContent = h.name;
    document.querySelectorAll('[data-defaulthabitpages]').forEach(b => b.classList.toggle('active', b.dataset.defaulthabitpages === String(h.pages)));
    document.querySelectorAll('[data-defaulthabitdir]').forEach(b => b.classList.toggle('active', b.dataset.defaulthabitdir === h.direction));
    toast('默认阅读习惯已设为「' + h.name + '」');
  } catch (e) { toast(e.message); }
}
function openReaderBgMenu(btn, force = false) {
  return openReaderMenuToggled('bg', btn, () => {
  const s = state.boot.settings, themes = state.boot.readerThemes || [];
  const m = document.createElement('div');
  m.className = 'reader-menu';
  const cur = currentBg().toLowerCase();
  m.innerHTML = BG_PRESETS.map(([c, n]) =>
    `<button data-readerpreset="${c}" class="${cur === c ? 'active' : ''}"><span class="sw" style="background:${c}"></span>${esc(n)}</button>`).join('') +
    (themes.length ? '<div class="menu-label">我的方案</div>' : '') +
    themes.map(t => `<button data-readertheme="${esc(t.id)}" class="${s.readerThemeId === t.id ? 'active' : ''}"><span class="sw" style="background:${esc(t.color)}"></span>${esc(t.name)}</button>`).join('');
  return m;
  }, force);
}
/* ---------------- 书签 ---------------- */
/** 当前屏幕显示的页码范围（双页习惯下为一组）。 */
function readerPageRange() {
  const step = habitStep(), last = reader.comic.pageUrls.length - 1;
  return [reader.index, Math.min(reader.index + step - 1, last)];
}
function bookmarksForReader() {
  if (!reader) return [];
  const [a, b] = readerPageRange();
  return (state.boot?.bookmarks || []).filter(x => x.comicId === reader.comic.id && x.page >= a && x.page <= b);
}
function updateBookmarkBtn() {
  const b = $('#rBookmark'); if (!b || !reader) return;
  const list = bookmarksForReader();
  b.classList.toggle('active', !!list.length);
  b.textContent = list.length ? '书签 ✓' : '书签';
  b.title = list.length ? '书签原因：' + (list[0].reason || '未填写') : '为当前页添加书签';
}
/** 书签变更后同步导航计数、阅读器按钮与书签页。 */
function refreshBookmarks(items) {
  if (items) state.boot.bookmarks = items;
  state.boot.stats.bookmarks = (state.boot.bookmarks || []).length;
  renderNav(); updateBookmarkBtn();
  if (state.view === 'bookmarks') render();
}
function openBookmarkModal(presetPage) {
  if (!reader) return;
  const [a, b] = readerPageRange();
  const pages = []; for (let i = a; i <= b; i++) pages.push(i);
  // 右键菜单可指定任意一页（如向下连续阅读时屏外的页），不在当前屏范围也补进候选并预选。
  const want = Number.isInteger(presetPage) && presetPage >= 0 && presetPage < reader.comic.pageUrls.length ? presetPage : null;
  if (want !== null && !pages.includes(want)) { pages.push(want); pages.sort((x, y) => x - y); }
  const existing = (state.boot?.bookmarks || []).filter(x => x.comicId === reader.comic.id);
  const find = p => existing.find(x => x.page === p);
  const inRange = existing.filter(x => x.page >= a && x.page <= b);
  let sel = want !== null ? want : inRange.length ? inRange[0].page : a;
  modal('书签', `<div class="hint" style="margin:0 0 10px">作品：${esc(reader.comic.title)}</div>
    <div class="bm-pages">${pages.map(p => `<button class="bm-page" data-bmpage="${p}">第 ${p + 1} 页${find(p) ? ' · 已有书签' : ''}</button>`).join('')}</div>
    <div class="bm-form"><label>做书签的原因</label><textarea id="bmReason" placeholder="例如：这一页的分镜很棒…"></textarea></div>`,
    `<button class="btn danger small" id="bmRemove">移除书签</button><span class="spacer"></span>
     <button class="btn small" data-close>取消</button><button class="btn primary small" id="bmSave">添加书签</button>`, true);
  const sync = () => {
    document.querySelectorAll('.bm-page').forEach(el => el.classList.toggle('active', Number(el.dataset.bmpage) === sel));
    const b = find(sel);
    $('#bmReason').value = b?.reason || '';
    $('#bmRemove').disabled = !b;
    $('#bmSave').textContent = b ? '保存修改' : '添加书签';
  };
  document.querySelectorAll('.bm-page').forEach(el => el.onclick = () => { sel = Number(el.dataset.bmpage); sync(); });
  $('#bmSave').onclick = async () => {
    try {
      const r = await api('/api/bookmarks', { method: 'POST', body: { comicId: reader.comic.id, page: sel, reason: $('#bmReason').value.trim() } });
      closeModal(); refreshBookmarks(r.items);
      toast(find(sel) ? '书签原因已更新' : `已在第 ${sel + 1} 页添加书签`);
    } catch (e) { toast(e.message); }
  };
  $('#bmRemove').onclick = async () => {
    const b = find(sel); if (!b) return;
    try {
      const r = await api('/api/bookmarks?id=' + encodeURIComponent(b.id), { method: 'DELETE' });
      closeModal(); refreshBookmarks(r.items); toast('书签已移除');
    } catch (e) { toast(e.message); }
  };
  sync();
}
/** 离屏构造本屏 1~2 张 img；decode() 完成后再挂进 #rPages，旧图全程不被销毁。 */
function flipPageImgs(order, urls) {
  return order.map(k => {
    const im = new Image();
    im.alt = '';
    im.dataset.page = String(k);
    im.src = urls[k];
    return im;
  });
}
function sameFlipImgs(box, order) {
  const cur = [...box.querySelectorAll('img[data-page]')].map(im => im.dataset.page);
  return cur.length === order.length && cur.every((v, i) => v === String(order[i]));
}
function show(i, fromAuto = false, instant = false) {
  if (!reader) return;
  closeReaderCtxMenu();
  hideSeqTip(); // 翻到下一页就让「已自动切换」提示消失（含自动阅读翻页）
  const token = ++flipDecodeToken;
  if (habit().direction === 'down') {
    scrollToGroup(groupStart(i) / habitStep(), instant ? 0 : undefined);
    if (!fromAuto) interruptAutoRead();
    return;
  }
  const urls = reader.comic.pageUrls, h = habit(), step = habitStep();
  // 同步更新 reader.index：一次滚轮手势可能连续 flip 两次，必须基于最新页计算
  reader.index = groupStart(i);
  const pages = step === 1 ? [reader.index] : [reader.index, reader.index + 1].filter(k => k < urls.length);
  // 从右到左时第一页在右边，因此双页的 DOM 顺序反转
  const order = h.direction === 'rtl' && step === 2 ? [...pages].reverse() : pages;
  const box = $('#rPages');
  const apply = readyImgs => {
    if (token !== flipDecodeToken || !reader || !box || !box.isConnected || $('#rPages') !== box) return;
    // 目标页与当前显示一致时不重建 DOM，避免首尾页越界重绘闪烁
    if (!sameFlipImgs(box, order)) box.replaceChildren(...(readyImgs || flipPageImgs(order, urls)));
    $('#rStage').scrollTop = 0;
    for (let k = reader.index + step; k < Math.min(urls.length, reader.index + step * 2); k++) { const x = new Image(); x.src = urls[k]; }
    for (let k = Math.max(0, reader.index - step); k < reader.index; k++) { const x = new Image(); x.src = urls[k]; }
  };
  if (instant) {
    // 进度条拖动 / 全屏重定位要求即时响应，不等待解码
    if (box) box.innerHTML = order.map(k => `<img src="${esc(urls[k])}" alt="" data-page="${k}">`).join('');
    apply(null);
  } else {
    const imgs = flipPageImgs(order, urls);
    Promise.all(imgs.map(im => im.decode
      ? im.decode().catch(() => {}) // 404/损坏时回退到直接显示，不卡在旧页
      : new Promise(res => { im.onload = res; im.onerror = res; }))).then(() => apply(imgs));
  }
  updatePageInfo(reader.index); flushProgress();
  if (!fromAuto) interruptAutoRead();
}
function flip(d) {
  if (!reader) return;
  hideSeqTip(); // 任何翻页都让「已自动切换」提示消失
  if (seqMode && seqAtEdge(d)) { seqGo(d); return; }
  if (habit().direction === 'down') { interruptAutoRead(); return scrollByGroups(d); }
  show(reader.index + d * habitStep());
}
function closeReader() {
  if (!reader) return;
  readTrackStop(); // 阅读统计：结束本次计时并落盘
  // 推荐阅读：退出前记下刚才读的是哪本、读到第几页，随后落到它的详情页
  const recJust = state.recReading;
  const recInfo = recJust ? { comicId: recJust.comicId, title: reader.comic?.title || '', page: reader.index || 0 } : null;
  seekDrag.on = false; seekDrag.group = -1; // 万一拖动中退出，仍要正常落盘
  const progressSaved = flushProgress();
  api('/api/flush', { method: 'POST', body: {} }).catch(() => {}); // 关闭时立即落盘节流中的进度
  stopAutoRead(); cancelScrollAnim(); stopKeyHold(); closeMenus();
  closeReaderCtxMenu();
  readerFull = false; clearTimeout(fullBarTimer);
  $('#reader').classList.remove('full', 'show-top', 'show-bottom'); // 元素会复用，class 必须清干净
  resetZoom(); // 缩放只在本次阅读会话内有效，下次打开回到 100%
  flipDecodeToken++; // 退出阅读器时作废等待中的解码回调
  reader = null;
  $('#reader').hidden = true; $('#reader').innerHTML = '';
  if (recJust) {
    state.recReading = null;
    state.recLast = recInfo;
    showRecDetail(recJust.comicId);
  }
  // 从比对预览进来的，退出阅读器后自动回到原来的比对弹窗并恢复预览，方便继续判断这两份。
  const dupJust = !!dupReturnId;
  if (dupReturnId) {
    const back = dupReturnId; dupReturnId = null;
    const pv = dupReturnPreview; dupReturnPreview = null;
    showDupCompare(back).then(() => {
      if (!pv || !pv.shown) return;
      const btn = [...document.querySelectorAll('#overlay [data-pv]')].find(b => b.dataset.pv === pv.targetId);
      if (btn) dupPreview(pv.targetId, btn, back, pv.shown);
    }).catch(() => {});
  }
  seqMode = null; // 退出阅读器即结束顺序播放
  hideSeqTip();
  // 从详情进入的阅读：等进度落盘后静默刷新底层详情，进度/时间立刻可见。
  // 推荐阅读（showRecDetail 会整页 render）和比对返回各有自己的刷新路径，这里跳过。
  if (!recJust && !dupJust && state.view === 'detail' && state.comicId) {
    progressSaved.then(() => refreshDetail());
  }
}

/* ---------------- 合集：顺序播放 ---------------- */
/** 顶部一行提示：已自动切换至第 N 部。5 秒后淡出，翻页也会立刻消失。 */
function showSeqTip(text) {
  const host = $('#reader');
  if (!host) return;
  let el = $('#seqTip');
  if (!el) {
    el = document.createElement('div');
    el.id = 'seqTip'; el.className = 'seq-tip';
    host.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(seqTipTimer);
  seqTipTimer = setTimeout(hideSeqTip, 5000);
}
function hideSeqTip() {
  clearTimeout(seqTipTimer); seqTipTimer = 0;
  const el = $('#seqTip'); if (el) el.classList.remove('show');
}
/** 当前这一屏是否已经顶到该部的首/末，再翻就该换部了。 */
function seqAtEdge(d) {
  if (!reader) return false;
  if (habit().direction === 'down') return d > 0 ? scr.group >= groupCount() - 1 : scr.group <= 0;
  const step = habitStep(), n = reader.comic.pageUrls.length;
  const last = Math.floor((n - 1) / step) * step;
  return d > 0 ? reader.index >= last : reader.index <= 0;
}
/** 开始顺序播放：默认从合集上次读到的分册续读（该分册沿用自身页进度）；
 *  显式传 startIndex（如「从头开始」/ 选集播放）则从该部第 1 页开始。 */
async function startBundlePlay(bundle, startIndex = null, opts = {}) {
  const items = (bundle?.bundleItems || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
  if (items.length < 2) return toast('合集至少要 2 部作品才能顺序播放');
  const bp = bundle?.bundleProgress;
  let at, resume = !!opts.resume;
  if (startIndex === null || startIndex === undefined) {
    if (bp && Number(bp.order) >= 1) { at = Number(bp.order) - 1; resume = true; }
    else at = 0;
  } else {
    at = Number(startIndex) || 0;
  }
  at = Math.max(0, Math.min(items.length - 1, at));
  seqMode = { bundleId: bundle.id, items: items.map(m => ({ id: m.id, title: m.title, order: m.order })), idx: at - 1 };
  const ok = await seqGo(1, true, { resume });
  if (!ok && seqMode) { seqMode = null; toast('合集里没有可阅读的作品'); }
}

/** 选集播放：弹窗列出合集全部作品，点一部即从那部开始按编纂顺序接着读。 */
function openBundleEpisodePicker(bundle) {
  const items = (bundle?.bundleItems || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
  if (!items.length) return toast('合集里还没有作品');
  const rows = items.map((m, i) => {
    const lost = !!m.lost;
    const prog = Math.max(0, Number(m.progress) || 0);
    const pages = Number(m.pages) || 0;
    const read = pages && prog >= pages - 1 ? '已读完' : prog > 0 ? `读到第 ${prog + 1} 页` : '未读';
    return `<button type="button" class="ep-pick ${lost ? 'disabled' : ''}" data-eppick="${i}" ${lost ? 'disabled' : ''} title="${esc(m.title)}">
      <span class="ep-no">${esc(m.order ?? i + 1)}</span>
      <span class="ep-name">${esc(m.title)}${m.code ? `<small>禁漫号 ${esc(m.code)}</small>` : ''}</span>
      <span class="ep-meta">${lost ? '已失联' : `${pages || '?'} 页 · ${read}`}</span>
    </button>`;
  }).join('');
  modal('选集播放', `<div class="hint" style="margin:0 0 10px">从选中的那部开始阅读，读到底会按合集编纂顺序自动接下一部（共 ${items.length} 部）。</div>
    <div class="ep-pick-list">${rows}</div>`,
    `<span class="spacer"></span><button class="btn" data-close>取消</button>`);
  document.querySelectorAll('[data-eppick]').forEach(el => {
    el.onclick = () => {
      const i = Number(el.dataset.eppick);
      closeModal();
      startBundlePlay(bundle, i, { resume: true });
    };
  });
}
/** 顺序播放切到下一部（dir=1）或上一部（dir=-1）；跳过失联作品。
 *  first + opts.resume：首部按它自己的阅读进度续读（合集「继续阅读」）；
 *  其余首部/向后翻仍从第 1 页开始，向前翻（dir<0）落在该部最后一屏。 */
async function seqGo(dir, first = false, opts = {}) {
  if (!seqMode || seqBusy) return false;
  if (!first && !reader) return false;
  let i = seqMode.idx + dir;
  const wasFull = readerFull, wasAuto = autoRead.on;
  seqBusy = true;
  stopKeyHold(); cancelScrollAnim(); // 切换途中别让按键连发/滚动动画继续作用到新作
  try {
    while (i >= 0 && i < seqMode.items.length) {
      const it = seqMode.items[i];
      flushProgress();
      const page = first ? (opts.resume ? null : 0) : (dir > 0 ? 0 : -1);
      const ok = await openReader(it.id, page, { allowMember: true, keepFull: wasFull });
      if (ok) {
        seqMode.idx = i;
        if (!first) {
          const no = Number(it.order) || i + 1;
          showSeqTip(`已自动切换至第 ${no} 部：${it.title}`);
        }
        if (wasAuto) startAutoRead();
        return true;
      }
      i += dir;
    }
    if (!first) toast(dir > 0 ? '已经是最后一部了' : '已经是第一部了');
    return false;
  } finally { seqBusy = false; }
}

/* ---------------- 阅读页右键菜单 ---------------- */
let readerCtxMenu = null, readerCtxSwallowClick = false, readerCtxSwallowTimer = 0;
function closeReaderCtxMenu() {
  if (!readerCtxMenu) return;
  readerCtxMenu.remove();
  readerCtxMenu = null;
}
/** 阅读器里的页地址带 read=1（降采样）；当作背景时用去掉该参数的原图地址。 */
function readerOriginalPageUrl(u) {
  try {
    const url = new URL(u, location.origin);
    url.searchParams.delete('read');
    return url.pathname + url.search;
  } catch (_) { return String(u || '').split('?')[0]; }
}
function openReaderCtxMenu(pageIndex, x, y) {
  if (!reader) return;
  const n = reader.comic.pageUrls.length;
  if (!(Number.isInteger(pageIndex) && pageIndex >= 0 && pageIndex < n)) return;
  closeReaderCtxMenu();
  closeMenus();
  const m = document.createElement('div');
  m.className = 'reader-ctx-menu';
  const bundleId = reader.comic.bundleInfo?.id || '';
  m.innerHTML = `<div class="reader-ctx-head">第 ${pageIndex + 1} 页 / 共 ${n} 页</div>
    <button type="button" data-rctx="bg-content">设为内容页背景</button>
    <button type="button" data-rctx="bg-nav">设为导航栏背景</button>
    <button type="button" data-rctx="cover">设为作品封面</button>
    ${bundleId ? '<button type="button" data-rctx="bundle-cover">设为合集封面</button>' : ''}
    <div class="reader-ctx-sep"></div>
    <button type="button" data-rctx="reveal">打开该页本地路径</button>
    <button type="button" data-rctx="bookmark">收藏书签</button>`;
  document.body.appendChild(m);
  readerCtxMenu = m;
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
  m.addEventListener('pointerdown', e => e.stopPropagation());
  m.addEventListener('click', e => {
    const btn = e.target.closest('[data-rctx]');
    if (!btn) return;
    e.preventDefault(); e.stopPropagation();
    const act = btn.dataset.rctx;
    closeReaderCtxMenu();
    readerCtxAction(act, pageIndex);
  });
}
async function readerCtxAction(act, pageIndex) {
  if (!reader) return;
  if (act === 'bookmark') return openBookmarkModal(pageIndex);
  if (act === 'cover') return readerSetCover(pageIndex);
  if (act === 'bundle-cover') return readerSetBundleCover(pageIndex);
  if (act === 'reveal') {
    const id = reader.comic.id;
    try {
      const r = await api('/api/comics/reveal-page', { method: 'POST', body: { id, page: pageIndex } });
      const name = r?.path ? String(r.path).split(/[\\/]/).pop() : '';
      toast('已在文件管理器中定位到该页' + (name ? '：' + name : ''));
    } catch (e) { toast(e.message || '打开该页本地路径失败'); }
    return;
  }
  if (act === 'bg-content' || act === 'bg-nav') await readerGuidePageBg(act === 'bg-nav' ? 'nav' : 'content', pageIndex);
}
/** 右键「设为作品封面」：调用现有封面接口把这一页设为封面，阅读器保持打开。 */
let readerCoverBusy = false;
async function readerSetCover(pageIndex) {
  if (!reader || readerCoverBusy) return;
  const id = reader.comic.id;
  readerCoverBusy = true;
  try {
    const r = await api('/api/comics/' + encodeURIComponent(id) + '/cover', { method: 'POST', body: { page: pageIndex } });
    // 旧后端不认识 page：只会回 rotate/mirror/width 而没有 comic，不能假成功。
    if (!r || !r.comic) throw new Error('需要重启客户端后生效');
    if (r.unchanged) { toast('这一页已经是作品封面'); return; }
    readerApplyCoverChange(id, r.comic);
    toast('已设为作品封面');
  } catch (e) {
    toast('设置封面失败：' + (e.message || '未知错误'));
  } finally { readerCoverBusy = false; }
}
/** 封面更新后同步当前视图里这部作品的封面地址（列表/首页卡片可能还挂着旧图）。 */
function readerApplyCoverChange(id, comic) {
  const patch = { coverUrl: comic.coverUrl || '', coverFullUrl: comic.coverFullUrl || '' };
  if (!patch.coverUrl) return;
  for (const c of state.comics || []) if (c.id === id) Object.assign(c, patch);
  if (state.detail && state.detail.id === id) Object.assign(state.detail, patch);
  for (const card of document.querySelectorAll('.card[data-card-id]')) {
    if (card.dataset.cardId !== id) continue;
    const img = card.querySelector('.card-cover img');
    if (!img) continue;
    if (patch.coverFullUrl) img.dataset.full = patch.coverFullUrl; else delete img.dataset.full;
    if (img.dataset.src) img.dataset.src = patch.coverUrl;
    else img.src = patch.coverUrl;
  }
}
/** 右键「设为合集封面」：把当前分册的这一页固定为所属合集封面（堆叠首图），分册自身封面不动。 */
let readerBundleCoverBusy = false;
async function readerSetBundleCover(pageIndex) {
  if (!reader || readerBundleCoverBusy) return;
  const c = reader.comic, bundleId = c.bundleInfo?.id;
  if (!bundleId) return;
  readerBundleCoverBusy = true;
  try {
    const r = await api('/api/comics/' + encodeURIComponent(bundleId) + '/cover',
      { method: 'POST', body: { page: pageIndex, memberId: c.id } });
    if (!r || !r.comic) throw new Error('需要重启客户端后生效');
    if (r.unchanged) { toast('这一页已经是合集封面'); return; }
    readerApplyBundleCoverChange(bundleId, r.comic);
    toast('已设为合集封面');
  } catch (e) {
    toast('设置合集封面失败：' + (e.message || '未知错误'));
  } finally { readerBundleCoverBusy = false; }
}
/** 合集封面更新后同步当前视图里的合集记录与堆叠首图（分册详情不在此列，退出后回合集重新取数）。 */
function readerApplyBundleCoverChange(bundleId, b) {
  const covers = Array.isArray(b.bundleCovers) ? b.bundleCovers.slice() : [];
  const patch = { coverUrl: b.coverUrl || '', coverFullUrl: b.coverFullUrl || '', bundleCovers: covers };
  for (const c of state.comics || []) if (c.id === bundleId) Object.assign(c, patch);
  if (state.detail && state.detail.id === bundleId) {
    // 详情堆叠的原图列表来自详情接口，退出阅读器后的详情刷新会重新补齐；这里先清掉旧原图避免显示旧封面。
    Object.assign(state.detail, patch, { bundleFullCovers: [] });
    for (const stack of document.querySelectorAll('.detail-stack')) {
      const imgs = stack.querySelectorAll('img.bundle-sheet');
      covers.forEach((url, i) => { const img = imgs[i]; if (img && url) img.src = url; });
    }
  }
  for (const card of document.querySelectorAll('.card[data-card-id]')) {
    if (card.dataset.cardId !== bundleId) continue;
    const imgs = card.querySelectorAll('.bundle-stack img.bundle-sheet');
    covers.forEach((url, i) => {
      const img = imgs[i];
      if (!img || !url) return;
      if (img.dataset.src) img.dataset.src = url;
      else img.src = url;
    });
  }
}
/** 右键「设为内容页 / 导航栏背景」只做引导：记住这一页 → 退出阅读器 → 进入设置「软件背景」→ 交给背景模块处理。 */
async function readerGuidePageBg(area, pageIndex) {
  if (!reader) return;
  const c = reader.comic, raw = c.pageUrls[pageIndex];
  if (!raw) return toast('这一页的信息还没准备好');
  const info = {
    comicId: c.id, pageIndex,
    url: readerOriginalPageUrl(raw),
    previewUrl: raw,
    name: `${c.title || '漫画'}-第${pageIndex + 1}页.jpg`
  };
  closeReaderCtxMenu();
  // 从比对预览 / 推荐阅读进入的阅读器退出后会弹回原弹窗；这里要去背景设置，顺手清掉返回标记。
  dupReturnId = null; dupReturnPreview = null;
  closeReader();
  const ok = await gotoSettingsCard('setAppBg', 'personal');
  if (!ok) return toast('没能打开背景设置，请从「设置 → 个性化设置 → 软件背景」手动设置');
  openBgFromPage(area, info);
}
/** 右键坐标落在哪一页。分页模式的透明翻页热区（.reader-hit）盖在页图上面，e.target 往往是热区而不是 img，
 *  所以按坐标做命中测试（elementsFromPoint 会返回图层的所有元素，能穿透热区），再按图片可视矩形兜底。 */
function readerPageAtPoint(x, y) {
  const st = $('#rStage');
  if (!st) return -1;
  const pick = el => {
    if (!(el instanceof Element) || !st.contains(el)) return null;
    const img = el.matches('img[data-page]') ? el : el.closest('img[data-page]');
    if (!img || !st.contains(img)) return null;
    const idx = Number(img.dataset.page);
    return Number.isInteger(idx) && idx >= 0 ? idx : null;
  };
  if (typeof document.elementsFromPoint === 'function') {
    for (const el of document.elementsFromPoint(x, y)) {
      const i = pick(el);
      if (i !== null) return i;
    }
  }
  // 兜底：缩放/裁剪后命中测试拿不到图时，按实际显示矩形判断（后画的页在上层，先查）
  const imgs = st.querySelectorAll('img[data-page]');
  for (let k = imgs.length - 1; k >= 0; k--) {
    const r = imgs[k].getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
      const idx = Number(imgs[k].dataset.page);
      if (Number.isInteger(idx) && idx >= 0) return idx;
    }
  }
  return -1;
}
document.addEventListener('contextmenu', e => {
  if (!reader || !$('#overlay').hidden) return;
  // 右键落在自定义菜单上：只压掉系统菜单，不重新弹一层
  if (e.target instanceof Element && e.target.closest('.reader-ctx-menu')) { e.preventDefault(); return; }
  // 工具栏/进度条/页脚等不在舞台内，不弹页菜单
  if (!(e.target instanceof Element) || !e.target.closest('#rStage')) return;
  const pageIndex = readerPageAtPoint(e.clientX, e.clientY);
  if (pageIndex < 0) return;
  e.preventDefault();
  openReaderCtxMenu(pageIndex, e.clientX, e.clientY);
});
// 点菜单外部 / 滚轮 / 翻页键收起菜单；不监听全局 scroll——底层推荐轮播与懒加载的程序化滚动会误关菜单。
document.addEventListener('pointerdown', e => {
  if (!readerCtxMenu) return;
  if (e.target instanceof Element && e.target.closest('.reader-ctx-menu')) return;
  closeReaderCtxMenu();
  readerCtxSwallowClick = true;
  clearTimeout(readerCtxSwallowTimer);
  readerCtxSwallowTimer = setTimeout(() => { readerCtxSwallowClick = false; }, 300);
}, true);
document.addEventListener('click', e => {
  if (!readerCtxSwallowClick) return;
  readerCtxSwallowClick = false; clearTimeout(readerCtxSwallowTimer);
  e.stopPropagation(); e.preventDefault();
}, true);
document.addEventListener('wheel', () => closeReaderCtxMenu(), { capture: true, passive: true });
// 翻页/滚动键只收起菜单、不拦截按键（翻页与滚动由原键盘逻辑照旧处理）。
const READER_CTX_CLOSE_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', ' ', 'Home', 'End']);
document.addEventListener('keydown', e => {
  if (!readerCtxMenu) return;
  if (e.key === 'Escape') {
    e.preventDefault(); e.stopPropagation();
    closeReaderCtxMenu();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (READER_CTX_CLOSE_KEYS.has(e.key)) closeReaderCtxMenu();
}, true);

/* ---------------- events ---------------- */
/** 自动阅读期间任何用户输入都会退出该模式；快捷键由专门的处理器接管。 */
function onAnyUserAction(e) {
  if (!autoRead.on || !reader) return;
  if (e.type === 'keydown' && isHotkeyEvent(e, currentHotkey())) return;
  const msg = '已进行其他操作，自动阅读已停止';
  // 开关按钮自行负责启停，否则捕获阶段先停掉后 click 会把它重新开启
  if (e.target instanceof Element && e.target.closest('#rAutoToggle')) return;
  // 菜单内部用 halt，避免捕获阶段重建菜单导致随后的 click 丢失
  if (e.target instanceof Element && e.target.closest('#rAuto,.auto-menu')) haltAutoRead(msg);
  else stopAutoRead(msg);
}
['mousedown', 'touchstart', 'wheel', 'contextmenu', 'keydown'].forEach(t => document.addEventListener(t, onAnyUserAction, true));
// 连续长卷的页高按阅读区宽度展开：窗口尺寸变化后重算占位高度与各页位置，保持当前页不跑偏
let readerResizeRaf = 0;
window.addEventListener('resize', () => {
  if (!reader || habit().direction !== 'down' || readerResizeRaf) return;
  readerResizeRaf = requestAnimationFrame(() => {
    readerResizeRaf = 0;
    if (!reader || habit().direction !== 'down') return;
    const s = scrollEl(); if (!s) return;
    const g = visibleGroup();
    setScreenHeight(); refreshTops();
    if (scr.raf) {
      scr.to = scr.snap >= 0
        ? Math.min(scr.tops[scr.snap] ?? scr.to, maxScroll())
        : Math.min(scr.to, maxScroll());
      return;
    }
    scr.group = g;
    s.scrollTop = Math.min(scr.tops[g] ?? 0, maxScroll());
    syncVisibleGroup();
  });
});
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
