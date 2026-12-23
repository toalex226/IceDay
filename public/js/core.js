/* IceDay 前端 · core.js
 * 基础层：DOM/转义/API 请求工具、Toast 与耗时遮罩、SVG 图标、全局 state 与共享派生函数。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

const $ = s => document.querySelector(s);
const pathName = p => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** 文件体积的紧凑展示（设置页占用空间、转发压缩包大小等共用）：KB / MB / GB 三级。 */
function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1073741824) return (v / 1073741824).toFixed(2) + ' GB';
  return v >= 1048576 ? (v / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(v / 1024)) + ' KB';
}
const api = async (url, opts = {}) => {
  const r = await fetch(url, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal // 长任务（测试登录/抓取）要能主动放弃，否则界面只能干等
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('请求失败 ' + r.status));
  return j;
};
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 2200);
}
/** 生成一次可中断操作的取消令牌，随请求体送给后端；点取消时 POST /api/cancel {token}。 */
function makeCancelToken() {
  const a = new Uint8Array(8);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(a);
  else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
  return [...a].map(x => x.toString(16).padStart(2, '0')).join('');
}
/** 告知后端中断指定令牌对应的操作。 */
async function cancelOperation(token) {
  if (!token) return;
  try { await api('/api/cancel', { method: 'POST', body: { token } }); } catch (_) {}
}

/* 耗时操作遮罩：超过 400ms 才出现，小库瞬时完成不会闪；文件量大时模糊整页 + 中心转圈。 */
let busyTimer = null, busyDepth = 0;
function busyOn(text, immediate = false, onCancel = null) {
  busyDepth++;
  if (busyDepth > 1) return; // 嵌套操作沿用最外层的提示
  clearTimeout(busyTimer);
  const show = () => {
    const el = $('#busyOverlay'); if (!el) return;
    const t = $('#busyText'); if (t) t.textContent = text || '正在处理，请稍候…';
    const btn = $('#busyCancel');
    if (btn) {
      btn.hidden = !onCancel;
      btn.disabled = false;
      btn.onclick = onCancel ? async () => {
        btn.disabled = true;
        try { await onCancel(); toast('已请求取消，当前操作结束后停止'); }
        catch (e) { toast('取消失败：' + e.message); btn.disabled = false; }
      } : null;
    }
    el.hidden = false;
  };
  if (immediate) show(); else busyTimer = setTimeout(show, 400);
}
function busyOff() {
  busyDepth = Math.max(0, busyDepth - 1);
  if (busyDepth) return;
  clearTimeout(busyTimer); busyTimer = null;
  const el = $('#busyOverlay'); if (el) el.hidden = true;
  const btn = $('#busyCancel'); if (btn) { btn.hidden = true; btn.onclick = null; }
}
async function withBusy(promise, text, immediate = false, onCancel = null) {
  busyOn(text, immediate, onCancel);
  try { return await promise; } finally { busyOff(); }
}
const ic = {
  home: '<svg viewBox="0 0 24 24"><path d="M3 10l9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/></svg>',
  lib: '<svg viewBox="0 0 24 24"><path d="M4 4h5v16H4zM10 4h4v16h-4zM15.5 5l4.5 15h-3l-4-14z"/></svg>',
  fav: '<svg viewBox="0 0 24 24"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 6h6l2 2h10v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z"/></svg>',
  clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>',
  forward: '<svg viewBox="0 0 24 24"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/></svg>'
};

// 密码框右侧的小眼睛：睁眼=当前明文（点一下隐藏），带斜线=当前掩码（点一下显示）。
const EYE_ON_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1.6 12S5.6 5.6 12 5.6 22.4 12 22.4 12 18.4 18.4 12 18.4 1.6 12 1.6 12z"/><circle cx="12" cy="12" r="3.2"/></svg>';
const EYE_OFF_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1.6 12S5.6 5.6 12 5.6 22.4 12 22.4 12 18.4 18.4 12 18.4 1.6 12 1.6 12z"/><circle cx="12" cy="12" r="3.2"/><path d="M3.4 3.4l17.2 17.2"/></svg>';

const state = {
  view: 'home', tag: '', tagField: '', comicId: '', q: '', sort: 'added', folderPath: '', collectionId: '',
  boot: null, home: null, comics: [], total: 0, page: 1, pages: 1, detail: null, profile: null, recycle: null, bookmarks: null,
  recommend: null, recommendFor: '',
  // 相似标签推荐：按作品 id 缓存「批号 / 抽签结果」，同一批号结果稳定，换批才推进。
  recBatches: {}, // { [comicId]: { batch:number, pool:Array, items:Array } }
  recPenalty: {}, // { [comicId]: string[] } 从来源批次带过来的「已见未选」作品，本批 -10
  recVisited: [], // 最近进入过的详情 id 栈，用于阻止返回时把已访问批次重新洗牌
  historyMarked: new Set(), // 本次会话已记入阅读历史的详情 id，避免同页重绘反复刷新 lastRead
  backStack: [], restoreScroll: 0, scrollMemory: {}, reviewDraft: '', reviewDraftFor: '', reviewEditing: '', pageMemory: {}, pendingResume: null,
  recReading: null, recLast: null, recReturn: null,
  leavingDetailGuard: null,
  showAllTags: false, sidebar: false, expanded: { library: true, favorites: true },
  // 详情编辑模式：封面缩放 + 标签 chip 勾选批量删除。width 草稿保存成功才落盘；勾选集仅界面态。
  detailEditing: false, detailEditId: null, detailDraft: null,
  detailPicked: null, // { tags:Set, authors:Set, characters:Set, works:Set } 勾选待删的标签
  selectMode: false, selectKind: 'delete', selected: new Set(), randomRefresh: false, randomPoolIds: null,
  // 首页「换一批」洗牌袋：一轮内每部作品恰好出现一次，杜绝短期重复；袋空才重新洗牌装袋。
  randomBag: [],        // 当前袋中尚未消费的作品 id（已 Fisher–Yates 洗牌，从尾部 pop）
  randomLastId: null,   // 上一批最后一部的 id，用于跨袋接缝防重复
  homeRecentRows: 2, // 首页「最近添加」初始两行；「查看更多」每次 +2 行
  batchIncludeManual: false, // 重抓全库时是否连手动标注的作品一起覆写（只是界面勾选，不写进设置文件）
  moveTarget: 'default',
  // 和谐模式：null=尚未初始化，首次 bootstrap 时按设置里的「默认打开」决定；之后只改界面态，不被后续 bootstrap 重置。
  harmony: null,
  harmonySettingCat: 'security', // 设置页左侧分区当前选中项（默认落在安全设置，方便找到和谐模式）
  prevView: null, // 上一次渲染的视图，用于判断是否刚进入设置页、决定要不要重放分区动画
  plugin: null, // 主插件包状态（兼容旧引用，指向 JMComic-Tag-Skill）；新代码使用 state.plugins
  plugins: [], // 已安装插件包列表（/api/plugins）
  pluginAvailable: [], // 可在线安装但当前未安装的插件包
  pluginStore: { items: [], source: '', fetchedAt: '', error: '', loaded: false, loading: false }, // GitHub 插件商店目录
  extraFetchLoaded: false,
  bundleDraft: null // 制作编辑弹窗的暂存选择
};
/** 标签搜索可指定的字段；key 与后端 TAG_FIELD_KEYS 一致。 */
const TAG_FIELDS = ['tags', 'characters', 'works', 'authors', 'shelfTags'];
/**
 * 无效标签（黑名单）匹配键：严格 1:1 同名匹配。
 * 只去除首尾空白，其余逐字符完全一致（不做全半角/繁简/大小写/标点/内部空白归一）。
 * 与后端 src/tag-normalize.js 的 ignoredKey 一致；优先用 bootstrap 里后端算好的 key。
 */
function ignoredKey(v) {
  return String(v == null ? '' : v).trim();
}
/** 已设为无效的标签在任何展示/操作入口都当作不存在：严格同名（仅去首尾空白）才隐藏，绝不误伤别的标签。 */
function visibleMeta(arr, field) {
  const ignored = new Set((state.boot?.ignoredTags || [])
    .filter(t => t.field === field).map(t => t.key || ignoredKey(t.name)));
  return (Array.isArray(arr) ? arr : []).filter(v => !ignored.has(ignoredKey(v)));
}
/** 每部作品可记住封面方向：旋转 0/90/180/270 + 左右镜像。用 CSS 变量统一作用到所有封面。 */
function coverState(c) {
  const r = Number(c?.coverRotate);
  return { rot: [0, 90, 180, 270].includes(r) ? r : 0, mirror: !!c?.coverMirror };
}
function coverClass(c) {
  const s = coverState(c);
  return `cover-r${s.rot}${s.mirror ? ' cover-mirror' : ''}`;
}
function coverStyle(c) {
  const s = coverState(c);
  return `--cov-rot:${s.rot}deg;--cov-flip:${s.mirror ? -1 : 1}`;
}
