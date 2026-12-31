/* IceDay 前端 · settings-hotkeys.js
 * 设置页：快捷键面板（动作表、录制、冲突检测与保存）。由 settings.js 拆分而来。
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
