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
    section('收藏作品', h.favorites) +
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
    const all = (await api('/api/comics?sort=random')).items || [];
    // 当前首页正显示的那一行也算「已展示」：首次装袋先剔除，避免第一次点换一批就撞车。
    const showing = new Set((state.home?.random || []).map(c => c.id));
    state.randomBag = shuffleIds(all.filter(c => !c.lost).map(c => c.id).filter(id => !showing.has(id)));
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
function isDupFolder() {
  return state.view === 'folder' && !!(state.boot?.folders || []).find(f => f.isDuplicates && f.path === state.folderPath);
}
function isFailedFolder() {
  // 失败库是左栏的虚拟分类，不是磁盘上的书库；作品文件仍在原书库。
  return state.view === 'failed';
}
/** 阅读历史数量：与后端同规则，只认有限数并钳到 1–192（3 页 × 64 本）。 */
function clampHistoryLimit(v) { const n = Number(v); return Number.isFinite(n) ? Math.max(1, Math.min(192, Math.round(n))) : 192; }
function historyCap() { return clampHistoryLimit(state.boot?.settings?.historyLimit); }
function viewGrid() {
  const dup = isDupFolder(), failed = isFailedFolder(), history = state.view === 'history';
  const titles = { library: '本地库', favorites: '收藏夹', search: '搜索结果', tag: '搜索结果', settings: '设置', failed: '抓取失败库', history: '阅读历史',
    folder: state.boot?.folders?.find(f => f.path === state.folderPath)?.name || pathName(state.folderPath),
    collection: state.boot?.collections?.find(c => c.id === state.collectionId)?.name || '收藏夹' };
  const sub = [];
  if (state.view === 'tag' && state.tag) sub.push('关键词「' + state.tag + '」');
  else if (state.q) sub.push('关键词「' + state.q + '」');
  if (state.aliasHints?.length && state.view === 'search') {
    const labels = { tags: '标签', authors: '作者', characters: '人物', works: '原作' };
    sub.push('已关联同义' + state.aliasHints.map(h => `${labels[h.field] || '标签'}「${h.alias}」→「${h.canonical}」`).join('、'));
  }
  sub.push(state.total + ' 部作品');
  // 搜索会把「抓取失败库」里的作品也算进来（否则搜编号会得到空结果）。这里说明有几部是失败件。
  const inSearch = !!state.q && !failed && !dup;
  if (inSearch && state.failedCount > 0) sub.push(`含 ${state.failedCount} 部抓取失败`);
  if (pagedView()) sub.push(`每页最多 ${pageCapacity()} 本（${pageCols()} 列 × ${pageRows()} 行）`);
  const body = state.comics.length
    ? `${gridOpen()}${state.comics.map(c => history ? historyCard(c) : failed ? failedCard(c) : dup ? dupCard(c) : card(c)).join('')}</div>`
    : `<div class="empty"><span class="big">◫</span>${failed ? '失败库是空的，没有抓取失败的作品' : history ? '还没有阅读记录<br>打开作品读上几页，这里就会自动记下最近读过的作品' : dup ? '检视库是空的，没有待比对的重复作品' : '没有找到作品<br>' + (state.view === 'library' ? '试试添加书库，或换个搜索词' : '换个条件试试')}${state.backStack.length ? '<div class="empty-back"><button class="btn small" data-back title="快捷键 Alt + ←">‹ 返回上一页</button><div class="hint" style="margin:8px 0 0">回到刚才浏览的界面</div></div>' : ''}</div>`;
  const tip = history
    ? `<div class="hint" style="margin:0 0 10px">最近读过的作品，按<b>最后阅读时间</b>倒序，最多保留 <b>${historyCap()} 本</b>（每页 <b>${HISTORY_PAGE_SIZE} 本</b>、最多 <b>3 页</b>，可在设置里调整保留数量）。点封面看详情可继续阅读；在详情里清空进度后，这本会自动从这里消失。</div>`
    : failed
    ? '<div class="hint" style="margin:0 0 10px">这里只是把批量抓取失败的作品<b>归到这一栏</b>，<b>文件仍在原来的书库位置</b>，没有移动。其中一部分可能是站点故障导致的误标。失败原因已写入 <b>data/抓取失败名单.txt</b>；修好站点地址后点「重抓失败作品」只重抓这一批（也可到「设置 → 批量抓取」把范围选成失败库），成功的会自动移出。确认不要的，点卡片右上角 <b>↩</b> 单部移出；或点右上角 <b>「选择」</b> 框选（要整库移出就点「全选本页」）再点「移出所选」。</div>'
    : dup
      ? '<div class="hint" style="margin:0 0 10px">这里存放的是从书库里<b>移动</b>出来的那一份实体文件夹（不是复制）。正主仍留在原书库，这里没有多占一份图片。点「对比」并排查看两个文件夹的页数、体积和封面差异，再决定保留哪一份；误判可「移回原书库」。</div>'
      : (state.view === 'favorites' || state.view === 'collection') && (state.boot?.collections || []).length > 1
        ? '<div class="hint" style="margin:0 0 10px">长按卡片约 0.1 秒后拖到左侧收藏夹即可移动；也可用右上角「移动」批量操作。</div>'
        : (inSearch && state.failedCount > 0)
          ? '<div class="hint" style="margin:0 0 10px">搜索结果里标着「抓取失败」的作品已归入抓取失败库，<b>文件仍在原书库位置</b>；点开详情可单独重抓，或到左栏「抓取失败库」批量重抓。</div>' : '';
  const actions = failed ? '<span class="spacer"></span><button class="btn small" id="failedRetryAll" title="只重抓失败库里的这一批作品，不会抓全库；建议先在设置里换好站点地址">重抓失败作品</button><button class="btn small" id="failedListBtn">打开失败名单</button>' : '';
  return `<div class="page-head"><h1>${esc(titles[state.view] || '')}</h1><span class="sub">${esc(sub.join(' · '))}</span>${actions}</div>${tip}${body}${pager()}`;
}
/** 检视库卡片：显示重复理由与正主，提供并排对比与移回原书库。 */
function dupCard(c) {
  const cover = c.coverUrl ? `<img loading="lazy" src="${c.coverUrl}" alt="">` : '<div class="ph">无封面</div>';
  const keeper = state.dupInfo?.get?.(c.id);
  // 正主已失联/不存在：这份是唯一实体，不是待判重的重复，去掉「对比」按钮。
  const keeperGone = !keeper || keeper.exists === false;
  const compareBtn = keeperGone ? '' : `<button class="card-detail" data-dupcompare="${c.id}">对比</button>`;
  // 同名但其实是「第一部/第二部」不同分册：把这份与正主合成合集（需在比对弹窗确认）
  const bundleBtn = keeperGone ? '' : `<button class="card-bundle" data-dupbundle="${c.id}" title="与正主做成合集（不同分册）">合</button>`;
  const sub = keeperGone
    ? '<span class="dup-only">正主已失联 · 唯一实体，可移回或删除</span>'
    : `${c.duplicateReason ? '判重：' + esc(c.duplicateReason) : ''}${keeper?.title ? ' · 正主：' + esc(keeper.title) : ''}`;
  // 顶部「删除」按钮在检视库也要能用：卡片进入选择模式（data-sel），批量删除走 /api/duplicates/delete。
  const sel = state.selectMode && state.selectKind === 'delete';
  const controls = sel
    ? `<span class="select-dot ${state.selected.has(c.id) ? 'on' : ''}"></span>`
    : `${compareBtn}${bundleBtn}
      <button class="dup-del" data-dupdelete="${c.id}" title="删除这份（有实体移入回收站可还原，无实体只清记录）">×</button>
      <button class="card-del" data-duprestore="${c.id}" title="移回原书库">↩</button>`;
  return `<div class="card dup-card ${sel ? 'selectable' : ''} ${sel && state.selected.has(c.id) ? 'selected' : ''}" ${sel ? `data-sel="${esc(c.id)}"` : ''}>
    <div class="card-cover">${cover}${controls}</div>
    <div class="card-title" title="${esc(c.title)}">${esc(c.title)}</div>
    <div class="card-sub" title="${esc(keeper?.title || '')}">${sub}</div>
  </div>`;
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
  return `<div class="card dup-card failed-card ${sel ? 'selectable' : ''} ${sel && state.selected.has(c.id) ? 'selected' : ''}" ${sel ? `data-sel="${c.id}"` : ''}>
    <div class="card-cover">${cover}${controls}</div>
    <div class="card-title" title="${esc(c.title)}">${esc(c.title)}</div>
    <div class="card-sub" title="${esc(reason)}">${esc(reason || '抓取失败')}</div>
  </div>`;
}
/** 转发作品页：列出所有伪装成 .png 的加密压缩包，可查看内容、定位文件、删除。 */
function viewForward(items) {
  const head = `<div class="page-head"><h1>转发作品</h1><span class="sub">选中的作品可压缩成带密码的 zip，伪装成 .png 便于转发；此处集中管理</span></div>
    <div class="hint" style="margin:0 0 14px">压缩包是真正的 zip 文件，只是扩展名改成了 .png；收到后改回 .zip 并用解压软件打开，输入压缩密码即可。原作品不受影响。</div>`;
  if (!items.length) return head + `<div class="empty"><span class="big">📦</span>还没有转发压缩包。<br>在书库点右上角「选择」，勾选作品后点「压缩转发」即可生成。</div>`;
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
/** 阅读历史卡片：显示上次阅读时间与读到的页码。 */
function historyCard(c) {
  const cover = c.coverUrl ? `<img loading="lazy" src="${c.coverUrl}" alt="">` : '<div class="ph">无封面</div>';
  const when = c.lastRead ? String(c.lastRead).slice(0, 16).replace('T', ' ') : '';
  const page = Math.max(0, Number(c.progress) || 0) + 1;
  return `<div class="card dup-card history-card">
    <div class="card-cover">${cover}
      <button class="card-detail" data-detail="${c.id}">详情</button></div>
    <div class="card-title" title="${esc(c.title)}">${esc(c.title)}</div>
    <div class="card-sub" title="${esc(when)}">${esc(when || '读过')} · 读到第 ${page} 页</div>
  </div>`;
}
