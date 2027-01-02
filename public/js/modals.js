/* IceDay 前端 · modals.js
 * 通用弹窗、确认框、标签选择器。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- modal helpers ---------------- */
function modal(title, body, foot, small = false, step = '', opts = {}) {
  $('#overlay').innerHTML = `<div class="modal ${small ? 'small' : ''}">
    <div class="modal-head"><h3>${title}</h3>${step ? `<span class="step">${step}</span>` : ''}<button class="modal-close" data-close>×</button></div>
    <div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div>`;
  // strictClose：仅禁止点遮罩误关（合集编辑）；lockEsc：连 Esc 也不关（重复作品移入清单，只能点弹窗内按钮）。
  $('#overlay').dataset.lockEsc = opts && opts.lockEsc ? '1' : '';
  $('#overlay').dataset.strictClose = opts && opts.strictClose ? '1' : '';
  $('#overlay').hidden = false;
}
let pendingConfirm = null;
function closeModal() {
  $('#overlay').hidden = true; $('#overlay').innerHTML = '';
  delete $('#overlay').dataset.strictClose; delete $('#overlay').dataset.lockEsc;
  if (pendingConfirm) { const cancel = pendingConfirm; pendingConfirm = null; cancel(); }
}
function promptModal(title, label, value, onOk) {
  modal(title, `<div class="form-row"><label>${label}</label><input type="text" id="promptVal" value="${esc(value || '')}"></div><div class="hint">回车确认，Esc 取消</div>`,
    `<span class="spacer"></span><button class="btn" data-close>取消</button><button class="btn primary" id="promptOk">确定</button>`, true);
  const f = async () => { const v = $('#promptVal').value.trim(); if (!v) return; closeModal(); await onOk(v); };
  $('#promptOk').onclick = f;
  $('#promptVal').onkeydown = e => { if (e.key === 'Enter') f(); };
  $('#promptVal').focus(); $('#promptVal').select();
}

/** 给作品添加标签：输入框 + 基于本作其它字段线索的相关标签推荐（协同过滤）。
 *  点推荐项 / 回车即添加并立即保存，弹窗不关闭，可连续添加多个；点「完成」统一刷新详情。 */
async function openAddTagModal(field) {
  const labels = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' };
  const label = labels[field] || field;
  const addedHere = [];
  let queue = Promise.resolve();
  const has = v => (state.detail[field] || []).some(x => String(x).toLowerCase() === String(v).toLowerCase());
  modal('添加' + label, `
    <div class="form-row"><label>${esc(label)}</label><input type="text" id="addTagVal" placeholder="输入新的${esc(label)}，回车即可添加"></div>
    <div class="tag-suggest">
      <div class="tag-suggest-head" id="tagSugHead">相关推荐 · 正在从书库查找…</div>
      <div class="tag-suggest-list" id="tagSugList"></div>
    </div>
    <div class="tag-added" id="tagAdded" hidden></div>
    <div class="hint">点推荐项、按回车，或输入后直接点「完成」都会保存；可以连续添加多个，最后点「完成」</div>`,
    `<span class="spacer"></span><button class="btn" id="addTagClose">关闭</button><button class="btn primary" id="addTagDone">完成</button>`, true);
  const input = $('#addTagVal');
  input.focus();
  // 中文输入法组字状态：组字期间的 Enter/完成不能把未上屏的拼音提交或清掉。
  let composing = false;
  let sugTimer = 0;
  let sugSeq = 0;
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; scheduleSuggest(); });
  const paintAdded = () => {
    const host = $('#tagAdded'); if (!host) return;
    host.hidden = !addedHere.length;
    host.innerHTML = addedHere.length
      ? `<span>本次已添加：</span>` + addedHere.map(t => `<span class="tag-added-item">${esc(t)}</span>`).join('') : '';
  };
  const markAdded = host => {
    if (!host) return;
    host.querySelectorAll('[data-sug]').forEach(b => {
      const on = has(b.dataset.sug);
      b.classList.toggle('added', on);
      b.title = on ? '已添加' : (b.dataset.reason || '');
    });
  };
  // 串行落库：连续点多个也不会用同一份旧数组覆盖前面的结果。
  // 合集走 bundleMeta：加给每一部分册；普通作品仍直接写自身 meta。
  const isBundle = !!state.detail.isBundle;
  const add = v => {
    v = String(v || '').trim();
    if (!v) { toast('请输入' + label); return; }
    if (has(v)) { toast((isBundle ? '这个合集' : '这部作品') + '已经有这个' + label + '了：' + v); return; }
    input.value = '';
    queue = queue.then(async () => {
      try {
        const cur = state.detail[field] || [];
        if (cur.some(x => String(x).toLowerCase() === v.toLowerCase())) return;
        if (isBundle) {
          const r = await api(`/api/comics/${state.detail.id}/bundleMeta`, { method: 'POST', body: { op: 'add', field, value: v } });
          toast(`已添加到合集 ${r.changed} 部分册：${v}`);
        } else {
          const done = await api(`/api/comics/${state.detail.id}/meta`, { method: 'POST', body: { [field]: [...cur, v] } });
          // 以服务端返回为准：若新值被无效标签库拦截，不能假装添加成功。
          const saved = Array.isArray(done?.[field]) ? done[field] : null;
          if (saved && !saved.some(x => String(x).toLowerCase() === v.toLowerCase())) {
            toast(`「${v}」已设为无效标签，不能添加`);
            return;
          }
          state.detail[field] = saved || [...cur, v];
          toast('已添加：' + v);
          addedHere.push(v);
          paintAdded(); markAdded($('#tagSugList'));
          return;
        }
        state.detail[field] = [...cur, v];
        addedHere.push(v);
        paintAdded(); markAdded($('#tagSugList'));
      } catch (e) {
        if (!$('#addTagVal').value) $('#addTagVal').value = v;
        toast('保存失败：' + e.message);
      }
    });
  };
  // 点「完成」时输入框里可能还留着刚敲完、没按回车的值：先提交再关弹窗，
  // 否则用户「输入 → 点完成」会看起来什么都没加上。点「关闭」则视为放弃未提交内容。
  const finish = async commit => {
    // 组字中直接点「完成」：失焦让输入法把候选字上屏后再读值，避免只拿到拼音或空串。
    if (composing) {
      input.blur();
      await new Promise(r => {
        const done = () => setTimeout(r, 0);
        input.addEventListener('compositionend', done, { once: true });
        setTimeout(r, 150);
      });
    }
    const pending = String(input.value || '').trim();
    if (commit && pending) add(pending);
    await queue;
    clearTimeout(sugTimer);
    closeModal();
    await refreshBootMeta();
    await render();
  };
  $('#addTagDone').onclick = () => finish(true);
  $('#addTagClose').onclick = () => finish(false);
  // 输入法组字期间的 Enter 是「选词/确认候选」，不能当成提交：否则会把未上屏的拼音清空/误存，
  // 中文标签（分类标签、登场人物、原作等）看起来就永远加不进去。等组字结束后的 Enter 才添加。
  input.onkeydown = e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); add(input.value); }
  };
  // 相关推荐：输入为空时查「本作其它字段的相关标签」，有输入时改为按输入搜索书库已有标签。
  // 推荐项一律显示书库里已有的标签原文，点选直接 add(原文)，不会新建输入中的新写法。
  const paintSugs = (r, q) => {
    const host = $('#tagSugList'), head = $('#tagSugHead');
    if (!host || !head) return;
    const items = Array.isArray(r?.items) ? r.items : [];
    if (q) {
      if (!items.length) {
        const raw = String(q).replace(/[<>]/g, '');
        head.textContent = `相关推荐 · 未找到匹配「${raw}」的已有标签，可直接回车添加`;
        host.innerHTML = '';
        return;
      }
      head.textContent = `相关推荐 · 按输入匹配到 ${items.length} 个已有标签（点一下添加）`;
      host.innerHTML = items.map(it => {
        const reason = `书库已有标签 · ${it.count} 部作品用过`;
        return `<button type="button" class="tag-suggest-item" data-sug="${esc(it.name)}" data-reason="${esc(reason)}" title="${esc(reason)}"><b>${esc(it.name)}</b><span>${it.count}</span></button>`;
      }).join('');
    } else {
      if (!items.length) { head.textContent = '相关推荐 · 书库里没有可推荐的'; host.innerHTML = ''; return; }
      head.textContent = `相关推荐 · ${items.length} 个（点一下直接添加）`;
      host.innerHTML = items.map(it => {
        const reason = it.via?.length ? '因为共同：' + it.via.join('、') : `${it.count} 部作品用过`;
        return `<button type="button" class="tag-suggest-item" data-sug="${esc(it.name)}" data-reason="${esc(reason)}" title="${esc(reason)}"><b>${esc(it.name)}</b><span>${it.count}</span></button>`;
      }).join('');
    }
    markAdded(host);
  };
  const loadSuggest = async q => {
    q = String(q || '').trim();
    const seq = ++sugSeq;
    const head = $('#tagSugHead');
    if (head) head.textContent = q ? '相关推荐 · 正在按输入查找已有标签…' : '相关推荐 · 正在从书库查找…';
    try {
      const payload = { comicId: state.detail.id, field, limit: 30 };
      if (q) payload.q = q;
      const r = await api('/api/tags/suggest', { method: 'POST', body: payload });
      if (seq !== sugSeq || !$('#tagSugList')) return; // 已有更新的输入或弹窗已关闭
      paintSugs(r, q);
    } catch (_) {
      if (seq !== sugSeq) return;
      const h = $('#tagSugHead'); if (h) h.textContent = '相关推荐 · 加载失败，可直接输入';
    }
  };
  const scheduleSuggest = () => {
    if (composing) return;
    sugSeq++; // 立即作废还在路上的旧请求，避免旧响应把新输入的结果盖掉
    clearTimeout(sugTimer);
    sugTimer = setTimeout(() => loadSuggest(input.value), 200);
  };
  input.addEventListener('input', e => { if (composing || e.isComposing) return; scheduleSuggest(); });
  $('#tagSugList').onclick = e => { const b = e.target.closest('[data-sug]'); if (b) add(b.dataset.sug); };
  loadSuggest('');
}

/** 标签库弹窗：点标签=单选；「批量选择」进入多选模式；「全选」一次选中当前筛选结果。
 *  选中项按标签原文精确匹配：NTR / ntr / Ntr 是三个独立标签，点谁只选谁。
 *  右下角四个操作按钮统一处理选中项：新建标签 / 无效标签 / 一键修改 / 取消。
 *  没选中任何标签时，新建标签与无效标签退化为使用搜索框里输入的标签名。
 *  opts.single=true 时为「点一个标签就返回」的精简选择器（合并标签页选主/副标签用）：
 *  可限制可选类型（opts.fields）、指定标题（opts.title），选中后回调 opts.onPick(field, name)。 */
function openTagPicker(opts = {}) {
  const single = !!opts.single;
  const ALL_FIELDS = [['tags', '分类标签'], ['authors', '作者'], ['characters', '登场人物'], ['works', '原作']];
  const PICK_FIELDS = single && Array.isArray(opts.fields) && opts.fields.length
    ? ALL_FIELDS.filter(([v]) => opts.fields.includes(v))
    : ALL_FIELDS;
  const startField = PICK_FIELDS.some(([v]) => v === opts.field) ? opts.field : (PICK_FIELDS[0] ? PICK_FIELDS[0][0] : 'tags');
  const shelf = new Set((state.boot?.shelfTags || []).map(t => String(t).toLowerCase()));
  const perPage = 50; // 5 列 × 10 行
  const pick = { field: startField, page: 1, q: '', sel: new Set(), batch: false };
  let ignored = new Set(), all = [];
  // 切换字段时重取该类型的候选；无效标签在任何字段都不出现（设置页仍可查看/解除）。
  const rebuild = () => {
    ignored = new Set((state.boot?.ignoredTags || [])
      .filter(t => t.field === pick.field).map(t => t.key || ignoredKey(t.name)));
    all = (state.boot?.facets?.[pick.field] || [])
      .map(t => ({ name: String(t.name || ''), count: Number(t.count) || 0 }))
      .filter(t => t.name && !ignored.has(ignoredKey(t.name)));
  };
  rebuild();
  const filtered = () => {
    const q = pick.q.trim().toLowerCase();
    return q ? all.filter(t => t.name.toLowerCase().includes(q)) : all;
  };

  modal(single ? (opts.title || '选择标签') : '标签库', `
    <div class="form-row"><label>搜索标签</label><input type="text" id="tagPickSearch" placeholder="${single ? '筛选当前类型的标签' : '筛选当前类型的标签；没选中时也可直接输入标签名'}"></div>
    <div class="tag-pick-types" id="tagPickTypes"${PICK_FIELDS.length <= 1 ? ' hidden' : ''}>${PICK_FIELDS.map(([v, l]) =>
      `<button type="button" class="tag-type ${pick.field === v ? 'on' : ''}" data-field="${v}">${l}</button>`).join('')}</div>
    <div class="tag-pick-grid" id="tagPickGrid"></div>
    <div class="tag-pick-foot"><span id="tagPickInfo"></span><span class="spacer"></span>
      <button class="btn" id="tagPickPrev">上一页</button><button class="btn" id="tagPickNext">下一页</button></div>
    ${single ? '' : `<div class="tag-pick-rename" id="tagPickRename" hidden><label>改成</label><input type="text" id="tagPickTo" placeholder="新标签名"><button class="btn primary small" id="tagPickRenameOk">确认修改</button></div>
    <div class="hint" id="tagPickHint">先选标签类型再搜索；默认点一个只选它自己，「批量选择」进入多选，「全选」选中当前筛选结果。大小写不同的标签互不干扰，无效标签/改名/清理都作用于当前类型。</div>`}`,
    single
      ? `<span class="spacer"></span><button class="btn" data-close>取消</button>`
      : `<span class="spacer"></span><button class="btn" id="tagPickCreate">新建标签</button><button class="btn" id="tagPickIgnore">无效标签</button><button class="btn" id="tagPickRenameBtn">一键修改</button><button class="btn" data-close>取消</button>`,
    false, single ? '' : '<button class="btn small" id="tagPickBatch">批量选择</button><button class="btn small" id="tagPickAll">全选</button>');

  const draw = () => {
    const list = filtered();
    const pages = Math.max(1, Math.ceil(list.length / perPage));
    pick.page = Math.max(1, Math.min(pick.page, pages));
    const slice = list.slice((pick.page - 1) * perPage, pick.page * perPage);
    $('#tagPickGrid').innerHTML = slice.length
      ? slice.map(t => {
        const key = t.name.toLowerCase(), on = pick.sel.has(t.name);
        const marks = [];
        if (pick.field === 'tags' && shelf.has(key)) marks.push('已收藏');
        if (ignored.has(key)) marks.push('已无效');
        return `<button class="tag-pick-item ${on ? 'selected' : ''}" data-pick="${esc(t.name)}" title="${esc(t.name)}（${t.count} 部作品）· 点击${on ? '取消' : ''}选择"><b>${on ? '✓ ' : ''}${esc(t.name)}</b><span>${marks.length ? esc(marks.join('·')) : t.count}</span></button>`;
      }).join('')
      : '<div class="tag-pick-empty">没有匹配的标签</div>';
    $('#tagPickInfo').textContent = `${ignFieldLabel(pick.field)} · 第 ${pick.page} / ${pages} 页 · 共 ${list.length} 个`
      + (single ? ' · 点击标签即选中' : ` · 已选 ${pick.sel.size} 个${pick.batch ? ' · 批量中' : ''}`);
    const typesBox = $('#tagPickTypes');
    if (typesBox) typesBox.querySelectorAll('[data-field]').forEach(b => b.classList.toggle('on', b.dataset.field === pick.field));
    $('#tagPickPrev').disabled = pick.page <= 1;
    $('#tagPickNext').disabled = pick.page >= pages;
    const batchBtn = $('#tagPickBatch');
    if (batchBtn) { batchBtn.textContent = pick.batch ? '退出批量' : '批量选择'; batchBtn.classList.toggle('primary', pick.batch); }
    const allBtn = $('#tagPickAll');
    if (allBtn) allBtn.textContent = list.length && list.every(t => pick.sel.has(t.name)) ? '取消全选' : '全选';
  };
  const finish = async msg => { closeModal(); await bootstrap(); toast(msg); };
  const selNames = () => [...pick.sel];
  const fallbackName = () => { const v = $('#tagPickSearch').value.trim(); return v ? [v] : []; };

  $('#tagPickGrid').onclick = e => {
    const b = e.target.closest('[data-pick]'); if (!b) return;
    const name = b.dataset.pick; // 按原始写法精确选中，不把 NTR / ntr / Ntr 混在一起
    if (single) {
      const fieldPicked = pick.field;
      closeModal();
      if (typeof opts.onPick === 'function') opts.onPick(fieldPicked, name);
      return;
    }
    if (!pick.batch) pick.sel.clear();
    if (pick.sel.has(name)) pick.sel.delete(name); else pick.sel.add(name);
    draw();
  };
  const typesBox = $('#tagPickTypes');
  if (typesBox) typesBox.onclick = e => {
    const b = e.target.closest('[data-field]'); if (!b || b.dataset.field === pick.field) return;
    pick.field = b.dataset.field;
    pick.page = 1; pick.q = ''; pick.sel.clear(); pick.batch = false;
    $('#tagPickSearch').value = '';
    rebuild(); draw();
  };
  $('#tagPickSearch').oninput = e => { pick.q = e.target.value; pick.page = 1; draw(); };
  $('#tagPickPrev').onclick = () => { pick.page--; draw(); };
  $('#tagPickNext').onclick = () => { pick.page++; draw(); };
  draw(); $('#tagPickSearch').focus();
  if (single) return;
  $('#tagPickBatch').onclick = () => { pick.batch = !pick.batch; draw(); };
  $('#tagPickAll').onclick = () => {
    pick.batch = true;
    const list = filtered();
    const allOn = list.length > 0 && list.every(t => pick.sel.has(t.name));
    if (allOn) pick.sel.clear();
    else for (const t of list) pick.sel.add(t.name);
    draw();
  };
  $('#tagPickCreate').onclick = async () => {
    const names = selNames().length ? selNames() : fallbackName();
    if (!names.length) return toast('请先在搜索框输入新标签名');
    try {
      for (const tag of names) await api('/api/shelf-tags', { method: 'POST', body: { tag } });
      await finish(names.length > 1 ? `已添加 ${names.length} 个标签` : '标签已添加');
    } catch (e) { toast('操作失败：' + e.message); }
  };
  $('#tagPickIgnore').onclick = async () => {
    const names = selNames().length ? selNames() : fallbackName();
    if (!names.length) return toast('请先选中标签，或在搜索框输入标签名');
    try {
      const r = await api('/api/ignored-tags', { method: 'POST', body: { field: pick.field, names } });
      await finish(r.removed ? `已将${ignFieldLabel(pick.field)}设为无效：从 ${r.comics} 部作品删除 ${r.removed} 处`
        : `已将${ignFieldLabel(pick.field)}设为无效：全库没有命中，之后抓取也不会写回`);
    } catch (e) { toast('操作失败：' + e.message); }
  };
  $('#tagPickRenameBtn').onclick = () => {
    if (!pick.sel.size) return toast(`请先选中要修改的${ignFieldLabel(pick.field)}（右上角「批量选择」进入多选，「全选」一次选中当前筛选结果）`);
    const box = $('#tagPickRename'); box.hidden = !box.hidden;
    if (!box.hidden) $('#tagPickTo').focus();
  };
  $('#tagPickRenameOk').onclick = async () => {
    const to = $('#tagPickTo').value.trim();
    if (!to) return toast('请输入新标签名');
    const from = selNames();
    if (from.some(x => x.toLowerCase() === to.toLowerCase())) return toast('新名字和选中的标签相同，无需修改');
    try {
      const r = await api('/api/tags/rename', { method: 'POST', body: { field: pick.field, from, to } });
      await finish(r.comics
        ? `已把 ${r.renamed} 处${ignFieldLabel(pick.field)}合并为「${to}」，涉及 ${r.comics} 部作品，去重 ${r.deduped} 处，登记别名 ${r.aliases || 0} 条（之后搜旧写法会自动关联）`
        : '没有找到需要修改的项');
    } catch (e) { toast('修改失败：' + e.message); }
  };
  $('#tagPickTo').onkeydown = e => { if (e.key === 'Enter') $('#tagPickRenameOk').click(); };
}
