/* IceDay 前端 · profile.js
 * 个人中心：主视图、顶栏头像与滚动定格。由原 profile.js 拆分后保留。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

function fmtReadSeconds(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.floor(s / 60)} 分钟`;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

/* 个人中心：参考 Steam 展柜布局 —— 顶部资料卡 + 主栏展柜堆叠 + 右侧信息栏。
 * 展柜标题统一用 .showcase-head（渐变背景衬托、文字左对齐）；
 * 「我的书评 / 我的收藏」只换标题，下面的内容保持原样。 */
const SHOWCASE_ICONS = {
  book: '<path d="M12 6c-2-1.4-5-2-8-2v14c3 0 6 .6 8 2 2-1.4 5-2 8-2V4c-3 0-6 .6-8 2z"/><path d="M12 6v14"/>',
  heart: '<path d="M20.8 5.6a5 5 0 0 0-7.1 0L12 7.3l-1.7-1.7a5 5 0 0 0-7.1 7.1L12 21l8.8-8.3a5 5 0 0 0 0-7.1z"/>',
  quote: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>',
  star: '<path d="M12 3l2.7 5.6 6.3.9-4.5 4.4 1 6.1L12 17l-5.5 3 1-6.1L3 9.5l6.3-.9z"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'
};
function showcaseHead(title, tools = '') {
  return `<div class="showcase-head"><h2>${esc(title)}</h2><div class="showcase-tools">${tools}</div></div>`;
}
/* 滚动时把头像和名字定格在内容区顶部：只在资料横幅滚出视口后显示。 */
function updateProfileSticky() {
  const bar = $('#profileSticky'), hero = $('.profile-hero');
  if (!bar || !hero) return;
  const host = $('#content')?.getBoundingClientRect().top ?? 0;
  bar.classList.toggle('show', hero.getBoundingClientRect().bottom <= host + 8);
}
document.addEventListener('scroll', updateProfileSticky, true);
/* 顶栏头像与名字：有自定义头像就显示图片，否则退回首字母。 */
function applyTopAvatar(u) {
  const el = $('#avatar'); if (!el) return;
  const name = u?.name || '本地用户';
  if (u?.avatar) el.innerHTML = `<img src="${esc(u.avatar)}" alt="">`;
  else el.textContent = name.slice(0, 1).toUpperCase();
  el.title = name;
}
/* 头像裁剪的常用设定（用户可在裁剪弹窗里改；记住上一次选择）。
 * size：输出边长像素；quality：JPEG 质量；zoom：初始缩放（相对「完整放下」）。 */
function viewProfile() {
  const p = state.profile, u = p.user || {}, st = p.stats || {};
  const ed = state.profileEdit || null;
  const editing = !!ed;
  const name = editing ? String(ed.name || '') : (u.name || '本地用户');
  const signature = editing ? String(ed.signature || '') : String(u.signature || '').trim();
  const avatar = editing ? String(ed.avatar || '') : String(u.avatar || '');
  const avatarText = nm => esc(String(nm || '').trim().slice(0, 1).toUpperCase() || '本');
  const avatarHtml = av => av ? `<img src="${esc(av)}" alt="">` : avatarText(name || '本地用户');
  const reviews = p.reviews || [], favorites = p.favorites || [], featured = p.featured || [];
  const comics = Number(st.comics) || 0, favCount = favorites.length, reviewCount = reviews.length;
  const rs = st.readStats || {}, readSeconds = Number(rs.seconds) || 0, readPages = Number(rs.pages) || 0;
  /* 我的书评：展示态按已保存的 reviewShow 展示（最多 10 条，未设置 / 无效则默认最新 10 条）；
     编辑态按草稿实时展示。 */
  const savedShown = Array.isArray(u.reviewShow) ? profileShownReviews(u.reviewShow, reviews) : [];
  const shownReviews = editing
    ? profileEditShownReviews(ed, reviews)
    : (savedShown.length ? savedShown : reviews.slice(0, PROFILE_REVIEW_SHOW_MAX));
  /* 我的收藏：展示态按已保存的 favShow 展示（最多 12 部，未设置 / 无效则默认最近 12 部）；
     编辑态按草稿实时展示。 */
  const savedShownFav = Array.isArray(u.favShow) ? profileShownFavorites(u.favShow, favorites) : [];
  const shownFavorites = editing
    ? profileEditShownFavorites(ed, favorites)
    : (savedShownFav.length ? savedShownFav : favorites.slice(0, PROFILE_FAV_SHOW_MAX));
  const featList = editing ? ed.featured : featured;
  const editShowStyle = editing ? profileShowcaseStyle() : '';
  const featuredHtml = `<section class="profile-section showcase profile-featured-section">
    ${showcaseHead('精选', editing ? profileShowcaseToolsHtml('feat', ed, favorites) : '')}
    <div id="featuredBody">${editing ? profileFeaturedBodyHtml(ed) : featuredGridHtml(featList, '还没有精选作品，点「编辑个人资料」挑选')}</div>
    ${editing && editShowStyle === '3' ? `<div id="peWallFeat">${profileWallHtml('feat', ed, favorites, null)}</div>` : ''}
  </section>`;
  const reviewsHtml = `<section class="profile-section showcase">
    ${showcaseHead('我的书评', editing ? profileReviewToolsHtml(ed, reviews) : '')}
    <div id="reviewsBody">${editing ? profileReviewBodyHtml(ed, reviews) : (reviews.length
      ? (shownReviews.length ? reviewListHtml(shownReviews) : '<div class="profile-empty">未选择展示的书评</div>')
      : '<div class="profile-empty">还没有写过书评</div>')}</div>
    ${editing ? `<div id="prOverlayHost">${profileReviewOverlayHtml(ed, reviews)}</div>` : ''}
  </section>`;
  const asideHtml = `<aside class="profile-aside">
    <div class="aside-card">
      <div class="aside-title">历史数据</div>
      <div class="aside-rows">
        <div><span>作品</span><b>${esc(comics)}</b></div>
        <div><span>书评</span><b>${esc(reviewCount)}</b></div>
        <div><span>收藏</span><b>${esc(favCount)}</b></div>
        <div><span>阅读时长</span><b class="aside-val-text">${esc(fmtReadSeconds(readSeconds))}</b></div>
        <div><span>阅读页数</span><b>${esc(readPages)}</b></div>
      </div>
    </div>
    <div class="aside-card">
      <div class="aside-title">最近书评</div>
      ${reviews.length ? `<div class="aside-reviews">${reviews.slice(0, 10).map(r => `
        <button type="button" class="aside-review" data-detail="${esc(r.comic?.id || '')}">
          <b>${esc(r.comic?.title || '未知作品')}</b>
          <small>${r.updatedAt ? '编辑 ' + esc(String(r.updatedAt).slice(0, 10)) : esc(String(r.createdAt || '').slice(0, 10))}</small>
          <span class="aside-review-text">${esc(String(r.text || '').trim() || '（未填写书评正文）')}</span>
        </button>`).join('')}</div>` : '<div class="aside-empty">暂无书评</div>'}
    </div>
  </aside>`;
  const avatarTop = avatarHtml(avatar);
  const heroAvatar = editing
    ? `<div class="profile-avatar-wrap">
        <div class="profile-hero-avatar" id="heroAvatar">${avatarTop}</div>
        <div class="profile-avatar-tools">
          <button type="button" class="profile-avatar-edit-btn" id="peAvatarEdit" title="更换头像">编辑</button>
          <button type="button" class="profile-avatar-edit-btn" id="peAvatarHistoryBtn" title="选择历史头像" aria-expanded="false">历史</button>
          <button type="button" class="profile-avatar-edit-btn" id="peAvatarClear" title="恢复默认头像"${avatar ? '' : ' hidden'}>移除</button>
        </div>
      </div>
      <input type="file" id="peAvatarFile" accept="image/*" hidden>`
    : `<div class="profile-hero-avatar">${avatarTop}</div>`;
  const heroName = editing
    ? `<input type="text" class="profile-edit-name" id="peName" maxlength="40" value="${esc(ed.name || '')}" placeholder="名字" autocomplete="off">
       <textarea class="profile-edit-sig" id="peSignature" rows="1" maxlength="${PROFILE_SIGNATURE_MAX}" placeholder="写一句个性签名（最多 ${PROFILE_SIGNATURE_MAX} 字）" autocomplete="off">${esc(String(ed.signature || '').replace(/\r?\n+/g, ' ').slice(0, PROFILE_SIGNATURE_MAX))}</textarea>
       <div class="profile-edit-sig-tools">
         <span class="profile-edit-sig-count" id="peSigCount">0 / ${PROFILE_SIGNATURE_MAX}</span>
         <button type="button" class="profile-edit-sig-clear" id="peSigClear" title="清空当前输入的个性签名">清空</button>
       </div>`
    : `<h1>${esc(name)}</h1>${signature ? `<span class="profile-signature">${esc(signature)}</span>` : ''}`;
  const heroSide = editing
    ? `<div class="profile-hero-side editing">
        <button type="button" class="btn small" id="peCancel">取消</button>
        <button type="button" class="btn small primary" id="peSave">保存</button>
      </div>`
    : `<div class="profile-hero-side"><button type="button" class="btn small" id="editProfile">编辑个人资料</button></div>`;
  setTimeout(updateProfileSticky, 0);
  return `<div class="profile-page">
    <div class="profile-sticky" id="profileSticky">
      <div class="profile-sticky-inner">
        <div class="profile-sticky-avatar" id="stickyAvatar">${avatarTop}</div>
        <b class="profile-sticky-name" id="stickyName">${esc(editing ? (ed.name || '本地用户') : name)}</b>
      </div>
    </div>
    <div class="profile-columns">
      <div class="profile-primary">
      <header class="profile-hero">
        ${heroAvatar}
        <div class="profile-hero-info">
          <div class="profile-hero-name">${heroName}</div>
        </div>
        ${heroSide}
      </header>
      ${editing ? `<section class="avatar-history-panel" id="peAvatarHistory"${ed.avatarHistoryOpen ? '' : ' hidden'}>
        <div class="avatar-history-head"><b>历史头像</b><span class="avatar-history-count" id="peAhCount"></span></div>
        <div class="avatar-history-grid" id="peAhGrid"></div>
        <div class="avatar-history-hint">点选缩略图即可预览替换，点右上角「保存」后生效；每次换头像并保存，用过的头像会自动记录在这里（最多 ${PROFILE_AVATAR_HISTORY_MAX} 张）。</div>
      </section>` : ''}
      <div class="profile-main">
        ${featuredHtml}
        ${reviewsHtml}
        <section class="profile-section profile-favorites-section showcase">
          ${showcaseHead('我的收藏', editing ? profileShowcaseToolsHtml('fav', ed, favorites) : '')}
          <div id="favoritesBody">${editing ? profileFavoritesBodyHtml(ed, favorites) : (favorites.length
            ? (shownFavorites.length ? favoriteGridHtml(shownFavorites) : '<div class="profile-empty">未选择展示的收藏</div>')
            : '<div class="profile-empty">还没有收藏作品</div>')}</div>
          ${editing && editShowStyle === '3' ? `<div id="peWallFav">${profileWallHtml('fav', ed, favorites, favorites)}</div>` : ''}
        </section>
        ${editing ? `<div id="peOverlayHost">${profileShowcaseOverlayHtml(ed, favorites)}</div>` : ''}
      </div>
      </div>
      ${asideHtml}
    </div>
  </div>`;
}
