/* IceDay 前端 · profile.js
 * 个人中心：资料编辑、头像裁切、统计橱窗。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/** 阅读时长（秒）→ 紧凑展示：<1 分钟显示秒，<1 小时显示分，否则显示「X 小时 Y 分」。 */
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
function showcaseHead(title, note = '', tools = '', countId = '') {
  return `<div class="showcase-head"><h2>${esc(title)}</h2><div class="showcase-tools">${note ? `<span class="showcase-count"${countId ? ` id="${countId}"` : ''}>${esc(note)}</span>` : ''}${tools}</div></div>`;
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
const AVATAR_PRESETS = {
  sizes: [
    { v: 64, label: '64×64 · 极小' }, { v: 128, label: '128×128 · 小' },
    { v: 256, label: '256×256 · 推荐' }, { v: 512, label: '512×512 · 清晰' },
    { v: 1024, label: '1024×1024 · 高清' }
  ],
  qualities: [
    { v: 0.7, label: '70% · 更小体积' }, { v: 0.86, label: '86% · 推荐' }, { v: 0.95, label: '95% · 更清晰' }
  ]
};
function avatarPresetLoad() {
  try {
    const s = JSON.parse(localStorage.getItem('avatarCropPreset') || '{}');
    return {
      size: AVATAR_PRESETS.sizes.some(x => x.v === s.size) ? s.size : 256,
      quality: AVATAR_PRESETS.qualities.some(x => x.v === s.quality) ? s.quality : 0.86
    };
  } catch (_) { return { size: 256, quality: 0.86 }; }
}
function avatarPresetSave(p) {
  try { localStorage.setItem('avatarCropPreset', JSON.stringify(p)); } catch (_) {}
}

/**
 * 头像框选裁剪器：在原图上拖动 / 缩放一个正方形选框，导出 JPEG dataURL。
 * 交互：拖动选框内部移动；拖四角把手缩放（保持正方形）；滚轮缩放；方向键微调。
 * 坐标系：view = 显示画布（640×420）；img = 图片按 contain 居中映射后的矩形。
 * box.x/box.y 是选区左上角相对图片的比例(0..1)，box.s 是选区边长（原图像素）。
 */
function openAvatarCropper(file, onDone) {
  const fr = new FileReader();
  fr.onerror = () => toast('读取图片失败');
  fr.onload = () => {
    const img = new Image();
    img.onerror = () => toast('不是有效的图片文件');
    img.onload = () => openCropUI(img);
    img.src = fr.result;
  };
  fr.readAsDataURL(file);

  // 独立浮层：叠在资料编辑弹窗之上，关闭裁剪器不会把下面的编辑框一起关掉。
  function cropLayer(inner) {
    let layer = document.getElementById('avCropLayer');
    if (!layer) { layer = document.createElement('div'); layer.id = 'avCropLayer'; layer.className = 'overlay av-crop-layer'; document.body.appendChild(layer); }
    layer.innerHTML = inner; layer.hidden = false;
    return layer;
  }
  let escHandler = null;
  const closeCrop = () => {
    const l = document.getElementById('avCropLayer');
    if (l) { l.hidden = true; l.innerHTML = ''; }
    if (escHandler) { document.removeEventListener('keydown', escHandler, true); escHandler = null; }
  };

  function openCropUI(img) {
    const VW = 640, VH = 420, PAD = 12;
    const ir = Math.min((VW - PAD * 2) / img.naturalWidth, (VH - PAD * 2) / img.naturalHeight);
    const iw = img.naturalWidth * ir, ih = img.naturalHeight * ir;
    const ix = (VW - iw) / 2, iy = (VH - ih) / 2;
    const preset = avatarPresetLoad();
    // 初始选区：图片中央的正方形（占短边 70%）
    const initSide = Math.min(img.naturalWidth, img.naturalHeight) * 0.7;
    const sx = (img.naturalWidth - initSide) / 2 / img.naturalWidth;
    const sy = (img.naturalHeight - initSide) / 2 / img.naturalHeight;
    let box = { x: sx, y: sy, s: initSide };

    cropLayer(`<div class="modal av-crop-modal">
      <div class="modal-head"><h3>框选头像</h3><button class="modal-close" id="avCancel">×</button></div>
      <div class="modal-body">
        <div class="av-crop-wrap">
          <canvas id="avCanvas" width="${VW}" height="${VH}" class="av-crop-canvas"></canvas>
          <div id="avBox" class="av-crop-box" tabindex="0">
            <span class="av-h av-nw" data-h="nw"></span><span class="av-h av-ne" data-h="ne"></span>
            <span class="av-h av-sw" data-h="sw"></span><span class="av-h av-se" data-h="se"></span>
            <span class="av-grid"></span>
          </div>
        </div>
        <div class="av-crop-tips">拖动方框选区域 · 拖四角缩放 · 滚轮缩放 · 方向键微调</div>
        <div class="av-crop-settings">
          <div class="form-row"><label>输出尺寸</label><select id="avSize">${AVATAR_PRESETS.sizes.map(o => `<option value="${o.v}" ${o.v === preset.size ? 'selected' : ''}>${o.label}</option>`).join('')}</select></div>
          <div class="form-row"><label>图片质量</label><select id="avQuality">${AVATAR_PRESETS.qualities.map(o => `<option value="${o.v}" ${o.v === preset.quality ? 'selected' : ''}>${o.label}</option>`).join('')}</select></div>
          <div class="av-crop-live" id="avLive"></div>
        </div>
      </div>
      <div class="modal-foot"><span class="spacer"></span><button class="btn" id="avReset">重置选区</button><button class="btn primary" id="avApply">应用为头像</button></div>
    </div>`);

    const cv = $('#avCanvas'), ctx = cv.getContext('2d'), boxEl = $('#avBox');
    const paint = () => {
      ctx.clearRect(0, 0, VW, VH);
      ctx.fillStyle = '#0f172a'; ctx.fillRect(0, 0, VW, VH);
      ctx.drawImage(img, ix, iy, iw, ih);
      // 选框以原图像素 s 表示 → 换算到显示画布
      const disp = box.s * ir;
      const bx = ix + box.x * iw, by = iy + box.y * ih;
      // 遮罩：选框外压暗（用四条矩形覆盖）
      ctx.fillStyle = 'rgba(15,23,42,.62)';
      ctx.fillRect(0, 0, VW, Math.max(0, by));
      ctx.fillRect(0, Math.min(VH, by + disp), VW, VH);
      ctx.fillRect(0, by, Math.max(0, bx), disp);
      ctx.fillRect(Math.min(VW, bx + disp), by, VW, disp);
      // 同步 DOM 选框（覆盖在 canvas 上，用于把手命中与交互）
      Object.assign(boxEl.style, { left: bx + 'px', top: by + 'px', width: disp + 'px', height: disp + 'px' });
      const info = $('#avLive');
      if (info) {
        const srcPx = Math.round(box.s);
        const fmt = v => v >= 1024 ? (v / 1024).toFixed(1) + 'K' : v;
        info.innerHTML = `选区 <b>${fmt(srcPx)}×${fmt(srcPx)}</b> px · 原图 ${img.naturalWidth}×${img.naturalHeight}`;
      }
    };
    const clamp = () => {
      // s 受图片短边限制；x/y 限制在图片内，保证选区不越界
      const maxS = Math.min(img.naturalWidth, img.naturalHeight);
      box.s = Math.max(24, Math.min(maxS, box.s));
      const fx = box.s / img.naturalWidth, fy = box.s / img.naturalHeight;
      box.x = Math.max(0, Math.min(1 - fx, box.x));
      box.y = Math.max(0, Math.min(1 - fy, box.y));
    };

    // 拖动 / 缩放：pointer 事件统一处理鼠标与触摸。坐标先换算到画布(VW×VH)坐标系。
    let drag = null;
    const stage = boxEl.parentElement;
    const toCanvas = e => {
      const r = cv.getBoundingClientRect();
      return { x: (e.clientX - r.left) * (VW / r.width), y: (e.clientY - r.top) * (VH / r.height) };
    };
    boxEl.addEventListener('pointerdown', e => {
      drag = { mode: e.target.dataset.h ? 'resize' : 'move', h: e.target.dataset.h || '', start: toCanvas(e), ox: box.x, oy: box.y, os: box.s };
      boxEl.setPointerCapture(e.pointerId); e.preventDefault();
    });
    boxEl.addEventListener('pointermove', e => {
      if (!drag) return;
      const p = toCanvas(e);
      if (drag.mode === 'move') {
        box.x = drag.ox + (p.x - drag.start.x) / iw;
        box.y = drag.oy + (p.y - drag.start.y) / ih;
      } else {
        // 用起始选区的画布矩形固定「对角锚点」，按鼠标位置求新边长（保持正方形）
        const disp = drag.os * ir;
        const bx = ix + drag.ox * iw, by = iy + drag.oy * ih;
        const R = bx + disp, B = by + disp;
        const minD = 24 * ir, maxD = Math.min(iw, ih);
        let nd, nbx = bx, nby = by;
        if (drag.h === 'se') { nd = Math.max(p.x - bx, p.y - by); }
        else if (drag.h === 'nw') { nd = Math.max(R - p.x, B - p.y); nbx = R - nd; nby = B - nd; }
        else if (drag.h === 'ne') { nd = Math.max(p.x - bx, B - p.y); nby = B - nd; }
        else { nd = Math.max(R - p.x, p.y - by); nbx = R - nd; } // sw
        nd = Math.max(minD, Math.min(maxD, nd));
        box.s = nd / ir; box.x = (nbx - ix) / iw; box.y = (nby - iy) / ih;
      }
      clamp(); paint();
    });
    const endDrag = () => { drag = null; };
    boxEl.addEventListener('pointerup', endDrag);
    boxEl.addEventListener('pointercancel', endDrag);
    // 滚轮：以选框中心为锚缩放
    stage.addEventListener('wheel', e => {
      e.preventDefault();
      const k = e.deltaY > 0 ? 0.92 : 1.08;
      const cx = box.x + box.s / img.naturalWidth / 2, cy = box.y + box.s / img.naturalHeight / 2;
      box.s = Math.max(24, Math.min(Math.min(img.naturalWidth, img.naturalHeight), box.s * k));
      box.x = cx - box.s / img.naturalWidth / 2; box.y = cy - box.s / img.naturalHeight / 2;
      clamp(); paint();
    }, { passive: false });
    boxEl.addEventListener('keydown', e => {
      const step = e.shiftKey ? 0.02 : 0.005;
      const map = { ArrowLeft: ['x', -step], ArrowRight: ['x', step], ArrowUp: ['y', -step], ArrowDown: ['y', step] };
      if (map[e.key]) { box[map[e.key][0]] += map[e.key][1]; clamp(); paint(); e.preventDefault(); }
      else if (e.key === '+' || e.key === '=') { box.s *= 1.05; clamp(); paint(); e.preventDefault(); }
      else if (e.key === '-') { box.s *= 0.95; clamp(); paint(); e.preventDefault(); }
    });

    $('#avApply').onclick = () => {
      const size = Number($('#avSize').value), quality = Number($('#avQuality').value);
      avatarPresetSave({ size, quality });
      const c = document.createElement('canvas'); c.width = c.height = size;
      // 选区映射到原图坐标：x/y 是归一化比例，s 是原图像素边长
      const sx = box.x * img.naturalWidth, sy = box.y * img.naturalHeight, ss = box.s;
      c.getContext('2d').drawImage(img, sx, sy, ss, ss, 0, 0, size, size);
      closeCrop();
      onDone(c.toDataURL('image/jpeg', quality));
    };
    $('#avCancel').onclick = closeCrop;
    $('#avReset').onclick = () => {
      const side = Math.min(img.naturalWidth, img.naturalHeight) * 0.7;
      box = { x: (img.naturalWidth - side) / 2 / img.naturalWidth, y: (img.naturalHeight - side) / 2 / img.naturalHeight, s: side };
      paint();
    };
    const layer = document.getElementById('avCropLayer');
    layer.onclick = e => { if (e.target === layer) closeCrop(); };
    // 捕获阶段拦截 Esc：只关裁剪浮层、不碰底下的资料编辑弹窗；关时由 closeCrop 统一移除监听。
    escHandler = e => {
      if (e.key === 'Escape') { closeCrop(); e.stopPropagation(); e.preventDefault(); }
    };
    document.addEventListener('keydown', escHandler, true);
    paint();
    boxEl.focus();
  }
}
/* ---------------- 个人中心资料编辑（页内编辑态） ----------------
 * 点「编辑个人资料」不弹窗：留在个人中心进入编辑态，草稿放在 state.profileEdit；
 * 头像右上角「编辑」换头像、名字 / 个性签名直接变输入框，各展柜标题条右侧出现「编辑」按钮；
 * 顶部「保存」统一提交，点「取消」或离开个人中心丢弃草稿。 */
const PROFILE_REVIEW_SHOW_MAX = 10; // 个人中心「我的书评」最多展示条数
const PROFILE_FAV_SHOW_MAX = 12; // 个人中心「我的收藏」最多展示部数
const PROFILE_SIGNATURE_MAX = 64; // 个性签名最多字数（当前横幅宽度下约 4 行，自动换行）
const PROFILE_AVATAR_HISTORY_MAX = 8; // 历史头像最多保留张数（不含当前头像，与后端一致）

/** 按用户挑选的书评 id 取出有效书评（保持传入顺序，去重，最多 PROFILE_REVIEW_SHOW_MAX 条）。 */
function profileShownReviews(ids, reviews) {
  const out = [], seen = new Set();
  for (const raw of ids || []) {
    const id = String(raw ?? '');
    if (!id || seen.has(id)) continue;
    const r = reviews.find(x => String(x.id) === id);
    if (!r) continue;
    seen.add(id); out.push(r);
    if (out.length >= PROFILE_REVIEW_SHOW_MAX) break;
  }
  return out;
}
/** 默认展示的书评 id：最新 PROFILE_REVIEW_SHOW_MAX 条（reviews 已按发布时间倒序）。 */
function profileDefaultReviewIds(reviews) {
  return (reviews || []).slice(0, PROFILE_REVIEW_SHOW_MAX).map(r => String(r.id));
}
/** 编辑态草稿对应的展示书评：reviewShow=null 表示默认（最新 10 条），数组（可为空）按所选展示。 */
function profileEditShownReviews(ed, reviews) {
  return Array.isArray(ed.reviewShow) ? profileShownReviews(ed.reviewShow, reviews) : reviews.slice(0, PROFILE_REVIEW_SHOW_MAX);
}
/** 按用户挑选的收藏 id 取出有效收藏（保持传入顺序，去重，最多 PROFILE_FAV_SHOW_MAX 部）。 */
function profileShownFavorites(ids, favorites) {
  const out = [], seen = new Set();
  for (const raw of ids || []) {
    const id = String(raw ?? '');
    if (!id || seen.has(id)) continue;
    const c = favorites.find(x => String(x.id) === id);
    if (!c) continue;
    seen.add(id); out.push(c);
    if (out.length >= PROFILE_FAV_SHOW_MAX) break;
  }
  return out;
}
/** 默认展示的收藏 id：最近收藏的 PROFILE_FAV_SHOW_MAX 部（favorites 已按收藏时间倒序）。 */
function profileDefaultFavoriteIds(favorites) {
  return (favorites || []).slice(0, PROFILE_FAV_SHOW_MAX).map(c => String(c.id));
}
/** 编辑态草稿对应的展示收藏：favShow=null 表示默认（最近 12 部），数组按所选展示。 */
function profileEditShownFavorites(ed, favorites) {
  return Array.isArray(ed.favShow) ? profileShownFavorites(ed.favShow, favorites) : favorites.slice(0, PROFILE_FAV_SHOW_MAX);
}
/** 我的收藏格子（展示态与编辑态局部刷新共用）。 */
function favoriteGridHtml(list) {
  return `<div class="profile-fav-row">${list.map(c => `
    <button type="button" class="profile-fav ${c.harmonyExempt ? 'harmony-exempt' : ''}" data-detail="${esc(c.id)}">
      <span class="profile-fav-cover">${c.coverUrl ? `<img data-src="${esc(c.coverUrl)}" alt="">` : '<i>无封面</i>'}</span>
      <b>${esc(c.title)}</b>
    </button>`).join('')}</div>`;
}
/** 精选展柜内容（展示态与编辑态共用）：按已选数量决定列数，8 部铺成 4×2 填满每一排。 */
function featuredGridHtml(featured, emptyHint) {
  if (!featured.length) return `<div class="hint" style="margin:0 14px">${esc(emptyHint)}</div>`;
  const fpCols = ({ 1: 1, 2: 2, 3: 3, 4: 4, 5: 3, 6: 3, 7: 4, 8: 4 })[featured.length] || 4;
  return `<div class="profile-featured-grid" style="--fp-cols:${fpCols}">${featured.map(c => `
    <button type="button" class="profile-featured ${c.harmonyExempt ? 'harmony-exempt' : ''}" data-detail="${esc(c.id)}" title="${esc(c.title)}">
      <span class="profile-featured-cover">${c.coverUrl ? `<img data-src="${esc(c.coverUrl)}" alt="">` : '<i>无封面</i>'}</span>
      <b>${esc(c.title)}</b>
    </button>`).join('')}</div>`;
}
/** 我的书评列表（两列参差堆叠）：展示态与编辑态局部刷新共用。 */
function reviewListHtml(shown) {
  const cardOf = (r, i) => {
    const cover = r.comic?.coverUrl
      ? `<img class="profile-review-cover" data-src="${esc(r.comic.coverUrl)}" alt="">`
      : '<span class="profile-review-cover profile-review-nocover">无封面</span>';
    const date = r.updatedAt ? '编辑于 ' + esc(String(r.updatedAt).slice(0, 10)) : esc(String(r.createdAt || '').slice(0, 10));
    const excerpt = String(r.text || '').trim();
    return `<article class="profile-review-card ${r.comic?.harmonyExempt ? 'harmony-exempt' : ''}" style="--i:${i}">
      <div class="profile-review-media">${cover}</div>
      <div class="profile-review-body">
        <div class="profile-review-head">
          <button type="button" class="profile-review-title" data-detail="${esc(r.comic?.id || '')}">${esc(r.comic?.title || '未知作品')}</button>
          <div class="profile-review-meta">${date}</div>
        </div>
        <div class="profile-review-comment">
          <span class="profile-review-quote" aria-hidden="true">“</span>
          <p class="profile-review-text">${esc(excerpt || '（未填写书评正文）')}</p>
        </div>
      </div>
    </article>`;
  };
  const cols = [[], []];
  shown.forEach((r, i) => cols[i % 2].push(cardOf(r, i)));
  return `<div class="profile-review-list">
    <div class="profile-review-col">${cols[0].join('')}</div>
    <div class="profile-review-col profile-review-col--offset">${cols[1].join('')}</div>
  </div>`;
}
/** 进入个人中心编辑态：把可编辑内容拷进草稿再就地重绘（不弹窗、不离开个人中心）。 */
function startProfileEdit() {
  const p = state.profile; if (!p) return;
  const u = p.user || {}, reviews = p.reviews || [], favorites = p.favorites || [];
  const picked = Array.isArray(u.reviewShow) ? profileShownReviews(u.reviewShow, reviews).map(r => String(r.id)) : [];
  const pickedFav = Array.isArray(u.favShow) ? profileShownFavorites(u.favShow, favorites).map(c => String(c.id)) : [];
  state.profileEdit = {
    avatar: String(u.avatar || ''),
    avatarHistory: (Array.isArray(u.avatarHistory) ? u.avatarHistory : [])
      .filter(x => typeof x === 'string' && x && x !== String(u.avatar || ''))
      .slice(0, PROFILE_AVATAR_HISTORY_MAX),
    avatarHistoryOpen: false,
    name: String(u.name || '本地用户'),
    signature: String(u.signature || ''),
    featured: (p.featured || []).map(c => ({ id: String(c.id), title: c.title || '未知作品', coverUrl: c.coverUrl || '' })),
    reviewShow: picked.length ? picked : null, // null = 默认（最新 10 条）
    favShow: pickedFav.length ? pickedFav : null, // null = 默认（最近 12 部）
    panel: '' // 当前展开的组件编辑面板：'featured' | 'reviews' | 'favorites' | ''
  };
  render();
}
/** 保存编辑草稿：名字 / 头像 / 个性签名 / 精选 / 展示书评一次提交，成功后退出编辑态刷新个人中心。 */
async function saveProfileEdit() {
  const ed = state.profileEdit; if (!ed) return;
  const n = String(ed.name || '').trim();
  if (!n) return toast('名字不能为空');
  const reviews = state.profile?.reviews || [];
  const favorites = state.profile?.favorites || [];
  let reviewShow = null;
  if (reviews.length && Array.isArray(ed.reviewShow)) {
    const cur = ed.reviewShow;
    const ordered = reviews.map(r => String(r.id)).filter(id => cur.includes(id));
    if (!ordered.length) return toast('至少保留 1 条要展示的书评，或点「恢复默认」后再保存');
    const def = profileDefaultReviewIds(reviews);
    const isDef = ordered.length === def.length && ordered.every((x, i) => x === def[i]);
    reviewShow = isDef ? null : ordered; // 恰好等于默认前 10 条时存 null，继续跟随最新书评
  }
  let favShow = null;
  if (favorites.length && Array.isArray(ed.favShow)) {
    const cur = ed.favShow;
    const ordered = favorites.map(c => String(c.id)).filter(id => cur.includes(id));
    if (!ordered.length) return toast('至少保留 1 部要展示的收藏，或点「恢复默认」后再保存');
    const def = profileDefaultFavoriteIds(favorites);
    const isDef = ordered.length === def.length && ordered.every((x, i) => x === def[i]);
    favShow = isDef ? null : ordered; // 恰好等于默认最近 12 部时存 null，继续跟随最近收藏
  }
  try {
    const r = await api('/api/profile', { method: 'POST', body: {
      name: n, avatar: ed.avatar || '',
      signature: String(ed.signature || '').replace(/\s*\r?\n+\s*/g, ' ').trim().slice(0, PROFILE_SIGNATURE_MAX),
      featured: ed.featured.map(c => c.id), reviewShow, favShow
    } });
    state.boot.user = r.user;
    if (state.profile) { state.profile.user = r.user; state.profile.featured = r.featured || []; }
    applyTopAvatar(r.user);
    state.profileEdit = null;
    await render();
    toast('个人资料已保存');
  } catch (err) { toast(err.message); }
}
/** 编辑态事件绑定：每次 render() 渲染个人中心后由 render.js 调用；非编辑态直接返回。 */
function setupProfileEdit() {
  const ed = state.profileEdit; if (!ed) return;
  const reviews = state.profile?.reviews || [];
  const favorites = state.profile?.favorites || [];
  const byId = id => document.getElementById(id);

  /* 头像：右上角「编辑」选图 → 框选裁剪，「历史」展开用过的旧头像面板，「移除」回退首字母。 */
  const avatarText = nm => esc(String(nm || '').trim().slice(0, 1).toUpperCase() || '本');
  const markAvatarHistorySelection = () => {
    document.querySelectorAll('#peAhGrid [data-ah-idx]').forEach(btn => {
      const on = ed.avatarHistory[Number(btn.dataset.ahIdx)] === ed.avatar;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      const check = btn.querySelector('.avatar-history-check'); if (check) check.hidden = !on;
    });
  };
  const paintProfileAvatar = () => {
    const nm = String(ed.name || '').trim() || '本地用户';
    const html = ed.avatar ? `<img src="${esc(ed.avatar)}" alt="">` : avatarText(nm);
    const hero = byId('heroAvatar'); if (hero) hero.innerHTML = html;
    const sticky = byId('stickyAvatar'); if (sticky) sticky.innerHTML = html;
    const clear = byId('peAvatarClear'); if (clear) clear.hidden = !ed.avatar;
    markAvatarHistorySelection();
  };
  const nameInput = byId('peName'), sigInput = byId('peSignature'), fileInput = byId('peAvatarFile');
  if (nameInput) nameInput.oninput = () => {
    ed.name = nameInput.value;
    const stickyName = byId('stickyName'); if (stickyName) stickyName.textContent = nameInput.value || '本地用户';
    paintProfileAvatar();
  };
  /* 个性签名：多行输入自动换行（禁止手动换行，避免超出 4 行），实时字数 + 一键清空。 */
  if (sigInput) {
    sigInput.value = String(ed.signature || '').replace(/\r?\n+/g, ' ').slice(0, PROFILE_SIGNATURE_MAX);
    ed.signature = sigInput.value;
    const sigCount = byId('peSigCount'), sigClear = byId('peSigClear');
    const paintSig = () => {
      const len = sigInput.value.length;
      if (sigCount) {
        sigCount.textContent = `${len} / ${PROFILE_SIGNATURE_MAX}`;
        sigCount.classList.toggle('full', len >= PROFILE_SIGNATURE_MAX);
      }
      if (sigClear) sigClear.disabled = !len;
      sigInput.style.height = 'auto';
      sigInput.style.height = (sigInput.scrollHeight + 2) + 'px';
    };
    sigInput.oninput = () => {
      if (/[\r\n]/.test(sigInput.value)) sigInput.value = sigInput.value.replace(/[\r\n]+/g, ' ');
      if (sigInput.value.length > PROFILE_SIGNATURE_MAX) sigInput.value = sigInput.value.slice(0, PROFILE_SIGNATURE_MAX);
      ed.signature = sigInput.value;
      paintSig();
    };
    sigInput.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) e.preventDefault(); };
    if (sigClear) sigClear.onclick = () => {
      sigInput.value = ''; ed.signature = '';
      paintSig(); sigInput.focus();
    };
    paintSig();
  }
  const avatarEditBtn = byId('peAvatarEdit');
  if (avatarEditBtn && fileInput) avatarEditBtn.onclick = () => fileInput.click();
  if (fileInput) fileInput.onchange = e => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    openAvatarCropper(f, dataUrl => { ed.avatar = dataUrl; paintProfileAvatar(); toast('头像已更新，点「保存」生效'); });
    e.target.value = '';
  };
  const avatarClearBtn = byId('peAvatarClear');
  if (avatarClearBtn) avatarClearBtn.onclick = () => { ed.avatar = ''; paintProfileAvatar(); };
  /* 历史头像：点「历史」展开面板，点选缩略图即时预览替换，统一由「保存」落盘。 */
  const historyBtn = byId('peAvatarHistoryBtn'), historyPanel = byId('peAvatarHistory');
  const setHistoryOpen = open => {
    ed.avatarHistoryOpen = !!open;
    if (historyPanel) historyPanel.hidden = !open;
    if (historyBtn) {
      historyBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      historyBtn.classList.toggle('on', !!open);
    }
  };
  const renderAvatarHistory = () => {
    const grid = byId('peAhGrid'), cnt = byId('peAhCount');
    if (cnt) cnt.textContent = ed.avatarHistory.length ? `已记录 ${ed.avatarHistory.length} / ${PROFILE_AVATAR_HISTORY_MAX} 张` : '暂无记录';
    if (!grid) return;
    if (!ed.avatarHistory.length) {
      grid.innerHTML = '<div class="avatar-history-empty">还没有历史头像。换一张新头像并保存后，现在这张会自动记录到这里。</div>';
      return;
    }
    grid.innerHTML = ed.avatarHistory.map((av, i) => {
      const on = av === ed.avatar;
      return `<button type="button" class="avatar-history-item${on ? ' on' : ''}" data-ah-idx="${i}" aria-pressed="${on}" title="使用这张历史头像">
        <img src="${esc(av)}" alt="">
        <span class="avatar-history-check"${on ? '' : ' hidden'}>✓</span>
      </button>`;
    }).join('');
    grid.querySelectorAll('[data-ah-idx]').forEach(btn => {
      btn.onclick = () => {
        const av = ed.avatarHistory[Number(btn.dataset.ahIdx)]; if (!av) return;
        ed.avatar = av; paintProfileAvatar();
      };
    });
  };
  if (historyBtn && historyPanel) historyBtn.onclick = () => {
    const open = !ed.avatarHistoryOpen;
    setHistoryOpen(open);
    if (open) renderAvatarHistory();
  };
  renderAvatarHistory();
  setHistoryOpen(ed.avatarHistoryOpen);
  const cancelBtn = byId('peCancel');
  if (cancelBtn) cancelBtn.onclick = () => { state.profileEdit = null; render(); };
  const saveBtn = byId('peSave');
  if (saveBtn) saveBtn.onclick = saveProfileEdit;

  /* 组件内联编辑面板：标题条右侧「编辑」展开 / 「完成」收起，同一时间只开一个。 */
  const panelIds = { featured: 'panelFeatured', reviews: 'panelReviews', favorites: 'panelFavorites' };
  const toggleInlinePanel = panel => {
    ed.panel = panel;
    for (const key of Object.keys(panelIds)) {
      const box = byId(panelIds[key]); if (box) box.hidden = key !== panel;
      const btn = document.querySelector(`#content [data-inline-panel="${key}"]`);
      if (btn) { btn.textContent = key === panel ? '完成' : '编辑'; btn.setAttribute('aria-expanded', key === panel ? 'true' : 'false'); }
    }
    if (panel === 'featured') { renderFeaturedPanel(); loadFeaturedCandidates(String(byId('fpSearch')?.value || '').trim()); }
    if (panel === 'reviews') renderReviewPanel();
    if (panel === 'favorites') renderFavoritesPanel();
  };
  document.querySelectorAll('#content [data-inline-panel]').forEach(btn => {
    btn.onclick = () => toggleInlinePanel(ed.panel === btn.dataset.inlinePanel ? '' : btn.dataset.inlinePanel);
  });

  /* 精选挑选：改动后局部刷新面板 + 展柜 + 标题计数，不整页重绘。 */
  const paintFeatured = () => {
    const body = byId('featuredBody');
    if (body) { body.innerHTML = featuredGridHtml(ed.featured, '还没有精选作品，点上方「编辑」挑选'); setupCoverLoading(body); }
    const cnt = byId('featuredCount'); if (cnt) cnt.textContent = `已选 ${ed.featured.length} / 8 部`;
  };
  let featuredResults = [], searchTimer = 0;
  const renderFeaturedPanel = () => {
    const box = byId('fpSelected'); if (!box) return;
    box.innerHTML = ed.featured.length
      ? ed.featured.map((c, i) => `<span class="fp-chip" title="${esc(c.title)}"><i>${esc(c.title)}</i><button type="button" data-fp-rm="${i}" title="移除">×</button></span>`).join('')
      : '<span class="fp-empty">还没有挑选精选作品</span>';
    box.querySelectorAll('[data-fp-rm]').forEach(btn => {
      btn.onclick = () => {
        ed.featured.splice(Number(btn.dataset.fpRm), 1);
        paintFeatured(); renderFeaturedPanel(); renderFeaturedResults();
      };
    });
    const cnt = byId('fpCount'); if (cnt) cnt.textContent = `已选 ${ed.featured.length} / 8`;
  };
  const renderFeaturedResults = () => {
    const box = byId('fpResults'); if (!box) return;
    box.innerHTML = featuredResults.length
      ? featuredResults.map(c => {
        const on = ed.featured.some(x => x.id === String(c.id));
        return `<button type="button" class="fp-result ${on ? 'on' : ''}" data-fp-id="${esc(c.id)}">
          <span class="fp-result-cover">${c.coverUrl ? `<img src="${esc(c.coverUrl)}" alt="">` : '<i>无封面</i>'}</span>
          <b>${esc(c.title || '未知作品')}</b>${on ? '<span class="fp-check">✓</span>' : ''}
        </button>`;
      }).join('')
      : '<div class="fp-empty">没有找到匹配的作品</div>';
    box.querySelectorAll('.fp-result').forEach(btn => {
      btn.onclick = () => {
        const c = featuredResults.find(x => String(x.id) === btn.dataset.fpId); if (!c) return;
        const id = String(c.id);
        const i = ed.featured.findIndex(x => x.id === id);
        if (i >= 0) ed.featured.splice(i, 1);
        else {
          if (ed.featured.length >= 8) return toast('精选最多 8 部，先移除一部再添加');
          ed.featured.push({ id, title: c.title || '未知作品', coverUrl: c.coverUrl || '' });
        }
        paintFeatured(); renderFeaturedPanel(); renderFeaturedResults();
      };
    });
  };
  const loadFeaturedCandidates = async q => {
    try {
      const r = await api(`/api/profile/candidates?q=${encodeURIComponent(q)}&limit=60`);
      const input = byId('fpSearch'); if (!input || input.value.trim() !== q) return;
      featuredResults = r.items || []; renderFeaturedResults();
    } catch (err) { const box = byId('fpResults'); if (box) box.innerHTML = `<div class="fp-empty">${esc(err.message || '加载失败')}</div>`; }
  };
  const fpSearch = byId('fpSearch');
  if (fpSearch) fpSearch.oninput = e => {
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    searchTimer = setTimeout(() => loadFeaturedCandidates(q), 220);
  };

  /* 展示书评挑选：勾选最多 10 条；改动后局部刷新面板 + 「我的书评」列表 + 标题计数。 */
  const paintReviews = () => {
    const body = byId('reviewsBody'); if (!body) return;
    const shown = profileEditShownReviews(ed, reviews);
    body.innerHTML = reviews.length
      ? (shown.length ? reviewListHtml(shown) : '<div class="empty" style="padding:26px">未选择展示的书评，点标题右侧「编辑」挑选</div>')
      : '<div class="empty" style="padding:26px">还没有写过书评</div>';
    setupCoverLoading(body);
    const cnt = byId('reviewsCount');
    if (cnt) cnt.textContent = reviews.length > shown.length ? `展示 ${shown.length} / ${reviews.length} 条` : `${reviews.length} 条`;
  };
  const renderReviewPanel = () => {
    const list = byId('prList'); if (!list) return;
    const curIds = new Set(profileEditShownReviews(ed, reviews).map(r => String(r.id)));
    list.innerHTML = reviews.length
      ? reviews.map(r => {
        const id = String(r.id), on = curIds.has(id);
        const date = r.updatedAt ? '编辑 ' + String(r.updatedAt).slice(0, 10) : String(r.createdAt || '').slice(0, 10);
        const excerpt = String(r.text || '').trim() || '（未填写书评正文）';
        return `<label class="pr-item ${on ? 'on' : ''}">
          <input type="checkbox" data-prcheck value="${esc(id)}" ${on ? 'checked' : ''}>
          <span class="pr-item-body"><b>${esc(r.comic?.title || '未知作品')}</b><small>${esc(date)}</small><em>${esc(excerpt)}</em></span>
        </label>`;
      }).join('')
      : '<div class="fp-empty">还没有写过书评</div>';
    const cnt = byId('prCount'); if (cnt) cnt.textContent = `已选 ${curIds.size} / ${PROFILE_REVIEW_SHOW_MAX}`;
  };
  const prList = byId('prList');
  if (prList) prList.onchange = e => {
    const cb = e.target && e.target.closest ? e.target.closest('input[data-prcheck]') : null; if (!cb) return;
    const id = cb.value;
    let cur = profileEditShownReviews(ed, reviews).map(r => String(r.id));
    if (cb.checked) {
      if (!cur.includes(id)) {
        if (cur.length >= PROFILE_REVIEW_SHOW_MAX) { cb.checked = false; return toast(`最多展示 ${PROFILE_REVIEW_SHOW_MAX} 条书评，先取消一条再选`); }
        cur.push(id);
      }
    } else cur = cur.filter(x => x !== id);
    const ordered = reviews.map(r => String(r.id)).filter(x => cur.includes(x));
    const def = profileDefaultReviewIds(reviews);
    const isDef = ordered.length === def.length && ordered.every((x, i) => x === def[i]);
    ed.reviewShow = isDef ? null : ordered;
    renderReviewPanel(); paintReviews();
  };
  const prReset = byId('prReset');
  if (prReset) prReset.onclick = () => { ed.reviewShow = null; renderReviewPanel(); paintReviews(); };

  /* 展示收藏挑选：勾选最多 12 部；改动后局部刷新面板 + 「我的收藏」格子 + 标题计数。 */
  const paintFavorites = () => {
    const body = byId('favoritesBody'); if (!body) return;
    const shown = profileEditShownFavorites(ed, favorites);
    body.innerHTML = favorites.length
      ? (shown.length ? favoriteGridHtml(shown) : '<div class="empty" style="padding:26px">未选择展示的收藏，点标题右侧「编辑」挑选</div>')
      : '<div class="hint" style="margin:0">还没有收藏作品</div>';
    setupCoverLoading(body);
    const cnt = byId('favoritesCount');
    if (cnt) cnt.textContent = favorites.length > shown.length ? `展示 ${shown.length} / ${favorites.length} 部` : `${favorites.length} 部`;
  };
  const renderFavoritesPanel = () => {
    const list = byId('fvList'); if (!list) return;
    const curIds = new Set(profileEditShownFavorites(ed, favorites).map(c => String(c.id)));
    list.innerHTML = favorites.length
      ? favorites.map(c => {
        const id = String(c.id), on = curIds.has(id);
        return `<label class="pr-item ${on ? 'on' : ''}">
          <input type="checkbox" data-fvcheck value="${esc(id)}" ${on ? 'checked' : ''}>
          <span class="pr-item-cover">${c.coverUrl ? `<img data-src="${esc(c.coverUrl)}" alt="">` : '<i>无封面</i>'}</span>
          <span class="pr-item-body"><b>${esc(c.title || '未知作品')}</b></span>
        </label>`;
      }).join('')
      : '<div class="fp-empty">还没有收藏作品</div>';
    setupCoverLoading(list);
    const cnt = byId('fvCount'); if (cnt) cnt.textContent = `已选 ${curIds.size} / ${PROFILE_FAV_SHOW_MAX}`;
  };
  const fvList = byId('fvList');
  if (fvList) fvList.onchange = e => {
    const cb = e.target && e.target.closest ? e.target.closest('input[data-fvcheck]') : null; if (!cb) return;
    const id = cb.value;
    let cur = profileEditShownFavorites(ed, favorites).map(c => String(c.id));
    if (cb.checked) {
      if (!cur.includes(id)) {
        if (cur.length >= PROFILE_FAV_SHOW_MAX) { cb.checked = false; return toast(`最多展示 ${PROFILE_FAV_SHOW_MAX} 部收藏，先取消一部再选`); }
        cur.push(id);
      }
    } else cur = cur.filter(x => x !== id);
    const ordered = favorites.map(c => String(c.id)).filter(x => cur.includes(x));
    const def = profileDefaultFavoriteIds(favorites);
    const isDef = ordered.length === def.length && ordered.every((x, i) => x === def[i]);
    ed.favShow = isDef ? null : ordered;
    renderFavoritesPanel(); paintFavorites();
  };
  const fvReset = byId('fvReset');
  if (fvReset) fvReset.onclick = () => { ed.favShow = null; renderFavoritesPanel(); paintFavorites(); };

  /* 进入编辑态时若已指定展开某个面板（重绘后恢复），同步填充内容。 */
  if (ed.panel === 'featured' || ed.panel === 'reviews' || ed.panel === 'favorites') toggleInlinePanel(ed.panel);
}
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
  const featNote = `已选 ${featList.length} / 8 部`;
  const revNote = reviews.length > shownReviews.length ? `展示 ${shownReviews.length} / ${reviews.length} 条` : `${reviews.length} 条`;
  const favNote = favorites.length > shownFavorites.length ? `展示 ${shownFavorites.length} / ${favorites.length} 部` : `${favorites.length} 部`;
  const editBtn = panel => {
    const open = editing && ed.panel === panel;
    return `<button type="button" class="btn small showcase-edit" data-inline-panel="${panel}" aria-expanded="${open}">${open ? '完成' : '编辑'}</button>`;
  };
  const featuredHtml = `<section class="profile-section showcase profile-featured-section">
    ${showcaseHead('精选', featNote, editing ? editBtn('featured') : '', 'featuredCount')}
    <div id="featuredBody">${featuredGridHtml(featList, editing ? '还没有精选作品，点上方「编辑」挑选' : '还没有精选作品，点「编辑个人资料」挑选')}</div>
    ${editing ? `<div class="inline-edit" id="panelFeatured"${ed.panel === 'featured' ? '' : ' hidden'}>
      <div class="fp-picker-head"><b>挑选精选作品</b><span id="fpCount"></span></div>
      <div class="hint" style="margin:0 0 7px">从书库里挑选最多 8 部，展示在「精选」展柜</div>
      <div class="fp-selected" id="fpSelected"></div>
      <input type="text" class="fp-search" id="fpSearch" maxlength="80" placeholder="搜索作品名 / 标签后点选（默认显示最近添加）" autocomplete="off">
      <div class="fp-results" id="fpResults"></div>
    </div>` : ''}
  </section>`;
  const reviewsHtml = `<section class="profile-section showcase">
    ${showcaseHead('我的书评', revNote, editing ? editBtn('reviews') : '', 'reviewsCount')}
    <div id="reviewsBody">${reviews.length
      ? (shownReviews.length ? reviewListHtml(shownReviews) : '<div class="empty" style="padding:26px">未选择展示的书评，点标题右侧「编辑」挑选</div>')
      : '<div class="empty" style="padding:26px">还没有写过书评</div>'}</div>
    ${editing ? `<div class="inline-edit" id="panelReviews"${ed.panel === 'reviews' ? '' : ' hidden'}>
      <div class="fp-picker-head"><b>展示书评</b><span id="prCount"></span></div>
      <div class="hint" style="margin:0 0 7px">挑选「我的书评」里展示的条目，最多 ${PROFILE_REVIEW_SHOW_MAX} 条；不挑选时默认展示最新 ${PROFILE_REVIEW_SHOW_MAX} 条</div>
      <div class="pr-list" id="prList"></div>
      <div class="pr-actions"><button type="button" class="btn small" id="prReset">恢复默认（最新 ${PROFILE_REVIEW_SHOW_MAX} 条）</button></div>
    </div>` : ''}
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
          ${showcaseHead('我的收藏', favNote, editing ? editBtn('favorites') : '', 'favoritesCount')}
          <div id="favoritesBody">${favorites.length
            ? (shownFavorites.length ? favoriteGridHtml(shownFavorites) : '<div class="empty" style="padding:26px">未选择展示的收藏，点标题右侧「编辑」挑选</div>')
            : '<div class="hint" style="margin:0">还没有收藏作品</div>'}</div>
          ${editing ? `<div class="inline-edit" id="panelFavorites"${ed.panel === 'favorites' ? '' : ' hidden'}>
            <div class="fp-picker-head"><b>展示收藏</b><span id="fvCount"></span></div>
            <div class="hint" style="margin:0 0 7px">挑选「我的收藏」里展示给别人的收藏，最多 ${PROFILE_FAV_SHOW_MAX} 部；不挑选时默认展示最近收藏的 ${PROFILE_FAV_SHOW_MAX} 部</div>
            <div class="pr-list" id="fvList"></div>
            <div class="pr-actions"><button type="button" class="btn small" id="fvReset">恢复默认（最近 ${PROFILE_FAV_SHOW_MAX} 部）</button></div>
          </div>` : ''}
        </section>
      </div>
      </div>
      ${asideHtml}
    </div>
  </div>`;
}
