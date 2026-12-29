'use strict';

/**
 * JMComic-Tag-Skill 后端：详情页单部抓取 + 批量 / 自动抓取编排入口。
 * 仅当插件已安装且已加载时才会由 src/plugin-manager.js 调用；插件卸载后所有接口消失。
 */
const store = require('../../src/store');
const batch = require('./batch');
const { restoreFailed } = require('../../src/failed');
const {
  applyFetched,
  canAdoptFetchedCode,
  fetchOnline,
  nowISO,
  publicComic,
  renameComicFolderForFetched,
  sendJson
} = require('../../src/api-shared');

async function handleSingle(req, res, u, body, attachLink) {
  const p = u.pathname;
  const method = req.method.toUpperCase();
  const m = p.match(/^\/api\/comics\/([^/]+)\/fetch-metadata$/);
  if (!m || method !== 'POST') return null;

  const c = store.comic(decodeURIComponent(m[1]));
  if (!c) { sendJson(res, 404, { error: '作品不存在' }); return true; }
  if (!c.code) { sendJson(res, 400, { error: '请先填写禁漫号' }); return true; }

  let remote;
  try {
    remote = await fetchOnline(c.code, store.settings, { strict: true, force: true, retry: true });
  } catch (e) {
    sendJson(res, 400, { error: '抓取失败：' + (e.message || '网络不可达或被网站拦截') });
    return true;
  }
  if (!remote) { sendJson(res, 400, { error: '抓取失败：未解析到作品信息' }); return true; }
  if (!canAdoptFetchedCode(c, remote)) {
    sendJson(res, 400, { error: `抓取结果指向禁漫号 ${remote.code}，但书库里已有另一部作品使用该编号；为避免覆盖作品名与编号，本次未写入` });
    return true;
  }

  let codeNote = '', authNote = '', renameNote = '', renamedFolder = false;
  // 明确点击抓取时，用网站的分类标签/作者/人物覆盖旧的文件夹伪标签。
  applyFetched(c, remote, 'online', { replaceLists: true });
  authNote = remote.loggedIn ? '已用登录态抓取' : '未登录抓取（登录后才可见的标签可能缺失）';
  c.metaFetchedAt = nowISO(); // 标记为已抓取，批量抓取据此跳过，手工编辑来源后也不重复抓
  if (remote.publishDate) c.publishDate = remote.publishDate;
  if (remote.code) {
    // 站点把旧编号跳到新编号：更新记录并说明，避免用户以为禁漫号被改错了。
    if (remote.redirectedFrom) codeNote = `站点已改号：${remote.redirectedFrom} → ${remote.code}`;
    c.code = remote.code;
  }
  // 一键抓取作品名并改名：界面只显示作品名（不带禁漫号），本地文件夹用「作品名_禁漫号」。
  // 抓到的标题始终覆盖旧值（包括之前误带编号的展示名）；用户手动改过的名字也按这次抓取结果纠正。
  // 改名走统一入口 renameComicFolderForFetched，与批量抓取/自动抓取保持同一命名规则。
  {
    const rename = renameComicFolderForFetched(c, remote);
    if (rename.name) c.title = rename.name;
    if (rename.renamed) {
      renamedFolder = true;
      renameNote = `已重命名为「${c.folderName}」`;
    }
  }

  // 抓取成功后顺带补搜 DLsite 正版链接（严格同名才写入 dlsiteUrl）；失败/未启用不影响标签抓取。
  if (typeof attachLink === 'function') {
    try { await attachLink(c); } catch (e) { console.error('单部抓取后补搜 DLsite 链接失败', c.id, e && e.message); }
  }

  // 之前在失败库里的作品抓取成功即移出（与批量重抓一致；只是清标记，不动文件）。
  const clearedFailed = !!c.inFailed;
  if (clearedFailed) {
    try { restoreFailed([c.id]); } catch (e) { console.error('单部抓取移出失败库失败', e.message); }
  }
  store.upsertComic(c);
  const out = publicComic(c, true);
  if (clearedFailed) out.clearedFailed = true;
  if (codeNote) out.codeNote = codeNote;
  if (renamedFolder) out.renamedFolder = true;
  if (renameNote) out.renameNote = renameNote;
  if (authNote) out.authNote = authNote;
  sendJson(res, 200, out);
  return true;
}

module.exports = function create() {
  const batchPlugin = batch();
  return {
    async handle(req, res, u, body) {
      if (await handleSingle(req, res, u, body, batchPlugin.attachDlsiteLink)) return true;
      return batchPlugin.handle(req, res, u, body);
    },
    batchStatus: batchPlugin.batchStatus
  };
};
