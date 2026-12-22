'use strict';

/**
 * E-Hentai 识图兜底用的感知哈希（纯 JS，零依赖）。
 * dHash：把图片缩成灰度 (size+1) x size 网格，比较每行相邻像素，得到 size*size 位指纹。
 * 8x8 位 → 64 位（16 位十六进制字符串），汉明距离 ≤ 8 视为「很可能同一张图」。
 * 浏览器端由插件前端用 canvas 把图片画成 9x8 后调用同一算法。
 */

const HEX = '0123456789abcdef';

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/** 把 RGBA 像素数据按区域平均缩成灰度网格（cols x rows）。 */
function rgbaToGray(rgba, width, height, cols, rows) {
  const grid = new Float64Array(cols * rows);
  if (!rgba || !width || !height || rgba.length < width * height * 4) return grid;
  for (let y = 0; y < rows; y++) {
    const y0 = Math.floor(y * height / rows);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * height / rows));
    for (let x = 0; x < cols; x++) {
      const x0 = Math.floor(x * width / cols);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * width / cols));
      let sum = 0, n = 0;
      for (let sy = y0; sy < y1 && sy < height; sy++) {
        for (let sx = x0; sx < x1 && sx < width; sx++) {
          const i = (sy * width + sx) * 4;
          const a = rgba[i + 3] === undefined ? 255 : rgba[i + 3];
          // 透明像素按白底合成，避免 PNG 透明背景干扰灰度。
          const r = rgba[i] * a / 255 + 255 * (1 - a / 255);
          const g = rgba[i + 1] * a / 255 + 255 * (1 - a / 255);
          const b = rgba[i + 2] * a / 255 + 255 * (1 - a / 255);
          sum += 0.299 * r + 0.587 * g + 0.114 * b;
          n++;
        }
      }
      grid[y * cols + x] = n ? sum / n : 0;
    }
  }
  return grid;
}

/**
 * 接受三种输入：
 *  - { data: Uint8ClampedArray|Array, width, height }（ImageData 或 9x8 的 RGBA 小图）；
 *  - 长度 (size+1)*size 的灰度数组（已缩放好的灰度图）；
 *  - rows x cols 的二维灰度数组。
 * @returns {string} size*size 位的十六进制指纹（size=8 时为 16 位）
 */
function dHash(imageData, size = 8) {
  const s = Math.max(2, Math.min(16, Math.floor(Number(size) || 8)));
  const cols = s + 1, rows = s;
  let grid;
  if (imageData && imageData.data && imageData.width && imageData.height) {
    grid = rgbaToGray(imageData.data, imageData.width, imageData.height, cols, rows);
  } else if (Array.isArray(imageData) && Array.isArray(imageData[0])) {
    grid = new Float64Array(cols * rows);
    for (let y = 0; y < rows; y++) {
      const row = imageData[y] || [];
      for (let x = 0; x < cols; x++) grid[y * cols + x] = Number(row[x]) || 0;
    }
  } else if (imageData && typeof imageData.length === 'number' && imageData.length >= cols * rows) {
    grid = imageData;
  } else {
    return '';
  }
  let hex = '';
  let nibble = 0, bits = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < s; x++) {
      const left = grid[y * cols + x];
      const right = grid[y * cols + x + 1];
      nibble = (nibble << 1) | (left > right ? 1 : 0);
      bits++;
      if (bits === 4) { hex += HEX[nibble]; nibble = 0; bits = 0; }
    }
  }
  if (bits) hex += HEX[(nibble << (4 - bits)) & 0xf];
  return hex;
}

const POP = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/** 两个十六进制指纹的汉明距离（不同位数）。 */
function hamming(a, b) {
  const x = String(a || '').replace(/^0x/i, '').toLowerCase();
  const y = String(b || '').replace(/^0x/i, '').toLowerCase();
  if (!x || !y || x.length !== y.length) return Infinity;
  let dist = 0;
  for (let i = 0; i < x.length; i++) {
    const nx = parseInt(x[i], 16), ny = parseInt(y[i], 16);
    if (Number.isNaN(nx) || Number.isNaN(ny)) return Infinity;
    dist += POP[(nx ^ ny) & 0xf];
  }
  return dist;
}

/** 默认阈值：64 位里最多差 8 位（约 87.5% 相似）。 */
function isLikelySame(a, b, maxDistance = 8) {
  const d = hamming(a, b);
  return d !== Infinity && d <= maxDistance;
}

module.exports = { dHash, hamming, isLikelySame, rgbaToGray };
