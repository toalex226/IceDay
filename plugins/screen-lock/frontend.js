'use strict';

/* IceDay 插件 · screen-lock/frontend.js
 * 锁屏：顶栏立即锁屏、无操作自动锁屏；锁定时只显示一枚转动的圆环，不含「锁屏」文字与锁图标，
 * 点按圆环才浮出密码面板（未设密码时点圆环直接解锁）。
 * 四套外观：paper 暖纸（默认）/ hush 静默 / aurora 流光 / dial 夜航仪表；外观在「个性化设置 → 锁屏外观」切换。
 * 插件设置保存在插件自己的 data/screen-lock.json，不经过核心 /api/settings。
 * 核心只在 bootstrap 调 init()、在设置页渲染后调 mountSettings()；未加载插件时这些入口和遮罩都不存在。
 */
(function () {
  const IDLE_OPTIONS = [[0, '关闭'], [1, '1 分钟'], [5, '5 分钟'], [10, '10 分钟'], [30, '30 分钟']];
  const PIN_RE = /^\d{4,12}$/;
  const CSS_VER = '1.1.0';
  // 顺序即设置页展示顺序；paper 为默认。
  const THEMES = ['paper', 'hush', 'aurora', 'dial'];
  const THEME_META = {
    paper: { name: '暖纸', desc: '暖米纸面 + 墨色细环，验证框是一张压纹便笺', title: '请输入密码', tag: '默认' },
    hush: { name: '静默', desc: '近黑虚空里一枚极细白弧，最克制、最没存在感', title: '验证以继续' },
    aurora: { name: '流光', desc: '暗场极光流动、双层反向光环，渐变描边玻璃面板', title: '输入密码' },
    dial: { name: '夜航仪表', desc: '刻度点阵 + 冷青扫描弧，HUD 面板自带数字键盘', title: 'ACCESS AUTH' },
  };
  const normTheme = v => (THEMES.includes(v) ? v : 'paper');
  let status = { configured: false, locked: false, idleMinutes: 0, theme: 'paper' };
  let busy = false;
  let lastActivity = Date.now();
  let idleTimer = null;
  let prevFocus = null;
  let focusTimer = null;
  const previousInert = new Map();

  function ensureCss() {
    if (document.getElementById('screenLockCss')) return;
    const link = document.createElement('link');
    link.id = 'screenLockCss';
    link.rel = 'stylesheet';
    link.href = '/api/plugins/screen-lock/asset?file=frontend.css&v=' + CSS_VER;
    document.head.appendChild(link);
  }

  function ensureToggle() {
    if (document.getElementById('screenLockTopBtn')) return;
    const avatar = document.getElementById('avatarBtn');
    if (!avatar) return;
    avatar.insertAdjacentHTML('beforebegin', `<button type="button" class="tool screen-lock-toggle" id="screenLockTopBtn" title="立即锁屏" aria-label="立即锁屏">
      <svg viewBox="0 0 24 24"><rect x="5" y="10" width="14" height="11" rx="2.5"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10"/><circle cx="12" cy="15.5" r="1.2"/><path d="M12 16.7v1.6"/></svg>
      <span>锁屏</span>
    </button>`);
  }

  const PAD_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'ok'];
  const PAD_LABEL = { del: '⌫', ok: '↵' };

  function layerMarkup() {
    const pad = PAD_KEYS.map(k => `<button type="button" tabindex="-1" data-key="${k}" aria-label="${k === 'del' ? '删除' : k === 'ok' ? '确认' : k}">${PAD_LABEL[k] || k}</button>`).join('');
    return `<div class="sl-stage" id="screenLockStage">
      <div class="sl-aurora" aria-hidden="true"></div>
      <button type="button" class="sl-orb" id="screenLockOrb" aria-label="加载中">
        <span class="sl-ring"></span>
        <span class="sl-ring-a"></span>
        <span class="sl-ring-b"></span>
        <svg class="sl-dial" viewBox="0 0 120 120" width="128" height="128" aria-hidden="true">
          <circle cx="60" cy="60" r="54" class="sl-ticks"/>
          <circle cx="60" cy="60" r="45" class="sl-thin"/>
          <circle cx="60" cy="60" r="54" class="sl-arc"/>
          <circle cx="60" cy="60" r="2.6" class="sl-core"/>
        </svg>
      </button>
      <div class="sl-auth" id="screenLockAuth" role="dialog" aria-label="输入密码" aria-hidden="true">
        <div class="sl-hud" aria-hidden="true"><span>ACCESS</span><em>AUTH</em></div>
        <div class="sl-title" id="screenLockAuthTitle"></div>
        <div class="sl-sub">4–12 位数字 · Enter 确认</div>
        <div class="sl-pin-wrap" id="screenLockPinWrap">
          <div class="sl-dots" id="screenLockDots" aria-hidden="true"></div>
          <input class="sl-pin" id="screenLockPinInput" type="text" inputmode="numeric" maxlength="12" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="锁屏密码">
        </div>
        <div class="sl-err" id="screenLockError" role="alert" aria-live="assertive"></div>
        <div class="sl-pad" id="screenLockPad" aria-label="数字键盘">${pad}</div>
      </div>
    </div>`;
  }

  function applyTheme(theme) {
    const layer = document.getElementById('screenLockLayer');
    if (!layer) return;
    const t = normTheme(theme);
    // 只切主题类，保留 sl-authing 等交互状态（className 整体重写会把展开的面板一起关掉）。
    layer.classList.add('screen-lock-layer');
    for (const key of THEMES) layer.classList.toggle('sl-theme-' + key, key === t);
    const title = layer.querySelector('#screenLockAuthTitle');
    if (title) title.textContent = (THEME_META[t] || THEME_META.paper).title;
  }

  function ensureLayer() {
    let layer = document.getElementById('screenLockLayer');
    if (layer) { applyTheme(status.theme); return layer; }
    layer = document.createElement('div');
    layer.id = 'screenLockLayer';
    layer.className = 'screen-lock-layer';
    layer.hidden = true;
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-modal', 'true');
    layer.setAttribute('aria-label', 'IceDay 已锁定');
    layer.innerHTML = layerMarkup();
    document.body.appendChild(layer);
    bindLayer(layer);
    applyTheme(status.theme);
    return layer;
  }

  function layerEls(layer) {
    return {
      layer,
      orb: layer.querySelector('#screenLockOrb'),
      auth: layer.querySelector('#screenLockAuth'),
      input: layer.querySelector('#screenLockPinInput'),
      dots: layer.querySelector('#screenLockDots'),
      err: layer.querySelector('#screenLockError'),
    };
  }

  function renderDots(layer) {
    const { input, dots } = layerEls(layer);
    if (!dots || !input) return;
    const v = input.value;
    const total = Math.max(6, v.length);
    let html = '';
    for (let i = 0; i < total; i++) html += `<span class="sl-dot${i < v.length ? ' on' : ''}"></span>`;
    dots.innerHTML = html;
  }

  function clearErr(layer) {
    const { auth, err } = layerEls(layer);
    if (auth) auth.classList.remove('sl-err-on');
    if (err) err.textContent = '';
  }

  function showErr(layer, message) {
    const { auth, err } = layerEls(layer);
    if (auth) auth.classList.remove('sl-err-on');
    void layer.offsetWidth;
    if (err) err.textContent = message || '';
    if (auth) auth.classList.add('sl-err-on');
  }

  function focusInput(layer) {
    clearTimeout(focusTimer);
    focusTimer = setTimeout(() => {
      if (!layer.isConnected || layer.hidden || !layer.classList.contains('sl-authing')) return;
      const { input } = layerEls(layer);
      try { input?.focus({ preventScroll: true }); } catch (_) { try { input?.focus(); } catch (__) {} }
    }, 90);
  }

  /** 弹出密码面板；未设密码时点圆环直接解锁。 */
  function openAuth(prefill) {
    if (!status.locked || busy) return;
    const layer = ensureLayer();
    if (!status.configured) { submitUnlock(); return; }
    const { input, auth, orb } = layerEls(layer);
    clearErr(layer);
    if (input) input.value = typeof prefill === 'string' ? prefill.replace(/\D/g, '').slice(0, 12) : '';
    renderDots(layer);
    layer.classList.add('sl-authing');
    if (auth) auth.setAttribute('aria-hidden', 'false');
    if (orb) orb.setAttribute('aria-expanded', 'true');
    focusInput(layer);
  }

  function closeAuth() {
    const layer = document.getElementById('screenLockLayer');
    if (!layer) return;
    clearTimeout(focusTimer);
    layer.classList.remove('sl-authing');
    const { input, auth, orb } = layerEls(layer);
    if (auth) auth.setAttribute('aria-hidden', 'true');
    if (orb) orb.setAttribute('aria-expanded', 'false');
    if (input) input.value = '';
    clearErr(layer);
    renderDots(layer);
    if (!layer.hidden) {
      try { orb?.focus({ preventScroll: true }); } catch (_) {}
    }
  }

  function onOrbClick() {
    const layer = ensureLayer();
    if (layer.classList.contains('sl-authing')) return;
    openAuth();
  }

  function pressPad(layer, key) {
    const { input } = layerEls(layer);
    if (!input) return;
    if (key === 'del') input.value = input.value.slice(0, -1);
    else if (key === 'ok') { submitUnlock(); return; }
    else if (input.value.length < 12) input.value += key;
    clearErr(layer);
    renderDots(layer);
    try { input.focus({ preventScroll: true }); } catch (_) {}
  }

  function bindLayer(layer) {
    layer.addEventListener('click', e => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return;
      if (t.closest('#screenLockOrb')) { onOrbClick(); return; }
      const padBtn = t.closest('#screenLockPad [data-key]');
      if (padBtn) { e.preventDefault(); pressPad(layer, padBtn.dataset.key); return; }
      if (t.closest('#screenLockAuth')) return;
      // 点击面板与圆环之外的空白：收起输入框，回到只有圆环的状态
      if (layer.classList.contains('sl-authing')) closeAuth();
    });
    layer.addEventListener('input', e => {
      if (e.target?.id !== 'screenLockPinInput') return;
      const input = e.target;
      const clean = input.value.replace(/\D/g, '').slice(0, 12);
      if (input.value !== clean) input.value = clean;
      clearErr(layer);
      renderDots(layer);
    });
    layer.addEventListener('keydown', e => {
      if (!status.locked) return;
      const authing = layer.classList.contains('sl-authing');
      const id = e.target?.id || '';
      if (e.key === 'Escape') {
        if (authing) { e.preventDefault(); closeAuth(); }
        return;
      }
      if (!authing) {
        if (id === 'screenLockOrb' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOrbClick(); return; }
        if (/^\d$/.test(e.key) && status.configured) { e.preventDefault(); openAuth(e.key); }
        return;
      }
      if (id === 'screenLockPinInput' && e.key === 'Enter') { e.preventDefault(); submitUnlock(); }
    });
    // 锁屏层内允许输入和提交，但不再把按键/点击冒泡给下层快捷键与菜单。
    for (const ev of ['click', 'keyup', 'mousedown', 'pointerdown', 'wheel', 'touchstart']) {
      layer.addEventListener(ev, e => { if (status.locked) e.stopPropagation(); });
    }
  }

  function setStatus(next) {
    if (!next || typeof next !== 'object') return;
    const s = { ...status };
    if ('configured' in next) s.configured = !!next.configured;
    if ('locked' in next) s.locked = !!next.locked;
    if ('idleMinutes' in next) s.idleMinutes = Math.max(0, Number(next.idleMinutes) || 0);
    if ('theme' in next) s.theme = normTheme(next.theme);
    s.locked = !!s.locked;
    status = s;
    applyTheme(s.theme);
  }

  async function refreshStatus() {
    try {
      const r = await api('/api/screen-lock/status');
      setStatus(r);
      return { ...status };
    } catch (e) {
      console.warn('锁屏插件状态读取失败：', e);
      return { ...status };
    }
  }

  function applyLock(locked) {
    const layer = ensureLayer();
    const show = !!locked;
    const wasShown = !layer.hidden;
    if (show === wasShown) return;

    if (show) {
      prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      document.body.classList.add('screen-locked');
      for (const el of [...document.body.children]) {
        if (!(el instanceof HTMLElement) || el === layer || ['SCRIPT', 'STYLE', 'LINK'].includes(el.tagName)) continue;
        if (!previousInert.has(el)) previousInert.set(el, !!el.inert);
        el.inert = true;
      }
      clearTimeout(focusTimer);
      layer.classList.remove('sl-authing');
      const { input, auth, orb } = layerEls(layer);
      if (auth) auth.setAttribute('aria-hidden', 'true');
      if (orb) orb.setAttribute('aria-expanded', 'false');
      if (input) input.value = '';
      clearErr(layer);
      renderDots(layer);
      layer.hidden = false;
      requestAnimationFrame(() => {
        try { orb?.focus({ preventScroll: true }); } catch (_) {}
      });
    } else {
      clearTimeout(focusTimer);
      layer.classList.remove('sl-authing');
      layer.hidden = true;
      const { input: unlockInput } = layerEls(layer);
      if (unlockInput) unlockInput.value = '';
      clearErr(layer);
      renderDots(layer);
      document.body.classList.remove('screen-locked');
      for (const [el, wasInert] of previousInert) {
        try { el.inert = wasInert; } catch (_) {}
      }
      previousInert.clear();
      lastActivity = Date.now();
      const back = prevFocus;
      prevFocus = null;
      if (back && back.isConnected && !back.closest?.('[inert]')) {
        try { back.focus(); } catch (_) {}
      }
    }
  }

  async function submitUnlock() {
    if (busy || !status.locked) return;
    const layer = ensureLayer();
    const { input } = layerEls(layer);
    const hasPass = !!status.configured;
    const pin = hasPass ? String(input?.value || '').trim() : '';
    if (hasPass && !PIN_RE.test(pin)) {
      showErr(layer, '请输入 4–12 位数字');
      focusInput(layer);
      return;
    }
    busy = true;
    try {
      const r = await api('/api/screen-lock/verify', { method: 'POST', body: hasPass ? { pin } : {} });
      setStatus(r);
      applyLock(false);
      toast('已解锁');
    } catch (e) {
      showErr(layer, e.message || '密码不正确，请重试');
      if (hasPass && input) {
        input.value = '';
        renderDots(layer);
        focusInput(layer);
      }
    } finally {
      busy = false;
    }
  }

  async function lockScreen(options = {}) {
    if (status.locked) { applyLock(true); return true; }
    try {
      const r = await api('/api/screen-lock/lock', { method: 'POST', body: {} });
      setStatus({ ...r, locked: true });
      applyLock(true);
      return true;
    } catch (e) {
      if (!options.silent) toast('锁屏失败：' + e.message);
      return false;
    }
  }

  function idleOptionsHtml(current) {
    const values = IDLE_OPTIONS.map(x => x[0]);
    const opts = IDLE_OPTIONS.map(([v, label]) => `<option value="${v}"${Number(current) === v ? ' selected' : ''}>${label}</option>`);
    const n = Number(current) || 0;
    if (!values.includes(n)) opts.push(`<option value="${n}" selected>${n} 分钟</option>`);
    return opts.join('');
  }

  function settingsHtml() {
    const st = status;
    return `<section class="set-card" id="setScreenLock" data-setcat="security"><h2>锁屏</h2>
      <div class="hint" style="margin:0 0 12px">全屏遮罩，密码可选；顶栏可立即锁定。锁屏外观在「个性化设置 → 锁屏外观」切换。</div>
      <div class="hint" style="margin:0 0 12px">快捷键可改。</div>
      <div class="form-row"><label>锁屏密码</label>
        <button type="button" class="btn small primary" id="screenLockSetPass">${st.configured ? '修改密码' : '设置密码'}</button>
        <button type="button" class="btn small danger" id="screenLockClearPass" ${st.configured ? '' : 'disabled'}>清除密码</button>
        <span class="hint" style="margin:0">${st.configured ? '已设置锁屏密码' : '未设置密码（点击圆圈即可解锁）'}</span></div>
      <div class="form-row"><label>无操作自动锁屏</label>
        <select id="screenLockIdle" style="width:200px">${idleOptionsHtml(st.idleMinutes)}</select>
        <span class="hint" style="margin:0">未设密码时点击圆圈即可解锁</span></div>
      <div class="form-row"><label>&nbsp;</label>
        <button type="button" class="btn small primary" id="screenLockSaveSettings">保存锁屏设置</button>
        <button type="button" class="btn small" id="screenLockNowBtn">立即锁屏</button>
        <span class="hint" style="margin:0">仅存本机</span></div>
    </section>`;
  }

  function themeThumb(key) {
    return `<span class="sl-thumb sl-thumb-${key}" aria-hidden="true"><i></i></span>`;
  }

  function styleSettingsHtml() {
    const cur = normTheme(status.theme);
    const cards = THEMES.map(key => {
      const m = THEME_META[key];
      const on = key === cur;
      return `<button type="button" class="sl-theme-opt${on ? ' on' : ''}" data-slt="${key}" aria-pressed="${on ? 'true' : 'false'}">
        ${themeThumb(key)}
        <b>${m.name}${m.tag ? `<em>${m.tag}</em>` : ''}</b>
        <small>${m.desc}</small>
      </button>`;
    }).join('');
    return `<section class="set-card" id="setScreenLockStyle" data-setcat="personal"><h2>锁屏外观</h2>
      <div class="hint" style="margin:0 0 12px">锁定后只显示一枚转动的圆环，点按圆环才弹出密码框；默认「暖纸」，其余三套可在此切换，点选即保存。</div>
      <div class="sl-theme-grid" role="group" aria-label="锁屏外观">${cards}</div>
      <div class="form-row" style="margin-top:12px"><label>&nbsp;</label>
        <button type="button" class="btn small" id="screenLockPreviewBtn">锁屏预览</button>
        <span class="hint" style="margin:0">立即进入锁屏；点圆环${status.configured ? '输入密码' : ''}即可解锁</span></div>
    </section>`;
  }

  function mountSettings() {
    const slot = document.querySelector('#setScreenLockSlot');
    if (slot) slot.innerHTML = settingsHtml();
    const styleSlot = document.querySelector('#setScreenLockStyleSlot');
    if (styleSlot) styleSlot.innerHTML = styleSettingsHtml();
  }

  async function saveTheme(theme) {
    const t = normTheme(theme);
    if (t === normTheme(status.theme)) return;
    try {
      const r = await api('/api/screen-lock/settings', { method: 'POST', body: { theme: t } });
      setStatus(r);
      mountSettings();
      toast('锁屏外观已切换为「' + THEME_META[t].name + '」');
    } catch (e) { toast('切换失败：' + (e.message || e)); }
  }

  function openPasswordDialog() {
    const has = status.configured;
    const current = has ? `<div class="form-row"><label>当前锁屏密码</label><input type="password" inputmode="numeric" id="screenLockCurrentPin" maxlength="12" autocomplete="off"></div>` : '';
    modal(has ? '修改锁屏密码' : '设置锁屏密码',
      `${current}<div class="form-row"><label>新锁屏密码</label><input type="password" inputmode="numeric" id="screenLockNewPin" maxlength="12" autocomplete="off"></div>
       <div class="form-row"><label>确认新密码</label><input type="password" inputmode="numeric" id="screenLockRepeatPin" maxlength="12" autocomplete="off"></div>
       <div class="hint">4–12 位数字；只保存在本机，使用加盐哈希存储。</div>`,
      `<span class="spacer"></span><button type="button" class="btn" data-close>取消</button><button type="button" class="btn primary" id="screenLockPasswordSave">保存密码</button>`, true);
    const save = async () => {
      const cur = String($('#screenLockCurrentPin')?.value || '');
      const p1 = String($('#screenLockNewPin')?.value || '').trim();
      const p2 = String($('#screenLockRepeatPin')?.value || '').trim();
      if (has && !cur) return toast('请输入当前锁屏密码');
      if (!PIN_RE.test(p1)) return toast('请输入 4–12 位数字');
      if (p1 !== p2) return toast('两次密码不一致');
      try {
        const r = await api('/api/screen-lock/password', { method: 'POST', body: { currentPin: cur, newPin: p1 } });
        closeModal();
        setStatus(r);
        lastActivity = Date.now();
        mountSettings();
        toast(has ? '锁屏密码已修改' : '锁屏密码已设置');
      } catch (e) { toast(e.message); }
    };
    $('#screenLockPasswordSave').onclick = save;
    for (const id of ['screenLockCurrentPin', 'screenLockNewPin', 'screenLockRepeatPin']) {
      const el = $('#' + id);
      if (el) el.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
    }
    ($('#screenLockCurrentPin') || $('#screenLockNewPin'))?.focus();
  }

  function openClearDialog() {
    if (!status.configured) return;
    modal('清除锁屏密码',
      `<div class="form-row"><label>当前锁屏密码</label><input type="password" inputmode="numeric" id="screenLockClearPin" maxlength="12" autocomplete="off"></div>
       <div class="hint">验证当前密码后清除。清除后解锁不再需要密码，锁屏与自动锁屏设置保留。</div>`,
      `<span class="spacer"></span><button type="button" class="btn" data-close>取消</button><button type="button" class="btn danger" id="screenLockClearPinOk">验证并清除</button>`, true);
    const clear = async () => {
      const cur = String($('#screenLockClearPin')?.value || '');
      if (!cur) return toast('请输入当前锁屏密码');
      try {
        const r = await api('/api/screen-lock/password', { method: 'POST', body: { clear: true, currentPin: cur } });
        closeModal();
        setStatus(r);
        applyLock(false);
        mountSettings();
        toast('锁屏密码已清除');
      } catch (e) { toast(e.message); }
    };
    $('#screenLockClearPinOk').onclick = clear;
    $('#screenLockClearPin').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); clear(); } };
    $('#screenLockClearPin').focus();
  }

  async function saveSettings() {
    const idleMinutes = Number($('#screenLockIdle')?.value || 0);
    try {
      const r = await api('/api/screen-lock/settings', { method: 'POST', body: { idleMinutes } });
      setStatus(r);
      lastActivity = Date.now();
      mountSettings();
      toast('锁屏设置已保存');
    } catch (e) { toast(e.message); }
  }

  function installActivityTracking() {
    const mark = () => { if (!status.locked) lastActivity = Date.now(); };
    for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) {
      window.addEventListener(ev, mark, { passive: true, capture: true });
    }
    idleTimer = setInterval(() => {
      if (status.locked || status.idleMinutes <= 0) return;
      if (Date.now() - lastActivity >= status.idleMinutes * 60 * 1000) lockScreen({ silent: true });
    }, 10000);
  }

  async function init() {
    ensureCss();
    ensureToggle();
    ensureLayer();
    const st = await refreshStatus();
    applyLock(st.locked);
  }

  // 锁屏层之外的键盘事件全部截断，避免在锁屏状态下通过快捷键导航、取消弹窗或触发操作。
  // 例外：尚未展开密码面板时，直接敲数字会拉起面板并填入该数字，回车/空格也会拉起面板。
  window.addEventListener('keydown', e => {
    if (!status.locked) return;
    const layer = document.getElementById('screenLockLayer');
    if (layer && e.target instanceof Node && layer.contains(e.target)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    if (!layer || layer.classList.contains('sl-authing')) return;
    if (e.key === 'Enter' || e.key === ' ') { onOrbClick(); return; }
    if (/^\d$/.test(e.key) && status.configured) openAuth(e.key);
  }, true);
  window.addEventListener('keyup', e => {
    if (!status.locked) return;
    const layer = document.getElementById('screenLockLayer');
    if (layer && e.target instanceof Node && layer.contains(e.target)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
  }, true);

  document.addEventListener('click', e => {
    const t = e.target instanceof Element ? e.target.closest('#screenLockTopBtn,#screenLockNowBtn,#screenLockSetPass,#screenLockClearPass,#screenLockSaveSettings,#screenLockPreviewBtn,.sl-theme-opt[data-slt]') : null;
    if (!t) return;
    if (t.id === 'screenLockTopBtn' || t.id === 'screenLockNowBtn' || t.id === 'screenLockPreviewBtn') { e.preventDefault(); lockScreen(); return; }
    if (t.id === 'screenLockSetPass') { e.preventDefault(); openPasswordDialog(); return; }
    if (t.id === 'screenLockClearPass') { e.preventDefault(); openClearDialog(); return; }
    if (t.id === 'screenLockSaveSettings') { e.preventDefault(); saveSettings(); return; }
    if (t.classList.contains('sl-theme-opt')) { e.preventDefault(); saveTheme(t.dataset.slt); }
  });

  window.IceDayScreenLock = {
    init,
    mountSettings,
    lock: lockScreen,
    refresh: refreshStatus,
    getStatus: () => ({ ...status })
  };

  ensureCss();
  installActivityTracking();
})();
