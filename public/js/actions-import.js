/* IceDay 前端 · actions-import.js
 * 书库动作（导入域）：添加菜单（系统原生选择器）、导入路径与结果汇总；重复作品清单已迁入重复检视库插件。
 * 从 library-actions.js 按域拆出；旧全局函数名保持不变，新代码可通过 window.IceDay.actionsImport 访问。
 */
'use strict';

/* ---------------- 添加（系统原生选择器） ---------------- */
function closeMenus() { document.querySelectorAll('.menu,.add-menu,.fav-menu,.reader-menu,.nav-menu').forEach(x => x.remove()); navMenu = null; }
function openAddMenu() {
  closeMenus();
  const m = document.createElement('div');
  m.className = 'add-menu';
  m.innerHTML = '<button id="addFolderOpt">添加本地文件夹</button><button id="addFileOpt">打开本地文件</button>';
  const bar = $('.topbar');
  bar.appendChild(m);
  // 菜单从「添加」按钮正下方弹出：水平居中对齐按钮；右缘最多到按钮右缘，避免压到右边头像区域。
  const btn = $('#addBtn'), br = btn?.getBoundingClientRect(), barR = bar.getBoundingClientRect();
  if (br && barR.width) {
    const w = m.offsetWidth || 148;
    let left = br.left - barR.left + br.width / 2 - w / 2;
    left = Math.min(left, br.right - barR.left - w, barR.width - w - 8);
    left = Math.max(8, left);
    m.style.left = left + 'px';
    m.style.top = Math.max(4, br.bottom - barR.top + 6) + 'px';
  }
  $('#addFolderOpt').onclick = () => { closeMenus(); addLocalFolder(); };
  $('#addFileOpt').onclick = () => { closeMenus(); addLocalFile(); };
}
async function addLocalFolder() {
  try {
    const r = await api('/api/fs/pick-folder', { method: 'POST', body: {} });
    if (r.canceled || !r.path) return;
    await importPath(r.path);
  } catch (e) { toast(e.message); }
}
async function addLocalFile() {
  try {
    const r = await api('/api/fs/pick-file', { method: 'POST', body: {} });
    if (r.canceled || !r.path) return;
    await importPath(r.dir || r.path);
  } catch (e) { toast(e.message); }
}
/** 选择完文件夹后立即加载全部漫画；仅在出现重名时才询问。 */
async function importPath(folder) {
  toast('正在检查书库…');
  try {
    const pv = await withBusy(api('/api/library/preview', { method: 'POST', body: { path: folder } }), '正在检查书库…');
    if (pv.errors?.length && !pv.entries?.length) return toast(pv.errors.join('; '));
    if (pv.rebindSuggestion) {
      const sg = pv.rebindSuggestion;
      const yes = await window.askConfirm('重新定位旧书库', `<div style="font-size:13px;color:#555;line-height:1.8">检测到该目录包含缺失书库「<b>${esc(sg.name)}</b>」的作品（抽样命中 ${sg.matched}/${sg.sampled} 部，共 ${sg.total} 部）。<br>原路径：<code>${esc(sg.oldPath)}</code><br>是否直接把旧书库重新定位到此位置？（保留全部标签、进度与合集；取消则按新书库导入）</div>`, '重新定位到此处');
      if (yes) {
        const rb = await window.withBusy(api('/api/library/rebind', { method: 'POST', body: { id: sg.id, oldPath: sg.oldPath, newPath: folder } }), '正在重新定位书库…');
        await window.withBusy(window.bootstrap(), '正在整理书库…');
        go('library');
        window.toast(`已重新定位书库，更新 ${rb.comics} 条记录（${rb.matched}/${rb.total} 部作品就绪）`);
        return;
      }
    }
    if (pv.archiveCount) toast(`检测到 ${pv.archiveCount} 个压缩包，正在解压并按禁漫号抓取作品名…`);
    if (pv.bundleCount) toast(`检测到 ${pv.bundleCount} 个合集文件夹，正在自动整理成合集…`);
    const cancel = () => api('/api/library/import/cancel', { method: 'POST', body: { sessionId: pv.sessionId } });
    const r = await withBusy(api('/api/library/add', { method: 'POST', body: { path: folder, sessionId: pv.sessionId, extractArchives: pv.archiveCount > 0 } }), pv.archiveCount ? '正在解压并加载漫画…' : '正在加载漫画…', false, cancel);
    await withBusy(bootstrap(), '正在整理书库…'); go('library');
    if (r.canceled) return toast('已取消导入，已写入的数据保留；下次添加同一文件夹可从检查点续跑');
    const wm = r.worksMeta || {}, wmBits = [];
    if (wm.updated) wmBits.push(`补充 ${wm.updated} 部作品信息`);
    if (wm.rescued) wmBits.push(`恢复 ${wm.rescued} 部失败作品`);
    if (wm.bundlesCreated) wmBits.push(`重建 ${wm.bundlesCreated} 个合集`);
    if (wm.warnings?.length) wmBits.push(`跳过 ${wm.warnings.length} 个未通过校验的作品数据`);
    const wmApplied = !!(wm.updated || wm.rescued || wm.bundlesCreated);
    const unfetchedLeft = Math.max(0, Number(r.unfetched || 0) - Number(wm.rescued || 0));
    let msg = r.added ? `已加载 ${r.added} 部漫画${unfetchedLeft ? `（其中 ${unfetchedLeft} 部未抓到元数据，已归入抓取失败库）` : ''}${r.skipped ? `，跳过 ${r.skipped} 部重复` : ''}` : (wmApplied ? '已读取书库里的作品数据' : '没有找到新的漫画文件夹');
    if (r.archives?.total) {
      const a = r.archives, bits = [];
      if (a.ok) bits.push(`解压并改名 ${a.ok}`);
      if (a.failed) bits.push(`抓取失败 ${a.failed}（已解压，归到失败库，重抓成功会自动改名）`);
      if (a.error) bits.push(`解压失败 ${a.error}`);
      if (a.duplicate) bits.push(`已存在跳过 ${a.duplicate}`);
      if (a.nocode) bits.push(`无禁漫号 ${a.nocode}`);
      msg += '；压缩包：' + (bits.join('、') || '无');
    }
    const ab = r.autoBundles;
    if (ab && (ab.created || ab.migrated || ab.updated)) msg += `；自动合集 ${ab.created + ab.migrated + ab.updated} 个`;
    if (wmBits.length) msg += `；作品数据：${wmBits.join('、')}`;
    if (r.onlineDisabled) msg += '；网络或站点异常，后续作品本次未再联网抓取';
    toast(msg);
    await window.IceDayDuplicates?.offerCleanup?.();
  } catch (e) { toast(e.message); }
}

// P3 前端边界：新代码使用 window.IceDay.<域> 命名空间；旧全局函数保留兼容。
window.IceDay = window.IceDay || {};
window.IceDay.actionsImport = { closeMenus, openAddMenu, addLocalFolder, addLocalFile, importPath };
