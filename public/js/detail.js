/* IceDay 前端 · detail.js
 * 作品详情页：书评展示与编辑、详情刷新、清空阅读进度。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- detail ---------------- */
/** 详情页「我的书评」区：本地单机一本书评一条。
 *  已发表且不在编辑态 → 只显示正文 + 小编辑图标 + 时间（Steam 风格，不占大输入框）；
 *  首次发表 / 点编辑 → 才展开 textarea。编辑态用独立 id 的 textarea，
 *  不参与「未发表草稿」守卫（改一半离开即丢弃，与 Steam 一致）。 */
function reviewBoxHtml(c) {
  const list = c.reviews || [];
  const r = list[0];                       // 本地书库只认第一条，其余旧数据不展示也不删除
  const editing = state.reviewEditing === c.id;
  const timeStr = r ? (r.updatedAt
    ? `编辑于 ${esc(String(r.updatedAt).slice(0, 16).replace('T', ' '))}`
    : esc(String(r.createdAt || '').slice(0, 16).replace('T', ' '))) : '';
  let body;
  if (editing || !r) {
    // 编辑已有评论预填原文；首次发表沿用 reviewText 与草稿守卫。
    const isEdit = editing && !!r;
    const initial = isEdit ? r.text
      : (state.reviewDraftFor === c.id ? (state.reviewDraft || '') : '');
    body = `<div class="review-box" id="reviewBox"><textarea id="${isEdit ? 'reviewEditText' : 'reviewText'}" placeholder="写下你的书评…">${esc(initial)}</textarea>
      <div class="row"><button class="btn primary small" id="submitReview">${isEdit ? '保存修改' : '发表书评'}</button>
      ${isEdit ? '<button class="btn small" id="cancelReviewEdit">取消</button>' : ''}</div></div>`;
  } else {
    body = `<div class="review-view">
      <div class="review-view-text">${esc(r.text)}</div>
      <div class="review-view-meta"><span>${timeStr}</span>
        <button type="button" class="review-icon-btn" id="editReview" title="修改书评" aria-label="修改书评">
          <svg viewBox="0 0 24 24"><path d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75zM20.7 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75z"/></svg>
        </button>
        <span class="del" data-delreview="${esc(r.id)}" title="删除书评">删除</span>
      </div>
    </div>`;
  }
  // 旧数据可能残留多条：只展示第一条，其余静默不显示（后端也不再新增），不删用户数据。
  return `<div class="section" style="margin-bottom:8px"><h2>我的书评</h2></div>${body}`;
}
function viewDetail() {
  const c = state.detail;
  const cov = coverState(c);
  const isBundle = !!c.isBundle;
  const editing = !!state.detailEditing;
  // 编辑模式草稿：作品名与封面宽度随「完成编辑」保存；标签沿用原 chip，勾选即时删除。
  if (editing && state.detailEditId !== c.id) {
    state.detailEditId = c.id;
    state.detailDraft = { width: Number(c.coverW) || 0, title: c.title || '' };
    state.detailPicked = { tags: new Set(), authors: new Set(), characters: new Set(), works: new Set() };
  }
  const draft = state.detailDraft || { width: 0 };
  // 封面宽度：编辑中跟随草稿，否则读作品已保存的值；0 表示用默认列宽。
  const savedW = Number(c.coverW) || 0;
  const effW = editing ? (Number(draft.width) || 0) : savedW;
  const widthStyle = effW ? `;--cov-w:${Math.min(clampCoverW(effW) || 160, maxCoverWidth())}px` : '';
  const tags = visibleMeta(c.tags, 'tags');
  // 合集标签是成员并集，可能很多：一律全部铺开、自然换行，不做折叠；普通作品默认铺 2–3 行。
  const shown = isBundle ? tags : (state.showAllTags ? tags : tags.slice(0, DETAIL_TAGS_SHOWN));
  // 带删除叉的标签：悬停放大后露出 ×，点 × 只从这部作品移除，不影响同标签的其他作品。
  const delChip = (t, kind) => `<span class="chip click" data-searchtag="${esc(t)}" data-kind="${kind}" title="${esc(t)}">${esc(t)}<span class="chip-del" data-deltag="${esc(t)}" data-delkind="${kind}" title="从这部作品删除">×</span></span>`;
  // 合集标签同样可编辑：✎ 改名 / × 删除都同步到合集内所有分册（有的改/删，没有的补上）。
  const bundleChip = (t, kind) => `<span class="chip click" data-searchtag="${esc(t)}" data-kind="${kind}" title="${esc(t)}">${esc(t)}<span class="chip-edit" data-bundleedit="${esc(t)}" data-delkind="${kind}" title="改名（合集内所有分册同步）">✎</span><span class="chip-del" data-bundledel="${esc(t)}" data-delkind="${kind}" title="从合集内所有分册删除">×</span></span>`;
  // 编辑模式：保持原来的 chip 外观，只是整颗可勾选（前面带方框），用来批量删除；不再有 × / ✎ / 搜索。
  const picked = (kind, t) => !!(state.detailPicked?.[kind]?.has(t));
  const pickChip = (t, kind) => `<button type="button" class="chip pick ${picked(kind, t) ? 'on' : ''}" data-picktag="${esc(t)}" data-pickfield="${kind}" title="选中后可批量删除「${esc(t)}」"><span class="pick-box">${picked(kind, t) ? '✓' : ''}</span>${esc(t)}</button>`;
  const chips = (arr, kind) => {
    const vals = visibleMeta(arr, kind);
    if (editing) return vals.map(t => pickChip(t, kind)).join(''); // 编辑态不铺 + 添加，专注批量删除
    return vals.map(t => isBundle ? bundleChip(t, kind) : delChip(t, kind)).join('') +
      `<span class="chip add" data-addfield="${kind}">+</span>`;
  };
  const pickedCount = editing && state.detailPicked
    ? Object.values(state.detailPicked).reduce((n, s) => n + s.size, 0) : 0;
  // 标题右侧的醒目收藏按键：一眼可见，点击可切换 / 选择收藏夹；失联且未收藏时禁用（后端不允许）。
  const favBtn = c.lost && !c.favorite
    ? `<button class="detail-fav" disabled title="失联作品无法收藏"><span class="heart">♡</span><span>收藏</span></button>`
    : `<button class="detail-fav ${c.favorite ? 'on' : ''}" data-fav="${esc(c.id)}" title="${c.favorite ? '点击取消收藏' : '点击收藏，可选择收藏夹'}"><span class="heart">${c.favorite ? '♥' : '♡'}</span><span>${c.favorite ? '已收藏' : '收藏'}</span></button>`;
  // 合集：分册横向大卡片，常驻在详情右栏顶部，点一张进入对应作品详情。
  const bundleItems = c.isBundle ? (c.bundleItems || []) : [];
  const bundlePart = c.isBundle ? `<div class="bundle-parts" id="bundleParts">
      <div class="bundle-parts-head">选择第几部（共 ${bundleItems.length} 部）<span class="hint">横向滑动查看，点封面进入</span></div>
      <div class="bundle-part-viewport" id="bundleViewport">${bundleItems.length ? bundleItems.map(m =>
        `<button class="bundle-part ${coverClass(m)} ${m.harmonyExempt ? 'harmony-exempt' : ''}" style="${coverStyle(m)}" data-bundlepart="${esc(m.id)}"><span class="bp-cover">${m.coverUrl ? `<img loading="lazy" src="${m.coverUrl}" alt="">` : '<span class="bp-ph">无封面</span>'}<span class="bp-no">${m.order}</span></span><span class="bp-text"><b>${esc(m.title)}</b><small>${m.pages || 0} 页${m.code ? ' · 禁漫号 ' + esc(m.code) : ''}</small></span></button>`).join('')
        : '<div class="hint" style="margin:8px 0">分册暂不可用，可在合集设置里编辑。</div>'}</div>
      ${bundleItems.length ? `<div class="bundle-nav" id="bundleNav" style="display:none">
        <button class="rec-arrow" id="bundlePrev" title="上一部">‹</button>
        <input type="range" class="rec-range" id="bundleRange" min="0" max="1" step="0.002" value="0" aria-label="分册进度">
        <button class="rec-arrow" id="bundleNext" title="下一部">›</button>
        <span class="rec-count" id="bundleCount"></span>
      </div>` : ''}
    </div>` : '';
  // 成员详情：显示所属合集，方便一键返回 / 看其他部。
  const inBundle = c.bundleInfo ? `<div class="bundle-member-bar">本作是合集「${esc(c.bundleInfo.title)}」的第 ${c.bundleInfo.order} / ${c.bundleInfo.total} 部
    <button class="btn small" data-bundlegoto="${esc(c.bundleInfo.id)}">打开合集</button></div>` : '';
  // 阅读进度：存的是 0-based 页索引，展示时 +1；合集 / 失联 / 无页数时不显示。
  const prog = Math.max(0, Number(c.progress) || 0);
  const progTotal = Number(c.pageCount) || 0;
  const hasProgress = !isBundle && !c.lost && prog > 0 && progTotal > 0;
  const progPct = hasProgress ? Math.min(100, Math.max(1, Math.round((prog + 1) / progTotal * 100))) : 0;
  const progressBlock = hasProgress ? `<div class="detail-progress">
      <div class="dp-line"><span>阅读进度</span><b>第 ${prog + 1} / ${progTotal} 页 · ${progPct}%</b></div>
      <div class="dp-track"><div class="dp-fill" style="width:${progPct}%"></div></div>
      <div class="dp-actions"><button class="btn small" data-readfrom0="${esc(c.id)}">从头开始</button>
        <button class="btn small" data-clearprogress="${esc(c.id)}">清空进度</button>
        ${c.lastRead ? `<span class="dp-last">上次阅读 ${esc(String(c.lastRead).slice(0, 10))}</span>` : ''}</div>
    </div>` : '';
  // 编辑模式开关：作品名、封面大小、标签都在这里统一处理；离开时不保存草稿。
  const editToggle = `<button type="button" class="detail-edit-title ${editing ? 'on' : ''}" id="detailEditToggle" title="${editing ? '退出编辑模式（放弃未保存的修改）' : '编辑作品名、封面大小与标签'}">${editing ? '✓ 完成编辑' : '✎ 编辑模式'}</button>`;
  // 编辑条：作品名与封面缩放点「完成编辑」保存；标签 chip 勾选后即时批量删除。
  const editBar = editing ? `<div class="detail-edit-bar">
      <b>编辑模式</b><span>改作品名 / 拖动封面右下角调整大小；点标签勾选，批量删除立即生效。</span>
      <button class="btn primary small" id="detailEditSave">完成编辑</button>
      <button class="btn small" id="detailEditCancel">放弃</button></div>` : '';
  // 作品名编辑框：单部作品可改，保存时同步重命名磁盘文件夹；合集名称仍在合集编辑里改。
  const titleEditor = editing && !isBundle ? `<div class="detail-title-editor">
      <label for="detailTitleInput">作品名</label>
      <input type="text" id="detailTitleInput" maxlength="120" value="${esc(draft.title ?? c.title)}" placeholder="作品名（保存时同步重命名文件夹）">
    </div>` : '';
  // 批量删除工具条：显示已选数量，提供全选/清空当前四类标签、删除选中。
  const pickBar = editing ? `<div class="detail-pick-bar">
      <span>已选 <b id="detailPickedCount">${pickedCount}</b> 个标签</span>
      <button class="btn small" id="detailPickAll">全选四类标签</button>
      <button class="btn small" id="detailPickNone">清空选择</button>
      <button class="btn danger small" id="detailPickDelete" ${pickedCount ? '' : 'disabled'}>删除选中</button></div>` : '';
  // 编辑模式下封面控制：滑块 / 数字 / 重置，与拖拽手柄实时同步。
  const coverEditor = editing ? `<div class="cover-resize-bar">
      <span>宽度</span><input type="range" id="coverWidthRange" min="160" max="1200" step="1" value="${effW || 340}">
      <input type="number" id="coverWidthNum" min="160" max="1200" step="1" value="${effW || 340}" aria-label="封面宽度（像素）"><span>px</span>
      <button type="button" class="cover-tool" id="coverWidthReset" title="恢复默认宽度">重置</button></div>` : '';
  const resizeHandle = editing ? '<span class="cover-resize-handle" id="coverResizeHandle" title="拖动调整封面大小（左右方向）">↔</span>' : '';
  // 详情页只留一个「返回」：统一走导航历史栈，栈顶是什么就回什么
  // （搜索/列表 → 回那个界面；从另一部作品跳过来 → 回上一本详情）。
  return `<button class="detail-back" data-back>‹ 返回</button>
  <div class="detail-head ${isBundle ? '' : 'single'} ${c.harmonyExempt ? 'harmony-exempt' : ''}"><div class="detail-title" title="${esc(c.fullTitle || c.title)}">${esc(c.title)}
    ${c.altTitle ? `<div class="detail-alt-title">${esc(c.altTitle)}</div>` : ''}</div>
    <div class="detail-head-actions">${editToggle}${favBtn}</div></div>
  ${c.lost ? `<div class="lost-banner">关联漫画已失联：本地文件夹已移入回收站，评分与书评保留。可在左栏「回收站」一键还原，或彻底清空释放磁盘空间。</div>` : ''}
  ${inBundle}
  <div class="detail ${coverClass(c)}${c.isBundle ? ' has-bundle' : ''}${editing ? ' editing' : ''}${effW ? ' custom-w' : ''}${c.harmonyExempt ? ' harmony-exempt' : ''}" style="${coverStyle(c)}${widthStyle}">
    <div class="detail-cover">${c.lost ? '<div class="detail-lost">关联漫画已失联</div>'
      : c.isBundle ? (() => {
        const imgs = (c.bundleCovers || []).slice(0, 5);
        const full = c.bundleFullCovers || [];
        return imgs.length ? `<div class="bundle-stack detail-stack">${imgs.map((src, i) => `<img class="bundle-sheet sheet-${i}" src="${full[i] || src}" alt="">`).join('')}<span class="bundle-badge">${c.bundleCount || imgs.length} 部</span></div>` : (c.coverUrl ? `<img src="${c.coverFullUrl || c.coverUrl}" alt="">` : '<div class="detail-nocover">无封面</div>');
      })()
      : (c.coverUrl ? `<img src="${c.coverFullUrl || c.coverUrl}" alt="">` : '<div class="detail-nocover">无封面</div>')}
      ${resizeHandle}
      <div class="cover-foot">${c.isBundle ? `${bundleItems.length} 部作品` : `${c.chapters?.length || 1} 个章节`} · 共 ${c.pageCount} 页
      <div class="chapter-list">${(c.chapters || []).map(ch => `<span class="chip click" data-chapter="${ch.start}">${esc(ch.name)} (${ch.count})</span>`).join('')}</div>
      <div class="cover-tools"><button type="button" class="cover-tool" data-coverrotate="${c.id}" data-coverdir="left" title="逆时针旋转封面 90°（当前 ${cov.rot}°）">↺ 左转</button><button type="button" class="cover-tool" data-coverrotate="${c.id}" data-coverdir="right" title="顺时针旋转封面 90°（当前 ${cov.rot}°）">↻ 右转</button><button type="button" class="cover-tool ${cov.mirror ? 'on' : ''}" data-covermirror="${c.id}" title="左右镜像封面（当前${cov.mirror ? '已' : '未'}镜像）">⇋ 镜像</button><span class="cover-state">${cov.rot}°${cov.mirror ? ' · 已镜像' : ''}</span></div>
      ${coverEditor}</div>
    </div>
    <div class="detail-info">
      ${editBar}${titleEditor}${pickBar}
      ${window.IceDayJmTag?.detailFieldHtml ? window.IceDayJmTag.detailFieldHtml(c) : ''}
      <div class="field"><label>原作</label><div class="field-values">${chips(c.works, 'works')}</div></div>
      <div class="field"><label>登场人物</label><div class="field-values">${chips(c.characters, 'characters')}</div></div>
      <div class="field"><label>分类标签</label><div class="field-values">${editing
        ? chips(c.tags, 'tags')
        : isBundle ? tags.map(t => bundleChip(t, 'tags')).join('') + '<span class="chip add" data-addfield="tags">+</span>'
        : shown.map(t => delChip(t, 'tags')).join('') + '<span class="chip add" data-addfield="tags">+</span>'
          + (tags.length > DETAIL_TAGS_SHOWN ? `<button type="button" class="chip all" id="toggleTags">${state.showAllTags ? '收起' : '显示全部'}</button>` : '')}</div></div>
      <div class="field"><label>作者</label><div class="field-values">${chips(c.authors, 'authors')}</div></div>
      ${progressBlock}
      <div class="detail-actions">
        ${c.isBundle ? `<button class="btn primary" id="bundlePick" title="按合集编纂顺序从第 1 部读起，读完自动接下一部">顺序播放（共 ${bundleItems.length} 部）</button>
          <button class="btn" id="bundleEdit">编辑合集</button>
          <button class="btn danger" id="bundleDissolve">解散合集</button>`
        : c.lost ? '<button class="btn" disabled>无法阅读（已失联）</button>'
        : `<button class="btn primary" data-read="${c.id}">${hasProgress ? `继续阅读 · 第 ${prog + 1} 页` : '开始阅读'}</button>
          ${!c.inBundleId ? '<button class="btn" id="makeBundle">制作合集</button>' : ''}
          ${c.path ? `<button class="btn path-btn" id="openLocalPath" title="${esc(c.path)}">本地路径</button>` : ''}
          ${window.IceDayJmTag?.detailActionHtml ? window.IceDayJmTag.detailActionHtml(c) : ''}
          <button class="btn danger" id="delComic">删除作品</button>`}
      </div>
      ${c.description ? `<div class="description">${esc(c.description)}</div>` : '<div class="description" style="color:#bbb">暂无叙述。</div>'}
      <div class="detail-sep"></div>
      ${reviewBoxHtml(c)}
    </div>
    ${c.isBundle ? `<div class="detail-parts">${bundlePart}</div>` : ''}
  </div>` + viewRecommendations();
}

/** 详情页「清空进度」：从书库记录与界面一起归零，下次进入从第 1 页开始。 */
async function clearReadProgress(id) {
  try {
    await api('/api/comics/' + encodeURIComponent(id) + '/progress', { method: 'POST', body: { clear: true } });
    if (state.view === 'detail' && state.detail?.id === id) await go('detail', { comicId: id }, true);
    toast('阅读进度已清空');
  } catch (e) { toast('清空失败：' + (e.message || '未知错误')); }
}

/* ---------------- 详情：静默刷新 ----------------
 * 阅读器是覆盖层，退出时底层详情 DOM 不会重绘；进度/收藏/评分写到后端后，
 * 界面仍停留在进入详情那一刻的旧数据，必须再点一次按钮才刷新。
 * 这里统一做「只重拉数据 + 重绘详情区」，不动导航栈 / 页码 / 推荐批次 / 滚动位置。 */
let detailRefreshToken = 0;
async function refreshDetail(opts = {}) {
  if (state.view !== 'detail' || !state.comicId) return null;
  // 编辑模式有未保存草稿：自动刷新一律跳过；只有用户手动点刷新才提示。
  if (state.detailEditing) {
    if (opts.manual) toast('请先完成编辑或放弃修改，再刷新详情');
    return null;
  }
  // 自动刷新时若正在输入（书评/标签），别抢焦点、别重建输入框。
  if (!opts.manual) {
    const a = document.activeElement;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) return null;
    const ov = $('#overlay');
    if (ov && !ov.hidden) return null;
    if (reader) return null;
  }
  const id = state.comicId;
  const token = ++detailRefreshToken;
  // 先收拢正在输入的书评草稿，重绘后原样填回；只认当前作品的输入框。
  const draftBox = $('#reviewText');
  if (draftBox && state.reviewDraftFor === id) state.reviewDraft = draftBox.value;
  try {
    const detail = await api('/api/comics/' + encodeURIComponent(id));
    // 期间切走了作品或界面、或有更新的刷新请求，丢弃这次结果。
    if (token !== detailRefreshToken || state.view !== 'detail' || state.comicId !== id) return null;
    // 合集成员变更等边界：交给正常导航流程处理，这里不擅自跳转。
    if (detail.bundleInfo?.id && detail.bundleInfo.id !== id && !state.fromBundle) {
      return go('detail', { comicId: detail.bundleInfo.id }, true);
    }
    const content = $('#content');
    const sc = content.scrollTop;
    state.detail = detail;
    content.innerHTML = viewDetail();
    state.reviewDraftFor = id;
    content.scrollTop = sc; // 保留用户当前滚动位置
    // 详情是整块重建的：卡片封面是 data-src，必须重新登记懒加载，
    // 否则相似推荐里所有封面都停在空白（阅读后 refreshDetail 走的就是这条路径）。
    setupCoverLoading();
    setupRecommendCarousel();
    setupBundleCarousel();
    adaptWideCover();
    setupDetailEdit();
    renderNav(); // 收藏数等左栏徽标可能变化
    if (opts.manual) toast('详情已刷新');
    return detail;
  } catch (e) {
    if (opts.manual) toast('刷新失败：' + (e.message || '未知错误'));
    return null; // 自动刷新静默失败，不打扰用户
  }
}
