/* IceDay 前端 · keyboard.js
 * 键盘导航模式：方向键移动、Enter 激活、焦点恢复与键盘事件。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* 键盘选择模式：任何含卡片网格的页面按 ↑↓←→ 进入，选中项轻微放大凸显。
 * 选择池 = 作品卡片 + 分页按钮 + 「查看更多 / 换一批」等控制按钮，
 * 这样纯键盘也能翻页、展开更多，不会走到列表末尾就无处可去。
 * 行/列判定用「累加 offsetTop/offsetLeft 到 #content」的稳定坐标 + 容差分组：
 * 与页面滚动无关，也不受各元素 offsetParent 不同的影响，同一行元素必然同 top。
 * 切勿改回 getBoundingClientRect 视口坐标——它会随滚动漂移，且 content-visibility:auto
 * 未渲染卡片返回估算矩形，行分组会算错，表现为「只有下键能用 + 焦点随机跳动」。
 * 分区标题栏里的按钮（换一批）、分页栏 / 查看更多都是独立按钮行，↑↓ 可直接到达；
 * 卡片行仍优先落卡片，作品浏览不会被按钮打断。
 * 激活选视口内中间行的中间列（四个方向都留有空间，不会一进来 ↑← 就撞边界）；
 * ←→ 同行移动、到行首/行尾停住；↑↓ 跨行并保持所在列；Enter 等同鼠标点击；
 * Esc 或鼠标点击其他位置退出；重绘后按语义 id 恢复选中（见 render 里的 syncKbFocus）。 */
const kbSel = { active: false, id: '', lastCardId: '' }; // lastCardId：方向键上最后选中的作品卡片
let kbAfterPage = false, kbAfterPageTimer = 0; // Enter 激活分页按钮：下一帧重绘后把焦点放到第一张作品
const KB_ROW_TOL = 6; // 同一行的垂直容差（px），兼容卡片与按钮的微小错位
function kbItems() {
  return [...document.querySelectorAll(
    '#content .card, #content .page-btn:not(:disabled), #content .more, #content .detail-back')];
}
function kbItemId(el) {
  if (el.classList.contains('card'))
    return el.dataset.read || el.dataset.recread || el.dataset.sel || el.dataset.detail || el.dataset.dupcompare || '';
  if (el.id) return '#' + el.id;                  // #homeMore / #reroll / #recReroll / #pageJumpBtn
  if (el.dataset.gotopage != null)                // 上一页 / 下一页：翻页后按语义恢复，可连按 Enter 翻页
    return Number(el.dataset.gotopage) < (state.page || 1) ? 'btn:prev' : 'btn:next';
  return 'btn:' + (el.className || el.tagName);
}
/** 相对 #content 的稳定坐标：沿 offsetParent 链累加。与滚动无关、同一行元素同 top。 */
function kbGeom(el) {
  let top = 0, left = 0, n = el;
  const root = document.querySelector('#content');
  while (n && n !== root) { top += n.offsetTop; left += n.offsetLeft; n = n.offsetParent; }
  return { top, left };
}
function kbFirstVisible(items) {
  const box = $('#content')?.getBoundingClientRect();
  const top = box ? box.top : 0, bottom = window.innerHeight;
  for (let i = 0; i < items.length; i++) {
    const r = items[i].getBoundingClientRect();
    if (r.bottom > top && r.top < bottom) return i;
  }
  return 0;
}
/** 激活起点取「视口内中间行的中间列」的卡片：选左上角第一张时 ↑ 与 ← 天然撞边界，
 *  按了像没反应（用户会以为其他方向键坏了）；取中间则四个方向都留有可移动空间。 */
function kbBestStart(items) {
  const box = $('#content')?.getBoundingClientRect();
  const top = box ? box.top : 0, bottom = window.innerHeight;
  const vis = items.filter(el => {
    if (!el.classList.contains('card')) return false;
    const r = el.getBoundingClientRect();
    return r.bottom > top && r.top < bottom;
  });
  if (!vis.length) return kbFirstVisible(items);
  const sorted = vis.map(el => ({ el, t: kbRowTop(el), l: kbGeom(el).left }))
    .sort((a, b) => a.t - b.t || a.l - b.l);
  const rows = [];
  for (const x of sorted) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(x.t - last.t) <= KB_ROW_TOL) last.items.push(x.el);
    else rows.push({ t: x.t, items: [x.el] });
  }
  const row = rows[Math.floor(rows.length / 2)] || rows[0];
  const pick = row.items[Math.floor(row.items.length / 2)] || row.items[0];
  return items.indexOf(pick);
}
function kbFocus(el) {
  document.querySelectorAll('.kb-focus').forEach(x => x.classList.remove('kb-focus'));
  el.classList.add('kb-focus');
  kbSel.active = true; kbSel.id = kbItemId(el);
  if (el.classList.contains('card')) kbSel.lastCardId = kbItemId(el);
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function kbClear() {
  kbSel.active = false; kbSel.id = '';
  document.querySelectorAll('.kb-focus').forEach(x => x.classList.remove('kb-focus'));
}
function kbActivate() {
  const items = kbItems();
  if (!items.length) return;
  // 焦点若还停在输入框（最常见：分页栏的页码框），先失焦。否则后续 ↑↓←→ 与 Enter
  // 仍会被 typing 守卫吞掉，表现为「按第一下没反应、界面像卡住」。
  const ae = document.activeElement;
  if (ae instanceof HTMLElement && ae.matches('input,textarea,[contenteditable]')) ae.blur();
  // 每次进入模式都提示：既是操作说明，也能自证加载的是新脚本（按 ↓ 没弹 = 客户端仍在跑旧代码）。
  toast('键盘选择模式 · b1800 · ↑↓←→ 移动 · Enter 打开/翻页 · Esc 退出');
  kbFocus(items[kbBestStart(items)]);
}
/** 行坐标：用真实几何位置。分区标题栏里的「换一批」因此成为独立行，↑↓ 能直接到达它。
 *  旧版把标题栏按钮伪装成「第一行卡片」的 top，结果 ↑↓ 跨行时 dy 分支总优先落卡片，
 *  按钮永远被跳过，只能靠 ←→ 横穿整行才碰到——表现就是「方向键选不中换一批」。
 *  现在它和分页栏 /「查看更多」一样是独立按钮行：↑↓ 到达、←→ 在行内停住。 */
function kbRowTop(el) {
  return kbGeom(el).top;
}
function kbMove(dx, dy) {
  const items = kbItems();
  if (!items.length) return;
  const cur = items.find(el => kbItemId(el) === kbSel.id);
  if (!cur) { kbFocus(items[kbFirstVisible(items)]); return; }
  const g = kbGeom(cur), rt = kbRowTop(cur);
  if (dx) {
    const row = items.filter(el => Math.abs(kbRowTop(el) - rt) <= KB_ROW_TOL)
      .sort((a, b) => kbGeom(a).left - kbGeom(b).left);
    const n = row[row.indexOf(cur) + dx];
    if (n) kbFocus(n); // 到行首/行尾停住，不换行
    return;
  }
  const cand = items.filter(el => dy < 0 ? kbRowTop(el) < rt - KB_ROW_TOL : kbRowTop(el) > rt + KB_ROW_TOL);
  if (!cand.length) return;
  const rowTop = dy < 0
    ? Math.max(...cand.map(el => kbRowTop(el)))
    : Math.min(...cand.map(el => kbRowTop(el)));
  const row = cand.filter(el => Math.abs(kbRowTop(el) - rowTop) <= KB_ROW_TOL)
    .sort((a, b) => Math.abs(kbGeom(a).left - g.left) - Math.abs(kbGeom(b).left - g.left));
  // 同行优先落在作品卡片；只有纯按钮行（分页栏 / 查看更多）才落在按钮上
  const target = row.find(el => el.classList.contains('card')) || row[0];
  if (target) kbFocus(target);
}
function syncKbFocus() {
  if (!kbSel.active) return;
  // 翻页后的语义：焦点落到新页第一部作品，而不是继续停在「下一页」按钮上。
  if (kbAfterPage) {
    kbAfterPage = false;
    const first = kbItems().find(x => x.classList.contains('card'));
    if (first) { kbFocus(first); return; }
  }
  const el = kbItems().find(x => kbItemId(x) === kbSel.id);
  if (el) {
    document.querySelectorAll('.kb-focus').forEach(x => x.classList.remove('kb-focus'));
    el.classList.add('kb-focus');
  } else kbClear(); // 当前页已没有这一项（翻到边界 / 删除 / 切视图）：退出模式
}
// 鼠标点击其他位置即退出模式；点中选中项本身不拦（走正常点击 / 翻页逻辑）
document.addEventListener('pointerdown', e => {
  if (kbSel.active && !(e.target instanceof Element && e.target.closest('.kb-focus'))) kbClear();
}, true);
document.addEventListener('keydown', e => {
  const fullKey = actionKey('hotkeyFullscreen');
  const macFull = e.ctrlKey && e.metaKey && (e.key === 'f' || e.key === 'F');
  const isFull = (!!fullKey && isHotkeyEvent(e, fullKey)) || macFull;
  // 全屏键只在阅读器里生效；别处拦掉浏览器默认全屏，避免界面状态不一致
  if (isFull) e.preventDefault();

  const typing = e.target instanceof Element && e.target.closest('input,textarea,[contenteditable]');
  // 方向键专属：只有「文本输入」才算打字。页码框等 number/button 类控件不抢方向键，
  // 否则焦点留在分页页码框里时 ↑↓←→ 会完全没反应（用户会以为软件卡住）。
  // 其它快捷键仍沿用上面的 typing，避免改动已验证的按键行为。
  const textTyping = e.target instanceof Element && e.target.closest(
    'input[type="text"],input[type="search"],input:not([type]),textarea,[contenteditable]');
  // 剪贴板导入特意放在弹窗判断之前：结果窗口不关时，可以连续导入下一部。
  const importKey = actionKey('hotkeyImportMeta');
  if (importKey && !typing && !e.repeat && !hotkeyCapture && isHotkeyEvent(e, importKey)) {
    e.preventDefault(); return importMetaFromClipboard();
  }
  // 切换和谐模式：主界面与阅读器内均可用；有弹窗或正在输入时不抢键。
  const harmonyKey = actionKey('hotkeyHarmonyToggle');
  if (harmonyKey && !e.repeat && !typing && !hotkeyCapture && $('#overlay').hidden &&
      isHotkeyEvent(e, harmonyKey) &&
      window.IceDayHarmony && typeof window.IceDayHarmony.toggleHarmony === 'function') {
    e.preventDefault(); return window.IceDayHarmony.toggleHarmony();
  }
  // 立即锁屏：弹窗打开或正在输入时也响应（快捷键录入状态除外），避免被下层界面挡住。
  const screenLockKey = actionKey('hotkeyScreenLock');
  if (screenLockKey && !e.repeat && !hotkeyCapture && isHotkeyEvent(e, screenLockKey) &&
      window.IceDayScreenLock && typeof window.IceDayScreenLock.lock === 'function') {
    e.preventDefault(); return window.IceDayScreenLock.lock();
  }
  // 返回上一页（组合可在设置里改）。客户端导航走 replaceState、浏览器历史是空的，
  // 拦下默认后退改走软件内的导航历史，避免按了没反应。
  const backKey = actionKey('hotkeyBack');
  if (backKey && !reader && $('#overlay').hidden && !typing &&
      isHotkeyEvent(e, backKey) && state.backStack.length) {
    e.preventDefault(); return goBack();
  }
  if (e.key === 'Enter' && e.target instanceof Element && e.target.id === 'rAutoCustom') {
    e.preventDefault(); return setAutoInterval(e.target.value, $('#rAuto'));
  }
  if (e.key === 'Enter' && e.target instanceof Element && e.target.id === 'pageJump') {
    e.preventDefault(); return jumpToPage(e.target.value);
  }
  if (!$('#overlay').hidden) { // 书签等弹窗打开时不响应阅读器快捷键
    // lockEsc 弹窗（重复作品移入清单）连 Esc 也不关；其余弹窗（含 strictClose 合集编辑）Esc 仍可关闭。
    if (e.key === 'Escape' && $('#overlay').dataset.lockEsc !== '1') closeModal();
    if (e.key === 'Escape') closeMenus();
    return;
  }
  // 抓取当前作品（详情页）：走在线通道；连不上时仍可用剪贴板导入这条备用路径。
  const fetchKey = actionKey('hotkeyFetchMeta');
  if (fetchKey && !e.repeat && !typing && isHotkeyEvent(e, fetchKey) &&
      !reader && state.view === 'detail' && state.detail?.id &&
      window.IceDayJmTag && typeof window.IceDayJmTag.fetchMeta === 'function') {
    e.preventDefault(); return window.IceDayJmTag.fetchMeta();
  }
  if (reader) {
    // 全屏键（设置里可改，macOS 另保留 Ctrl+Cmd+F）；全屏中 Esc 先退出全屏，不直接关闭阅读器
    if (isFull) {
      e.preventDefault(); if (!e.repeat) setReaderFull(!readerFull); return;
    }
    if (e.key === 'Escape' && readerFull) { e.preventDefault(); setReaderFull(false); return; }
    if (e.target instanceof Element && e.target.closest('input')) return;
    if (isHotkeyEvent(e, currentHotkey())) {
      e.preventDefault();
      if (!e.repeat) {
        const was = autoRead.on;
        startAutoRead();
        toast(was ? '自动阅读已重新开始' : `自动阅读已开启，每 ${autoInterval()} 秒翻一页`);
      }
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      if (e.key === '0') { e.preventDefault(); return resetZoom(); }
      if (e.key === '=' || e.key === '+') { e.preventDefault(); return zoomBy(1.2); }
      if (e.key === '-' || e.key === '_') { e.preventDefault(); return zoomBy(1 / 1.2); }
    }
    if (e.key === 'Escape') return closeReader();
    const dir = habit().direction, key = e.key;
    const next = dir === 'rtl' ? ['ArrowLeft', 'PageUp', ' ']
      : dir === 'down' ? ['ArrowDown', 'PageDown', ' ', 'ArrowRight']
        : ['ArrowRight', 'PageDown', ' '];
    const prev = dir === 'rtl' ? ['ArrowRight', 'PageDown']
      : dir === 'down' ? ['ArrowUp', 'PageUp', 'ArrowLeft']
        : ['ArrowLeft', 'PageUp'];
    if (next.includes(key) || prev.includes(key)) {
      e.preventDefault();
      const d = next.includes(key) ? 1 : -1;
      if (habit().direction === 'down') { if (!e.repeat) startKeyHold(d); }
      else flip(d);
      return;
    }
    if (key === 'Home') show(0);
    else if (key === 'End') show(reader.comic.pageUrls.length - 1);
    return;
  }
  // 键盘选择模式：Esc 退出模式，Enter 打开选中项（卡片进阅读器/详情，按钮等同点击），
  // 方向键在未激活时进入模式并选中视口内第一项，已激活时在卡片与分页/更多按钮间移动。
  if (kbSel.active && e.key === 'Escape') { e.preventDefault(); kbClear(); return; }
  if (kbSel.active && e.key === 'Enter' && !typing) {
    e.preventDefault();
    const el = document.querySelector('.kb-focus');
    if (el) {
      // 全局规则：分页按钮翻页后焦点到新页第一张作品；返回按钮直接退出键盘模式。
      if (el.classList.contains('page-btn')) {
        kbAfterPage = true;
        clearTimeout(kbAfterPageTimer);
        kbAfterPageTimer = setTimeout(() => { kbAfterPage = false; }, 3000);
      }
      if (el.classList.contains('detail-back')) kbClear();
      el.click();
    } else kbClear();
    return;
  }
  if (!textTyping && !hotkeyCapture && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
    const sel = document.querySelector('.kb-focus');
    if (kbSel.active && sel) {
      e.preventDefault();
      const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
      const dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
      kbMove(dx, dy);
      return;
    }
    if (kbItems().length) { e.preventDefault(); kbActivate(); return; }
  }
  if (e.key === 'Escape' && $('#overlay').dataset.lockEsc !== '1') closeModal();
  closeMenus();
});
$('#overlay').addEventListener('click', e => { if (e.target.id === 'overlay' && e.target.dataset.strictClose !== '1') closeModal(); });
document.addEventListener('keyup', e => {
  if (hold.dir && ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', ' ', 'ArrowLeft', 'ArrowRight'].includes(e.key)) stopKeyHold();
});
window.addEventListener('blur', stopKeyHold);
