'use strict';

/* 桌面窗口启动尺寸与还原尺寸的唯一归属。
 * 目标：启动即最大化（首帧工作区大屏，避免先窗口化再跳全屏的闪烁），
 * 同时让 Windows 记住「向下还原」后的默认尺寸为一行 4 部（大屏 1180×800，小屏按比例收窄）。
 * 注意：Electron 45 没有 setNormalBounds；必须先在正常态 setBounds 到目标矩形，再 maximize()，
 * 系统才会把这个矩形记为还原尺寸。两者都在窗口隐藏期间完成。 */

const DEFAULT_WIDTH = 1180;
const DEFAULT_HEIGHT = 800;
const MIN_RATIO_WIDTH = 900;
const MIN_RATIO_HEIGHT = 600;
const WIDTH_RATIO = 0.62;
const HEIGHT_RATIO = 0.72;

/** 依据主屏工作区计算还原矩形的纯函数。工作区无效（缺 screen / 0）时回退 1180×800。 */
function computeRestoreBounds(workArea) {
  const w = Number(workArea && workArea.width) || 0;
  const h = Number(workArea && workArea.height) || 0;
  if (!(w > 0 && h > 0)) return { x: 0, y: 0, width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
  const width = Math.min(DEFAULT_WIDTH, Math.max(MIN_RATIO_WIDTH, Math.round(w * WIDTH_RATIO)));
  const height = Math.min(DEFAULT_HEIGHT, Math.max(MIN_RATIO_HEIGHT, Math.round(h * HEIGHT_RATIO)));
  const ox = Number(workArea && workArea.x) || 0;
  const oy = Number(workArea && workArea.y) || 0;
  const x = ox + Math.max(0, Math.round((w - width) / 2));
  const y = oy + Math.max(0, Math.round((h - height) / 2));
  return { x, y, width, height };
}

/** 启动时把窗口置为最大化并写入 4 部还原尺寸；失败只记日志，绝不阻断调用方显示窗口。 */
function startMaximized(win, workArea, log) {
  const say = typeof log === 'function' ? log : () => {};
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return null;
  const bounds = computeRestoreBounds(workArea);
  try { win.setBounds(bounds); } catch (e) { say('设置还原尺寸失败：' + (e && e.message)); }
  try { win.maximize(); } catch (e) { say('最大化失败：' + (e && e.message)); }
  let normal = null;
  try { if (typeof win.getNormalBounds === 'function') normal = win.getNormalBounds(); } catch (_) {}
  say('IceDay 默认最大化启动；还原尺寸重置为 ' + bounds.width + 'x' + bounds.height + '（一行 4 部，关闭重开自动还原）');
  return { bounds, normal };
}

module.exports = {
  DEFAULT_WIDTH,
  DEFAULT_HEIGHT,
  computeRestoreBounds,
  startMaximized
};
