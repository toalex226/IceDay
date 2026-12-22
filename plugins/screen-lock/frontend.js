'use strict';

/* IceDay 插件 · screen-lock/frontend.js
 * 锁屏：顶栏立即锁屏、全屏遮罩、可选数字 PIN 解锁、启动锁屏与无操作自动锁屏。
 * 插件设置保存在插件自己的 data/screen-lock.json，不经过核心 /api/settings。
 * 核心只在 bootstrap 调 init()、在设置页渲染后调 mountSettings()；未加载插件时这些入口和遮罩都不存在。
 */
(function () {
  const IDLE_OPTIONS = [[0, '关闭'], [1, '1 分钟'], [5, '5 分钟'], [10, '10 分钟'], [30, '30 分钟']];
  const PIN_RE = /^\d{4,12}$/;
  let status = { configured: false, locked: false, startupLock: false, idleMinutes: 0 };
  let started = false;
  let busy = false;
  let lastActivity = Date.now();
  let idleTimer = null;
  let prevFocus = null;
  const previousInert = new Map();

  function ensureCss() {
    if (document.getElementById('screenLockCss')) return;
    const link = document.createElement('link');
    link.id = 'screenLockCss';
    link.rel = 'stylesheet';
    link.href = '/api/plugins/screen-lock/asset?file=frontend.css&v=1.0.0';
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

  function ensureLayer() {
    let layer = document.getElementById('screenLockLayer');
    if (layer) return layer;
    layer = document.createElement('div');
    layer.id = 'screenLockLayer';
    layer.className = 'screen-lock-layer';
    layer.hidden = true;
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-modal', 'true');
    layer.setAttribute('aria-labelledby', 'screenLockTitle');
    layer.innerHTML = `<div class="screen-lock-card">
      <div class="screen-lock-badge" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="5" y="10" width="14" height="11" rx="2.5"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10"/><circle cx="12" cy="15.5" r="1.2"/><path d="M12 16.7v1.8"/></svg></div>
      <h1 id="screenLockTitle">屏幕已锁定</h1>
      <p class="screen-lock-sub">输入锁屏密码，继续使用 IceDay</p>
      <form id="screenLockForm" autocomplete="off">
        <label class="screen-lock-label" for="screenLockPinInput">锁屏密码</label>
        <input id="screenLockPinInput" type="password" inputmode="numeric" maxlength="12" autocomplete="off" placeholder="请输入 4–12 位数字密码">
        <div id="screenLockError" class="screen-lock-error" role="alert" aria-live="assertive"></div>
        <button type="submit" class="btn primary screen-lock-submit" id="screenLockUnlockBtn">解锁</button>
      </form>
      <div class="screen-lock-foot">锁定状态下内容不会显示。忘记密码可在关闭 IceDay 后删除 data/screen-lock.json 重置。</div>
    </div>`;
    document.body.appendChild(layer);
    layer.querySelector('#screenLockForm').addEventListener('submit', e => { e.preventDefault(); submitUnlock(); });
    layer.querySelector('#screenLockPinInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); submitUnlock(); }
    });
    // 锁屏层内允许输入和提交，但不再把按键/点击冒泡给下层快捷键与菜单。
    for (const ev of ['keydown', 'keyup', 'click', 'mousedown', 'pointerdown', 'wheel']) {
      layer.addEventListener(ev, e => { if (status.locked) e.stopPropagation(); });
    }
    return layer;
  }

  function setStatus(next) {
    if (!next || typeof next !== 'object') return;
    const s = { ...status };
    if ('configured' in next) s.configured = !!next.configured;
    if ('locked' in next) s.locked = !!next.locked;
    if ('startupLock' in next) s.startupLock = !!next.startupLock;
    if ('idleMinutes' in next) s.idleMinutes = Math.max(0, Number(next.idleMinutes) || 0);
    s.locked = !!s.locked;
    status = s;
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

  /** 锁屏层按是否设密码切换：有密码显示输入框，没密码只显示一键解锁。 */
  function syncLayerMode() {
    const layer = document.getElementById('screenLockLayer');
    if (!layer) return;
    const hasPass = !!status.configured;
    const sub = layer.querySelector('.screen-lock-sub');
    const label = layer.querySelector('.screen-lock-label');
    const input = layer.querySelector('#screenLockPinInput');
    const foot = layer.querySelector('.screen-lock-foot');
    if (sub) sub.textContent = hasPass ? '输入锁屏密码，继续使用 IceDay' : '点击解锁，继续使用 IceDay';
    if (label) label.style.display = hasPass ? '' : 'none';
    if (input) input.style.display = hasPass ? '' : 'none';
    if (foot) foot.textContent = hasPass ? '锁定状态下内容不会显示。忘记密码可在关闭 IceDay 后删除 data/screen-lock.json 重置。' : '未设置锁屏密码，点击即可解锁；可在设置中设置密码。';
  }

  function applyLock(locked) {
    const layer = ensureLayer();
    const show = !!locked;
    const wasShown = !layer.hidden;
    if (show === wasShown) { if (show) syncLayerMode(); return; }

    if (show) {
      prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      document.body.classList.add('screen-locked');
      for (const el of [...document.body.children]) {
        if (!(el instanceof HTMLElement) || el === layer || ['SCRIPT', 'STYLE', 'LINK'].includes(el.tagName)) continue;
        if (!previousInert.has(el)) previousInert.set(el, !!el.inert);
        el.inert = true;
      }
      layer.hidden = false;
      syncLayerMode();
      layer.querySelector('#screenLockError').textContent = '';
      const input = layer.querySelector('#screenLockPinInput');
      input.value = '';
      const unlockBtn = layer.querySelector('#screenLockUnlockBtn');
      requestAnimationFrame(() => {
        try { (status.configured ? input : unlockBtn)?.focus(); } catch (_) {}
      });
    } else {
      layer.hidden = true;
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

  function showError(message) {
    const err = document.querySelector('#screenLockError');
    if (err) {
      err.textContent = message || '';
      err.classList.remove('screen-lock-shake');
      void err.offsetWidth;
      err.classList.add('screen-lock-shake');
    }
  }

  async function submitUnlock() {
    if (busy || !status.locked) return;
    const input = document.querySelector('#screenLockPinInput');
    const hasPass = !!status.configured;
    const pin = hasPass ? String(input?.value || '').trim() : '';
    if (hasPass && !PIN_RE.test(pin)) {
      showError('请输入 4–12 位数字密码');
      input?.focus();
      return;
    }
    busy = true;
    const btn = document.querySelector('#screenLockUnlockBtn');
    if (btn) btn.disabled = true;
    try {
      const r = await api('/api/screen-lock/verify', { method: 'POST', body: hasPass ? { pin } : {} });
      setStatus(r);
      applyLock(false);
      toast('已解锁');
    } catch (e) {
      showError(e.message || '锁屏密码错误');
      if (hasPass && input) { input.value = ''; input.focus(); }
    } finally {
      busy = false;
      if (btn) btn.disabled = false;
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
      <div class="hint" style="margin:0 0 12px">全屏遮罩，密码可选；顶栏可立即锁定。</div>
      <div class="hint" style="margin:0 0 12px">快捷键可改。</div>
      <div class="form-row"><label>锁屏密码</label>
        <button type="button" class="btn small primary" id="screenLockSetPass">${st.configured ? '修改密码' : '设置密码'}</button>
        <button type="button" class="btn small danger" id="screenLockClearPass" ${st.configured ? '' : 'disabled'}>清除密码</button>
        <span class="hint" style="margin:0">${st.configured ? '已设置锁屏密码' : '未设置密码（点击即可解锁）'}</span></div>
      <label class="opt-row" style="margin-top:0"><input type="checkbox" id="screenLockStartup" ${st.startupLock ? 'checked' : ''}>启动 IceDay 时自动锁屏</label>
      <div class="form-row"><label>无操作自动锁屏</label>
        <select id="screenLockIdle" style="width:200px">${idleOptionsHtml(st.idleMinutes)}</select>
        <span class="hint" style="margin:0">未设密码时点击即可解锁</span></div>
      <div class="form-row"><label>&nbsp;</label>
        <button type="button" class="btn small primary" id="screenLockSaveSettings">保存锁屏设置</button>
        <button type="button" class="btn small" id="screenLockNowBtn">立即锁屏</button>
        <span class="hint" style="margin:0">仅存本机</span></div>
    </section>`;
  }

  function mountSettings() {
    const slot = document.querySelector('#setScreenLockSlot');
    if (!slot) return;
    slot.innerHTML = settingsHtml();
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
    const startupLock = !!($('#screenLockStartup')?.checked);
    const idleMinutes = Number($('#screenLockIdle')?.value || 0);
    try {
      const r = await api('/api/screen-lock/settings', { method: 'POST', body: { startupLock, idleMinutes } });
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
    const first = !started;
    const st = await refreshStatus();
    if (first) {
      started = true;
      if (st.startupLock && !st.locked) {
        const ok = await lockScreen({ silent: true });
        if (!ok) applyLock(st.locked);
      } else {
        applyLock(st.locked);
      }
    } else {
      applyLock(st.locked);
    }
  }

  // 锁屏层之外的键盘事件全部截断，避免在锁屏状态下通过快捷键导航、取消弹窗或触发操作。
  window.addEventListener('keydown', e => {
    if (!status.locked) return;
    const layer = document.getElementById('screenLockLayer');
    if (layer && e.target instanceof Node && layer.contains(e.target)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
  }, true);
  window.addEventListener('keyup', e => {
    if (!status.locked) return;
    const layer = document.getElementById('screenLockLayer');
    if (layer && e.target instanceof Node && layer.contains(e.target)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
  }, true);

  document.addEventListener('click', e => {
    const t = e.target instanceof Element ? e.target.closest('#screenLockTopBtn,#screenLockNowBtn,#screenLockSetPass,#screenLockClearPass,#screenLockSaveSettings') : null;
    if (!t) return;
    if (t.id === 'screenLockTopBtn' || t.id === 'screenLockNowBtn') { e.preventDefault(); lockScreen(); return; }
    if (t.id === 'screenLockSetPass') { e.preventDefault(); openPasswordDialog(); return; }
    if (t.id === 'screenLockClearPass') { e.preventDefault(); openClearDialog(); return; }
    if (t.id === 'screenLockSaveSettings') { e.preventDefault(); saveSettings(); }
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
