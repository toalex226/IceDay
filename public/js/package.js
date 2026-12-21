/* IceDay 前端 · package.js
 * 顶栏「打包」：导出作品数据 / 用户数据；设置页「本地文件产出」列表与操作。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/** 设置页「本地文件产出」卡片：拉取导出目录与产物列表并重绘。 */
async function refreshExportsCard() {
  const listEl = $('#exportsList'), dirEl = $('#exportsDir');
  if (!listEl && !dirEl) return;
  try {
    const r = await api('/api/exports');
    if (dirEl) { dirEl.textContent = r.dir || ''; dirEl.title = r.dir || ''; }
    if (!listEl) return;
    const items = r.items || [];
    if (!items.length) {
      listEl.innerHTML = '<div class="hint" style="margin:0">还没有导出文件。点右上角「打包」生成第一个数据包。</div>';
      return;
    }
    listEl.innerHTML = items.map(it => `<div class="export-item">
      <span class="export-type ${it.type === 'user' ? 'is-user' : ''}">${esc(it.typeName || '导出文件')}</span>
      <div class="export-main"><b title="${esc(it.name)}">${esc(it.name)}</b>
        <small>${esc(fmtBytes(it.size))} · ${esc(new Date(it.mtime).toLocaleString('zh-CN', { hour12: false }))}</small></div>
      <div class="export-ops">
        <button class="btn small" data-exportreveal="${esc(it.name)}">打开位置</button>
        <button class="btn small danger" data-exportdel="${esc(it.name)}">删除</button>
      </div></div>`).join('');
  } catch (e) {
    if (dirEl) dirEl.textContent = '读取失败';
    if (listEl) listEl.innerHTML = `<div class="hint" style="margin:0">导出目录读取失败：${esc(e.message)}</div>`;
  }
}

/** 打开导出目录；带文件名时在资源管理器中选中该文件。 */
async function openExportsDir(name) {
  try {
    await api('/api/exports/open', { method: 'POST', body: name ? { name } : {} });
  } catch (e) { toast(e.message); }
}

/** 删除单个导出文件（先二次确认，只删 exports/ 里的这个包）。 */
async function deleteExportFile(name) {
  const ok = await askConfirm('删除导出文件',
    `<div style="font-size:13px;color:#666;line-height:1.9">将删除导出文件 <b>${esc(name)}</b>。<br>只删除 exports 目录里的这个数据包，不影响作品库与个人数据。</div>`,
    '删除');
  if (!ok) return;
  try {
    await api('/api/exports/delete', { method: 'POST', body: { name } });
    toast('已删除导出文件');
    refreshExportsCard();
  } catch (e) { toast(e.message); }
}

/** 调后端生成数据包，完成后提示文件名与位置并刷新设置页列表。 */
async function runPackaging(type) {
  const label = type === 'user' ? '用户数据' : '作品数据';
  try {
    const r = await withBusy(api('/api/package', { method: 'POST', body: { type } }), '正在打包' + label + '…', true);
    toast(`打包完成：${r.name}（${fmtBytes(r.size)}，在 exports 文件夹）`);
    refreshExportsCard();
  } catch (e) {
    toast('打包失败：' + e.message);
  }
}

/** 顶栏「打包」弹窗：选择打包作品数据或用户数据。 */
function openPackageMenu() {
  modal('打包数据', `<div class="pkg-options">
    <button type="button" class="pkg-option" id="pkgWorks">
      <b>作品数据</b>
      <span>作品标签、作者、简介等元数据，以及制作的合集；可分享给他人，对方解压到项目根目录后自动生效，无需重新抓取。</span>
    </button>
    <button type="button" class="pkg-option" id="pkgUser">
      <b>用户数据</b>
      <span>个人中心资料与精选、快捷标签、收藏、书签、阅读进度、全部设置与账号凭据。仅限本机备份，<b class="pkg-warn">请勿分享给他人</b>。</span>
    </button>
  </div>`, `<span class="spacer"></span><button class="btn" data-close>取消</button>`, true);
  $('#pkgWorks').onclick = async () => { closeModal(); await runPackaging('works'); };
  $('#pkgUser').onclick = async () => {
    closeModal();
    const ok = await askConfirm('打包用户数据',
      `<div style="font-size:13px;color:#666;line-height:1.9">用户数据包包含你的个人资料、收藏、书签、设置与<b style="color:#d9534f">禁漫 / 和谐 / 压缩等账号凭据</b>，仅用于本机备份。<br>请勿发送给他人或上传公开位置。</div>`,
      '继续打包');
    if (ok) await runPackaging('user');
  };
}
