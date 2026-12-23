/* IceDay 前端 · duplicates.js
 * 重复作品检视库：并排比对、编辑、预览、还原/替换/删除、回收站与书签视图。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/** 规范文件夹名：作品名_禁漫号。parseFolderName 能原样解析回 title/code，刷新后不会被改回去。 */
function suggestFolderName(title, code, oldName) {
  const t = String(title || '').trim()
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 160).trim();
  const c = String(code || '').trim().replace(/[^0-9A-Za-z_-]/g, '');
  const base = t || String(oldName || '').trim() || '未命名';
  return c ? base + '_' + c : base;
}

/** 从比对预览进阅读器、退出后要回到这个比对弹窗，并恢复原预览展开状态。 */
let dupReturnId = null;
let dupReturnPreview = null;

/** 并排比对的是两个真实存在的文件夹：展示体积/图片数/修改时间等实质差异，而不是雷同的元数据。 */
async function showDupCompare(id) {
  try {
    // 轻量接口：只读这两个文件夹，不对所有书库重新扫描磁盘。
    const d = await api('/api/duplicates/compare?id=' + encodeURIComponent(id));
    const k = d.keeper, it = d.item;
    const targets = new Map();
    if (k.id) targets.set(k.id, k);
    if (it.id) targets.set(it.id, it);
    const side = (x, tag) => {
      const can = !!(x.exists && x.id);
      return `<div class="cmp-side ${x.exists ? '' : 'cmp-gone'}">
      <h4>${esc(x.label)}${tag ? ` <span class="cmp-tag">${tag}</span>` : ''}</h4>
      <div class="cmp-cover ${can ? 'cmp-cover-link' : ''}" ${can ? `data-dupdcover="${esc(x.id)}" role="button" tabindex="0"` : ''} title="${can ? '点击查看该作品详情' : ''}">${x.coverUrl ? `<img src="${x.coverUrl}" alt="">` : `<div class="ph">${x.exists ? '无封面' : '正主已失联/不存在'}</div>`}${can ? '<span class="cmp-cover-open">查看详情 ›</span>' : ''}</div>
      <div class="cmp-fields">
        <div><span>作品名</span><b>${esc(x.title || '—')}</b></div>
        <div><span>禁漫号</span><b>${esc(x.code || '—')}</b></div>
        <div class="cmp-key"><span>图片数</span><b>${x.files || 0} 张</b></div>
        <div class="cmp-key"><span>占用空间</span><b>${fmtBytes(x.bytes)}</b></div>
        <div><span>页数</span><b>${x.pageCount || 0}</b></div>
        <div><span>修改时间</span><b>${x.mtime ? esc(x.mtime.slice(0, 10)) : '—'}</b></div>
        <div><span>文件夹</span><b class="cmp-path" title="${esc(x.folderName || '')}">${esc(x.folderName || '—')}</b></div>
        <div><span>磁盘路径</span><b class="cmp-path" title="${esc(x.path || '')}">${esc(x.path || '—')}</b></div>
      </div>
      <div class="cmp-actions">
        <button class="btn" data-ed="${can ? esc(x.id) : ''}" data-edlabel="${esc(x.label)}" ${can ? '' : 'disabled'} title="修改作品信息并同步重命名文件夹">编辑信息</button>
        <button class="btn" data-pv="${can ? esc(x.id) : ''}" ${can ? '' : 'disabled'} title="展开前几页图片，判断内容是否重复">预览内容</button>
      </div>
      <div class="cmp-preview" data-pvbox="${esc(x.id)}" hidden></div>
    </div>`;
    };
    const diff = (() => {
      if (!k.exists) return '<b>注意：正主已失联或记录不存在</b>，这份检视库里的文件已是唯一实体，建议「移回原书库」而不是删除。';
      const parts = [];
      if (k.files !== it.files) parts.push(`图片数 ${k.files} / ${it.files} 张`);
      if (k.bytes !== it.bytes) parts.push(`体积 ${fmtBytes(k.bytes)} / ${fmtBytes(it.bytes)}`);
      if (k.pageCount !== it.pageCount) parts.push(`页数 ${k.pageCount} / ${it.pageCount}`);
      return parts.length ? '两份文件并不相同：' + parts.join(' · ') + '（正主 / 移出件）。请据此判断保留哪一份。'
        : '两份文件的图片数与体积完全一致，多半确为同一份内容的重复。';
    })();
    const body = `<div class="hint" style="margin:0 0 12px">系统判定理由：<b>${esc(d.reason)}</b>。<br>
      这是两个<b>独立的文件夹</b>：正主仍留在原书库，另一份是被<b>移动</b>（不是复制）到检视库的实体文件，不额外占用图片副本。<br>${diff}<br>
      拿不准时点「预览内容」<b>并排看两边的实际页面</b>；想看完整信息可直接<b>点左侧或右侧的封面</b>进入该作品详情<span class="cmp-cover-note">（点击封面查看详情）</span>；作品名贴错了可点「编辑信息」用禁漫号抓取正确名字，改动会同步到磁盘文件夹名。<br>
      <b>方向不对也能反过来：</b>如果<b>正主才是坏的那份</b>，点「改用它」→ 正主进回收站，这份回到正主在书库里的位置，书评 / 进度 / 书签一并迁过来。</div>
      <div class="cmp-wrap">${side(k, '保留')}${side(it, '待确认')}</div>`;
    const done = () => { pendingConfirm = null; closeModal(); };
    /** 比对弹窗两侧封面都可点：关掉弹窗并进入该作品自己的详情页（返回键回到检视库列表）。 */
    const bindCoverDetail = () => {
      document.querySelectorAll('#overlay [data-dupdcover]').forEach(el => {
        const open = () => {
          const cid = el.dataset.dupdcover;
          if (!cid) return;
          done();
          go('detail', { comicId: cid });
        };
        el.onclick = open;
        el.onkeydown = ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); } };
      });
    };
    // 正主已失联/不存在：这份是唯一实体，根本不是重复。不弹判重框、不给删除/改用它按钮，
    // 只引导移回原书库，避免用户误以为要判重、甚至把唯一一份删掉。
    if (!k.exists) {
      const aloneBody = `<div class="hint" style="margin:0 0 12px;line-height:1.9">
        原正主已<b>失联或不存在</b>，检视库里的这份「${esc(it.title || d.item.title || '')}」已经是<b>唯一的实体</b>，不再构成重复，无需比对判定。<br>
        请把它<b>移回原书库</b>正常阅读；移回后即从检视库移除，书评 / 阅读进度都会保留。</div>
        <div class="cmp-wrap">${side(k, '正主（已失联）')}${side(it, '唯一实体')}</div>`;
      const aloneFoot = `<span class="spacer"></span><button class="btn" data-close>关闭</button><button class="btn primary" id="cmpRestore">移回原书库</button>`;
      modal('正主已失联 · 唯一实体', aloneBody, aloneFoot);
      pendingConfirm = done;
      $('#cmpRestore').onclick = async () => { done(); await restoreDupItem(id); };
      document.querySelector('.modal-close').onclick = done;
      bindCoverDetail();
      return;
    }
    // 名字相同却可能是同一系列的不同分册（第一部/第二部）——提供「制作合集」，两部都保留为分册。
    const bundleBtn = k.id && it.id
      ? `<button class="btn" id="cmpBundle" title="它们是同一系列的不同分册（第一部/第二部），合并为一部作品的多册">制作合集</button>` : '';
    const foot = `<span class="spacer"></span><button class="btn" data-close>关闭</button>${bundleBtn}<button class="btn" id="cmpRestore">移回原书库</button><button class="btn warn-solid" id="cmpReplace">改用它（正主进回收站）</button><button class="btn danger-solid" id="cmpDelete">确认重复，删除移出件</button>`;
    modal('重复作品比对', body, foot);
    pendingConfirm = done;
    bindCoverDetail();
    $('#cmpRestore').onclick = async () => { done(); await restoreDupItem(id); };
    $('#cmpReplace').onclick = async () => { done(); await replaceDupItem(id); };
    $('#cmpDelete').onclick = async () => { done(); await deleteDupItem(id); };
    if (bundleBtn) $('#cmpBundle').onclick = async () => { done(); await dupToBundle(id); };
    document.querySelector('.modal-close').onclick = done;
    document.querySelectorAll('#overlay [data-ed]').forEach(btn => {
      btn.onclick = () => { if (!btn.disabled) openDupEdit(btn.dataset.ed, btn.dataset.edlabel, id, targets.get(btn.dataset.ed)); };
    });
    document.querySelectorAll('#overlay [data-pv]').forEach(btn => {
      btn.onclick = () => { if (!btn.disabled) dupPreview(btn.dataset.pv, btn, id); };
    });
  } catch (e) { toast(e.message); }
}

/** 编辑正主或移出件的信息：复用比对接口已返回的快照，不再额外请求详情（避免扫描几百页目录）。 */
async function openDupEdit(targetId, label, dupId, snap) {
  if (!snap || !snap.exists) return toast('该作品已失联，无法编辑');
  const c = snap;
  const oldName = c.folderName || pathName(c.path);
  let remote = null, touched = false;
  const body = `<div class="hint" style="margin:0 0 14px">正在编辑：<b>${esc(label)}</b>。<br>
    改动会<b>同时重命名磁盘上的文件夹</b>，这样刷新后作品名不会被旧文件夹名覆盖回去。<br>
    「文件夹名」默认按 <b>作品名_禁漫号</b> 生成（解析结果与填写值一致）；你也可以手动改回带汉化组/社团标签的名字，保存后<b>作品名以文件夹名为准</b>。</div>
    <div class="form-row"><label>作品名</label><input type="text" id="edTitle" value="${esc(c.title || '')}" placeholder="正确作品名"></div>
    <div class="form-row"><label>禁漫号</label><input type="text" id="edCode" value="${esc(c.code || '')}" placeholder="例如 1496080"></div>
    <div class="form-row"><label>文件夹名</label><input type="text" id="edFolder" value="${esc(suggestFolderName(c.title, c.code, oldName))}"></div>
    <div class="ed-old">原名：${esc(oldName)}</div>
    <div class="ed-fetch"><button class="btn" id="edFetch">从禁漫天堂抓取正确作品名</button><button class="btn" id="edPaste">粘贴页面 HTML（403 时用）</button><span id="edFetchMsg" class="hint"></span></div>
    <div class="ed-paste" id="edPasteBox" hidden>
      <div class="hint" style="margin:0 0 6px">站点返回 403 时：在浏览器打开该作品详情页 → 右键「查看网页源代码」→ 全选复制粘贴到这里，同样能提取正确作品名（完全离线，不走网络）。</div>
      <textarea id="edPasteHtml" placeholder="把作品详情页的 HTML 源代码粘贴到这里"></textarea>
      <button class="btn primary small" id="edPasteOk">从粘贴的 HTML 提取作品名</button>
    </div>
    <div class="hint" style="margin:10px 0 0">抓取会一并补齐标签 / 作者 / 简介等元数据（保存时生效）；作品名会先填入上方输入框，<b>确认后点保存</b>才会改动文件夹。</div>`;
  const foot = `<span class="spacer"></span><button class="btn" id="edCancel">取消</button><button class="btn primary" id="edSave">保存并重命名文件夹</button>`;
  modal('编辑作品信息', body, foot);
  const titleEl = $('#edTitle'), codeEl = $('#edCode'), folderEl = $('#edFolder');
  const recalc = () => { if (!touched) folderEl.value = suggestFolderName(titleEl.value, codeEl.value, oldName); };
  titleEl.oninput = recalc;
  codeEl.oninput = recalc;
  folderEl.oninput = () => { touched = true; };
  /** 在线抓取与离线粘贴 HTML 共用：把结果填进表单，但不写库，确认后点保存才生效。 */
  const applyRemote = (r, from) => {
    remote = r;
    titleEl.value = r.title;
    if (r.code) codeEl.value = r.code;
    recalc();
    const tags = Array.isArray(r.tags) ? r.tags : [];
    const tagBrief = tags.length ? '（标签：' + tags.slice(0, 6).map(esc).join('、') + (tags.length > 6 ? ' 等' + tags.length + '个' : '') + '）' : '';
    $('#edFetchMsg').textContent = (from === 'paste' ? '已从粘贴的页面提取' : '已抓到') + '作品名' + tagBrief + '，确认后点「保存」生效';
    toast('已填入作品名：' + r.title + (tags.length ? ' + ' + tags.length + ' 个标签' : ''));
  };
  $('#edFetch').onclick = async () => {
    const code = codeEl.value.trim();
    if (!code) return toast('请先填写禁漫号');
    const btn = $('#edFetch'); btn.disabled = true; btn.textContent = '抓取中…';
    $('#edFetchMsg').textContent = '';
    try {
      const r = await api('/api/duplicates/fetch', { method: 'POST', body: { code } });
      applyRemote(r, 'fetch');
    } catch (e) {
      // 下架/失联的作品粘贴 HTML 也救不回来，别给误导性的兜底提示。
      const hint = /下架|失联/.test(e.message) ? '；该作品可能已从站点移除，请手工填写' : '；可点「粘贴页面 HTML」兜底';
      $('#edFetchMsg').textContent = e.message + hint;
      toast(e.message);
    } finally {
      btn.disabled = false; btn.textContent = '从禁漫天堂抓取正确作品名';
    }
  };
  $('#edPaste').onclick = () => {
    const box = $('#edPasteBox');
    box.hidden = !box.hidden;
    if (!box.hidden) $('#edPasteHtml').focus();
  };
  $('#edPasteOk').onclick = async () => {
    const html = $('#edPasteHtml').value.trim();
    if (!html) return toast('请先粘贴页面 HTML');
    const btn = $('#edPasteOk'); btn.disabled = true; btn.textContent = '解析中…';
    $('#edFetchMsg').textContent = '';
    try {
      const r = await api('/api/duplicates/fetch', { method: 'POST', body: { code: codeEl.value.trim(), html } });
      applyRemote(r, 'paste');
      $('#edPasteBox').hidden = true;
    } catch (e) {
      $('#edFetchMsg').textContent = e.message;
      toast(e.message);
    } finally {
      btn.disabled = false; btn.textContent = '从粘贴的 HTML 提取作品名';
    }
  };
  $('#edCancel').onclick = () => showDupCompare(dupId);
  $('#edSave').onclick = async () => {
    const btn = $('#edSave');
    const folderName = folderEl.value.trim();
    if (!folderName) return toast('文件夹名不能为空');
    btn.disabled = true; btn.textContent = '保存中…';
    try {
      const r = await api('/api/duplicates/edit', {
        method: 'POST',
        body: { id: targetId, dupId, title: titleEl.value.trim(), code: codeEl.value.trim(), folderName, meta: remote }
      });
      toast(r.renamed ? '已保存并重命名文件夹：' + r.folderName : '已保存作品信息');
      await showDupCompare(dupId);
    } catch (e) {
      toast(e.message);
      btn.disabled = false; btn.textContent = '保存并重命名文件夹';
    }
  };
}

/** 在比对弹窗内展开该作品前若干页图片；两侧可同时展开，直接并排判断内容是否重复。 */
async function dupPreview(targetId, btn, dupId, restoreShown = 0) {
  const box = [...document.querySelectorAll('#overlay [data-pvbox]')].find(b => b.dataset.pvbox === targetId);
  if (!box) return;
  if (!box.hidden) { box.hidden = true; btn.textContent = '预览内容'; return; }
  box.hidden = false; btn.textContent = '收起预览';
  box._targetId = targetId; box._dupId = dupId || null;
  if (box._urls) {
    // 设置页的默认习惯可能在期间被改过：重新取生效习惯再按新排列刷新。
    box._habit = habitById(box._habitId || state.boot?.settings?.defaultHabitId || '1-ltr');
    renderDupPreview(box, false, true);
    return;
  }
  box.innerHTML = '<div class="hint">正在读取页面…</div>';
  try {
    const c = await api('/api/comics/' + encodeURIComponent(targetId));
    const urls = c.pageUrls || [];
    // 与阅读器完全同一口径：本部单独设置优先，否则跟随设置页的默认阅读习惯。
    box._habitId = c.habitId || '';
    box._custom = !!c.habitId;
    box._habit = habitById(box._habitId || state.boot?.settings?.defaultHabitId || '1-ltr');
    if (!urls.length) { box.innerHTML = '<div class="hint">该作品没有可预览的页面</div>'; return; }
    box._urls = urls;
    if (restoreShown) box.dataset.shown = String(restoreShown);
    renderDupPreview(box, !restoreShown, !!restoreShown);
  } catch (e) {
    box.innerHTML = '<div class="hint">读取失败：' + esc(e.message) + '</div>';
  }
}
/** 预览按当前生效的阅读习惯排版：每屏页数分组、阅读方向决定排列，和阅读器保持一致。 */
function renderDupPreview(box, reset, keep = false) {
  const urls = box._urls || [];
  const h = box._habit || habit();
  const step = h.pages || 1;
  const shown = reset ? 0 : Number(box.dataset.shown || 0);
  // 每次多显示约 6 页，并落到整组边界，双页时不会把跨页拆开；keep 用于收起再展开，保持原进度。
  const next = keep
    ? Math.min(urls.length, Math.max(step, shown))
    : Math.min(urls.length, Math.ceil((shown + 6) / step) * step);
  const groups = [];
  for (let g = 0; g * step < next; g++) {
    const pages = [];
    for (let k = g * step; k < Math.min(next, (g + 1) * step); k++) pages.push(k);
    // 从右到左时第一页在右边，与阅读器 show() 的 DOM 顺序一致。
    const order = h.direction === 'rtl' && step === 2 ? [...pages].reverse() : pages;
    groups.push(`<div class="pv-group">${order.map(k =>
      `<div class="pv-thumb" data-pvpage="${k}" title="第 ${k + 1} 页 · 点此在阅读器中打开本页"><img loading="lazy" src="${esc(urls[k])}" alt="第 ${k + 1} 页"><span>${k + 1}</span></div>`).join('')}</div>`);
  }
  const dirCls = h.direction === 'down' ? ' down' : h.direction === 'rtl' ? ' rtl' : '';
  const modeName = esc(h.name || '单页 · 从左到右');
  const modeSrc = box._custom ? '本部单独设置' : '跟随设置页默认';
  const more = next < urls.length ? '<button class="btn" data-pvmore>再显示 6 页</button>' : '';
  box.innerHTML = `<div class="pv-mode">阅读模式：<b>${modeName}</b>（${modeSrc}） · 点任意页在阅读器中打开本页</div>
    <div class="pv-strip${dirCls}${step === 2 ? ' two' : ''}">${groups.join('')}</div>
    <div class="pv-foot"><span>已显示 ${next} / ${urls.length} 页</span>${more}<button class="btn" data-pvreader>用阅读器打开</button></div>`;
  box.dataset.shown = String(next);
  box.querySelectorAll('[data-pvpage]').forEach(el => {
    el.onclick = () => openReaderFromDup(box._targetId, Number(el.dataset.pvpage), box._dupId);
  });
  const m = box.querySelector('[data-pvmore]');
  if (m) m.onclick = () => renderDupPreview(box, false);
  const rd = box.querySelector('[data-pvreader]');
  if (rd) rd.onclick = () => openReaderFromDup(box._targetId, 0, box._dupId);
}
/** 从比对预览进阅读器：先关掉弹窗（它层级高于阅读器），退出阅读器时再自动回到比对。 */
async function openReaderFromDup(targetId, page = 0, dupId = null) {
  const box = [...document.querySelectorAll('#overlay [data-pvbox]')].find(b => b.dataset.pvbox === targetId);
  dupReturnId = dupId || null;
  dupReturnPreview = { targetId, shown: box ? Number(box.dataset.shown || 0) : 0 };
  pendingConfirm = null;
  closeModal();
  let opened = false;
  try { await openReader(targetId, page); opened = !!reader; }
  catch (e) {
    dupReturnId = null; dupReturnPreview = null;
    toast(e.message);
    if (dupId) showDupCompare(dupId);
    return;
  }
  // openReader 对「已失联」只弹 toast 不抛错，此时别把返回状态留成脏值。
  if (!opened) {
    dupReturnId = null; dupReturnPreview = null;
    if (dupId) showDupCompare(dupId);
  }
}
/** 同名但其实是同一系列不同分册（第一部/第二部）：把检视库这份转正后与正主合成合集。 */
async function dupToBundle(id) {
  const yes = await askConfirm('做成合集（不同分册）',
    '<div style="font-size:13px;color:#666;line-height:1.9">这两部<b>名字虽然相同，其实是同一系列的不同分册</b>（第一部、第二部…）？<br>' +
    '确认后会把检视库这份<b>文件夹移回原书库</b>、清除重复标记，再与正主<b>合成一部合集</b>（合集成员自动共享标签）。<br>' +
    '<b>不会删除任何文件</b>。若正主已在某个合集里，这份会作为下一分册追加进去。</div>', '做成合集');
  if (!yes) return;
  try {
    const r = await withBusy((async () => {
      const out = await api('/api/duplicates/to-bundle', { method: 'POST', body: { id } });
      await bootstrap(); await render();
      return out;
    })(), '正在移回并制作合集…', true);
    const b = r.bundle || {};
    toast((r.appended ? '已追加为合集分册：' : '已合成合集：') + (b.title || '') + (r.restored?.length ? `（移回 ${r.restored.length} 部）` : ''));
    if (b.id) go('detail', { comicId: b.id });
  } catch (e) { toast(e.message); }
}
/** 确认误判：把重复件移回原书库。 */
async function restoreDupItem(id) {
  const yes = await askConfirm('移回原书库', '<div style="font-size:13px;color:#666;line-height:1.9">确认这是误判？该作品文件夹会<b>移回它原本所属的书库</b>（原位置还在就放回原位置，原位置不在了就放到那个书库的根目录），并从检视库移除。正主不受影响。</div>', '移回原书库');
  if (!yes) return;
  try {
    const r = await withBusy((async () => {
      const out = await api('/api/duplicates/restore', { method: 'POST', body: { ids: [id] } });
      await bootstrap(); await render();
      return out;
    })(), '正在移回原书库…', true);
    const one = (r.restored || [])[0];
    toast(`已移回 ${r.restored.length} 部` + (one ? `到 ${pathName(one.root) || '原书库'}：${pathName(one.path)}` : '') + (r.failed.length ? `，${r.failed.length} 部失败` : ''));
  } catch (e) { toast(e.message); }
}
/** 反向替换：正主才是坏的那份 → 正主进回收站，检视库这份接管它在书库的位置。 */
async function replaceDupItem(id) {
  const yes = await askConfirm('改用它（删除正主）',
    `<div style="font-size:13px;color:#666;line-height:1.9">确认<b>正主才是坏的那份</b>？<br>
     · 正主的文件夹移入<b>回收站</b>（可在回收站还原或彻底删除）<br>
     · 检视库这份移到正主原来在书库里的位置，并从检视库移出<br>
     · 正主的书评 / 收藏 / 阅读进度 / 书签会一起迁到留下来的这份</div>`, '改用它');
  if (!yes) return;
  try {
    const r = await withBusy((async () => {
      const out = await api('/api/duplicates/replace', { method: 'POST', body: { id } });
      await bootstrap(); await render();
      return out;
    })(), '正在改用它…', true);
    toast('已改用它' + (r.folderName ? '：' + r.folderName : '') + '，正主已移入回收站');
  } catch (e) { toast(e.message); }
}
/** 确认删除检视库里的这一份：有实体移入回收站（可还原），无实体的纯影子记录只清记录。
 *  正主已失联 / 唯一实体也允许删，但确认文案要说清后果，由用户自己拍板。 */
async function deleteDupItem(id) {
  const keeper = state.dupInfo?.get?.(id);
  const gone = !keeper || keeper.exists === false;
  const c = knownComic(id);
  const noEntity = !c || !c.path;
  const tip = noEntity
    ? '这条记录<b>没有对应的本地文件夹</b>（纯影子记录），删除只会移除软件内这条记录，<b>不改动磁盘</b>。'
    : gone
      ? '原正主已失联，这份已是<b>唯一实体</b>。删除后文件夹会移入<b>回收站</b>（可还原或彻底删除），书评保留。'
      : '确认这是重复作品？检视库里的这份实体文件夹会移入<b>回收站</b>（可在回收站还原或彻底删除），并从检视库移除。<b>留在原书库的正主不受影响</b>。';
  const yes = await askConfirm('删除检视库作品',
    `<div style="font-size:13px;color:#666;line-height:1.9">要删除「${esc(c?.title || '')}」吗？<br>${tip}</div>`,
    noEntity ? '移除记录' : '移入回收站');
  if (!yes) return;
  try {
    const r = await withBusy((async () => {
      const out = await api('/api/duplicates/delete', { method: 'POST', body: { ids: [id] } });
      await bootstrap(); await render();
      return out;
    })(), noEntity ? '正在移除记录…' : '正在移入回收站…', true);
    const n = (r.deleted?.length || 0) + (r.removed?.length || 0);
    toast(n ? `已删除「${r.deleted?.[0]?.title || r.removed?.[0]?.title || ''}」` + (noEntity ? '（仅移除记录，未改动磁盘）' : '（可在回收站还原）')
      : '删除失败：' + (r.failed?.[0]?.error || '未知原因'));
    if (r.failed?.length) toast(`${r.failed.length} 部失败：` + r.failed.map(f => f.error).join('；'));
  } catch (e) { toast(e.message); }
}
/* ---------------- 重复检视库列表视图与批量操作 ----------------
 * 检视库自己的卡片、专用选择栏、批量移出 / 批量删除都在本模块维护，
 * 其它脚本（views-home / selection / render / ui-events）只负责分发调用，不重复实现。 */

/** 当前是否停在重复检视库（书库视图，且 folderPath 指向标记为 isDuplicates 的书库）。 */
function isDupFolder() {
  return state.view === 'folder' && !!(state.boot?.folders || []).find(f => f.isDuplicates && f.path === state.folderPath);
}

/** 检视库卡片：显示重复理由与正主，提供并排对比与移回原书库。 */
function dupCard(c) {
  const cover = c.coverUrl ? `<img loading="lazy" src="${c.coverUrl}" alt="">` : '<div class="ph">无封面</div>';
  const keeper = state.dupInfo?.get?.(c.id);
  // 正主已失联/不存在：这份是唯一实体，不是待判重的重复，去掉「对比」按钮。
  const keeperGone = !keeper || keeper.exists === false;
  const compareBtn = keeperGone ? '' : `<button class="card-detail" data-dupcompare="${c.id}">对比</button>`;
  // 同名但其实是「第一部/第二部」不同分册：把这份与正主合成合集（需在比对弹窗确认）
  const bundleBtn = keeperGone ? '' : `<button class="card-bundle" data-dupbundle="${c.id}" title="与正主做成合集（不同分册）">合</button>`;
  const sub = keeperGone
    ? '<span class="dup-only">正主已失联 · 唯一实体，可移回或删除</span>'
    : `${c.duplicateReason ? '判重：' + esc(c.duplicateReason) : ''}${keeper?.title ? ' · 正主：' + esc(keeper.title) : ''}`;
  // 顶部「选择」在检视库走专用 dup 选择模式：卡片进入勾选态，批量操作走 /api/duplicates/restore 与 delete。
  const sel = state.selectMode && state.selectKind === 'dup';
  const controls = sel
    ? `<span class="select-dot ${state.selected.has(c.id) ? 'on' : ''}"></span>`
    : `${compareBtn}${bundleBtn}
      <button class="dup-del" data-dupdelete="${c.id}" title="删除这份（有实体移入回收站可还原，无实体只清记录）">×</button>
      <button class="card-del" data-duprestore="${c.id}" title="移回原书库">↩</button>`;
  return `<div class="card dup-card ${sel ? 'selectable' : ''} ${sel && state.selected.has(c.id) ? 'selected' : ''}" ${sel ? `data-sel="${esc(c.id)}"` : ''}>
    <div class="card-cover">${cover}${controls}</div>
    <div class="card-title" title="${esc(c.title)}">${esc(c.title)}</div>
    <div class="card-sub" title="${esc(keeper?.title || '')}">${sub}</div>
  </div>`;
}

/** 重复检视库选择模式：批量移出（移回各自原书库）或删除；这里不需要「移动 / 压缩转发 / 做成合集」。 */
function dupSelectBar() {
  const n = state.selected.size;
  return `<div class="delete-bar dup-select-bar"><b>选择模式</b><span class="db-hint">框选或点圆圈选择检视库里的作品；可批量移回原书库或删除，移回只搬文件夹，原书库里的正主不受影响</span>
    <span class="spacer"></span><span class="sel-count">已选 <b id="selCount">${n}</b> 部</span>
    <button class="btn small" id="selAll">全选本页</button>
    <button class="btn small primary" id="dupRestoreSel" ${n ? '' : 'disabled'}>移出所选</button>
    <button class="btn small danger-solid" id="delSelected" ${n ? '' : 'disabled'}>删除所选</button>
    <button class="btn small" id="exitSelect">退出</button></div>`;
}

/** 选择数量变化时更新检视库选择栏按钮（由 selection.js#updateSelectionUI 调用）。 */
function updateDupSelectionUI(n) {
  const dr = $('#dupRestoreSel');
  if (dr) { dr.disabled = !n; dr.textContent = n ? `移出所选 (${n})` : '移出所选'; }
}

/** 检视库选择模式：把所选作品批量移回各自原本所属的书库（误判纠正），正主不受影响。 */
async function restoreSelectedDuplicates() {
  const ids = [...state.selected];
  if (!ids.length) return toast('请先选择要移出的作品');
  const yes = await askConfirm('移出重复检视库',
    `<div style="font-size:13px;color:#666;line-height:1.9">把已勾选的 <b>${ids.length}</b> 部作品移回各自原本所属的书库（原位置还在就放回原位置，不在了就放到那个书库根目录），并从重复检视库移除。<br><b>原书库里的正主不受影响</b>，书评与阅读进度都会保留。</div>`, '移出所选');
  if (!yes) return;
  try {
    const r = await withBusy((async () => {
      const out = await api('/api/duplicates/restore', { method: 'POST', body: { ids } });
      state.selectMode = false; state.selected.clear();
      await bootstrap(); await render();
      return out;
    })(), '正在移回原书库…', true);
    const failed = r.failed || [];
    toast(`已移出重复检视库 ${(r.restored || []).length} 部` + (failed.length ? `，${failed.length} 部失败：${failed.map(f => f.error).join('；')}` : ''));
  } catch (e) { toast(e.message); }
}

/** 检视库选择模式：批量删除所选（有实体移入回收站可还原，无实体的纯影子记录只清记录）。 */
async function deleteSelectedDuplicates() {
  const ids = [...state.selected];
  if (!ids.length) return;
  const names = ids.map(id => knownComic(id)?.title || id);
  const yes = await askConfirm('删除检视库作品',
    `<div style="font-size:13px;color:#666;line-height:1.9">已勾选 <b>${ids.length}</b> 部：${esc(names.slice(0, 5).join('、'))}${names.length > 5 ? ' 等' : ''}<br>
    有实体文件夹的移入<b>回收站</b>（可还原或彻底删除），没有实体的纯影子记录只移除软件内记录；<b>原书库里的正主不受影响</b>。</div>`,
    '确认删除');
  if (!yes) return;
  try {
    const r = await withBusy((async () => {
      const out = await api('/api/duplicates/delete', { method: 'POST', body: { ids } });
      state.selectMode = false; state.selected.clear();
      await bootstrap(); await render();
      return out;
    })(), '正在移入回收站…', true);
    const n = (r.deleted?.length || 0) + (r.removed?.length || 0);
    toast(`已删除 ${n} 部${r.removed?.length ? `（其中 ${r.removed.length} 部无实体，仅清记录）` : ''}${r.failed?.length ? `，${r.failed.length} 部失败` : ''}`);
  } catch (e) { toast(e.message); }
}

function viewRecycle() {
  const r = state.recycle, cap = pageCapacity();
  const items = r.items.slice((state.page - 1) * cap, state.page * cap);
  const rows = items.map(it => {
    const meta = [
      it.code ? '禁漫号 ' + it.code : '',
      it.recycledAt ? '移入 ' + it.recycledAt.slice(0, 10) : '',
      it.orphan ? 'delete/ 中的文件夹（无作品记录）'
        : [it.pageCount + ' 页', it.reviews ? it.reviews + ' 条书评' : ''].filter(Boolean).join(' · '),
      it.originalPath ? '原位置 ' + it.originalPath : ''
    ].filter(Boolean).join(' · ');
    return `<div class="recycle-row">
      <div class="pinfo"><div class="ptitle">${esc(it.title)}${it.orphan ? ' <span class="rbadge">无记录</span>' : ''}</div>
        <div class="pmeta">${esc(meta)}</div>
        ${it.folderExists ? '' : '<div class="rwarn">回收站里的文件夹已不存在，仍可移除记录</div>'}</div>
      ${it.orphan ? '' : `<button class="btn small" data-detail="${esc(it.id)}">详情</button>`}
      <button class="btn small" data-restore="${esc(it.id)}" ${it.orphan ? 'disabled' : ''}>还原</button>
      <button class="btn small danger" data-purge="${esc(it.id)}">彻底删除</button></div>`;
  }).join('');
  const body = items.length ? `<div class="recycle-list">${rows}</div>`
    : '<div class="empty"><span class="big">◫</span>回收站是空的<br>删除作品时，本地文件夹会移到这里</div>';
  return `<div class="page-head"><h1>回收站</h1><span class="sub">${r.count} 个条目 · 文件夹位于 delete/ · 每页最多 ${cap} 条</span></div>
    <div class="recycle-bar"><span>移入回收站的作品仍保留书名与书评；「还原」放回原书库，「彻底删除」或「清空回收站」会真正删掉文件夹和记录，释放磁盘空间。</span>
      <span class="spacer"></span>
      <button class="btn small" id="restoreAll" ${r.items.some(x => !x.orphan) ? '' : 'disabled'}>全部还原</button>
      <button class="btn small danger-solid" id="emptyRecycle" ${r.count ? '' : 'disabled'}>清空回收站</button></div>${body}${pager()}`;
}
/** 书签每页容量与书库一致：大窗口 64 条（8 列 × 8 行）、小窗口 32 条（4 列 × 8 行），卡片墙与列表布局相同。 */
function bookmarkCapacity() {
  return pageCapacity();
}
function viewBookmarks() {
  const all = state.bookmarks?.items || [];
  const layout = bookmarkLayout();
  const cap = bookmarkCapacity();
  const items = all.slice((state.page - 1) * cap, state.page * cap);
  const comics = new Set(all.map(x => x.comicId)).size;
  const switcher = `<div class="bm-toolbar">
    <div class="hint" style="margin:0">显示收藏的那一页 · 点图片或「阅读」直达该页 · 书签只记录页码与原因，不改动漫画文件</div>
    <div class="bm-layout-switch" role="group" aria-label="书签排布方式">
      <button class="bm-layout-btn ${layout === 'grid' ? 'active' : ''}" data-bmlayout="grid" title="大封面卡片墙">▦ 卡片</button>
      <button class="bm-layout-btn ${layout === 'list' ? 'active' : ''}" data-bmlayout="list" title="紧凑列表">☰ 列表</button>
    </div></div>`;
  if (!items.length) {
    return `<div class="page-head"><h1>书签</h1><span class="sub">${all.length} 个书签 · ${comics} 部作品</span></div>
      ${switcher}<div class="empty"><span class="big">◫</span>还没有书签<br>阅读时点顶栏「书签」，可为当前页添加书签并写下原因</div>`;
  }
  const cards = items.map(b => {
    const c = b.comic;
    const canRead = !!(c && !c.lost);
    const img = b.pageUrl || c?.coverUrl;
    const cover = img
      ? `<img src="${img}" alt="" loading="lazy">`
      : `<div class="bm-cover-none">${c?.lost ? '已失联' : '该页无图'}</div>`;
    const fullTitle = c ? c.title : '作品记录已移除';
    const reason = b.reason ? esc(b.reason)
      : '<span class="bm-quote-empty">未填写原因 · 点「写想法」补充</span>';
    const meta = `${esc((b.createdAt || '').slice(0, 10))}${b.updatedAt ? ' · 编辑于 ' + esc(b.updatedAt.slice(0, 10)) : ''}${c ? ' · 共 ' + c.pageCount + ' 页' : ''}`;
    return `<article class="bm-card">
      <div class="bm-cover ${canRead ? 'bm-cover-read' : ''}" data-bmread="${esc(b.id)}" ${canRead ? '' : 'aria-disabled="true"'}>
        ${cover}<span class="bm-page-tag">第 ${b.page + 1} 页</span>
        ${c?.lost ? '<span class="bm-cover-lost">关联漫画已失联</span>' : ''}
      </div>
      <div class="bm-card-body">
        <div class="bm-card-title ${canRead ? 'bm-title-read' : ''}" data-bmread="${esc(b.id)}" title="${esc(fullTitle)}" ${canRead ? '' : 'aria-disabled="true"'}>${esc(fullTitle)}</div>
        <blockquote class="bm-quote">${reason}</blockquote>
        <div class="bm-card-meta">${meta}</div>
        <div class="bm-card-actions">
          <button class="btn small primary" data-bmread="${esc(b.id)}" ${canRead ? '' : 'disabled'}>阅读</button>
          <button class="btn small" data-bmedit="${esc(b.id)}">写想法</button>
          <button class="btn small danger" data-bmdel="${esc(b.id)}">删除</button>
        </div>
      </div>
    </article>`;
  }).join('');
  const rows = items.map(b => {
    const c = b.comic, canRead = !!(c && !c.lost);
    const listImg = b.pageUrl || c?.coverUrl;
    const thumb = listImg ? `<img src="${listImg}" alt="" loading="lazy">` : `<div class="bm-none">${c?.lost ? '关联漫画<br>已失联' : '该页无图'}</div>`;
    return `<div class="bm-row"><div class="bm-thumb">${thumb}</div>
      <div class="bm-info"><div class="bm-title">${c ? esc(c.title) : '作品记录已移除'}<span class="bm-page-badge">第 ${b.page + 1} 页</span></div>
        <div class="bm-reason ${b.reason ? '' : 'none'}">${b.reason ? esc(b.reason) : '未填写原因'}</div>
        <div class="bm-meta">${esc((b.createdAt || '').slice(0, 10))}${b.updatedAt ? ' · 编辑于 ' + esc(b.updatedAt.slice(0, 10)) : ''}${c ? ' · 共 ' + c.pageCount + ' 页' : ''}</div>
        ${c?.lost ? '<div class="bm-lost">关联漫画已失联，可在回收站还原后继续阅读</div>' : ''}</div>
      <button class="btn small primary" data-bmread="${esc(b.id)}" ${canRead ? '' : 'disabled'}>阅读</button>
      <button class="btn small" data-bmedit="${esc(b.id)}">写想法</button>
      <button class="btn small danger" data-bmdel="${esc(b.id)}">删除</button></div>`;
  }).join('');
  const body = `<div class="bm-grid ${layout === 'grid' ? '' : 'bm-grid-hidden'}">${cards}</div>
    <div class="bookmark-list ${layout === 'list' ? '' : 'bm-list-hidden'}">${rows}</div>`;
  return `<div class="page-head"><h1>书签</h1><span class="sub">${all.length} 个书签 · ${comics} 部作品 · 每页最多 ${cap} 条</span></div>
    ${switcher}${body}${pager()}`;
}
/** 当前书签排布：grid（默认）/ list。 */
function bookmarkLayout() {
  return state.boot?.settings?.bookmarkLayout === 'list' ? 'list' : 'grid';
}
function openBookmark(id) {
  const b = (state.bookmarks?.items || []).find(x => x.id === id);
  if (!b) return;
  if (!b.comic || b.comic.lost) return toast('关联漫画已失联，无法跳转');
  return openReader(b.comicId, b.page).catch(e => toast(e.message));
}
function editBookmarkReason(id) {
  const b = (state.bookmarks?.items || []).find(x => x.id === id);
  if (!b) return;
  modal('编辑书签原因', `<div class="hint" style="margin:0 0 10px">${esc(b.comic?.title || '作品记录已移除')} · 第 ${b.page + 1} 页</div>
    <div class="bm-form"><label>做书签的原因</label><textarea id="bmEditReason">${esc(b.reason || '')}</textarea></div>`,
    `<span class="spacer"></span><button class="btn small" data-close>取消</button><button class="btn primary small" id="bmEditOk">保存</button>`, true);
  $('#bmEditOk').onclick = async () => {
    try {
      const r = await api('/api/bookmarks', { method: 'POST', body: { id, reason: $('#bmEditReason').value.trim() } });
      closeModal(); refreshBookmarks(r.items); toast('书签原因已更新');
    } catch (e) { toast(e.message); }
  };
}
async function deleteBookmark(id) {
  const yes = await askConfirm('删除书签', '<div style="font-size:13px;color:#666;line-height:1.9">删除后不可恢复，作品与漫画文件不受影响。</div>', '删除书签');
  if (!yes) return;
  try {
    const r = await api('/api/bookmarks?id=' + encodeURIComponent(id), { method: 'DELETE' });
    refreshBookmarks(r.items); toast('书签已删除');
  } catch (e) { toast(e.message); }
}
