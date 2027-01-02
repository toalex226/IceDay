/* IceDay 前端 · reader-crop.js
 * 阅读器自动裁剪白边：检测、缓存、clip-path 应用与设置保存。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/** 按当前习惯重建图片区与点击区；习惯切换时无需重开阅读器。 */
/* ---------------- 自动裁剪白边（阅读器） ----------------
 * 漫画扫描页四周常有白边，铺在屏幕上白白吃掉一圈空间。这里在显示层自动识别并裁掉（不碰原图、不产生新文件）：
 *   1) 把页面图缩到约 480px 分析（保留足够精度分辨细黑线与噪点）；
 *   2) 取页面外圈 2% 边带做 32³ 量化直方图，像素最多的桶当「底色」：支持白边、黑边、泛黄纸色；
 *      边带主色覆盖率 < 45%（满版出血画面）或底色饱和度过高（彩色底，属画面本身）→ 整页不裁；
 *   3) 逐行 / 逐列统计与底色的通道最大差超过容差的「内容像素」，行/列内容占比达到 0.4% 才算内容
 *      （容忍零星噪点、JPEG 脏点）；贴外缘 1% 内厚度 ≤ 0.6% 且其后有 ≥1.2% 空白带的孤立薄噪带
 *      （扫描黑线 / 装订阴影）当杂边跳过，不撑住边界；
 *   4) 内容区小于 20% 或裁量不足 2% 时不动，避免把空白页 / 装饰页放大成整屏；
 *   5) 不做 DOM 结构改动，只用 clip-path + transform 把内容区放大铺回原来的显示框。
 *      clip-path 在元素局部坐标生效后会随 transform 一起变换，内容区恰好映射回原框，
 *      因此布局尺寸不变，翻页 / 双页 / 缩放等逻辑零侵入，关闭即恢复。
 * 参考实现：KCC 的边带杂质判据与底色/彩页保护、python-border-autocrop 的填充比例与色距双阈值。 */
const CROP_ANALYZE_SIDE = 480;
const CROP_MIN_KEEP = 0.2;        // 内容区最小保留比例（宽 / 高）
const CROP_BG_MIN_COVERAGE = 0.45; // 外圈边带主色占比下限：低于它说明边带是画面本身（满版/出血页），不裁
const CROP_BG_MAX_SAT = 48;       // 底色通道差上限：超过它视为彩色底（画面出血），不裁
const cropBoxCache = new Map(); // 页面地址 -> 裁剪框比例（null=无需裁剪），避免翻回来重复分析
function cropConf() {
  const s = state.boot?.settings || {};
  return {
    on: !!s.autoCrop,
    tol: Math.max(4, Math.min(80, Number(s.cropTolerance) || 28)),
    smart: s.cropSmartBg !== false
  };
}
/** 外圈边带（厚 2% 最小边）取底色：量化直方图找众数桶并求桶内平均色，返回 { bg:[r,g,b], coverage }。 */
function cropBgFromRing(data, w, h) {
  const band = Math.max(2, Math.round(Math.min(w, h) * 0.02));
  const hist = new Int32Array(32768), sum = new Int32Array(32768 * 3);
  let total = 0;
  const add = (x, y) => {
    const i = (y * w + x) * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    hist[key]++; sum[key * 3] += r; sum[key * 3 + 1] += g; sum[key * 3 + 2] += b; total++;
  };
  for (let y = 0; y < h; y++) {
    if (y < band || y >= h - band) {
      for (let x = 0; x < w; x++) add(x, y);
    } else {
      const xr = Math.max(band, w - band);
      for (let x = 0; x < band; x++) add(x, y);
      for (let x = xr; x < w; x++) add(x, y);
    }
  }
  if (!total) return null;
  let best = 0, bestN = 0;
  for (let k = 0; k < 32768; k++) if (hist[k] > bestN) { bestN = hist[k]; best = k; }
  if (!bestN) return null;
  return {
    bg: [Math.round(sum[best * 3] / bestN), Math.round(sum[best * 3 + 1] / bestN), Math.round(sum[best * 3 + 2] / bestN)],
    coverage: bestN / total
  };
}
/** 纯像素算法（不依赖 DOM，可离线验证）：data 为 RGBA 连续像素，w×h；返回 {l,t,r,b} 四边裁切比例或 null。 */
function detectCropBoxRGBA(data, w, h, conf) {
  if (!data || w < 8 || h < 8) return null;
  const tol = Math.max(1, Math.min(120, Number(conf?.tol) || 28));
  const smart = conf?.smart !== false;
  let bg = [255, 255, 255];
  if (smart) {
    const est = cropBgFromRing(data, w, h);
    if (!est) return null;
    if (est.coverage < CROP_BG_MIN_COVERAGE) return null; // 边圈没有统一底色：满版画面，不裁
    const sat = Math.max(est.bg[0], est.bg[1], est.bg[2]) - Math.min(est.bg[0], est.bg[1], est.bg[2]);
    if (sat > CROP_BG_MAX_SAT) return null; // 彩色底：画面出血，不裁
    bg = est.bg;
  }
  // 逐行 / 逐列统计「与底色差超过容差」的像素数（通道最大差，对白/黑/纸色都适用）。
  const rowCount = new Int32Array(h), colCount = new Int32Array(w);
  for (let y = 0; y < h; y++) {
    const base = y * w * 4;
    let rc = 0;
    for (let x = 0; x < w; x++) {
      const i = base + x * 4;
      if (Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2])) > tol) {
        rc++; colCount[x]++;
      }
    }
    rowCount[y] = rc;
  }
  const rowNeed = Math.max(2, Math.ceil(w * 0.004));
  const colNeed = Math.max(2, Math.ceil(h * 0.004));
  const rowHas = y => rowCount[y] >= rowNeed;
  const colHas = x => colCount[x] >= colNeed;
  /** 从外缘向内找第一条「主内容」行/列；跳过贴外缘的孤立薄噪带（扫描黑线 / 装订阴影）。
   *  has(i) 判定该行/列有内容，count(i) 取该行/列内容像素数，scanDim 为扫描方向长度，fromEnd 表示从末端扫。 */
  function scanEdge(has, count, scanDim, fromEnd) {
    const step = fromEnd ? -1 : 1;
    const start = fromEnd ? scanDim - 1 : 0;
    const inBounds = i => i >= 0 && i < scanDim;
    let i = start;
    while (inBounds(i) && !has(i)) i += step;
    if (!inBounds(i)) return -1;
    const outer = Math.max(1, Math.floor(scanDim * 0.01));
    if (Math.abs(i - start) <= outer) {
      let j = i, thick = 0, area = 0;
      while (inBounds(j) && has(j)) { thick++; area += count(j); j += step; }
      const thickMax = Math.max(1, Math.floor(scanDim * 0.006));
      const gapMin = Math.max(2, Math.floor(scanDim * 0.012));
      const tiny = area <= (w * h) * 0.004; // 噪带总像素极少，排除整块细线画面
      let k = j, gap = 0;
      while (inBounds(k) && !has(k)) { gap++; k += step; }
      if (inBounds(k) && thick <= thickMax && tiny && gap >= gapMin) return k; // 跳过噪带与之后空白，从主内容开始
    }
    return i;
  }
  const top = scanEdge(rowHas, y => rowCount[y], h, false);
  const bottom = scanEdge(rowHas, y => rowCount[y], h, true);
  const left = scanEdge(colHas, x => colCount[x], w, false);
  const right = scanEdge(colHas, x => colCount[x], w, true);
  if (top < 0 || bottom < 0 || left < 0 || right < 0) return null;
  // 内容太少说明是空白页 / 纯色装饰页，别把一个噪点放大成整屏。
  if (right - left < w * CROP_MIN_KEEP || bottom - top < h * CROP_MIN_KEEP) return null;
  // 留一点余量，避免贴着画面边缘把抗锯齿切掉。
  const pad = Math.max(1, Math.round(Math.min(w, h) * 0.006));
  const l = Math.max(0, left - pad) / w, t = Math.max(0, top - pad) / h;
  const r = Math.max(0, w - 1 - right - pad) / w, b = Math.max(0, h - 1 - bottom - pad) / h;
  if (l + t + r + b < 0.02) return null; // 原本就没明显白边
  return { l, t, r, b };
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
  return detectCropBoxRGBA(data, w, h, cropConf());
}
function clearAutoCrop(img) {
  if (!img || !img.style) return;
  img.style.clipPath = ''; img.style.transform = ''; img.style.transformOrigin = '';
  delete img.dataset.cropped;
}
/** 对单张阅读器图片应用 / 撤销裁剪；由图片 load 与设置变更共同驱动。 */
function applyAutoCrop(img) {
  if (!img || img.tagName !== 'IMG' || !img.closest('#reader') || img.closest('.rp-slice,.rpage.sliced')) return clearAutoCrop(img);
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
