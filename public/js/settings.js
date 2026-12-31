/* IceDay 前端 · settings.js
 * 设置页：快捷键设置、无效标签库、插件卡片与挂载、设置分类与重绘入场动画。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 自动阅读快捷键 ---------------- */
const DEFAULT_AUTO_HOTKEY = 'Ctrl+Shift+KeyA';
const HOTKEY_NAMES = { Space: '空格', Enter: '回车', Escape: 'Esc', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  PageUp: 'PageUp', PageDown: 'PageDown', Home: 'Home', End: 'End', Backspace: '退格', Tab: 'Tab',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Backquote: '`' };
/* ---------------- 通用快捷键面板 ---------------- */
const HOTKEY_ACTIONS = [
  { key: 'hotkeyImportMeta', name: '从剪贴板导入元数据', scope: '任意界面', def: 'Ctrl+Shift+KeyV', desc: '读取浏览器复制的作品页，自动认出作品并写回' },
  { key: 'hotkeyAutoRead',   name: '自动阅读',           scope: '阅读器内', def: DEFAULT_AUTO_HOTKEY, desc: '进入 / 重新开始自动翻页' },
  { key: 'hotkeyFetchMeta',  name: '抓取当前作品',       scope: '详情页',   def: 'Ctrl+Shift+KeyF', desc: '对当前作品执行一次在线抓取' },
  { key: 'hotkeyHarmonyToggle', name: '切换和谐模式',     scope: '任意界面', def: 'Ctrl+Shift+KeyH', desc: '进入 / 退出和谐模式（退出已设密码时需校验）' },
  { key: 'hotkeyScreenLock',    name: '立即锁屏',         scope: '任意界面', def: 'Ctrl+Shift+KeyL', desc: '锁定屏幕，点击或输入密码解锁' },
  { key: 'hotkeyFullscreen', name: '全屏 / 退出全屏',    scope: '阅读器内', def: 'F11',             desc: '收起 / 唤出上下栏' },
  { key: 'hotkeyBack',       name: '返回上一页',         scope: '非阅读器', def: 'Alt+ArrowLeft',   desc: '沿软件内导航历史回退' },
];
let hotkeyCapture = null; // 正在录入的动作 key，或 null

/** 取某动作当前生效的快捷键；空串=用户已清除，该动作不响应。 */
function actionKey(key) {
  const s = state.boot?.settings || {};
  if (key === 'hotkeyAutoRead') {
    // 老数据没有 hotkeyAutoRead 字段：沿用旧的 autoReadHotkey，保证自定义值不丢。
    // 字段存在且为空串，才是用户主动「清除」。
    if ('hotkeyAutoRead' in s) return s.hotkeyAutoRead || '';
    return typeof s.autoReadHotkey === 'string' ? s.autoReadHotkey : DEFAULT_AUTO_HOTKEY;
  }
  const a = HOTKEY_ACTIONS.find(x => x.key === key);
  const v = s[key];
  return typeof v === 'string' ? v : (a ? a.def : '');
}
function currentHotkey() { return actionKey('hotkeyAutoRead'); }
function hotkeyConflict(combo, exceptKey) {
  if (!combo) return null;
  return HOTKEY_ACTIONS.find(a => a.key !== exceptKey && actionKey(a.key) === combo) || null;
}
/** 组合以 e.code 记录（不受输入法/键盘布局影响），例如 Ctrl+Shift+KeyA。 */
function comboFromEvent(e) {
  const code = e.code || '';
  if (!code || /^(Control|Alt|Shift|Meta)(Left|Right)?$/.test(code) || ['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return '';
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Meta');
  return [...mods, code].join('+');
}
function isHotkeyEvent(e, combo) { return !!combo && comboFromEvent(e) === combo; }
function hotkeyLabel(combo) {
  if (!combo) return '未设置';
  return combo.split('+').map(x => HOTKEY_NAMES[x] || x.replace(/^Key([A-Z])$/, '$1').replace(/^Digit(\d)$/, '$1').replace(/^Numpad/, '小键盘 ')).join(' + ');
}
/** 插件提供的快捷键动作只在对应插件已加载时显示。 */
function hotkeyActionVisible(a) {
  if (a.key === 'hotkeyFetchMeta') return !!(window.IceDayJmTag && typeof window.IceDayJmTag.fetchMeta === 'function');
  if (a.key === 'hotkeyHarmonyToggle') return !!(window.IceDayHarmony && typeof window.IceDayHarmony.toggleHarmony === 'function');
  if (a.key === 'hotkeyScreenLock') return !!(window.IceDayScreenLock && typeof window.IceDayScreenLock.lock === 'function');
  return true;
}
/** 设置页快捷键面板的每一行：动作说明 + 当前组合 + 录制 / 默认 / 清除。 */
function hotkeyRowsHtml() {
  return HOTKEY_ACTIONS.filter(hotkeyActionVisible).map(a => {
    const combo = actionKey(a.key), capturing = hotkeyCapture === a.key;
    const conflict = hotkeyConflict(combo, a.key);
    return `<div class="hk-row">
      <div class="hk-label"><b>${esc(a.name)}</b><span>${esc(a.scope)} · ${esc(a.desc)}</span></div>
      <div class="hk-btns">
        <button class="btn small ${capturing ? 'primary capturing' : ''}" data-hkset="${a.key}">${esc(capturing ? '请按下组合键…' : hotkeyLabel(combo))}</button>
        <button class="btn small" data-hkdefault="${a.key}">默认</button>
        <button class="btn small" data-hkclear="${a.key}">清除</button>
        <span class="hk-warn" data-hkwarn="${a.key}"${conflict ? '' : ' hidden'}>${conflict ? '与「' + esc(conflict.name) + '」冲突' : ''}</span>
      </div>
    </div>`;
  }).join('');
}

/** 只更新面板里的按钮与冲突提示，不整页重绘（避免丢掉设置页尚未保存的输入）。 */
function renderHotkeyPanel() {
  for (const a of HOTKEY_ACTIONS) {
    const b = document.querySelector(`[data-hkset="${a.key}"]`);
    if (b) {
      const capturing = hotkeyCapture === a.key;
      b.textContent = capturing ? '请按下组合键…' : hotkeyLabel(actionKey(a.key));
      b.classList.toggle('primary', capturing);
      b.classList.toggle('capturing', capturing);
    }
    const w = document.querySelector(`[data-hkwarn="${a.key}"]`);
    if (w) {
      const c = hotkeyConflict(actionKey(a.key), a.key);
      w.textContent = c ? `与「${c.name}」冲突` : '';
      w.hidden = !c;
    }
  }
}
async function saveHotkey(key, combo) {
  const a = HOTKEY_ACTIONS.find(x => x.key === key);
  if (!a) return;
  const body = { [key]: combo };
  if (key === 'hotkeyAutoRead') body.autoReadHotkey = combo; // 与旧字段保持同步，清除也生效
  // 同一组合不能绑两个动作：自动清掉被占用的那个，避免「按了没反应」。
  const cleared = [];
  if (combo) for (const other of HOTKEY_ACTIONS) {
    if (other.key === key || actionKey(other.key) !== combo) continue;
    body[other.key] = '';
    if (other.key === 'hotkeyAutoRead') body.autoReadHotkey = '';
    cleared.push(other.name);
  }
  try {
    const r = await api('/api/settings', { method: 'POST', body });
    state.boot.settings = r.settings;
    renderHotkeyPanel();
    toast(combo
      ? `${a.name}已设为 ${hotkeyLabel(combo)}${cleared.length ? '（已清除冲突：' + cleared.join('、') + '）' : ''}`
      : `${a.name}快捷键已清除`);
  } catch (e) { toast(e.message); }
}
document.addEventListener('keydown', e => {
  if (!hotkeyCapture) return;
  e.preventDefault(); e.stopPropagation();
  if (e.key === 'Escape' || e.code === 'Escape') { hotkeyCapture = null; renderHotkeyPanel(); return toast('已取消录入'); }
  const combo = comboFromEvent(e);
  if (!combo) return; // 只按修饰键时继续等待
  const key = hotkeyCapture;
  hotkeyCapture = null;
  saveHotkey(key, combo);
}, true);

/* ---------------- 标签库设置：无效 / 合并 / 相似 ---------------- */
/** 标签库设置支持的字段（value 与后端 store 的 META_FIELDS 一致）。 */
const IGN_FIELDS = [['tags', '分类标签'], ['authors', '作者'], ['characters', '登场人物'], ['works', '原作']];
function ignFieldLabel(f) { return (IGN_FIELDS.find(x => x[0] === f) || [f, f])[1]; }
/** 输入框提示：随所选字段变化，避免把别的字段当成分类标签。 */
function ignFieldPlaceholder(field) { return `输入无效的${ignFieldLabel(field)}`; }
/** 作用范围说明：强调按字段隔离 + 严格同名（区分大小写）。 */
function ignScopeHintText(field) {
  const l = ignFieldLabel(field);
  return `只清理「${l}」字段里的同名值，其它字段不受影响（例：在「原作」里屏蔽 NTR，不会动分类标签里的 NTR）；严格同名（区分大小写、仅忽略首尾空格）才命中。`;
}
/** 标签库设置页的界面状态（当前类型 tab、主标签、已选副标签等）：放在 state 上，整页重绘后仍保留。 */
function tagUi() {
  if (!state.tagUi) {
    const eq = state.boot?.equivalentTags || [];
    const firstEq = IGN_FIELDS.find(([v]) => eq.some(g => g && g.field === v));
    state.tagUi = {
      ign: 'tags',
      merge: 'tags',
      mergeMain: {},
      mergeSubs: new Set(),
      mergeCand: null,
      mergeSeq: 0,
      sim: firstEq ? firstEq[0] : 'tags',
      simQ: ''
    };
  }
  const u = state.tagUi;
  if (!IGN_FIELDS.some(([v]) => v === u.ign)) u.ign = 'tags';
  if (!IGN_FIELDS.some(([v]) => v === u.merge)) u.merge = 'tags';
  if (!IGN_FIELDS.some(([v]) => v === u.sim)) u.sim = 'tags';
  if (!u.mergeMain || typeof u.mergeMain !== 'object') u.mergeMain = {};
  if (!(u.mergeSubs instanceof Set)) u.mergeSubs = new Set();
  return u;
}
/** 三个子页面共用的类型切换条（dataAttr 决定按钮的 data-* 属性名）。 */
function tagFieldTabsHtml(dataAttr, current, counts) {
  return IGN_FIELDS.map(([v, l]) => {
    const n = counts?.[v] || 0;
    return `<button type="button" class="tag-type ${v === current ? 'on' : ''}" data-${dataAttr}="${v}">${l}${n ? `（${n}）` : ''}</button>`;
  }).join('');
}
function tagFacetCount(field, name) {
  const it = (state.boot?.facets?.[field] || []).find(t => t && t.name === name);
  return it ? Number(it.count) || 0 : 0;
}

/* ---- 无效标签 ---- */
/** 当前字段已屏蔽的标签：名字 + 解除按钮（按字段页签分别展示）。 */
function ignoredTagChips(field = 'tags') {
  const items = (state.boot?.ignoredTags || []).filter(t => t && t.field === field);
  if (!items.length) return '<div class="hint" style="margin:0">当前类型还没有设置无效标签。</div>';
  return items.map(t => `<span class="chip ign-chip" title="${esc(ignFieldLabel(t.field))} · ${esc(t.name)}">${esc(t.name)}<button type="button" class="ign-del" data-ignfield="${esc(t.field)}" data-igndel="${esc(t.name)}" title="从无效标签库移除（不再自动清理，下次抓取会重新写回）">×</button></span>`).join('');
}
/** 重绘「无效标签」子页面：类型页签、输入框提示、作用范围、当前类型清单。 */
function paintIgnoredCard() {
  const u = tagUi();
  const all = state.boot?.ignoredTags || [];
  const counts = {};
  for (const t of all) if (t && t.field) counts[t.field] = (counts[t.field] || 0) + 1;
  const tabs = $('#ignTypes');
  if (tabs) tabs.innerHTML = tagFieldTabsHtml('ignfieldtab', u.ign, counts);
  const fieldEl = $('#ignField'); if (fieldEl) fieldEl.value = u.ign;
  const name = $('#ignName'); if (name) name.placeholder = ignFieldPlaceholder(u.ign);
  const scope = $('#ignScopeHint'); if (scope) scope.textContent = ignScopeHintText(u.ign);
  const label = $('#ignListLabel');
  if (label) label.innerHTML = `已屏蔽的${esc(ignFieldLabel(u.ign))}（<b>${counts[u.ign] || 0}</b> 条）`;
  const list = $('#ignList'); if (list) list.innerHTML = ignoredTagChips(u.ign);
  const msg = $('#ignMsg');
  if (msg) msg.innerHTML = `已设置 <b>${all.length}</b> 条 · 点清单里的 × 可逐条解除`;
}

/* ---- 合并标签 ---- */
const MERGE_REASON_LABEL = { prefix: '前后缀相同', contains: '包含关系', similar: '写法相近', variant: '同一标签的写法', manual: '手动选择' };
/** 当前字段已合并的别名清单（每条可解除，解除不回退已改写的数据）。 */
function mergeAliasRows(field) {
  const items = (state.boot?.tagAliases || []).filter(a => a && a.field === field);
  if (!items.length) return '<div class="hint" style="margin:0">当前类型还没有合并过标签。</div>';
  return items.map(a => `<div class="tag-rel-row"><span class="tag-rel-main"><b>${esc(a.alias)}</b><span class="tag-rel-arrow">→</span><b>${esc(a.canonical)}</b></span><span class="tag-rel-meta">已合并</span><button type="button" class="btn small" data-mergealiasdel="${esc(a.alias)}" data-field="${esc(a.field)}">解除</button></div>`).join('');
}
/** 重绘合并页：类型页签、主标签、左侧按钮、别名清单，再渲染右侧候选。 */
function paintMergeBoard() {
  const u = tagUi();
  const field = u.merge;
  const aliases = state.boot?.tagAliases || [];
  const counts = {};
  for (const a of aliases) if (a && a.field) counts[a.field] = (counts[a.field] || 0) + 1;
  const tabs = $('#mergeTypes');
  if (tabs) tabs.innerHTML = tagFieldTabsHtml('mergefieldtab', field, counts);
  const isAuthor = field === 'authors';
  const board = $('#mergeBoard'); if (board) board.hidden = isAuthor;
  const blocked = $('#mergeBlocked'); if (blocked) blocked.hidden = !isAuthor;
  const aliasBox = $('#mergeAliasList'); if (aliasBox) aliasBox.innerHTML = mergeAliasRows(field);
  const aliasCount = $('#mergeAliasCount'); if (aliasCount) aliasCount.textContent = counts[field] || 0;
  if (isAuthor) return;
  const main = String(u.mergeMain[field] || '').trim();
  const mainBox = $('#mergeMainBox');
  if (mainBox) mainBox.innerHTML = main
    ? `<div class="merge-main-card"><b>${esc(main)}</b><span>${tagFacetCount(field, main)} 部</span></div>`
    : '<div class="merge-main-empty">尚未选择主标签</div>';
  const pickBtn = $('#mergePickMain');
  if (pickBtn) { pickBtn.textContent = main ? '更换主标签…' : '选择主标签…'; pickBtn.disabled = false; }
  const addBtn = $('#mergeAddOther'); if (addBtn) addBtn.disabled = !main;
  paintMergeSubs();
}
/** 重绘右侧「副标签」多选列表（候选来自主标签相似查询；手动添加的也会保留显示）。 */
function paintMergeSubs() {
  const u = tagUi();
  const field = u.merge;
  const host = $('#mergeSubs'); if (!host) return;
  const main = String(u.mergeMain[field] || '').trim();
  const scroll = host.scrollTop;
  if (field === 'authors' || !main) {
    host.innerHTML = `<div class="hint" style="margin:0">${field === 'authors' ? '' : '先在左侧选择主标签，右侧会列出相似标签。'}</div>`;
    updateMergeOps();
    return;
  }
  const cand = u.mergeCand;
  if (!cand || cand.field !== field || cand.seed !== main || cand.loading) {
    host.innerHTML = '<div class="hint" style="margin:0">正在查找相似标签…</div>';
    updateMergeOps();
    return;
  }
  const items = [];
  const seen = new Set();
  for (const it of (cand.items || [])) {
    if (!it || !it.name || it.name === main || seen.has(it.name)) continue;
    seen.add(it.name);
    items.push(it);
  }
  // 手动从标签库加进来、但不在相似候选里的标签也显示出来，方便取消勾选。
  for (const name of u.mergeSubs) {
    if (!name || name === main || seen.has(name)) continue;
    seen.add(name);
    items.push({ name, count: tagFacetCount(field, name), reason: 'manual' });
  }
  if (!items.length && !cand.error) {
    host.innerHTML = '<div class="hint" style="margin:0">没有找到相似标签，可用下方「从标签库添加…」选择。</div>';
  } else if (cand.error && !items.length) {
    host.innerHTML = `<div class="hint" style="margin:0;color:#c0392b">查找失败：${esc(cand.error)}</div>`;
  } else {
    host.innerHTML = items.map(it => {
      const on = u.mergeSubs.has(it.name);
      const reason = MERGE_REASON_LABEL[it.reason] || '';
      const side = `${it.count} 部${reason ? ' · ' + reason : ''}`;
      return `<button type="button" class="merge-cand ${on ? 'selected' : ''}" data-mergesub="${esc(it.name)}" title="${esc(it.name)}（${it.count} 部作品）· 点击${on ? '取消选择' : '加入合并'}"><b>${on ? '✓ ' : ''}${esc(it.name)}</b><span>${esc(side)}</span></button>`;
    }).join('');
  }
  host.scrollTop = scroll;
  updateMergeOps();
}
function updateMergeOps() {
  const u = tagUi();
  const main = String(u.mergeMain[u.merge] || '').trim();
  const n = u.mergeSubs.size;
  const hint = $('#mergeSubHint');
  if (hint) hint.textContent = main ? (n ? `已选 ${n} 个` : '可多选') : '';
  const btn = $('#mergeDo');
  if (btn) {
    btn.disabled = u.merge === 'authors' || !main || n < 1;
    btn.textContent = n ? `合并到主标签（${n}）` : '合并到主标签';
  }
}
/** 选好主标签后拉取右侧相似候选（带序号防过期回包）。 */
async function loadMergeCandidates() {
  const u = tagUi();
  const field = u.merge;
  const main = field === 'authors' ? '' : String(u.mergeMain[field] || '').trim();
  const seq = ++u.mergeSeq;
  if (!main) { u.mergeCand = null; paintMergeBoard(); return; }
  u.mergeCand = { field, seed: main, loading: true, items: [] };
  paintMergeBoard();
  try {
    const r = await api('/api/tags/similar', { method: 'POST', body: { field, seed: main } });
    if (seq !== u.mergeSeq || u.merge !== field || String(u.mergeMain[field] || '').trim() !== main) return;
    u.mergeCand = { field, seed: main, items: r.items || [] };
  } catch (e) {
    if (seq !== u.mergeSeq || u.merge !== field || String(u.mergeMain[field] || '').trim() !== main) return;
    u.mergeCand = { field, seed: main, items: [], error: e.message || '未知错误' };
  }
  paintMergeSubs();
}

/* ---- 相似标签 ---- */
function paintSimilarCard() {
  const u = tagUi();
  const all = state.boot?.equivalentTags || [];
  const counts = {};
  for (const g of all) if (g && g.field) counts[g.field] = (counts[g.field] || 0) + 1;
  // 首次进入的默认落点由 tagUi() 初始化决定（首个有数据的类型）；重绘时完全尊重用户点选的类型，
  // 不能因为当前类型暂无数据就强制弹回作者，否则其它页签看起来「点不动」。
  const tabs = $('#simTypes');
  if (tabs) tabs.innerHTML = tagFieldTabsHtml('simfieldtab', u.sim, counts);
  const total = $('#simTotal'); if (total) total.textContent = counts[u.sim] || 0;
  paintSimilarList();
}
function paintSimilarList() {
  const u = tagUi();
  const q = String(u.simQ || '').trim().toLowerCase();
  const host = $('#simList'); if (!host) return;
  const groups = (state.boot?.equivalentTags || []).filter(g => g && g.field === u.sim && Array.isArray(g.names) && g.names.filter(Boolean).length >= 2);
  const hits = groups.filter(g => !q || g.names.some(n => String(n || '').toLowerCase().includes(q)));
  if (!hits.length) {
    host.innerHTML = `<div class="tag-pick-empty">${q ? '没有匹配的等效关系' : '当前类型还没有等效关系'}</div>`;
    return;
  }
  host.innerHTML = hits.map(g => {
    const names = g.names.filter(Boolean);
    return `<div class="tag-rel-row"><span class="tag-rel-main">${names.map(n => `<b>${esc(n)}</b>`).join('<span class="tag-rel-arrow">↔</span>')}</span>`
      + `<span class="tag-rel-meta">${names.length} 名</span>`
      + `<button type="button" class="btn small" data-simdel="${esc(names[0])}" data-field="${esc(g.field)}">解除</button></div>`;
  }).join('');
}

/** 进入/重绘设置页时刷新标签库三张卡片。 */
async function refreshTagCards() {
  paintIgnoredCard();
  paintMergeBoard();
  paintSimilarCard();
  await loadMergeCandidates();
}

/* ---------------- 额外设置：插件包管理 + 插件商店 ---------------- */
/** 当前插件面板标签页：installed（已安装）/ store（插件商店）；设置页重绘后保留。 */
let pluginTab = 'installed';
const PLUGIN_ICON_FALLBACK = '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>';
/** 已知插件的图标与配色（[底色, 图标色, SVG 内容]）；未知插件用兜底齿轮图标。 */
const PLUGIN_ICONS = {
  'JMComic-Tag-Skill': ['#eef2ff', '#4f46e5', '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 15l-5-5L5 20"/>'],
  'Ehentai-Tag': ['#ecfdf5', '#059669', '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14.5 14.5 0 000 18"/><path d="M12 3a14.5 14.5 0 010 18"/>'],
  'dlsite-link': ['#fff7ed', '#ea580c', '<path d="M10 13a5 5 0 007.5.5l2-2a5 5 0 00-7-7l-1.2 1.2"/><path d="M14 11a5 5 0 00-7.5-.5l-2 2a5 5 0 007 7l1.2-1.2"/>'],
  'harmony-mode': ['#f5f3ff', '#7c3aed', '<path d="M17.9 17.9A10.4 10.4 0 0112 20c-6 0-10-8-10-8a18.5 18.5 0 015.1-5.9"/><path d="M9.9 4.2A9.3 9.3 0 0112 4c6 0 10 8 10 8a18.5 18.5 0 01-2.2 3.2"/><path d="M14.1 14.1a3 3 0 01-4.2-4.2"/><path d="M2 2l20 20"/>'],
  'screen-lock': ['#eff6ff', '#2563eb', '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/>']
};
const PLUGIN_ICON_TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2"/><path d="M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12"/><path d="M10 11v6M14 11v6"/></svg>';
const PLUGIN_ICON_DOWNLOAD = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 20h16"/></svg>';
const PLUGIN_ICON_PUZZLE = `<svg viewBox="0 0 24 24" aria-hidden="true">${PLUGIN_ICON_FALLBACK}</svg>`;
function pluginIconHtml(id) {
  const it = PLUGIN_ICONS[id];
  const style = it ? ` style="background:${it[0]};color:${it[1]}"` : '';
  return `<span class="plugin-ico"${style} aria-hidden="true"><svg viewBox="0 0 24 24">${it ? it[2] : PLUGIN_ICON_FALLBACK}</svg></span>`;
}
function pluginItemHtml(p) {
  const desc = String(p.description || '').trim();
  const sups = Array.isArray(p.supplements) ? p.supplements : [];
  const supHtml = sups.length
    ? `<p class="plugin-desc" title="该插件配套的浏览器扩展（补充件），不属于独立插件包">补充件：${sups.map(x => `${esc(x.name || x.id)} <code>${esc(x.path || '')}</code>`).join(' · ')}</p>`
    : '';
  return `<div class="plugin-card" data-pluginid="${esc(p.id)}">
    <div class="plugin-card-top">${pluginIconHtml(p.id)}
      <div class="plugin-card-head">
        <div class="plugin-card-title"><b title="${esc(p.name || p.id)}">${esc(p.name || p.id)}</b>${p.version ? `<span class="plugin-version">v${esc(p.version)}</span>` : ''}</div>
        <span class="plugin-state ${p.enabled ? 'on' : ''}">${p.enabled ? '已加载' : '未加载'}</span>
      </div>
    </div>
    <p class="plugin-desc"${desc ? ` title="${esc(desc)}"` : ''}>${esc(desc || '暂无描述')}</p>
    ${supHtml}
    <div class="plugin-card-foot">
      <label class="plugin-switch" title="打开或关闭插件加载">
        <input type="checkbox" data-plugintoggle="${esc(p.id)}" ${p.enabled ? 'checked' : ''}>
        <span class="plugin-switch-track"><span class="plugin-switch-dot"></span></span>
        <span>${p.enabled ? '已启用' : '未启用'}</span>
      </label>
      <button type="button" class="plugin-del" data-plugindelete="${esc(p.id)}" title="删除插件包">${PLUGIN_ICON_TRASH}<span>删除</span></button>
    </div>
  </div>`;
}
function pluginStoreItemHtml(p) {
  const inst = pluginById(p.id);
  const installed = !!(inst && inst.installed);
  const enabled = installed && !!inst.enabled;
  const version = p.version || (inst && inst.version) || '';
  const desc = String(p.description || '').trim();
  const badge = installed
    ? `<span class="plugin-state ${enabled ? 'on' : ''}">${enabled ? '已安装 · 已加载' : '已安装 · 未加载'}</span>`
    : '<span class="plugin-state">未下载</span>';
  const act = installed
    ? '<button type="button" class="plugin-manage" data-plugintab="installed">管理</button>'
    : `<button type="button" class="plugin-dl" data-plugininstall="${esc(p.id)}">${PLUGIN_ICON_DOWNLOAD}<span>下载</span></button>`;
  const note = installed ? '可在「已安装」中开关或删除' : '下载后自动启用，可在「已安装」中管理';
  return `<div class="plugin-card" data-storeid="${esc(p.id)}">
    <div class="plugin-card-top">${pluginIconHtml(p.id)}
      <div class="plugin-card-head">
        <div class="plugin-card-title"><b title="${esc(p.name || p.id)}">${esc(p.name || p.id)}</b>${version ? `<span class="plugin-version">v${esc(version)}</span>` : ''}</div>
        ${badge}
      </div>
    </div>
    <p class="plugin-desc"${desc ? ` title="${esc(desc)}"` : ''}>${esc(desc || '暂无描述')}</p>
    <div class="plugin-card-foot"><span class="plugin-foot-note">${note}</span>${act}</div>
  </div>`;
}
function applyPluginTab() {
  const panel = $('#pluginPanel');
  if (!panel) return;
  const tab = pluginTab === 'store' ? 'store' : 'installed';
  panel.dataset.pluginTab = tab;
  panel.querySelectorAll('.plugin-tab').forEach(btn => {
    const on = btn.dataset.plugintab === tab;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
    btn.tabIndex = on ? 0 : -1;
  });
  panel.querySelectorAll('.plugin-pane').forEach(pane => { pane.hidden = pane.dataset.pluginpane !== tab; });
}
/** 插件面板标签切换，以及商店卡片「管理」/空态「前往插件商店」的页签跳转。 */
document.addEventListener('click', e => {
  const btn = e.target?.closest?.('#pluginPanel [data-plugintab]');
  if (!btn) return;
  const next = btn.dataset.plugintab === 'store' ? 'store' : 'installed';
  if (next === pluginTab && btn.classList.contains('plugin-tab')) return;
  pluginTab = next;
  applyPluginTab();
});
function paintPluginCard() {
  // hidden 插件（随抓取插件自动启停的依赖，如 duplicate-review）不在插件包列表向用户展示。
  const installed = (state.plugins || []).filter(p => p.installed && !p.hidden);
  const loaded = installed.filter(p => p.enabled).length;
  const store = state.pluginStore || { items: [], error: '', loading: false, source: '' };
  const items = storeItemsWithLocal();
  const ci = $('#pluginCountInstalled'); if (ci) ci.textContent = String(installed.length);
  const cs = $('#pluginCountStore'); if (cs) cs.textContent = String(items.length);
  const st = $('#extraPluginStatus');
  if (st) st.textContent = installed.length ? `已加载 ${loaded} / ${installed.length} 个` : '暂无已安装插件';
  const box = $('#pluginList');
  if (box) {
    box.classList.toggle('plugin-grid', installed.length > 0);
    box.innerHTML = installed.length
      ? installed.map(pluginItemHtml).join('')
      : `<div class="plugin-empty">${PLUGIN_ICON_PUZZLE}<b>还没有安装任何插件包</b><span>去插件商店看看，下载后就能在这里开关与删除。</span><button type="button" class="btn small" data-plugintab="store">前往插件商店</button></div>`;
  }
  const ab = $('#pluginAvailable');
  if (!ab) { applyPluginTab(); return; }
  const meta = store.loading ? '正在同步…'
    : store.error ? '同步失败，显示缓存列表'
    : (store.source === 'github' || store.source === 'jsdelivr') ? `共 ${items.length} 个 · 来自 GitHub`
    : `共 ${items.length} 个`;
  const errHtml = store.error && items.length
    ? `<div class="plugin-store-err">插件商店同步失败：${esc(String(store.error).slice(0, 100))}（当前显示缓存列表）</div>`
    : '';
  const listHtml = items.length
    ? `<div class="plugin-grid">${items.map(pluginStoreItemHtml).join('')}</div>`
    : `<div class="plugin-empty">${PLUGIN_ICON_PUZZLE}<b>${store.loading ? '正在获取插件商店…' : '插件商店暂无插件'}</b><span>${store.loading ? '正在从 GitHub 同步插件目录，请稍候。' : '稍后点右上角「刷新插件商店」再试。'}</span></div>`;
  ab.innerHTML = `<div class="plugin-pane-head">
      <span class="hint" id="pluginStoreMeta">${esc(meta)}</span>
      <button type="button" class="btn small" id="extraPluginRefresh"${store.loading ? ' disabled' : ''}>刷新插件商店</button>
    </div>${errHtml}${listHtml}`;
  applyPluginTab();
}
async function loadExtraFetchPlugin() {
  const p = pluginById('JMComic-Tag-Skill');
  if (!p || !p.installed || !p.enabled) return false;
  if (window.IceDayJmTag?.fetchHtml && window.IceDayJmTag?.batchHtml) return true;
  await loadPluginFrontend(p);
  return !!(window.IceDayJmTag?.fetchHtml && window.IceDayJmTag?.batchHtml);
}
async function loadEhentaiPlugin() {
  const p = pluginById('Ehentai-Tag');
  if (!p || !p.installed || !p.enabled) return false;
  if (typeof window.IceDayEhentaiTag?.batchHtml === 'function') return true;
  await loadPluginFrontend(p);
  return typeof window.IceDayEhentaiTag?.batchHtml === 'function';
}
/** 设置页里「自动抓取 / 批量抓取元数据 JMComic」两块内容由 JMComic-Tag-Skill 插件提供；未安装/未加载就显示停用提示。 */
async function mountJmExtraCards() {
  const a = $('#setFetchSlot'), b = $('#setBatchSlot');
  if (!a || !b) return;
  const p = pluginById('JMComic-Tag-Skill');
  if (!p || !p.installed) {
    a.innerHTML = '<div class="set-card" data-setcat="extra"><h2>自动抓取</h2><div class="hint" style="margin:0">JMComic-Tag-Skill 未安装。</div></div>';
    b.innerHTML = '<div class="set-card" data-setcat="extra"><h2>批量抓取元数据 JMComic</h2><div class="hint" style="margin:0">JMComic-Tag-Skill 未安装。</div></div>';
    return;
  }
  if (!p.enabled) {
    a.innerHTML = '<div class="set-card" data-setcat="extra"><h2>自动抓取</h2><div class="hint" style="margin:0">JMComic-Tag-Skill 未加载，请先勾选「加载」。</div></div>';
    b.innerHTML = '<div class="set-card" data-setcat="extra"><h2>批量抓取元数据 JMComic</h2><div class="hint" style="margin:0">JMComic-Tag-Skill 未加载。</div></div>';
    return;
  }
  try {
    await loadExtraFetchPlugin();
    const plugin = window.IceDayJmTag;
    if (!plugin || typeof plugin.fetchHtml !== 'function' || typeof plugin.batchHtml !== 'function') throw new Error('插件没有提供设置内容');
    a.innerHTML = plugin.fetchHtml();
    b.innerHTML = plugin.batchHtml();
  } catch (e) {
    a.innerHTML = `<div class="set-card" data-setcat="extra"><h2>自动抓取</h2><div class="hint" style="margin:0">${esc(e.message)}</div></div>`;
    b.innerHTML = '';
    const m = $('#extraPluginMsg'); if (m) m.textContent = e.message;
  }
}
/** 设置页里「批量抓取元数据 Ehentai」由 Ehentai-Tag 插件提供，紧跟在 JMComic 批量抓取卡片下方。 */
async function mountEhentaiBatchCard() {
  const slot = $('#setEhBatchSlot');
  if (!slot) return;
  const p = pluginById('Ehentai-Tag');
  if (!p || !p.installed) {
    slot.innerHTML = '<div class="set-card" data-setcat="extra"><h2>批量抓取元数据 Ehentai</h2><div class="hint" style="margin:0">Ehentai-Tag 未安装。</div></div>';
    return;
  }
  if (!p.enabled) {
    slot.innerHTML = '<div class="set-card" data-setcat="extra"><h2>批量抓取元数据 Ehentai</h2><div class="hint" style="margin:0">Ehentai-Tag 未加载。</div></div>';
    return;
  }
  try {
    await loadEhentaiPlugin();
    const plugin = window.IceDayEhentaiTag;
    if (!plugin || typeof plugin.batchHtml !== 'function') throw new Error('插件没有提供设置内容');
    slot.innerHTML = plugin.batchHtml();
    if (typeof plugin.initBatch === 'function') plugin.initBatch();
  } catch (e) {
    slot.innerHTML = `<div class="set-card" data-setcat="extra"><h2>批量抓取元数据 Ehentai</h2><div class="hint" style="margin:0">${esc(e.message)}</div></div>`;
  }
}
async function mountExtraPlugin() {
  await mountJmExtraCards();
  await mountEhentaiBatchCard();
  paintPluginCard();
  if (!state.pluginStore?.loaded) {
    const p = fetchPluginStore(false);
    paintPluginCard(); // 立刻显示“正在同步…”
    p.then(() => {
      if (document.body.contains($('#pluginAvailable'))) { paintPluginCard(); applySetCards(); }
    });
  }
  applySetCards();
}
async function refreshPluginStatus() {
  await refreshPluginState();
  paintPluginCard();
  await mountExtraPlugin();
  applySetCards();
  return state.plugin;
}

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
  setLost: ['<path d="M10 13a5 5 0 007.5.5l2-2a5 5 0 00-7-7l-1.2 1.2"/><path d="M14 11a5 5 0 00-7.5-.5l-2 2a5 5 0 007 7l1.2-1.2"/>', '本地文件夹丢失后标记为失联'],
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

function viewSettings() {
  const s = state.boot.settings, dh = habitById(s.defaultHabitId);
  const q = ['auto', 'high', 'original'].includes(s.readerPageQuality) ? s.readerPageQuality : 'auto';
  const rs = ['a', 'b', 'c'].includes(s.profileReviewStyle) ? s.profileReviewStyle : 'a';
  const sc = ['1', '2', '3'].includes(s.profileShowcaseStyle) ? s.profileShowcaseStyle : '1';
  const profOpts = (key, cur, items) => `<div class="pfstyle-opts" data-pestyle="${key}" role="group" aria-label="${key === 'profileReviewStyle' ? '我的书评编辑方式' : '精选与收藏编辑方式'}">${items.map(([v, name, desc]) => `<button type="button" class="pfstyle-opt ${cur === v ? 'on' : ''}" data-pestyleval="${v}" aria-pressed="${cur === v ? 'true' : 'false'}"><b>${esc(name)}</b><small>${esc(desc)}</small></button>`).join('')}</div>`;
  return `<div class="settings-page">
  <div class="page-head"><h1>设置</h1><span class="sub">修改后点「保存设置」</span></div>
  <div class="settings-savebar"><span class="hint" style="margin:0">改动点「保存设置」，禁漫账号自动保存</span><span class="spacer"></span><button class="btn primary small" id="saveSettings">保存设置</button></div>
  <div class="settings-layout">
    <nav class="settings-cats" aria-label="设置分类">
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'security' ? 'active' : ''}" data-settingscat="security"><svg viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 5-3.4 8.4-8 9-4.6-.6-8-4-8-9V6z"/></svg><span>安全设置</span><small>${['压缩设置', window.IceDayHarmony ? '和谐模式' : '', window.IceDayScreenLock ? '锁屏' : ''].filter(Boolean).join(' · ')}</small></button>
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'personal' ? 'active' : ''}" data-settingscat="personal"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/></svg><span>个性化设置</span><small>阅读习惯 · 背景主题 · 白边裁剪</small></button>
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'tags' ? 'active' : ''}" data-settingscat="tags"><svg viewBox="0 0 24 24"><path d="M12.6 3.4l8 8a1.5 1.5 0 010 2.1l-7.1 7.1a1.5 1.5 0 01-2.1 0l-8-8V3.4h9.2z"/><circle cx="7.6" cy="7.6" r="1.3"/></svg><span>标签库设置</span><small>无效标签 · 合并标签 · 相似标签</small></button>
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'general' ? 'active' : ''}" data-settingscat="general"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="8" cy="17" r="2"/></svg><span>通用设置</span><small>书库 · 常规 · 快捷键</small></button>
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'extra' ? 'active' : ''}" data-settingscat="extra"><svg viewBox="0 0 24 24"><path d="M12 2l3 3-3 3-3-3zM5 9l3 3-3 3-3-3zM19 9l3 3-3 3-3-3zM12 16l3 3-3 3-3-3z"/><path d="M9 5h6M5 12h6M13 12h6M9 19h6"/></svg><span>额外设置</span><small>批量抓取 · 自动抓取 · 插件包</small></button>
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'about' ? 'active' : ''}" data-settingscat="about"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg><span>关于 IceDay</span><small>版本信息</small></button>
    </nav>
    <div class="settings-main">
    <button type="button" class="settings-back" id="settingsBack" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg><span id="settingsBackCat">返回</span></button>
    <div class="settings-groups">
  <section class="set-card" id="setHabit" data-setcat="personal"><h2>阅读习惯</h2>
    <div class="hint" style="margin:0;font-weight:600;color:#555">每屏页数</div>
    <div class="habit-opts">${HABIT_PAGES.map(([id, , name]) => `<button class="habit-opt ${String(dh.pages) === id ? 'active' : ''}" data-defaulthabitpages="${id}">${name}</button>`).join('')}</div>
    <div class="hint" style="margin:0;font-weight:600;color:#555">阅读方向</div>
    <div class="habit-opts">${HABIT_DIRS.map(([id, name]) => `<button class="habit-opt ${dh.direction === id ? 'active' : ''}" data-defaulthabitdir="${id}">${name}</button>`).join('')}</div>
    <div class="hint" style="margin:16px 0 0;font-weight:600;color:#555">阅读画质（超大图片优化）</div>
    <div class="form-row" style="margin-top:8px;align-items:flex-start"><label>大图处理</label>
      <select id="setReaderQuality" style="min-width:320px">
        <option value="auto" ${q === 'auto' ? 'selected' : ''}>自动（推荐，长边 3000px）</option>
        <option value="high" ${q === 'high' ? 'selected' : ''}>极致清晰（4000px）</option>
        <option value="original" ${q === 'original' ? 'selected' : ''}>原图（不处理）</option>
      </select></div>
    <div class="hint" style="margin:0 0 8px">仅显示层缩放，不改原图。</div>
    <div class="form-row"><label>阅读缓存</label><span id="readerCacheInfo" class="hint" style="margin:0">读取中…</span>
      <button type="button" class="btn small" id="readerCacheClear">清除缓存</button></div>
  </section>
  <section class="set-card" id="setProfileStyle" data-setcat="personal"><h2>个人中心编辑方式</h2>
    <div class="hint" style="margin:0 0 12px">点「编辑个人资料」后，「精选 / 我的书评 / 我的收藏」采用哪套挑选与排序界面；点一下立刻生效，不用再点保存设置。</div>
    <div class="hint" style="margin:0 0 8px;font-weight:600;color:#555">我的书评</div>
    ${profOpts('profileReviewStyle', rs, [
      ['a', 'A · 原位勾选墙（推荐）', '进入编辑直接改：卡片右上角「✓ 展示中」点一下取消，下方列表点「＋ 展示」按最新加回，可一键恢复默认。'],
      ['b', 'B · 角标 + 添加抽屉', '展示区只留右上角「×」取消；要添加时点「＋ 添加书评」打开底部抽屉，全部书评按最新排列、可搜索。'],
      ['c', 'C · 侧滑双栏管理', '展示区保持原样；点右上角「管理展示书评」打开右侧抽屉，上半是展示顺序（可 ↑↓ 调序、× 移除），下半按最新挑选。']
    ])}
    <div class="hint" style="margin:16px 0 8px;font-weight:600;color:#555">精选 + 我的收藏</div>
    ${profOpts('profileShowcaseStyle', sc, [
      ['1', '1 · 原位编辑 + 选书抽屉（推荐）', '封面右上角「×」移除，鼠标移上去用「‹ ›」调顺序；点「＋ 添加精选 / 收藏」打开底部抽屉，按最近添加 / 我的收藏 / 页数最多挑选，可搜索。'],
      ['2', '2 · 侧滑管理面板', '展柜保持干净，右侧滑出「展示管理」：上半是已选（带序号，可调位 / 移除），下半是候选（可搜索、切来源），用标签页切换精选与收藏。'],
      ['3', '3 · 原位候选墙', '展柜下方直接展开候选墙：封面右上角数字 = 展柜顺序，点一下加入、再点取消；可搜索、切来源，收藏可一键恢复默认。']
    ])}
    <div class="hint" data-pestylemsg style="margin:8px 0 0"></div>
  </section>
  <section class="set-card" id="setAppBg" data-setcat="personal"><h2>软件背景</h2>
    ${appBgAreaHtml('content', '内容区', '作品列表与详情页')}
    ${appBgAreaHtml('nav', '左侧导航栏', '书库与标签入口')}
    <div class="appbg-history-block" id="setBgHistory">
      <h2 class="appbg-subhead"><span class="set-row-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 109-9 9 9 0 00-6.4 2.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg></span><span class="set-row-text"><span class="set-row-title">历史背景</span><small class="set-row-desc">用过的背景记录，随时切回去</small></span></h2>
      <div class="appbg-history" id="bgHistoryBox">${bgHistoryHtml()}</div>
    </div>
  </section>
  <section class="set-card" id="setTheme" data-setcat="personal"><h2>阅读背景颜色</h2>
    <label class="opt-row"><input type="checkbox" id="setReaderBgOn" ${s.readerBgEnabled ? 'checked' : ''}>自定义阅读背景（关闭时使用黑色）</label>
    <div class="color-picker">
      <div class="cp-wheel" id="cpWheel"><span class="cp-dot" id="cpDot"></span></div>
      <div class="cp-preview" id="cpPreview"></div>
      <div class="cp-value" id="cpValue"><span class="cp-handle" id="cpHandle"></span></div>
      <div class="cp-hexrow"><input type="text" id="cpHex" maxlength="7" spellcheck="false" value="${esc(currentBg().toUpperCase())}"><span class="hint" style="margin:0;white-space:nowrap">可输入 #RRGGBB</span></div>
    </div>
    <div class="cp-presets">${BG_PRESETS.map(([c, n]) => `<button class="cp-preset" data-preset="${c}" title="${esc(n)}"><span style="background:${c}"></span>${esc(n)}</button>`).join('')}</div>
    <div class="form-row" style="margin-top:16px"><label>方案名称</label><input type="text" id="themeName" placeholder="给当前背景起个名字"><button class="btn small" id="saveTheme">保存当前方案</button></div>
    <div class="theme-list" id="themeList">${themeChips()}</div>
  </section>
  <section class="set-card" id="setNavText" data-setcat="personal"><h2>导航栏文字</h2>
    <div class="form-row"><label>文字颜色</label>
      <div class="appbg-presets" id="navTextPresets">
        ${[['', '跟随背景', 'linear-gradient(135deg,#1f2937 50%,#f8fafc 50%)'], ['#000000', '纯黑', '#000000'], ['#4b5563', '深灰', '#4b5563'], ['#cbd5e1', '浅灰', '#cbd5e1'], ['#ffffff', '纯白', '#ffffff']]
          .map(([v, l, bg]) => `<button type="button" class="appbg-preset ${v === navTextColorVal() ? 'on' : ''}" data-navtext="${v}" title="${esc(l)}"><span style="background:${bg}"></span>${esc(l)}</button>`).join('')}
      </div>
      <input type="color" id="setNavTextColor" value="${esc(navTextColorVal() || '#1f2937')}" title="自定义颜色">
      <span class="hint" style="margin:0">选完即生效</span></div>
  </section>
  <section class="set-card" id="setNavSection" data-setcat="general"><h2>左侧导航栏</h2>
    <div class="form-row"><label>显示方式</label>
      <select id="setNavModeSel" style="width:260px">
        <option value="fixed" ${navMode() === 'fixed' ? 'selected' : ''}>常驻导航栏（始终展开）</option>
        <option value="collapsible" ${navMode() === 'collapsible' ? 'selected' : ''}>收纳导航栏（点三条杠弹出）</option>
        <option value="hover" ${navMode() === 'hover' ? 'selected' : ''}>悬停导航栏（鼠标移到左侧自动展开，移走收起）</option></select></div>
  </section>
  <section class="set-card" id="setZip" data-setcat="security"><h2>压缩设置</h2>
    <div class="hint" style="margin:0 0 10px">转发压缩包的默认密码，留空不加密。</div>
    <div class="form-row"><label>默认压缩密码</label><input type="text" id="setZipPass" value="" placeholder="${state.boot?.settings?.zipPassSet ? '已设置（留空表示保持原密码）' : '未设置（留空则不加密）'}" style="width:260px" autocomplete="off">
      ${state.boot?.settings?.zipPassSet ? '<button type="button" class="btn small" id="clearZipPass">清除密码</button>' : ''}</div>
    <div class="hint" style="margin:0">收件人改回 .zip 后输入此密码解压。</div>
  </section>
  <div id="setHarmonySlot"></div>
  <div id="setScreenLockSlot"></div>
  <section class="set-card" id="setFolders" data-setcat="general"><h2>已添加的书库</h2>
  ${state.boot.folders.length ? state.boot.folders.map(f => {
    const stopped = f.enabled === false;
    const managed = f.isDuplicates || f.isFailed; // 检视库/失败库由程序管理，不给停用开关
    return `<div class="preview-row${stopped ? ' folder-stopped' : ''}"><div class="pinfo"><div class="ptitle">${esc(f.path)}${f.exists ? '' : ' <span class="missing-tag">书库缺失</span>'}${stopped ? ' <span class="stopped-tag">已停用</span>' : ''}</div>
    <div class="pmeta">添加于 ${esc(f.addedAt.slice(0, 10))} · ${f.count} 部${stopped ? ' · 已停用' : ''}${f.exists ? '' : ' · 书库缺失'}</div></div>${managed ? '' : `<button class="btn small${stopped ? ' primary' : ''}" data-togglefolder="${esc(f.path)}" data-enable="${stopped ? '1' : '0'}" title="${stopped ? '恢复显示' : '暂时隐藏'}">${stopped ? '启用' : '停用'}</button>`}<button class="btn small" data-rmfolder="${esc(f.path)}">移除</button></div>`;
  }).join('')
    : '<div class="hint">尚未添加书库</div>'}
  <div class="hint" style="margin:8px 0 0">停用仅隐藏，不移除任何数据。</div>
  </section>
  <section class="set-card" id="setGeneral" data-setcat="general"><h2>阅读历史记录保留</h2>
  <div class="form-row"><label>历史阅读保留页数</label><input type="number" id="setHistoryPages" min="1" max="3" step="1" value="${historyPagesCap()}"></div>
  <div class="hint" style="margin:8px 0 0">1–3 页，每页 64 本。</div>
  </section>
  <section class="set-card" id="setExports" data-setcat="general"><h2>本地文件产出</h2>
    <div class="hint" style="margin:0 0 10px">保存右上角「打包」生成的文件。</div>
    <div class="form-row"><label>产出目录</label><code id="exportsDir" class="exports-dir">读取中…</code><button class="btn small" id="exportsOpenDir">打开目录</button></div>
    <div class="exports-list" id="exportsList"><div class="hint" style="margin:0">加载中…</div></div>
  </section>
  <section class="set-card" id="setCrop" data-setcat="personal"><h2>自动裁剪白边</h2>
    <div class="hint" style="margin:0 0 10px">只裁显示，不改原图。</div>
    <label class="opt-row" style="margin-top:0"><input type="checkbox" id="setAutoCrop" ${s.autoCrop ? 'checked' : ''}>开启自动裁剪白边</label>
    <div class="form-row"><label>判定容差</label>
      <input type="range" id="setCropTolerance" min="4" max="80" step="2" value="${Math.max(4, Math.min(80, Number(s.cropTolerance) || 28))}" style="width:220px;accent-color:var(--accent)">
      <span class="hint" style="margin:0;min-width:24px" id="cropTolVal">${Math.max(4, Math.min(80, Number(s.cropTolerance) || 28))}</span>
      <span class="hint" style="margin:0">越大裁得越多</span></div>
    <label class="opt-row"><input type="checkbox" id="setCropSmartBg" ${s.cropSmartBg !== false ? 'checked' : ''}>智能识别底色（黑边 / 泛黄）</label>
    <div class="form-row"><label>&nbsp;</label><button type="button" class="btn small" id="cropResetBtn">恢复默认</button>
      <span class="hint" style="margin:0">自动保存生效</span></div>
  </section>
  <section class="set-card" id="setIgnored" data-setcat="tags"><h2>无效标签</h2>
    <div class="hint" style="margin:0 0 10px">屏蔽不想要的标签：按字段分别生效，只删除所选字段里的同名值，其它字段不受影响；登记后之后抓取也不会再写回。</div>
    <div class="tag-pick-types" id="ignTypes"></div>
    <input type="hidden" id="ignField" value="tags">
    <div class="form-row" style="margin-top:10px"><label>添加无效标签</label>
      <input type="text" id="ignName" placeholder="${esc(ignFieldPlaceholder('tags'))}" maxlength="60">
      <button class="btn primary small" id="ignAdd">加入并清理</button></div>
    <div class="hint" id="ignScopeHint" style="margin:0 0 8px 120px">${esc(ignScopeHintText('tags'))}</div>
    <div class="hint" id="ignListLabel" style="margin:10px 0 0"></div>
    <div class="tag-ign-list" id="ignList"></div>
    <div class="form-row" style="margin-top:12px"><label>&nbsp;</label><button class="btn small" id="ignPurge">按清单重新清理全库</button>
      <span class="hint" id="ignMsg" style="margin:0"></span></div>
  </section>
  <section class="set-card" id="setMerge" data-setcat="tags"><h2>合并标签</h2>
    <div class="hint" style="margin:0 0 10px">把写法相近或同义的标签统一成一个：先选<b>主标签</b>（保留），再在右侧多选<b>副标签</b>合并进去。合并会改写全库作品并登记别名，之后搜索旧写法也会关联到主标签；<b>作者标签不参与合并</b>：社团名与作者名是彼此独立的作者标签，抓取或填写「社团(作者)」时会自动拆成两个标签。</div>
    <div class="tag-pick-types" id="mergeTypes"></div>
    <div class="merge-blocked" id="mergeBlocked" hidden>作者标签不支持合并：社团名与作者名是彼此独立的作者标签，合并会改写作品作者字段；抓取或填写「社团(作者)」时会自动拆成两个独立标签。下方仍可解除以前合并过的作者别名。</div>
    <div class="merge-board" id="mergeBoard">
      <div class="merge-col">
        <div class="merge-col-title">主标签（保留）</div>
        <div class="merge-main-box" id="mergeMainBox"></div>
        <button type="button" class="btn primary small" id="mergePickMain">选择主标签…</button>
      </div>
      <div class="merge-col">
        <div class="merge-col-title">副标签（合并到主标签）<span class="hint" id="mergeSubHint" style="margin:0 0 0 6px"></span></div>
        <div class="merge-cands" id="mergeSubs"></div>
        <div class="merge-ops">
          <button type="button" class="btn small" id="mergeAddOther">从标签库添加…</button>
          <span class="spacer"></span>
          <button type="button" class="btn primary small" id="mergeDo" disabled>合并到主标签</button>
        </div>
      </div>
    </div>
    <div class="merge-alias-block">
      <div class="merge-col-title">已合并的别名（<span id="mergeAliasCount">0</span> 条）</div>
      <div class="tag-rel-list" id="mergeAliasList"></div>
    </div>
  </section>
  <section class="set-card" id="setSimilar" data-setcat="tags"><h2>相似标签</h2>
    <div class="hint" style="margin:0 0 10px">等效关系只影响搜索：搜同一组里任一名字，都会同时命中只标了另一个名字的作品；<b>不会合并、不会改写</b>作品标签。暂不支持手动新增；解除只删关系，不会改写作品标签。</div>
    <div class="tag-pick-types" id="simTypes"></div>
    <div class="form-row" style="margin-top:10px"><label>搜索</label><input type="text" id="simSearch" placeholder="输入名字筛选，例如 うさぎなごむ"></div>
    <div class="hint" id="simHint" style="margin:0">当前类型共 <b id="simTotal">0</b> 组。</div>
    <div class="tag-rel-list" id="simList"></div>
  </section>
  <section class="set-card" id="setHotkeys" data-setcat="general"><h2>快捷键</h2>
    <div class="hk-list">${hotkeyRowsHtml()}</div>
  </section>
  <section class="set-card" id="setExtraPlugin" data-setcat="extra"><h2>插件包管理</h2>
    <div class="plugin-panel" id="pluginPanel" data-plugin-tab="installed">
      <div class="plugin-tabs" role="tablist" aria-label="插件包管理">
        <button type="button" class="plugin-tab active" role="tab" data-plugintab="installed" aria-selected="true">已安装<span class="plugin-tab-count" id="pluginCountInstalled">0</span></button>
        <button type="button" class="plugin-tab" role="tab" data-plugintab="store" aria-selected="false" tabindex="-1">插件商店<span class="plugin-tab-count" id="pluginCountStore">0</span></button>
      </div>
      <div class="plugin-pane" data-pluginpane="installed" role="tabpanel">
        <div class="plugin-pane-head">
          <span class="hint" id="extraPluginStatus">检测中…</span>
          <span class="hint">打开开关启用；删除后可从插件商店重新下载。</span>
        </div>
        <div id="pluginList" class="plugin-grid"></div>
      </div>
      <div class="plugin-pane" data-pluginpane="store" role="tabpanel" hidden>
        <div id="pluginAvailable"></div>
      </div>
      <div class="hint" id="extraPluginMsg" style="margin:0"></div>
    </div>
  </section>
  <div id="setFetchSlot"></div>
  <div id="setBatchSlot"></div>
  <div id="setEhBatchSlot"></div>
  <section class="set-card" id="setLost" data-setcat="general"><h2>失联作品</h2>
    <div class="hint" style="margin:0 0 10px">本地文件夹丢失后标记为失联。</div>
    <div class="hint" style="margin:0 0 10px">当前失联：<b id="lostCount">—</b> 部</div>
    <div class="form-row"><label>&nbsp;</label><button class="btn small danger" id="purgeLostBtn">清理全部失联记录</button></div>
  </section>
      </div>
      ${versionPageHtml()}
    </div>
  </div>
  <div class="settings-foot">IceDay v0.45 · 数据保存在 <code>data/library.json</code> · 图片始终从本地磁盘读取</div>
  </div>`;
}
function openSortMenu() {
  closeMenus();
  const opts = [['added', '最近添加'], ['title', '按名称'], ['pages', '按页数'], ['views', '按阅读'], ['random', '随机']];
  // 旧会话可能残留已删除的评分排序，兜底回默认，避免出现无高亮的空档。
  if (!opts.some(([v]) => v === state.sort)) state.sort = 'added';
  const m = document.createElement('div');
  m.className = 'menu';
  m.innerHTML = opts.map(([v, l]) => `<button data-sort="${v}" class="${state.sort === v ? 'active' : ''}">${l}</button>`).join('');
  $('.topbar').appendChild(m);
}
