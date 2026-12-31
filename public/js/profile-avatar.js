/* IceDay 前端 · profile-avatar.js
 * 个人中心：头像预设与框选裁剪器。由 profile.js 拆分而来。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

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
