/* IceDay 前端 · detail.js：作品详情页（书评、详情刷新、进度、清空进度）。 */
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
/* 章节目录分页（方案 C）：数字宫格按实际面板宽高排布，固定高度不滚动，
   底部分页看其余章节；数字标签取章节名里的编号并补零到话数位数；无编号命名回退为 1-based 序号。 */
const CHAPTER_ITEM_H = 30, CHAPTER_GAP = 6;
let CHAPTER_PAGE_SIZE = 100; // 默认 10 列 × 10 行，渲染后按面板实测尺寸校正
let chapterPanelApi = null;  // 供 syncChapterPanelSize 动态改每页话数并重绘
function chapterLabelText(name, i, digits) {
  const m = String(name || '').match(/\d+/);
  return (m ? m[0] : String(i + 1)).padStart(digits, '0');
}
function chapterItemHtml(ch, i, digits, isCurrent) {
  return `<button type="button" class="chapter-item${isCurrent ? ' current' : ''}" data-chapter="${ch.start}" title="${esc(ch.name)} · ${ch.count} 页${isCurrent ? ' · 当前进度' : ''}">${esc(chapterLabelText(ch.name, i, digits))}</button>`;
}
function chapterRangeText(from, to, total, digits) {
  return `${String(from + 1).padStart(digits, '0')}–${String(to).padStart(digits, '0')} / ${total}`;
}
/* 所有作品详情「分类标签」折叠：按真实渲染行数最多 3 行，超出则隐藏多余 chip，
 *  并让「显示全部」按钮落在第 3 行最后；点它展开全量、再点收起。
 *  展开态按作品 id 记忆，切换到另一部作品时默认收起。 */
const DETAIL_TAGS_LINES = 3;

function viewDetail() {
  const c = state.detail;
  const cov = coverState(c);
  const isBundle = !!c.isBundle;
  if (state.showAllTagsFor !== c.id) {
    state.showAllTags = false;
    state.showAllTagsFor = c.id;
  }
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
  // 普通作品与合集统一按真实渲染行数折叠到 3 行（见 setupDetailTagsFold）；
  // 这里渲染全部 chip，折叠只给多余元素加 hidden，不动 DOM 与事件委托。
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
    ? `<button class="detail-fav" disabled title="${c.inRecycle ? '回收站里的作品无法收藏，先还原到书库' : '失联作品无法收藏'}"><span class="heart">♡</span><span>收藏</span></button>`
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
  // 阅读进度：普通作品记 0-based 物理页索引，切片作品显示时映射为逻辑页；合集由后端派生 bundleProgress。
  const progRaw = Math.max(0, Number(c.progress) || 0);
  const prog = window.IceDaySlices.physicalToLogical(c, progRaw);
  const progTotal = Number(c.logicalPageCount || c.pageCount) || 0;
  const bp = isBundle ? (c.bundleProgress || null) : null;
  const hasProgress = isBundle ? !!bp : (c.canRead && prog > 0 && progTotal > 0);
  const progPct = isBundle
    ? (bp ? Math.min(100, Math.max(1, Number(bp.percent) || 1)) : 0)
    : (hasProgress ? Math.min(100, Math.max(1, Math.round((prog + 1) / progTotal * 100))) : 0);
  const progressBlock = hasProgress ? (isBundle
    ? `<div class="detail-progress">
      <div class="dp-head"><span class="dp-label">阅读进度</span><b class="dp-count">第 ${bp.order} / ${bp.total} 部${bp.pages ? ` · 第 ${bp.page + 1} / ${bp.pages} 页` : ''}</b></div>
      <div class="dp-title" title="${esc(bp.title)}">${esc(bp.title)}</div>
      <div class="dp-track"><div class="dp-fill" style="width:${progPct}%"></div></div>
      <div class="dp-actions"><button class="btn small" data-bundlefromstart="${esc(c.id)}">从头开始</button>
        <button class="btn small" data-clearprogress="${esc(c.id)}">清空进度</button>
        ${bp.lastRead ? `<span class="dp-last">上次阅读 ${esc(String(bp.lastRead).slice(0, 10))}</span>` : ''}</div>
    </div>`
    : `<div class="detail-progress">
      <div class="dp-head"><span class="dp-label">阅读进度</span><b class="dp-count">第 ${prog + 1} / ${progTotal} 页</b></div>
      <div class="dp-track"><div class="dp-fill" style="width:${progPct}%"></div></div>
      <div class="dp-actions"><button class="btn small" data-readfrom0="${esc(c.id)}">从头开始</button>
        <button class="btn small" data-clearprogress="${esc(c.id)}">清空进度</button>
        ${c.lastRead ? `<span class="dp-last">上次阅读 ${esc(String(c.lastRead).slice(0, 10))}</span>` : ''}</div>
    </div>`) : '';
  // 编辑模式开关：去掉「编辑模式」四字，仅保留编辑图标 / 完成编辑。
  const editToggle = `<button type="button" class="detail-edit-title ${editing ? 'on' : ''}" id="detailEditToggle" title="${editing ? '退出编辑模式（放弃未保存的修改）' : '编辑作品名、封面大小与标签'}">${editing ? '✓ 完成编辑' : '✎'}</button>`;
  const editBar = '';
  // 作品名编辑框已并入顶部 .detail-title 原地编辑，不再单独占一行。
  const titleEditor = '';
  // 批量删除按钮组：全选（蓝色）/ 清空 / 删除所选三项，放在标题栏「收藏」右边，不再占用标签上方一行。
  const pickActions = editing ? `<div class="detail-pick-actions">
      <button class="btn primary small" id="detailPickAll">全选</button>
      <button class="btn small" id="detailPickNone">清空</button>
      <button class="btn danger small" id="detailPickDelete" ${pickedCount ? '' : 'disabled'}>删除所选</button></div>` : '';
  const resizeHandle = editing ? '<span class="cover-resize-handle" id="coverResizeHandle" title="拖动调整封面大小（左右方向）">↔</span>' : '';
  // 章节选择（方案 C）：多话作品在详情右侧常驻「章节目录」栏，与封面、信息并排三栏。
  // 5 列 × 8 行数字宫格，每页 40 话固定高度（不无限往下、不靠栏内滚动），底部分页翻看；
  // 高亮当前进度所在话并直接停在该页；顶部可输入话数前往。
  const chapters = Array.isArray(c.chapters) ? c.chapters : [];
  const curChapter = !isBundle && hasProgress && chapters.length > 1
    ? chapters.findIndex(ch => progRaw >= ch.start && progRaw < ch.start + ch.count) : -1;
  const chapterDigits = String(chapters.length).length;
  const chapterPages = Math.max(1, Math.ceil(chapters.length / CHAPTER_PAGE_SIZE));
  const startPage = curChapter >= 0 ? Math.floor(curChapter / CHAPTER_PAGE_SIZE) : 0;
  const pageFrom = startPage * CHAPTER_PAGE_SIZE;
  const pageTo = Math.min(chapters.length, pageFrom + CHAPTER_PAGE_SIZE);
  const showChapterSide = !isBundle && chapters.length > 1;
  const chapterSide = showChapterSide ? `<div class="detail-chapters" id="detailChapters" data-page="${startPage}">
      <div class="detail-chapters-head"><span class="detail-chapters-title">章节目录</span><span class="detail-chapters-meta">共 ${chapters.length} 话</span></div>
      <div class="chapter-jump-row">
        <label for="chapterJump">跳至</label>
        <input type="text" class="chapter-jump" id="chapterJump" inputmode="numeric" autocomplete="off" aria-label="输入话数跳转到对应章节">
        <span class="chapter-jump-unit">话</span>
        <button type="button" class="chapter-jump-go" id="chapterJumpGo">前往</button>
      </div>
      <div class="chapter-grid" id="chapterGrid">${chapters.slice(pageFrom, pageTo).map((ch, k) =>
        chapterItemHtml(ch, pageFrom + k, chapterDigits, pageFrom + k === curChapter)).join('')}</div>
      <div class="chapter-pager">
        <button type="button" class="chapter-page-btn" id="chapterPrev" aria-label="上一页章节"${startPage > 0 ? '' : ' disabled'}>‹</button>
        <span class="chapter-range" id="chapterRange">${chapterRangeText(pageFrom, pageTo, chapters.length, chapterDigits)}</span>
        <button type="button" class="chapter-page-btn" id="chapterNext" aria-label="下一页章节"${startPage < chapterPages - 1 ? '' : ' disabled'}>›</button>
      </div>
    </div>` : '';
  // 详情页只留一个「返回」：统一走导航历史栈，栈顶是什么就回什么
  // （搜索/列表 → 回那个界面；从另一部作品跳过来 → 回上一本详情）。
  return `<button class="detail-back" data-back>‹ 返回</button>
  <div class="detail-head ${c.harmonyExempt ? 'harmony-exempt' : ''}"><div class="detail-title" title="${esc(c.fullTitle || c.title)}">${editing
    ? `<input type="text" id="detailTitleInput" class="detail-title-input" maxlength="120" value="${esc(draft.title ?? c.title)}" placeholder="${isBundle ? '点击输入合集名' : '点击输入作品名'}" title="直接编辑${isBundle ? '合集名' : '作品名'}，点「完成编辑」保存" aria-label="${isBundle ? '合集名' : '作品名'}">`
    : esc(c.title)}
    ${c.altTitle ? `<div class="detail-alt-title">${esc(c.altTitle)}</div>` : ''}</div>
    <div class="detail-head-actions">${editToggle}${favBtn}${pickActions}</div></div>
  ${c.lost ? (c.inRecycle
    ? `<div class="lost-banner recycle-banner">已移入回收站：文件夹仍在 <b>delete/</b> 里，可以直接阅读，也可以点「本地路径」在文件夹中查看；需要放回书库时点「还原到书库」。</div>`
    : `<div class="lost-banner">关联漫画已失联：本地文件夹已移入回收站，书评保留。可在左栏「回收站」一键还原，或彻底清空释放磁盘空间。</div>`) : ''}
  ${inBundle}
  <div class="detail ${coverClass(c)}${c.isBundle ? ' has-bundle' : ''}${chapterSide ? ' has-chapters' : ''}${editing ? ' editing' : ''}${effW ? ' custom-w' : ''}${c.harmonyExempt ? ' harmony-exempt' : ''}" style="${coverStyle(c)}${widthStyle}">
    <div class="detail-cover">${c.lost && !c.canRead ? '<div class="detail-lost">关联漫画已失联</div>'
      : c.isBundle ? (() => {
        const imgs = (c.bundleCovers || []).slice(0, 5);
        const full = c.bundleFullCovers || [];
        return imgs.length ? `<div class="bundle-stack detail-stack">${imgs.map((src, i) => `<img class="bundle-sheet sheet-${i}" src="${full[i] || src}" alt="">`).join('')}<span class="bundle-badge">${c.bundleCount || imgs.length} 部</span></div>` : (c.coverUrl ? `<img src="${c.coverFullUrl || c.coverUrl}" alt="">` : '<div class="detail-nocover">无封面</div>');
      })()
      : (c.coverUrl ? `<img src="${c.coverFullUrl || c.coverUrl}" alt="">` : '<div class="detail-nocover">无封面</div>')}
      ${resizeHandle}
      <div class="cover-foot">${c.isBundle ? `${bundleItems.length} 部作品` : `${c.chapters?.length || 1} 个章节`} · 共 ${c.logicalPageCount || c.pageCount} 页
      <div class="cover-tools"><button type="button" class="cover-tool" data-coverrotate="${c.id}" data-coverdir="left" title="逆时针旋转封面 90°（当前 ${cov.rot}°）">↺ 左转</button><button type="button" class="cover-tool" data-coverrotate="${c.id}" data-coverdir="right" title="顺时针旋转封面 90°（当前 ${cov.rot}°）">↻ 右转</button><button type="button" class="cover-tool ${cov.mirror ? 'on' : ''}" data-covermirror="${c.id}" title="左右镜像封面（当前${cov.mirror ? '已' : '未'}镜像）">⇋ 镜像</button><span class="cover-state">${cov.rot}°${cov.mirror ? ' · 已镜像' : ''}</span></div>
      </div>
    </div>
    <div class="detail-info">
      ${editBar}${titleEditor}
      ${window.IceDayJmTag?.detailFieldHtml ? window.IceDayJmTag.detailFieldHtml(c) : ''}
      <div class="field" data-tagfield="works"><label>原作</label><div class="field-values">${chips(c.works, 'works')}</div></div>
      <div class="field" data-tagfield="characters"><label>登场人物</label><div class="field-values">${chips(c.characters, 'characters')}</div></div>
      <div class="field" data-tagfield="tags"><label>分类标签</label>${editing
        ? `<div class="field-values">${chips(c.tags, 'tags')}</div>`
        : `<div class="field-values detail-tags" id="detailTags">${tags.map(t => isBundle ? bundleChip(t, 'tags') : delChip(t, 'tags')).join('')}<span class="chip add" data-addfield="tags">+</span><button type="button" class="chip all detail-tags-toggle" id="toggleTags" hidden>${state.showAllTags ? '收起' : '显示全部'}</button></div>`}</div>
      <div class="field" data-tagfield="authors"><label>作者</label><div class="field-values">${chips(c.authors, 'authors')}</div></div>
      ${progressBlock}
      <div class="detail-actions">
        ${c.isBundle ? `<button class="btn primary" id="bundlePick" title="${bp ? `从上次读到的第 ${bp.order} 部继续按合集顺序播放` : '按合集编纂顺序从第 1 部读起，读完自动接下一部'}">${bp ? `继续阅读 · 第 ${bp.order} 部${bp.pages ? ` · 第 ${bp.page + 1} 页` : ''}` : `顺序播放（共 ${bundleItems.length} 部）`}</button>
          <button class="btn" id="bundleSelect" title="从合集里挑一部直接开始阅读，之后按编纂顺序接着读">选集播放</button>
          <button class="btn" id="bundleEdit">编辑合集</button>
          <button class="btn danger" id="bundleDissolve">解散合集</button>`
        : c.lost && !c.canRead ? '<button class="btn" disabled>无法阅读（已失联）</button>'
        : c.inRecycle ? `<button class="btn primary" data-read="${c.id}">${hasProgress ? `继续阅读 · 第 ${prog + 1} 页` : '开始阅读'}</button>
          ${(c.localPath || c.path) ? `<button class="btn path-btn" id="openLocalPath" title="${esc(c.localPath || c.path)}">本地路径</button>` : ''}
          <button class="btn" data-restore="${esc(c.id)}" title="把文件夹移回原书库，恢复书库展示">还原到书库</button>
          <button class="btn danger" data-purge="${esc(c.id)}" title="永久删除 delete/ 里的文件夹与记录">彻底删除</button>`
        : `<button class="btn primary" data-read="${c.id}">${hasProgress ? `继续阅读 · 第 ${prog + 1} 页` : '开始阅读'}</button>
          ${c.inBundleId ? '' : '<button class="btn" id="makeBundle">制作合集</button>'}
          ${(c.localPath || c.path) ? `<button class="btn path-btn" id="openLocalPath" title="${esc(c.localPath || c.path)}">本地路径</button>` : ''}
          ${window.IceDayJmTag?.detailActionHtml ? window.IceDayJmTag.detailActionHtml(c) : ''}
          ${window.IceDayEhentaiTag?.detailActionHtml ? window.IceDayEhentaiTag.detailActionHtml(c) : ''}
          ${window.IceDayDlsiteLink?.detailActionHtml ? window.IceDayDlsiteLink.detailActionHtml(c) : ''}
          <button class="btn danger" id="delComic">删除作品</button>`}
      </div>
      ${c.description ? `<div class="description">${esc(c.description)}</div>` : ''}
      <div class="detail-sep"></div>
      ${reviewBoxHtml(c)}
    </div>
    ${chapterSide}
    ${c.isBundle ? `<div class="detail-parts">${bundlePart}</div>` : ''}
  </div>`;
}

/** 详情页「清空进度」：从书库记录与界面一起归零，下次进入从第 1 页开始。 */
async function clearReadProgress(id) {
  try {
    await api('/api/comics/' + encodeURIComponent(id) + '/progress', { method: 'POST', body: { clear: true } });
    if (state.view === 'detail' && state.detail?.id === id) await go('detail', { comicId: id }, true);
    toast('阅读进度已清空');
  } catch (e) { toast('清空失败：' + (e.message || '未知错误')); }
}

/** 绑定详情右侧章节目录（每次详情渲染/刷新后调用）：
 *  ① 宫格按宽屏面板实测宽高排布（10 列 × 10 行左右），底部分页切换（不滚动长列表）；
 *  ② 当前话所在页默认打开；③ 输入话数回车或点「前往」，直接跳到该话开始阅读。 */
function setupChapterPanel() {
  const wrap = document.getElementById('detailChapters');
  if (!wrap) { chapterPanelApi = null; return; }
  const grid = document.getElementById('chapterGrid');
  const detail = state.detail || {};
  const chapters = Array.isArray(detail.chapters) ? detail.chapters : [];
  const total = chapters.length;
  if (!grid || !total) { chapterPanelApi = null; return; }
  const digits = String(total).length;
  let pageSize = CHAPTER_PAGE_SIZE;
  const pageCount = () => Math.max(1, Math.ceil(total / pageSize));
  const prog = Math.max(0, Number(detail.progress) || 0);
  const curChapter = !detail.isBundle && prog > 0
    ? chapters.findIndex(ch => prog >= ch.start && prog < ch.start + ch.count) : -1;
  let page = Math.min(pageCount() - 1, Math.max(0, Number(wrap.dataset.page) || 0));
  const prev = document.getElementById('chapterPrev');
  const next = document.getElementById('chapterNext');
  const range = document.getElementById('chapterRange');
  const paint = () => {
    const from = page * pageSize, to = Math.min(total, from + pageSize);
    grid.innerHTML = chapters.slice(from, to).map((ch, k) =>
      chapterItemHtml(ch, from + k, digits, from + k === curChapter)).join('');
    if (range) range.textContent = chapterRangeText(from, to, total, digits);
    if (prev) prev.disabled = page <= 0;
    if (next) next.disabled = page >= pageCount() - 1;
    wrap.dataset.page = String(page);
  };
  paint();
  if (prev) prev.onclick = () => { if (page > 0) { page--; paint(); } };
  if (next) next.onclick = () => { if (page < pageCount() - 1) { page++; paint(); } };
  const jump = document.getElementById('chapterJump');
  const go = () => {
    if (!jump || !wrap.isConnected) return;
    const raw = String(jump.value || '').trim();
    if (!raw) return;
    let idx = -1;
    const mRaw = raw.match(/\d+/); // 允许输入「161」或「第161话」
    if (mRaw) {
      const n = Number(mRaw[0]);
      // 优先按章节名里的数字匹配（如「第161话」）；无编号命名再按第 N 话序号兜底。
      idx = chapters.findIndex(ch => {
        const m = String(ch.name || '').match(/\d+/);
        return !!m && Number(m[0]) === n;
      });
      if (idx < 0 && n >= 1 && n <= total) idx = n - 1;
    }
    if (idx < 0) { toast(`未找到第 ${raw} 话`); return; }
    jump.blur();
    openReader(detail.id, Number(chapters[idx].start)).catch(x => toast(x.message || '打开失败'));
  };
  if (jump) jump.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
  const goBtn = document.getElementById('chapterJumpGo');
  if (goBtn) goBtn.onclick = go;
  chapterPanelApi = {
    /** 面板列数 / 每页话数变化时重排宫格，并尽量保持当前页首话不变 */
    resize(cols, nextSize) {
      if (cols > 0) grid.style.gridTemplateColumns = `repeat(${cols},minmax(0,1fr))`;
      else grid.style.removeProperty('grid-template-columns');
      if (nextSize === pageSize || nextSize <= 0) return;
      const first = page * pageSize;
      const anchor = first + Math.floor(pageSize / 2); // 尽量保持当前视野中部的章节仍在页内
      pageSize = nextSize;
      page = Math.min(pageCount() - 1, Math.floor(anchor / pageSize));
      paint();
    },
    getPage: () => page
  };
}

/** 章节目录框尺寸同步：宽度由 CSS 向右扩展一倍（左边缘不动、不挤作品详情），
 *  高度按「下边缘与发表书评按钮下边缘对齐」计算，再由实际可用高度决定每页话数。
 *  仅宽屏三栏常驻态生效；折叠态（≤1280 / wide-cover）恢复自然高度与自动列数。 */
function syncChapterPanelSize() {
  const wrap = document.getElementById('detailChapters');
  if (!wrap || !wrap.isConnected) return;
  const sticky = getComputedStyle(wrap).position === 'sticky';
  if (!sticky) {
    wrap.style.removeProperty('height');
    if (chapterPanelApi) chapterPanelApi.resize(0, 0);
    return;
  }
  const submit = document.getElementById('submitReview');
  if (!submit) return;
  const top = wrap.getBoundingClientRect().top;
  const targetBottom = submit.getBoundingClientRect().bottom;
  const h = Math.round(targetBottom - top);
  if (h < 240) return;
  wrap.style.height = h + 'px';
  const grid = document.getElementById('chapterGrid');
  if (!grid || !chapterPanelApi) return;
  // 计算面板内非宫格部分（内边距 + 边框 + 头部 + 跳转行 + 分页 + flex 间距）占用的高度
  const cs = getComputedStyle(wrap);
  const gap = parseFloat(cs.rowGap) || 10;
  const padV = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  const borderV = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
  let chrome = padV + borderV + gap * 3;
  for (const sel of ['.detail-chapters-head', '.chapter-jump-row', '.chapter-pager']) {
    const el = wrap.querySelector(sel);
    if (el) chrome += el.getBoundingClientRect().height;
  }
  const availH = Math.max(CHAPTER_ITEM_H + CHAPTER_GAP, h - chrome);
  const innerW = wrap.clientWidth - ((parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0));
  const cols = Math.max(5, Math.min(10, Math.floor((innerW + CHAPTER_GAP) / (46 + CHAPTER_GAP))));
  const rows = Math.max(4, Math.floor((availH + CHAPTER_GAP) / (CHAPTER_ITEM_H + CHAPTER_GAP)));
  chapterPanelApi.resize(cols, cols * rows);
}

/** 书评框 / 阅读进度框右边缘对齐上方标签区最右侧「+」的右边缘：
 *  量取标签添加按钮最右边界，写入信息栏 CSS 变量 --actions-w。
 *  标签过多时「+」会单独折到新行开头，此时它不能代表信息栏视觉宽度，回退到操作按钮行最右按钮；
 *  正常「+」与标签同行时仍严格对齐「+」，不改变既有口径。
 *  窗口缩放、标签/按钮变化时自动重算。 */
let detailInfoRowObs = null, detailInfoRowBound = false;
function syncDetailInfoWidth() {
  const info = document.querySelector('.detail-info');
  if (!info) return;
  const infoRect = info.getBoundingClientRect();
  const base = infoRect.left;
  let right = 0, addWrapped = false;
  for (const add of info.querySelectorAll('.chip.add[data-addfield]')) {
    const r = add.getBoundingClientRect();
    if (!r.width) continue;
    right = Math.max(right, r.right);
    // 同行存在其它标签、而「+」的顶边已越过所有标签的底边 → 「+」单独折到了新行
    const siblings = add.parentElement
      ? [...add.parentElement.querySelectorAll('.chip')].filter(el => el !== add && el.getBoundingClientRect().width)
      : [];
    if (siblings.length) {
      const maxBottom = Math.max(...siblings.map(el => el.getBoundingClientRect().bottom));
      if (r.top >= maxBottom - 2) addWrapped = true;
    }
  }
  if (!right || addWrapped) {
    const actions = info.querySelector('.detail-actions');
    if (actions) for (const b of actions.querySelectorAll('.btn')) {
      const r = b.getBoundingClientRect();
      if (r.width) right = Math.max(right, r.right);
    }
  }
  if (!right) { info.style.removeProperty('--actions-w'); return; }
  const w = Math.round(Math.max(120, Math.min(right, infoRect.right) - base));
  const next = w + 'px';
  if (info.style.getPropertyValue('--actions-w') !== next) info.style.setProperty('--actions-w', next);
}
/** 所有作品详情分类标签按真实行数折叠：量测每个子元素顶边分行，超过 3 行时
 *  从后往前隐藏多余 chip（只加 hidden，不销毁 DOM），直到「显示全部」落在第 3 行最后。
 *  展开态显示全部 chip，按钮停在最后一行末尾并变为「收起」；宽度对齐与事件委托不受影响。 */
function setupDetailTagsFold() {
  const box = document.getElementById('detailTags');
  const btn = document.getElementById('toggleTags');
  if (!box || !btn) return;
  const chips = [...box.querySelectorAll('.chip')].filter(el => el !== btn);
  // 先复原全部元素再量测，保证 resize / 展开切换都基于当前真实宽度
  for (const el of chips) el.hidden = false;
  btn.hidden = false;
  const rowsOf = () => {
    const items = [...box.children].filter(el => !el.hidden)
      .map(el => ({ el, r: el.getBoundingClientRect() }))
      .filter(x => x.r.width > 0 && x.r.height > 0)
      .sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left);
    const rows = [];
    for (const x of items) {
      const last = rows[rows.length - 1];
      if (last && Math.abs(x.r.top - last.top) < 6) last.items.push(x);
      else rows.push({ top: x.r.top, items: [x] });
    }
    return rows;
  };
  let rows = rowsOf();
  if (!state.showAllTags && rows.length > DETAIL_TAGS_LINES) {
    const reversed = [...chips].reverse();
    let guard = 0;
    while (guard++ <= chips.length) {
      rows = rowsOf();
      const btnRow = rows.findIndex(row => row.items.some(x => x.el === btn));
      if (rows.length <= DETAIL_TAGS_LINES && btnRow >= 0 && btnRow < DETAIL_TAGS_LINES) break;
      const lastChip = reversed.find(el => !el.hidden);
      if (!lastChip) break;
      lastChip.hidden = true;
    }
  }
  // 折叠态只要有 chip 被隐藏就必须显示「显示全部」；展开态超过 3 行才保留「收起」
  btn.hidden = state.showAllTags
    ? rows.length <= DETAIL_TAGS_LINES
    : !chips.some(el => el.hidden);
  btn.textContent = state.showAllTags ? '收起' : '显示全部';
}
function setupDetailInfoRow() {
  setupDetailTagsFold();
  syncDetailInfoWidth();
  syncChapterPanelSize();
  if (detailInfoRowObs) { detailInfoRowObs.disconnect(); detailInfoRowObs = null; }
  if (typeof ResizeObserver === 'function') {
    detailInfoRowObs = new ResizeObserver(() => { syncDetailInfoWidth(); syncChapterPanelSize(); });
    const info = document.querySelector('.detail-info');
    if (info) {
      detailInfoRowObs.observe(info);
      for (const el of info.querySelectorAll('.field-values, .detail-actions, #submitReview, .review-box, .review-view')) detailInfoRowObs.observe(el);
    }
  }
  if (!detailInfoRowBound) {
    detailInfoRowBound = true;
    let raf = 0;
    window.addEventListener('resize', () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; setupDetailTagsFold(); syncDetailInfoWidth(); syncChapterPanelSize(); });
    });
  }
}

/* ---------------- 详情：静默刷新 ----------------
 * 阅读器是覆盖层，退出时底层详情 DOM 不会重绘；进度/收藏写到后端后，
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
    // 刷新只就地重绘、不导航：成员详情即便带 bundleInfo 也留在当前分册，
    // 否则退出阅读器/窗口回焦都会把从合集点进来的分册页跳回合集页。
    // 外部入口进成员详情的重定向由 render() 的 fromBundle 守卫负责。
    const content = $('#content');
    const sc = content.scrollTop;
    state.detail = detail;
    content.innerHTML = viewDetail() + (state.recommend ? viewRecommendations() : '');
    state.reviewDraftFor = id;
    content.scrollTop = sc; // 保留用户当前滚动位置
    // 详情是整块重建的：卡片封面是 data-src，必须重新登记懒加载，
    // 否则相似推荐里所有封面都停在空白（阅读后 refreshDetail 走的就是这条路径）。
    setupCoverLoading();
    setupRecommendCarousel();
    setupBundleCarousel();
    adaptWideCover();
    setupDetailEdit();
    setupChapterPanel();
    setupDetailInfoRow();
    renderNav(); // 收藏数等左栏徽标可能变化
    if (opts.manual) toast('详情已刷新');
    return detail;
  } catch (e) {
    if (opts.manual) toast('刷新失败：' + (e.message || '未知错误'));
    return null; // 自动刷新静默失败，不打扰用户
  }
}
