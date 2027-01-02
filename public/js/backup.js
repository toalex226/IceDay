/* IceDay 前端 · backup.js
 * 设置页「数据备份」卡片：自动备份开关、备份目录与最近备份、立即备份、打开目录；备份还原区见 backup-restore.js。
 * 经 window.IceDay.backup 暴露；加载顺序见 public/index.html。
 */
'use strict';
(function () {
  const cardHtml = () => {
    const s = (typeof state !== 'undefined' && state.boot && state.boot.settings) || {};
    const on = s.autoBackup !== false;
    return `<section class="set-card" id="setBackup" data-setcat="general"><h2>数据备份</h2>
    <label class="opt-row" style="margin-top:0"><input type="checkbox" id="setAutoBackup" ${on ? 'checked' : ''}>开启每日自动备份</label>
    <div class="hint" style="margin:0 0 10px">每天首次启动自动备份一份（<code>library.json</code> + <code>user.json</code>），轮转保留最近 5 份；关闭仅停用每日自动备份，<b>版本升级后首次启动仍会强制备份一份</b>。</div>
    <div class="form-row"><label>备份目录</label><code id="backupDir" class="exports-dir">读取中…</code><button type="button" class="btn small" id="backupOpenDir">打开目录</button></div>
    <div class="form-row"><label>最近备份</label><span id="backupLatest" class="hint" style="margin:0">读取中…</span><button type="button" class="btn small" id="backupRunNow">立即备份</button></div>
    <div class="hint" style="margin:8px 0 0">升级只替换程序文件、保留 <code>resources\\app\\data</code>；升级后首次启动会自动强制备份，升级备份不会被轮转清理。</div>${window.IceDay?.backupRestore?.html?.() || ''}
  </section>`;
  };

  const reasonText = it => {
    if (!it) return '';
    if (it.reason === 'upgrade') return `升级备份${it.from || it.to ? `（${it.from || '旧版本'} → ${it.to || '当前版本'}）` : ''}`;
    if (it.reason === 'manual') return '手动备份';
    if (it.reason === 'pre-restore') return '还原前自动备份';
    return it.reason === 'tag-delete' ? '删除标签前备份' : '每日备份';
  };

  const refresh = async () => {
    const dirEl = document.getElementById('backupDir');
    const latestEl = document.getElementById('backupLatest');
    const chk = document.getElementById('setAutoBackup');
    if (!dirEl && !latestEl) { window.IceDay?.backupRestore?.refresh?.(); return; }
    try {
      window.IceDay?.backupRestore?.refresh?.(); const r = await api('/api/backup');
      if (dirEl) { dirEl.textContent = r.dir || ''; dirEl.title = r.dir || ''; }
      if (chk && typeof r.enabled === 'boolean') chk.checked = r.enabled;
      if (latestEl) {
        if (!r.latest) latestEl.textContent = '还没有备份（空书库首次启动不会创建空备份）';
        else {
          const when = r.latest.createdAt
            ? new Date(r.latest.createdAt).toLocaleString('zh-CN', { hour12: false })
            : r.latest.name;
          latestEl.textContent = `共 ${r.count} 份 · 最近 ${when} · ${reasonText(r.latest)}${r.latest.bytes ? ` · ${window.fmtBytes(r.latest.bytes)}` : ''}`;
        }
        latestEl.title = latestEl.textContent;
      }
    } catch (e) {
      if (dirEl) dirEl.textContent = '读取失败';
      if (latestEl) latestEl.textContent = '备份状态读取失败：' + (e.message || '');
    }
  };

  document.addEventListener('click', async e => {
    const btn = e.target && e.target.closest ? e.target.closest('#backupOpenDir, #backupRunNow') : null;
    if (!btn || btn.disabled) return;
    if (btn.id === 'backupOpenDir') {
      try { await api('/api/backup/open', { method: 'POST', body: {} }); }
      catch (err) { window.toast(err.message); }
      return;
    }
    if (btn.id === 'backupRunNow') {
      btn.disabled = true;
      try {
        const r = await api('/api/backup/run', { method: 'POST', body: {} });
        window.toast('已创建备份：' + r.name);
        await refresh();
      } catch (err) { window.toast(err.message); }
      finally { btn.disabled = false; }
    }
  });

  document.addEventListener('change', async e => {
    if (!e.target || e.target.id !== 'setAutoBackup') return;
    const want = e.target.checked;
    try {
      const r = await api('/api/settings', { method: 'POST', body: { autoBackup: want } });
      if (r && r.settings) state.boot.settings = r.settings;
      window.toast(want ? '已开启每日自动备份' : '已关闭每日自动备份（升级后首次启动仍会强制备份）');
    } catch (err) {
      e.target.checked = !want;
      window.toast('保存失败：' + err.message);
    }
  });

  window.IceDay = window.IceDay || {};
  window.IceDay.backup = { cardHtml, refresh };
})();
