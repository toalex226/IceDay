/* IceDay 插件 · Ehentai-Tag/frontend.js
 * 候选确认弹窗：轮询后端的待确认候选，展示 EH 缩略图 + 英文名 + 日文名 + 页数；
 * 打开弹窗时按需用 canvas 计算 dHash（9x8 灰度，64 位指纹）与本地封面比对，
 * 汉明距离 ≤ 8/64 标「最可能」并排前；取图/识图失败不影响候选列表与手动选择。
 * 识图结果只在弹窗打开期间存在内存里，不持久化、不引入任何模型。
 */
(function () {
  'use strict';

  const POLL_MS = 2500;
  const HASH_MAX_DISTANCE = 8;
  const HEX = '0123456789abcdef';
  const POP = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

  let polling = false;
  let modalEl = null;
  let activePendingId = '';

  function apiBase(path, opts) {
    if (typeof api === 'function') return api(path, opts);
    const o = Object.assign({ method: 'GET' }, opts || {});
    if (o.body && typeof o.body !== 'string') {
      o.headers = Object.assign({ 'Content-Type': 'application/json' }, o.headers || {});
      o.body = JSON.stringify(o.body);
    }
    return fetch(path, o).then(async r => {
      const txt = await r.text();
      let json = null;
      try { json = JSON.parse(txt); } catch (_) {}
      if (!r.ok) throw new Error((json && json.error) || ('HTTP ' + r.status));
      return json;
    });
  }

  function escHtml(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[c]);
  }

  function injectStyle() {
    if (document.getElementById('ehTagStyle')) return;
    const s = document.createElement('style');
    s.id = 'ehTagStyle';
    s.textContent = `
      .eh-modal-overlay{position:fixed;inset:0;z-index:11000;background:rgba(15,23,42,.48);backdrop-filter:blur(3px);display:flex;align-items:flex-start;justify-content:center;padding:6vh 18px 20px;overflow:auto}
      .eh-modal{background:#fff;color:#1f2937;border-radius:16px;box-shadow:0 24px 64px rgba(15,23,42,.28);width:min(880px,100%);max-height:86vh;display:flex;flex-direction:column;overflow:hidden}
      .eh-modal-head{display:flex;align-items:flex-start;gap:12px;padding:16px 20px;border-bottom:1px solid #e8edf4}
      .eh-modal-head b{font-size:15px}
      .eh-sub{font-size:12px;color:#6b7a90;margin-top:4px;word-break:break-all}
      .eh-x{margin-left:auto;border:0;background:none;font-size:22px;line-height:1;color:#94a3b8;cursor:pointer}
      .eh-local{display:flex;gap:14px;padding:12px 20px;border-bottom:1px solid #e8edf4;background:#f8fafc}
      .eh-local-cover-wrap{flex:0 0 120px}
      .eh-local-cover{width:120px;height:164px;padding:0;border:1px solid #dbe4ef;border-radius:10px;overflow:hidden;background:#eef2f7;cursor:zoom-in;display:block}
      .eh-local-cover img{width:100%;height:100%;object-fit:cover;display:block}
      .eh-local-nocover{width:120px;height:164px;border:1px dashed #cbd5e1;border-radius:10px;display:flex;align-items:center;justify-content:center;color:#94a3b8;font-size:12px;background:#fff}
      .eh-local-info{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
      .eh-local-tag{font-size:11px;color:#2563eb;font-weight:600;letter-spacing:.3px}
      .eh-local-title{font-size:14px;font-weight:600;color:#1f2937;line-height:1.35;word-break:break-word}
      .eh-local-meta{font-size:12px;color:#6b7a90}
      .eh-local-previews{display:flex;gap:6px;flex-wrap:wrap;margin-top:4px}
      .eh-local-page{position:relative;width:62px;height:84px;padding:0;border:1px solid #dbe4ef;border-radius:6px;overflow:hidden;background:#fff;cursor:zoom-in}
      .eh-local-page img{width:100%;height:100%;object-fit:cover;display:block}
      .eh-local-page span{position:absolute;left:0;right:0;bottom:0;font-size:10px;line-height:16px;text-align:center;background:rgba(15,23,42,.62);color:#fff}
      .eh-local-tip{font-size:11px;color:#94a3b8}
      .eh-hint{font-size:12px;color:#6b7a90;padding:10px 20px 0}
      .eh-cand-list{padding:12px 16px 6px;overflow:auto;display:flex;flex-direction:column;gap:8px}
      .eh-cand-row{display:flex;align-items:center;gap:12px;padding:8px 10px;border:1px solid #e5ebf3;border-radius:10px;background:#fbfcfe}
      .eh-cand-row.eh-best{border-color:#2563eb;background:#eff6ff;box-shadow:0 0 0 1px #2563eb inset}
      .eh-thumb{width:96px;height:128px;flex:0 0 96px;border-radius:8px;overflow:hidden;background:#eef2f7;display:flex;align-items:center;justify-content:center}
      .eh-thumb-btn{width:100%;height:100%;padding:0;border:0;background:none;cursor:zoom-in;display:block}
      .eh-thumb img{width:100%;height:100%;object-fit:cover;display:block}
      .eh-nothumb{font-size:11px;color:#94a3b8}
      .eh-info{flex:1;min-width:0}
      .eh-en{font-size:13px;font-weight:600;line-height:1.35;word-break:break-word}
      .eh-jp{font-size:12px;color:#475569;margin-top:3px;line-height:1.35;word-break:break-word}
      .eh-pages{font-size:11px;color:#7b8aa0;margin-top:4px}
      .eh-best-badge{display:inline-block;margin-left:4px;padding:0 6px;border-radius:999px;background:#2563eb;color:#fff;font-size:10px;line-height:17px;font-weight:500;vertical-align:middle}
      .eh-warn{color:#dc2626}
      .eh-modal-foot{display:flex;justify-content:flex-end;gap:8px;padding:12px 20px;border-top:1px solid #e8edf4}
      .eh-zoom-overlay{position:fixed;inset:0;z-index:12100;background:rgba(8,12,20,.88);display:flex;align-items:center;justify-content:center;padding:24px;cursor:zoom-out}
      .eh-zoom-overlay img{max-width:92vw;max-height:86vh;object-fit:contain;border-radius:8px;background:#fff;box-shadow:0 20px 60px rgba(0,0,0,.5)}
      .eh-zoom-tip{position:absolute;left:50%;bottom:14px;transform:translateX(-50%);font-size:12px;color:#e2e8f0;background:rgba(15,23,42,.6);padding:4px 10px;border-radius:999px}
    `;
    document.head.appendChild(s);
  }

  /* ---------- dHash：与 src/eh-image-hash.js 同算法（canvas 直接画成 9x8） ---------- */
  function loadImage(url) {
    return new Promise(resolve => {
      if (!url) return resolve(null);
      const img = new Image();
      let done = false;
      const finish = v => { if (!done) { done = true; resolve(v); } };
      const timer = setTimeout(() => finish(null), 8000);
      img.onload = () => { clearTimeout(timer); finish(img); };
      img.onerror = () => { clearTimeout(timer); finish(null); };
      img.src = url;
    });
  }

  function dHashFromImage(img) {
    try {
      const c = document.createElement('canvas');
      c.width = 9; c.height = 8;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 9, 8);
      ctx.drawImage(img, 0, 0, 9, 8);
      const data = ctx.getImageData(0, 0, 9, 8).data;
      let hex = '', nibble = 0, bits = 0;
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const i1 = (y * 9 + x) * 4, i2 = (y * 9 + x + 1) * 4;
          const g1 = 0.299 * data[i1] + 0.587 * data[i1 + 1] + 0.114 * data[i1 + 2];
          const g2 = 0.299 * data[i2] + 0.587 * data[i2 + 1] + 0.114 * data[i2 + 2];
          nibble = (nibble << 1) | (g1 > g2 ? 1 : 0);
          bits++;
          if (bits === 4) { hex += HEX[nibble]; nibble = 0; bits = 0; }
        }
      }
      return hex;
    } catch (_) { return ''; }
  }

  function hamming(a, b) {
    if (!a || !b || a.length !== b.length) return Infinity;
    let d = 0;
    for (let i = 0; i < a.length; i++) {
      const x = parseInt(a[i], 16), y = parseInt(b[i], 16);
      if (Number.isNaN(x) || Number.isNaN(y)) return Infinity;
      d += POP[(x ^ y) & 0xf];
    }
    return d;
  }

  /* ---------- 弹窗 ---------- */
  function closeEhModal() {
    document.getElementById('ehZoomOverlay')?.remove();
    if (modalEl) { modalEl.remove(); modalEl = null; }
    activePendingId = '';
  }

  /** 点击图片放大对照（本地原作品封面 / 前几页 / 候选缩略图）：点任意处或按 Esc 关闭。 */
  function openEhZoom(url) {
    if (!url) return;
    const src = String(url);
    document.getElementById('ehZoomOverlay')?.remove();
    const ov = document.createElement('div');
    ov.id = 'ehZoomOverlay';
    ov.className = 'eh-zoom-overlay';
    ov.innerHTML = `<img src="${escHtml(src)}" alt=""><span class="eh-zoom-tip">点击任意处或按 Esc 关闭</span>`;
    ov.addEventListener('click', () => ov.remove());
    document.body.appendChild(ov);
  }

  function renderCandidates(pending, order, meta) {
    if (!modalEl || activePendingId !== pending.id) return;
    const body = modalEl.querySelector('.eh-cand-list');
    if (!body) return;
    const list = order && order.length ? order : pending.candidates.map((c, i) => ({ cand: c, index: i }));
    body.innerHTML = list.map(item => {
      const c = item.cand;
      const idx = item.index;
      const info = meta && meta[idx] ? meta[idx] : {};
      const best = info.distance !== undefined && info.distance <= HASH_MAX_DISTANCE;
      const distText = info.distance !== undefined && Number.isFinite(info.distance) ? ` · 相似差 ${info.distance}` : '';
      return `<div class="eh-cand-row${best ? ' eh-best' : ''}" data-ehrow="${idx}" data-ehgid="${escHtml(c.gid)}">
        <div class="eh-thumb">${c.thumbUrl ? `<button type="button" class="eh-thumb-btn" data-ehzoom="${escHtml(c.thumbUrl)}" title="点击放大"><img src="${escHtml(c.thumbUrl)}" alt="" loading="lazy"></button>` : '<span class="eh-nothumb">无图</span>'}</div>
        <div class="eh-info">
          <div class="eh-en">${escHtml(c.enTitle || '(无英文名)')}${best ? ' <span class="eh-best-badge">最可能</span>' : ''}</div>
          <div class="eh-jp">${escHtml(c.jpTitle || '(无日文名)')}</div>
          <div class="eh-pages">${escHtml(String(c.pages || 0))} 页${distText}${c.pagesMatch === false ? ' · <span class="eh-warn">页数与本地不一致</span>' : ''}</div>
        </div>
        <button class="btn primary small" data-ehbind="${idx}" ${c.pagesMatch === false ? 'disabled title="页数与本地不一致，不能绑定"' : ''}>绑定</button>
      </div>`;
    }).join('');
  }

  async function computeHashes(pending) {
    if (!modalEl || activePendingId !== pending.id) return;
    const meta = {};
    const [localImg, ...candImgs] = await Promise.all([
      loadImage(pending.coverUrl),
      ...pending.candidates.map(c => loadImage(c.thumbUrl))
    ]);
    if (!modalEl || activePendingId !== pending.id) return;
    const localHash = localImg ? dHashFromImage(localImg) : '';
    const items = pending.candidates.map((c, i) => {
      let distance;
      if (localHash && candImgs[i]) {
        const h = dHashFromImage(candImgs[i]);
        if (h) {
          distance = hamming(localHash, h);
          meta[i] = { distance, hash: h };
        }
      }
      return { cand: c, index: i, distance: distance === undefined ? Infinity : distance };
    });
    items.sort((a, b) => (a.distance === b.distance ? 0 : (a.distance < b.distance ? -1 : 1)));
    renderCandidates(pending, items, meta);
  }

  function openEhModal(pending) {
    injectStyle();
    if (modalEl) closeEhModal();
    activePendingId = pending.id;
    document.getElementById('ehTagModalOverlay')?.remove();
    const localCover = pending.localCoverFullUrl || pending.coverUrl || '';
    const localPages = Array.isArray(pending.localPageUrls) ? pending.localPageUrls : [];
    const localCoverHtml = localCover
      ? `<button type="button" class="eh-local-cover" data-ehzoom="${escHtml(localCover)}" title="点击放大本地封面"><img src="${escHtml(localCover)}" alt="本地作品封面"></button>`
      : '<div class="eh-local-nocover">本地无封面</div>';
    const localPagesHtml = localPages.length
      ? `<div class="eh-local-previews">${localPages.map((u, i) => `<button type="button" class="eh-local-page" data-ehzoom="${escHtml(u)}" title="本地第 ${i + 1} 页（点击放大）"><img src="${escHtml(u)}" alt="" loading="lazy"><span>第${i + 1}页</span></button>`).join('')}</div>`
      : '';
    const overlay = document.createElement('div');
    overlay.id = 'ehTagModalOverlay';
    overlay.className = 'eh-modal-overlay';
    overlay.innerHTML = `<div class="eh-modal" role="dialog" aria-modal="true" aria-label="Ehentai 候选确认">
      <div class="eh-modal-head">
        <div>
          <b>Ehentai 候选确认</b>
          <div class="eh-sub">本地：${escHtml(pending.comicTitle || pending.comicId)} · ${escHtml(String(pending.pageCount || 0))} 页</div>
        </div>
        <button class="eh-x" data-ehcancel="1" title="跳过">×</button>
      </div>
      <div class="eh-local">
        <div class="eh-local-cover-wrap">${localCoverHtml}</div>
        <div class="eh-local-info">
          <div class="eh-local-tag">本地原作品</div>
          <div class="eh-local-title">${escHtml(pending.comicTitle || pending.comicId)}</div>
          <div class="eh-local-meta">共 ${escHtml(String(pending.pageCount || 0))} 页 · ${localPages.length ? '封面 + 前 ' + localPages.length + ' 页预览' : '仅封面预览'}</div>
          ${localPagesHtml}
          <div class="eh-local-tip">先对照这里的本地原作品，再点选下面同名的 E-Hentai 候选；点任意图片可放大。</div>
        </div>
      </div>
      <div class="eh-hint">只列出「作品名与本地完全同名且页数一致」的候选；点「绑定」写入元数据，点「跳过」不写入任何数据。</div>
      <div class="eh-cand-list"></div>
      <div class="eh-modal-foot">
        <button class="btn small" data-ehcancel="1">跳过（不写入）</button>
      </div>
    </div>`;
    document.body.appendChild(overlay);
    modalEl = overlay;
    renderCandidates(pending, null, {});
    // 识图只在弹窗打开时按需计算，不常驻内存、不持久化。
    computeHashes(pending).catch(() => {});
  }

  async function bindCandidate(btn, pendingId, gid) {
    if (btn && btn.disabled) return;
    if (btn) { btn.disabled = true; btn.textContent = '绑定中…'; }
    try {
      await apiBase('/api/ehentai-tag/bind', { method: 'POST', body: { pendingId, gid } });
      closeEhModal();
      if (typeof toast === 'function') toast('已绑定 E-Hentai 作品并写入元数据');
      if (typeof bootstrap === 'function') await bootstrap();
      if (typeof render === 'function') await render();
    } catch (e) {
      if (typeof toast === 'function') toast(e.message || '绑定失败');
      if (btn) { btn.disabled = false; btn.textContent = '绑定'; }
    }
  }

  async function cancelPending(pendingId, btn) {
    if (btn) btn.disabled = true;
    try { await apiBase('/api/ehentai-tag/bind', { method: 'POST', body: { pendingId, cancel: true } }); }
    catch (_) {}
    closeEhModal();
  }

  function onOverlayClick(ev) {
    if (!modalEl || !modalEl.contains(ev.target)) return;
    const zoom = ev.target.closest('[data-ehzoom]');
    if (zoom) { ev.preventDefault(); openEhZoom(zoom.dataset.ehzoom); return; }
    const cancel = ev.target.closest('[data-ehcancel]');
    if (cancel) { cancelPending(activePendingId, cancel); return; }
    const bind = ev.target.closest('[data-ehbind]');
    if (bind) {
      const row = bind.closest('[data-ehrow]');
      const gid = row && row.dataset.ehgid;
      if (gid) bindCandidate(bind, activePendingId, gid);
    }
  }

  /* ---------- 设置页：批量抓取元数据 Ehentai ---------- */
  let ehBatchTimer = null;

  function batchHtml() {
    return `  <section class="set-card" id="setEhBatch" data-setcat="extra"><h2>批量抓取元数据 Ehentai</h2>
    <div class="hint" style="margin:0 0 8px">按作品名匹配 E-Hentai，写入标签与日文标题。</div>
    <div class="form-row"><label>抓取范围</label><select id="ehBatchScope">
      <option value="pending">待抓取作品</option>
      <option value="all">全部作品（重抓）</option>
    </select></div>
    <div class="hint" style="margin:-4px 0 10px 120px">待抓取 <b id="ehBatchPending">—</b> 部 · 可重抓 <b id="ehBatchAll">—</b> 部 · 失败库自动重抓</div>
    <div class="form-row"><label>&nbsp;</label><button class="btn primary small" id="ehBatchFetchBtn">开始批量抓取</button><button class="btn small danger" id="ehBatchCancelBtn" hidden>取消抓取</button></div>
    <div class="hint" id="ehBatchStatus" style="margin:0"></div>
  </section>
`;
  }

  function recentHtml(list) {
    if (!Array.isArray(list) || !list.length) return '';
    return `<div class="batch-recent">${list.slice(-6).reverse().map(x => {
      const pend = x.ok && /候选/.test(String(x.detail || ''));
      const miss = !x.ok && /未找到|没有可检索|跳过/.test(String(x.detail || ''));
      const label = pend ? '? 待确认' : (x.ok ? '✓ 成功' : (miss ? '— 跳过' : '✗ 失败'));
      return `<div class="batch-item ${x.ok ? 'ok' : 'bad'}"><b>${escHtml(x.title || '')}</b><span>${label}</span><span>${x.ms ?? 0} ms</span><em>${escHtml(String(x.detail || '').slice(0, 160))}</em></div>`;
    }).join('')}</div>`;
  }

  function fmtEta(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '';
    const m = Math.floor(sec / 60), r = Math.round(sec % 60);
    return m ? `${m} 分 ${String(r).padStart(2, '0')} 秒` : `${r} 秒`;
  }

  function paintEhBatch(s) {
    const p = document.querySelector('#ehBatchPending'), a = document.querySelector('#ehBatchAll');
    const el = document.querySelector('#ehBatchStatus'), btn = document.querySelector('#ehBatchFetchBtn'), cancel = document.querySelector('#ehBatchCancelBtn');
    if (p && Number.isFinite(s.pending)) p.textContent = s.pending;
    if (a && Number.isFinite(s.allPending)) a.textContent = s.allPending;
    if (el) {
      const live = s.running ? `<div class="batch-live">
        <div class="batch-line">正在匹配：<b>${escHtml(s.current || '准备中…')}</b></div>
        <div class="batch-line">进度 <b>${s.done}/${s.total}</b> · 成功 <b>${s.updated}</b> · 待确认 <b>${s.pendingConfirm || 0}</b> · 跳过 <b>${s.skipped || 0}</b> · 未找到 <b>${s.notFound || 0}</b> · 失败 <b>${s.failed || 0}</b> · 速度 <b>${Number(s.speed) > 0 ? s.speed + ' 部/秒' : '统计中…'}</b> · 预计剩余 <b>${fmtEta(s.etaSec) || '统计中…'}</b></div>
      </div>` : '';
      const summary = s.running ? '' : (s.canceled
        ? `已取消：处理到 ${s.done}/${s.total} 部。已抓到的结果保留，未处理的仍在待抓取列表。`
        : s.aborted
          ? `已中止：${escHtml(s.aborted)}${s.updated ? `；已成功抓到的 ${s.updated} 部仍保留` : ''}`
          : (s.done
            ? `上次完成：共 ${s.total} 部，成功 ${s.updated}，待确认 ${s.pendingConfirm || 0}，跳过 ${s.skipped || 0}，未找到 ${s.notFound || 0}，失败 ${s.failed || 0}；待抓取 ${Number.isFinite(s.pending) ? s.pending : '—'} 部${s.pendingConfirm ? '（候选确认弹窗已自动弹出，可按提示点选或跳过）' : ''}`
            : `待抓取 ${Number.isFinite(s.pending) ? s.pending : '—'} 部`));
      el.innerHTML = live + (s.running ? '' : summary);
    }
    const scope = document.querySelector('#ehBatchScope')?.value || 'pending';
    if (btn) {
      btn.disabled = !!s.running;
      btn.textContent = s.running ? '抓取中…' : (scope === 'all' ? '重抓全部作品' : '开始批量抓取');
    }
    if (cancel) cancel.hidden = !s.running;
  }

  async function refreshEhBatch() {
    if (!(typeof pluginEnabled === 'function' && pluginEnabled('Ehentai-Tag'))) return null;
    try {
      const s = await apiBase('/api/ehentai-tag/batch-status');
      paintEhBatch(s);
      if (s && s.running && !ehBatchTimer) ehBatchTimer = setInterval(pollEhBatch, 600);
      return s;
    } catch (_) { return null; }
  }

  async function pollEhBatch() {
    const s = await apiBase('/api/ehentai-tag/batch-status').catch(() => null);
    if (!s) return;
    paintEhBatch(s);
    if (!s.running) {
      if (ehBatchTimer) { clearInterval(ehBatchTimer); ehBatchTimer = null; }
      if (typeof refreshBootMeta === 'function') { try { await refreshBootMeta(); } catch (_) {} }
      if (typeof toast === 'function') {
        toast(s.canceled ? `Ehentai 批量抓取已取消：成功 ${s.updated} 部`
          : s.aborted ? `Ehentai 批量抓取已中止：${s.aborted}`
          : `Ehentai 批量抓取完成：成功 ${s.updated} 部，待确认 ${s.pendingConfirm || 0} 部，跳过 ${s.skipped || 0} 部`);
      }
    }
  }

  async function startEhBatch() {
    const scope = document.querySelector('#ehBatchScope')?.value === 'all' ? 'all' : 'pending';
    const st = document.querySelector('#ehBatchStatus');
    if (st) st.innerHTML = '<span style="color:#b26a00">正在启动 Ehentai 批量抓取…</span>';
    try {
      const r = await apiBase('/api/ehentai-tag/batch-fetch', { method: 'POST', body: { scope } });
      if (r.started) {
        paintEhBatch({ running: true, total: r.total, done: 0, updated: 0, pendingConfirm: 0, notFound: 0, failed: 0, recent: [], current: '', speed: 0, etaSec: 0 });
        if (!ehBatchTimer) ehBatchTimer = setInterval(pollEhBatch, 600);
        if (typeof toast === 'function') toast(`开始 Ehentai 批量抓取 ${r.total} 部`);
      } else {
        if (typeof toast === 'function') toast(r.message || '没有可抓取的作品');
        await refreshEhBatch();
      }
    } catch (e) {
      if (st) st.innerHTML = '<span style="color:#c0392b">无法开始：' + escHtml(e.message || '未知错误') + '</span>';
      if (typeof toast === 'function') toast(e.message || '无法开始');
    }
  }

  async function cancelEhBatch() {
    try {
      const r = await apiBase('/api/ehentai-tag/batch-cancel', { method: 'POST', body: {} });
      if (typeof toast === 'function') toast(r.message || (r.canceled ? '已请求取消' : '当前没有正在进行的抓取'));
    } catch (e) { if (typeof toast === 'function') toast(e.message || '取消失败'); }
  }

  function onBatchClick(ev) {
    const btn = ev.target instanceof Element ? ev.target.closest('#ehBatchFetchBtn,#ehBatchCancelBtn') : null;
    if (!btn) return;
    if (btn.id === 'ehBatchFetchBtn') startEhBatch();
    else if (btn.id === 'ehBatchCancelBtn') cancelEhBatch();
  }

  function onBatchChange(ev) {
    if (!ev.target || ev.target.id !== 'ehBatchScope') return;
    const btn = document.querySelector('#ehBatchFetchBtn');
    if (btn && !btn.disabled) btn.textContent = ev.target.value === 'all' ? '重抓全部作品' : '开始批量抓取';
  }

  function initBatch() { refreshEhBatch(); }

  /* ---------- 详情页：Ehentai 抓取（与禁漫抓取并列，各自独立） ---------- */
  function detailActionHtml(c) {
    if (!c || c.isBundle || c.lost) return '';
    const via = c.metaSource === 'ehentai' ? '（已抓过，点击可重抓）' : '';
    return `<button class="btn" id="ehFetchMeta" data-ehfetch="${escHtml(c.id)}" title="按作品名从 E-Hentai 检索并写入元数据${via}">Ehentai 抓取</button>`;
  }

  async function fetchDetail(ev) {
    const btn = ev.target instanceof Element ? ev.target.closest('[data-ehfetch]') : null;
    if (!btn) return;
    const id = btn.dataset.ehfetch;
    if (btn.disabled) return;
    const old = btn.textContent;
    btn.disabled = true; btn.textContent = 'Ehentai 抓取中…';
    try {
      const r = await apiBase('/api/ehentai-tag/fetch', { method: 'POST', body: { comicId: id } });
      if (!r || r.ok === false) {
        if (typeof toast === 'function') toast('Ehentai：' + ((r && r.reason) || '抓取失败'));
        return;
      }
      if (r.pending) {
        // 命中不唯一：登记了候选，马上弹确认框，让用户挑正确那部。
        if (typeof toast === 'function') toast(`找到 ${r.candidates} 个候选，请确认选择`);
        pollPending();
        return;
      }
      if (r.updated) {
        if (typeof refreshBootMeta === 'function') { try { await refreshBootMeta(); } catch (_) {} }
        if (typeof bootstrap === 'function') await bootstrap();
        if (typeof render === 'function') await render();
        if (typeof toast === 'function') toast('已从 E-Hentai 更新元数据' + (r.title ? '：' + r.title : ''));
      }
    } catch (e) {
      if (typeof toast === 'function') toast('Ehentai 抓取失败：' + (e.message || '未知错误'));
    } finally {
      if (btn.isConnected) { btn.disabled = false; btn.textContent = old; }
    }
  }

  async function pollPending() {
    if (polling || modalEl || document.hidden) return;
    if (!(typeof pluginEnabled === 'function' && pluginEnabled('Ehentai-Tag'))) return;
    polling = true;
    try {
      const r = await apiBase('/api/ehentai-tag/pending');
      const list = (r && Array.isArray(r.pending)) ? r.pending : [];
      if (list.length && !modalEl) openEhModal(list[0]);
    } catch (_) { /* 插件未启用或后端不可用时静默 */ }
    finally { polling = false; }
  }

  function mount() {
    document.addEventListener('click', onOverlayClick);
    document.addEventListener('click', onBatchClick);
    document.addEventListener('click', fetchDetail);
    document.addEventListener('change', onBatchChange);
    document.addEventListener('keydown', ev => {
      if (ev.key !== 'Escape') return;
      const zoom = document.getElementById('ehZoomOverlay');
      if (zoom) { zoom.remove(); return; }
      if (modalEl && activePendingId) cancelPending(activePendingId);
    });
    setInterval(pollPending, POLL_MS);
    pollPending();
    refreshEhBatch();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();

  window.IceDayEhentaiTag = { pollPending, closeEhModal, dHashFromImage, hamming, batchHtml, initBatch, refreshEhBatch, detailActionHtml, fetchDetail };
})();
