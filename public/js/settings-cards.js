/* IceDay 前端 · settings-cards.js
 * 设置页：卡片二级页面、分类切换、滚动与入场动画。由 settings.js 拆分而来。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 设置卡片：Windows 设置式二级页面 ---------------- */
/** 当前打开的二级卡片 key（id 或标题）；空串表示显示当前分类的入口列表。重绘后保持。 */
let openSetCardKey = '';
/** 跨视图跳转设置页时要直接打开的二级卡片（如失败库重抓 → setBatch 批量抓取元数据）；
 *  由 applySettingsCategory() 在进入设置页/重绘时消费，普通进入设置页仍是分类入口列表。 */
let pendingSetCardKey = '';
/** 进入二级页面前的入口列表滚动位置，返回时还原。 */
let settingsOverviewScroll = 0;
const SETTINGS_CAT_NAMES = { security: '安全设置', personal: '个性化设置', tags: '标签库设置', general: '通用设置', extra: '额外设置', about: '关于 IceDay' };
/** Windows 设置式入口行元数据：卡片 id → [图标 SVG 内容, 一句简介]。
 *  只在「设置分组入口列表」用图标 + 实心标题 + 浅色简介展示；无记录的插件卡片只显示标题。 */
const SET_CARD_META = {
  setAppBg: ['<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 15l-5-5L5 20"/>', '内容区与导航栏的背景图'],
  setNavText: ['<path d="M4 7V4h16v3"/><path d="M9 20h6"/><path d="M12 4v16"/>', '左侧导航栏的文字颜色'],
  setNavSection: ['<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>', '导航栏常驻、收纳还是悬停展开'],
  setHarmony: ['<path d="M17.9 17.9A10.4 10.4 0 0112 20c-6 0-10-8-10-8a18.5 18.5 0 015.1-5.9"/><path d="M9.9 4.2A9.3 9.3 0 0112 4c6 0 10 8 10 8a18.5 18.5 0 01-2.2 3.2"/><path d="M14.1 14.1a3 3 0 01-4.2-4.2"/><path d="M2 2l20 20"/>', '启动默认、模糊强度与退出密码'],
  setScreenLock: ['<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/>', '全屏遮罩与锁屏密码'],
  setScreenLockStyle: ['<circle cx="12" cy="12" r="7"/><path d="M12 5a7 7 0 017 7" stroke-width="2.2"/><circle cx="12" cy="12" r="1.6"/>', '锁屏圆环的四套外观，默认暖纸'],
  setFolders: ['<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/>', '管理已添加的书库目录'],
  setGeneral: ['<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', '阅读历史保留多少页'],
  setExports: ['<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>', '查看并打开打包生成的文件'],
  setHabit: ['<path d="M2 4h6a4 4 0 014 4v12a3 3 0 00-3-3H2z"/><path d="M22 4h-6a4 4 0 00-4 4v12a3 3 0 013-3h7z"/>', '每屏页数、阅读方向与画质'],
  setCrop: ['<path d="M6 2v14a2 2 0 002 2h14"/><path d="M18 22V8a2 2 0 00-2-2H2"/>', '只裁显示，不改原图'],
  setZip: ['<path d="M21 8v13H3V8"/><path d="M1 3h22v5H1z"/><path d="M10 12h4"/>', '转发压缩包的默认密码'],
  setIgnored: ['<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>', '按字段屏蔽不想要的标签'],
  setMerge: ['<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 009 9"/>', '把相近或同义标签统一成一个'],
  setSimilar: ['<path d="M20.6 13.4l-7.2 7.2a2 2 0 01-2.8 0L2 12V2h10l8.6 8.6a2 2 0 010 2.8z"/><circle cx="7" cy="7" r="1.4"/>', '搜索时视为同一作者的名字'],
  setHotkeys: ['<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>', '查看与修改快捷键'],
  setExtraPlugin: ['<path d="M9 3a2 2 0 014 0v1h4a1 1 0 011 1v4h1a2 2 0 010 4h-1v4a1 1 0 01-1 1h-4v-1a2 2 0 00-4 0v1H5a1 1 0 01-1-1v-4H3a2 2 0 010-4h1V5a1 1 0 011-1h4z"/>', '加载、删除已安装的插件包'],
  setTheme: ['<path d="M12 3a9 9 0 100 18h1.5a2.2 2.2 0 002-3 2.2 2.2 0 012-2.5H19a3 3 0 003-3c0-5-4.5-9.5-10-9.5z"/><circle cx="7.5" cy="11.5" r="1"/><circle cx="10.5" cy="7.5" r="1"/><circle cx="15" cy="7.5" r="1"/>', '自定义阅读背景颜色与方案'],
  setFetch: ['<path d="M4 15v3a2 2 0 002 2h12a2 2 0 002-2v-3"/><path d="M12 3v12"/><path d="M7 10l5 5 5-5"/>', '直连优先，遇验证由正常浏览器扩展取回页面'],
  setBatch: ['<path d="M12 2l9 5-9 5-9-5z"/><path d="M3 12l9 5 9-5"/><path d="M3 17l9 5 9-5"/>', '按禁漫号批量抓取元数据'],
  setEhBatch: ['<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>', '按作品名匹配 E-Hentai'],
  setLost: ['<path d="M10 13a5 5 0 007.5.5l2-2a5 5 0 00-7-7l-1.2 1.2"/><path d="M14 11a5 5 0 00-7.5-.5l-2 2a5 5 0 007 7l1.2-1.2"/>', '本地文件夹丢失后标记为失联'], setBackup: ['<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/><path d="M8 14h8"/><path d="M8 17h5"/>', '自动备份、删除标签前备份与一键还原'],
};
const SET_CARD_FALLBACK_ICON = '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>';
/** 把设置入口卡片头部重组成「图标 + 实心标题 + 浅色简介」，与 Windows 设置列表一致。
 *  只换头部内容、保留 h2/summary 元素本身（点击 / 键盘委托与 aria 状态都挂在它上面）；
 *  用 data-decorated 幂等，插件异步重渲染出新卡片时会再次被装饰。 */
function decorateSetCards(root = document) {
  root.querySelectorAll('.settings-groups .set-card').forEach(card => {
    const head = card.querySelector(':scope > h2, :scope > summary');
    if (!head || head.dataset.decorated === '1') return;
    const title = String(head.textContent || '').trim();
    if (!title) return;
    const meta = SET_CARD_META[card.id];
    head.dataset.decorated = '1';
    head.innerHTML = `<span class="set-row-ico" aria-hidden="true"><svg viewBox="0 0 24 24">${meta ? meta[0] : SET_CARD_FALLBACK_ICON}</svg></span><span class="set-row-text"><span class="set-row-title">${esc(title)}</span>${meta && meta[1] ? `<small class="set-row-desc">${esc(meta[1])}</small>` : ''}</span>`;
  });
}
function setCardKey(card) {
  if (card.id) return card.id;
  const head = card.querySelector(':scope > h2, :scope > summary');
  const titleEl = head?.querySelector('.set-row-title');
  return String((titleEl || head)?.textContent || '').trim();
}
/** 重放分区 / 二级页「从下方托出」动画。 */
function replaySettingsSlide() {
  const groups = $('.settings-groups');
  if (!groups) return;
  groups.classList.remove('settings-slide-in');
  void groups.offsetWidth; // 强制回流，保证连续切换时动画能重新播放
  groups.classList.add('settings-slide-in');
}
// 插件（锁屏等）会在操作后重新挂载卡片，用 MutationObserver 兜底恢复二级页状态。
// 只监听 childList：applySetCards 本身只改 class / aria / open 属性，不会造成回环。
let setGroupsObserver = null;
function observeSetGroups(groups) {
  if (!setGroupsObserver) setGroupsObserver = new MutationObserver(() => applySetCards());
  setGroupsObserver.disconnect();
  if (groups) setGroupsObserver.observe(groups, { childList: true, subtree: true });
}
/** 同步二级页状态：分类入口列表只显示标题行；进入二级页后只显示对应卡片并整页展开。 */
function applySetCards(root = document) {
  const cat = state.harmonySettingCat || 'security';
  const groups = root.querySelector('.settings-groups');
  decorateSetCards(root);
  const cards = [...root.querySelectorAll('.settings-groups .set-card')];
  let target = null;
  if (openSetCardKey) {
    target = cards.find(c => setCardKey(c) === openSetCardKey) || null;
    // 分类已切换时不应残留旧分类的详情态
    if (target && (target.dataset.setcat || '') !== cat) { openSetCardKey = ''; target = null; }
  }
  const detail = !!target;
  if (groups) groups.classList.toggle('has-detail', detail);
  cards.forEach(card => {
    const head = card.querySelector(':scope > h2, :scope > summary');
    if (!head) return;
    const open = detail && card === target;
    card.classList.toggle('set-open', open);
    if (card.tagName === 'DETAILS') card.open = open;
    head.setAttribute('role', 'button');
    head.setAttribute('tabindex', '0');
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  const back = $('#settingsBack');
  const backCat = $('#settingsBackCat');
  if (back) {
    back.hidden = !detail;
    if (detail && backCat) backCat.textContent = SETTINGS_CAT_NAMES[cat] || '设置';
    back.setAttribute('aria-label', `返回${SETTINGS_CAT_NAMES[cat] || '设置'}`);
  }
  observeSetGroups(groups);
}
function openSetCard(card) {
  const key = setCardKey(card);
  if (!key || openSetCardKey === key) return;
  const sc = $('#content');
  if (sc) settingsOverviewScroll = sc.scrollTop;
  openSetCardKey = key;
  applySetCards();
  if (sc) sc.scrollTop = 0; // 二级页从顶部开始显示
  replaySettingsSlide();
}
function closeSetCard() {
  if (!openSetCardKey) return;
  openSetCardKey = '';
  applySetCards();
  const sc = $('#content');
  if (sc) sc.scrollTop = settingsOverviewScroll;
  replaySettingsSlide();
}
/** 直接跳转到设置页某个二级卡片：自动切到卡片所属分类、进入二级页并回到顶部。
 *  任何页面都可调用；卡片由插件异步挂载时，会等它出现后再展开。
 *  @param {string} cardKey 卡片 id（如 'setBatch' 批量抓取元数据）
 *  @param {string} cat 分类 key（如 'extra' 额外设置）；省略时沿用当前分类 */
async function gotoSettingsCard(cardKey, cat) {
  if (!cardKey) return false;
  state.harmonySettingCat = cat || state.harmonySettingCat || 'security';
  pendingSetCardKey = cardKey;
  if (state.view === 'settings') {
    applySettingsCategory(true);
    const sc = $('#content'); if (sc) sc.scrollTop = 0;
    return true;
  }
  await go('settings');
  // go() 不等 render() 完成：等目标卡片挂载好并确认已进入二级页（插件前端异步加载）。
  for (let i = 0; i < 40; i++) {
    const card = document.querySelector(`.settings-groups .set-card[id="${cardKey}"]`);
    if (card) {
      if (!card.classList.contains('set-open')) { openSetCardKey = cardKey; applySetCards(); }
      const sc = $('#content'); if (sc) sc.scrollTop = 0;
      return true;
    }
    await new Promise(r => setTimeout(r, 100));
  }
  return false;
}
// 事件委托：设置页整页重绘 / 插件异步插卡都不需要重复绑定。
document.addEventListener('click', e => {
  if (e.target?.closest?.('#settingsBack')) { closeSetCard(); return; }
  const sum = e.target?.closest?.('.settings-groups details.set-card > summary');
  if (sum) { e.preventDefault(); openSetCard(sum.parentElement); return; }
  const h2 = e.target?.closest?.('.settings-groups .set-card > h2');
  if (!h2 || e.target.closest('button,a,input,select,textarea,label')) return;
  openSetCard(h2.parentElement);
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const h2 = e.target?.closest?.('.settings-groups .set-card > h2');
  if (!h2 || e.target !== h2) return;
  e.preventDefault();
  openSetCard(h2.parentElement);
});

/** 设置页左侧分类：用 body 上的 data 属性控制显示哪一组，类似 Windows 设置的分区导航。
 *  @param {boolean} replay 是否重放「从下方托出」动画。只在真正切换分区时传 true；
 *   render() 每次重绘设置页只同步选中态，不再重放动画，避免点选项/保存后内容整体跳动到顶部。 */
function applySettingsCategory(replay = false) {
  const cat = state.harmonySettingCat || 'security';
  if (replay) {
    // 有明确跳转目标（如失败库重抓 → 批量抓取元数据）时直接打开该卡片；
    // 普通进入设置页 / 用户切换分类时才回到分类入口列表。
    openSetCardKey = pendingSetCardKey || '';
  }
  if (pendingSetCardKey) pendingSetCardKey = '';
  document.body.dataset.settingsCat = cat;
  document.querySelectorAll('.settings-cat').forEach(b => b.classList.toggle('active', b.dataset.settingscat === cat));
  const groups = $('.settings-groups');
  if (!groups) return;
  applySetCards();
  if (replay) replaySettingsSlide();
  else groups.classList.add('settings-slide-in');
}
/** 视图切换转场：整页内容从下方轻轻滑入，手感与设置页分区一致。
 *  只在「真正切换视图」时播放（prevView !== v）：翻页 / 收藏 / 改标签 / 发表书评等
 *  同视图内重绘一律不播放，否则每次重绘都会重放动画，造成闪烁与滚动跳动。
 *  设置页自带分区动画，跳过以免位移叠加。动画结束即移除 class，避免 transform 常驻合成层。 */
function playViewEnter(v, prevView) {
  const content = $('#content');
  if (!content || v === 'settings' || prevView === v) return;
  content.classList.remove('view-enter');
  void content.offsetWidth; // 强制回流，保证连续切换时动画能重新播放
  content.classList.add('view-enter');
}
document.addEventListener('animationend', e => {
  if (e.target && e.target.id === 'content' && e.animationName === 'viewSlideUp') {
    e.target.classList.remove('view-enter');
  }
});
