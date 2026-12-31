/* IceDay 前端 · profile-edit-ui.js
 * 个人中心：编辑态三套交互（A/B/C 书评与 1/2/3 展柜）HTML 构建。由 profile.js 拆分而来。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 编辑态界面构建（只出 HTML；状态与事件在 setupProfileEdit） ---------------- */
/** 编辑态书评候选行（方案 A/B 共用）。act 为 data-pe 动作名，badge 为右侧提示文字。 */
function profileReviewRowHtml(r, act, id, badge, cls = '') {
  const title = r.comic?.title || '未知作品';
  const cover = r.comic?.coverUrl ? `<img data-src="${esc(r.comic.coverUrl)}" alt="">` : '<i>无封面</i>';
  const date = r.updatedAt ? '编辑 ' + esc(String(r.updatedAt).slice(0, 10)) : esc(String(r.createdAt || '').slice(0, 10));
  const excerpt = esc(String(r.text || '').trim() || '（未填写书评正文）');
  return `<button type="button" class="pe-row${cls ? ' ' + cls : ''}" data-pe="${act}" data-id="${esc(id)}" title="${esc(title)}">
    <span class="pe-row-cover">${cover}</span>
    <span class="pe-row-txt"><b>${esc(title)}</b><em>${excerpt}</em></span>
    <span class="pe-row-date">${date}</span>
    <span class="pe-row-tag">${esc(badge)}</span>
  </button>`;
}
/** 书评是否命中搜索词（标题 + 书评正文，忽略大小写）。 */
function profileReviewMatch(r, q) {
  const kw = String(q || '').trim().toLowerCase();
  if (!kw) return true;
  return ((r.comic?.title || '') + ' ' + (r.text || '')).toLowerCase().indexOf(kw) >= 0;
}
/** 「我的书评」标题条右侧工具：A 计数+最新在前+恢复默认；B 计数+最新在前；C 计数+管理展示书评。 */
function profileReviewToolsHtml(ed, reviews) {
  const style = profileReviewStyle();
  const n = profileEditShownReviews(ed, reviews).length;
  const count = `<span class="pe-count" id="prHeadCount">展示中 <b>${n}</b> / ${PROFILE_REVIEW_SHOW_MAX}</span>`;
  if (style === 'a') return `${count}<span class="pe-pill">最新在前</span><button type="button" class="btn small showcase-edit" data-pe="pr-reset">恢复默认</button>`;
  if (style === 'b') return `${count}<span class="pe-pill">最新在前</span>`;
  return `${count}<button type="button" class="btn small showcase-edit" data-pe="pr-drawer-open">管理展示书评</button>`;
}
/** 方案 B 底部抽屉列表（全部书评，最新在前，可搜索；已展示的带「✓ 展示中」）。 */
function profileReviewSheetListHtml(ed, reviews) {
  const shownIds = profileEditShownReviews(ed, reviews).map(r => String(r.id));
  const full = shownIds.length >= PROFILE_REVIEW_SHOW_MAX;
  const list = reviews.filter(r => profileReviewMatch(r, ed.reviewQ));
  if (!list.length) return '<div class="pe-empty">没有匹配的书评，换个关键词试试</div>';
  return list.map(r => {
    const id = String(r.id), on = shownIds.includes(id);
    return profileReviewRowHtml(r, 'pr-toggle', id, on ? '✓ 展示中' : (full ? '已满' : '＋ 添加'), on ? 'on' : (full ? 'dis' : ''));
  }).join('');
}
/** 方案 C 抽屉下半部分候选（未展示且命中搜索；满额时「＋」禁用）。 */
function profileReviewDrawerCandHtml(ed, reviews) {
  const shown = profileEditShownReviews(ed, reviews);
  const shownIds = shown.map(r => String(r.id));
  const rest = reviews.filter(r => !shownIds.includes(String(r.id)));
  const list = rest.filter(r => profileReviewMatch(r, ed.reviewQ));
  if (!list.length) return `<div class="pe-empty">${rest.length ? '没有匹配的书评' : '全部书评都在展示中了'}</div>`;
  const full = shown.length >= PROFILE_REVIEW_SHOW_MAX;
  return list.map(r => `<div class="pe-drow">
    <span class="pe-dname" title="${esc(r.comic?.title || '未知作品')}"><b>${esc(r.comic?.title || '未知作品')}</b><em>${esc(String(r.text || '').trim().slice(0, 42) || '（未填写书评正文）')}</em></span>
    <button type="button" class="pe-dicon" data-pe="pr-add" data-id="${esc(String(r.id))}" title="加入展示"${full ? ' disabled' : ''}>＋</button>
  </div>`).join('');
}
/** 「我的书评」编辑区（#reviewsBody 内容），按风格分流 A/B/C。 */
function profileReviewBodyHtml(ed, reviews) {
  const style = profileReviewStyle();
  if (!reviews.length) return '<div class="profile-empty">还没有写过书评</div>';
  const shown = profileEditShownReviews(ed, reviews);
  const shownIds = shown.map(r => String(r.id));
  const full = shown.length >= PROFILE_REVIEW_SHOW_MAX;
  if (style === 'a') {
    const rest = reviews.filter(r => !shownIds.includes(String(r.id)));
    const cards = shown.length
      ? `<div class="pe-review-grid">${shown.map((r, i) => profileReviewCardHtml(r, i, `<button type="button" class="pe-corner on" data-pe="pr-rm" data-id="${esc(String(r.id))}" title="点击取消展示">✓ 展示中</button>`, true)).join('')}</div>`
      : '<div class="profile-empty">未选择展示的书评，从下方添加</div>';
    const rows = rest.length
      ? rest.map(r => profileReviewRowHtml(r, full ? 'pr-add-full' : 'pr-add', String(r.id), full ? '已满' : '＋ 展示', full ? 'dis' : '')).join('')
      : '<div class="pe-empty pe-empty-pad">全部书评都在展示中了</div>';
    return `<div class="pe-hint">直接编辑：点卡片右上角「✓ 展示中」取消展示；在下方按最新排序的列表里点「＋ 展示」加回。</div>${cards}
      <div class="pe-subhead"><b>添加展示书评</b><span>未展示 ${rest.length} 条 · 最新在前</span></div>
      <div class="pe-rows">${rows}</div>`;
  }
  if (style === 'b') {
    const restCount = reviews.length - shown.length;
    const cards = shown.length
      ? `<div class="pe-review-grid">${shown.map((r, i) => profileReviewCardHtml(r, i, `<button type="button" class="pe-corner x" data-pe="pr-rm" data-id="${esc(String(r.id))}" title="取消展示">×</button>`, true)).join('')}</div>`
      : '<div class="empty" style="padding:22px">未选择展示的书评，点下方「添加书评」</div>';
    return `<div class="pe-hint">展示区保持干净：右上角「×」取消展示；要添加就打开下方抽屉，里面最新在前、可搜索。</div>${cards}
      <div class="pe-addline"><button type="button" class="pe-dashed" data-pe="pr-sheet-open">＋ 添加书评（还有 ${restCount} 条未展示）</button></div>`;
  }
  const list = shown.length ? reviewListHtml(shown, true) : '<div class="empty" style="padding:22px">未选择展示的书评，点右上角「管理展示书评」</div>';
  return `<div class="pe-hint">展示区保持原样；点右上角「管理展示书评」打开右侧抽屉：上半调顺序，下半按最新排在前面挑选（可搜索）。</div>${list}`;
}
/** 「我的书评」浮层（#prOverlayHost 内容）：方案 B 底部添加抽屉 / 方案 C 侧滑双栏管理抽屉。 */
function profileReviewOverlayHtml(ed, reviews) {
  const style = profileReviewStyle();
  if (!reviews.length) return '';
  const shown = profileEditShownReviews(ed, reviews);
  if (style === 'b' && ed.reviewSheet) {
    return `<div class="pe-layer">
      <div class="pe-mask" data-pe="pr-sheet-close"></div>
      <div class="pe-sheet" role="dialog" aria-label="添加展示书评">
        <div class="pe-sheet-head"><b>添加展示书评</b><span id="prSheetSub">${shown.length} / ${PROFILE_REVIEW_SHOW_MAX} · 最新在前</span><button type="button" class="pe-link" data-pe="pr-sheet-close">完成</button></div>
        <input type="search" class="pe-search pe-sheet-search" id="prSheetSearch" placeholder="搜索标题或书评内容" value="${esc(ed.reviewQ || '')}" autocomplete="off">
        <div class="pe-sheet-list" id="prSheetList">${profileReviewSheetListHtml(ed, reviews)}</div>
        <div class="pe-sheet-foot"><span>最多展示 ${PROFILE_REVIEW_SHOW_MAX} 条；点已展示的可取消</span><span>点击遮罩也可关闭</span></div>
      </div>
    </div>`;
  }
  if (style === 'c' && ed.reviewDrawer) {
    const rows = shown.length ? shown.map((r, i) => {
      const id = String(r.id);
      const cover = r.comic?.coverUrl ? `<img data-src="${esc(r.comic.coverUrl)}" alt="">` : '<i></i>';
      const date = r.updatedAt ? '编辑 ' + esc(String(r.updatedAt).slice(0, 10)) : esc(String(r.createdAt || '').slice(0, 10));
      return `<div class="pe-drow">
        <span class="pe-dix">${i + 1}</span>
        <span class="pe-dthumb">${cover}</span>
        <span class="pe-dname" title="${esc(r.comic?.title || '未知作品')}"><b>${esc(r.comic?.title || '未知作品')}</b><em>${date}</em></span>
        <button type="button" class="pe-dicon" data-pe="pr-up" data-id="${esc(id)}"${i === 0 ? ' disabled' : ''} title="上移">↑</button>
        <button type="button" class="pe-dicon" data-pe="pr-down" data-id="${esc(id)}"${i === shown.length - 1 ? ' disabled' : ''} title="下移">↓</button>
        <button type="button" class="pe-dicon del" data-pe="pr-rm" data-id="${esc(id)}" title="不再展示">×</button>
      </div>`;
    }).join('') : '<div class="pe-empty">还没有展示书评</div>';
    return `<div class="pe-layer">
      <div class="pe-mask" data-pe="pr-drawer-close"></div>
      <aside class="pe-drawer" role="dialog" aria-label="展示书评">
        <div class="pe-drawer-head"><b>展示书评</b><span id="prDrawerSub">${shown.length} / ${PROFILE_REVIEW_SHOW_MAX} · 顺序即展示顺序</span><button type="button" class="pe-link" data-pe="pr-drawer-close">完成</button></div>
        <div class="pe-drawer-body">
          <div class="pe-dsec"><b>展示顺序</b><span>↑ ↓ 调整顺序，× 移除</span></div>
          <div class="pe-drows">${rows}</div>
          <div class="pe-dsec"><b>添加书评</b><span>${reviews.length - shown.length} 条未展示 · 最新在前</span></div>
          <input type="search" class="pe-search" id="prDrawerSearch" placeholder="搜索标题或书评内容" value="${esc(ed.reviewQ || '')}" autocomplete="off">
          <div class="pe-drows" id="prDrawerCand">${profileReviewDrawerCandHtml(ed, reviews)}</div>
          <div class="pe-actions"><button type="button" class="btn small" data-pe="pr-reset">恢复默认（最新 ${PROFILE_REVIEW_SHOW_MAX} 条）</button></div>
        </div>
      </aside>
    </div>`;
  }
  return '';
}

/** 编辑态作品卡（精选 8 / 收藏 12 的展柜格）：默认带「×」移除 + hover 出现的 ‹ › 调序；
 *  opts.noNav 只留「×」（方案 3 候选墙上方展柜）；opts.openDrawer 整卡点击打开侧滑管理面板（方案 2）。 */
function profileWorkCardHtml(c, kind, i, total, opts = {}) {
  const id = String(c.id);
  const title = c.title || '未知作品';
  const cover = c.coverUrl ? `<img data-src="${esc(c.coverUrl)}" alt="">` : '<i>无封面</i>';
  if (opts.openDrawer) {
    return `<button type="button" class="pe-card pe-card-btn" data-pe="pe-drawer-open" data-kind="${kind}" title="在展示管理面板里调整：${esc(title)}">
      <span class="pe-cover">${cover}</span><b>${esc(title)}</b></button>`;
  }
  const nav = opts.noNav ? '' : `<div class="pe-nav"><button type="button" data-pe="pe-mv" data-kind="${kind}" data-id="${esc(id)}" data-dir="-1"${i <= 0 ? ' disabled' : ''} title="前移">‹</button><button type="button" data-pe="pe-mv" data-kind="${kind}" data-id="${esc(id)}" data-dir="1"${i >= total - 1 ? ' disabled' : ''} title="后移">›</button></div>`;
  return `<div class="pe-card">
    <div class="pe-cover-wrap"><span class="pe-cover">${cover}</span>
      <button type="button" class="pe-x" data-pe="pe-rm" data-kind="${kind}" data-id="${esc(id)}" title="移除">×</button>${nav}</div>
    <b title="${esc(title)}">${esc(title)}</b>
  </div>`;
}
/** 编辑态候选网格（底部抽屉 / 侧滑面板 / 候选墙共用）：已选右上角显示展柜顺序数字，未选显示「＋」。
 *  list 为 null 时表示正在加载。 */
function profileCandGridHtml(kind, list, shownIds) {
  if (list === null) return '<div class="pe-empty">加载中…</div>';
  if (!list.length) return '<div class="pe-empty">没有匹配的作品</div>';
  return list.map(c => {
    const id = String(c.id), idx = shownIds.indexOf(id), on = idx >= 0;
    const title = c.title || '未知作品';
    const cover = c.coverUrl ? `<img data-src="${esc(c.coverUrl)}" alt="">` : '<i>无封面</i>';
    return `<button type="button" class="pe-cand${on ? ' on' : ''}" data-pe="pe-toggle" data-kind="${kind}" data-id="${esc(id)}" title="${esc(title)}">
      <span class="pe-cand-cover">${cover}${on ? `<span class="pe-cand-badge">${idx + 1}</span>` : '<span class="pe-cand-add">＋</span>'}</span>
      <b>${esc(title)}</b></button>`;
  }).join('');
}
/** 精选候选来源切换（最近添加 / 我的收藏 / 页数最多），scope=sheet|drawer|wall。 */
function profileSrcSegHtml(scope, src) {
  const items = [['added', '最近添加'], ['fav', '我的收藏'], ['pages', '页数最多']];
  return `<div class="pe-seg">${items.map(([v, label]) => `<button type="button" class="${src === v ? 'on' : ''}" data-pe="pe-src" data-scope="${scope}" data-src="${v}">${label}</button>`).join('')}</div>`;
}
/** 精选 / 我的收藏标题条右侧工具（编辑态）：计数 + 各风格入口按钮。 */
function profileShowcaseToolsHtml(kind, ed, favorites) {
  const style = profileShowcaseStyle();
  if (kind === 'feat') {
    const n = ed.featured.length;
    const count = `<span class="pe-count" id="featHeadCount">展示中 <b>${n}</b> / 8</span>`;
    if (style === '2') return `${count}<button type="button" class="btn small showcase-edit" data-pe="pe-drawer-open" data-kind="feat">管理</button>`;
    return count;
  }
  const n = profileEditShownFavorites(ed, favorites).length;
  const count = `<span class="pe-count" id="favHeadCount">展示中 <b>${n}</b> / ${PROFILE_FAV_SHOW_MAX}</span>`;
  if (style === '1') return `${count}<button type="button" class="btn small showcase-edit" data-pe="pe-reset" data-kind="fav">恢复默认</button>`;
  if (style === '2') return `${count}<button type="button" class="btn small showcase-edit" data-pe="pe-drawer-open" data-kind="fav">管理</button>`;
  return count;
}
/** 精选展柜编辑区（#featuredBody 内容），按风格分流 1/2/3。 */
function profileFeaturedBodyHtml(ed) {
  const style = profileShowcaseStyle();
  const list = ed.featured, n = list.length;
  if (style === '3') {
    if (!n) return '<div class="pe-hint pe-hint-empty">还没有精选作品，在下面的候选墙里点封面加入。</div>';
    return `<div class="pe-fgrid" style="--fp-cols:${profileFeaturedGridCols(n)}">${list.map((c, i) => profileWorkCardHtml(c, 'feat', i, n, { noNav: true })).join('')}</div>`;
  }
  if (style === '2') {
    const hint = '<div class="pe-hint">展柜保持干净，增删与排序都在右侧「展示管理」面板里；点任意封面也能直接打开对应面板。</div>';
    if (!n) return hint + '<div class="pe-hint pe-hint-empty">还没有精选作品</div>';
    return hint + `<div class="pe-fgrid" style="--fp-cols:${profileFeaturedGridCols(n)}">${list.map(c => profileWorkCardHtml(c, 'feat', 0, n, { openDrawer: true })).join('')}</div>`;
  }
  const hint = '<div class="pe-hint">直接点封面右上角「×」移除，鼠标移上去可用 ‹ › 调顺序；点「＋ 添加精选」从书库里挑（最近添加 / 我的收藏 / 页数最多）。</div>';
  const add = n < 8 ? '<button type="button" class="pe-addcard" data-pe="pe-sheet-open" data-kind="feat"><span class="pe-addplus">＋</span><span>添加精选</span></button>' : '';
  const empty = !n ? '<div class="pe-hint pe-hint-empty">还没有精选作品，点下面的「＋」从书库里挑。</div>' : '';
  const full = n >= 8 ? '<div class="pe-fullhint">已满 8 / 8，想换一部请先点封面右上角的「×」移除</div>' : '';
  const cells = n + (n < 8 ? 1 : 0);
  const cols = cells <= 4 ? 4 : profileFeaturedGridCols(cells);
  return hint + empty + `<div class="pe-fgrid" style="--fp-cols:${cols}">${list.map((c, i) => profileWorkCardHtml(c, 'feat', i, n)).join('')}${add}</div>` + full;
}
/** 我的收藏展柜编辑区（#favoritesBody 内容），按风格分流 1/2/3。 */
function profileFavoritesBodyHtml(ed, favorites) {
  const style = profileShowcaseStyle();
  if (!favorites.length) return '<div class="profile-empty">还没有收藏作品</div>';
  const list = profileEditShownFavorites(ed, favorites), n = list.length;
  const colsOf = cells => Math.max(4, profileFavGridCols(cells));
  if (style === '3') {
    if (!n) return '<div class="pe-hint pe-hint-empty">还没有展示的收藏，在下面的候选墙里点封面加入。</div>';
    return `<div class="pe-vgrid" style="--pfav-cols:${colsOf(n)}">${list.map((c, i) => profileWorkCardHtml(c, 'fav', i, n, { noNav: true })).join('')}</div>`;
  }
  if (style === '2') {
    const hint = '<div class="pe-hint">展柜保持干净，增删与排序都在右侧「展示管理」面板里；点任意封面也能直接打开对应面板。</div>';
    if (!n) return hint + '<div class="pe-hint pe-hint-empty">还没有展示的收藏</div>';
    return hint + `<div class="pe-vgrid" style="--pfav-cols:${colsOf(n)}">${list.map(c => profileWorkCardHtml(c, 'fav', 0, n, { openDrawer: true })).join('')}</div>`;
  }
  const hint = `<div class="pe-hint">直接点封面右上角「×」移除，鼠标移上去可用 ‹ › 调顺序；点「＋ 添加收藏」从收藏里挑，最多 ${PROFILE_FAV_SHOW_MAX} 部，默认展示最近收藏的 ${PROFILE_FAV_SHOW_MAX} 部。</div>`;
  const add = n < PROFILE_FAV_SHOW_MAX ? '<button type="button" class="pe-addcard pe-addcard-sm" data-pe="pe-sheet-open" data-kind="fav"><span class="pe-addplus">＋</span><span>添加收藏</span></button>' : '';
  const empty = !n ? '<div class="pe-hint pe-hint-empty">还没有展示的收藏，点下面的「＋」从收藏里挑。</div>' : '';
  const full = n >= PROFILE_FAV_SHOW_MAX ? `<div class="pe-fullhint">已满 ${PROFILE_FAV_SHOW_MAX} / ${PROFILE_FAV_SHOW_MAX}，想换一部请先点封面右上角的「×」移除</div>` : '';
  const cells = n + (n < PROFILE_FAV_SHOW_MAX ? 1 : 0);
  return hint + empty + `<div class="pe-vgrid" style="--pfav-cols:${colsOf(cells)}">${list.map((c, i) => profileWorkCardHtml(c, 'fav', i, n)).join('')}${add}</div>` + full;
}
/** 精选/收藏浮层（#peOverlayHost 内容）：方案 1 底部选书抽屉 / 方案 2 侧滑管理面板。
 *  候选网格占位由 setupProfileEdit 的 paintCands 填充（异步 / 本地缓存统一走那里）。 */
function profileShowcaseOverlayHtml(ed, favorites) {
  const style = profileShowcaseStyle();
  if (style === '1' && ed.sheet) {
    const kind = ed.sheet, isF = kind === 'feat';
    const shownIds = isF ? ed.featured.map(x => x.id) : profileEditShownFavorites(ed, favorites).map(c => String(c.id));
    const max = isF ? 8 : PROFILE_FAV_SHOW_MAX;
    const tools = isF ? profileSrcSegHtml('sheet', ed.sheetSrc) : `<span class="pe-note">共 ${favorites.length} 部收藏</span>`;
    return `<div class="pe-layer">
      <div class="pe-mask" data-pe="pe-sheet-close"></div>
      <div class="pe-sheet" role="dialog" aria-label="添加${isF ? '精选' : '收藏'}">
        <div class="pe-sheet-head"><b>${isF ? '添加精选作品' : '添加展示收藏'}</b><span id="peSheetSub">已选 <b>${shownIds.length}</b> / ${max}</span><button type="button" class="pe-link" data-pe="pe-sheet-close">完成</button></div>
        <div class="pe-sheet-tools">
          <input type="search" class="pe-search" id="peSheetSearch" placeholder="搜索作品名，点封面即添加或取消" value="${esc(ed.sheetQ || '')}" autocomplete="off">
          ${tools}
        </div>
        <div class="pe-candgrid pe-sheet-grid" id="peSheetGrid"><div class="pe-empty">加载中…</div></div>
        <div class="pe-sheet-foot">点封面加入展示，再点一次取消；满 ${max} 部后要先取消一部。上方展柜会实时更新。</div>
      </div>
    </div>`;
  }
  if (style === '2' && ed.drawer) {
    const kind = ed.drawerTab === 'fav' ? 'fav' : 'feat', isF = kind === 'feat';
    const max = isF ? 8 : PROFILE_FAV_SHOW_MAX;
    const works = isF ? ed.featured : profileEditShownFavorites(ed, favorites);
    const rows = works.length ? works.map((c, i) => {
      const id = String(c.id), title = c.title || '未知作品';
      const cover = c.coverUrl ? `<img data-src="${esc(c.coverUrl)}" alt="">` : '<i></i>';
      return `<div class="pe-drow">
        <span class="pe-dix">${i + 1}</span>
        <span class="pe-dthumb">${cover}</span>
        <span class="pe-dname" title="${esc(title)}">${esc(title)}</span>
        <button type="button" class="pe-dicon" data-pe="pe-mv" data-kind="${kind}" data-id="${esc(id)}" data-dir="-1"${i === 0 ? ' disabled' : ''} title="前移">‹</button>
        <button type="button" class="pe-dicon" data-pe="pe-mv" data-kind="${kind}" data-id="${esc(id)}" data-dir="1"${i === works.length - 1 ? ' disabled' : ''} title="后移">›</button>
        <button type="button" class="pe-dicon del" data-pe="pe-rm" data-kind="${kind}" data-id="${esc(id)}" title="移除">×</button></div>`;
    }).join('') : '<div class="pe-empty">还没有选入作品，从下面挑。</div>';
    return `<div class="pe-layer">
      <div class="pe-mask" data-pe="pe-drawer-close"></div>
      <aside class="pe-drawer" role="dialog" aria-label="展示管理">
        <div class="pe-drawer-head"><b>展示管理</b><button type="button" class="pe-link" data-pe="pe-drawer-close">完成</button></div>
        <div class="pe-dtabs">
          <button type="button" class="${isF ? 'on' : ''}" data-pe="pe-drawer-tab" data-tab="feat">精选 <b>${ed.featured.length}</b>/8</button>
          <button type="button" class="${!isF ? 'on' : ''}" data-pe="pe-drawer-tab" data-tab="fav">我的收藏 <b>${profileEditShownFavorites(ed, favorites).length}</b>/${PROFILE_FAV_SHOW_MAX}</button>
        </div>
        <div class="pe-drawer-body">
          <div class="pe-dsec"><b>展示中（按顺序）</b><span>‹ › 换位置 · × 移除</span></div>
          <div class="pe-drows">${rows}</div>
          <div class="pe-dsec"><b>添加到${isF ? '精选' : '我的收藏'}</b><span>点封面即加入，再点取消</span></div>
          <input type="search" class="pe-search" id="peDrawerSearch" placeholder="搜索作品名" value="${esc(ed.drawerQ || '')}" autocomplete="off">
          ${isF ? profileSrcSegHtml('drawer', ed.drawerSrc) : ''}
          <div class="pe-candgrid" id="peDrawerGrid"><div class="pe-empty">加载中…</div></div>
        </div>
      </aside>
    </div>`;
  }
  return '';
}
/** 方案 3 候选墙（精选 / 收藏展柜正下方）：候选封面右上角数字 = 展柜顺序，点选/取消；list 为 null 表示加载中。 */
function profileWallHtml(kind, ed, favorites, list) {
  const isF = kind === 'feat';
  const ids = isF ? ed.featured.map(x => x.id) : profileEditShownFavorites(ed, favorites).map(c => String(c.id));
  const max = isF ? 8 : PROFILE_FAV_SHOW_MAX;
  const q = isF ? (ed.wallQFeat || '') : (ed.wallQFav || '');
  return `<div class="pe-wall">
    <div class="pe-wall-head"><b>${isF ? '候选墙 · 从书库里挑精选' : '候选墙 · 从我的收藏里挑'}</b><span class="pe-wall-count">已选 <b>${ids.length}</b> / ${max} · 封面右上角数字 = 展柜顺序，再点一次取消</span></div>
    <div class="pe-wall-tools">
      <input type="search" class="pe-search" id="${isF ? 'peWallFeatQ' : 'peWallFavQ'}" placeholder="搜索作品名" value="${esc(q)}" autocomplete="off">
      ${isF ? profileSrcSegHtml('wall', ed.wallSrcFeat || 'added') : `<button type="button" class="btn small" data-pe="pe-reset" data-kind="fav">恢复默认（最近 ${PROFILE_FAV_SHOW_MAX} 部）</button>`}
    </div>
    <div class="pe-candgrid" id="${isF ? 'peWallFeatGrid' : 'peWallFavGrid'}">${profileCandGridHtml(kind, list, ids)}</div>
  </div>`;
}

/** 进入个人中心编辑态：把可编辑内容拷进草稿再就地重绘（不弹窗、不离开个人中心）。 */
