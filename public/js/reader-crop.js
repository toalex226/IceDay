/* IceDay 前端 · reader-crop.js
 * 阅读器自动裁剪白边：检测、缓存、clip-path 应用与设置保存。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/** 按当前习惯重建图片区与点击区；习惯切换时无需重开阅读器。 */
/* ---------------- 自动裁剪白边（阅读器） ----------------
 * 漫画扫描页四周常有白边，铺在屏幕上白白吃掉一圈空间。这里在显示层自动识别并裁掉：
 *   1) 把页面图缩到约 360px 分析（不碰原图、不产生新文件）；
 *   2) 四角取样取中位色当「底色」，支持白边、黑边、泛黄纸色；
 *   3) 从四边逐行 / 逐列扫描，与底色差异超过容差的像素占比够低就判为空边；
 *   4) 不做 DOM 结构改动，只用 clip-path + transform 把内容区放大铺回原来的显示框。
 *      clip-path 在元素局部坐标生效后会随 transform 一起变换，内容区恰好映射回原框，
 *      因此布局尺寸不变，翻页 / 双页 / 缩放 / 书页模式等逻辑零侵入，关闭即恢复。 */
const CROP_ANALYZE_SIDE = 360;
const cropBoxCache = new Map(); // 页面地址 -> 裁剪框比例（null=无需裁剪），避免翻回来重复分析
function cropConf() {
  const s = state.boot?.settings || {};
  return {
    on: !!s.autoCrop,
    tol: Math.max(4, Math.min(80, Number(s.cropTolerance) || 28)),
    smart: s.cropSmartBg !== false
  };
}
/** 返回 {l,t,r,b} 四边应裁掉的比例；无需裁或无法分析时返回 null。 */
function detectCropBox(img) {
  const nw = img.naturalWidth, nh = img.naturalHeight;
  if (!nw || !nh) return null;
  const scale = Math.min(1, CROP_ANALYZE_SIDE / Math.max(nw, nh));
  const w = Math.max(1, Math.round(nw * scale)), h = Math.max(1, Math.round(nh * scale));
  let data;
  try {
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    if (!cx) return null;
    cx.drawImage(img, 0, 0, w, h);
    data = cx.getImageData(0, 0, w, h).data;
  } catch (_) { return null; } // 图片解码失败 / 被污染：不裁，保持原样
  const conf = cropConf();
  // 底色：四角小块像素各通道取中位值，比平均值更抗扫描噪点、装订线阴影。
  let bg = [255, 255, 255];
  if (conf.smart) {
    const samples = [], m = Math.max(2, Math.round(Math.min(w, h) * 0.04));
    for (const [ox, oy] of [[0, 0], [w - m, 0], [0, h - m], [w - m, h - m]]) {
      for (let y = oy; y < Math.min(h, oy + m); y += 2)
        for (let x = ox; x < Math.min(w, ox + m); x += 2) {
          const i = (y * w + x) * 4; samples.push([data[i], data[i + 1], data[i + 2]]);
        }
    }
    if (samples.length) {
      const med = k => samples.map(s => s[k]).sort((a, b) => a - b)[Math.floor(samples.length / 2)];
      bg = [med(0), med(1), med(2)];
    }
  }
  const tol = conf.tol;
  const isInk = i => Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2])) > tol;
  // 一行 / 一列里「非底色」像素占比超过 0.8% 才算有内容：容忍零星噪点，但遇到画面立刻停。
  const rowInk = y => {
    let n = 0; const need = Math.max(1, Math.ceil(w * 0.008));
    for (let x = 0; x < w; x++) if (isInk((y * w + x) * 4) && ++n >= need) return true;
    return false;
  };
  const colInk = x => {
    let n = 0; const need = Math.max(1, Math.ceil(h * 0.008));
    for (let y = 0; y < h; y++) if (isInk((y * w + x) * 4) && ++n >= need) return true;
    return false;
  };
  let top = 0, bottom = h - 1, left = 0, right = w - 1;
  while (top < bottom && !rowInk(top)) top++;
  while (bottom > top && !rowInk(bottom)) bottom--;
  while (left < right && !colInk(left)) left++;
  while (right > left && !colInk(right)) right--;
  // 内容太少说明是空白页 / 纯色装饰页，别把一个噪点放大成整屏。
  if (right - left < w * 0.2 || bottom - top < h * 0.2) return null;
  // 留一点余量，避免贴着画面边缘把抗锯齿切掉。
  const pad = Math.max(1, Math.round(Math.min(w, h) * 0.006));
  const l = Math.max(0, left - pad) / w, t = Math.max(0, top - pad) / h;
  const r = Math.max(0, w - 1 - right - pad) / w, b = Math.max(0, h - 1 - bottom - pad) / h;
  if (l + t + r + b < 0.02) return null; // 原本就没明显白边
  return { l, t, r, b };
}
function clearAutoCrop(img) {
  if (!img || !img.style) return;
  img.style.clipPath = ''; img.style.transform = ''; img.style.transformOrigin = '';
  delete img.dataset.cropped;
}
/** 对单张阅读器图片应用 / 撤销裁剪；由图片 load 与设置变更共同驱动。 */
function applyAutoCrop(img) {
  if (!img || img.tagName !== 'IMG' || !img.closest('#reader')) return;
  if (!cropConf().on || !reader || !img.naturalWidth) return clearAutoCrop(img);
  const url = img.currentSrc || img.src;
  if (!cropBoxCache.has(url)) {
    if (cropBoxCache.size > 300) cropBoxCache.clear(); // 换作品时防止无限增长
    cropBoxCache.set(url, detectCropBox(img));
  }
  const box = cropBoxCache.get(url);
  if (!box) return clearAutoCrop(img);
  const cw = 1 - box.l - box.r, ch = 1 - box.t - box.b;
  if (cw < 0.05 || ch < 0.05) return clearAutoCrop(img);
  const sx = 1 / cw, sy = 1 / ch;
  img.style.clipPath = `inset(${(box.t * 100).toFixed(3)}% ${(box.r * 100).toFixed(3)}% ${(box.b * 100).toFixed(3)}% ${(box.l * 100).toFixed(3)}%)`;
  img.style.transformOrigin = '0 0';
  // 先 scale 再 translate：translate 的百分比按元素自身尺寸算，内容区正好落回原显示框。
  img.style.transform = `translate(${(-box.l * sx * 100).toFixed(3)}%, ${(-box.t * sy * 100).toFixed(3)}%) scale(${sx.toFixed(5)}, ${sy.toFixed(5)})`;
  img.dataset.cropped = '1';
}
/** 设置变更后重算全部已加载页面（容差或底色模式变了，缓存也必须作废）。 */
function refreshAutoCrop() {
  cropBoxCache.clear();
  document.querySelectorAll('#reader img').forEach(im => {
    if (im.complete && im.naturalWidth) applyAutoCrop(im); else clearAutoCrop(im);
  });
}
/** 裁剪偏好独立于「保存设置」：改一项立刻生效 + 静默落盘，避免用户改完忘了点保存。 */
async function saveCropSettings(patch) {
  Object.assign(state.boot.settings, patch);
  refreshAutoCrop();
  try {
    const r = await api('/api/settings', { method: 'POST', body: patch });
    if (r?.settings) Object.assign(state.boot.settings, r.settings);
  } catch (e) { toast('裁剪设置保存失败：' + e.message); }
}
function resetCropSettings() {
  const d = { autoCrop: false, cropTolerance: 28, cropSmartBg: true };
  const on = $('#setAutoCrop'), tol = $('#setCropTolerance'), smart = $('#setCropSmartBg'), val = $('#cropTolVal');
  if (on) on.checked = false;
  if (tol) tol.value = '28';
  if (smart) smart.checked = true;
  if (val) val.textContent = '28';
  return saveCropSettings(d);
}
