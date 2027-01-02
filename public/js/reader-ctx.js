/* IceDay 前端 · reader-ctx.js
 * 阅读器：阅读页右键菜单（设为封面/合集封面/软件背景）。由 reader-ui.js 拆分而来。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 阅读页右键菜单 ---------------- */
let readerCtxMenu = null, readerCtxSwallowClick = false, readerCtxSwallowTimer = 0;
function closeReaderCtxMenu() {
  if (!readerCtxMenu) return;
  readerCtxMenu.remove();
  readerCtxMenu = null;
}
/** 阅读器里的页地址带 read=1（降采样）；当作背景时用去掉该参数的原图地址。 */
function readerOriginalPageUrl(u) {
  try {
    const url = new URL(u, location.origin);
    url.searchParams.delete('read');
    return url.pathname + url.search;
  } catch (_) { return String(u || '').split('?')[0]; }
}
function openReaderCtxMenu(pageIndex, x, y) {
  if (!reader) return;
  const n = reader.comic.pageUrls.length;
  if (!(Number.isInteger(pageIndex) && pageIndex >= 0 && pageIndex < n)) return;
  closeReaderCtxMenu();
  closeMenus();
  const m = document.createElement('div');
  m.className = 'reader-ctx-menu';
  const bundleId = reader.comic.bundleInfo?.id || '';
  // 回收站里的作品只读：不提供要写回作品/设置项的「设为封面/背景」，只留定位与书签。
  const readonly = !!reader.comic.inRecycle;
  m.innerHTML = `<div class="reader-ctx-head">第 ${pageIndex + 1} 页 / 共 ${n} 页</div>
    ${readonly ? '' : `<button type="button" data-rctx="bg-content">设为内容页背景</button>
    <button type="button" data-rctx="bg-nav">设为导航栏背景</button>
    <button type="button" data-rctx="cover">设为作品封面</button>
    ${bundleId ? '<button type="button" data-rctx="bundle-cover">设为合集封面</button>' : ''}`}
    <div class="reader-ctx-sep"></div>
    <button type="button" data-rctx="reveal">打开该页本地路径</button>
    <button type="button" data-rctx="bookmark">收藏书签</button>`;
  document.body.appendChild(m);
  readerCtxMenu = m;
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
  m.addEventListener('pointerdown', e => e.stopPropagation());
  m.addEventListener('click', e => {
    const btn = e.target.closest('[data-rctx]');
    if (!btn) return;
    e.preventDefault(); e.stopPropagation();
    const act = btn.dataset.rctx;
    closeReaderCtxMenu();
    readerCtxAction(act, pageIndex);
  });
}
async function readerCtxAction(act, pageIndex) {
  if (!reader) return;
  if (act === 'bookmark') return openBookmarkModal(pageIndex);
  if (act === 'cover') return readerSetCover(pageIndex);
  if (act === 'bundle-cover') return readerSetBundleCover(pageIndex);
  if (act === 'reveal') {
    const id = reader.comic.id;
    try {
      const r = await api('/api/comics/reveal-page', { method: 'POST', body: { id, page: window.IceDaySlices.anchorOf(reader.comic, pageIndex) } });
      const name = r?.path ? String(r.path).split(/[\\/]/).pop() : '';
      toast('已在文件管理器中定位到该页' + (name ? '：' + name : ''));
    } catch (e) { toast(e.message || '打开该页本地路径失败'); }
    return;
  }
  if (act === 'bg-content' || act === 'bg-nav') await readerGuidePageBg(act === 'bg-nav' ? 'nav' : 'content', pageIndex);
}
/** 右键「设为作品封面」：调用现有封面接口把这一页设为封面，阅读器保持打开。 */
let readerCoverBusy = false;
async function readerSetCover(pageIndex) {
  if (!reader || readerCoverBusy) return;
  const id = reader.comic.id;
  readerCoverBusy = true;
  try {
    const r = await api('/api/comics/' + encodeURIComponent(id) + '/cover', { method: 'POST', body: { page: window.IceDaySlices.anchorOf(reader.comic, pageIndex) } });
    // 旧后端不认识 page：只会回 rotate/mirror/width 而没有 comic，不能假成功。
    if (!r || !r.comic) throw new Error('需要重启客户端后生效');
    if (r.unchanged) { toast('这一页已经是作品封面'); return; }
    readerApplyCoverChange(id, r.comic);
    toast('已设为作品封面');
  } catch (e) {
    toast('设置封面失败：' + (e.message || '未知错误'));
  } finally { readerCoverBusy = false; }
}
/** 封面更新后同步当前视图里这部作品的封面地址（列表/首页卡片可能还挂着旧图）。 */
function readerApplyCoverChange(id, comic) {
  const patch = { coverUrl: comic.coverUrl || '', coverFullUrl: comic.coverFullUrl || '' };
  if (!patch.coverUrl) return;
  for (const c of state.comics || []) if (c.id === id) Object.assign(c, patch);
  if (state.detail && state.detail.id === id) Object.assign(state.detail, patch);
  for (const card of document.querySelectorAll('.card[data-card-id]')) {
    if (card.dataset.cardId !== id) continue;
    const img = card.querySelector('.card-cover img');
    if (!img) continue;
    if (patch.coverFullUrl) img.dataset.full = patch.coverFullUrl; else delete img.dataset.full;
    if (img.dataset.src) img.dataset.src = patch.coverUrl;
    else img.src = patch.coverUrl;
  }
}
/** 右键「设为合集封面」：把当前分册的这一页固定为所属合集封面（堆叠首图），分册自身封面不动。 */
let readerBundleCoverBusy = false;
async function readerSetBundleCover(pageIndex) {
  if (!reader || readerBundleCoverBusy) return;
  const c = reader.comic, bundleId = c.bundleInfo?.id;
  if (!bundleId) return;
  readerBundleCoverBusy = true;
  try {
    const r = await api('/api/comics/' + encodeURIComponent(bundleId) + '/cover',
      { method: 'POST', body: { page: window.IceDaySlices.anchorOf(reader.comic, pageIndex), memberId: c.id } });
    if (!r || !r.comic) throw new Error('需要重启客户端后生效');
    if (r.unchanged) { toast('这一页已经是合集封面'); return; }
    readerApplyBundleCoverChange(bundleId, r.comic);
    toast('已设为合集封面');
  } catch (e) {
    toast('设置合集封面失败：' + (e.message || '未知错误'));
  } finally { readerBundleCoverBusy = false; }
}
/** 合集封面更新后同步当前视图里的合集记录与堆叠首图（分册详情不在此列，退出后回合集重新取数）。 */
function readerApplyBundleCoverChange(bundleId, b) {
  const covers = Array.isArray(b.bundleCovers) ? b.bundleCovers.slice() : [];
  const patch = { coverUrl: b.coverUrl || '', coverFullUrl: b.coverFullUrl || '', bundleCovers: covers };
  for (const c of state.comics || []) if (c.id === bundleId) Object.assign(c, patch);
  if (state.detail && state.detail.id === bundleId) {
    // 详情堆叠的原图列表来自详情接口，退出阅读器后的详情刷新会重新补齐；这里先清掉旧原图避免显示旧封面。
    Object.assign(state.detail, patch, { bundleFullCovers: [] });
    for (const stack of document.querySelectorAll('.detail-stack')) {
      const imgs = stack.querySelectorAll('img.bundle-sheet');
      covers.forEach((url, i) => { const img = imgs[i]; if (img && url) img.src = url; });
    }
  }
  for (const card of document.querySelectorAll('.card[data-card-id]')) {
    if (card.dataset.cardId !== bundleId) continue;
    const imgs = card.querySelectorAll('.bundle-stack img.bundle-sheet');
    covers.forEach((url, i) => {
      const img = imgs[i];
      if (!img || !url) return;
      if (img.dataset.src) img.dataset.src = url;
      else img.src = url;
    });
  }
}
/** 右键「设为内容页 / 导航栏背景」只做引导：记住这一页 → 退出阅读器 → 进入设置「软件背景」→ 交给背景模块处理。 */
async function readerGuidePageBg(area, pageIndex) {
  if (!reader) return;
  const c = reader.comic, raw = c.pageUrls[pageIndex];
  if (!raw) return toast('这一页的信息还没准备好');
  const info = {
    comicId: c.id, pageIndex,
    url: readerOriginalPageUrl(raw),
    previewUrl: raw,
    name: `${c.title || '漫画'}-第${pageIndex + 1}页.jpg`
  };
  closeReaderCtxMenu();
  // 从比对预览 / 推荐阅读进入的阅读器退出后会弹回原弹窗；这里要去背景设置，顺手清掉返回标记。
  window.IceDayDuplicates?.clearReaderReturn?.();
  closeReader();
  const ok = await gotoSettingsCard('setAppBg', 'personal');
  if (!ok) return toast('没能打开背景设置，请从「设置 → 个性化设置 → 软件背景」手动设置');
  openBgFromPage(area, info);
}
/** 右键坐标落在哪一页。分页模式的透明翻页热区（.reader-hit）盖在页图上面，e.target 往往是热区而不是 img，
 *  所以按坐标做命中测试（elementsFromPoint 会返回图层的所有元素，能穿透热区），再按图片可视矩形兜底。 */
function readerPageAtPoint(x, y) {
  const st = $('#rStage');
  if (!st) return -1;
  const pick = el => {
    if (!(el instanceof Element) || !st.contains(el)) return null;
    const img = el.matches('img[data-page]') ? el : el.closest('img[data-page]');
    if (!img || !st.contains(img)) return null;
    const idx = Number(img.dataset.page);
    return Number.isInteger(idx) && idx >= 0 ? idx : null;
  };
  if (typeof document.elementsFromPoint === 'function') {
    for (const el of document.elementsFromPoint(x, y)) {
      const i = pick(el);
      if (i !== null) return i;
    }
  }
  // 兜底：缩放/裁剪后命中测试拿不到图时，按实际显示矩形判断（后画的页在上层，先查）
  const imgs = st.querySelectorAll('img[data-page]');
  for (let k = imgs.length - 1; k >= 0; k--) {
    const r = imgs[k].getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
      const idx = Number(imgs[k].dataset.page);
      if (Number.isInteger(idx) && idx >= 0) return idx;
    }
  }
  return -1;
}
document.addEventListener('contextmenu', e => {
  if (!reader || !$('#overlay').hidden) return;
  // 右键落在自定义菜单上：只压掉系统菜单，不重新弹一层
  if (e.target instanceof Element && e.target.closest('.reader-ctx-menu')) { e.preventDefault(); return; }
  // 工具栏/进度条/页脚等不在舞台内，不弹页菜单
  if (!(e.target instanceof Element) || !e.target.closest('#rStage')) return;
  const pageIndex = readerPageAtPoint(e.clientX, e.clientY);
  if (pageIndex < 0) return;
  e.preventDefault();
  openReaderCtxMenu(pageIndex, e.clientX, e.clientY);
});
// 点菜单外部 / 滚轮 / 翻页键收起菜单；不监听全局 scroll——底层推荐轮播与懒加载的程序化滚动会误关菜单。
document.addEventListener('pointerdown', e => {
  if (!readerCtxMenu) return;
  if (e.target instanceof Element && e.target.closest('.reader-ctx-menu')) return;
  closeReaderCtxMenu();
  readerCtxSwallowClick = true;
  clearTimeout(readerCtxSwallowTimer);
  readerCtxSwallowTimer = setTimeout(() => { readerCtxSwallowClick = false; }, 300);
}, true);
document.addEventListener('click', e => {
  if (!readerCtxSwallowClick) return;
  readerCtxSwallowClick = false; clearTimeout(readerCtxSwallowTimer);
  e.stopPropagation(); e.preventDefault();
}, true);
document.addEventListener('wheel', () => closeReaderCtxMenu(), { capture: true, passive: true });
// 翻页/滚动键只收起菜单、不拦截按键（翻页与滚动由原键盘逻辑照旧处理）。
const READER_CTX_CLOSE_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', ' ', 'Home', 'End']);
document.addEventListener('keydown', e => {
  if (!readerCtxMenu) return;
  if (e.key === 'Escape') {
    e.preventDefault(); e.stopPropagation();
    closeReaderCtxMenu();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (READER_CTX_CLOSE_KEYS.has(e.key)) closeReaderCtxMenu();
}, true);

