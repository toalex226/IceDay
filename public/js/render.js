/* IceDay 前端 · render.js
 * 主渲染器与作品卡片：视图分发、懒加载封面队列、缩略图回填。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/** 列表重绘后恢复滚动：立刻设一次，再在布局稳定前补两次，避免闪回顶部。 */
document.addEventListener('animationend', e => {
  if (e.target && e.target.id === 'content' && e.animationName === 'searchPulse') e.target.classList.remove('search-pulse');
});
function applyContentScroll(content, top) {
  if (!content) return;
  const put = () => { if (content.isConnected) content.scrollTop = top; };
  put();
  if (!top) return;
  requestAnimationFrame(put);
  setTimeout(put, 120);
}
/** 同视图就地重绘时复用已存在的卡片 DOM（已解码 <img> 不重排队、不重发 /thumb），原子替换不闪空白帧。 */
function paintContent(content, html, reuseDom) {
  if (!content) return;
  if (!reuseDom) { content.innerHTML = html; return; }
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  const oldCards = new Map();
  for (const el of content.querySelectorAll('.card[data-card-id]')) {
    const id = el.dataset.cardId;
    if (!oldCards.has(id)) oldCards.set(id, []);
    oldCards.get(id).push(el);
  }
  for (const el of tmp.querySelectorAll('.card[data-card-id]')) {
    const pool = oldCards.get(el.dataset.cardId);
    if (pool && pool.length) el.replaceWith(pool.shift());
  }
  content.replaceChildren(...tmp.childNodes);
}
let renderToken = 0;
/** 详情底部相似推荐异步补位：先画详情再补推荐区；重复检视库作品不请求；切走或过期结果丢弃。 */
async function loadDetailRec() {
  const id = state.comicId, entry = await prepareRec(id);
  if (state.view !== 'detail' || state.comicId !== id || state.detail?.inDuplicates) return;
  state.recommend = { items: entry.items, total: entry.pool.length, fallback: !!entry.fallback };
  const content = $('#content'); if (!content || content.querySelector('.rec-section')) return;
  content.insertAdjacentHTML('beforeend', viewRecommendations());
  setupRecommendCarousel(); setupCoverLoading();
}
async function render(opts = {}) {
  const reuseDom = !!opts.reuseDom;
  const token = ++renderToken;
  const fresh = () => token === renderToken; // 快速切换时丢弃过期的异步结果
  // 重绘会替换整块 DOM：只收拢当前作品 textarea 草稿（reviewDraftFor 标记 DOM 归属），避免切标签丢字或串到别的作品。
  const draftBox = $('#reviewText');
  if (draftBox && state.view === 'detail' && state.reviewDraftFor === state.comicId) {
    state.reviewDraft = draftBox.value;
  }
  // 抓取失败库入口依赖抓取插件（JM / Ehentai）：两个都未加载时该视图不存在，直接回落首页。
  if (state.view === 'failed' && typeof window.IceDay?.plugins?.loaded === 'function' && !window.IceDay.plugins.loaded()) {
    state.view = 'home'; state.backStack = []; state.selectMode = false; state.selected.clear();
  }
  const v = state.view;
  const content = $('#content');
  const prevView = state.prevView;        // 用于判断「是否刚进入设置页」，决定要不要重放分区动画
  state.prevView = v;
  // 滚动位置：restoreScroll 显式指定优先（null 表示未指定，读取后立即清空）；同一视图就地重绘保留当前位置，跨视图才回顶。
  const sc = state.restoreScroll === null || state.restoreScroll === undefined
    ? (prevView === v && content ? content.scrollTop : 0)
    : state.restoreScroll;
  state.restoreScroll = null;
  // 离开详情页时丢弃编辑草稿：只有点「保存修改」才落盘。
  if (v !== 'detail' && state.detailEditing) {
    state.detailEditing = false; state.detailEditId = null; state.detailDraft = null; state.detailPicked = null;
  }
  // 离开个人中心时丢弃「编辑个人资料」草稿：只有点「保存」才提交。
  if (v !== 'profile' && state.profileEdit) state.profileEdit = null;
  if (v !== 'settings' && hotkeyCapture) hotkeyCapture = null; // 离开设置页取消录入
  if (v !== 'reader') closeReader();
  if (['recycle', 'bookmarks', 'detail'].includes(v) && state.selectMode) { state.selectMode = false; state.selected.clear(); }
  // 失败库的选择只对失败库有效：离开这一栏就退出，避免把别的列表也画成可勾选、并弹出失败库操作栏。
  if (state.selectMode && state.selectKind === 'failed' && v !== 'failed') { state.selectMode = false; state.selected.clear(); }
  // 检视库同理：只有仍在这个重复检视库文件夹视图里才保留 dup 选择模式。
  if (state.selectMode && state.selectKind === 'dup' && !(window.IceDayDuplicates?.isOpen?.())) { state.selectMode = false; state.selected.clear(); }
  try {
    if (v === 'home') { await loadHome(); if (!fresh()) return; paintContent(content, viewHome(), reuseDom); }
    else if (v === 'recycle') { state.recycle = await api('/api/recycle'); if (!fresh()) return; setListPage(state.recycle?.items?.length || 0); paintContent(content, viewRecycle(), reuseDom); }
    else if (v === 'bookmarks') { state.bookmarks = await api('/api/bookmarks'); if (!fresh()) return; setListPage(state.bookmarks?.items?.length || 0, bookmarkCapacity()); paintContent(content, viewBookmarks(), reuseDom); }
    else if (v === 'history') {
      const r = await api('/api/history');
      if (!fresh()) return;
      const items = r.items || [];
      state.total = items.length;
      // 阅读历史固定每页 64 本、最多 3 页（192 本），数据一次取回后按页切片（同书签/回收站）。
      setListPage(state.total, HISTORY_PAGE_SIZE);
      const cap = pageCapacity();
      state.comics = items.slice((state.page - 1) * cap, state.page * cap);
      paintContent(content, viewGrid(), reuseDom);
    }
    else if (v === 'forward') {
      const r = await api('/api/forward/list');
      if (!fresh()) return;
      paintContent(content, viewForward(r.items || []), reuseDom);
    }
    else if (v === 'failed') {
      const r = await api('/api/failed/list');
      if (!fresh()) return;
      state.failed = r; setListPage(r.items.length);
      // 左栏徽标读的是启动时的 boot 快照；进失败库时用实时数量校正一次。
      if (state.boot?.stats && state.boot.stats.failedCount !== r.count) {
        state.boot.stats.failedCount = r.count; renderNav();
      }
      state.failedReasons = new Map(r.items.map(it => [it.id, it.reason]));
      state.comics = r.items.slice((state.page - 1) * pageCapacity(), state.page * pageCapacity());
      state.total = r.items.length;
      paintContent(content, viewGrid(), reuseDom);
    }
    else if (v === 'detail') {
      if (state.recommendFor !== state.comicId) state.recommendFor = state.comicId;
      const url = '/api/comics/' + encodeURIComponent(state.comicId);
      const [detail] = await Promise.all([api(url)]);
      if (!fresh()) return;
      // 合集成员不在书库单独显示：除「从合集详情点分册」外，任何入口进到成员详情，
      // 都统一改弹它所属合集的主作品页（由合集页提供分册选择，不再单独暴露成员）。
      // 放行标记绑定当前分册 id，由 go() 维护（同一分册就地刷新保留、切走清空），这里只读不消费，
      // 否则点编辑/保存后的重绘会因标记已被删而把分册弹回合集。
      const memberAllowed = state.bundleMemberId === state.comicId;
      if (detail.bundleInfo?.id && !memberAllowed) {
        // 用 noHistory 替换当前条目，避免返回时又落回成员详情形成循环。
        return go('detail', { comicId: detail.bundleInfo.id }, true);
      }
      // 打开详情即记入阅读历史（只刷 lastRead，不动阅读进度）。同一 id 本次会话只记一次，
      // 避免详情页内收藏/改标签/编辑等重绘反复更新时间。失败不影响页面展示。
      if (!state.historyMarked.has(state.comicId)) {
        state.historyMarked.add(state.comicId);
        api('/api/comics/' + encodeURIComponent(state.comicId) + '/visit', { method: 'POST', body: {} }).catch(() => {});
      }
      // 推荐异步补到详情底部（loadDetailRec）：先画详情不阻塞首屏；重复检视库作品不请求推荐。
      state.detail = detail;
      state.recommend = null;
      paintContent(content, viewDetail(), reuseDom);
      state.reviewDraftFor = state.comicId; // 这份 DOM（含 textarea）属于当前作品
      if (!detail.inDuplicates) loadDetailRec();
    }
    else if (v === 'profile' || v === 'settings') {
      // 历史背景列表只在首次进入设置页拉取；之后由各操作直接更新 state.bgHistory。
      if (v === 'settings' && !state.bgHistory) { await loadBgHistory(); if (!fresh()) return; }
      state.profile = await api('/api/profile'); if (!fresh()) return;
      paintContent(content, v === 'profile' ? viewProfile() : viewSettings(), reuseDom);
      if (v === 'settings') {
      // 先等批量抓取状态取回再挂插件卡片：否则它的异步回包会晚到，把重抓失败写进
      // #batchStatus 的提示盖回旧状态（如「待抓取 N 部」）。
      paintColorPicker(); refreshLostStatus(); refreshProxyStatus(); refreshBrowserStatus();
      refreshExportsCard(); refreshReaderCache(); await refreshTagCards(); window.IceDay?.backup?.refresh?.();
      await refreshBatchStatus();
      paintPluginCard(); await mountExtraPlugin();
      // 禁漫账号密码框由抓取插件 mountExtraPlugin() 插入 DOM，必须在它之后回填，
      // 否则 fillJmAccount 找不到 #setJmPass 直接返回，用户会以为密码没保存。
      fillJmAccount();
      window.IceDayHarmony?.mountSettings?.();
      window.IceDayScreenLock?.mountSettings?.();
      window.IceDayBreathBloom?.mountSettings?.();
      applySetCards();
      setupAboutPage(); // 「关于 IceDay」深色版本信息页事件绑定
    }
    }
    else {
      // 评分排序已移除：旧 URL/hash 里残留的 sort=rating 兜底回默认，避免后端未知排序值。
      if (state.sort === 'rating') state.sort = 'added';
      const params = new URLSearchParams({ sort: state.sort });
      if (state.q) params.set('q', state.q);
      if (state.q && state.searchField) params.set('searchField', state.searchField);
      if (v === 'favorites') params.set('favorite', 'true');
      if (v === 'collection') params.set('collection', state.collectionId);
      if (v === 'folder') params.set('folder', state.folderPath);
      if (v === 'tag') { params.set('tag', state.tag); params.set('tagMode', 'comic'); params.set('tagField', state.tagField || 'tags'); }
      if (pagedView()) { params.set('page', state.page); params.set('limit', pageCapacity()); params.set('cols', pageCols()); }
      const dupFolder = v === 'folder' && !!(state.boot?.folders || []).find(f => f.isDuplicates && f.path === state.folderPath);
      const [r, dupData] = await Promise.all([
        api('/api/comics?' + params),
        dupFolder ? api('/api/duplicates/list').catch(() => ({ items: [] })) : Promise.resolve(null)
      ]);
      if (!fresh()) return;
      state.comics = r.items; state.total = r.total;
      state.failedCount = r.failedCount || 0;
      state.aliasHints = r.aliasHints || [];
      state.pages = r.pages || 1; state.page = r.page || (pagedView() ? state.page : 1);
      if (dupFolder) {
        state.dupInfo = new Map();
        for (const it of (dupData?.items || [])) if (it.keeper) state.dupInfo.set(it.id, it.keeper);
      }
      paintContent(content, viewGrid(), reuseDom);
    }
  } catch (e) { if (!fresh()) return; content.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`; }
  const globalRefresh = $('#refreshBtn');
  if (globalRefresh) globalRefresh.title = state.view === 'detail'
    ? '仅刷新当前作品的数据（阅读进度、收藏、标签等）'
    : '重新扫描所有书库并更新作品';
  // 封面/分页栏会陆续把内容撑高，单次赋值容易被浏览器钳到顶部：立刻、下一帧、稍后各校正一次。
  applyContentScroll(content, sc);
  playViewEnter(v, prevView); // 仅切换视图时播放整页滑入；同视图重绘不重放，避免闪烁
  $('#content').classList.toggle('select-mode', state.selectMode);
  const selectBtn = $('#selectBtn');
  if (selectBtn) {
    selectBtn.classList.toggle('active-mode', state.selectMode);
    selectBtn.title = isFailedFolder() ? '选择作品：可批量重抓或移出失败栏'
      : (window.IceDayDuplicates?.isOpen?.()) ? '选择作品：可批量移出重复检视库或删除'
      : '选择作品：可批量删除、移动、压缩转发';
  }
  if (state.selectMode) content.insertAdjacentHTML('afterbegin',
    state.selectKind === 'failed' ? failedSelectBar() : state.selectKind === 'dup' ? (window.IceDayDuplicates?.selectBar?.() || '') : selectBar());
  if (v === 'settings') applySettingsCategory(prevView !== 'settings');
  setupCoverLoading();
  setupBundleCarousel();
  adaptWideCover();
  setupDetailEdit();
  setupChapterPanel();
  setupDetailInfoRow();
  if (v === 'profile') setupProfileEdit(); // 编辑态的事件绑定（非编辑态直接返回）
  syncKbFocus(); // 键盘选择模式：重绘后按语义 id 恢复选中高亮；当前页没有该项则退出模式
  // 顶部一行：询问是否回到上次翻到的那一页（用户主动点左侧导航进来时才出现）
  const pr = state.pendingResume;
  if (pr && pr.view === state.view && pagedView() && state.page === 1) {
    content.insertAdjacentHTML('afterbegin', `<div class="resume-hint">上次看到第 <b>${pr.page}</b> 页。
      <button class="lnk" id="resumeYes">返回上次进度</button><button class="lnk" id="resumeNo">不，从第一页开始</button></div>`);
    $('#resumeYes').onclick = async () => {
      state.page = pr.page; state.pageMemory[pr.key] = pr.page;
      state.pendingResume = null; await render();
    };
    $('#resumeNo').onclick = () => {
      delete state.pageMemory[pr.key]; state.pendingResume = null;
      document.querySelector('.resume-hint')?.remove();
    };
  }
  // 通用「返回上一页」：除详情页外，只要历史里有上一页就给入口；无标签时不画空胶囊。
  if (state.view !== 'detail' && state.backStack.length) {
    const prev = backLabel(state.backStack.at(-1));
    content.insertAdjacentHTML('afterbegin', `<div class="nav-back"><button class="nav-back-btn" data-back title="快捷键 Alt + ←">‹ 返回上一页</button>${prev ? `<span class="nav-back-prev">${esc(prev)}</span>` : ''}</div>`);
  }
  // 跳去其他书库后的一次性提示：可返回刚才阅读的那本推荐漫画详情
  const rr = state.recReturn;
  if (rr) {
    content.insertAdjacentHTML('afterbegin', `<div class="rec-return-hint" id="recReturnHint">
      <span>刚才阅读《<b>${esc(rr.title || '该作品')}</b>》${rr.page ? `，读到第 ${rr.page + 1} 页` : ''}。是否返回刚才阅读的页面？</span>
      <button class="lnk" id="recReturnYes">返回</button><button class="lnk" id="recReturnNo">忽略</button></div>`);
  }
  // 刚确认搜索的一次性反馈：只在确认搜索后的那次渲染生效，随即清标记；
  // 翻页/排序/重绘/后退因标记已清不会重播。仅透明度淡入，不改布局。
  if (state.searchPulse) {
    state.searchPulse = false;
    if (v === 'search') {
      content.classList.remove('search-pulse');
      void content.offsetWidth; // 强制回流，保证连续两次搜索都能重新播放
      content.classList.add('search-pulse');
    }
  }
  renderTags();
}

/** 卡片标签行排序唯一权威：第 1 位作者，其后分类标签按全库出现频次降序。
 *  boot.facets.tags 由后端 store.facets() 按作品数降序给出（已排除无效标签、失联、
 *  合集成员、失败件、停用书库，并按别名归一），前端只读不重算统计口径。 */
function cardTagRank() {
  const list = state.boot?.facets?.tags || [];
  const map = new Map();
  list.forEach((f, i) => {
    for (const k of [f.name, f.key, ...(f.variants || []).map(v => v.name)]) {
      if (k != null && !map.has(String(k))) map.set(String(k), i);
    }
  });
  return map;
}
function cardTagSub(c, tagList, maxTags = 4) {
  const authors = visibleMeta(c.authors, 'authors').filter(Boolean).map(String);
  const tags = visibleMeta(tagList || c.tags, 'tags').filter(Boolean).map(String);
  const rank = cardTagRank();
  const order = t => {
    const k = String(t).trim();
    return rank.has(k) ? rank.get(k) : (rank.has(String(t)) ? rank.get(String(t)) : Infinity);
  };
  const sorted = [...tags].sort((a, b) => order(a) - order(b));
  return {
    all: [...authors.slice(0, 1), ...sorted],
    sub: [...authors.slice(0, 1), ...sorted.slice(0, maxTags)].join(' · '),
    tip: [authors.length ? '作者：' + authors.join('、') : '', tags.length ? '分类标签：' + sorted.join('、') : ''].filter(Boolean).join('　')
  };
}
function card(c, subText, subTitle, fromRec = false) {
  // 默认标签轨道：第 1 作者 + 全量分类标签按全库频次降序，横向窗口露出约 3~4 个，
  // 卡片自带细拖动条查看剩余；相似推荐传 subTitle 时以共同标签全量作为轨道源。
  // 悬停可看完整作者与分类标签。
  // 注意：调用处必须传明确的对象，不能用 list.map(card)——map 的第二参数是索引，
  // 会被当成 subText，把 tag 显示成 0、1、2…
  const auto = cardTagSub(c, c.tags, 4);
  const isDefault = subText === undefined && subTitle === undefined;
  const sub = isDefault ? auto.sub : subText;
  const tip = isDefault ? auto.tip : subTitle;
  const trackTags = isDefault ? auto.all
    : (subTitle ? String(subTitle).split(' · ').filter(Boolean)
      : (sub ? String(sub).split(' · ').filter(Boolean) : []));
  const hasAuthor = isDefault && visibleMeta(c.authors, 'authors').filter(Boolean).length > 0;
  // 删除模式连失联作品（本地文件夹已不存在）也能选中，直接移除记录；移动模式只允许非失联的收藏作品
  const sel = state.selectMode && (state.selectKind === 'delete' || (c.favorite && !c.lost));
  // 相似推荐里的卡片走「推荐阅读」通道：退出后要落到被阅读作品的详情页，而不是原详情
  const attrs = sel ? `data-sel="${c.id}"` : (c.lost ? '' : `data-${fromRec ? 'recread' : 'read'}="${c.id}"`);
  // 合集封面：第一话在最上层，后面的封面逐张向右上露出一点边缘，像一摞书；
  // 全部绝对定位在 .card-cover 内，外层尺寸与普通卡片完全一致，不影响排版。
  const cover = c.lost ? '<div class="lost-cover"><span>关联漫画已失联</span></div>'
    : c.isBundle ? (() => {
      const imgs = (c.bundleCovers || []).slice(0, 5);
      if (!imgs.length) return '<div class="ph">合集</div>';
      return `<div class="bundle-stack">${imgs.map((src, i) =>
        `<img class="bundle-sheet sheet-${i}" decoding="async" data-src="${src}" alt="">`).join('')}
        <span class="bundle-badge">${c.bundleCount || imgs.length} 部</span></div>`;
    })()
    : (c.coverUrl ? `<img decoding="async" data-src="${c.coverUrl}"${c.coverFullUrl ? ` data-full="${esc(c.coverFullUrl)}"` : ''} alt="">` : '<div class="ph">无封面</div>');
  const controls = sel ? `<span class="select-dot ${state.selected.has(c.id) ? 'on' : ''}"></span>`
    : c.lost ? `<button class="card-detail" data-detail="${c.id}">详情</button>`
    : `<button class="card-fav ${c.favorite ? 'on' : ''}" data-fav="${c.id}" title="${c.favorite ? '取消收藏' : '收藏'}">${c.favorite ? '♥' : '♡'}</button>
      <button class="card-del" data-delcomic="${c.id}" title="删除作品">×</button>
      <button class="card-detail" data-detail="${c.id}">详情</button>`;
  return `<div class="card ${coverClass(c)} ${c.lost ? 'lost' : ''} ${c.isBundle ? 'bundle' : ''} ${sel ? 'selectable' : ''} ${sel && state.selected.has(c.id) ? 'selected' : ''} ${c.harmonyExempt ? 'harmony-exempt' : ''}" data-card-id="${esc(c.id)}" style="${coverStyle(c)}" ${attrs}>
    <div class="card-cover">${cover}${controls}${c.inFailed && (typeof window.IceDay?.plugins?.loaded !== 'function' || window.IceDay.plugins.loaded()) ? '<span class="card-flag">抓取失败</span>' : ''}</div>
    <div class="card-title" title="${esc(c.fullTitle || c.title)}">${esc(c.title)}</div>
    ${c.altTitle ? `<div class="card-alt" title="${esc(c.altTitle)}">${esc(c.altTitle)}</div>` : ''}
    <div class="card-tag-viewport"${tip ? ` title="${esc(tip)}"` : ''}><div class="card-tag-track">${trackTags.map((t, i) => `<span class="tag${i === 0 && hasAuthor ? ' author' : ''}">${esc(t)}</span>`).join('')}</div></div>
    <input type="range" class="card-tag-range" min="0" max="0" step="1" value="0" aria-label="拖动查看「${esc(c.title)}」的剩余标签" hidden>
  </div>`;
}
/** 网格列数始终等于设置里的「每行本数」，作品数量不影响封面大小。
 *  单个卡片有最大宽度上限，防止每行本数很少时封面被拉得过大。 */
function gridOpen(id = '') {
  const per = homePerRow();
  return `<div class="grid"${id ? ` id="${id}"` : ''} style="--cols:${per};max-width:${per * 480 + (per - 1) * 20}px">`;
}
function section(title, list, extra = '', foot = '', gridId = '') {
  if (!list?.length) return '';
  return `<div class="section"><h2>${title}${extra}</h2>${gridOpen(gridId)}${list.map(c => card(c)).join('')}</div>${foot ? `<div class="section-foot"${gridId ? ` id="${gridId}Foot"` : ''}>${foot}</div>` : ''}</div>`;
}
/* 封面低并发懒加载：原生 loading="lazy" 在下滑时会一次放出几十个 /thumb 请求。
 * 缺缓存的 /thumb 会流式回退原图（浏览器异步解码），随后由下方的回填逻辑生成缓存。
 * 改成「进入视口附近才排队、同时在途最多 3 张」，首屏不会被几十张原图同时解码卡住。 */
let coverQueue = [], coverActive = 0, coverObserver = null, coverInFlight = new Set();
const COVER_MAX_ACTIVE = 3;
const COVER_LOAD_TIMEOUT = 8000;
/** 释放一个在途名额；load / error / 超时 / 节点被重绘摘掉都会走到这里，靠 Set 保证只算一次。 */
function releaseCover(img) {
  if (!coverInFlight.delete(img)) return;
  coverActive = coverInFlight.size;
  pumpCovers();
}
function pumpCovers() {
  while (coverActive < COVER_MAX_ACTIVE && coverQueue.length) {
    const img = coverQueue.shift();
    if (!img.isConnected || !img.dataset.src) continue;
    const src = img.dataset.src;
    delete img.dataset.src;
    coverInFlight.add(img); coverActive = coverInFlight.size;
    let timer = 0;
    const done = () => { clearTimeout(timer); releaseCover(img); };
    img.addEventListener('load', done, { once: true });
    img.addEventListener('error', done, { once: true });
    timer = setTimeout(done, COVER_LOAD_TIMEOUT); // 缩略图卡住也不能把 3 个名额永久占住
    img.src = src;
  }
}
function setupCoverLoading(root = document) {
  // 重绘（阅读后 refreshDetail 重建详情）会把旧 img 从 DOM 里换掉，它们永远等不到 load/error。
  // 先把这些在途项释放，否则 3 个名额被永久占住，新页面所有封面都会白着。
  coverQueue = coverQueue.filter(img => img.isConnected); // 切页后旧的排队项直接丢掉
  for (const img of [...coverInFlight]) if (!img.isConnected) releaseCover(img);
  if (!coverObserver) {
    coverObserver = new IntersectionObserver(entries => {
      for (const en of entries) if (en.isIntersecting) {
        coverObserver.unobserve(en.target);
        coverQueue.push(en.target);
      }
      pumpCovers();
    }, { root: $('#content'), rootMargin: '200px 200px' }); // 相似推荐的横向轮播也提前预载
  }
  root.querySelectorAll('img[data-src]').forEach(img => coverObserver.observe(img));
  pumpCovers();
  setupCardTagSliders(root);
}
/* 每张卡片的标签拖动条独立计算：窗口宽 = 卡片可用宽，滑块 max = 轨道总宽 - 窗口宽。
 *  滑块放在 .card 内，需阻止点击冒泡，避免拖动时误触发卡片打开详情。 */
function syncCardTagSlider(vp) {
  const card = vp.closest('.card');
  const track = vp.querySelector('.card-tag-track');
  const range = card?.querySelector('.card-tag-range');
  if (!track || !range) return;
  const max = Math.max(0, Math.ceil(track.scrollWidth - vp.clientWidth));
  range.hidden = max <= 1;
  range.max = String(Math.max(1, max));
  range.value = String(Math.min(Math.max(0, Number(range.value) || 0), max));
  track.scrollLeft = Number(range.value);
}
let cardTagResizeBound = false;
function setupCardTagSliders(root = document) {
  root.querySelectorAll('.card-tag-viewport').forEach(vp => {
    const card = vp.closest('.card');
    const track = vp.querySelector('.card-tag-track');
    const range = card?.querySelector('.card-tag-range');
    if (!track || !range) return;
    range.oninput = () => { track.scrollLeft = Number(range.value); };
    range.onclick = e => e.stopPropagation();
    range.onmousedown = e => e.stopPropagation();
    track.onscroll = () => {
      const v = Math.round(track.scrollLeft);
      if (Number(range.value) !== v) range.value = String(v);
    };
    syncCardTagSlider(vp);
  });
  if (!cardTagResizeBound) {
    cardTagResizeBound = true;
    let raf = 0;
    window.addEventListener('resize', () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        document.querySelectorAll('.card-tag-viewport').forEach(syncCardTagSlider);
      });
    });
  }
}
/* 缩略图渲染进程回填：/thumb 缺缓存时后端流式回退原图，图片已在浏览器侧异步解码完成。
 * 趁解码结果还在，把封面画到 176px 画布导出 WebP 上传缓存（体积约为原 220px JPEG 的四成），之后长期命中 /thumb。
 * 旧方案在主进程用 nativeImage 每 30ms 同步解码一张排队生成，全库 2700+ 张排队期间
 * 服务进程被反复卡住，是加载卡顿的主因；现在生成与主进程完全解耦。 */
const thumbFillQueue = [], thumbFillDone = new Set();
let thumbFillActive = 0;
function scheduleThumbFill(img) {
  const src = img.currentSrc || img.src || '';
  if (!src.includes('/thumb?')) return;
  const m = /[?&]id=([^&]+)/.exec(src);
  if (!m) return;
  const id = decodeURIComponent(m[1]);
  // naturalWidth=176 说明命中的是已生成的缩略图（或恰好 176px 的原图），不必回填。
  if (!id || img.naturalWidth === 176) return;
  // 按「id + 完整地址」去重：封面换了以后 URL 的 v 指纹会变，换了新封面要允许重新回填缩略图。
  const key = id + '|' + src;
  if (thumbFillDone.has(key)) return;
  thumbFillDone.add(key);
  thumbFillQueue.push({ id, img });
  pumpThumbFill();
}
async function pumpThumbFill() {
  while (thumbFillActive < 2 && thumbFillQueue.length) {
    const job = thumbFillQueue.shift();
    thumbFillActive++;
    try { await fillThumb(job); } catch (_) { /* 回填失败只是少一张缓存，封面显示不受影响 */ }
    thumbFillActive--;
  }
}
async function fillThumb({ id, img }) {
  // 优先直接用已解码的 <img>（零额外请求）；元素被重绘摘掉才回源重取（命中浏览器内存缓存）。
  let source, sw, sh;
  if (img.isConnected && img.complete && img.naturalWidth > 0) {
    source = img; sw = img.naturalWidth; sh = img.naturalHeight;
  } else {
    // no-cache：回填缓存前必须向服务端验证，避免封面换了却拿浏览器里的旧图回填。
    const blob = await (await fetch(img.currentSrc || img.src, { cache: 'no-cache' })).blob();
    source = await createImageBitmap(blob); sw = source.width; sh = source.height;
  }
  const th = Math.max(1, Math.round(sh * (176 / sw)));
  const canvas = document.createElement('canvas');
  canvas.width = 176; canvas.height = th;
  canvas.getContext('2d').drawImage(source, 0, 0, 176, th);
  if (typeof source.close === 'function') source.close();
  const blob = await new Promise(r => canvas.toBlob(r, 'image/webp', 0.72));
  // 只回填 WebP；换不了 WebP 的运行时直接跳过，封面仍可走原图显示，不再上传 JPEG。
  if (!blob || blob.type !== 'image/webp') return;
  const webp = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
  await api('/api/thumb', { method: 'POST', body: { id, webp } });
}
// IMG 的 load 不冒泡但会经过捕获阶段：一个全局监听器即可覆盖所有渲染入口的封面。
document.addEventListener('load', e => {
  const img = e.target;
  if (!img || img.tagName !== 'IMG') return;
  // 详情页仍按原逻辑可把横图换原图；列表卡片保持 176px 缩略图，不再把 /thumb 换成 /media 原图。
  // 列表横图仍走下面的 scheduleThumbFill（缺缓存时回填 176px 缩略图）与 applyAutoCrop。
  if (img.closest('.detail') && img.dataset.full && !img.dataset.fullDone && img.src.includes('/thumb?') &&
      img.naturalWidth > 0 && img.naturalWidth > img.naturalHeight * 1.06) {
    img.dataset.fullDone = '1';
    img.src = img.dataset.full;
    return; // 原图加载完成后仍会走这里，但 src 不含 /thumb，两个分支都跳过
  }
  scheduleThumbFill(img);
  applyAutoCrop(img); // 阅读器页面加载完成后按设置裁剪白边（非阅读器图片会被内部判据跳过）
}, true);
