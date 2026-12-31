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
/** 编辑态草稿对应的展示书评：reviewShow=null 表示未固定（默认最新 10 条），数组按所选固定名单展示。 */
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
/* ---------------- 个人中心编辑交互风格（个性化设置里切换） ----------------
 * 展示态（非编辑）三块展柜外观不变；编辑态由两个设置分流：
 *   profileReviewStyle：'a' 原位勾选墙 / 'b' 角标+添加抽屉 / 'c' 侧滑双栏管理
 *   profileShowcaseStyle：'1' 原位编辑+选书抽屉 / '2' 侧滑管理面板 / '3' 原位候选墙
 * 所有编辑界面只改 state.profileEdit 草稿，统一由顶部「保存」提交。 */
function profileReviewStyle() {
  const v = state.boot?.settings?.profileReviewStyle;
  return v === 'b' || v === 'c' ? v : 'a';
}
function profileShowcaseStyle() {
  const v = state.boot?.settings?.profileShowcaseStyle;
  return v === '2' || v === '3' ? v : '1';
}
/** 本文件统一用这两个薄封装调用跨文件函数（重绘容器并保留滚动 + 封面懒加载 / 轻提示），调用点不散落。 */
function pePaint(box, html) {
  if (!box) return;
  const sc = box.scrollTop;
  box.innerHTML = html;
  box.scrollTop = sc;
  setupCoverLoading(box);
}
function peToast(msg) { toast(msg); }

/** 按草稿顺序写回展示书评：keepOrder=false 时按「最新在前」的接口顺序归一（A/B 两套用），
 *  keepOrder=true 保留草稿顺序（C 套可调序）；只要在编辑态动过就写入显式固定名单
 *  （不再「恰好等于默认前 10 条就折叠成 null」），保存后新增书评不会顶替这 10 条；
 *  要回到跟随最新请用「恢复默认」（ed.reviewShow = null）。 */
function profileSetReviewShow(ed, ids, reviews, keepOrder) {
  const list = reviews || [];
  const valid = new Set(list.map(r => String(r.id)));
  const seen = new Set(), out = [];
  for (const raw of ids || []) {
    const id = String(raw ?? '');
    if (!id || seen.has(id) || !valid.has(id)) continue;
    seen.add(id); out.push(id);
    if (out.length >= PROFILE_REVIEW_SHOW_MAX) break;
  }
  ed.reviewShow = keepOrder ? out : list.map(r => String(r.id)).filter(x => seen.has(x));
}
/** 按草稿顺序写回展示收藏（最多 12 部）；恰好等于默认 12 部时存 null。 */
function profileSetFavShow(ed, ids, favorites) {
  const list = favorites || [];
  const valid = new Set(list.map(c => String(c.id)));
  const seen = new Set(), out = [];
  for (const raw of ids || []) {
    const id = String(raw ?? '');
    if (!id || seen.has(id) || !valid.has(id)) continue;
    seen.add(id); out.push(id);
    if (out.length >= PROFILE_FAV_SHOW_MAX) break;
  }
  const def = profileDefaultFavoriteIds(list);
  const isDef = out.length === def.length && out.every((x, i) => x === def[i]);
  ed.favShow = isDef ? null : out;
}
/** 我的收藏网格列数：每行最多 7 格（桌面容器约 814px 时 7×104 + 6×12 = 800 恰好放满），
 *  按数量均衡分行，例如 12 部 = 6+6 两行铺满，不再出现 7+5 第二行空两格。 */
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
  if (!featured.length) return `<div class="hint" style="margin:0 14px">${esc(emptyHint)}</div>`;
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
  if (!reviews.length) return '<div class="empty" style="padding:26px">还没有写过书评</div>';
  const shown = profileEditShownReviews(ed, reviews);
  const shownIds = shown.map(r => String(r.id));
  const full = shown.length >= PROFILE_REVIEW_SHOW_MAX;
  if (style === 'a') {
    const rest = reviews.filter(r => !shownIds.includes(String(r.id)));
    const cards = shown.length
      ? `<div class="pe-review-grid">${shown.map((r, i) => profileReviewCardHtml(r, i, `<button type="button" class="pe-corner on" data-pe="pr-rm" data-id="${esc(String(r.id))}" title="点击取消展示">✓ 展示中</button>`, true)).join('')}</div>`
      : '<div class="empty" style="padding:22px">未选择展示的书评，从下方添加</div>';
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
  if (!favorites.length) return '<div class="hint" style="margin:0 14px">还没有收藏作品</div>';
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
    reviewShow: picked.length ? picked : null, // null = 未固定（展示最新 10 条）
    favShow: pickedFav.length ? pickedFav : null, // null = 默认（最近 12 部）
    // 编辑界面运行态（全部随草稿丢弃）：书评 B 底部抽屉 / C 侧滑抽屉与搜索词；
    // 精选+收藏 1 底部选书抽屉 / 2 侧滑管理面板 / 3 候选墙的搜索词与来源；单槽候选缓存。
    reviewSheet: false, reviewDrawer: false, reviewQ: '',
    sheet: null, sheetQ: '', sheetSrc: 'added',
    drawer: false, drawerTab: 'feat', drawerQ: '', drawerSrc: 'added',
    wallSrcFeat: 'added', wallQFeat: '', wallQFav: '',
    candKey: '', candItems: null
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
    const valid = new Set(reviews.map(r => String(r.id)));
    const ordered = [...new Set(ed.reviewShow.map(String))].filter(id => valid.has(id)).slice(0, PROFILE_REVIEW_SHOW_MAX);
    if (!ordered.length) return toast('至少保留 1 条要展示的书评，或点「恢复默认」后再保存');
    reviewShow = ordered; // 手动保存即固定名单（不再折叠回 null）；恢复默认（ed.reviewShow=null）才回到跟随最新
  }
  let favShow = null;
  if (favorites.length && Array.isArray(ed.favShow)) {
    const valid = new Set(favorites.map(c => String(c.id)));
    const ordered = [...new Set(ed.favShow.map(String))].filter(id => valid.has(id)).slice(0, PROFILE_FAV_SHOW_MAX);
    if (!ordered.length) return toast('至少保留 1 部要展示的收藏，或点「恢复默认」后再保存');
    const def = profileDefaultFavoriteIds(favorites);
    const isDef = ordered.length === def.length && ordered.every((x, i) => x === def[i]);
    favShow = isDef ? null : ordered; // 按草稿顺序提交；恰好等于默认最近 12 部时存 null，继续跟随最近收藏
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
      sigInput.style.height = sigInput.scrollHeight + 'px';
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

  /* ---------------- 编辑界面交互（按个性化设置里的三套风格分流） ----------------
   * 所有按钮/输入都委托到 .profile-page 根容器（每次 render() 重建，不会累积监听）：
   *   data-pe 动作 → 改草稿 → 局部重绘受影响的展柜/浮层；
   *   候选来源：精选「最近添加 / 页数最多」走后端 /api/profile/candidates，「我的收藏」与收藏候选直接用内存里的 favorites。 */
  const root = document.querySelector('#content .profile-page');
  if (root) {
    let candTimer = 0, candSeq = 0;
    const styleNow = () => ({ review: profileReviewStyle(), showcase: profileShowcaseStyle() });
    const favShownIds = () => profileEditShownFavorites(ed, favorites).map(c => String(c.id));
    const favLocalCands = q => {
      const kw = String(q || '').trim().toLowerCase();
      return kw ? favorites.filter(c => String(c.title || '').toLowerCase().indexOf(kw) >= 0) : favorites;
    };
    const reportCands = (kind, src, q) => {
      if (kind === 'fav' || src === 'fav') return favLocalCands(q);
      const key = src + '|' + q;
      return ed.candKey === key && Array.isArray(ed.candItems) ? ed.candItems : null;
    };
    const candDesc = () => {
      const st = styleNow().showcase;
      if (st === '1' && ed.sheet) return { host: 'peSheetGrid', kind: ed.sheet, src: ed.sheetSrc, q: ed.sheetQ || '' };
      if (st === '2' && ed.drawer) return { host: 'peDrawerGrid', kind: ed.drawerTab === 'fav' ? 'fav' : 'feat', src: ed.drawerSrc, q: ed.drawerQ || '' };
      if (st === '3') return { host: 'peWallFeatGrid', kind: 'feat', src: ed.wallSrcFeat || 'added', q: ed.wallQFeat || '' };
      return null;
    };
    const drawCandHost = (hostId, kind, list) => {
      const el = byId(hostId); if (!el) return;
      const ids = kind === 'feat' ? ed.featured.map(x => x.id) : favShownIds();
      pePaint(el, profileCandGridHtml(kind, list, ids));
    };
    /** 渲染当前可见的候选网格：本地来源立即画；库内来源查缓存 / 防抖请求（带序号丢弃过期响应）。 */
    const paintCands = immediate => {
      const desc = candDesc(); if (!desc) return;
      if (desc.kind === 'fav' || desc.src === 'fav') { drawCandHost(desc.host, desc.kind, favLocalCands(desc.q)); return; }
      const key = desc.src + '|' + desc.q;
      if (ed.candKey === key && Array.isArray(ed.candItems)) { drawCandHost(desc.host, desc.kind, ed.candItems); return; }
      drawCandHost(desc.host, desc.kind, null);
      const seq = ++candSeq;
      clearTimeout(candTimer);
      const run = () => {
        api(`/api/profile/candidates?q=${encodeURIComponent(desc.q)}&limit=60&sort=${desc.src === 'pages' ? 'pages' : 'added'}`)
          .then(r => {
            const items = r.items || [];
            ed.candKey = key; ed.candItems = items;
            if (seq !== candSeq) return;
            const now = candDesc();
            if (now && now.host === desc.host && (now.src + '|' + now.q) === key) drawCandHost(now.host, now.kind, items);
          })
          .catch(err => {
            if (seq !== candSeq) return;
            const now = candDesc();
            if (now && now.host === desc.host) pePaint(byId(desc.host), `<div class="pe-empty">${esc(err.message || '候选加载失败')}</div>`);
          });
      };
      if (immediate) run(); else candTimer = setTimeout(run, 220);
    };
    const paintReviewOverlay = () => pePaint(byId('prOverlayHost'), profileReviewOverlayHtml(ed, reviews));
    const paintReviewOverlayCand = () => { const el = byId('prDrawerCand'); if (el) pePaint(el, profileReviewDrawerCandHtml(ed, reviews)); };
    const paintReviewSheetList = () => { const el = byId('prSheetList'); if (el) pePaint(el, profileReviewSheetListHtml(ed, reviews)); };
    const paintReviews = () => {
      pePaint(byId('reviewsBody'), profileReviewBodyHtml(ed, reviews));
      const cnt = byId('prHeadCount'); if (cnt) cnt.innerHTML = `展示中 <b>${profileEditShownReviews(ed, reviews).length}</b> / ${PROFILE_REVIEW_SHOW_MAX}`;
    };
    const paintFeatured = () => {
      pePaint(byId('featuredBody'), profileFeaturedBodyHtml(ed));
      const cnt = byId('featHeadCount'); if (cnt) cnt.innerHTML = `展示中 <b>${ed.featured.length}</b> / 8`;
    };
    const paintFavorites = () => {
      pePaint(byId('favoritesBody'), profileFavoritesBodyHtml(ed, favorites));
      const cnt = byId('favHeadCount'); if (cnt) cnt.innerHTML = `展示中 <b>${favShownIds().length}</b> / ${PROFILE_FAV_SHOW_MAX}`;
    };
    const paintWall = kind => {
      const host = byId(kind === 'feat' ? 'peWallFeat' : 'peWallFav'); if (!host) return;
      const list = kind === 'feat'
        ? reportCands('feat', ed.wallSrcFeat || 'added', ed.wallQFeat || '')
        : favLocalCands(ed.wallQFav || '');
      pePaint(host, profileWallHtml(kind, ed, favorites, list));
    };
    const paintShowcaseOverlay = () => pePaint(byId('peOverlayHost'), profileShowcaseOverlayHtml(ed, favorites));
    /** 展柜增删/调序后统一刷新：三块展柜计数 + 对应风格的浮层或候选墙。 */
    const refreshShowcaseUi = () => {
      const st = styleNow().showcase;
      paintFeatured(); paintFavorites();
      if (st === '1' && ed.sheet) { paintShowcaseOverlay(); paintCands(true); }
      else if (st === '2' && ed.drawer) { paintShowcaseOverlay(); paintCands(true); }
      else if (st === '3') { paintWall('feat'); paintWall('fav'); paintCands(true); }
    };

    /* 书评：增删（A/B 按最新归一顺序，C 保留草稿顺序）、调序、恢复默认。 */
    const toggleReview = (id, force) => {
      const style = styleNow().review;
      const ids = profileEditShownReviews(ed, reviews).map(r => String(r.id));
      const i = ids.indexOf(id);
      if (i >= 0 && force !== true) ids.splice(i, 1);
      else if (i < 0) {
        if (ids.length >= PROFILE_REVIEW_SHOW_MAX) return peToast(`最多展示 ${PROFILE_REVIEW_SHOW_MAX} 条书评，先取消一条再选`);
        ids.push(id);
      } else return;
      profileSetReviewShow(ed, ids, reviews, style === 'c');
      paintReviews(); paintReviewOverlay();
    };
    const moveReview = (id, dir) => {
      const ids = profileEditShownReviews(ed, reviews).map(r => String(r.id));
      const i = ids.indexOf(id), j = i + dir;
      if (i < 0 || j < 0 || j >= ids.length) return;
      ids[i] = ids[j]; ids[j] = id;
      profileSetReviewShow(ed, ids, reviews, true);
      paintReviews(); paintReviewOverlay();
    };
    /* 精选 / 收藏：移除、‹ › 调序、候选点选（上限 8 / 12）。 */
    const findWork = id => favorites.find(c => String(c.id) === id) || (ed.candItems || []).find(c => String(c.id) === id) || null;
    const removeWork = (kind, id) => {
      if (kind === 'feat') {
        const i = ed.featured.findIndex(x => x.id === id);
        if (i < 0) return;
        ed.featured.splice(i, 1);
      } else {
        profileSetFavShow(ed, favShownIds().filter(x => x !== id), favorites);
      }
      refreshShowcaseUi();
    };
    const moveWork = (kind, id, dir) => {
      if (kind === 'feat') {
        const arr = ed.featured, i = arr.findIndex(x => x.id === id), j = i + dir;
        if (i < 0 || j < 0 || j >= arr.length) return;
        const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
      } else {
        const ids = favShownIds(), i = ids.indexOf(id), j = i + dir;
        if (i < 0 || j < 0 || j >= ids.length) return;
        ids[i] = ids[j]; ids[j] = id;
        profileSetFavShow(ed, ids, favorites);
      }
      refreshShowcaseUi();
    };
    const toggleWork = (kind, id) => {
      if (kind === 'feat') {
        const i = ed.featured.findIndex(x => x.id === id);
        if (i >= 0) ed.featured.splice(i, 1);
        else {
          if (ed.featured.length >= 8) return peToast('精选最多展示 8 部，先移除一部再加');
          const c = findWork(id); if (!c) return;
          ed.featured.push({ id, title: c.title || '未知作品', coverUrl: c.coverUrl || '' });
        }
      } else {
        const ids = favShownIds(), i = ids.indexOf(id);
        if (i >= 0) ids.splice(i, 1);
        else {
          if (ids.length >= PROFILE_FAV_SHOW_MAX) return peToast(`我的收藏最多展示 ${PROFILE_FAV_SHOW_MAX} 部，先移除一部再加`);
          if (!favorites.some(c => String(c.id) === id)) return;
          ids.push(id);
        }
        profileSetFavShow(ed, ids, favorites);
      }
      refreshShowcaseUi();
    };

    root.addEventListener('click', e => {
      const t = e.target.closest ? e.target.closest('[data-pe]') : null;
      if (!t || !root.contains(t)) return;
      const act = t.dataset.pe, id = t.dataset.id || '', kind = t.dataset.kind === 'fav' ? 'fav' : 'feat';
      switch (act) {
        case 'pr-rm': return toggleReview(id, false);
        case 'pr-add': return toggleReview(id, true);
        case 'pr-add-full': return peToast(`最多展示 ${PROFILE_REVIEW_SHOW_MAX} 条书评，先取消一条再选`);
        case 'pr-toggle': return toggleReview(id);
        case 'pr-up': return moveReview(id, -1);
        case 'pr-down': return moveReview(id, 1);
        case 'pr-reset': ed.reviewShow = null; paintReviews(); paintReviewOverlay(); return peToast(`已恢复默认：最新 ${PROFILE_REVIEW_SHOW_MAX} 条书评`);
        case 'pr-sheet-open': ed.reviewSheet = true; ed.reviewQ = ''; return paintReviewOverlay();
        case 'pr-sheet-close': ed.reviewSheet = false; return paintReviewOverlay();
        case 'pr-drawer-open': ed.reviewDrawer = true; ed.reviewQ = ''; return paintReviewOverlay();
        case 'pr-drawer-close': ed.reviewDrawer = false; return paintReviewOverlay();
        case 'pe-rm': return removeWork(kind, id);
        case 'pe-mv': return moveWork(kind, id, Number(t.dataset.dir) < 0 ? -1 : 1);
        case 'pe-reset':
          if (kind !== 'fav') return;
          ed.favShow = null; refreshShowcaseUi(); return peToast(`已恢复默认：最近收藏的 ${PROFILE_FAV_SHOW_MAX} 部`);
        case 'pe-sheet-open': ed.sheet = kind; ed.sheetQ = ''; ed.sheetSrc = 'added'; paintShowcaseOverlay(); paintCands(true); return;
        case 'pe-sheet-close': ed.sheet = null; return paintShowcaseOverlay();
        case 'pe-drawer-open': ed.drawer = true; ed.drawerTab = kind; ed.drawerQ = ''; ed.drawerSrc = 'added'; paintShowcaseOverlay(); paintCands(true); return;
        case 'pe-drawer-close': ed.drawer = false; return paintShowcaseOverlay();
        case 'pe-drawer-tab': ed.drawerTab = t.dataset.tab === 'fav' ? 'fav' : 'feat'; ed.drawerQ = ''; paintShowcaseOverlay(); paintCands(true); return;
        case 'pe-src': {
          const src = ['added', 'fav', 'pages'].includes(t.dataset.src) ? t.dataset.src : 'added';
          const scope = t.dataset.scope;
          if (scope === 'sheet') { ed.sheetSrc = src; ed.sheetQ = ''; paintShowcaseOverlay(); paintCands(true); }
          else if (scope === 'drawer') { ed.drawerSrc = src; ed.drawerQ = ''; paintShowcaseOverlay(); paintCands(true); }
          else if (scope === 'wall') { ed.wallSrcFeat = src; ed.wallQFeat = ''; paintWall('feat'); paintCands(true); }
          return;
        }
        case 'pe-toggle': return toggleWork(kind, id);
        default: return;
      }
    });
    root.addEventListener('input', e => {
      const t = e.target, id = t && t.id;
      if (!id) return;
      if (id === 'prSheetSearch') { ed.reviewQ = t.value; paintReviewSheetList(); return; }
      if (id === 'prDrawerSearch') { ed.reviewQ = t.value; paintReviewOverlayCand(); return; }
      if (id === 'peSheetSearch') { ed.sheetQ = t.value; paintCands(false); return; }
      if (id === 'peDrawerSearch') { ed.drawerQ = t.value; paintCands(false); return; }
      if (id === 'peWallFeatQ') { ed.wallQFeat = t.value; paintCands(false); return; }
      if (id === 'peWallFavQ') {
        ed.wallQFav = t.value;
        const el = byId('peWallFavGrid');
        if (el) pePaint(el, profileCandGridHtml('fav', favLocalCands(ed.wallQFav), favShownIds()));
      }
    });
    // 方案 3 候选墙初始加载精选候选（其余风格进入编辑态时浮层都是关的，等点开再取）。
    if (styleNow().showcase === '3') paintCands(true);
  }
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
  const editShowStyle = editing ? profileShowcaseStyle() : '';
  const featuredHtml = `<section class="profile-section showcase profile-featured-section">
    ${showcaseHead('精选', editing ? profileShowcaseToolsHtml('feat', ed, favorites) : '')}
    <div id="featuredBody">${editing ? profileFeaturedBodyHtml(ed) : featuredGridHtml(featList, '还没有精选作品，点「编辑个人资料」挑选')}</div>
    ${editing && editShowStyle === '3' ? `<div id="peWallFeat">${profileWallHtml('feat', ed, favorites, null)}</div>` : ''}
  </section>`;
  const reviewsHtml = `<section class="profile-section showcase">
    ${showcaseHead('我的书评', editing ? profileReviewToolsHtml(ed, reviews) : '')}
    <div id="reviewsBody">${editing ? profileReviewBodyHtml(ed, reviews) : (reviews.length
      ? (shownReviews.length ? reviewListHtml(shownReviews) : '<div class="empty" style="padding:26px">未选择展示的书评</div>')
      : '<div class="empty" style="padding:26px">还没有写过书评</div>')}</div>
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
            ? (shownFavorites.length ? favoriteGridHtml(shownFavorites) : '<div class="empty" style="padding:26px">未选择展示的收藏</div>')
            : '<div class="hint" style="margin:0">还没有收藏作品</div>')}</div>
          ${editing && editShowStyle === '3' ? `<div id="peWallFav">${profileWallHtml('fav', ed, favorites, favorites)}</div>` : ''}
        </section>
        ${editing ? `<div id="peOverlayHost">${profileShowcaseOverlayHtml(ed, favorites)}</div>` : ''}
      </div>
      </div>
      ${asideHtml}
    </div>
  </div>`;
}
