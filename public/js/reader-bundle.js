/* IceDay 前端 · reader-bundle.js
 * 阅读器：合集顺序连播、边缘提示与分册选择器。由 reader-ui.js 拆分而来。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 合集：顺序播放 ---------------- */
/** 顶部一行提示：已自动切换至第 N 部。5 秒后淡出，翻页也会立刻消失。 */
function showSeqTip(text) {
  const host = $('#reader');
  if (!host) return;
  let el = $('#seqTip');
  if (!el) {
    el = document.createElement('div');
    el.id = 'seqTip'; el.className = 'seq-tip';
    host.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(seqTipTimer);
  seqTipTimer = setTimeout(hideSeqTip, 5000);
}
function hideSeqTip() {
  clearTimeout(seqTipTimer); seqTipTimer = 0;
  const el = $('#seqTip'); if (el) el.classList.remove('show');
}
/** 当前这一屏是否已经顶到该部的首/末，再翻就该换部了。 */
function seqAtEdge(d) {
  if (!reader) return false;
  if (habit().direction === 'down') return d > 0 ? scr.group >= groupCount() - 1 : scr.group <= 0;
  const step = habitStep(), n = reader.comic.pageUrls.length;
  const last = Math.floor((n - 1) / step) * step;
  return d > 0 ? reader.index >= last : reader.index <= 0;
}
/** 开始顺序播放：默认从合集上次读到的分册续读（该分册沿用自身页进度）；
 *  显式传 startIndex（如「从头开始」/ 选集播放）则从该部第 1 页开始。 */
async function startBundlePlay(bundle, startIndex = null, opts = {}) {
  const items = (bundle?.bundleItems || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
  if (items.length < 2) return toast('合集至少要 2 部作品才能顺序播放');
  const bp = bundle?.bundleProgress;
  let at, resume = !!opts.resume;
  if (startIndex === null || startIndex === undefined) {
    if (bp && Number(bp.order) >= 1) { at = Number(bp.order) - 1; resume = true; }
    else at = 0;
  } else {
    at = Number(startIndex) || 0;
  }
  at = Math.max(0, Math.min(items.length - 1, at));
  seqMode = { bundleId: bundle.id, items: items.map(m => ({ id: m.id, title: m.title, order: m.order })), idx: at - 1 };
  const ok = await seqGo(1, true, { resume });
  if (!ok && seqMode) { seqMode = null; toast('合集里没有可阅读的作品'); }
}

/** 选集播放：弹窗列出合集全部作品，点一部即从那部开始按编纂顺序接着读。 */
function openBundleEpisodePicker(bundle) {
  const items = (bundle?.bundleItems || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
  if (!items.length) return toast('合集里还没有作品');
  const rows = items.map((m, i) => {
    const lost = !m.canRead;
    const prog = Math.max(0, Number(m.progress) || 0);
    const pages = Number(m.pages) || 0;
    const read = pages && prog >= pages - 1 ? '已读完' : prog > 0 ? `读到第 ${prog + 1} 页` : '未读';
    return `<button type="button" class="ep-pick ${lost ? 'disabled' : ''}" data-eppick="${i}" ${lost ? 'disabled' : ''} title="${esc(m.title)}">
      <span class="ep-no">${esc(m.order ?? i + 1)}</span>
      <span class="ep-name">${esc(m.title)}${m.code ? `<small>禁漫号 ${esc(m.code)}</small>` : ''}</span>
      <span class="ep-meta">${lost ? '已失联' : `${pages || '?'} 页 · ${read}`}</span>
    </button>`;
  }).join('');
  modal('选集播放', `<div class="hint" style="margin:0 0 10px">从选中的那部开始阅读，读到底会按合集编纂顺序自动接下一部（共 ${items.length} 部）。</div>
    <div class="ep-pick-list">${rows}</div>`,
    `<span class="spacer"></span><button class="btn" data-close>取消</button>`);
  document.querySelectorAll('[data-eppick]').forEach(el => {
    el.onclick = () => {
      const i = Number(el.dataset.eppick);
      closeModal();
      startBundlePlay(bundle, i, { resume: true });
    };
  });
}
/** 顺序播放切到下一部（dir=1）或上一部（dir=-1）；跳过失联作品。
 *  first + opts.resume：首部按它自己的阅读进度续读（合集「继续阅读」）；
 *  其余首部/向后翻仍从第 1 页开始，向前翻（dir<0）落在该部最后一屏。 */
async function seqGo(dir, first = false, opts = {}) {
  if (!seqMode || seqBusy) return false;
  if (!first && !reader) return false;
  let i = seqMode.idx + dir;
  const wasFull = readerFull, wasAuto = autoRead.on;
  seqBusy = true;
  stopKeyHold(); cancelScrollAnim(); // 切换途中别让按键连发/滚动动画继续作用到新作
  try {
    while (i >= 0 && i < seqMode.items.length) {
      const it = seqMode.items[i];
      flushProgress();
      const page = first ? (opts.resume ? null : 0) : (dir > 0 ? 0 : -1);
      const ok = await openReader(it.id, page, { allowMember: true, keepFull: wasFull });
      if (ok) {
        seqMode.idx = i;
        if (!first) {
          const no = Number(it.order) || i + 1;
          showSeqTip(`已自动切换至第 ${no} 部：${it.title}`);
        }
        if (wasAuto) startAutoRead();
        return true;
      }
      i += dir;
    }
    if (!first) toast(dir > 0 ? '已经是最后一部了' : '已经是第一部了');
    return false;
  } finally { seqBusy = false; }
}

