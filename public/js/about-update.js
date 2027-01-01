/* IceDay 前端 · about-update.js
 * 关于页「版本更新」子页：检测到新版本后，由软件只下载 Windows 便携版 zip（IceDay-v…-win-x64-portable.zip）
 * 并自动校验，显示下载进度、结果哈希与「打开所在文件夹」；轮询 GET /api/update/download/status。
 * 经 window.IceDay.aboutUpdate 暴露 renderNewVersion；加载顺序见 public/index.html。
 */
'use strict';
(function () {
  // 本地别名：esc/api 是 core.js 的全局常量，这里只引用不直接调用，避免增加跨文件全局调用点。
  const E = esc;
  const A = api;

  const bytes = n => (typeof window.fmtBytes === 'function' ? window.fmtBytes(Number(n) || 0) : `${Number(n) || 0} B`);
  const hashRow = (label, val, cls) => `<div class="ver-hash${cls ? ' ' + cls : ''}"><span>${E(label)}</span><code>${E(val || '—')}</code></div>`;
  const warnIcon = () => '<div class="ver-state-icon warn" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 17h.01"/></svg></div>';
  const okIcon = () => '<div class="ver-state-icon ok" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.2 4.2L19 7"/></svg></div>';

  let pollTimer = 0;
  function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = 0; } }
  /** 版本号粗比对：v0.47 与 v0.47.0 视为同一版本（tag 与资产文件名可能写法不同）。 */
  const verKey = s => String(s || '').trim().replace(/^v/i, '').split('.').slice(0, 2).join('.');

  const updateNewHtml = info => {
    const notes = typeof window.aboutMdToHtml === 'function'
      ? window.aboutMdToHtml(info.body || '（该版本暂无附加说明）')
      : `<pre>${E(info.body || '')}</pre>`;
    const cur = typeof ABOUT_APP_VERSION === 'string' ? ABOUT_APP_VERSION : '';
    return `<div class="ver-state">
      <div class="ver-state-icon new" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7"/></svg></div>
      <h3>发现新版本 ${E(info.tag)}</h3>
      <p>当前版本 Version ${E(cur)}${info.date ? ` · 新版发布于 ${E(info.date)}` : ''}</p>
      <button type="button" class="ver-btn primary" id="verDlBtn">下载便携版并自动校验</button>
      <div class="ver-hint">只下载 Windows 便携版（<code>IceDay-v…-win-x64-portable.zip</code>），下载完成后自动与该版本 <code>SHA256SUMS.txt</code> 比对，校验通过才保留。</div>
      <a class="ver-link" href="${E(info.htmlUrl || 'https://github.com/toalex226/IceDay/releases')}" target="_blank" rel="noopener">前往 GitHub 查看发布页</a>
      <div class="ver-md ver-release-notes">${notes}</div>
      <button type="button" class="ver-btn ghost" id="verRecheck">重新检查</button>
    </div>`;
  };

  const progressHtml = job => {
    const total = Number(job.total) || 0;
    const got = Number(job.received) || 0;
    const pct = total ? Math.min(100, Math.floor((got * 100) / total)) : 0;
    const label = job.phase === 'resolving'
      ? '正在获取版本信息与校验清单…'
      : `正在下载 ${job.name || '便携版安装包'}… ${bytes(got)}${total ? ' / ' + bytes(total) : ''}（${pct}%）`;
    return `<div class="ver-state">
      <div class="ver-state-icon off" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3v12M7 10l5 5 5-5M5 21h14"/></svg></div>
      <h3>正在下载新版本</h3>
      <p>${E(label)}</p>
      <div class="ver-progress"><i style="width:${pct}%"></i></div>
      <div class="ver-hint">下载完成后会自动计算 SHA-256 并与该版本 Release 的 SHA256SUMS.txt 比对；离开本页不会中断下载，回到本页会接着显示进度。</div>
    </div>`;
  };

  const updateDoneHtml = r => {
    const rows = [
      hashRow('文件名', r.name || ''),
      r.size ? hashRow('大小', bytes(r.size)) : '',
      r.sha256 ? hashRow('SHA-256', r.sha256) : '',
      r.filePath ? hashRow('保存位置', r.filePath) : ''
    ].join('');
    return `<div class="ver-state">
      ${okIcon()}
      <h3>新版本已下载并通过校验</h3>
      <p>${r.reused ? '本机已有校验一致的安装包，无需重复下载。' : `已与 GitHub ${E(r.tag || '')} 发布的 SHA256SUMS.txt 比对一致。`}</p>
      <div class="ver-hash-box">${rows}</div>
      <button type="button" class="ver-btn primary" id="verOpenDir">打开所在文件夹</button>
      <div class="ver-hint">解压后覆盖程序文件夹即可（保留 <code>data</code> 与 <code>resources\\app\\data</code> 内的数据）；升级后首次启动会自动备份一份数据。</div>
      <a class="ver-link" href="${E(r.releaseUrl || 'https://github.com/toalex226/IceDay/releases')}" target="_blank" rel="noopener">查看该版本发布说明</a>
    </div>`;
  };

  const updateErrorHtml = msg => `<div class="ver-state">
      ${warnIcon()}
      <h3>下载或校验失败</h3>
      <p>${E(msg || '请稍后重试')}</p>
      <button type="button" class="ver-btn primary" id="verDlRetry">重新下载</button>
      <a class="ver-link" href="https://github.com/toalex226/IceDay/releases" target="_blank" rel="noopener">前往 GitHub 手动下载</a>
    </div>`;

  /** 轮询下载任务状态；离开版本更新子页或脱离文档后自动停止。 */
  const pollJob = (body, info) => {
    stopPoll();
    const tick = async () => {
      const onPage = body.isConnected && (typeof aboutState === 'undefined' || aboutState.sub === 'update');
      if (!onPage) { stopPoll(); return; }
      let r = null;
      try { r = await A('/api/update/download/status'); } catch (_) { return; }
      const job = r && r.job;
      if (!job) { stopPoll(); return; }
      if (job.phase === 'done' && job.result) { stopPoll(); body.innerHTML = updateDoneHtml(job.result); return; }
      if (job.phase === 'error') { stopPoll(); body.innerHTML = updateErrorHtml(job.error); return; }
      body.innerHTML = progressHtml(job);
    };
    pollTimer = setInterval(tick, 600);
    tick();
  };

  const startDownload = async (body, info) => {
    stopPoll();
    body.innerHTML = progressHtml({ phase: 'resolving', received: 0, total: 0 });
    try { await A('/api/update/download', { method: 'POST', body: { tag: info.tag } }); }
    catch (e) { if (body.isConnected) body.innerHTML = updateErrorHtml(e.message); return; }
    if (body.isConnected) pollJob(body, info);
  };

  /**
   * 版本更新子页检测到新版本时的界面与交互（由 about.js 的 renderAboutUpdate 委托调用）。
   * info: { tag, htmlUrl, body, date }；recheck: 重新检查回调。
   */
  const renderNewVersion = (body, info, recheck) => {
    if (!body || !info) return;
    stopPoll();
    body.onclick = e => {
      const t = e.target && e.target.closest ? e.target.closest('button') : null;
      if (!t) return;
      if (t.id === 'verDlBtn' || t.id === 'verDlRetry') startDownload(body, info);
      else if (t.id === 'verRecheck' && typeof recheck === 'function') recheck();
      else if (t.id === 'verOpenDir') A('/api/update/open', { method: 'POST', body: {} }).catch(err => window.toast && window.toast(err.message));
    };
    body.innerHTML = updateNewHtml(info);
    // 恢复后台已在进行或已完成的下载（针对同一版本）
    A('/api/update/download/status').then(r => {
      if (!body.isConnected || !r || !r.job) return;
      const onPage = typeof aboutState === 'undefined' || aboutState.sub === 'update';
      if (!onPage) return;
      const job = r.job;
      const jobTag = (job.result && job.result.tag) || job.tag || '';
      if (jobTag && verKey(jobTag) !== verKey(info.tag)) return;
      if (job.phase === 'done' && job.result) { body.innerHTML = updateDoneHtml(job.result); return; }
      if (job.phase === 'resolving' || job.phase === 'downloading') { body.innerHTML = progressHtml(job); pollJob(body, info); }
    }).catch(() => {});
  };

  window.IceDay = window.IceDay || {};
  window.IceDay.aboutUpdate = { renderNewVersion };
})();
