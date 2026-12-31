/* IceDay 前端 · clicks-settings-tags.js
 * 全局点击委托（3/4）：设置页插件商店下载/删除，以及标签库（无效标签 / 合并标签 / 相似标签）按钮。
 * 由 ui-events.js 拆分而来，经 window.IceDay.clicks.settingsTags 暴露；加载顺序见 public/index.html。
 */
'use strict';

window.IceDay = window.IceDay || {};
window.IceDay.clicks = window.IceDay.clicks || {};

window.IceDay.clicks.settingsTags = async (btn, d) => {
  /* 插件包：刷新商店 / 下载安装 / 删除 */
  if (btn.id === 'extraPluginRefresh') {
    const msg = $('#extraPluginMsg');
    btn.disabled = true;
    if (msg) msg.textContent = '正在刷新插件商店…';
    try {
      await refreshPluginState();
      const r = await fetchPluginStore(true);
      paintPluginCard(); applySetCards();
      if (r.error) {
        if (msg) msg.innerHTML = `<span style="color:#c0392b">刷新失败：${esc(r.error)}</span>`;
        toast('刷新失败：' + r.error);
      } else {
        const n = storeItemsWithLocal().length;
        if (msg) msg.textContent = `已从 GitHub 更新，共 ${n} 个插件`;
        toast(`插件商店已刷新，共 ${n} 个插件`);
      }
    } catch (e) {
      if (msg) msg.innerHTML = `<span style="color:#c0392b">刷新失败：${esc(e.message)}</span>`;
      toast('刷新失败：' + e.message);
    } finally { const b = $('#extraPluginRefresh'); if (b) b.disabled = false; }
    return true;
  }
  if (d.plugininstall) {
    const id = d.plugininstall;
    const msg = $('#extraPluginMsg');
    btn.disabled = true;
    // 联网抓取插件下载前先阅读并确认免责声明；取消或读取失败时不发起下载。
    if (typeof ensurePluginDisclaimer === 'function' && !(await ensurePluginDisclaimer(id))) {
      btn.disabled = false;
      return true;
    }
    if (msg) msg.textContent = '正在下载插件包…';
    try {
      const r = await api('/api/plugins/' + encodeURIComponent(id) + '/install', { method: 'POST', body: {} });
      toast(r.message || '插件安装成功');
      if (msg) msg.textContent = r.message || '';
      setTimeout(() => location.reload(), 500);
    } catch (e) {
      if (msg) msg.innerHTML = `<span style="color:#c0392b">安装失败：${esc(e.message)}</span>`;
      toast('安装失败：' + e.message);
    } finally { btn.disabled = false; }
    return true;
  }
  if (d.plugindelete) {
    const p = pluginById(d.plugindelete);
    if (!p || !p.installed) { toast('插件包未安装'); return true; }
    const yes = await askConfirm('删除插件包', `<div style="font-size:13px;color:#666;line-height:1.9">将删除「${esc(p.name)}」插件包及其全部文件。以后可在「插件商店」重新下载。<br>确定要删除吗？</div>`, '确认删除');
    if (!yes) return true;
    btn.disabled = true;
    try {
      const r = await api('/api/plugins/' + encodeURIComponent(p.id), { method: 'DELETE' });
      const freed = Number(r.freedBytes) || 0;
      toast(freed > 0 ? `已删除「${p.name}」，释放 ${fmtBytes(freed)} 空间` : (r.message || '插件已删除'));
      // 留足 toast 展示时间再刷新，否则反馈会被 reload 截断。
      setTimeout(() => location.reload(), 2000);
    } catch (e) { toast('删除失败：' + e.message); btn.disabled = false; }
    return true;
  }
  // 无效标签库：加入即清理全库对应字段，并登记排除，抓取不会写回。
  if (btn.id === 'ignAdd') {
    const field = $('#ignField').value, name = ($('#ignName').value || '').trim();
    if (!name) { $('#ignName').focus(); toast('请先填写要屏蔽的标签名'); return true; }
    btn.disabled = true;
    try {
      const r = await api('/api/ignored-tags', { method: 'POST', body: { field, name } });
      await bootstrap();
      toast(r.removed
        ? `已加入「${r.label}」无效标签「${name}」：从 ${r.comics} 部作品中删除 ${r.removed} 处`
        : `已加入「${r.label}」无效标签「${name}」：全库没有命中，无需清理`);
    } catch (e) { toast('添加失败：' + e.message); }
    finally { btn.disabled = false; }
    return true;
  }
  if (d.igndel !== undefined) {
    const field = d.ignfield, name = d.igndel;
    if (!confirm(`把「${ignFieldLabel(field)} · ${name}」从无效标签库移除？\n\n已删掉的标签不会自动恢复；该作品下次抓取时会重新写入这个标签。`)) return true;
    try {
      await api('/api/ignored-tags?field=' + encodeURIComponent(field) + '&name=' + encodeURIComponent(name), { method: 'DELETE' });
      await bootstrap(); toast('已解除：' + name);
    } catch (e) { toast('解除失败：' + e.message); }
    return true;
  }
  if (btn.id === 'ignPurge') {
    btn.disabled = true;
    try {
      const r = await api('/api/ignored-tags/purge', { method: 'POST' });
      await bootstrap();
      toast(r.removed ? `重新清理完成：${r.comics} 部作品共删除 ${r.removed} 处` : '重新清理完成：全库没有命中');
    } catch (e) { toast('清理失败：' + e.message); }
    finally { btn.disabled = false; }
    return true;
  }
  // 标签库设置 · 无效标签：切换类型页签只重绘本页清单（不重拉全库数据）。
  if (d.ignfieldtab) {
    const u = tagUi();
    if (u.ign !== d.ignfieldtab) { u.ign = d.ignfieldtab; paintIgnoredCard(); }
    return true;
  }
  // 标签库设置 · 合并标签：切换类型页签（清空副标签选择，主标签按字段各自保留）。
  if (d.mergefieldtab) {
    const u = tagUi();
    if (u.merge === d.mergefieldtab) return true;
    u.merge = d.mergefieldtab;
    u.mergeSubs.clear();
    u.mergeCand = null;
    paintMergeBoard();
    loadMergeCandidates();
    return true;
  }
  // 合并标签：点候选 / 已选副标签切换勾选。
  if (d.mergesub !== undefined) {
    const u = tagUi();
    const name = d.mergesub;
    if (!name) return true;
    if (u.mergeSubs.has(name)) u.mergeSubs.delete(name); else u.mergeSubs.add(name);
    paintMergeBoard();
    return true;
  }
  // 合并标签：选择主标签（复用标签库弹窗单选框；作者不在可选范围内）。
  if (btn.id === 'mergePickMain') {
    const u = tagUi();
    if (u.merge === 'authors') { toast('作者标签不支持合并'); return true; }
    openTagPicker({
      single: true,
      fields: IGN_FIELDS.map(([v]) => v).filter(v => v !== 'authors'),
      field: u.merge,
      title: '选择主标签（保留）',
      onPick: (field, name) => {
        const cur = tagUi();
        cur.merge = field;
        cur.mergeMain[field] = name;
        cur.mergeSubs.clear();
        cur.mergeCand = null;
        paintMergeBoard();
        loadMergeCandidates();
      }
    });
    return true;
  }
  // 合并标签：相似候选没覆盖到的标签，可从标签库手动加为副标签（锁定当前类型，避免跨字段合并）。
  if (btn.id === 'mergeAddOther') {
    const u = tagUi();
    const field = u.merge;
    if (field === 'authors') { toast('作者标签不支持合并'); return true; }
    const main = String(u.mergeMain[field] || '').trim();
    if (!main) { toast('请先选择主标签'); return true; }
    openTagPicker({
      single: true,
      fields: [field],
      field,
      title: '选择要合并的副标签',
      onPick: (_field, name) => {
        const cur = tagUi();
        if (name === String(cur.mergeMain[field] || '').trim()) return toast('主标签本身不需要加入副标签');
        cur.mergeSubs.add(name);
        paintMergeBoard();
      }
    });
    return true;
  }
  // 合并标签：确认后把选中的副标签全部合并进主标签（改写全库并登记别名）。
  if (btn.id === 'mergeDo') {
    const u = tagUi();
    const field = u.merge;
    if (field === 'authors') { toast('作者标签不支持合并'); return true; }
    const to = String(u.mergeMain[field] || '').trim();
    if (!to) { toast('请先选择主标签'); return true; }
    const from = [...u.mergeSubs].filter(n => n && n !== to);
    if (!from.length) { toast('请至少选择一个要合并的副标签'); return true; }
    const label = ignFieldLabel(field);
    const ok = await askConfirm('合并标签', `<div style="font-size:13px;color:#666;line-height:1.9">将「${esc(label)}」下的 ${from.length} 个副标签合并到主标签 <b style="color:#333">${esc(to)}</b>：<br><b>${from.map(esc).join('</b>、<b>')}</b> → <b style="color:#333">${esc(to)}</b><br>会改写全库作品里的这些标签、去重并登记别名（之后搜索旧写法也会关联到主标签）；此操作不删除作品，但会直接改动标签数据。</div>`, '确认合并');
    if (!ok) return true;
    btn.disabled = true;
    try {
      const r = await api('/api/tags/merge', { method: 'POST', body: { field, from, to } });
      u.mergeSubs.clear();
      u.mergeCand = null;
      await bootstrap(true);
      toast(`已统一为「${r.to || to}」：改写 ${r.comics} 部作品、合并重复写法 ${r.deduped || 0} 处、登记别名 ${r.aliases || 0} 条`);
    } catch (e) { toast('合并失败：' + e.message); btn.disabled = false; }
    return true;
  }
  // 合并标签：解除某条已合并别名（已改写的数据不回退）。
  if (d.mergealiasdel !== undefined) {
    const field = d.field || 'tags', alias = d.mergealiasdel;
    if (!confirm(`解除「${ignFieldLabel(field)}」的合并别名「${alias}」？\n\n解除后，搜索「${alias}」不再关联到统一标签，之后抓取/导入带回这个写法也不再自动转换；已合并进作品的数据不会回退。`)) return true;
    try {
      await api('/api/tags/aliases?field=' + encodeURIComponent(field) + '&alias=' + encodeURIComponent(alias), { method: 'DELETE' });
      await bootstrap();
      toast('已解除别名：' + alias);
    } catch (e) { toast('解除失败：' + e.message); }
    return true;
  }
  // 相似标签：切换类型页签。
  if (d.simfieldtab) {
    const u = tagUi();
    if (u.sim === d.simfieldtab) return true;
    u.sim = d.simfieldtab;
    u.simQ = '';
    const search = $('#simSearch'); if (search) search.value = '';
    paintSimilarCard();
    return true;
  }
  // 相似标签：解除等效关系（只删关系，不回退已补进作品的标签）。
  if (d.simdel !== undefined) {
    const field = d.field || 'authors', name = d.simdel;
    if (!confirm(`解除「${ignFieldLabel(field)}」的等效标签「${name}」？\n\n解除后，搜索这个名字不再关联同组其它名字；已补进作品的标签不会回退。`)) return true;
    try {
      await api('/api/tags/equivalents?field=' + encodeURIComponent(field) + '&name=' + encodeURIComponent(name), { method: 'DELETE' });
      await bootstrap();
      toast('已解除等效标签：' + name);
    } catch (e) { toast('解除失败：' + e.message); }
    return true;
  }
  return false;
};
