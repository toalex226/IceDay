/* IceDay 前端 · reader-slices.js
 * 阅读器逻辑页分组：把后端 pageGroups（被竖向切成「高块 + 余条」的物理页）在显示层合并成逻辑页。
 * 只做视图层：不改磁盘图片、不改落盘数据；同组切片竖向无缝叠放成一个整体，跨页仍保留间距。
 * 经 window.IceDaySlices 暴露，避免增加跨文件全局函数调用计数。
 */
'use strict';

(function () {
  const READ_PARAM = 'read=1';

  function withRead(url) {
    const u = String(url || '');
    if (!u) return u;
    return u + (u.includes('?') ? '&' : '?') + READ_PARAM;
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  /** 校验后端 pageGroups 是否从 0 起连续覆盖（防止旧/坏数据把页面吞掉）。 */
  function rawGroups(comic) {
    const gs = comic && comic.pageGroups;
    if (!Array.isArray(gs) || !gs.length) return null;
    let at = 0;
    for (const g of gs) {
      if (!g || !Number.isInteger(g.s) || !Number.isInteger(g.n) || g.n < 1 || g.s !== at) return null;
      at += g.n;
    }
    return gs;
  }
  function logicalCount(comic) {
    if (!comic) return 0;
    return (comic.pageSlices && comic.pageSlices.length) || (comic.pageUrls && comic.pageUrls.length) || 0;
  }
  function slicesOf(comic, k) {
    if (comic && comic.pageSlices && comic.pageSlices[k]) return comic.pageSlices[k];
    const u = comic && comic.pageUrls && comic.pageUrls[k];
    return u ? [u] : [];
  }
  function ratioOf(comic, k) {
    const d = comic && comic.pageGroupDims && comic.pageGroupDims[k];
    return d && d.w > 0 && d.h > 0 ? (d.h / d.w).toFixed(6) : '';
  }

  /** 把详情返回的物理 pageUrls 按 pageGroups 压成逻辑页；未分组时与原逻辑一致（仅补 read=1）。 */
  function apply(comic) {
    const phys = Array.isArray(comic.pageUrls) ? comic.pageUrls.slice() : [];
    const gs = rawGroups(comic);
    const ok = gs && gs.length && gs[gs.length - 1].s + gs[gs.length - 1].n === phys.length;
    if (!ok) {
      comic.pageUrls = phys.map(withRead);
      comic.pageSlices = null;
      comic.pageGroupDims = null;
      return comic;
    }
    const slices = gs.map(g => phys.slice(g.s, g.s + g.n).map(withRead));
    comic.pageSlices = slices;
    comic.pageUrls = slices.map(s => s[0]);
    comic.pageGroupDims = gs.map(g => ({ w: g.w, h: g.h }));
    return comic;
  }

  /** 物理页下标（进度/书签/章节起点）→ 逻辑页下标；旧进度落在组内任意位置都回到该组。 */
  function physicalToLogical(comic, physical) {
    const p = Math.max(0, Number(physical) || 0);
    const gs = rawGroups(comic);
    if (!gs) return p;
    for (let i = 0; i < gs.length; i++) if (p < gs[i].s + gs[i].n) return i;
    return gs.length - 1;
  }
  /** 逻辑页下标 → 组内首片物理页下标（进度/书签/封面等后端接口仍以物理页落盘）。 */
  function anchorOf(comic, logical) {
    const l = Math.max(0, Number(logical) || 0);
    const gs = rawGroups(comic);
    if (!gs) return l;
    const g = gs[Math.min(gs.length - 1, l)];
    return g ? g.s : l;
  }

  function rowPageHtml(comic, k) {
    const urls = slicesOf(comic, k);
    if (!urls.length) return '';
    if (urls.length === 1) return `<img src="${escapeHtml(urls[0])}" alt="" data-page="${k}">`;
    const ar = ratioOf(comic, k);
    return `<div class="rp-slice" data-page="${k}"${ar ? ` style="--ar:${ar}"` : ''}>${urls.map(u => `<img src="${escapeHtml(u)}" alt="" data-page="${k}" data-slice="1">`).join('')}</div>`;
  }
  function rowPagesHtml(comic, order) {
    return order.map(k => rowPageHtml(comic, k)).join('');
  }
  function decodeImg(im) {
    if (im.decode) return im.decode().catch(() => {});
    return new Promise(res => { im.onload = res; im.onerror = res; });
  }
  /** 单页/双页预构建节点：切片页包一层 .rp-slice，等所有切片 decode 完再挂进舞台。 */
  function buildRowNodes(comic, order) {
    const imgs = [];
    const nodes = order.map(k => {
      const urls = slicesOf(comic, k);
      if (urls.length <= 1) {
        const im = document.createElement('img');
        im.alt = ''; im.dataset.page = String(k); im.src = urls[0] || '';
        imgs.push(im);
        return im;
      }
      const box = document.createElement('div');
      box.className = 'rp-slice';
      box.dataset.page = String(k);
      const ar = ratioOf(comic, k);
      if (ar) box.style.setProperty('--ar', ar);
      for (const u of urls) {
        const im = document.createElement('img');
        im.alt = ''; im.dataset.page = String(k); im.dataset.slice = '1'; im.src = u;
        box.appendChild(im); imgs.push(im);
      }
      return box;
    });
    return { nodes, ready: Promise.all(imgs.map(decodeImg)) };
  }
  function sameRowPages(box, order) {
    const cur = [...box.children].map(el => el.dataset.page);
    return cur.length === order.length && cur.every((v, i) => v === String(order[i]));
  }
  /* 有界 LRU 预解码缓存：提前拉取并调用 img.decode() 把位图送入 GPU 缓存，翻页瞬间零闪烁；上限 16 张防长漫内存膨胀。 */
  const PRELOAD_MAX = 16;
  const preloadCache = new Map();
  function warmUrl(u) {
    if (!u) return;
    if (preloadCache.has(u)) {
      const hit = preloadCache.get(u); preloadCache.delete(u); preloadCache.set(u, hit); return;
    }
    const im = new Image();
    im.decoding = 'async';
    im.src = u;
    if (im.decode) im.decode().catch(() => {});
    preloadCache.set(u, im);
    if (preloadCache.size > PRELOAD_MAX) preloadCache.delete(preloadCache.keys().next().value);
  }
  function clearPreload() { preloadCache.clear(); }
  function preloadNeighbors(comic, index, step) {
    const n = logicalCount(comic);
    const load = k => { for (const u of slicesOf(comic, k)) warmUrl(u); };
    // 立即预解码相邻前后各 1 屏（最高优先级，不抢当前页带宽）
    for (let k = index + step; k < Math.min(n, index + step * 2); k++) load(k);
    for (let k = Math.max(0, index - step); k < index; k++) load(k);
    // 真实浏览器/桌面端：下一帧再静默预解码后续 2 屏（最多 +6 页），连翻零延迟
    if (typeof requestAnimationFrame === 'function') {
      const fwdStart = index + step * 2, fwdEnd = Math.min(n, index + Math.min(6, step * 4));
      if (fwdStart < fwdEnd) requestAnimationFrame(() => { for (let k = fwdStart; k < fwdEnd; k++) load(k); });
    }
  }
  /** 向下阅读长卷：每个逻辑页一个 .rgroup；切片页合在同一个 .rpage 内（组内 0 间距，跨组仍靠容器 gap）。 */
  function scrollGroupsHtml(comic, currentGroup) {
    const n = logicalCount(comic);
    const out = [];
    const cur = Number(currentGroup) || 0;
    for (let g = 0; g < n; g++) {
      const urls = slicesOf(comic, g);
      if (!urls.length) continue;
      const eager = Math.abs(g - cur) <= 1 ? 'eager' : 'lazy';
      if (urls.length === 1) {
        out.push(`<div class="rgroup" data-group="${g}"><div class="rpage"><img src="${escapeHtml(urls[0])}" alt="" data-page="${g}" loading="${eager}" decoding="async"></div></div>`);
        continue;
      }
      const ar = ratioOf(comic, g);
      const imgs = urls.map(u => `<img src="${escapeHtml(u)}" alt="" data-page="${g}" data-slice="1" loading="${eager}" decoding="async">`).join('');
      out.push(`<div class="rgroup" data-group="${g}"><div class="rpage sliced loaded"${ar ? ` style="--ar:${ar}"` : ''}>${imgs}</div></div>`);
    }
    return out.join('');
  }

  window.IceDaySlices = { apply, physicalToLogical, anchorOf, logicalCount, rowPagesHtml, buildRowNodes, sameRowPages, preloadNeighbors, clearPreload, scrollGroupsHtml };
})();
