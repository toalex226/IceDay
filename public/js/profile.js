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
function showcaseHead(title, note = '') {
  return `<div class="showcase-head"><h2>${esc(title)}</h2>${note ? `<span>${esc(note)}</span>` : ''}</div>`;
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
/* 编辑个人资料：头像 / 名字 / 个性签名 / 精选作品，改完原地刷新个人中心。 */
function openProfileEditor() {
  const u = state.profile?.user || state.boot.user || {};
  const name = u.name || '本地用户', sig = u.signature || '';
  let avatar = u.avatar || '';
  const MAX = 8;
  let featured = (state.profile?.featured || []).map(c => ({ id: String(c.id), title: c.title || '未知作品', coverUrl: c.coverUrl || '' }));
  let results = [], searchTimer = 0;
  const preview = () => {
    const n = ($('#peName')?.value || '').trim() || '本地用户';
    const el = $('#peAvatar'); if (!el) return;
    el.innerHTML = avatar ? `<img src="${esc(avatar)}" alt="">` : esc(n.slice(0, 1).toUpperCase());
  };
  const renderSelected = () => {
    const box = $('#fpSelected'); if (!box) return;
    box.innerHTML = featured.length
      ? featured.map((c, i) => `<span class="fp-chip" title="${esc(c.title)}"><i>${esc(c.title)}</i><button type="button" data-rm="${i}" title="移除">×</button></span>`).join('')
      : '<span class="fp-empty">还没有挑选精选作品</span>';
    box.querySelectorAll('[data-rm]').forEach(btn => {
      btn.onclick = () => { featured.splice(Number(btn.dataset.rm), 1); renderSelected(); renderResults(); };
    });
    const cnt = $('#fpCount'); if (cnt) cnt.textContent = `已选 ${featured.length} / ${MAX}`;
  };
  const renderResults = () => {
    const box = $('#fpResults'); if (!box) return;
    box.innerHTML = results.length
      ? results.map(c => {
        const on = featured.some(x => x.id === String(c.id));
        return `<button type="button" class="fp-result ${on ? 'on' : ''}" data-id="${esc(c.id)}">
          <span class="fp-result-cover">${c.coverUrl ? `<img src="${esc(c.coverUrl)}" alt="">` : '<i>无封面</i>'}</span>
          <b>${esc(c.title || '未知作品')}</b>${on ? '<span class="fp-check">✓</span>' : ''}
        </button>`;
      }).join('')
      : '<div class="fp-empty">没有找到匹配的作品</div>';
    box.querySelectorAll('.fp-result').forEach(btn => {
      btn.onclick = () => {
        const c = results.find(x => String(x.id) === btn.dataset.id); if (!c) return;
        const i = featured.findIndex(x => x.id === String(c.id));
        if (i >= 0) featured.splice(i, 1);
        else {
          if (featured.length >= MAX) return toast(`精选最多 ${MAX} 部，先移除一部再添加`);
          featured.push({ id: String(c.id), title: c.title || '未知作品', coverUrl: c.coverUrl || '' });
        }
        renderSelected(); renderResults();
      };
    });
  };
  const loadCandidates = async q => {
    try {
      const r = await api(`/api/profile/candidates?q=${encodeURIComponent(q)}&limit=60`);
      const input = $('#fpSearch'); if (!input || input.value.trim() !== q) return;
      results = r.items || []; renderResults();
    } catch (err) { const box = $('#fpResults'); if (box) box.innerHTML = `<div class="fp-empty">${esc(err.message || '加载失败')}</div>`; }
  };
  modal('编辑个人资料', `
    <div class="pe-row">
      <div class="pe-avatar" id="peAvatar"></div>
      <div class="pe-avatar-actions">
        <label class="btn small" for="peAvatarFile">更换头像</label>
        <input type="file" id="peAvatarFile" accept="image/*" hidden>
        <button type="button" class="btn small" id="peAvatarClear">恢复默认</button>
        <div class="hint" style="margin:6px 0 0">选图后可框选区域、设定尺寸与质量，随书库一起保存</div>
      </div>
    </div>
    <div class="form-row"><label>名字</label><input type="text" id="peName" maxlength="40" value="${esc(name)}"></div>
    <div class="form-row"><label>个性签名</label><input type="text" id="peSignature" maxlength="120" value="${esc(sig)}" placeholder="写一句个性签名"></div>
    <div class="fp-picker">
      <div class="fp-picker-head"><b>精选作品</b><span id="fpCount"></span></div>
      <div class="hint" style="margin:0 0 7px">从书库里挑选最多 ${MAX} 部，展示在「精选」展柜</div>
      <div class="fp-selected" id="fpSelected"></div>
      <input type="text" class="fp-search" id="fpSearch" maxlength="80" placeholder="搜索作品名 / 标签后点选（默认显示最近添加）">
      <div class="fp-results" id="fpResults"></div>
    </div>
  `, `<span class="spacer"></span><button class="btn" data-close>取消</button><button class="btn primary" id="peSave">保存</button>`, true);
  preview(); renderSelected(); loadCandidates('');
  $('#fpSearch').oninput = e => {
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    searchTimer = setTimeout(() => loadCandidates(q), 220);
  };
  $('#peAvatarFile').onchange = e => {
    const f = e.target.files?.[0]; if (!f) return;
    openAvatarCropper(f, dataUrl => { avatar = dataUrl; preview(); toast('头像已框选，点「保存」生效'); });
    e.target.value = '';
  };
  $('#peAvatarClear').onclick = () => { avatar = ''; preview(); };
  $('#peName').oninput = preview;
  $('#peSave').onclick = async () => {
    const n = ($('#peName').value || '').trim();
    if (!n) return toast('名字不能为空');
    try {
      const r = await api('/api/profile', { method: 'POST', body: {
        name: n, avatar, signature: ($('#peSignature').value || '').trim(), featured: featured.map(c => c.id)
      } });
      state.boot.user = r.user;
      if (state.profile) { state.profile.user = r.user; state.profile.featured = r.featured || []; }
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
  const signature = String(u.signature || '').trim();
  const signatureHtml = signature ? `<span class="profile-signature">${esc(signature)}</span>` : '';
  const avatar = u.avatar
    ? `<img src="${esc(u.avatar)}" alt="">`
    : esc(String(name).slice(0, 1).toUpperCase());
  const reviews = p.reviews || [], favorites = p.favorites || [], featured = p.featured || [];
  const comics = Number(st.comics) || 0, favCount = favorites.length, reviewCount = reviews.length;
  // 精选展柜：用户在「编辑个人资料」里亲自挑选，封面尺寸与「我的书评」一致。
  // 按已选数量决定列数：8 部铺成 4×2，尽量让每一排填满，不留右侧大块空白。
  const fpCols = ({ 1: 1, 2: 2, 3: 3, 4: 4, 5: 3, 6: 3, 7: 4, 8: 4 })[featured.length] || 4;
  const featuredHtml = `<section class="profile-section showcase profile-featured-section">
    ${showcaseHead('精选', featured.length ? `已选 ${featured.length} / 8 部` : '在编辑资料里挑选')}
    ${featured.length ? `<div class="profile-featured-grid" style="--fp-cols:${fpCols}">${featured.map(c => `
      <button type="button" class="profile-featured ${c.harmonyExempt ? 'harmony-exempt' : ''}" data-detail="${esc(c.id)}" title="${esc(c.title)}">
        <span class="profile-featured-cover">${c.coverUrl ? `<img data-src="${esc(c.coverUrl)}" alt="">` : '<i>无封面</i>'}</span>
        <b>${esc(c.title)}</b>
      </button>`).join('')}</div>` : '<div class="hint" style="margin:0 14px">还没有精选作品，点「编辑个人资料」挑选</div>'}
  </section>`;
  const asideHtml = `<aside class="profile-aside">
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
    <div class="profile-sticky" id="profileSticky">
      <div class="profile-sticky-inner">
        <div class="profile-sticky-avatar">${avatar}</div>
        <b class="profile-sticky-name">${esc(name)}</b>
      </div>
    </div>
    <header class="profile-hero">
      <div class="profile-hero-avatar">${avatar}</div>
      <div class="profile-hero-info">
        <div class="profile-hero-name"><h1>${esc(name)}</h1>${signatureHtml}</div>
      </div>
      <div class="profile-hero-side">
        <button type="button" class="btn small" id="editProfile">编辑个人资料</button>
      </div>
    </header>
    <div class="profile-columns">
      <div class="profile-main">
        ${featuredHtml}
        <section class="profile-section showcase">
          <div class="profile-section-head showcase-head"><h2>我的书评</h2><span>${reviews.length} 条</span></div>
          ${reviews.length ? (() => {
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
            reviews.forEach((r, i) => cols[i % 2].push(cardOf(r, i)));
            return `<div class="profile-review-list">
              <div class="profile-review-col">${cols[0].join('')}</div>
              <div class="profile-review-col profile-review-col--offset">${cols[1].join('')}</div>
            </div>`;
          })() : '<div class="empty" style="padding:26px">还没有写过书评</div>'}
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
  setTimeout(updateProfileSticky, 0);
}
