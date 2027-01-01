'use strict';

const { DUPLICATES_DIR, compareDuplicate, deleteDuplicates, duplicateStatus, findDuplicates, healDuplicates, listDuplicates, moveDuplicates, replaceKeeper, restoreDuplicates } = require('./domain');
const { createBundle, editBundle } = require('../../src/services/bundles-service');
const { displayTitleOf } = require('../../src/display-title');
const { editComicInfo, parseMetadataAny } = require('../../src/services/import-edit');
const { fetchOnline, isSiteName } = require('../../src/metadata');
const fs = require('fs');
const { sendJson } = require('../../src/util');
const store = require('../../src/store');

async function handle(req, res, u, body) {
  const p = u.pathname;
  const method = req.method.toUpperCase();
  if (!p.startsWith('/api/duplicates')) return null;


  /** 重复作品：扫描清单 + 已移入 duplicates/ 的文件夹。 */
  if (p === '/api/duplicates' && method === 'GET') {
    const found = findDuplicates(), stored = listDuplicates();
    return sendJson(res, 200, {
      pending: found.items, pendingCount: found.count,
      items: stored.items, count: stored.count, duplicatesDir: DUPLICATES_DIR
    });
  }

  /** 设置页状态计数：纯内存，不触发扫描（点击「检测并处理」才扫全盘）。 */
  if (p === '/api/duplicates/status' && method === 'GET') {
    return sendJson(res, 200, duplicateStatus());
  }

  /** 重复作品轻量清单：只读内存里的检视库记录，不扫描磁盘（供比对弹窗秒开）。 */
  if (p === '/api/duplicates/list' && method === 'GET') {
    return sendJson(res, 200, listDuplicates());
  }

  /** 单个重复件的并排比对：两个真实文件夹的体积/页数/封面事实。 */
  if (p === '/api/duplicates/compare' && method === 'GET') {
    const d = compareDuplicate(u.searchParams.get('id') || '');
    return d ? sendJson(res, 200, d) : sendJson(res, 404, { error: '未找到该重复件' });
  }

  /** 按禁漫号快捷抓取正确作品名：纯查询不写库，返回给比对弹窗填入表单供确认。 */
  if (p === '/api/duplicates/fetch' && method === 'POST') {
    const code = String(body.code || '').trim();
    const html = String(body.html || '');
    if (!code && !html) return sendJson(res, 400, { error: '请先填写禁漫号，或粘贴作品页 HTML' });
    let remote;
    try {
      // 粘贴的页面 HTML 完全离线解析，不受站点 403 / 反爬影响。
      remote = html
        ? parseMetadataAny(html, code)
        : await fetchOnline(code, store.settings, { strict: true, force: true, retry: true });
    } catch (e) {
      return sendJson(res, 400, { error: (html ? '解析粘贴的页面失败：' : '抓取失败：') + (e.message || '网络不可达或被网站拦截') });
    }
    if (!remote || !remote.title || isSiteName(remote.title)) return sendJson(res, 400, {
      error: remote && remote.title
        ? '只抓到了站点名（' + remote.title + '），说明该地址返回的不是作品详情页；请在设置里更换站点地址，或用「粘贴页面 HTML」'
        : (html ? '粘贴的内容里没找到作品名（可能是登录页 / 验证页），请复制作品详情页的源代码' : '未抓到作品名，请检查禁漫号或网络')
    });
    return sendJson(res, 200, {
      title: displayTitleOf(remote.title, remote.code || code, remote.authors) || remote.title, code: remote.code || code,
      tags: remote.tags || [], authors: remote.authors || [], characters: remote.characters || [], works: remote.works || [],
      description: remote.description || '', uploader: remote.uploader || '', publishDate: remote.publishDate || ''
    });
  }

  /** 编辑正主或移出件的信息，并把改动作用到磁盘文件夹名上。 */
  if (p === '/api/duplicates/edit' && method === 'POST') {
    const c = store.comic(String(body.id || ''));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    try {
      return sendJson(res, 200, editComicInfo(c, body));
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  /** 手动触发检视库自愈（修裂图、孤儿转正、清理失联）。 */
  if (p === '/api/duplicates/heal' && method === 'POST') {
    const r = await healDuplicates();
    if (r.repairedCovers || r.promoted || r.droppedLost) store.save();
    return sendJson(res, 200, r);
  }

  /** 确认重复：把重复件移入回收站并清除检视标记。 */
  if (p === '/api/duplicates/delete' && method === 'POST') {
    return sendJson(res, 200, await deleteDuplicates(body.ids));
  }

  /** 把勾选的重复文件夹移入检视库供比对。 */
  if (p === '/api/duplicates/move' && method === 'POST') {
    return sendJson(res, 200, await moveDuplicates(body.ids));
  }

  /** 误判纠正：把检视库里的作品移回原书库。 */
  if (p === '/api/duplicates/restore' && method === 'POST') {
    return sendJson(res, 200, await restoreDuplicates(body.ids));
  }

  /**
   * 检视库作品其实是「同一系列的不同分册」（判重忽视了名字里的分册号，把第一部/第二部当成同一部）：
   * 先把它转正（文件夹移回原书库、清掉重复标记），再与正主合成合集。不删任何文件。
   * 正主已在合集时，把这份追加为该合集的下一分册，这样第一部/第二部/第三部逐部处理都能归到同一合集。
   */
  if (p === '/api/duplicates/to-bundle' && method === 'POST') {
    try {
      const id = String(body.id || '');
      const c = store.comic(id);
      if (!c || !c.inDuplicates) return sendJson(res, 404, { error: '该作品不在检视库中' });
      const keeperId = String(c.duplicateOf || '');
      const keeper = store.comic(keeperId);
      if (!keeper || keeper.lost || !keeper.path || !fs.existsSync(keeper.path)) {
        return sendJson(res, 400, { error: '正主已失联或不存在，请先把这份「移回原书库」再处理' });
      }
      // 1) 转正：移回原书库 + 清除 inDuplicates/duplicateOf 等标记（内部异步搬运 + 落盘）
      const rr = await restoreDuplicates([id]);
      if (rr.failed && rr.failed.length) {
        return sendJson(res, 400, { error: '移回原书库失败：' + rr.failed[0].error });
      }
      const fresh = store.comic(id);
      if (!fresh || fresh.inDuplicates) throw new Error('作品转正失败，请重试');
      // 用户明确判定这两部是不同分册并做成合集：记为显式保留，不再作为重复件提示。
      fresh.dupExempt = true;
      keeper.dupExempt = true;
      fresh.dupChecked = true; // 隐形检测标记：制成合集即视为已检测
      keeper.dupChecked = true;
      delete fresh.duplicateHandled;
      delete keeper.duplicateHandled;
      store.save();
      // 2) 正主已在某个合集 → 把新分册追加进去；否则新建合集。
      const owner = keeper.inBundleId ? store.comic(keeper.inBundleId) : null;
      if (owner && owner.isBundle) {
        if ((owner.bundleIds || []).includes(id)) {
          return sendJson(res, 200, { bundle: owner, appended: false, restored: rr.restored });
        }
        editBundle(owner, { ids: [...(owner.bundleIds || []), id], title: owner.title });
        return sendJson(res, 200, { bundle: owner, appended: true, restored: rr.restored });
      }
      if (keeper.inBundleId) throw new Error('正主已在其他合集里，请先解散原合集');
      const title = String(body.title || '').trim() || keeper.title || fresh.title || '未命名';
      const r = createBundle({ ids: [keeperId, id], title });
      return sendJson(res, 200, { bundle: r.bundle, appended: false, restored: rr.restored });
    } catch (e) {
      return sendJson(res, 400, { error: e.message || '制作合集失败' });
    }
  }

  /** 反向替换：正主进回收站，检视库这份接管它在书库的位置（保留评分/书评/进度/书签）。 */
  if (p === '/api/duplicates/replace' && method === 'POST') {
    try {
      return sendJson(res, 200, await replaceKeeper(body.id || ''));
    } catch (e) {
      return sendJson(res, e.status || 400, { error: e.message || '替换失败' });
    }
  }

  /** 在项目根目录下打开 duplicates/ 文件夹（仅桌面客户端可用）。 */
  if (p === '/api/duplicates/open' && method === 'POST') {
    try {
      const el = require('electron');
      if (!el.shell) return sendJson(res, 400, { error: '仅桌面客户端可打开文件夹' });
      fs.mkdirSync(DUPLICATES_DIR, { recursive: true });
      await el.shell.openPath(DUPLICATES_DIR);
      return sendJson(res, 200, { ok: true, path: DUPLICATES_DIR });
    } catch (e) {
      return sendJson(res, 400, { error: '打开文件夹失败：' + (e.message || '') });
    }
  }
  return false;
}

module.exports = function create() { return { handle }; };

