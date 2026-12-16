/* IceDay 前端 · recommend.js
 * 相似推荐：稳定分批抽签算法、候选准备与推荐视图。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 相似推荐：批号 + 权重分档 ----------------
 * 权重只在内存里、按「批号」现算，不落盘：F5 / 重启即重置。
 * 同一作品 + 同一批号 → 结果恒定（重进详情看到同一批）；换一批才推进批号并重抽。
 * 最终权重 = clamp( min(10,共同标签数) + 批号扰动(±3) − 已见未选(10), 0, 10 )
 * 分档推送：≥7 八部 / 3–6 四部 / <3 四部，共 16 部；不足则按权重从高到低补齐。 */
/** FNV-1a 32 位哈希：同一字符串永远得到同一整数，作为批号扰动的稳定随机源。 */
function recHash32(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
/** 批号扰动 ±3：同 (作品, 批号, 候选) 恒定，换批号即变。 */
function recJitter(comicId, batch, candidateId) {
  return (recHash32(comicId + '|' + batch + '|' + candidateId) % 7) - 3;
}
/** 尾数扰动：同权重内也随批号变化，让换批尽量洗到不同作品。 */
function recTie(comicId, batch, candidateId) {
  return (recHash32('t|' + comicId + '|' + batch + '|' + candidateId) % 1000) / 1000;
}
/** 构建一批推荐（纯函数）。ctx = { comicId, batch, penalty:string[] }。
 *  先算每部作品的本批权重，按权重降序排好，再切成 8 / 4 / 4 三段：
 *  前 8 部是高权重组、中 4 部、后 4 部低权重组，共 16 部。这样分布恒为 8/4/4，
 *  抖动能让不同批洗进不同作品；候选不足时取全部，不硬凑。 */
function buildRecBatch(pool, ctx) {
  const comicId = ctx.comicId, batch = ctx.batch;
  const pen = new Set(ctx.penalty || []);
  const scored = (pool || []).map(c => {
    const base = Math.min(10, Math.max(0, Number(c.sharedCount) || 0));
    const jitter = recJitter(comicId, batch, c.id);
    const penalty = pen.has(c.id) ? 10 : 0;
    const weight = Math.max(0, Math.min(10, base + jitter - penalty));
    return { ...c, base, jitter, penalty, weight, tie: recTie(comicId, batch, c.id) };
  });
  const cmp = (a, b) => b.weight - a.weight || b.tie - a.tie || String(a.id).localeCompare(String(b.id));
  scored.sort(cmp);
  const out = scored.slice(0, 16);
  // 按切段标记档位：0–7 高、8–11 中、12–15 低。
  out.forEach((x, i) => { x.tier = i < 8 ? 'high' : (i < 12 ? 'mid' : 'low'); });
  return out;
}
/** 进入详情时准备推荐：无缓存才取后端候选池并建 1 批；降权集变化则按同批号重算。 */
async function prepareRec(comicId) {
  let e = state.recBatches[comicId];
  const penalty = state.recPenalty[comicId] || [];
  const pk = penalty.slice().sort().join(',');
  if (!e) {
    const rec = await api('/api/comics/' + encodeURIComponent(comicId) + '/recommendations?limit=200').catch(() => ({ items: [] }));
    // penaltyKey 必须用 null 作哨兵：默认 pk 就是空串，若初始也写 ''，
    // 首次进入会因为「键值相同」跳过建批，导致所有作品都显示「暂无相似」。
    e = state.recBatches[comicId] = {
      batch: 1, pool: rec.items || [], items: [], penaltyKey: null, fallback: !!rec.fallback
    };
  }
  if (e.penaltyKey !== pk) {
    e.penaltyKey = pk;
    e.items = buildRecBatch(e.pool, { comicId, batch: e.batch, penalty });
  }
  return e;
}
/** 换一批：批号严格 +1 重抽（保持用户看到的「第1批→第2批→第3批」连续递增）。
 *  因扰动随批号变化，结果自然不同；仅当极端情况下两批完全一样时，才再推进一次避开重复。 */
function rerollRec() {
  const comicId = state.comicId, e = state.recBatches[comicId];
  if (!e) return;
  const penalty = state.recPenalty[comicId] || [];
  const prevIds = e.items.map(x => x.id).sort().join(',');
  e.batch++;
  e.items = buildRecBatch(e.pool, { comicId, batch: e.batch, penalty });
  // 完全相同则再推进一批（最多几次），保证刷新确有变化。
  for (let guard = 0; guard < 5 && e.items.map(x => x.id).sort().join(',') === prevIds; guard++) {
    e.batch++;
    e.items = buildRecBatch(e.pool, { comicId, batch: e.batch, penalty });
  }
}
/** 从 A 的推荐批次点进 B：把 A 本批的作品连同 A 自己记为 B 的「已见未选」降权集。 */
function markRecNav(targetId) {
  const src = state.comicId;
  if (!src || src === targetId) return;
  const e = state.recBatches[src];
  const ids = e ? e.items.map(x => x.id) : [];
  const penalty = [src, ...ids].filter((v, i, a) => a.indexOf(v) === i);
  state.recPenalty[targetId] = penalty;
  const te = state.recBatches[targetId];
  if (te) te.items = buildRecBatch(te.pool, { comicId: targetId, batch: te.batch, penalty });
}

/** 详情下方：按共同分类标签数量推荐相似漫画。单行横向滚动，最多展示「一行容量 × 2」部。 */
function viewRecommendations() {
  const r = state.recommend || { items: [], total: 0 };
  const per = pageCols();
  const list = (r.items || []).slice(0, per * 2);
  const e = state.recBatches[state.comicId];
  const batch = e ? e.batch : 1;
  const fallback = !!r.fallback;
  const head = '<div class="section rec-section"><h2>相似标签推荐'
    + `<span class="rec-batch" title="换一批会推进批号并重抽权重">第 ${batch} 批</span>`
    + (fallback ? '<span class="rec-batch" title="本作暂无共同分类标签，已从书库随机抽取">随机推荐</span>' : '')
    + '<button class="more rec-reroll" id="recReroll" title="重新抽取一批（批号 +1）">换一批 ↻</button></h2>';
  if (!list.length) return head + '<div class="hint" style="margin-top:-4px">作品库里暂时没有可推荐的作品；补充分类标签或收藏更多作品后再来看看。</div></div>';
  const tierText = { high: '高权重', mid: '中权重', low: '低权重' };
  const max = Math.max(0, list.length - per);
  return head +
    `<div class="rec-viewport" id="recViewport"><div class="rec-track" style="--cols:${per}">${list.map(c => card(c,
      fallback ? `随机推荐 · 权重 ${c.weight}` : `共同 ${c.sharedCount} 个标签 · 权重 ${c.weight}`,
      fallback
        ? `本作暂无共同分类标签，已从书库随机抽取\n${tierText[c.tier] || ''}（基础 ${c.base} ${c.jitter >= 0 ? '+' : ''}${c.jitter}${c.penalty ? ' −已读' : ''} = 权重 ${c.weight}）`
        : `共同标签：${(c.sharedTags || []).join('、')}\n${tierText[c.tier] || ''}（基础 ${c.base} ${c.jitter >= 0 ? '+' : ''}${c.jitter}${c.penalty ? ' −已读' : ''} = 权重 ${c.weight}）`, true)).join('')}</div></div>
    <div class="rec-controls">
      <button class="rec-arrow" id="recPrev" title="上一部">‹</button>
      <input type="range" class="rec-range" id="recRange" min="0" max="${max}" step="0.02" value="0" aria-label="相似推荐进度">
      <button class="rec-arrow" id="recNext" title="下一部">›</button>
      <span class="rec-count" id="recCount">1–${per} / ${list.length}</span>
    </div></div>`;
}
