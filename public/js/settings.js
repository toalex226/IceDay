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
  { key: 'hotkeyScreenLock',    name: '立即锁屏',         scope: '任意界面', def: 'Ctrl+Shift+KeyL', desc: '锁定屏幕，需输入锁屏密码解锁' },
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

/* ---------------- 设置 / 标签 / 排序 ---------------- */
/** 无效标签库支持的字段（value 与后端 store 的 META_FIELDS 一致）。 */
const IGN_FIELDS = [['tags', '分类标签'], ['authors', '作者'], ['characters', '登场人物'], ['works', '原作']];
function ignFieldLabel(f) { return (IGN_FIELDS.find(x => x[0] === f) || [f, f])[1]; }
/** 设置页里已设的无效标签：字段名 + 标签 + 解除按钮。 */
function ignoredTagChips() {
  const items = state.boot?.ignoredTags || [];
  if (!items.length) return '<div class="hint" style="margin:0">还没有设置任何无效标签。</div>';
  return items.map(t => `<span class="chip ign-chip" title="${esc(ignFieldLabel(t.field))} · ${esc(t.name)}"><b>${esc(ignFieldLabel(t.field))}</b>${esc(t.name)}<button type="button" class="ign-del" data-ignfield="${esc(t.field)}" data-igndel="${esc(t.name)}" title="从无效标签库移除（不再自动清理，下次抓取会重新写回）">×</button></span>`).join('');
}

/* ---------------- 相似标签库（人工合并入口） ---------------- */
const SIM_REASON_LABEL = { prefix: '前后缀相同', contains: '包含关系', similar: '写法相近' };
/** 当前字段已合并的别名：别名 → 统一后的标签 + 解除按钮。 */
function similarAliasChips(field = 'tags') {
  const items = (state.boot?.tagAliases || []).filter(a => a.field === field);
  if (!items.length) return '<div class="hint" style="margin:0">当前类型还没有合并过标签。</div>';
  return items.map(a => `<span class="chip ign-chip sim-alias-chip" title="${esc(ignFieldLabel(a.field))}：搜「${esc(a.alias)}」会自动关联到「${esc(a.canonical)}」"><b>${esc(a.alias)}</b>→ ${esc(a.canonical)}<button type="button" class="ign-del" data-simaliasdel="${esc(a.alias)}" data-simaliasfield="${esc(a.field)}" title="解除别名（已合并的作品数据不会回退，之后抓取不再自动转换）">×</button></span>`).join('');
}
/**
 * 设置页「相似标签库」卡片：拉取疑似重复分组并渲染；
 * 同时填充手动合并的下拉、刷新当前字段的别名清单。
 * 只向用户推荐候选，绝不自动合并不同 key 的标签。
 */
async function refreshSimilarCard() {
  const fieldEl = $('#simField'), box = $('#simGroups');
  if (!fieldEl || !box) return;
  const field = fieldEl.value || 'tags';
  const fillSel = (sel, keep) => {
    if (!sel) return;
    const tags = state.boot?.facets?.[field] || [];
    const cur = keep ? sel.value : '';
    sel.innerHTML = tags.length
      ? tags.map(t => `<option value="${esc(t.name)}">${esc(t.name)}（${t.count}）</option>`).join('')
      : '<option value="">暂无标签</option>';
    if (cur && tags.some(t => t.name === cur)) sel.value = cur;
  };
  fillSel($('#simFromSel'), true);
  fillSel($('#simToSel'), true);
  const aliasBox = $('#simAliasList');
  if (aliasBox) aliasBox.innerHTML = similarAliasChips(field);
  const aliasCount = $('#simAliasCount');
  if (aliasCount) aliasCount.textContent = (state.boot?.tagAliases || []).filter(a => a.field === field).length;
  box.innerHTML = '<div class="hint" style="margin:0">正在检测疑似重复的标签…</div>';
  try {
    const r = await api('/api/tags/similar', { method: 'POST', body: { field } });
    if (!document.body.contains(box) || fieldEl.value !== field) return; // 卡片已重绘或切走
    state.simGroups = r.groups || [];
    const groups = state.simGroups;
    const msg = $('#simMsg');
    if (msg) msg.textContent = groups.length ? `发现 ${groups.length} 组疑似重复` : '没有发现疑似重复的标签';
    const vgroups = r.variantGroups || [];
    const vHtml = vgroups.length
      ? `<details class="sim-variants"><summary>已自动视为同一标签的写法（${vgroups.length} 组，无需操作）：忽略大小写 / 全角半角 / 空格 / 括号标点</summary>
          <div class="sim-variant-list">${vgroups.map(g => `<span class="sim-variant" title="合并后作品数 ${g.count}">${esc(g.name)}<small>${g.variants.map(v => `${esc(v.name)}×${v.count}`).join(' / ')}</small></span>`).join('')}</div></details>`
      : '';
    if (!groups.length) {
      box.innerHTML = `<div class="hint" style="margin:0">全库该类型下暂未发现疑似重复或相近的标签。</div>${vHtml}`;
      return;
    }
    box.innerHTML = groups.map((g, gi) => {
      const tags = g.items.map(it => `<span class="sim-tag" title="使用作品数 ${it.count}">${esc(it.name)}<b>${it.count}</b></span>`).join('');
      const reason = g.reasons.map(x => SIM_REASON_LABEL[x] || x).join(' / ');
      const opts = g.items.map(it => `<option value="${esc(it.name)}">${esc(it.name)}（${it.count}）</option>`).join('');
      return `<div class="sim-group" data-simgroup="${gi}">
        <div class="sim-group-tags">${tags}<span class="sim-reason" title="匹配原因">${esc(reason)}</span></div>
        <div class="sim-group-ops"><label>统一为</label>
          <select data-simtarget="${gi}">${opts}</select>
          <button type="button" class="btn primary small" data-simmerge="${gi}">合并</button></div>
      </div>`;
    }).join('') + vHtml;
  } catch (e) {
    if (document.body.contains(box)) box.innerHTML = `<div class="hint" style="margin:0;color:#c0392b">检测失败：${esc(e.message || '未知错误')}</div>`;
  }
}

/* ---------------- 额外设置：可选插件包 ---------------- */
function pluginItemHtml(p) {
  return `<div class="plugin-item" data-pluginid="${esc(p.id)}">
    <div class="plugin-head"><b>${esc(p.name)}</b>${p.version ? ` <span class="plugin-version">${esc(p.version)}</span>` : ''}
      <span class="plugin-state ${p.enabled ? 'on' : ''}">${p.enabled ? '已加载' : '未加载'}</span></div>
    <div class="hint" style="margin:4px 0 8px">${esc(p.description || '')}</div>
    <div class="plugin-ops">
      <label class="opt-row" style="margin:0"><input type="checkbox" data-plugintoggle="${esc(p.id)}" ${p.enabled ? 'checked' : ''}>加载</label>
      <button class="btn danger small" data-plugindelete="${esc(p.id)}">删除插件</button>
    </div>
  </div>`;
}
function paintPluginCard() {
  const box = $('#pluginList');
  const st = $('#extraPluginStatus');
  const installed = (state.plugins || []).filter(p => p.installed);
  if (st) st.textContent = installed.length ? `已安装 ${installed.length} 个插件包` : '暂无已安装插件';
  if (box) box.innerHTML = installed.length
    ? installed.map(pluginItemHtml).join('')
    : '<div class="hint" style="margin:0">还没有安装任何插件包。</div>';
  const ab = $('#pluginAvailable');
  if (ab) {
    const available = state.pluginAvailable || [];
    ab.innerHTML = available.length
      ? '<div class="hint" style="margin:10px 0 6px">可在线安装</div>' + available.map(p => `<div class="plugin-item">
          <div class="plugin-head"><b>${esc(p.name)}</b><span class="plugin-state">未安装</span></div>
          <div class="hint" style="margin:4px 0 8px">${esc(p.description || '')}</div>
          <div class="plugin-ops"><button class="btn primary small"${p.id === 'JMComic-Tag-Skill' ? ' id="extraPluginInstall"' : ''} data-plugininstall="${esc(p.id)}">一键下载并安装</button></div>
        </div>`).join('')
      : '';
  }
}
async function loadExtraFetchPlugin() {
  const p = pluginById('JMComic-Tag-Skill');
  if (!p || !p.installed || !p.enabled) return false;
  if (window.IceDayJmTag?.fetchHtml && window.IceDayJmTag?.batchHtml) return true;
  await loadPluginFrontend(p);
  return !!(window.IceDayJmTag?.fetchHtml && window.IceDayJmTag?.batchHtml);
}
/** 设置页里「自动抓取 / 批量抓取」两块内容由 JMComic-Tag-Skill 插件提供；未安装/未加载就显示停用提示。 */
async function mountExtraPlugin() {
  const a = $('#setFetchSlot'), b = $('#setBatchSlot');
  if (!a || !b) return;
  const p = pluginById('JMComic-Tag-Skill');
  if (!p || !p.installed) {
    a.innerHTML = '<div class="set-card" data-setcat="extra"><h2>自动抓取</h2><div class="hint" style="margin:0">JMComic-Tag-Skill 插件未安装。请在上方「可在线安装」里重新安装后使用。</div></div>';
    b.innerHTML = '<div class="set-card" data-setcat="extra"><h2>批量抓取元数据</h2><div class="hint" style="margin:0">JMComic-Tag-Skill 插件未安装，相关功能已停用。</div></div>';
    paintPluginCard();
    return;
  }
  if (!p.enabled) {
    a.innerHTML = '<div class="set-card" data-setcat="extra"><h2>自动抓取</h2><div class="hint" style="margin:0">JMComic-Tag-Skill 插件未加载。请在上方勾选「加载」，页面刷新后即可使用。</div></div>';
    b.innerHTML = '<div class="set-card" data-setcat="extra"><h2>批量抓取元数据</h2><div class="hint" style="margin:0">JMComic-Tag-Skill 插件未加载，相关功能已停用。</div></div>';
    paintPluginCard();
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
  paintPluginCard();
}
async function refreshPluginStatus() {
  await refreshPluginState();
  paintPluginCard();
  await mountExtraPlugin();
  return state.plugin;
}

/** 设置页左侧分类：用 body 上的 data 属性控制显示哪一组，类似 Windows 设置的分区导航。
 *  @param {boolean} replay 是否重放「从下方托出」动画。只在真正切换分区时传 true；
 *   render() 每次重绘设置页只同步选中态，不再重放动画，避免点选项/保存后内容整体跳动到顶部。 */
function applySettingsCategory(replay = false) {
  const cat = state.harmonySettingCat || 'security';
  document.body.dataset.settingsCat = cat;
  document.querySelectorAll('.settings-cat').forEach(b => b.classList.toggle('active', b.dataset.settingscat === cat));
  const groups = $('.settings-groups');
  if (!groups) return;
  if (replay) {
    groups.classList.remove('settings-slide-in');
    void groups.offsetWidth; // 强制回流，保证连续切换时动画能重新播放
    groups.classList.add('settings-slide-in');
  } else {
    // 不重放动画时也要确保元素带着结束态，避免残留 translate 造成错位。
    groups.classList.add('settings-slide-in');
  }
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
  return `<div class="settings-page">
  <div class="page-head"><h1>设置</h1><span class="sub">安全、个性化与通用设置分区管理；修改后记得点顶部保存</span></div>
  <div class="settings-savebar"><span class="hint" style="margin:0">显示、阅读、快捷键等改动点「保存设置」即可；禁漫账号填完离开输入框会自动保存</span><span class="spacer"></span><button class="btn primary small" id="saveSettings">保存设置</button></div>
  <div class="settings-layout">
    <nav class="settings-cats" aria-label="设置分类">
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'security' ? 'active' : ''}" data-settingscat="security"><svg viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 5-3.4 8.4-8 9-4.6-.6-8-4-8-9V6z"/></svg><span>安全设置</span><small>${[window.IceDayHarmony ? '和谐模式' : '', window.IceDayScreenLock ? '锁屏' : '', '无效标签', '相似标签'].filter(Boolean).join(' · ')}</small></button>
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'personal' ? 'active' : ''}" data-settingscat="personal"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/></svg><span>个性化设置</span><small>阅读习惯 · 背景主题 · 白边裁剪</small></button>
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'general' ? 'active' : ''}" data-settingscat="general"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="8" cy="17" r="2"/></svg><span>通用设置</span><small>书库 · 常规 · 快捷键</small></button>
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'extra' ? 'active' : ''}" data-settingscat="extra"><svg viewBox="0 0 24 24"><path d="M12 2l3 3-3 3-3-3zM5 9l3 3-3 3-3-3zM19 9l3 3-3 3-3-3zM12 16l3 3-3 3-3-3z"/><path d="M9 5h6M5 12h6M13 12h6M9 19h6"/></svg><span>额外设置</span><small>批量抓取 · 自动抓取 · 插件包</small></button>
    </nav>
    <div class="settings-groups">
  <section class="set-card" id="setAppBg" data-setcat="personal"><h2>软件背景</h2>
    ${appBgAreaHtml('content', '内容区', '作品列表和详情页所在的主区域')}
    ${appBgAreaHtml('nav', '左侧导航栏', '书库列表与标签快捷入口所在区域')}
    ${appBgAreaHtml('top', '顶部栏', '搜索框与上方工具栏所在区域')}
  </section>
  <section class="set-card" id="setBgHistory" data-setcat="personal"><h2>历史背景</h2>
    <div class="appbg-history" id="bgHistoryBox">${bgHistoryHtml()}</div>
  </section>
  <section class="set-card" id="setNavText" data-setcat="personal"><h2>导航栏文字</h2>
    <div class="form-row"><label>文字颜色</label>
      <div class="appbg-presets" id="navTextPresets">
        ${[['', '跟随背景', 'linear-gradient(135deg,#1f2937 50%,#f8fafc 50%)'], ['#1f2937', '深灰', '#1f2937'], ['#000000', '纯黑', '#000000'], ['#f8fafc', '浅白', '#f8fafc'], ['#ffffff', '纯白', '#ffffff']]
          .map(([v, l, bg]) => `<button type="button" class="appbg-preset ${v === navTextColorVal() ? 'on' : ''}" data-navtext="${v}" title="${esc(l)}"><span style="background:${bg}"></span>${esc(l)}</button>`).join('')}
      </div>
      <input type="color" id="setNavTextColor" value="${esc(navTextColorVal() || '#1f2937')}" title="自定义颜色">
      <span class="hint" style="margin:0">选完立即生效，重启后保留</span></div>
  </section>
  <section class="set-card" id="setNavSection" data-setcat="general"><h2>左侧导航栏</h2>
    <div class="form-row"><label>显示方式</label>
      <select id="setNavModeSel" style="width:260px">
        <option value="fixed" ${navMode() === 'fixed' ? 'selected' : ''}>常驻导航栏（始终展开）</option>
        <option value="collapsible" ${navMode() === 'collapsible' ? 'selected' : ''}>收纳导航栏（点三条杠弹出）</option>
        <option value="hover" ${navMode() === 'hover' ? 'selected' : ''}>悬停导航栏（鼠标移到左侧自动展开，移走收起）</option></select></div>
  </section>
  <div id="setHarmonySlot"></div>
  <div id="setScreenLockSlot"></div>
  <section class="set-card" id="setFolders" data-setcat="general"><h2>已添加的书库</h2>
  ${state.boot.folders.length ? state.boot.folders.map(f => {
    const stopped = f.enabled === false;
    const managed = f.isDuplicates || f.isFailed; // 检视库/失败库由程序管理，不给停用开关
    return `<div class="preview-row${stopped ? ' folder-stopped' : ''}"><div class="pinfo"><div class="ptitle">${esc(f.path)}${f.exists ? '' : ' <span class="missing-tag">书库缺失</span>'}${stopped ? ' <span class="stopped-tag">已停用</span>' : ''}</div>
    <div class="pmeta">添加于 ${esc(f.addedAt.slice(0, 10))} · ${f.count} 部${stopped ? ' · 作品与设置均保留，启用后恢复显示' : ''}${f.exists ? '' : ' · 点顶栏「刷新」可移除'}</div></div>${managed ? '' : `<button class="btn small${stopped ? ' primary' : ''}" data-togglefolder="${esc(f.path)}" data-enable="${stopped ? '1' : '0'}" title="${stopped ? '恢复显示该书库内的作品（不改动任何文件与作品设置）' : '暂时屏蔽该书库内的作品（不删除作品，标签等设置都保留）'}">${stopped ? '启用' : '停用'}</button>`}<button class="btn small" data-rmfolder="${esc(f.path)}">移除</button></div>`;
  }).join('')
    : '<div class="hint">尚未添加书库</div>'}
  <div class="hint" style="margin:8px 0 0">「停用」只是暂时屏蔽：该文件夹内的作品会从书库、首页、搜索和统计里隐藏，本地文件、标签、阅读进度等设置全部保留，随时可重新启用。与「移除」不同，停用不会删除任何记录。</div>
  </section>
  <section class="set-card" id="setGeneral" data-setcat="general"><h2>阅读历史记录保留</h2>
  <div class="form-row"><label>历史阅读作品保留数量</label><input type="number" id="setHistoryLimit" min="1" max="192" step="1" value="${historyCap()}"></div>
  <div class="hint" style="margin:8px 0 0">阅读历史每页 64 本、最多 3 页，保留数量范围 1–192 本（默认 192 本，即最近 3 页）。</div>
  </section>
  <section class="set-card" id="setExports" data-setcat="general"><h2>本地文件产出</h2>
    <div class="hint" style="margin:0 0 10px">右上角「打包」生成的数据包都保存在这里，类似 QQ / 微信的文件管理：可随时打开目录、定位文件或删除，不会影响作品库与个人数据。</div>
    <div class="form-row"><label>产出目录</label><code id="exportsDir" class="exports-dir">读取中…</code><button class="btn small" id="exportsOpenDir">打开目录</button></div>
    <div class="exports-list" id="exportsList"><div class="hint" style="margin:0">加载中…</div></div>
  </section>
  <section class="set-card" id="setHabit" data-setcat="personal"><h2>阅读习惯</h2>
    <div class="hint" style="margin:0;font-weight:600;color:#555">每屏页数</div>
    <div class="habit-opts">${HABIT_PAGES.map(([id, , name]) => `<button class="habit-opt ${String(dh.pages) === id ? 'active' : ''}" data-defaulthabitpages="${id}">${name}</button>`).join('')}</div>
    <div class="hint" style="margin:0;font-weight:600;color:#555">阅读方向</div>
    <div class="habit-opts">${HABIT_DIRS.map(([id, name]) => `<button class="habit-opt ${dh.direction === id ? 'active' : ''}" data-defaulthabitdir="${id}">${name}</button>`).join('')}</div>
    <div class="hint" style="margin:16px 0 0;font-weight:600;color:#555">阅读画质（超大图片优化）</div>
    <div class="form-row" style="margin-top:8px;align-items:flex-start"><label>大图处理</label>
      <select id="setReaderQuality" style="min-width:320px">
        <option value="auto" ${q === 'auto' ? 'selected' : ''}>自动（推荐）：超大图缩到长边 3000px，清晰且流畅</option>
        <option value="high" ${q === 'high' ? 'selected' : ''}>极致清晰：长边 4000px（体积略大）</option>
        <option value="original" ${q === 'original' ? 'selected' : ''}>原图：不处理（超大图可能卡顿）</option>
      </select></div>
    <div class="hint" style="margin:0 0 8px">有些作品的单页是 60MB 级的超大 PNG，直接阅读会卡顿、占很多内存。开启后阅读器会自动把超大页缩到所选清晰度（JPEG）缓存起来，首次打开某页时生成、之后秒开；<b>只影响阅读器显示，不会修改本地原图</b>。普通大小的页面原样显示。</div>
    <div class="form-row"><label>阅读缓存</label><span id="readerCacheInfo" class="hint" style="margin:0">读取中…</span>
      <button type="button" class="btn small" id="readerCacheClear">清除缓存</button></div>
  </section>
  <section class="set-card" id="setCrop" data-setcat="personal"><h2>自动裁剪白边</h2>
    <div class="hint" style="margin:0 0 10px">阅读时自动识别每页四周的空白边并裁掉，让画面铺满屏幕。只在<b>显示层</b>处理，不会修改或另存原图；关闭即恢复原样。空白页与近乎纯色的页面会自动跳过，避免误裁。</div>
    <label class="opt-row" style="margin-top:0"><input type="checkbox" id="setAutoCrop" ${s.autoCrop ? 'checked' : ''}>开启自动裁剪白边</label>
    <div class="form-row"><label>判定容差</label>
      <input type="range" id="setCropTolerance" min="4" max="80" step="2" value="${Math.max(4, Math.min(80, Number(s.cropTolerance) || 28))}" style="width:220px;accent-color:var(--accent)">
      <span class="hint" style="margin:0;min-width:24px" id="cropTolVal">${Math.max(4, Math.min(80, Number(s.cropTolerance) || 28))}</span>
      <span class="hint" style="margin:0">数值越大裁得越多（浅色噪点也算白边）；越小越保守，只裁纯色边</span></div>
    <label class="opt-row"><input type="checkbox" id="setCropSmartBg" ${s.cropSmartBg !== false ? 'checked' : ''}>智能识别底色（支持黑边 / 泛黄纸色，关闭则只认纯白）</label>
    <div class="form-row"><label>&nbsp;</label><button type="button" class="btn small" id="cropResetBtn">恢复默认</button>
      <span class="hint" style="margin:0">改动即时生效并自动保存，无需点「保存设置」</span></div>
  </section>
  <section class="set-card" id="setZip" data-setcat="security"><h2>压缩设置</h2>
    <div class="hint" style="margin:0 0 10px">转发作品时把选中作品压缩成加密 zip 并伪装成 .png。这里设置<b>默认密码</b>，压缩时自动使用；留空则不加密。密码只保存在本机，不会上传到任何地方。</div>
    <div class="form-row"><label>默认压缩密码</label><input type="text" id="setZipPass" value="" placeholder="${state.boot?.settings?.zipPassSet ? '已设置（留空表示保持原密码）' : '未设置（留空则不加密）'}" style="width:260px" autocomplete="off">
      ${state.boot?.settings?.zipPassSet ? '<button type="button" class="btn small" id="clearZipPass">清除密码</button>' : ''}</div>
    <div class="hint" style="margin:0">修改后点顶部「保存设置」生效。收到压缩包的人需改回 .zip 扩展名，用解压软件输入此密码打开。</div>
  </section>
  <section class="set-card" id="setIgnored" data-setcat="security"><h2>无效标签库</h2>
    <div class="hint" style="margin:0 0 10px">有人乱填标签会让作品定位失准。加进来之后，系统会<b>只在该字段内</b>搜索全库同名标签并删除（不区分大小写，不做包含匹配）：例如把「登场人物 · 恶心黄毛」设为无效，只清理各作品的登场人物，不影响分类标签里的同名项。<b>之后无论自动抓取、手工添加还是合集编辑，都不会再写回；详情、卡片和标签库也不再显示。</b></div>
    <div class="form-row"><label>添加无效标签</label>
      <select id="ignField">${IGN_FIELDS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
      <input type="text" id="ignName" placeholder="输入无效标签" maxlength="60">
      <button class="btn primary small" id="ignAdd">加入并清理</button></div>
    <details class="ign-details"><summary>已屏蔽标签（<b>${(state.boot.ignoredTags || []).length}</b> 条，点开查看/解除）</summary>
      <div class="ign-list" id="ignList">${ignoredTagChips()}</div></details>
    <div class="form-row" style="margin-top:12px"><label>&nbsp;</label><button class="btn small" id="ignPurge">按清单重新清理全库</button>
      <span class="hint" id="ignMsg" style="margin:0">已设置 <b>${(state.boot.ignoredTags || []).length}</b> 条 · 展开上方清单可逐条解除</span></div>
  </section>
  <section class="set-card" id="setSimilar" data-setcat="security"><h2>相似标签库</h2>
    <div class="hint" style="margin:0 0 10px">同一批作品可能被写成不同标签（如「扶她 / 扶他」「松果 / （松果）」）。系统会先<b>自动忽略大小写、全角半角、空格与中英文括号标点</b>，这些写法无需操作；剩下的疑似重复只在这里列出，由你选统一写法后点「合并」。<b>合并后会改写全库作品数据并自动记下别名</b>：之后搜索旧写法、标签筛选与抓取写回都会指向统一后的标签；未确认的标签绝不会自动合并。</div>
    <div class="form-row"><label>标签类型</label>
      <select id="simField">${IGN_FIELDS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
      <span class="hint" id="simMsg" style="margin:0">检测中…</span></div>
    <div id="simGroups" class="sim-groups"><div class="hint" style="margin:0">正在检测疑似重复的标签…</div></div>
    <div class="form-row" style="margin-top:12px"><label>手动合并</label>
      <select id="simFromSel" style="min-width:160px"></select>
      <span class="hint" style="margin:0">合并到</span>
      <select id="simToSel" style="min-width:160px"></select>
      <button type="button" class="btn primary small" id="simMergeBtn" data-simmerge="manual">合并为同一标签</button></div>
    <details class="ign-details"><summary>已合并的别名（<b id="simAliasCount">0</b> 条，点开查看/解除）</summary>
      <div class="ign-list" id="simAliasList">${similarAliasChips('tags')}</div></details>
    <div class="hint" style="margin:8px 0 0">解除别名只影响之后的搜索关联与抓取写入规整，已合并进作品的数据不会回退。</div>
  </section>
  <section class="set-card clip-section" id="setClip" data-setcat="general"><h2>数据爬取（推荐）</h2>
    <div class="clip-steps">
      <span><b>1</b> 在浏览器打开作品详情页，等真正加载出内容（别停在 Cloudflare 验证页）</span>
      <span><b>2</b> 按 <kbd>Ctrl</kbd> + <kbd>A</kbd> 全选，再按 <kbd>Ctrl</kbd> + <kbd>C</kbd> 复制</span>
      <span><b>3</b> 切回 IceDay 按 <kbd>${esc(hotkeyLabel(actionKey('hotkeyImportMeta')))}</kbd>，或点下面的按钮</span>
    </div>
    <div class="hint" style="margin:0 0 10px">不经过网络；自动识别禁漫号并匹配库内作品，写入作品名、标签、作者等元数据。</div>
    <div class="form-row"><label>&nbsp;</label><button class="btn primary small" id="clipImportBtn">立即从剪贴板导入</button>
      <button class="btn small" id="clipHelpBtn">复制不到？看详细用法</button></div>
  </section>
  <section class="set-card" id="setHotkeys" data-setcat="general"><h2>快捷键</h2>
    <div class="hk-list">${hotkeyRowsHtml()}</div>
  </section>
  <section class="set-card" id="setExtraPlugin" data-setcat="extra"><h2>插件包管理</h2>
    <div class="hint" style="margin:0 0 10px">已安装的插件包。勾选「加载」启用，取消勾选即不加载（页面会自动刷新）；删除会一次性移除该插件包的全部文件与功能。</div>
    <div class="form-row"><label>已安装插件包</label><span id="extraPluginStatus" class="hint" style="margin:0">检测中…</span></div>
    <div id="pluginList" class="plugin-list"></div>
    <div id="pluginAvailable"></div>
    <div class="form-row" style="margin-top:10px"><label>&nbsp;</label>
      <button class="btn small" id="extraPluginRefresh">重新检测</button>
      <span class="hint" id="extraPluginMsg" style="margin:0"></span>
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
  <div id="setFetchSlot"></div>
  <div id="setBatchSlot"></div>
  <section class="set-card" id="setDuplicates" data-setcat="general"><h2>重复作品</h2>
    <div class="hint" style="margin:0 0 10px">名称或禁漫号相同视为重复，移动后在重复检视库进一步操作。</div>
    <div class="hint" style="margin:0 0 10px">待处理：<b id="dupPendingCount">—</b> 个 · 检视库中：<b id="dupMovedCount">—</b> 部</div>
    <div class="form-row"><label>&nbsp;</label><button class="btn small" id="dupScanBtn">检测并处理重复</button><button class="btn small" id="dupOpenBtn">打开检视库文件夹</button></div>
  </section>
  <section class="set-card" id="setLost" data-setcat="general"><h2>失联作品</h2>
    <div class="hint" style="margin:0 0 10px">若书库作品的本地文件夹被删除或移动，在刷新之后标记为失联作品。</div>
    <div class="hint" style="margin:0 0 10px">当前失联：<b id="lostCount">—</b> 部</div>
    <div class="form-row"><label>&nbsp;</label><button class="btn small danger" id="purgeLostBtn">清理全部失联记录</button></div>
  </section>
    </div>
  </div>
  <div class="settings-foot">IceDay v0.36 · 数据保存在 <code>data/library.json</code> · 图片始终从本地磁盘读取</div>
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
