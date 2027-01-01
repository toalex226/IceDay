/* IceDay v0.51 — 原生前端入口
 * 应用入口（必须最后加载）：窗口尺寸事件、退出确认钩子、hashchange、滚动节流、悬浮导航与启动 bootstrap。
 * 各功能模块位于 public/js/，加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

let windowResizeTimer = 0;
window.addEventListener('resize', () => {
  if (reader && habit().direction === 'down') { setScreenHeight(); refreshTops(); scrollToGroup(scr.group, 0); }
  // 右上角最大化 / 还原按钮改变窗口尺寸：自动切大 / 小窗口，并同步后端容量后重绘本页。
  clearTimeout(windowResizeTimer);
  windowResizeTimer = setTimeout(async () => {
    const key = autoWindowKey();
    applyPerRow(); applyDisplayPreset();
    // 与「上次真正渲染时的档位」比较：后端设置可能被冷启动校正或并发同步成相同值，
    // 拿它当判据会漏掉重绘，页面就停在旧档位取回的 4 部随机推荐上。
    // 窗口变窄后，编辑中的封面宽度可能超过新的可用上限：先按新上限收回，信息栏不会被挤没。
    if (state.view === 'detail' && state.detailEditing && state.detailDraft?.width)
      setDetailCoverWidth(state.detailDraft.width);
    if (key === renderedWindowKey) return;
    const saved = state.boot?.settings?.windowSize === 'small' ? 'small' : 'large';
    try {
      if (key !== saved) await pushWindowKey(key);
      renderedWindowKey = key;
      const keep = $('#content')?.scrollTop || 0;
      // 跨档就地重绘：复用已解码的卡片 DOM，只增删新档位差额，避免封面整批重新加载造成闪烁
      if (state.view !== 'settings') await render({ reuseDom: true }); // 设置页无档位内容，重绘只会丢正在输入的表单
      const c = $('#content'); if (c) c.scrollTop = keep;
      toast(key === 'small' ? '小窗口：每行 4 本 · 每页 32 部，封面更大' : '大窗口：每行 8 本 · 每页 96 部');
    } catch (e) { toast(e.message); }
  }, 220);
});
/** 离开设置页时，若批量抓取仍在进行先说明情况（抓取不会被离开打断）。 */
async function confirmLeaveSettings() {
  if (state.view !== 'settings' || !batchRunning) return true;
  return askConfirm('正在批量抓取',
    `<div style="font-size:13px;color:#666;line-height:1.9">批量抓取还在进行（${esc(batchProgress)}）。离开设置页<b>不会中断</b>抓取，但你暂时无法取消；随时回到设置页点「取消抓取」即可。<br>要现在离开吗？</div>`, '仍然离开');
}
/** 收集除抓取以外的未完成操作。 */
function collectExitReasons() {
  const out = [];
  const box = $('#reviewText');
  const draft = (box ? box.value : (state.reviewDraft || '')).trim();
  if (state.view === 'detail' && draft) {
    out.push({ key: 'review', text: '有尚未发表的书评', detail: '退出会丢失当前编辑的内容。' });
  }
  const r = $('#reader');
  if (reader && r && !r.hidden) {
    out.push({ key: 'read', text: autoRead.on ? '自动阅读进行中' : '阅读器正在打开', detail: '退出后阅读进度会在下次打开时按习惯恢复。' });
  }
  if (state.selectMode && state.selected.size) {
    out.push({ key: 'select', text: '正处于批量选择（已选 ' + state.selected.size + ' 部）', detail: '退出会取消本次批量操作。' });
  }
  const ov = $('#overlay');
  if (ov && !ov.hidden) out.push({ key: 'modal', text: '有未关闭的弹窗', detail: '退出会丢弃弹窗中未保存的内容。' });
  // 耗时操作（添加/刷新书库等）遮罩盖住界面时也要如实提醒，而不是让用户以为无事发生。
  const busy = $('#busyOverlay');
  if (busy && !busy.hidden) out.push({ key: 'busy', text: '有耗时操作正在进行', detail: '退出会中断本次操作；已经写入的数据不会丢失。' });
  return out;
}
/** 供 Electron 主进程在关闭窗口前读取：当前有哪些未完成的操作。实时查后端抓取状态，避免轮询停止后状态过期。返回 Promise<[{key,text,detail}]>。 */
window.__iceDayExitState = async () => {
  const out = [];
  const jmOn = typeof pluginEnabled === 'function' && pluginEnabled('JMComic-Tag-Skill');
  const ehOn = typeof pluginEnabled === 'function' && pluginEnabled('Ehentai-Tag');
  try {
    const [s, es] = await Promise.all([
      jmOn ? api('/api/metadata/batch-status').catch(() => null) : Promise.resolve(null),
      ehOn ? api('/api/ehentai-tag/batch-status').catch(() => null) : Promise.resolve(null)
    ]);
    if (s && s.running) out.push({ key: 'fetch', text: '正在批量抓取元数据 JMComic（' + s.done + '/' + s.total + '）', detail: '退出会中止本次抓取；已抓到的元数据会保留，未完成的下次可继续。' });
    if (es && es.running) out.push({ key: 'fetch', text: '正在批量抓取元数据 Ehentai（' + es.done + '/' + es.total + '）', detail: '退出会中止本次抓取；已抓到的元数据会保留，未完成的下次可继续。' });
    if ((!s || !s.running) && batchRunning) out.push({ key: 'fetch', text: '正在批量抓取元数据 JMComic' + (batchProgress ? '（' + batchProgress + '）' : ''), detail: '退出会中止本次抓取；已抓到的元数据会保留，未完成的下次可继续。' });
  } catch (_) {
    if (batchRunning) out.push({ key: 'fetch', text: '正在批量抓取元数据' + (batchProgress ? '（' + batchProgress + '）' : ''), detail: '退出会中止本次抓取；已抓到的元数据会保留，未完成的下次可继续。' });
  }
  return out.concat(collectExitReasons());
};
/** 软件内的退出确认卡（替代系统弹窗）。resolve(true) 表示确认退出。 */
window.__iceDayAskExit = reasons => new Promise(resolve => {
  const old = document.getElementById('exitOverlay');
  if (old) old.remove();
  const items = Array.isArray(reasons) ? reasons : [];
  const icons = {
    fetch: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/></svg>',
    review: '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/></svg>',
    read: '<svg viewBox="0 0 24 24"><path d="M4 19V5a2 2 0 0 1 2-2h12v18H6a2 2 0 0 1-2-2Z"/><path d="M8 7h7M8 11h7"/></svg>',
    select: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="m8 12 3 3 5-6"/></svg>',
    busy: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/></svg>',
    default: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>'
  };
  const list = items.length
    ? `<ul class="exit-list">${items.map(r => `<li class="exit-item"><span class="exit-ico">${icons[r.key] || icons.default}</span><span class="exit-copy"><b>${esc(r.text || '')}</b>${r.detail ? `<small>${esc(r.detail)}</small>` : ''}</span></li>`).join('')}</ul>`
    : '<p class="exit-empty">当前没有正在进行的任务，随时可以回来。</p>';
  const overlay = document.createElement('div');
  overlay.id = 'exitOverlay';
  overlay.className = 'exit-overlay';
  overlay.innerHTML = `<div class="exit-card" role="dialog" aria-modal="true" aria-label="退出 IceDay">
    <div class="exit-mark"><svg viewBox="0 0 24 24"><path d="M12 3v9"/><path d="M18.4 6.6a8 8 0 1 1-12.8 0"/></svg></div>
    <h2 class="exit-title">${items.length ? (items.length === 1 ? '还有一个操作没做完' : `还有 ${items.length} 个操作没做完`) : '要退出 IceDay 吗？'}</h2>
    <p class="exit-sub">${items.length ? '退出前确认一下，下面这些内容将不会被保存。' : '所有操作都已完成，数据已保存在本机。'}</p>
    ${list}
    <div class="exit-actions"><button class="btn" id="exitStay">继续留在 IceDay</button><button class="btn primary" id="exitQuit">确认退出</button></div>
    <div class="exit-hint">按 <kbd>Esc</kbd> 返回软件</div>
  </div>`;
  document.body.appendChild(overlay);
  let settled = false;
  const done = v => {
    if (settled) return;
    settled = true;
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    resolve(!!v);
  };
  const onKey = e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
  };
  document.addEventListener('keydown', onKey, true);
  $('#exitStay').onclick = () => done(false);
  $('#exitQuit').onclick = () => done(true);
  overlay.addEventListener('click', e => { if (e.target === overlay) done(false); });
  $('#exitStay').focus();
});
// 浏览器模式（非客户端）没有主进程拦截，退化成浏览器的标准离开确认（同步判断）。
if (!/Electron/i.test(navigator.userAgent)) {
  window.addEventListener('beforeunload', e => {
    const reasons = collectExitReasons();
    if (batchRunning) reasons.unshift({ key: 'fetch' });
    if (!reasons.length) return;
    e.preventDefault(); e.returnValue = '';
  });
}
window.addEventListener('hashchange', async () => {
  // 浏览器前进/后退离开详情同样要拦一下未发表的草稿。
  const oldId = state.view === 'detail' ? state.comicId : '';
  const nextHash = location.hash;
  const nextIsDetail = nextHash.startsWith('#detail/');
  const nextId = nextIsDetail ? decodeURIComponent(nextHash.slice('#detail/'.length)) : '';
  if (oldId && (!nextIsDetail || nextId !== oldId) && !(await confirmLeaveDetail())) {
    history.replaceState(null, '', '#detail/' + encodeURIComponent(oldId));
    renderNav();
    return;
  }
  if (state.view === 'settings' && nextHash !== '#settings' && !(await confirmLeaveSettings())) {
    history.replaceState(null, '', '#settings');
    renderNav();
    return;
  }
  applyHash(); renderNav(); render();
});

/* 下滑时鼠标会连续扫过几十张卡片：每张都跑阴影/位移/按钮淡入过渡 = 持续重绘掉帧。
 * 滚动期间统一关掉这些 hover 动效，停稳 100ms 后恢复，不影响点击与静态悬停。 */
let scrollIdleTimer = null;
function setupScrollIdle() {
  const content = $('#content');
  if (!content || setupScrollIdle.bound) return;
  setupScrollIdle.bound = true;
  content.addEventListener('scroll', () => {
    document.body.classList.add('is-scrolling');
    // 顺手记下当前视图的滚动位置，供进入详情后返回时恢复；和 is-scrolling 共用一次事件，不再多绑监听器。
    state.scrollMemory[viewKey()] = content.scrollTop;
    clearTimeout(scrollIdleTimer);
    scrollIdleTimer = setTimeout(() => document.body.classList.remove('is-scrolling'), 100);
  }, { passive: true });
}
setupScrollIdle();
/* 悬停式导航栏：鼠标进入左缘自动展开，移出侧栏后自动收起。
 * 按 clientX 判断而非 DOM 事件目标——侧栏宽度动画 / render 重建 DOM 都不会误判。
 * 收起加 30ms 延迟，鼠标移出后快速收纳，同时避免边界像素抖动误触发。 */
let navHoverCloseTimer = 0, navOpenWidth = 0;
function navOpenWidthPx() {
  if (!navOpenWidth) navWidthRead();
  return navOpenWidth;
}
function navWidthRead() {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--nav-w');
  const n = parseFloat(raw);
  navOpenWidth = Number.isFinite(n) && n > 0 ? n : 256;
}
document.addEventListener('mousemove', e => {
  if (navMode() !== 'hover') return;
  const opened = document.body.classList.contains('nav-open');
  // 收起时左缘感应带 12px；展开后整个侧栏宽度都算「在导航内」。宽度读自 CSS 变量 --nav-w。
  const zone = opened ? navOpenWidthPx() : 12;
  if (e.clientX <= zone) {
    clearTimeout(navHoverCloseTimer);
    if (!opened) toggleNavOpen(true);
  } else if (opened) {
    clearTimeout(navHoverCloseTimer);
    navHoverCloseTimer = setTimeout(() => {
      if (navMode() === 'hover' && document.body.classList.contains('nav-open')) toggleNavOpen(false);
    }, 30);
  }
}, { passive: true });
bootstrap().catch(e => { $('#content').innerHTML = `<div class="empty">初始化失败：${esc(e.message)}</div>`; });
