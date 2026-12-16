/* IceDay 前端 · profile.js
 * 个人中心：资料编辑、头像裁切、统计橱窗。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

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
function showcaseIcon(kind) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SHOWCASE_ICONS[kind] || SHOWCASE_ICONS.star}</svg>`;
}
function showcaseHead(title, note = '') {
  return `<div class="showcase-head"><h2>${esc(title)}</h2>${note ? `<span>${esc(note)}</span>` : ''}</div>`;
}
/* 顶栏头像与名字：有自定义头像就显示图片，否则退回首字母。 */
function applyTopAvatar(u) {
  const el = $('#avatar'); if (!el) return;
  const name = u?.name || '本地用户';
  if (u?.avatar) el.innerHTML = `<img src="${esc(u.avatar)}" alt="">`;
  else el.textContent = name.slice(0, 1).toUpperCase();
  el.title = name;
}
/* 本地图片居中裁正方形并压成小 JPEG dataURL，直接随库文件持久化，不依赖原图路径。 */
function squareImageDataUrl(file, size = 256) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('读取图片失败'));
    fr.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('不是有效的图片文件'));
      img.onload = () => {
        const s = Math.min(img.width, img.height);
        const c = document.createElement('canvas'); c.width = c.height = size;
        c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
        resolve(c.toDataURL('image/jpeg', 0.86));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}
/* 编辑个人资料：只开放头像、名字、个性签名，改完原地刷新个人中心，不跳设置页。 */
function openProfileEditor() {
  const u = state.profile?.user || state.boot.user || {};
  const name = u.name || '本地用户', sig = u.signature || '';
  let avatar = u.avatar || '';
  const preview = () => {
    const n = ($('#peName')?.value || '').trim() || '本地用户';
    const el = $('#peAvatar'); if (!el) return;
    el.innerHTML = avatar ? `<img src="${esc(avatar)}" alt="">` : esc(n.slice(0, 1).toUpperCase());
  };
  modal('编辑个人资料', `
    <div class="pe-row">
      <div class="pe-avatar" id="peAvatar"></div>
      <div class="pe-avatar-actions">
        <label class="btn small" for="peAvatarFile">更换头像</label>
        <input type="file" id="peAvatarFile" accept="image/*" hidden>
        <button type="button" class="btn small" id="peAvatarClear">恢复默认</button>
        <div class="hint" style="margin:6px 0 0">选好图片自动裁成正方形小图，随书库一起保存</div>
      </div>
    </div>
    <div class="form-row"><label>名字</label><input type="text" id="peName" maxlength="40" value="${esc(name)}"></div>
    <div class="form-row"><label>个性签名</label><input type="text" id="peSignature" maxlength="120" value="${esc(sig)}" placeholder="写一句个性签名"></div>
  `, `<span class="spacer"></span><button class="btn" data-close>取消</button><button class="btn primary" id="peSave">保存</button>`, true);
  preview();
  $('#peAvatarFile').onchange = async e => {
    const f = e.target.files?.[0]; if (!f) return;
    try { avatar = await squareImageDataUrl(f); preview(); }
    catch (err) { toast(err.message || '头像读取失败'); }
    e.target.value = '';
  };
  $('#peAvatarClear').onclick = () => { avatar = ''; preview(); };
  $('#peName').oninput = preview;
  $('#peSave').onclick = async () => {
    const n = ($('#peName').value || '').trim();
    if (!n) return toast('名字不能为空');
    try {
      const r = await api('/api/profile', { method: 'POST', body: { name: n, avatar, signature: ($('#peSignature').value || '').trim() } });
      state.boot.user = r.user;
      if (state.profile) state.profile.user = r.user;
      applyTopAvatar(r.user);
      closeModal();
      await render();
      toast('个人资料已保存');
    } catch (err) { toast(err.message); }
  };
}
function viewProfile() {
  const p = state.profile, u = p.user || {}, st = p.stats || {};
  const name = u.name || '本地用户';
  const signature = u.signature || '还没有个性签名';
  const avatar = u.avatar
    ? `<img src="${esc(u.avatar)}" alt="">`
    : esc(String(name).slice(0, 1).toUpperCase());
  const reviews = p.reviews || [], favorites = p.favorites || [];
  const comics = Number(st.comics) || 0, favCount = favorites.length, reviewCount = reviews.length;
  const avgRating = st.avgRating || '—';
  const stats = [
    ['书库作品', comics], ['收藏', favCount],
    ['书评', reviewCount], ['平均评分', avgRating]
  ];
  // 徽章展柜：已达成的是真实数据，未达成的留空槽，与 Steam 徽章柜一致。
  const badges = [
    { icon: 'book', value: comics, label: '藏书家', tone: 'violet', on: comics > 0 },
    { icon: 'heart', value: favCount, label: '收藏家', tone: 'rose', on: favCount > 0 },
    { icon: 'quote', value: reviewCount, label: '评论家', tone: 'blue', on: reviewCount > 0 },
    { icon: 'star', value: avgRating, label: '鉴赏家', tone: 'amber', on: Number(st.avgRating) > 0 },
    { icon: 'compass', value: '—', label: '探索者', tone: 'gray', on: false },
    { icon: 'clock', value: '—', label: '常读者', tone: 'gray', on: false }
  ];
  const litCount = badges.filter(b => b.on).length;
  // 回顾展柜的封面：优先收藏，其次书评所属作品，最多 4 张、按 id 去重。
  const seen = new Set(), covers = [];
  for (const c of [...favorites, ...reviews.map(r => r.comic).filter(Boolean)]) {
    if (!c?.id || seen.has(c.id)) continue;
    seen.add(c.id); covers.push(c);
    if (covers.length >= 4) break;
  }
  const recapHtml = `<section class="showcase">
    ${showcaseHead('书架回顾', '本机书架 · 数据总览')}
    <div class="showcase-body"><div class="recap">
      <div class="recap-numbers">
        <div class="recap-big"><b>${esc(comics)}</b><span>书库作品</span></div>
        <div class="recap-cells">
          <div><b>${esc(favCount)}</b><span>已收藏</span></div>
          <div><b>${esc(reviewCount)}</b><span>条书评</span></div>
          <div><b>${esc(avgRating)}</b><span>平均评分</span></div>
        </div>
      </div>
      <div class="recap-covers">${covers.length ? covers.map(c => `
        <button type="button" class="recap-cover ${c.harmonyExempt ? 'harmony-exempt' : ''}" data-detail="${esc(c.id)}" title="${esc(c.title)}">
          ${c.coverUrl ? `<img data-src="${esc(c.coverUrl)}" alt="">` : '<i>无封面</i>'}
        </button>`).join('') : ''}</div>
    </div></div>
  </section>`;
  const badgeHtml = `<section class="showcase">
    ${showcaseHead('徽章收藏家', `${litCount} / ${badges.length} 已点亮`)}
    <div class="showcase-body">
      <div class="badge-case">${badges.map(b => `
        <div class="badge-item ${b.on ? 'lit' : 'locked'} tone-${b.tone}">
          <div class="badge-disc">${showcaseIcon(b.icon)}</div>
          <b>${esc(b.value)}</b><span>${esc(b.label)}</span>
        </div>`).join('')}</div>
      <div class="badge-case-foot">
        <div><b>${litCount}</b><span>已点亮的徽章</span></div>
        <div><b>${esc(comics)}</b><span>书库作品</span></div>
      </div>
    </div>
  </section>`;
  const asideHtml = `<aside class="profile-aside">
    <div class="aside-card">
      <div class="aside-title">当前状态</div>
      <div class="aside-online"><i></i>本地书架在线</div>
    </div>
    <div class="aside-card">
      <div class="aside-title">书架数据</div>
      <div class="aside-rows">
        <div><span>作品</span><b>${esc(comics)}</b></div>
        <div><span>书评</span><b>${esc(reviewCount)}</b></div>
        <div><span>收藏</span><b>${esc(favCount)}</b></div>
      </div>
    </div>
    <div class="aside-card">
      <div class="aside-title">最近书评</div>
      ${reviews.length ? `<div class="aside-reviews">${reviews.slice(0, 3).map(r => `
        <button type="button" class="aside-review" data-detail="${esc(r.comic?.id || '')}">
          <b>${esc(r.comic?.title || '未知作品')}</b>
          <small>${r.updatedAt ? '编辑 ' + esc(String(r.updatedAt).slice(0, 10)) : esc(String(r.createdAt || '').slice(0, 10))}</small>
        </button>`).join('')}</div>` : '<div class="aside-empty">暂无书评</div>'}
    </div>
  </aside>`;
  return `<div class="profile-page">
    <header class="profile-hero">
      <div class="profile-hero-avatar">${avatar}</div>
      <div class="profile-hero-info">
        <div class="profile-hero-name"><h1>${esc(name)}</h1><span class="profile-signature">${esc(signature)}</span></div>
        <div class="profile-stat-strip">${stats.map(([label, value]) =>
          `<div><b>${esc(value)}</b><span>${label}</span></div>`).join('')}</div>
      </div>
      <div class="profile-hero-side">
        <button type="button" class="btn small" id="editProfile">编辑个人资料</button>
      </div>
    </header>
    <div class="profile-columns">
      <div class="profile-main">
        ${badgeHtml}
        ${recapHtml}
        <section class="profile-section showcase">
          <div class="profile-section-head showcase-head"><h2>我的书评</h2><span>${reviews.length} 条</span></div>
          ${reviews.length ? `<div class="profile-review-list">${reviews.map(r => {
            const cover = r.comic?.coverUrl
              ? `<img class="profile-review-cover" data-src="${esc(r.comic.coverUrl)}" alt="">`
              : '<span class="profile-review-cover profile-review-nocover">无封面</span>';
            return `<article class="profile-review-card ${r.comic?.harmonyExempt ? 'harmony-exempt' : ''}">${cover}<div class="profile-review-body">
              <button type="button" class="profile-review-title" data-detail="${esc(r.comic?.id || '')}">${esc(r.comic?.title || '未知作品')}</button>
              <div class="profile-review-meta">${r.updatedAt ? '编辑于 ' + esc(String(r.updatedAt).slice(0, 10)) : esc(String(r.createdAt || '').slice(0, 10))}</div>
              <p class="profile-review-text">${esc(r.text || '')}</p>
            </div></article>`;
          }).join('')}</div>` : '<div class="empty" style="padding:26px">还没有写过书评</div>'}
        </section>
        <section class="profile-section profile-favorites-section showcase">
          <div class="profile-section-head showcase-head"><h2>我的收藏</h2><span>${favorites.length} 部</span></div>
          ${favorites.length ? `<div class="profile-fav-row">${favorites.slice(0, 12).map(c => `
            <button type="button" class="profile-fav ${c.harmonyExempt ? 'harmony-exempt' : ''}" data-detail="${esc(c.id)}">
              <span class="profile-fav-cover">${c.coverUrl ? `<img data-src="${esc(c.coverUrl)}" alt="">` : '<i>无封面</i>'}</span>
              <b>${esc(c.title)}</b>
            </button>`).join('')}</div>` : '<div class="hint" style="margin:0">还没有收藏作品</div>'}
        </section>
      </div>
      ${asideHtml}
    </div>
  </div>`;
}
