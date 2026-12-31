/* IceDay 前端 · settings-tags.js
 * 设置页：标签库设置（无效标签 / 合并标签 / 相似标签）。由 settings.js 拆分而来。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 标签库设置：无效 / 合并 / 相似 ---------------- */
/** 标签库设置支持的字段（value 与后端 store 的 META_FIELDS 一致）。 */
const IGN_FIELDS = [['tags', '分类标签'], ['authors', '作者'], ['characters', '登场人物'], ['works', '原作']];
function ignFieldLabel(f) { return (IGN_FIELDS.find(x => x[0] === f) || [f, f])[1]; }
/** 输入框提示：随所选字段变化，避免把别的字段当成分类标签。 */
function ignFieldPlaceholder(field) { return `输入无效的${ignFieldLabel(field)}`; }
/** 作用范围说明：强调按字段隔离 + 严格同名（区分大小写）。 */
function ignScopeHintText(field) {
  const l = ignFieldLabel(field);
  return `只清理「${l}」字段里的同名值，其它字段不受影响（例：在「原作」里屏蔽 NTR，不会动分类标签里的 NTR）；严格同名（区分大小写、仅忽略首尾空格）才命中。`;
}
/** 标签库设置页的界面状态（当前类型 tab、主标签、已选副标签等）：放在 state 上，整页重绘后仍保留。 */
function tagUi() {
  if (!state.tagUi) {
    const eq = state.boot?.equivalentTags || [];
    const firstEq = IGN_FIELDS.find(([v]) => eq.some(g => g && g.field === v));
    state.tagUi = {
      ign: 'tags',
      merge: 'tags',
      mergeMain: {},
      mergeSubs: new Set(),
      mergeCand: null,
      mergeSeq: 0,
      sim: firstEq ? firstEq[0] : 'tags',
      simQ: ''
    };
  }
  const u = state.tagUi;
  if (!IGN_FIELDS.some(([v]) => v === u.ign)) u.ign = 'tags';
  if (!IGN_FIELDS.some(([v]) => v === u.merge)) u.merge = 'tags';
  if (!IGN_FIELDS.some(([v]) => v === u.sim)) u.sim = 'tags';
  if (!u.mergeMain || typeof u.mergeMain !== 'object') u.mergeMain = {};
  if (!(u.mergeSubs instanceof Set)) u.mergeSubs = new Set();
  return u;
}
/** 三个子页面共用的类型切换条（dataAttr 决定按钮的 data-* 属性名）。 */
function tagFieldTabsHtml(dataAttr, current, counts) {
  return IGN_FIELDS.map(([v, l]) => {
    const n = counts?.[v] || 0;
    return `<button type="button" class="tag-type ${v === current ? 'on' : ''}" data-${dataAttr}="${v}">${l}${n ? `（${n}）` : ''}</button>`;
  }).join('');
}
function tagFacetCount(field, name) {
  const it = (state.boot?.facets?.[field] || []).find(t => t && t.name === name);
  return it ? Number(it.count) || 0 : 0;
}

/* ---- 无效标签 ---- */
/** 当前字段已屏蔽的标签：名字 + 解除按钮（按字段页签分别展示）。 */
function ignoredTagChips(field = 'tags') {
  const items = (state.boot?.ignoredTags || []).filter(t => t && t.field === field);
  if (!items.length) return '<div class="hint" style="margin:0">当前类型还没有设置无效标签。</div>';
  return items.map(t => `<span class="chip ign-chip" title="${esc(ignFieldLabel(t.field))} · ${esc(t.name)}">${esc(t.name)}<button type="button" class="ign-del" data-ignfield="${esc(t.field)}" data-igndel="${esc(t.name)}" title="从无效标签库移除（不再自动清理，下次抓取会重新写回）">×</button></span>`).join('');
}
/** 重绘「无效标签」子页面：类型页签、输入框提示、作用范围、当前类型清单。 */
function paintIgnoredCard() {
  const u = tagUi();
  const all = state.boot?.ignoredTags || [];
  const counts = {};
  for (const t of all) if (t && t.field) counts[t.field] = (counts[t.field] || 0) + 1;
  const tabs = $('#ignTypes');
  if (tabs) tabs.innerHTML = tagFieldTabsHtml('ignfieldtab', u.ign, counts);
  const fieldEl = $('#ignField'); if (fieldEl) fieldEl.value = u.ign;
  const name = $('#ignName'); if (name) name.placeholder = ignFieldPlaceholder(u.ign);
  const scope = $('#ignScopeHint'); if (scope) scope.textContent = ignScopeHintText(u.ign);
  const label = $('#ignListLabel');
  if (label) label.innerHTML = `已屏蔽的${esc(ignFieldLabel(u.ign))}（<b>${counts[u.ign] || 0}</b> 条）`;
  const list = $('#ignList'); if (list) list.innerHTML = ignoredTagChips(u.ign);
  const msg = $('#ignMsg');
  if (msg) msg.innerHTML = `已设置 <b>${all.length}</b> 条 · 点清单里的 × 可逐条解除`;
}

/* ---- 合并标签 ---- */
const MERGE_REASON_LABEL = { prefix: '前后缀相同', contains: '包含关系', similar: '写法相近', variant: '同一标签的写法', manual: '手动选择' };
/** 当前字段已合并的别名清单（每条可解除，解除不回退已改写的数据）。 */
function mergeAliasRows(field) {
  const items = (state.boot?.tagAliases || []).filter(a => a && a.field === field);
  if (!items.length) return '<div class="hint" style="margin:0">当前类型还没有合并过标签。</div>';
  return items.map(a => `<div class="tag-rel-row"><span class="tag-rel-main"><b>${esc(a.alias)}</b><span class="tag-rel-arrow">→</span><b>${esc(a.canonical)}</b></span><span class="tag-rel-meta">已合并</span><button type="button" class="btn small" data-mergealiasdel="${esc(a.alias)}" data-field="${esc(a.field)}">解除</button></div>`).join('');
}
/** 重绘合并页：类型页签、主标签、左侧按钮、别名清单，再渲染右侧候选。 */
function paintMergeBoard() {
  const u = tagUi();
  const field = u.merge;
  const aliases = state.boot?.tagAliases || [];
  const counts = {};
  for (const a of aliases) if (a && a.field) counts[a.field] = (counts[a.field] || 0) + 1;
  const tabs = $('#mergeTypes');
  if (tabs) tabs.innerHTML = tagFieldTabsHtml('mergefieldtab', field, counts);
  const isAuthor = field === 'authors';
  const board = $('#mergeBoard'); if (board) board.hidden = isAuthor;
  const blocked = $('#mergeBlocked'); if (blocked) blocked.hidden = !isAuthor;
  const aliasBox = $('#mergeAliasList'); if (aliasBox) aliasBox.innerHTML = mergeAliasRows(field);
  const aliasCount = $('#mergeAliasCount'); if (aliasCount) aliasCount.textContent = counts[field] || 0;
  if (isAuthor) return;
  const main = String(u.mergeMain[field] || '').trim();
  const mainBox = $('#mergeMainBox');
  if (mainBox) mainBox.innerHTML = main
    ? `<div class="merge-main-card"><b>${esc(main)}</b><span>${tagFacetCount(field, main)} 部</span></div>`
    : '<div class="merge-main-empty">尚未选择主标签</div>';
  const pickBtn = $('#mergePickMain');
  if (pickBtn) { pickBtn.textContent = main ? '更换主标签…' : '选择主标签…'; pickBtn.disabled = false; }
  const addBtn = $('#mergeAddOther'); if (addBtn) addBtn.disabled = !main;
  paintMergeSubs();
}
/** 重绘右侧「副标签」多选列表（候选来自主标签相似查询；手动添加的也会保留显示）。 */
function paintMergeSubs() {
  const u = tagUi();
  const field = u.merge;
  const host = $('#mergeSubs'); if (!host) return;
  const main = String(u.mergeMain[field] || '').trim();
  const scroll = host.scrollTop;
  if (field === 'authors' || !main) {
    host.innerHTML = `<div class="hint" style="margin:0">${field === 'authors' ? '' : '先在左侧选择主标签，右侧会列出相似标签。'}</div>`;
    updateMergeOps();
    return;
  }
  const cand = u.mergeCand;
  if (!cand || cand.field !== field || cand.seed !== main || cand.loading) {
    host.innerHTML = '<div class="hint" style="margin:0">正在查找相似标签…</div>';
    updateMergeOps();
    return;
  }
  const items = [];
  const seen = new Set();
  for (const it of (cand.items || [])) {
    if (!it || !it.name || it.name === main || seen.has(it.name)) continue;
    seen.add(it.name);
    items.push(it);
  }
  // 手动从标签库加进来、但不在相似候选里的标签也显示出来，方便取消勾选。
  for (const name of u.mergeSubs) {
    if (!name || name === main || seen.has(name)) continue;
    seen.add(name);
    items.push({ name, count: tagFacetCount(field, name), reason: 'manual' });
  }
  if (!items.length && !cand.error) {
    host.innerHTML = '<div class="hint" style="margin:0">没有找到相似标签，可用下方「从标签库添加…」选择。</div>';
  } else if (cand.error && !items.length) {
    host.innerHTML = `<div class="hint" style="margin:0;color:#c0392b">查找失败：${esc(cand.error)}</div>`;
  } else {
    host.innerHTML = items.map(it => {
      const on = u.mergeSubs.has(it.name);
      const reason = MERGE_REASON_LABEL[it.reason] || '';
      const side = `${it.count} 部${reason ? ' · ' + reason : ''}`;
      return `<button type="button" class="merge-cand ${on ? 'selected' : ''}" data-mergesub="${esc(it.name)}" title="${esc(it.name)}（${it.count} 部作品）· 点击${on ? '取消选择' : '加入合并'}"><b>${on ? '✓ ' : ''}${esc(it.name)}</b><span>${esc(side)}</span></button>`;
    }).join('');
  }
  host.scrollTop = scroll;
  updateMergeOps();
}
function updateMergeOps() {
  const u = tagUi();
  const main = String(u.mergeMain[u.merge] || '').trim();
  const n = u.mergeSubs.size;
  const hint = $('#mergeSubHint');
  if (hint) hint.textContent = main ? (n ? `已选 ${n} 个` : '可多选') : '';
  const btn = $('#mergeDo');
  if (btn) {
    btn.disabled = u.merge === 'authors' || !main || n < 1;
    btn.textContent = n ? `合并到主标签（${n}）` : '合并到主标签';
  }
}
/** 选好主标签后拉取右侧相似候选（带序号防过期回包）。 */
async function loadMergeCandidates() {
  const u = tagUi();
  const field = u.merge;
  const main = field === 'authors' ? '' : String(u.mergeMain[field] || '').trim();
  const seq = ++u.mergeSeq;
  if (!main) { u.mergeCand = null; paintMergeBoard(); return; }
  u.mergeCand = { field, seed: main, loading: true, items: [] };
  paintMergeBoard();
  try {
    const r = await api('/api/tags/similar', { method: 'POST', body: { field, seed: main } });
    if (seq !== u.mergeSeq || u.merge !== field || String(u.mergeMain[field] || '').trim() !== main) return;
    u.mergeCand = { field, seed: main, items: r.items || [] };
  } catch (e) {
    if (seq !== u.mergeSeq || u.merge !== field || String(u.mergeMain[field] || '').trim() !== main) return;
    u.mergeCand = { field, seed: main, items: [], error: e.message || '未知错误' };
  }
  paintMergeSubs();
}

/* ---- 相似标签 ---- */
function paintSimilarCard() {
  const u = tagUi();
  const all = state.boot?.equivalentTags || [];
  const counts = {};
  for (const g of all) if (g && g.field) counts[g.field] = (counts[g.field] || 0) + 1;
  // 首次进入的默认落点由 tagUi() 初始化决定（首个有数据的类型）；重绘时完全尊重用户点选的类型，
  // 不能因为当前类型暂无数据就强制弹回作者，否则其它页签看起来「点不动」。
  const tabs = $('#simTypes');
  if (tabs) tabs.innerHTML = tagFieldTabsHtml('simfieldtab', u.sim, counts);
  const total = $('#simTotal'); if (total) total.textContent = counts[u.sim] || 0;
  paintSimilarList();
}
function paintSimilarList() {
  const u = tagUi();
  const q = String(u.simQ || '').trim().toLowerCase();
  const host = $('#simList'); if (!host) return;
  const groups = (state.boot?.equivalentTags || []).filter(g => g && g.field === u.sim && Array.isArray(g.names) && g.names.filter(Boolean).length >= 2);
  const hits = groups.filter(g => !q || g.names.some(n => String(n || '').toLowerCase().includes(q)));
  if (!hits.length) {
    host.innerHTML = `<div class="tag-pick-empty">${q ? '没有匹配的等效关系' : '当前类型还没有等效关系'}</div>`;
    return;
  }
  host.innerHTML = hits.map(g => {
    const names = g.names.filter(Boolean);
    return `<div class="tag-rel-row"><span class="tag-rel-main">${names.map(n => `<b>${esc(n)}</b>`).join('<span class="tag-rel-arrow">↔</span>')}</span>`
      + `<span class="tag-rel-meta">${names.length} 名</span>`
      + `<button type="button" class="btn small" data-simdel="${esc(names[0])}" data-field="${esc(g.field)}">解除</button></div>`;
  }).join('');
}

/** 进入/重绘设置页时刷新标签库三张卡片。 */
async function refreshTagCards() {
  paintIgnoredCard();
  paintMergeBoard();
  paintSimilarCard();
  await loadMergeCandidates();
}
