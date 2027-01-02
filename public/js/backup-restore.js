/* IceDay 前端 · backup-restore.js
 * 设置页「数据备份」卡片内的「备份还原」区：列出常规备份与删除标签前备份，用户主动选一份还原。
 * 还原前后端会先自动备份当前数据；成功后页面自动刷新。
 * 经 window.IceDay.backupRestore 暴露 html / refresh；加载顺序见 public/index.html。
 */
'use strict';
(function () {
  const KIND_LABEL = { snapshots: '常规备份', 'tag-deletes': '删除标签前备份' };
  const reasonText = it => {
    if (it.reason === 'upgrade') return `升级备份${it.from || it.to ? `（${it.from || '旧版本'} → ${it.to || '当前版本'}）` : ''}`;
    if (it.reason === 'manual') return '手动备份';
    if (it.reason === 'pre-restore') return '还原前自动备份';
    if (it.reason === 'tag-delete') return '删除标签前备份';
    return '每日备份';
  };
  const when = s => (s ? new Date(s).toLocaleString('zh-CN', { hour12: false }) : '');
  const html = () => `<div class="backup-restore" id="backupRestoreBox" style="margin-top:16px;border-top:1px solid #e6e9ef;padding-top:12px">
    <div class="hint" style="margin:0 0 6px;font-weight:600;color:#555">备份还原</div>
    <div class="hint" style="margin:0 0 8px">选一份备份，把书库与用户数据恢复到那一刻；<b>还原前会先把当前数据自动备份一份</b>（「还原前自动备份」），可再还原回来。只改软件数据，不动磁盘上的作品文件夹。</div>
    <div id="backupRestoreList" class="hint" style="margin:0">读取中…</div>
  </div>`;

  const rowHtml = it => {
    const main = it.kind === 'snapshots'
      ? `${when(it.createdAt)} · ${reasonText(it)}`
      : `${when(it.createdAt)} · ${it.actionText || '删除标签'}${it.detail ? '：' + it.detail : ''}`;
    const text = [main, it.bytes ? window.fmtBytes(it.bytes) : ''].filter(Boolean).join(' · ');
    const exp = it.expiresAt ? `保留至 ${when(it.expiresAt)}` : '';
    return `<div class="form-row" style="margin:3px 0;align-items:center">
      <span class="hint" style="margin:0;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(text + (exp ? '（' + exp + '）' : ''))}">${esc(text)}${exp ? ` <small>（${esc(exp)}）</small>` : ''}</span>
      <button type="button" class="btn small" data-backuprestore="${esc(it.kind)}:${esc(it.name)}">还原</button></div>`;
  };

  const groupHtml = (items, emptyText) => (items.length ? items.map(rowHtml).join('') : `<div class="hint" style="margin:2px 0 6px">${esc(emptyText)}</div>`);

  const refresh = async () => {
    const box = document.getElementById('backupRestoreList');
    if (!box) return;
    try {
      const r = await api('/api/backup/restore');
      const snaps = Array.isArray(r.snapshots) ? r.snapshots : [];
      const tags = Array.isArray(r.tagDeletes) ? r.tagDeletes : [];
      box.innerHTML = `<div class="hint" style="margin:6px 0 2px;font-weight:600;color:#555">删除标签前备份（每次删除标签自动备份，保留 ${Number(r.retentionDays) || 30} 天）</div>`
        + groupHtml(tags, '还没有删除标签前的备份（在详情里删标签、清理无效标签后会自动生成）')
        + `<div class="hint" style="margin:10px 0 2px;font-weight:600;color:#555">常规备份（每日 / 手动 / 升级）</div>`
        + groupHtml(snaps, '还没有可用的常规备份');
    } catch (e) {
      box.textContent = '备份列表读取失败：' + (e.message || '');
    }
  };

  const askRestore = (kind, name) => {
    const label = KIND_LABEL[kind];
    window.modal('还原备份', `<div class="hint" style="margin:0 0 8px">将用这份${esc(label)}（<code>${esc(name)}</code>）<b>覆盖当前书库与用户数据</b>。</div>
      <div class="hint" style="margin:0 0 8px">还原前会先把当前数据自动备份一份（列表里的「还原前自动备份」），之后还可以再还原回来。</div>
      <div class="hint" style="margin:0">只改软件数据，不动磁盘上的作品文件夹；还原成功后页面会自动刷新。</div>`,
      `<span class="spacer"></span><button class="btn" data-close>取消</button><button class="btn danger" id="backupRestoreGo">确认还原</button>`, true);
    const go = document.getElementById('backupRestoreGo');
    if (!go) return;
    go.onclick = async () => {
      go.disabled = true;
      go.textContent = '还原中…';
      try {
        const r = await api('/api/backup/restore', { method: 'POST', body: { kind, name } });
        if (typeof window.closeModal === 'function') window.closeModal();
        window.toast(`已还原${label}${r && r.restoredComics ? `（书库 ${r.restoredComics} 部作品）` : ''}，正在刷新…`);
        setTimeout(() => { try { location.reload(); } catch (_) {} }, 900);
      } catch (err) {
        go.disabled = false;
        go.textContent = '确认还原';
        window.toast('还原失败：' + (err.message || ''));
      }
    };
  };

  document.addEventListener('click', e => {
    const btn = e.target && e.target.closest ? e.target.closest('[data-backuprestore]') : null;
    if (!btn || btn.disabled) return;
    const raw = String(btn.dataset.backuprestore || '');
    const sep = raw.indexOf(':');
    if (sep <= 0) return;
    const kind = raw.slice(0, sep);
    const name = raw.slice(sep + 1);
    if (!KIND_LABEL[kind] || !name) return;
    askRestore(kind, name);
  });

  window.IceDay = window.IceDay || {};
  window.IceDay.backupRestore = { html, refresh };
})();
