/* IceDay 后端 · services/import-edit.js
 * 作品写入侧：抓取结果落库、压缩包/剪贴板导入、手动编辑作品信息、文件夹名清洗。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const store = require('../store');
const { collectPages, parseFolderName } = require('../scanner');
const { comicFromEntry, applyMetadata, fetchOnline, parse18ComicHtml, parseMetadataHtml, guessAlbumId } = require('../metadata');
const { nowISO, idFrom, isUnder } = require('../util');
const { sameWork } = require('../work-identity');
const { markFailed, restoreFailed, userFailReason } = require('../failed');
const archive = require('../archive');
const folderNaming = require('../folder-naming');
const { uniqueDest, moveFolderSync } = require('../fsmove');
const { isReservedAppPath } = require('../app-paths');
const { displayTitleOf } = require('../display-title');
const { titledFolderName, stripChapterDisplayMarker } = require('../comic-rename');
const { publicComic } = require('./read-models');
const { fileUrl } = require('./file-url');

/**
 * 抓取结果落库：先合并字段，再立刻按「无效标签库」清理这一部作品。
 * 所有抓取入口（批量重抓、单部抓取、压缩包导入、HTML/剪贴板导入）都走这里，
 * 保证抓回来的无效标签当场删掉；全局 ignoredTags 会在后续每次写回时继续拦截。
 */
function applyFetched(comic, meta, source, options = { replaceLists: true }) {
  applyMetadata(comic, meta, source, options);
  const removed = store.stripIgnoredFrom(comic);
  // 批量插件通过 onIgnored 自己记数；主程序里不再保留批量抓取状态。
  if (removed && typeof options.onIgnored === 'function') options.onIgnored(removed);
  return comic;
}

/**
 * 抓取结果里的站点编号能否采纳（写回编号的唯一守卫）：
 * 目标编号已被书库另一部在册作品占用时拒绝改写，防止分集/合集页把编号覆盖成别人的号，
 * 导致两条记录撞号、作品名一起被改坏。单部抓取、批量重抓、压缩包导入写回前统一调用。
 */
function canAdoptFetchedCode(comic, remote) {
  const next = String((remote && remote.code) || '').trim();
  if (!next) return true;
  const cur = String((comic && comic.code) || '').trim();
  if (next === cur) return true;
  const selfId = comic && comic.id;
  return !(store.data.comics || []).some(x => x && x.id !== selfId && !x.lost && String(x.code || '').trim() === next);
}

/**
 * 用户明确选择：压缩包解压完成并入库后，原包直接删除（不进回收站、不提示去向）。
 * 抓取成功与否不影响删除——只要禁漫号还在，失败件也能在失败库重抓补名。
 * 只有未解压、无禁漫号、重复跳过或解压失败时才保留原包，避免误删用户下载。
 * 删除失败不阻断入库，只记在结果里供诊断。
 */
function deleteImportedArchive(a) {
  if (!a || !a.path) return false;
  try {
    fs.unlinkSync(a.path);
    return true;
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('删除原压缩包失败', a.name || a.path, e.message);
    return false;
  }
}

/**
 * 把单个压缩包解压 → 按禁漫号抓取 → 重命名文件夹 → 入库 → 删除原包。
 * 全自动执行（用户已确认）：抓到就用作品名做文件夹名并写回元数据；抓不到就解压后
 * 归入失败库/待抓取列表，文件夹保留可检索的禁漫号，重抓成功时再改名。
 * 返回 { ok, status, title, folder, reason, archiveDeleted }，不抛异常。
 */
async function importArchive(a, root, settings, skipDuplicates, opts = {}) {
  const result = { name: a.name, code: a.code, ok: false, status: '', title: '', folder: '', reason: '', archiveDeleted: false };
  let imported = false;
  if (!a.code) {
    result.status = 'nocode';
    result.reason = '压缩包名里没有禁漫号，跳过抓取';
    return result;
  }
  // 已入库（同一 code 且目录仍在书库内）或磁盘上已有同禁漫号文件夹（旧版解压未入库残留）：不重复解压，直接删掉这个重复压缩包。
  const dup = store.comics.find(c => !c.lost && c.code === a.code && isUnder(c.path || '', root));
  const existing = dup ? null : require('../archive-existing').findExistingCodeFolder(root, a.code);
  if (dup || existing) {
    result.status = 'duplicate';
    result.reason = dup ? '书库中已有同禁漫号作品，已删除重复压缩包' : '书库目录里已有同禁漫号文件夹，已删除重复压缩包';
    result.folder = dup ? dup.path : existing;
    result.archiveDeleted = deleteImportedArchive(a);
    return result;
  }

  // 解压先落到系统临时目录，杜绝压缩包内 ../ 路径穿越直接写进书库。
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-unzip-'));
  try {
    await archive.extractArchive(a.path, tmp);
    const comicRoot = archive.findComicFolder(tmp);
    if (!comicRoot) throw new Error('压缩包里没有找到漫画图片');

    // 抓取元数据：失败不阻断，走「解压 + 归入失败库」分支。
    let remote = null, fetchErr = '';
    if (opts.onlineDisabled || opts.onlineNotEnabled) {
      fetchErr = opts.skipReason || (opts.onlineNotEnabled ? '未开启「默认启用在线元数据」，跳过自动抓取' : '本次导入已熔断联网，跳过抓取');
    } else {
      try {
        remote = await fetchOnline(a.code, settings, { strict: true, force: true, onBlocked: opts.onBlocked, batch: true });
        if (!remote) throw new Error('未解析到作品信息');
      } catch (e) {
        fetchErr = e.message || '抓取失败';
        // 站点级失败也算失控：一次性熔断，后续压缩包与作品都不再联网。
        if (opts.onBlocked && /403|429|验证|Cloudflare|超时|不可达|网络/.test(fetchErr)) {
          opts.onBlocked('archive:' + fetchErr.slice(0, 60));
        }
      }
    }

    // 目标文件夹名：抓到用「完整原标题_禁漫号」（整个原标题原样保留，降噪只用于界面显示名）；
    // 抓不到沿用压缩包名。标题与代码都按站点最终结果清洗（站点可能把旧编号跳到新编号）。
    const siteCode = (remote && remote.code) || a.code;
    const chapterMarker = remote ? String(remote.chapterMarker || '').trim() : '';
    const originalTitle = remote && remote.title
      ? folderNaming.originalTitleOf(remote.chapterBaseTitle || stripChapterDisplayMarker(remote.title, chapterMarker))
      : '';
    const fetchedDisplayTitle = remote && remote.title
      ? (chapterMarker ? String(remote.title).replace(/\s+/g, ' ').trim() : displayTitleOf(remote.title, siteCode, remote.authors, { strict: true }))
      : '';
    const folderName = originalTitle
      ? titledFolderName(originalTitle, siteCode, chapterMarker)
      : archive.safeFolderName(path.basename(a.name).replace(archive.ARCHIVE_RE, '')) || a.name.replace(archive.ARCHIVE_RE, '');
    const dest = uniqueDest(path.join(a.dir, folderName));
    moveFolderSync(comicRoot, dest);
    result.folder = dest;

    // 用解压后的真实文件夹构造入库记录（章节、页数、封面都来自磁盘事实）。
    const { pages, chapters } = collectPages(dest);
    if (!pages.length) throw new Error('解压后没有可读取的图片');
    const entry = {
      id: idFrom(dest.toLowerCase()), path: dest, folderName: path.basename(dest),
      title: folderName, code: a.code, bracketTags: [],
      cover: pages[0], pageCount: pages.length, pages, chapters
    };
    let comic;
    const lost = store.comics.find(c => c.lost && (c.id === entry.id || sameWork(entry, c)));
    if (lost) {
      comic = lost;
      delete lost.lost; delete lost.recycledPath; delete lost.recycledAt;
    } else {
      const existing = store.comics.find(c => !c.lost && (c.id === entry.id || sameWork(entry, c)));
      if (existing && skipDuplicates) {
        result.status = 'duplicate';
        result.reason = '书库中已有同名作品，跳过';
        return result;
      }
      comic = comicFromEntry(entry);
    }
    if (remote) {
      // 站点把编号指到书库里已有作品占用中的号：保留压缩包解析出的原号，避免撞号覆盖。
      if (!canAdoptFetchedCode(comic, remote)) {
        remote = { ...remote, code: a.code };
        delete remote.redirectedFrom;
      }
      const initialTitle = comic.title;
      applyFetched(comic, remote, 'online', { replaceLists: true });
      // 严格命名：只有解析出可信作品名才写回显示标题；拿不准就保留解压时的原名（宁可少命名，不要错命名）。
      comic.title = fetchedDisplayTitle || initialTitle || folderName;
      if (remote.publishDate) comic.publishDate = remote.publishDate;
      if (remote.code) comic.code = remote.code;
      comic.metaFetchedAt = nowISO(); comic.dupChecked = true; comic.failChecked = true;
      result.title = comic.title;
    }
    comic.path = dest; comic.folderPath = dest; comic.folderName = path.basename(dest);
    comic.folderRoot = root; comic.cover = pages[0]; comic.pageCount = pages.length; comic.chapters = chapters;
    comic.archiveImported = true; // 标记来自压缩包（扫描跳过重复；改名已在抓取后统一执行）
    store.upsertComic(comic, { deferred: !!opts.deferred });
    imported = true; // 已解压且已入库，原包可以安全删除

    if (remote) {
      result.ok = true; result.status = 'ok';
    } else {
      // 抓不到：解压完成、作品已入库，一律归入失败库。
      // 失败原因统一走用户短句（网络类→网络错误，其余→未抓取到作品，可能需要登录）。
      const reason = userFailReason(fetchErr || '按禁漫号抓取失败，已先解压');
      markFailed([comic.id], reason, { deferred: !!opts.deferred });
      result.status = 'failed';
      result.reason = reason;
    }
    return result;
  } catch (e) {
    result.status = 'error';
    result.reason = e.message || '解压失败';
    return result;
  } finally {
    // 无论抓取成功、失败还是临时失败，只要作品已经从压缩包解压并入库，原包一律删除。
    // 放在 finally 里：即使后续 markFailed 出错，也不会因为异常把已入库的原包留下来。
    if (imported && !opts.deferred) result.archiveDeleted = deleteImportedArchive(a);
    // 批量导入：先保留原包，等整批 save() 成功后再删，避免写盘失败时「数据没落盘、原包也没了」。
    if (imported && opts.deferred) result.archiveToDelete = a.path;
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  }
}

/** 禁漫天堂页面用专用选择器，其他页面走通用解析。 */
function parseMetadataAny(html, code) {
  return /album_photo_cover|data-type\s*=\s*["'](?:tags?|author|actor|works?)["']|id=["'](?:book-name|intro-block)["']/i.test(html || '')
    ? parse18ComicHtml(html, code) : parseMetadataHtml(html, code);
}

/* ---------------- 剪贴板导入：不依赖联网的可靠抓取通道 ---------------- */
/**
 * 直接读系统剪贴板。后端服务跑在 Electron 主进程里（desktop/main.js 直接 require server.js），
 * 所以用主进程的 clipboard 读，不需要渲染进程权限、不需要 IPC、也不弹授权框。
 * 纯 Node（命令行/测试）读不到时返回空，由前端把 HTML 放进请求体传进来。
 */
function readClipboardHtml() {
  try {
    if (!process.versions.electron) return '';
    const { clipboard } = require('electron');
    const rich = clipboard.readHTML ? String(clipboard.readHTML() || '') : '';
    if (rich && rich.length > 200) return rich;
    const txt = clipboard.readText ? String(clipboard.readText() || '') : '';
    if (txt && /<html|<div|data-type=|album_photo_cover|<a\b/i.test(txt)) return txt;
  } catch (_) { /* 非 Electron 或剪贴板不可用 */ }
  return '';
}

const CLIP_CHALLENGE_RE = /Just a moment|cf-challenge|challenge-platform|cf-browser-verification|Attention Required|403 Forbidden|Verifying you are human|正在验证|安全检查/i;

const normCode = s => String(s || '').trim().replace(/^JM/i, '').replace(/^0+/, '');

/** 给前端展示「这次到底抓到了什么」的字段摘要。 */
function clipMetaBrief(meta) {
  return {
    title: meta.title || '', albumId: meta.albumId || meta.code || '',
    tags: meta.tags || [], authors: meta.authors || [], characters: meta.characters || [], works: meta.works || [],
    description: String(meta.description || '').slice(0, 400),
    publishDate: meta.publishDate || '', uploader: meta.uploader || ''
  };
}

/**
 * 把剪贴板里的作品页 HTML 解析成元数据，自动认出是哪部作品并写回本地库。
 * 匹配顺序：指定作品（详情页）→ 禁漫号 → 标题精确匹配；全程做同号校验防串名。
 */
function importFromClipboard(body) {
  const html = String(body.html || readClipboardHtml() || '').trim();
  if (!html) return { ok: false, reason: 'empty', error: '剪贴板里没有页面内容：请先在浏览器打开作品详情页，按 Ctrl+A 后 Ctrl+C 复制整页，再切回软件按快捷键' };
  if (html.length < 300) return { ok: false, reason: 'too_short', error: '剪贴板内容太短，不像作品页面（请复制整页，而不是只选中一小段文字）' };
  if (CLIP_CHALLENGE_RE.test(html.slice(0, 6000))) {
    return { ok: false, reason: 'challenge', error: '剪贴板里是 Cloudflare 验证页，请在浏览器里等作品内容真正加载出来后再复制' };
  }

  const albumId = guessAlbumId(html);
  let meta;
  try { meta = parseMetadataAny(html, albumId); }
  catch (e) {
    // 剪贴板可能只是页面片段（没有封面 / 详情页结构标记），严格校验会误判。
    // 只要页面里带禁漫的 data-type 区块，就宽松解析一次；同号校验在下面照常做，不放水。
    try {
      meta = /data-type\s*=\s*["'](?:tags?|author|actor|works?)["']|album_photo_cover/i.test(html)
        ? parse18ComicHtml(html, albumId, { lenient: true }) : null;
    } catch (_) { meta = null; }
    if (!meta) return { ok: false, reason: 'parse', error: '解析页面失败：' + (e.message || '页面结构无法识别') };
  }
  if (!meta.title && !(meta.tags || []).length && !(meta.characters || []).length) {
    return { ok: false, reason: 'no_fields', error: '这个页面里没解析出作品信息（可能是列表页/登录页），请复制作品详情页本身', meta: clipMetaBrief(meta) };
  }

  let comic = null, matchedBy = '';
  const targetId = String(body.targetId || '');
  if (targetId) {
    const t = store.comic(targetId);
    if (!t) return { ok: false, reason: 'target_missing', error: '指定的作品不存在' };
    const tcode = normCode(t.code);
    if (albumId && tcode && tcode !== albumId) {
      return { ok: false, reason: 'mismatch', error: `页面是禁漫号 ${albumId} 的作品，但当前作品是 ${tcode}，为避免串名已停止导入。请复制与当前作品一致的页面`, albumId, targetCode: tcode, meta: clipMetaBrief(meta) };
    }
    comic = t; matchedBy = albumId ? '当前作品（同号已核对）' : '当前作品';
  }
  if (!comic && albumId) {
    const hits = store.comics.filter(c => !c.lost && !c.inDuplicates && normCode(c.code) === albumId);
    if (hits.length === 1) { comic = hits[0]; matchedBy = '禁漫号'; }
    else if (hits.length > 1) {
      return { ok: false, reason: 'ambiguous', error: `库里有 ${hits.length} 部作品的禁漫号都是 ${albumId}，请打开对应作品的详情页再导入`, albumId, meta: clipMetaBrief(meta) };
    }
  }
  if (!comic && meta.title) {
    const flat = s => String(s || '').replace(/\s+/g, '').toLowerCase();
    const hits = store.comics.filter(c => !c.lost && !c.inDuplicates && flat(c.title) === flat(meta.title));
    if (hits.length === 1) { comic = hits[0]; matchedBy = '标题'; }
  }
  if (!comic) {
    return { ok: false, reason: 'no_match', albumId, meta: clipMetaBrief(meta),
      error: `库里没有找到这部作品${albumId ? '（禁漫号 ' + albumId + '）' : ''}${meta.title ? '「' + meta.title + '」' : ''}。请先打开对应作品的详情页再导入，或确认复制的是该作品的页面` };
  }
  const ccode = normCode(comic.code);
  if (albumId && ccode && ccode !== albumId) {
    return { ok: false, reason: 'mismatch', error: `页面是禁漫号 ${albumId}，库里这部是 ${ccode}，为避免串名已停止导入`, albumId, targetCode: ccode, meta: clipMetaBrief(meta) };
  }

  // 之前被误判进失败库的，导入成功即移出（虚拟分类，文件从未移动）。
  const clearedFailed = !!comic.inFailed;
  if (clearedFailed) restoreFailed([comic.id]);
  applyFetched(comic, meta, 'html', { replaceLists: true });
  if (meta.publishDate) comic.publishDate = meta.publishDate;
  comic.metaFetchedAt = nowISO(); comic.dupChecked = true; comic.failChecked = true; // 抓取成功即视为已检测，批量抓取不再重复联网
  store.upsertComic(comic);
  store.save();

  return {
    ok: true, matchedBy, albumId, clearedFailed,
    comic: publicComic(comic, true), meta: clipMetaBrief(meta),
    counts: { tags: (meta.tags || []).length, authors: (meta.authors || []).length,
      characters: (meta.characters || []).length, works: (meta.works || []).length }
  };
}

/** 文件夹名安全清洗：去掉 Windows 非法字符、控制字符、首尾空格与点，防止路径穿越。 */
function sanitizeFolderName(s) {
  return String(s ?? '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 180).trim();
}

/**
 * 比对弹窗里「编辑作品信息」：把改动真正落到磁盘文件夹名上。
 *  - 只改同目录下的文件夹名，保留 comic.id（避免书签/duplicateOf 等引用断裂）；
 *  - 以 parseFolderName(新名) 的结果回填 title/code，保证刷新后解析一致，
 *    既不会被改回旧名，也不会因 id 变化被误判失联或重复新建；
 *  - 同步 originalPath 的 basename，让检视库还原/回收站还原仍用新名字。
 */
function editComicInfo(c, body) {
  if (!c || c.lost || c.recycledPath) throw new Error('该作品已失联或已在回收站，无法编辑');
  const oldPath = c.path;
  if (!oldPath || !fs.existsSync(oldPath) || !fs.statSync(oldPath).isDirectory()) throw new Error('该作品的文件夹不存在，无法重命名');
  if (isReservedAppPath(oldPath)) throw new Error('这是软件程序目录，不能修改');

  // 防呆：从比对弹窗发起时，只允许编辑本次比对的正主或移出件。
  const dup = body.dupId ? store.comic(String(body.dupId)) : null;
  if (dup && dup.inDuplicates && c.id !== dup.id && c.id !== dup.duplicateOf) {
    throw new Error('只能编辑本次比对的正主或移出件');
  }

  const folderName = sanitizeFolderName(body.folderName);
  if (!folderName) throw new Error('文件夹名不能为空');
  const parent = path.dirname(oldPath);
  const dest = path.join(parent, folderName);
  const renamed = path.resolve(dest).toLowerCase() !== path.resolve(oldPath).toLowerCase();
  if (renamed && fs.existsSync(dest)) throw new Error('目标文件夹名已存在，请换一个（同名会冲突）');

  // 抓取来的元数据（可选）：补齐标签/作者/简介等，但不覆盖用户确认的作品名。
  // 空数组一律不传，避免把用户已有的标签/作者清掉（replaceLists 会整体替换）。
  if (body.meta && typeof body.meta === 'object') {
    const meta = { description: String(body.meta.description || ''), uploader: String(body.meta.uploader || '') };
    for (const k of ['tags', 'authors', 'characters', 'works']) {
      if (Array.isArray(body.meta[k]) && body.meta[k].length) meta[k] = body.meta[k].map(String);
    }
    applyFetched(c, meta, 'online', { replaceLists: true });
    c.metaFetchedAt = nowISO(); c.dupChecked = true; c.failChecked = true;
    if (body.meta.publishDate) c.publishDate = String(body.meta.publishDate);
  }

  if (renamed) {
    try { fs.renameSync(oldPath, dest); }
    catch (e) { throw new Error('重命名文件夹失败：' + (e.message || '文件被占用或无权限')); }
    const { pages, chapters } = collectPages(dest);
    c.path = dest; c.folderPath = dest; c.folderName = folderName;
    if (pages.length) { c.cover = pages[0]; c.pageCount = pages.length; c.chapters = chapters; }
    if (c.originalPath) c.originalPath = path.join(path.dirname(c.originalPath), folderName);
  }

  // 以文件夹名为准：作品名/禁漫号与磁盘保持一致，刷新后不会被解析结果覆盖。
  const parsed = parseFolderName(folderName);
  c.title = parsed.title || String(body.title || c.title || '').trim() || c.title;
  if (parsed.altTitle) c.altTitle = parsed.altTitle; else delete c.altTitle;
  c.code = parsed.code || String(body.code || c.code || '').trim();
  c.metaSource = 'manual'; c.metaUpdatedAt = nowISO();
  store.save();
  return { comic: publicComic(c), renamed, folderName, title: c.title, code: c.code };
}

module.exports = {
  applyFetched, canAdoptFetchedCode, deleteImportedArchive, importArchive, parseMetadataAny, readClipboardHtml, CLIP_CHALLENGE_RE, normCode, clipMetaBrief, importFromClipboard, sanitizeFolderName, editComicInfo
};
