/* IceDay 前端 · views-home.js
 * 首页/书库/合集/搜索/文件夹/历史/转发等列表视图及卡片渲染辅助。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/** 入库时间标记：年份-月份.日期（addedAt 是 ISO UTC 串，按本地时区取年月日）。 */
function addedDateLabel(v) {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}.${p(d.getDate())}`;
}
/** 「最近添加」右下角：最后一部作品的入库时间 + 每次多显示两行的「查看更多」。 */
function homeRecentFoot(h) {
  const stamp = addedDateLabel(h.newlyAdded.at(-1)?.addedAt);
  const hasMore = h.newlyAdded.length < (Number(h.recentTotal) || h.newlyAdded.length);
  return `${stamp ? `<span class="home-added-stamp" title="最后一部作品的入库时间">入库 ${esc(stamp)}</span>` : ''}
    ${hasMore ? '<button class="more home-more" id="homeMore" title="按入库顺序再显示两行">查看更多 ↓</button>' : ''}`;
}
function viewHome() {
  const h = state.home;
  const any = h.favorites.length + h.random.length + h.newlyAdded.length;
  if (!any) return `<div class="page-head"><h1>首页</h1></div><div class="empty"><span class="big">◫</span>书库还是空的<br>点击右上角「+ 添加」选择本地漫画文件夹</div>`;
  return `<div class="page-head"><h1>首页</h1><span class="sub">共 ${state.boot.stats.comics} 部作品 · ${state.boot.stats.pages} 页</span></div>` +
    section('最近收藏作品', h.favorites) +
    section('随机推荐', h.random, '<button class="more home-reroll" id="reroll">换一批 ↻</button>', '', 'homeRandomGrid') +
    section('最近添加', h.newlyAdded, '', homeRecentFoot(h), 'homeRecentGrid');
}

/** 「查看更多」只把新增的两行追加到网格末尾，不整页重绘：
 *  已解码的封面、滚动位置和 content-visibility 的渲染状态都保留，首页越展开越不会重新卡一次。 */
async function appendHomeRecent() {
  state.homeRecentRows += 2;
  try {
    await loadHome();
    const grid = $('#homeRecentGrid'), foot = $('#homeRecentGridFoot');
    if (state.view !== 'home' || !grid || !foot) { // 结构已被别的重绘换掉：全量兜底
      state.restoreScroll = $('#content')?.scrollTop || 0;
      return render();
    }
    const more = state.home.newlyAdded.slice(grid.children.length).map(c => card(c)).join('');
    if (more) grid.insertAdjacentHTML('beforeend', more);
    foot.innerHTML = homeRecentFoot(state.home);
    setupCoverLoading(grid);
    // 键盘选择模式下由「查看更多」触发追加时，回到方向键上最后选中的那部作品：
    // 否则高亮会停在新替换出的「查看更多」按钮上，再按方向键就跳回上方、浏览不连续。
    if (kbSel.active && kbSel.id === '#homeMore' && kbSel.lastCardId) {
      const last = kbItems().find(x => x.classList.contains('card') && kbItemId(x) === kbSel.lastCardId);
      if (last) kbFocus(last); else syncKbFocus();
    } else syncKbFocus(); // 按钮被整段替换过，按语义 id 恢复高亮
    // 卡片点击走全局事件委托，新插入的不用重新绑定
  } catch (e) {
    state.homeRecentRows -= 2; // 回滚行数，别让下次跳过两行
    toast('加载失败：' + (e.message || '未知错误'));
  }
}
/** Fisher–Yates 洗牌：返回打乱后的新数组，不改动入参。 */
function shuffleIds(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}
/** 从洗牌袋里取下一批「换一批」作品。
 *  袋（state.randomBag）是尚未展示的整库 id 队列：每次从尾部取一行，轮内每部只出现一次；
 *  一整轮取完后才重新洗牌装袋，并把可能撞上「上一批最后一部」的首部挪走，消除接缝重复。
 *  这就是 shuffle bag（不放回抽样），比「每次对全库重新随机取前 N 个」的重复率低得多。 */
async function nextRandomBatch() {
  const need = homeRandomCount();
  // 袋空（首次或刚用完一轮）→ 拉全库 id 洗牌重新装袋
  if (!Array.isArray(state.randomBag) || !state.randomBag.length) {
    // 只取 id（ids=1）：不再把整库作品的完整字段拉进界面再丢掉，省下主进程整库序列化
    // 与渲染进程 parse 的峰值内存。
    const r = await api('/api/comics?sort=random&ids=1');
    // 当前首页正显示的那一行也算「已展示」：首次装袋先剔除，避免第一次点换一批就撞车。
    const showing = new Set((state.home?.random || []).map(c => c.id));
    state.randomBag = shuffleIds((r.ids || []).filter(id => !showing.has(id)));
    // 接缝防重复：袋尾（下一批会先取到的那端）若等于上批最后一部，换到袋中间去。
    if (state.randomLastId && state.randomBag.length > 1 && state.randomBag[state.randomBag.length - 1] === state.randomLastId) {
      const swap = Math.floor(state.randomBag.length / 2);
      const t = state.randomBag[state.randomBag.length - 1];
      state.randomBag[state.randomBag.length - 1] = state.randomBag[swap];
      state.randomBag[swap] = t;
    }
  }
  // 从袋尾部连续取 need 部；书库不足一行时取整袋（此时无法完全避免重复，属物理下限）。
  const take = Math.min(need, state.randomBag.length);
  const batch = state.randomBag.splice(state.randomBag.length - take, take);
  if (batch.length) state.randomLastId = batch[batch.length - 1];
  return batch;
}
/** 「换一批」只重建随机推荐那一行，不整页重绘：滚动位置、已解码封面与其余分区都原样保留，
 *  不会闪回顶部。取数走洗牌袋（一轮不重复），再由 loadHome 按给定池取回作品详情。 */
async function rerollHomeRandom() {
  const content = $('#content');
  const keep = content ? content.scrollTop : 0;
  const grid = $('#homeRandomGrid');
  try {
    const batch = await nextRandomBatch();
    if (!batch.length) { toast('书库里没有可推荐的作品'); return; }
    state.randomPoolIds = batch;
    await loadHome();
    if (state.view !== 'home' || !grid || !grid.isConnected) { // 结构已被换掉：全量兜底并保留位置
      state.restoreScroll = keep;
      return render();
    }
    grid.innerHTML = state.home.random.map(c => card(c)).join('');
    setupCoverLoading(grid);
    // 键盘选择高亮回到新一批首卡（原「换一批」按钮上的高亮会随 innerHTML 消失）
    if (kbSel.active) {
      const first = grid.querySelector('.card');
      if (first) kbFocus(first); else syncKbFocus();
    } else syncKbFocus();
    if (content) content.scrollTop = keep; // 局部替换不改变高度，双保险保持视口
  } catch (e) {
    toast('换一批失败：' + (e.message || '未知错误'));
    if (content) content.scrollTop = keep;
  }
}
function isFailedFolder() {
  // 失败库是左栏的虚拟分类，不是磁盘上的书库；作品文件仍在原书库。
  // 只有抓取插件（JM / Ehentai）任一加载时才存在；都未加载时不算失败库视图。
  return state.view === 'failed' && (typeof window.IceDay?.plugins?.loaded !== 'function' || window.IceDay.plugins.loaded());
}
/** 阅读历史按页保留：与后端同规则，1–3 页、每页固定 64 本，空值/非法值回 3 页。 */
function clampHistoryPages(v) {
  const raw = String(v ?? '').trim();
  const n = raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? Math.max(1, Math.min(3, Math.round(n))) : 3;
}
function historyPagesCap() {
  const s = state.boot?.settings || {};
  if (s.historyPages !== undefined && s.historyPages !== null && s.historyPages !== '') return clampHistoryPages(s.historyPages);
  const n = Number(s.historyLimit);
  return Number.isFinite(n) ? Math.max(1, Math.min(3, Math.ceil(n / HISTORY_PAGE_SIZE))) : 3;
}
function viewGrid() {
  const dup = !!window.IceDayDuplicates?.isOpen?.(), failed = isFailedFolder(), history = state.view === 'history';
  const titles = { library: '本地库', favorites: '收藏夹', search: '搜索结果', tag: '搜索结果', settings: '设置', failed: '抓取失败库', history: '阅读历史',
    folder: state.boot?.folders?.find(f => f.path === state.folderPath)?.name || pathName(state.folderPath),
    collection: state.boot?.collections?.find(c => c.id === state.collectionId)?.name || '收藏夹' };
  const sub = [];
  if (state.view === 'tag' && state.tag) sub.push('关键词「' + state.tag + '」');
  if (state.q && !(state.view === 'tag' && state.tag === state.q)) sub.push('关键词「' + state.q + '」');
  if (state.aliasHints?.length && state.view === 'search') {
    const labels = { tags: '标签', authors: '作者', characters: '人物', works: '原作' };
    sub.push('已关联同义' + state.aliasHints.map(h => `${labels[h.field] || '标签'}「${h.alias}」→「${h.canonical}」`).join('、'));
  }
  sub.push(state.total + ' 部作品');
  // 搜索会把「抓取失败库」里的作品也算进来（否则搜编号会得到空结果）。这里说明有几部是失败件。
  const inSearch = !!state.q && !failed && !dup;
  if (inSearch && state.failedCount > 0 && (typeof window.IceDay?.plugins?.loaded !== 'function' || window.IceDay.plugins.loaded())) sub.push(`含 ${state.failedCount} 部抓取失败`);
  if (pagedView()) sub.push(`每页最多 ${pageCapacity()} 本（${pageCols()} 列 × ${pageRows()} 行）`);
  const body = state.comics.length
    ? `${gridOpen()}${state.comics.map(c => history ? historyCard(c) : failed ? failedCard(c) : dup ? (window.IceDayDuplicates?.card?.(c) || card(c)) : card(c)).join('')}</div>`
    : `<div class="empty"><span class="big">◫</span>${failed ? '失败库是空的' : history ? '还没有阅读记录' : dup ? '检视库是空的<br>点击右上角「检测重复」扫描书库，把重复文件夹移进来比对' : '没有找到作品<br>' + (state.view === 'library' ? '试试添加书库，或换个搜索词' : '换个条件试试')}${state.backStack.length ? '<div class="empty-back"><button class="btn small" data-back title="快捷键 Alt + ←">‹ 返回上一页</button></div>' : ''}</div>`;
  const tip = history
    ? `<div class="hint" style="margin:0 0 10px">最近阅读，按时间倒序，保留 <b>${historyPagesCap()} 页（${historyPagesCap() * HISTORY_PAGE_SIZE} 本）</b>。</div>`
    : failed
    ? '<div class="hint" style="margin:0 0 10px">批量抓取失败的作品，文件仍在原书库。</div>'
    : dup
      ? '<div class="hint" style="margin:0 0 10px">从书库移出的重复文件夹，正主仍在原书库；点右上角「检测重复」可继续扫描书库（同一合集里禁漫号不同的分册不算重复）。</div>'
      : (state.view === 'favorites' || state.view === 'collection') && (state.boot?.collections || []).length > 1
        ? '<div class="hint" style="margin:0 0 10px">长按拖动可移到左侧收藏夹。</div>'
        : (inSearch && state.failedCount > 0 && (typeof window.IceDay?.plugins?.loaded !== 'function' || window.IceDay.plugins.loaded()))
          ? '<div class="hint" style="margin:0 0 10px">含抓取失败作品，文件仍在原书库。</div>' : '';
  const actions = failed
    ? '<span class="spacer"></span><button class="btn small" id="failedRetryAll" title="只重抓失败库里的这一批作品，不会抓全库；建议先在设置里换好站点地址">重抓失败作品</button><button class="btn small" id="failedListBtn">打开失败名单</button>'
    : dup
      ? '<span class="spacer"></span><button class="btn small" id="dupScanBtn" title="扫描书库重新检测重复文件夹；已确认保留的不再提示，不会自动移动或删除任何文件">检测重复</button>'
      : '';
  return `<div class="page-head"><h1>${esc(titles[state.view] || '')}</h1><span class="sub">${esc(sub.join(' · '))}</span>${actions}</div>${tip}${body}${pager()}`;
}
/** 失败库卡片：显示失败原因，提供详情与放回原书库；选择模式下换成勾选圈。 */
function failedCard(c) {
  const cover = c.coverUrl ? `<img loading="lazy" src="${c.coverUrl}" alt="">` : '<div class="ph">无封面</div>';
  const reason = state.failedReasons?.get?.(c.id) || '';
  const sel = state.selectMode && state.selectKind === 'failed';
  const controls = sel
    ? `<span class="select-dot ${state.selected.has(c.id) ? 'on' : ''}"></span>`
    : `<button class="card-detail" data-detail="${c.id}">详情</button>
      <button class="card-del" data-failedrestore="${c.id}" title="移出失败栏">↩</button>`;
  return `<div class="card dup-card failed-card ${sel ? 'selectable' : ''} ${sel && state.selected.has(c.id) ? 'selected' : ''}" data-drag-card="${esc(c.id)}" ${sel ? `data-sel="${c.id}"` : ''}>
    <div class="card-cover">${cover}${controls}</div>
    <div class="card-title" title="${esc(c.title)}">${esc(c.title)}</div>
    <div class="card-sub" title="${esc(reason)}">${esc(reason || '抓取失败')}</div>
  </div>`;
}
/** 转发作品页：列出所有伪装成 .png 的加密压缩包，可查看内容、定位文件、删除。 */
function viewForward(items) {
  const head = `<div class="page-head"><h1>转发作品</h1><span class="sub">压缩转发集中管理</span></div>
    <div class="hint" style="margin:0 0 14px">本质是 zip，改回 .zip 后输密码解压。</div>`;
  if (!items.length) return head + `<div class="empty"><span class="big">📦</span>还没有转发压缩包</div>`;
  const cards = items.map(it => {
    const when = it.createdAt ? String(it.createdAt).slice(0, 16).replace('T', ' ') : '';
    const mb = it.size ? (it.size / 1048576).toFixed(1) + ' MB' : '-';
    const titles = (it.comics || []).map(c => c.title).filter(Boolean);
    const preview = titles.slice(0, 5).map(t => esc(t)).join('、') + (titles.length > 5 ? ` 等 ${titles.length} 部` : '');
    return `<div class="forward-card${it.exists ? '' : ' lost'}">
      <div class="forward-icon">${ic.forward}</div>
      <div class="forward-main">
        <div class="forward-name" title="${esc(it.name)}">${esc(it.name)}</div>
        <div class="forward-meta">${esc(when)} · ${esc(mb)} · ${(it.comics || []).length} 部作品${it.passwordUsed ? ' · 已加密' : ' · 未加密'}${it.exists ? '' : ' · <b>文件已丢失</b>'}</div>
        <div class="forward-titles" title="${esc(titles.join('、'))}">${preview || '无作品信息'}</div>
      </div>
      <div class="forward-actions">
        <button class="btn small" data-fwdcontents="${esc(it.id)}">查看包含作品</button>
        <button class="btn small" data-fwdreveal="${esc(it.id)}">查看本地路径</button>
        <button class="btn small danger-solid" data-fwddel="${esc(it.id)}">删除</button>
      </div>
    </div>`;
  }).join('');
  return head + `<div class="forward-list">${cards}</div>`;
}
/** 本地时间标记：lastRead 等时间戳是 ISO UTC 串，按本地时区显示「年-月-日 时:分」（24 小时制）。
 *  不能直接 slice 原串，否则会显示 UTC 时间（下午读显示成上午）。 */
function readTimeLabel(v) {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v).slice(0, 16).replace('T', ' ');
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
/** 阅读历史卡片：显示上次阅读时间（本地时区）与读到的页码。 */
function historyCard(c) {
  const cover = c.coverUrl ? `<img loading="lazy" src="${c.coverUrl}" alt="">` : '<div class="ph">无封面</div>';
  const when = readTimeLabel(c.lastRead);
  const page = Math.max(0, Number(c.progress) || 0) + 1;
  return `<div class="card dup-card history-card" data-drag-card="${esc(c.id)}">
    <div class="card-cover">${cover}
      <button class="card-detail" data-detail="${c.id}">详情</button></div>
    <div class="card-title" title="${esc(c.title)}">${esc(c.title)}</div>
    <div class="card-sub" title="${esc(when)}">${esc(when || '读过')} · 读到第 ${page} 页</div>
  </div>`;
}

function viewRecycle() {
  const r = state.recycle, cap = pageCapacity();
  const items = r.items.slice((state.page - 1) * cap, state.page * cap);
  const rows = items.map(it => {
    const meta = [
      it.code ? '禁漫号 ' + it.code : '',
      it.recycledAt ? '移入 ' + it.recycledAt.slice(0, 10) : '',
      it.orphan ? 'delete/ 中的文件夹（无作品记录）'
        : [it.pageCount + ' 页', it.reviews ? it.reviews + ' 条书评' : ''].filter(Boolean).join(' · '),
      it.originalPath ? '原位置 ' + it.originalPath : ''
    ].filter(Boolean).join(' · ');
    return `<div class="recycle-row">
      <div class="pinfo"><div class="ptitle">${esc(it.title)}${it.orphan ? ' <span class="rbadge">无记录</span>' : ''}</div>
        <div class="pmeta">${esc(meta)}</div>
        ${it.folderExists ? '' : '<div class="rwarn">回收站里的文件夹已不存在，仍可移除记录</div>'}</div>
      ${it.orphan ? '' : `<button class="btn small" data-detail="${esc(it.id)}">详情</button>`}
      <button class="btn small" data-restore="${esc(it.id)}" ${it.orphan ? 'disabled' : ''}>还原</button>
      <button class="btn small danger" data-purge="${esc(it.id)}">彻底删除</button></div>`;
  }).join('');
  const body = items.length ? `<div class="recycle-list">${rows}</div>`
    : '<div class="empty"><span class="big">◫</span>回收站是空的<br>删除作品时，本地文件夹会移到这里</div>';
  return `<div class="page-head"><h1>回收站</h1><span class="sub">${r.count} 个条目 · 文件夹位于 delete/ · 每页最多 ${cap} 条</span></div>
    <div class="recycle-bar"><span>移入回收站的作品仍保留书名与书评；「还原」放回原书库，「彻底删除」或「清空回收站」会真正删掉文件夹和记录，释放磁盘空间。</span>
      <span class="spacer"></span>
      <button class="btn small" id="restoreAll" ${r.items.some(x => !x.orphan) ? '' : 'disabled'}>全部还原</button>
      <button class="btn small danger-solid" id="emptyRecycle" ${r.count ? '' : 'disabled'}>清空回收站</button></div>${body}${pager()}`;
}
