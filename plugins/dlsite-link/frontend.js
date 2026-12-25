/* IceDay 插件 · dlsite-link/frontend.js
 * 详情页「正版渠道」：点「找正版」→ 后端按日文作品名搜 DLsite → 弹候选框人工确认 → 保存链接。
 * 链接保存在作品记录的 dlsiteUrl 字段（随 library.json）；详情按钮优先读当前作品的 c.dlsiteUrl，
 * 保存/移除后同步本地 links 缓存与 state.detail，再重绘详情。
 */
(function () {
  'use strict';

  let links = {};
  let modalEl = null;
  let view = null; // { comicId, candidates, query, fallbackUrl }
  let busy = false;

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
      if (!r.ok) throw new Error((json && (json.error || json.message)) || ('HTTP ' + r.status));
      return json;
    });
  }

  function escHtml(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[c]);
  }

  function toastMsg(msg) {
    if (typeof toast === 'function') toast(msg);
  }

  function injectStyle() {
    if (document.getElementById('dlsLinkStyle')) return;
    const s = document.createElement('style');
    s.id = 'dlsLinkStyle';
    s.textContent = `
      .dls-overlay{position:fixed;inset:0;z-index:11000;background:rgba(15,23,42,.48);backdrop-filter:blur(3px);display:flex;align-items:flex-start;justify-content:center;padding:7vh 18px 20px;overflow:auto}
      .dls-modal{background:#fff;color:#1f2937;border-radius:16px;box-shadow:0 24px 64px rgba(15,23,42,.28);width:min(760px,100%);max-height:84vh;display:flex;flex-direction:column;overflow:hidden}
      .dls-head{display:flex;align-items:flex-start;gap:12px;padding:16px 20px;border-bottom:1px solid #e8edf4}
      .dls-head b{font-size:15px}
      .dls-sub{font-size:12px;color:#6b7a90;margin-top:4px}
      .dls-x{margin-left:auto;border:0;background:none;font-size:22px;line-height:1;color:#94a3b8;cursor:pointer}
      .dls-body{padding:12px 20px 16px;overflow:auto;display:flex;flex-direction:column;gap:10px}
      .dls-state{font-size:13px;color:#475569;padding:20px 4px;text-align:center;line-height:1.6}
      .dls-state.err{color:#b91c1c}
      .dls-query{font-size:12px;color:#6b7a90}
      .dls-query b{color:#1f2937}
      .dls-list{display:flex;flex-direction:column;gap:8px}
      .dls-row{display:flex;align-items:center;gap:12px;padding:10px 12px;border:1px solid #e5ebf3;border-radius:10px;background:#fbfcfe}
      .dls-info{flex:1;min-width:0}
      .dls-title{font-size:13px;font-weight:600;line-height:1.4;word-break:break-word}
      .dls-badge{display:inline-block;margin:0 0 0 4px;padding:0 6px;border-radius:999px;background:#2563eb;color:#fff;font-size:10px;line-height:17px;font-weight:500;vertical-align:middle}
      .dls-badge.alt{background:#94a3b8}
      .dls-meta{font-size:11px;color:#7b8aa0;margin-top:4px;word-break:break-word}
      .dls-ops{display:flex;gap:6px;flex:0 0 auto}
      .dls-foot{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;padding-top:6px;border-top:1px solid #eef2f7}
      .dls-foot .dls-remove{margin-right:auto}
      .dls-link-btn{text-decoration:none}
    `;
    document.head.appendChild(s);
  }

  async function loadLinks() {
    try {
      const r = await apiBase('/api/dlsite-link/links');
      links = (r && r.links && typeof r.links === 'object') ? r.links : {};
    } catch (_) { links = {}; }
    return links;
  }

  /* ---------- 详情页按钮 ---------- */
  /** 合法 DLsite 商品页地址 → 与后端 readLinks 相同结构的条目；非法或空返回 null。 */
  function linkFromComic(c) {
    if (!c) return null;
    const url = String(c.dlsiteUrl || '').trim();
    const m = /^https:\/\/www\.dlsite\.com\/(?:maniax|books|girls|pro|soft)\/work\/=\/product_id\/([A-Z]{2}\d{4,10})\.html$/.exec(url);
    if (!m) return null;
    return {
      workno: m[1],
      url,
      title: c.title || '',
      circle: Array.isArray(c.authors) ? c.authors.filter(Boolean).join(' / ') : ''
    };
  }

  function detailActionHtml(c) {
    if (!c || c.isBundle || c.lost) return '';
    const l = linkFromComic(c) || links[c.id];
    if (l && l.url) {
      const tip = `在系统浏览器打开 DLsite 正版商品页：${l.title || l.workno}${l.circle ? '（' + l.circle + '）' : ''}`;
      return `<a class="btn dls-link-btn" href="${escHtml(l.url)}" target="_blank" rel="noopener" title="${escHtml(tip)}">DLsite 正版 ↗</a>`
        + `<button type="button" class="btn" data-dlsitefind="${escHtml(c.id)}" title="重新搜索或更换 DLsite 正版链接">更换</button>`;
    }
    return `<button type="button" class="btn" data-dlsitefind="${escHtml(c.id)}" title="按日文作品名在 DLsite 搜索正版商品页">找正版</button>`;
  }

  /* ---------- 弹窗 ---------- */
  function ensureModal() {
    injectStyle();
    if (modalEl) return modalEl;
    const ov = document.createElement('div');
    ov.className = 'dls-overlay';
    ov.id = 'dlsModalOverlay';
    ov.innerHTML = `<div class="dls-modal" role="dialog" aria-modal="true" aria-label="DLsite 正版链接">
      <div class="dls-head"><div><b>DLsite 正版链接</b><div class="dls-sub">按日文作品名在 DLsite 搜索，人工确认后保存到本机</div></div>
        <button type="button" class="dls-x" data-dlsclose title="关闭" aria-label="关闭">×</button></div>
      <div class="dls-body" id="dlsBody"></div>
    </div>`;
    document.body.appendChild(ov);
    modalEl = ov;
    return ov;
  }

  function setBody(html) {
    const ov = ensureModal();
    const body = ov.querySelector('#dlsBody');
    if (body) body.innerHTML = html;
  }

  function closeModal() {
    if (!modalEl) return;
    modalEl.remove();
    modalEl = null;
    view = null;
  }

  function renderResult(res) {
    const list = Array.isArray(res.candidates) ? res.candidates : [];
    const existing = view && links[view.comicId];
    const rows = list.map((c, i) => {
      const badge = c.score >= 100 ? '<span class="dls-badge">同名</span>'
        : c.score >= 60 ? '<span class="dls-badge alt">接近</span>' : '';
      const meta = [c.circle || '未知社团', c.price, c.workType, c.workno].filter(Boolean).map(escHtml).join(' · ');
      return `<div class="dls-row">
        <div class="dls-info"><div class="dls-title">${escHtml(c.title)}${badge}</div><div class="dls-meta">${meta}</div></div>
        <div class="dls-ops">
          <a class="btn small" href="${escHtml(c.url)}" target="_blank" rel="noopener" title="在系统浏览器打开这个 DLsite 商品页">打开 ↗</a>
          <button type="button" class="btn primary small" data-dlssave="${i}" title="确认这就是这部作品的正版，保存到详情页">使用此链接</button>
        </div></div>`;
    }).join('');
    setBody(`<div class="dls-query">搜索词：<b>${escHtml(res.query || '')}</b></div>
      ${list.length ? `<div class="dls-list">${rows}</div>`
        : '<div class="dls-state">没有搜到匹配的作品。可以点下方「在 DLsite 搜索此名」在浏览器里手动查看，或用更短的标题再试。</div>'}
      <div class="dls-foot">
        ${existing ? `<button type="button" class="btn danger small dls-remove" data-dlsremove="${escHtml(view.comicId)}" title="移除这部作品已保存的 DLsite 链接">移除已保存的链接</button>` : ''}
        ${res.fallbackUrl ? `<a class="btn small" href="${escHtml(res.fallbackUrl)}" target="_blank" rel="noopener">在 DLsite 搜索此名 ↗</a>` : ''}
        <button type="button" class="btn small" data-dlsclose>关闭</button>
      </div>`);
  }

  async function openSearch(comicId, title) {
    if (busy) return;
    busy = true;
    view = { comicId, candidates: [], query: '', fallbackUrl: '' };
    setBody(`<div class="dls-state">正在 DLsite 搜索${title ? '「' + escHtml(title) + '」' : ''}…<br>只查询公开搜索页，不会下载或保存任何内容。</div>`);
    try {
      const res = await apiBase('/api/dlsite-link/search', { method: 'POST', body: { comicId } });
      if (!modalEl || !view || view.comicId !== comicId) return;
      if (!res || res.ok === false) {
        const fb = res && res.fallbackUrl;
        setBody(`<div class="dls-state err">${escHtml((res && res.error) || 'DLsite 搜索失败')}</div>
          <div class="dls-foot">
            ${fb ? `<a class="btn small" href="${escHtml(fb)}" target="_blank" rel="noopener">在 DLsite 搜索此名 ↗</a>` : ''}
            <button type="button" class="btn small" data-dlsclose>关闭</button>
          </div>`);
        return;
      }
      view = {
        comicId,
        candidates: Array.isArray(res.candidates) ? res.candidates : [],
        query: res.query || '',
        fallbackUrl: res.fallbackUrl || ''
      };
      renderResult(res);
    } catch (e) {
      if (view && view.comicId === comicId) {
        setBody(`<div class="dls-state err">DLsite 搜索失败：${escHtml(e.message || '未知错误')}</div>
          <div class="dls-foot"><button type="button" class="btn small" data-dlsclose>关闭</button></div>`);
      }
    } finally {
      busy = false;
    }
  }

  async function saveCandidate(index) {
    if (!view || !view.comicId) return;
    const c = view.candidates[index];
    if (!c) return;
    const btn = modalEl && modalEl.querySelector(`[data-dlssave="${index}"]`);
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
      const r = await apiBase('/api/dlsite-link/save', {
        method: 'POST',
        body: {
          comicId: view.comicId,
          workno: c.workno,
          title: c.title,
          circle: c.circle,
          price: c.price,
          workType: c.workType,
          query: view.query
        }
      });
      if (!r || r.ok === false) throw new Error((r && r.error) || '保存失败');
      links[view.comicId] = r.link || { workno: c.workno, url: c.url, title: c.title, circle: c.circle || '' };
      try {
        if (typeof state !== 'undefined' && state.detail && state.detail.id === view.comicId) state.detail.dlsiteUrl = (r.link && r.link.url) || c.url;
      } catch (_) {}
      closeModal();
      toastMsg('已保存 DLsite 正版链接：' + (r.link.title || r.link.workno));
      if (typeof refreshDetail === 'function') { try { await refreshDetail(); } catch (_) {} }
      else if (typeof render === 'function') { try { await render(); } catch (_) {} }
    } catch (e) {
      toastMsg('保存失败：' + (e.message || '未知错误'));
      if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = '使用此链接'; }
    }
  }

  async function removeLink(comicId) {
    if (!comicId) return;
    try {
      const r = await apiBase('/api/dlsite-link/remove', { method: 'POST', body: { comicId } });
      if (!r || r.ok === false) throw new Error((r && r.error) || '移除失败');
      delete links[comicId];
      try {
        if (typeof state !== 'undefined' && state.detail && state.detail.id === comicId) delete state.detail.dlsiteUrl;
      } catch (_) {}
      closeModal();
      toastMsg('已移除 DLsite 正版链接');
      if (typeof refreshDetail === 'function') { try { await refreshDetail(); } catch (_) {} }
    } catch (e) {
      toastMsg('移除失败：' + (e.message || '未知错误'));
    }
  }

  document.addEventListener('click', ev => {
    const el = ev.target instanceof Element ? ev.target : null;
    if (!el) return;
    const findBtn = el.closest('[data-dlsitefind]');
    if (findBtn) {
      const id = findBtn.dataset.dlsitefind;
      let title = '';
      try {
        if (typeof state !== 'undefined' && state.detail && state.detail.id === id) title = state.detail.title || '';
      } catch (_) {}
      openSearch(id, title);
      return;
    }
    if (el.id === 'dlsModalOverlay' || el.closest('[data-dlsclose]')) {
      closeModal();
      return;
    }
    const saveBtn = el.closest('[data-dlssave]');
    if (saveBtn) {
      saveCandidate(Number(saveBtn.dataset.dlssave));
      return;
    }
    const rmBtn = el.closest('[data-dlsremove]');
    if (rmBtn) removeLink(rmBtn.dataset.dlsremove);
  });

  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && modalEl) closeModal();
  });

  async function init() {
    injectStyle();
    await loadLinks();
    // 插件前端异步加载：若界面已经在详情页，补一次静默重绘，让「DLsite 正版」按钮直接出现。
    try {
      if (typeof state !== 'undefined' && state.view === 'detail' && typeof refreshDetail === 'function') refreshDetail();
    } catch (_) {}
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.IceDayDlsiteLink = { detailActionHtml, loadLinks, openSearch };
})();
