'use strict';
/** 多话/单话章节编号识别、章节列表解析与章节阅读页探测。 */
const { uniq } = require('../util');
const { netState, isChallengePage, isAlbumMissingPage, requestHtml, browserHasLogin, browserHtml } = require('./http');
const { stripTags, cleanTitle, isSiteName, cleanList, allInner, pickTitle, siteRawTitleOf, albumIdOf, photoIdOf, metaContent } = require('./html-util');
const { parse18ComicHtml } = require('./parse');

function chapterTitleInfo(label, sort, order) {
  const t = String(label || '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  const s = String(sort || '').trim();
  let no = '', base = '', m;
  if ((m = t.match(/^第\s*(\d+)\s*[話话章回卷]\s*(?:(\d+(?:\s*[-~～]\s*\d+)?)\s*)?[-–—]\s*(.+)$/))) {
    no = m[1]; base = m[3];
  } else if ((m = t.match(/^(\d+)(?:\s*[-~～]\s*\d+)?\s+[-–—]\s*(.+)$/))) {
    no = m[1]; base = m[2];
  } else {
    return null;
  }
  if (/^\d+$/.test(s) && s !== '0') no = s;
  else if (!no && /^\d+$/.test(String(order || '')) && String(order) !== '0') no = String(order);
  no = String(no).replace(/^0+(?=\d)/, '');
  if (!no) return null;
  const marker = `第${no}話`;
  base = String(base || '').replace(/\s+/g, ' ').trim();
  // 「ヒプノステイ 第1話」这种原标题自带同话序尾缀的，别在显示成「…第1話（第1話）」。
  const escMarker = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  base = base.replace(new RegExp('\\s+' + escMarker + '$'), '').trim();
  return { no, marker, base };
}

/**
 * 独立分集名的旧式标题主体：保留站点自己的分集名（如「第2話 Part 2」），
 * 只有名字没有「第X話」（如「后篇」）时按话序补「第N話 」前缀，便于合集内按话序排列。
 */
function chapterFullName(label, sort, order) {
  const t = String(label || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (/^第\s*\d+\s*[話话章回卷]/.test(t)) return t;
  const s = String(sort || '').trim();
  const n = /^\d+$/.test(s) && s !== '0' ? s : (/^\d+$/.test(String(order || '')) ? String(order) : '');
  return n ? `第${n}話 ${t}` : t;
}

/**
 * 分集显示标题：有专属编号形式（第N話 + 无独立分集名）统一为「原标题（第N話）」；
 * 带独立分集名的维持「分集名 - 合集名」旧格式。albumTitle 只在拿不到原标题时兜底。
 */
function chapterDisplayTitle(label, sort, order, albumTitle) {
  const album = cleanTitle(albumTitle) || '';
  const info = chapterTitleInfo(label, sort, order);
  if (info) {
    const base = info.base || album;
    return base ? `${base}（${info.marker}）` : info.marker;
  }
  const full = chapterFullName(label, sort, order);
  if (full && album && full !== album) return `${full} - ${album}`;
  return full || album;
}

/** 从章节名里取话序数字（「第2話 Part 2」→ "2"，「1 - 原标题」→ "1"）；取不到返回 ''. */
function chapterSortOf(label) {
  const t = String(label || '');
  const m = t.match(/第\s*(\d+)\s*[話话章回卷]/) || t.match(/^(\d+)(?:\s*[-~～]\s*\d+)?\s+[-–—]\s*/);
  return m ? m[1] : '';
}

/**
 * 合集页的章节列表：`<a href="/photo/<id>" data-album="<id>"><li><h3 class="h2_series">第N話 名称</h3>`。
 * 这是分集名最权威的来源：章节页的 `<title>` 在部分合集里所有分话都复用首话名（站点自身的坑），
 * 但合集页章节列表与章节页 h1 都写着每一话自己的「第X話 分集名」。
 */
function parseChapterList(html) {
  const out = [];
  if (!html || typeof html !== 'string') return out;
  const seen = new Set();
  const re = /<a\b[^>]*href=["'][^"']*\/photo\/(\d+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const id = m[1], inner = m[2];
    const h3 = inner.match(/<h3[^>]*class=["'][^"']*\bh2_series\b[^"']*["'][^>]*>([\s\S]*?)<\/h3>/i)
      || inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    if (!h3) continue;
    const name = cleanTitle(stripTags(h3[1]));
    if (!name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name });
  }
  return out;
}

/**
 * 解析分集页（/photo/<id>）。
 * 禁漫的合集（album）页只显示合集名；分集自己的正确名字只在章节页
 * `h1 = 合集名 | 第X話 分集名` 与合集页章节列表里出现。页面脚本里的
 * `var series_id = 合集号;` 与 `var sort = 第几话;` 给出归属与话序。
 * 独立单本的 series_id 为 0；合集首话的禁漫号会等于合集号本身
 * （1439022 既是合集号又是第 1 话章节号，series_id = 1439022），
 * 所以 series_id 非 0 就按分集处理，不能因「等于自身」判成单本。
 * 页面 og:url/canonical 指向别的章节号（站点把请求导走了）返回 null。
 */
function parsePhotoChapterHtml(html, wantId) {
  if (!html || typeof html !== 'string') return null;
  const pid = photoIdOf(html);
  if (pid && wantId && String(pid) !== String(wantId)) return null;
  const seriesId = (html.match(/var\s+series_id\s*=\s*(\d+)\s*;/) || [])[1] || '';
  if (!seriesId || seriesId === '0') return null;
  const sort = (html.match(/var\s+sort\s*=\s*(\d+)\s*;/) || [])[1] || '';
  let title = '';
  const tm = html.match(/<title[^>]*>([\s\S]*?)\|[\s\S]*?<\/title>/i);
  if (tm) title = cleanTitle(stripTags(tm[1]));
  if (!title || isSiteName(title)) title = pickTitle(html);
  // 章节页 h1：`合集名 | 第2話 Part 2`。比 <title> 可靠（<title> 可能沿用首话名）。
  let chapterLabel = '', albumPart = '';
  for (const h of allInner(html, 'h1')) {
    const text = stripTags(h).replace(/\s+/g, ' ').trim();
    const cut = text.lastIndexOf('|');
    if (cut < 0) continue;
    const right = text.slice(cut + 1).trim();
    if (/^第\s*\d+\s*[話话章回卷]/.test(right)) {
      chapterLabel = right;
      albumPart = text.slice(0, cut).trim();
      break;
    }
  }
  const kw = metaContent(html, 'keywords');
  const tags = cleanList(kw ? kw.split(/[,，、\s]+/) : [], 30, 40);
  return {
    isChapter: true,
    code: String(wantId || pid || ''),
    title,
    siteRawTitle: siteRawTitleOf(html),
    tags,
    albumId: seriesId,
    chapterSort: sort,
    photoId: pid || String(wantId || ''),
    chapterLabel,
    albumPart
  };
}

/**
 * 用已拿到的合集页（canonical 刚好是目标合集时）解析合集字段与章节列表；
 * 拿不到/不对就重取合集页。
 */
async function chapterAlbumMeta(base, seriesId, albumHtml) {
  let html = albumHtml || '';
  const canon = html ? albumIdOf(html) : '';
  const usable = html && !isAlbumMissingPage(html) && !isChallengePage(html)
    && (!canon || String(canon) === String(seriesId));
  if (!usable) {
    try { html = await requestHtml(base + '/album/' + seriesId, base); } catch (_) { html = ''; }
  }
  if (!html || isAlbumMissingPage(html) || isChallengePage(html)) return { meta: null, chapters: [] };
  const chapters = parseChapterList(html);
  try { return { meta: parse18ComicHtml(html, seriesId), chapters }; }
  catch (_) { return { meta: null, chapters }; }
}

/**
 * 判断某禁漫号是不是合集下的分集：请求 /photo/<id>。
 * 返回：分集元数据对象（含父合集补全的作者/人物/原作/简介/标签并集）；
 *       `{ unavailable: true }` 表示章节页打不开（可能需要登录或站点不可达）；
 *       null 表示页面明确不是分集（单本、站点导去别的章节号）。
 */
async function probeChapterPhoto(rawId, base, albumHtml) {
  const wantId = String(rawId || '').trim();
  if (!wantId || !/^\d+$/.test(wantId)) return null;
  const photoUrl = base + '/photo/' + wantId;
  let html = '';
  try { html = await requestHtml(photoUrl, base); } catch (e) {
    if (!(e.soft || e.status === 404)) throw e;
    html = '';
  }
  if (!html || isAlbumMissingPage(html)) {
    // 匿名直连常被登录墙挡住：扩展已回报登录态才走浏览器扩展，避免没登录时白等。
    if (netState.browserEnabled && await browserHasLogin(base)) {
      try {
        const viaBrowser = await browserHtml(photoUrl);
        if (viaBrowser && !isAlbumMissingPage(viaBrowser)) html = viaBrowser;
      } catch (_) { /* 浏览器扩展也没拿到就继续按打不开处理 */ }
    }
  }
  if (!html || isAlbumMissingPage(html)) return { unavailable: true };
  const chapter = parsePhotoChapterHtml(html, wantId);
  if (!chapter) return null;
  const { meta: album, chapters } = await chapterAlbumMeta(base, chapter.albumId, albumHtml);
  const listedIdx = chapters.findIndex(c => c.id === String(chapter.photoId));
  const listed = (listedIdx >= 0 ? chapters[listedIdx].name : '') || '';
  const label = listed || chapter.chapterLabel || '';
  if (label) chapter.chapterLabel = label;
  const sortNo = chapter.chapterSort || chapterSortOf(label) || (listedIdx >= 0 ? String(listedIdx + 1) : '');
  if (!chapter.chapterSort && sortNo) chapter.chapterSort = sortNo;
  const chOrder = listedIdx >= 0 ? listedIdx + 1 : 0;
  const chInfo = chapterTitleInfo(label, sortNo, chOrder);
  if (album) {
    // 标题：只有话序没有独立分集名 → 原标题（第N話）；独立分集名保持 分集名 - 合集名。
    // <title> 在合集里可能所有分话都是首话名，所以分集名只认章节列表 / h1，且不改写名字。
    const baseTitle = cleanTitle(album.title) || cleanTitle(chapter.albumPart) || '';
    chapter.title = chapterDisplayTitle(label, sortNo, chOrder, baseTitle) || chapter.title;
    if (chInfo) {
      chapter.chapterMarker = chInfo.marker;
      chapter.chapterBaseTitle = chInfo.base || baseTitle;
    }
    chapter.tags = uniq([...(chapter.tags || []), ...(album.tags || [])]);
    chapter.authors = album.authors || [];
    chapter.characters = album.characters || [];
    chapter.works = album.works || [];
    chapter.description = album.description || '';
    chapter.uploader = album.uploader || '';
    chapter.publishDate = album.publishDate || '';
    chapter.albumTitle = baseTitle || album.title || '';
  } else if (label) {
    const baseTitle = cleanTitle(chapter.albumPart) || '';
    chapter.title = chapterDisplayTitle(label, sortNo, chOrder, baseTitle) || chapter.title;
    if (chInfo) {
      chapter.chapterMarker = chInfo.marker;
      chapter.chapterBaseTitle = chInfo.base || baseTitle;
    }
    if (baseTitle) chapter.albumTitle = baseTitle;
  }
  return chapter;
}

/**
 * 从「用户在浏览器里全选复制」的页面片段里猜禁漫号。
 * 这类剪贴板 HTML 是渲染后的 DOM（head 里的 canonical/og:url 通常选不中），
 * 但作品自己的编号会在封面链接、表单 action、脚本变量里反复出现，
 * 而侧栏推荐位的其他编号往往只出现一两次 —— 所以按出现频次取最高者。
 * 用于「复制页面 → 软件自动认出是哪部作品」，不用于在线抓取的串名校验。
 */
function chapterMetaFromAlbumPage(html, wantId, raw, chs) {
  let album = null;
  try { album = parse18ComicHtml(html, raw); } catch (_) { album = null; }
  if (!album) return null;
  const idx = chs.findIndex(c => String(c.id) === String(wantId));
  const label = (idx >= 0 ? chs[idx].name : '') || '';
  const chOrder = idx >= 0 ? idx + 1 : 0;
  const sortNo = chapterSortOf(label) || (idx >= 0 ? String(idx + 1) : '');
  const chInfo = chapterTitleInfo(label, sortNo, chOrder);
  const baseTitle = album.title || '';
  const chapterTitle = chapterDisplayTitle(label, sortNo, chOrder, baseTitle) || baseTitle;
  return {
    isChapter: true,
    code: String(wantId),
    title: chapterTitle,
    siteRawTitle: siteRawTitleOf(html),
    tags: album.tags || [],
    authors: album.authors || [],
    characters: album.characters || [],
    works: album.works || [],
    description: album.description || '',
    uploader: album.uploader || '',
    publishDate: album.publishDate || '',
    albumId: String(album.albumId || wantId),
    chapterSort: sortNo,
    chapterMarker: chInfo ? chInfo.marker : '',
    chapterBaseTitle: chInfo ? (chInfo.base || baseTitle) : '',
    albumTitle: album.title || '',
    chapterLabel: label,
    photoId: String(wantId)
  };
}


module.exports = {
  chapterTitleInfo, chapterFullName, chapterDisplayTitle, chapterSortOf,
  parseChapterList, parsePhotoChapterHtml, chapterAlbumMeta, probeChapterPhoto,
  chapterMetaFromAlbumPage
};
