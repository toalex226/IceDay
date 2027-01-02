/* IceDay 前端 · bookmarks.js
 * 书签视图：卡片墙 / 列表两种排布、直达书签页阅读、编辑原因与删除。
 * 从原 duplicates.js 中拆出（原文件混放重复检视库/回收站/书签），加载顺序见 public/index.html。
 */
'use strict';

/** 书签每页容量与书库一致：大窗口 64 条（8 列 × 8 行）、小窗口 32 条（4 列 × 8 行），卡片墙与列表布局相同。 */
function bookmarkCapacity() {
  return pageCapacity();
}
function viewBookmarks() {
  const all = state.bookmarks?.items || [];
  const layout = bookmarkLayout();
  const cap = bookmarkCapacity();
  const items = all.slice((state.page - 1) * cap, state.page * cap);
  const comics = new Set(all.map(x => x.comicId)).size;
  const switcher = `<div class="bm-toolbar">
    <div class="hint" style="margin:0">显示收藏的那一页 · 点图片或「阅读」直达该页 · 书签只记录页码与原因，不改动漫画文件</div>
    <div class="bm-layout-switch" role="group" aria-label="书签排布方式">
      <button class="bm-layout-btn ${layout === 'grid' ? 'active' : ''}" data-bmlayout="grid" title="大封面卡片墙">▦ 卡片</button>
      <button class="bm-layout-btn ${layout === 'list' ? 'active' : ''}" data-bmlayout="list" title="紧凑列表">☰ 列表</button>
    </div></div>`;
  if (!items.length) {
    return `<div class="page-head"><h1>书签</h1><span class="sub">${all.length} 个书签 · ${comics} 部作品</span></div>
      ${switcher}<div class="empty"><span class="big">◫</span>还没有书签<br>阅读时点顶栏「书签」，可为当前页添加书签并写下原因</div>`;
  }
  const cards = items.map(b => {
    const c = b.comic;
    const canRead = !!(c && c.canRead);
    const img = b.pageUrl || c?.coverUrl;
    const cover = img
      ? `<img src="${img}" alt="" loading="lazy">`
      : `<div class="bm-cover-none">${c && !canRead ? '已失联' : '该页无图'}</div>`;
    const fullTitle = c ? c.title : '作品记录已移除';
    const reason = b.reason ? esc(b.reason)
      : '<span class="bm-quote-empty">未填写原因 · 点「写想法」补充</span>';
    const meta = `${esc((b.createdAt || '').slice(0, 10))}${b.updatedAt ? ' · 编辑于 ' + esc(b.updatedAt.slice(0, 10)) : ''}${c ? ' · 共 ' + (c.logicalPageCount || c.pageCount) + ' 页' : ''}`;
    return `<article class="bm-card">
      <div class="bm-cover ${canRead ? 'bm-cover-read' : ''}" data-bmread="${esc(b.id)}" ${canRead ? '' : 'aria-disabled="true"'}>
        ${cover}<span class="bm-page-tag">第 ${(b.logicalPage != null ? b.logicalPage : b.page) + 1} 页</span>
        ${c && !canRead ? '<span class="bm-cover-lost">关联漫画已失联</span>' : ''}
      </div>
      <div class="bm-card-body">
        <div class="bm-card-title ${canRead ? 'bm-title-read' : ''}" data-bmread="${esc(b.id)}" title="${esc(fullTitle)}" ${canRead ? '' : 'aria-disabled="true"'}>${esc(fullTitle)}</div>
        <blockquote class="bm-quote">${reason}</blockquote>
        <div class="bm-card-meta">${meta}</div>
        <div class="bm-card-actions">
          <button class="btn small primary" data-bmread="${esc(b.id)}" ${canRead ? '' : 'disabled'}>阅读</button>
          <button class="btn small" data-bmedit="${esc(b.id)}">写想法</button>
          <button class="btn small danger" data-bmdel="${esc(b.id)}">删除</button>
        </div>
      </div>
    </article>`;
  }).join('');
  const rows = items.map(b => {
    const c = b.comic, canRead = !!(c && c.canRead);
    const listImg = b.pageUrl || c?.coverUrl;
    const thumb = listImg ? `<img src="${listImg}" alt="" loading="lazy">` : `<div class="bm-none">${c && !canRead ? '关联漫画<br>已失联' : '该页无图'}</div>`;
    return `<div class="bm-row"><div class="bm-thumb">${thumb}</div>
      <div class="bm-info"><div class="bm-title">${c ? esc(c.title) : '作品记录已移除'}<span class="bm-page-badge">第 ${(b.logicalPage != null ? b.logicalPage : b.page) + 1} 页</span></div>
        <div class="bm-reason ${b.reason ? '' : 'none'}">${b.reason ? esc(b.reason) : '未填写原因'}</div>
        <div class="bm-meta">${esc((b.createdAt || '').slice(0, 10))}${b.updatedAt ? ' · 编辑于 ' + esc(b.updatedAt.slice(0, 10)) : ''}${c ? ' · 共 ' + (c.logicalPageCount || c.pageCount) + ' 页' : ''}</div>
        ${c && !canRead ? '<div class="bm-lost">关联漫画已失联，可在回收站还原后继续阅读</div>' : ''}</div>
      <button class="btn small primary" data-bmread="${esc(b.id)}" ${canRead ? '' : 'disabled'}>阅读</button>
      <button class="btn small" data-bmedit="${esc(b.id)}">写想法</button>
      <button class="btn small danger" data-bmdel="${esc(b.id)}">删除</button></div>`;
  }).join('');
  const body = `<div class="bm-grid ${layout === 'grid' ? '' : 'bm-grid-hidden'}">${cards}</div>
    <div class="bookmark-list ${layout === 'list' ? '' : 'bm-list-hidden'}">${rows}</div>`;
  return `<div class="page-head"><h1>书签</h1><span class="sub">${all.length} 个书签 · ${comics} 部作品 · 每页最多 ${cap} 条</span></div>
    ${switcher}${body}${pager()}`;
}
/** 当前书签排布：grid（默认）/ list。 */
function bookmarkLayout() {
  return state.boot?.settings?.bookmarkLayout === 'list' ? 'list' : 'grid';
}
function openBookmark(id) {
  const b = (state.bookmarks?.items || []).find(x => x.id === id);
  if (!b) return;
  if (!b.comic || !b.comic.canRead) return toast('关联漫画已失联，无法跳转');
  return openReader(b.comicId, b.page).catch(e => toast(e.message));
}
function editBookmarkReason(id) {
  const b = (state.bookmarks?.items || []).find(x => x.id === id);
  if (!b) return;
  modal('编辑书签原因', `<div class="hint" style="margin:0 0 10px">${esc(b.comic?.title || '作品记录已移除')} · 第 ${(b.logicalPage != null ? b.logicalPage : b.page) + 1} 页</div>
    <div class="bm-form"><label>做书签的原因</label><textarea id="bmEditReason">${esc(b.reason || '')}</textarea></div>`,
    `<span class="spacer"></span><button class="btn small" data-close>取消</button><button class="btn primary small" id="bmEditOk">保存</button>`, true);
  $('#bmEditOk').onclick = async () => {
    try {
      const r = await api('/api/bookmarks', { method: 'POST', body: { id, reason: $('#bmEditReason').value.trim() } });
      closeModal(); refreshBookmarks(r.items); toast('书签原因已更新');
    } catch (e) { toast(e.message); }
  };
}
async function deleteBookmark(id) {
  const yes = await askConfirm('删除书签', '<div style="font-size:13px;color:#666;line-height:1.9">删除后不可恢复，作品与漫画文件不受影响。</div>', '删除书签');
  if (!yes) return;
  try {
    const r = await api('/api/bookmarks?id=' + encodeURIComponent(id), { method: 'DELETE' });
    refreshBookmarks(r.items); toast('书签已删除');
  } catch (e) { toast(e.message); }
}
