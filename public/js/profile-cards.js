/* IceDay 前端 · profile-cards.js
 * 个人中心：展柜网格列数计算与精选/收藏/书评卡片渲染。由 profile.js 拆分而来。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

function profileFavGridCols(n) {
  if (!(n > 0)) return 6;
  const rows = Math.max(1, Math.ceil(n / 7));
  return Math.max(1, Math.ceil(n / rows));
}
/** 我的收藏格子（展示态与编辑态局部刷新共用）。 */
function favoriteGridHtml(list) {
  const cols = profileFavGridCols(list.length);
  return `<div class="profile-fav-row" style="--pfav-cols:${cols}">${list.map(c => `
    <button type="button" class="profile-fav ${c.harmonyExempt ? 'harmony-exempt' : ''}" data-detail="${esc(c.id)}">
      <span class="profile-fav-cover">${c.coverUrl ? `<img data-src="${esc(c.coverUrl)}" alt="">` : '<i>无封面</i>'}</span>
      <b>${esc(c.title)}</b>
    </button>`).join('')}</div>`;
}
/** 精选展柜列数：按已选数量决定列数，8 部铺成 4×2 填满每一排。 */
function profileFeaturedGridCols(n) {
  return ({ 1: 1, 2: 2, 3: 3, 4: 4, 5: 3, 6: 3, 7: 4, 8: 4 })[n] || 4;
}
/** 精选展柜内容（展示态用）。 */
function featuredGridHtml(featured, emptyHint) {
  if (!featured.length) return `<div class="profile-empty">${esc(emptyHint)}</div>`;
  const fpCols = profileFeaturedGridCols(featured.length);
  return `<div class="profile-featured-grid" style="--fp-cols:${fpCols}">${featured.map(c => `
    <button type="button" class="profile-featured ${c.harmonyExempt ? 'harmony-exempt' : ''}" data-detail="${esc(c.id)}" title="${esc(c.title)}">
      <span class="profile-featured-cover">${c.coverUrl ? `<img data-src="${esc(c.coverUrl)}" alt="">` : '<i>无封面</i>'}</span>
      <b>${esc(c.title)}</b>
    </button>`).join('')}</div>`;
}
/** 我的书评卡片（展示态与编辑态共用）：cornerHtml 非空时在右上角叠一个角标按钮（编辑态用）；
 *  editing=true 时卡片不再跳作品详情（点角标/空白只改草稿，避免误点离开编辑态）。 */
function profileReviewCardHtml(r, i, cornerHtml = '', editing = false) {
  const cover = r.comic?.coverUrl
    ? `<img class="profile-review-cover" data-src="${esc(r.comic.coverUrl)}" alt="">`
    : '<span class="profile-review-cover profile-review-nocover">无封面</span>';
  const detailId = !editing && r.comic?.id ? String(r.comic.id) : '';
  const detailLabel = r.comic?.title ? `查看作品详情：${r.comic.title}` : '';
  const mediaAttrs = detailId
    ? ` data-detail="${esc(detailId)}" title="${esc(detailLabel)}" aria-label="${esc(detailLabel)}"`
    : ' data-detail="" aria-disabled="true"';
  const titleAttrs = detailId ? ` data-detail="${esc(detailId)}"` : '';
  const date = r.updatedAt ? '编辑于 ' + esc(String(r.updatedAt).slice(0, 10)) : esc(String(r.createdAt || '').slice(0, 10));
  const excerpt = String(r.text || '').trim();
  return `<article class="profile-review-card ${r.comic?.harmonyExempt ? 'harmony-exempt' : ''}" style="--i:${i}">
    <button type="button" class="profile-review-media"${mediaAttrs}>${cover}</button>
    <div class="profile-review-body">
      <div class="profile-review-head">
        <button type="button" class="profile-review-title"${titleAttrs}>${esc(r.comic?.title || '未知作品')}</button>
        <div class="profile-review-meta">${date}</div>
      </div>
      <div class="profile-review-comment">
        <span class="profile-review-quote" aria-hidden="true">“</span>
        <p class="profile-review-text">${esc(excerpt || '（未填写书评正文）')}</p>
      </div>
    </div>
    ${cornerHtml}
  </article>`;
}
/** 我的书评列表（两列参差堆叠）：展示态用（editing=true 时卡片不跳详情，C 套编辑态用）。 */
function reviewListHtml(shown, editing = false) {
  const cols = [[], []];
  shown.forEach((r, i) => cols[i % 2].push(profileReviewCardHtml(r, i, '', editing)));
  return `<div class="profile-review-list">
    <div class="profile-review-col">${cols[0].join('')}</div>
    <div class="profile-review-col profile-review-col--offset">${cols[1].join('')}</div>
  </div>`;
}
