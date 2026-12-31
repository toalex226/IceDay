'use strict';

const { uniq, nowISO } = require('./util');
const { pickTitleFromName, pickTitlesFromName, parseFolderName, titleWorkNames, repairTitle, stripLeadingIndexNumber, hasResidualBrackets } = require('./scanner');
const { fillAuthorsFromTitle, normalizeAuthorTagsForTitle, normalizeAuthorTags, leadingAuthorNames } = require('./author-tags');
const { isCanceled, onCancel, cancelError } = require('./cancel');

// Electron 下用 Chromium 网络栈（自动带系统代理与会话 Cookie），普通 Node 回退内置 fetch。
// 站点被 Cloudflare 这类反爬挡在门口（403 / 验证页）时，再借用户已通过验证的浏览器抓一次。
let electronFetch = null;
try {
  if (process.versions.electron) {
    const { net } = require('electron');
    if (net && typeof net.fetch === 'function') electronFetch = net.fetch.bind(net);
  }
} catch (_) { /* 非 Electron 环境 */ }
const doFetch = electronFetch || global.fetch;

/** 两次站点请求之间至少间隔 300ms；超时 6 秒、网络错误只重试一次，失败时能快速给出结论。 */
const REQUEST_GAP_MS = 300;
const REQUEST_TIMEOUT_MS = 6000;
const MAX_ATTEMPTS = 2;
let lastRequestAt = 0;
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
async function pace() {
  const wait = REQUEST_GAP_MS - (Date.now() - lastRequestAt);
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

/**
 * Metadata adapters are intentionally pluggable.
 *  - local  : derive from the folder name only (default, always safe/offline)
 *  - html   : parse a supplied HTML page and extract plain-text fields
 *  - online : opt-in experimental fetch, disabled unless explicitly enabled
 * Only neutral textual fields (title / tags / authors / description) are read.
 */

function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, ' ').trim();
}

function stripTags(s) { return decodeEntities(String(s || '').replace(/<[^>]*>/g, ' ')); }
function stripTagsKeepLines(s) {
  return decodeEntities(String(s || '').replace(/<br\s*\/?\s*>/gi, '\n').replace(/<\/p\s*>/gi, '\n').replace(/<[^>]*>/g, ' '))
    .split('\n').map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}
/** 简介里常混入「上傳者：xxx」单独一行，用户不要这一项，写入前一律剥掉。 */
function cleanDescription(s) {
  return String(s || '').split('\n').map(x => x.replace(/\s+/g, ' ').trim())
    .filter(x => x && !/^\s*(上傳者|上传者|uploader)\s*[:：]?/i.test(x))
    .join('\n').trim();
}

/** 提取指定标签内第一处元素的内部 HTML，能正确匹配同名嵌套标签。 */
function elementInner(html, tag, attrPattern) {
  const openRe = new RegExp('<' + tag + '\\b[^>]*' + attrPattern + '[^>]*>', 'i');
  const m = openRe.exec(html);
  if (!m) return '';
  const start = m.index + m[0].length;
  const tagRe = new RegExp('<(/?)' + tag + '\\b[^>]*>', 'gi');
  tagRe.lastIndex = start;
  let depth = 1, x;
  while ((x = tagRe.exec(html)) !== null) {
    if (x[1]) depth--; else depth++;
    if (depth === 0) return html.slice(start, x.index);
  }
  return '';
}

/**
 * 禁漫天堂详情页用 data-type 区分人物 / 作者 / 分类标签。
 * types 收数组：不同镜像用 tags / tag / genre 等写法，都要认。
 */
function dataTypeTexts(html, types) {
  const want = new Set((Array.isArray(types) ? types : [types]).map(s => String(s).toLowerCase()));
  const out = [];
  const spanRe = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;
  let m;
  while ((m = spanRe.exec(html)) !== null) {
    const tm = m[1].match(/\bdata-type\s*=\s*["']([^"']+)["']/i);
    if (!tm || !want.has(tm[1].toLowerCase())) continue;
    const linkRe = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
    let a, got = 0;
    while ((a = linkRe.exec(m[2])) !== null) {
      const text = stripTags(a[1]);
      if (text) { out.push(text); got++; }
    }
    // 有的镜像把标签文本直接写在 span 里、不带 <a>
    if (!got) {
      const own = stripTags(m[2]);
      if (own) out.push(own);
    }
  }
  // 新版页面把 data-type 直接挂在 <a> 上（<a class="tag" data-type="author">名字</a>）。
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  while ((m = aRe.exec(html)) !== null) {
    const tm = m[1].match(/\bdata-type\s*=\s*["']([^"']+)["']/i);
    if (!tm || !want.has(tm[1].toLowerCase())) continue;
    const text = stripTags(m[2]);
    if (text) out.push(text);
  }
  return uniq(out);
}

/** 站点自身名称：标题里出现这些说明抓错地方了（导航栏 Logo 常是 h1）。 */
const SITE_NAME_RE = /^(?:禁漫天堂|禁漫|jmcomic\d*|18comic(?:\.(?:vip|club|me|cc|io|one|fun|art|top|site|xyz))*|18comicvip|紳士漫畫|绅士漫画|nhentai)$/i;
/** 页面导航 / 按钮之类的 UI 文案，不是作品名。 */
const UI_TEXT_RE = /^(?:登录|登入|註冊|注册|首页|首頁|主页|主頁|搜索|搜尋|目錄|目录|分類|分类|標籤|标签|排行|最新|更新|留言|評論|评论|收藏|喜欢|喜歡|下載|下载|返回|上一頁|下一頁|上一页|下一页|更多|全部|原创|原創)$/;

/** 归一化站点标题原文：去空白、去「- 禁漫天堂」这类站点前后缀；保留括号标签等完整原标题。 */
function normalizeSiteTitle(raw) {
  let t = decodeEntities(String(raw || '')).replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const SEP = '\\s*[-–—|｜·•_/]\\s*';
  const SITE = '(?:禁漫天堂|禁漫|jmcomic\\d*|18comic(?:\\.[a-z]+)*|18comicvip|紳士漫畫|绅士漫画|nhentai)';
  t = t.replace(new RegExp(SEP + SITE + '\\s*$', 'i'), '').trim();
  t = t.replace(new RegExp('^\\s*' + SITE + SEP, 'i'), '').trim();
  return t.replace(/\s+/g, ' ').trim();
}

/** 站点原始完整标题：只去站点名后缀与空白归一，不拆括号、不做作品名降噪。
 *  用于本地文件夹命名（用户要求「直接按抓取到的名字重命名」）：分集页优先取 h1 原文
 *  （如「[汉化组][作者]作品名 | 第2話 無修正版」），其次 og:title / <title>。 */
function siteRawTitleOf(html) {
  const cands = [];
  for (const h of allInner(html, 'h1')) cands.push(stripTags(h));
  cands.push(metaContent(html, 'og:title'));
  cands.push((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
  for (const raw of cands) {
    const t = normalizeSiteTitle(raw);
    if (t && !isSiteName(t) && !/^第\s*\d+\s*[話话章回卷]/.test(t) && t.length >= 4) return t;
  }
  return '';
}

/**
 * 展示用标题归一：站点标题若是「(标签) 作品名 (标签) 禁漫号」格式，
 * 按与文件夹名相同的规则取中间作品名（用于章节标题等展示字段）。
 * 抓取结果的完整原标题由 normalizeSiteTitle / pickTitle 保留，界面标题另经 applyMetadata 降噪。
 */
function cleanTitle(raw) {
  let t = normalizeSiteTitle(raw);
  if (!t) return '';
  const picked = pickTitleFromName(t, '');
  if (picked && picked !== t && /[\[\]【】()（）]/.test(t)) t = picked;
  return t;
}

/** 是否只是站点名 / UI 文案，不能当作作品名。 */
function isSiteName(text) {
  const t = String(text || '').replace(/[\s\-–—|｜·•_/]+/g, '');
  if (!t) return true;
  return SITE_NAME_RE.test(t) || UI_TEXT_RE.test(t);
}

/**
 * 清洗标签 / 作者 / 人物列表：去空白、去站点名与导航文案、丢纯符号或超长串、去重。
 * 抓错页面（首页、别人的作品页）时这些字段最先被污染，必须在入口统一过一遍。
 */
function cleanList(list, maxLen = 30, max = 40) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const t = decodeEntities(String(raw || '')).replace(/\s+/g, ' ').trim();
    if (!t || t.length > maxLen) continue;
    if (isSiteName(t)) continue;
    // 只含数字/纯符号（页码、分隔符）的丢弃；中日文汉字、假名、拉丁字母都算有效文字。
    if (!/[\u4e00-\u9fff\u3040-\u30ff\u3400-\u4dbfA-Za-z]/.test(t)) continue;
    if (out.includes(t)) continue;
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

/** 按文档顺序取出所有同名标签的内部 HTML（h1/h2 几乎不会嵌套，够用）。 */
function allInner(html, tag) {
  const out = [];
  const re = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)<\\/' + tag + '>', 'gi');
  let m;
  while ((m = re.exec(html)) !== null) out.push(m[1]);
  return out;
}

/**
 * 取作品名：优先禁漫专辑页的结构化标题，其次是所有 h1/h2，最后才是 og:title / <title>。
 * 每一档都过滤站点名（导航栏 Logo 是 h1 的站点很容易把「禁漫天堂」当标题）。
 * metaFirst=true 用于通用页面：og:title 比 h1 更贴近整页标题。
 */
function pickTitle(html, options = {}) {
  const cands = [];
  const metaCands = () => {
    cands.push(metaContent(html, 'og:title'));
    cands.push(metaContent(html, 'twitter:title'));
    cands.push(decodeEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || ''));
  };
  if (options.metaFirst) metaCands();
  // 1) 专辑页里的 itemprop="name" 是真正的作品名
  const ipm = html.match(/<h[12]\b[^>]*itemprop\s*=\s*["']name["'][^>]*>([\s\S]*?)<\/h[12]>/i);
  if (ipm) cands.push(stripTags(ipm[1]));
  // 2) 常见的作品名容器
  const boxPatterns = [
    'id=["\'](?:book-name|album-name|comic-name)["\']',
    'class=["\'][^"\']*\\b(?:book-name|album-name|comic-name|comic-title)\\b'
  ];
  for (const box of boxPatterns) {
    for (const tag of ['h1', 'h2', 'div', 'span']) {
      const inner = elementInner(html, tag, box);
      if (inner) cands.push(stripTags(inner));
    }
  }
  // 3) 所有 h1，再退到 h2
  for (const h of allInner(html, 'h1')) cands.push(stripTags(h));
  for (const h of allInner(html, 'h2')) cands.push(stripTags(h));
  // 4) 元信息与 <title>
  if (!options.metaFirst) metaCands();
  for (const c of cands) {
    // 保留完整原标题（含括号标签）：界面显示名在 applyMetadata/cleanFetchedTitle 里按作者段降噪，
    // 本地文件夹名按「完整原标题_禁漫号」命名，二者不能混成同一个清洗步骤。
    const t = normalizeSiteTitle(c);
    if (t && !isSiteName(t)) return t;
  }
  return '';
}

/** 业务性失败（作品下架/搜不到），不应冻结整站；与站点不可达区分开。 */
function softError(msg, status) {
  const err = new Error(msg);
  err.soft = true;
  err.status = status || 404;
  return err;
}

/** 站点级失败（403 / 超时 / 验证页）：整批应立即停，不该逐部判失败。 */
function siteError(msg, status) {
  const err = new Error(msg);
  err.siteFailure = true;
  err.status = status || 403;
  return err;
}

/** 页面自己声明的专辑 id：canonical / og:url 是最可靠的「我到底是哪一部」声明。 */
function albumIdOf(html) {
  const pats = [
    /<link[^>]+rel=["']canonical["'][^>]*href=["'][^"']*\/album\/(\d+)/i,
    /<link[^>]+href=["'][^"']*\/album\/(\d+)[^"']*["'][^>]*rel=["']canonical["']/i,
    /(?:property|name)=["']og:url["'][^>]*content=["'][^"']*\/album\/(\d+)/i,
    /content=["'][^"']*\/album\/(\d+)[^"']*["'][^>]*(?:property|name)=["']og:url["']/i
  ];
  for (const re of pats) { const m = html.match(re); if (m) return m[1]; }
  return '';
}

/** 页面自己声明的章节 id：canonical / og:url 里的 /photo/<id>。 */
function photoIdOf(html) {
  const pats = [
    /<link[^>]+rel=["']canonical["'][^>]*href=["'][^"']*\/photo\/(\d+)/i,
    /<link[^>]+href=["'][^"']*\/photo\/(\d+)[^"']*["'][^>]*rel=["']canonical["']/i,
    /(?:property|name)=["']og:url["'][^>]*content=["'][^"']*\/photo\/(\d+)/i,
    /content=["'][^"']*\/photo\/(\d+)[^"']*["'][^>]*(?:property|name)=["']og:url["']/i
  ];
  for (const re of pats) { const m = html.match(re); if (m) return m[1]; }
  return '';
}

/**
 * 分集命名（2026-12-25 收口，全程序唯一口径）：
 * 站点分集标签只有话序、没有独立分集名时，统一成「原标题（第N話）」，
 * 本地目录配合 folderNameOf 生成「原标题_第N話_禁漫号」：
 *  - 「1 - 原标题」「第1話 1 - 原标题」「第1話 - 原标题」「第1話 1-3 - 原标题」都算这一类；
 *  - 带独立分集名的（如「第2話 Part 2」「第5話 真步」）不进入此函数，保持原样；
 *  - 话序优先取显式 sort，其次取标签前缀里的数字；原标题末尾重复的同话序标记会去掉。
 * 返回 { no, marker, base }（marker 例：第1話）；不是上述形式返回 null。
 */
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
    if (browserEnabled && await browserHasLogin(base)) {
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
function guessAlbumId(html) {
  const direct = albumIdOf(html);
  if (direct) return direct;
  if (!html || typeof html !== 'string') return '';
  const counts = new Map();
  const bump = (id, n) => counts.set(id, (counts.get(id) || 0) + n);
  let m;
  const linkRe = /\/album\/(\d+)\b/g;
  while ((m = linkRe.exec(html)) !== null) bump(m[1], 1);
  // 页面自带的编号属性比链接更可信，加权。
  const attrRe = /(?:data-(?:album-)?id|data-aid|album_id|albumid|data-book-id)\s*=\s*["'](\d+)["']/gi;
  while ((m = attrRe.exec(html)) !== null) bump(m[1], 3);
  let best = '', bestN = 0;
  for (const [id, n] of counts) if (n > bestN) { best = id; bestN = n; }
  // 只有一个候选时即便出现一次也采信；多个候选则要求至少出现两次，避免推荐位串号。
  return bestN >= 2 || counts.size === 1 ? best : '';
}

/**
 * 详情页独有的结构标记（首页 / 列表页 / 404 页都没有）。
 * 故意不收 `data-type="tags"`：列表页的标签徽章也会带它，把它当证据等于没校验。
 */
const ALBUM_MARK_RE = /album_photo_cover|id=["'](?:book-name|album-name|intro-block)["']|data-type\s*=\s*["'](?:author|artist|actor)["']/i;

/**
 * 确认手里这页 HTML 就是 wantId 这一部的详情页。
 * 作品在站点失联时，详情页会 404、或 200 返回首页 / 错误页 / 推荐列表——
 * 那里面照样有 h1 和一堆别的作品名，不校验就会把别人的名字填进来。
 */
function assertAlbumPage(html, wantId) {
  const canonId = albumIdOf(html);
  const marked = ALBUM_MARK_RE.test(html);
  // 没有详情页结构时，只能靠 canonical 认身份：
  // canonical 指向别的编号 → 站点明确回的是另一部作品；连 canonical 都没有 → 不是作品页。
  if (!marked) {
    if (canonId && wantId && canonId !== wantId) {
      throw softError(`站点返回的是另一部作品（#${canonId}），禁漫号 ${wantId} 可能已下架或被替换，未填写作品名`);
    }
    if (!canonId) {
      // 连详情页结构都没有：多半是镜像站换了域名 / 路由失效，把任意路径都回成了首页。
      // 这不是「作品不存在」，必须按站点级失败处理，否则整库作品都会被误标成抓取失败。
      throw siteError(wantId
        ? `站点地址返回的不是作品页（镜像域名已更换、路由失效或被反爬页拦截）。请把设置里的站点地址改成浏览器能打开的那个（如 https://18comic.vip）`
        : '这个页面不是作品详情页，未找到作品名', 502);
    }
  }
  // 结构齐全但 canonical 是别的编号：18comic 会把旧编号跳到新编号（1167470 → 1167288），
  // 这是「改号」而不是抓错页。接受它，由调用方用 redirectedFrom 说明，并核对标题。
  return canonId || wantId || '';
}

/** 只解析禁漫天堂详情页的中性文本元数据，不读取图片。
 *  lenient=true：剪贴板可能只复制了页面片段（缺封面/结构标记），跳过页面身份校验，
 *  由调用方凭 guessAlbumId + 库内同号比对来保证不串名。 */
function parse18ComicHtml(html, code, options = {}) {
  const result = { title: '', siteRawTitle: '', tags: [], authors: [], characters: [], works: [], description: '', uploader: '', publishDate: '', code: code || '' };
  if (!html || typeof html !== 'string') return result;
  const head = html.slice(0, 4000);
  if (/<title[^>]*>\s*(?:Just a moment|Attention Required|403 Forbidden)/i.test(head) || /cf-chl-/i.test(head)) {
    throw siteError('网站触发了安全验证，软件直连拿不到作品页；请在「设置 → 自动抓取设置」里按说明安装浏览器扩展并在正常浏览器登录禁漫，或改用数据爬取复制导入');
  }
  const wantId = (String(code || '').trim().match(/^(?:JM)?(\d+)$/i) || [])[1] || '';
  result.albumId = options.lenient ? albumIdOf(html) : assertAlbumPage(html, wantId);
  if (!result.code && result.albumId) result.code = result.albumId;
  result.title = pickTitle(html);
  result.siteRawTitle = siteRawTitleOf(html);
  // 标签 / 作者 / 人物同样只在「确实是这一部」的页面上才取，并且统一清洗。
  result.tags = cleanList(dataTypeTexts(html, ['tags', 'tag', 'genre', 'genres', 'category', 'categories']), 30, 40);
  // data-type 之外再按「作者：」这类中文标签兜一遍，防止站点改版只保留标签文字、去掉 data-type。
  result.authors = cleanList([...dataTypeTexts(html, ['author', 'authors', 'artist', 'artists']),
    ...labelledLinks(html, ['作者', '作者名', '作者：'])], 40, 10);
  result.characters = cleanList([...dataTypeTexts(html, ['actor', 'actors', 'character', 'characters']),
    ...labelledLinks(html, ['登場人物', '登场人物', '人物'])], 40, 10);
  // 禁漫的「作品」是角色出处（data-type="works"），不是这部漫画自己的名字。
  result.works = cleanList([...dataTypeTexts(html, ['works', 'work']), ...labelledLinks(html, ['原作', '作品'])], 60, 20);
  // 标签里出现作品全名基本是把标题串进标签了，丢掉。
  if (result.title) {
    const flat = result.title.replace(/\s+/g, '');
    result.tags = result.tags.filter(x => x.replace(/\s+/g, '') !== flat);
  }
  const intro = elementInner(html, 'div', 'id=["\']intro-block["\']');
  const descAttr = 'class=["\'][^"\']*\\bp-t-5\\b[^"\']*["\']';
  const descHtml = elementInner(intro, 'div', descAttr) || elementInner(intro, 'p', descAttr) || elementInner(intro, 'section', descAttr);
  result.description = cleanDescription(stripTagsKeepLines(descHtml) || metaContent(html, 'description') || metaContent(html, 'og:description'));
  const dateRe = /<(?:span|div)\b[^>]*\bitemprop\s*=\s*["']datePublished["'][^>]*>/gi;
  let dm;
  while ((dm = dateRe.exec(html)) !== null) {
    const cm = dm[0].match(/\bcontent\s*=\s*["']([^"']+)["']/i);
    if (cm) { result.publishDate = cm[1].slice(0, 10); break; }
  }
  return result;
}

function metaContent(html, key) {
  const re = new RegExp('<meta[^>]+(?:name|property)=["\']' + key + '["\'][^>]*content=["\']([^"\']*)["\']', 'i');
  let m = html.match(re);
  if (!m) {
    const re2 = new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:name|property)=["\']' + key + '["\']', 'i');
    m = html.match(re2);
  }
  return m ? decodeEntities(m[1]) : '';
}

function linkTexts(html) {
  const out = [];
  const re = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const text = stripTags(m[1]);
    if (text && text.length <= 40) out.push(text);
  }
  return out;
}

/** 「作者：」这类中文标签后面紧跟的链接文本。
 *  18comic 的作者块是 `<span class="tag-label">作者:</span><a href=".../author/xx">名字</a>`，
 *  既没有 data-type 也不是 span 内嵌，光靠 dataTypeTexts 会整块漏掉——这就是
 *  「页面上明明有作者、抓下来 authors 是空」的原因。 */
function labelledLinks(html, labels, span = 600) {
  const out = [];
  for (const label of (Array.isArray(labels) ? labels : [labels])) {
    const re = new RegExp(label + '\\s*[:：]?', 'g');
    let m;
    while ((m = re.exec(html)) !== null) {
      const seg = html.slice(m.index + m[0].length, m.index + m[0].length + span);
      const stop = seg.search(/<\/(?:div|p|section|li|tr)\b/i);
      const part = stop >= 0 ? seg.slice(0, stop) : seg;
      const links = [...part.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)]
        .map(x => stripTags(x[1])).filter(Boolean);
      if (links.length) out.push(...links);
    }
  }
  return out;
}

/** Parse a page HTML into neutral textual metadata. Never reads or stores images. */
function parseMetadataHtml(html, code) {
  const result = { title: '', tags: [], authors: [], characters: [], works: [], description: '', uploader: '' };
  if (!html || typeof html !== 'string') return result;
  result.title = pickTitle(html, { metaFirst: true });
  result.description = cleanDescription(metaContent(html, 'description') || metaContent(html, 'og:description'));

  const kw = metaContent(html, 'keywords');
  if (kw) result.tags = cleanList(kw.split(/[,，、\s]+/), 30, 40);

  // Tag / author links are commonly marked with a "tag" class or a data attribute.
  const tagCandidates = [];
  const attrRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = attrRe.exec(html)) !== null) {
    const attrs = m[1], text = stripTags(m[2]);
    if (!text || text.length > 30) continue;
    if (/\b(?:class|href)=["'][^"']*(?:tag|category|genre)[^"']*["']/i.test(attrs)) tagCandidates.push(text);
    if (/\b(?:class|href)=["'][^"']*(?:author|artist)[^"']*["']/i.test(attrs)) result.authors.push(text);
  }
  result.tags = cleanList([...result.tags, ...tagCandidates], 30, 40);

  // Chinese-labelled text blocks used by many comic sites.
  const labelled = (label) => {
    const re = new RegExp(label + '\\s*[:：]?\\s*</?[^>]*>?\\s*([^<]{1,80})', 'g');
    const found = [];
    let x;
    while ((x = re.exec(html)) !== null) found.push(decodeEntities(x[1]));
    return found;
  };
  result.authors = cleanList([...result.authors, ...labelled('作者'), ...labelled('作者名'), ...labelledLinks(html, ['作者', '作者名'])], 40, 10);
  result.characters = cleanList([...labelled('登場人物'), ...labelledLinks(html, ['登場人物', '登场人物'])], 40, 10);
  result.works = cleanList([...dataTypeTexts(html, ['works', 'work']), ...labelled('作品'), ...labelled('原作'), ...labelledLinks(html, ['原作', '作品'])], 60, 20);
  if (result.title) {
    const flat = result.title.replace(/\s+/g, '');
    result.tags = result.tags.filter(x => x.replace(/\s+/g, '') !== flat);
  }
  result.uploader = labelled('上傳者')[0] || labelled('上传者')[0] || '';
  if (code) result.code = code;
  return result;
}

/** Build the base comic object for an entry scanned from disk. */
function comicFromEntry(entry) {
  return {
    id: entry.id,
    path: entry.path,
    folderName: entry.folderName,
    title: entry.title,
    altTitle: entry.altTitle || '',
    code: entry.code || '',
    // 标题头部的「[社团 (作者)]」是本地也能读到的可信作者；抓取成功后 applyMetadata 再合并站点作者。
    authors: expandAuthorReadingAliases(leadingAuthorNames(entry.folderName)),
    // 文件夹名里的括号常含作者、翻译组、版本等，不是作品标签；标签只来自详情页或手工编辑。
    tags: [],
    characters: [],
    // 角色出处（禁漫 data-type="works"），与作品名 title 分开保存；「作品名 (原作)」的括号先落这里。
    works: titleWorkNames(entry.folderName, entry.code),
    description: '',
    uploader: '',
    pageCount: entry.pageCount,
    cover: entry.cover,
    chapters: entry.chapters || [],
    folderPath: entry.path,
    addedAt: nowISO(),
    reviews: [],
    favorite: false,
    liked: false,
    views: 0,
    lastRead: null,
    progress: 0,
    metaSource: 'local'
  };
}

/**
 * 标签规范化钩子：抓取回写的值统一走别名解析 + 规范化 key 去重（扶他→扶她、NTR/ntr 合并），
 * 已合并的写法不会再被重新写回而分裂。延迟 require 避免与 store/api-shared 形成加载环。
 */
let storeForTags = null;
function canonicalTagList(field, list) {
  if (!Array.isArray(list)) return list;
  try {
    if (storeForTags === null) {
      const mod = require('./store');
      storeForTags = (mod && typeof mod.canonicalizeList === 'function') ? mod : false;
    }
    if (storeForTags) return storeForTags.canonicalizeList(field, list);
  } catch (_) { /* 单元测试/独立脚本没有 store 时保持原样 */ }
  return list;
}

/**
 * 同音异写作者补齐钩子：あおそら ↔ Aosora 读音相同即同一作者，出现其一补另一种写法。
 * 规则唯一实现在 author-tags.js#expandReadingAliases，写法池由 store.authorNamePool() 提供；
 * 延迟 require 避免与 store/api-shared 形成加载环，单元测试/独立脚本没有 store 时保持原样。
 */
let storeForReadingAliases = null;
function expandAuthorReadingAliases(list, max = 10, blocked = null) {
  if (!Array.isArray(list) || !list.length) return list;
  try {
    if (storeForReadingAliases === null) {
      const mod = require('./store');
      storeForReadingAliases = (mod && typeof mod.expandAuthorReadingAliases === 'function') ? mod : false;
    }
    if (storeForReadingAliases) return storeForReadingAliases.expandAuthorReadingAliases(list, max, blocked);
  } catch (_) { /* 没有 store 时保持原样 */ }
  return list;
}

/**
 * 抓取标题清洗：站点标题常是「[汉化组] (Cxx) [社团 (作者)] 作品名 (原作)【中国翻訳】」格式，
 * 带括号时按抓取到的作者名区分作者段与作品名段（同 scanner.pickTitleFromName），
 * 没有括号的纯标题沿用 repairTitle 的既有语义。
 */
function cleanFetchedTitle(title, code, authors, folderName) {
  const raw = String(title || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  if (/[\[\]【】()（）{}〔〕]/.test(raw)) {
    // 严格模式：拿不准作品名就返回空，让 applyMetadata 保留原标题（宁可少命名，不要错命名）。
    const t = pickTitleFromName(raw, code, { authors, strict: true });
    return t && !hasResidualBrackets(t) ? t : '';
  }
  const t = stripLeadingIndexNumber(folderName ? repairTitle(raw, folderName) : raw);
  if (!t || t.length < 2 || /[\[\]【】()（）{}〔〕]/.test(t) || isSiteName(t)) return '';
  return t;
}

/** Merge parsed fields into a comic. replaceLists=true 时用抓取结果覆盖列表字段。 */
function applyMetadata(comic, meta, source, options = {}) {
  if (!meta) return comic;
  for (const key of ['title', 'description', 'uploader']) {
    // 站点名 / UI 文案永远不写进作品名（导航栏 Logo 就是 h1 的站点常踩这个坑）。
    if (key === 'title' && isSiteName(meta.title)) continue;
    // 抓取页面的标题也可能带括号标签或禁漫号，写入前按作者名/命名规则再修一次。
    // 分集规范显示名（原标题（第N話））是程序按分集规则生成的，含全角括号，不能再拿去降噪。
    let val = key === 'title' && meta.title
      ? (meta.chapterMarker
        ? String(meta.title).replace(/\s+/g, ' ').trim()
        : cleanFetchedTitle(meta.title, meta.code || comic.code, meta.authors, comic.folderName))
      : meta[key];
    if (key === 'description') val = cleanDescription(val);
    // 压缩包导入件入库时 title 先填成禁漫号；后来批量抓取成功必须把真名写回来。
    // 只覆盖「看起来是禁漫号」的标题，不碰用户自己起的名字。
    const codeTitle = key === 'title' && /^(?:JM)?[0-9]{4,9}$/i.test(String(comic.title || '').trim());
    if (val && (options.overwriteText || !comic[key] || codeTitle)) comic[key] = val;
  }
  // 双语副标题：抓到的标题或本地文件夹名里同时有中文标题与日文原标题时，中文做主标题，
  // 日文原标题存 altTitle 供卡片/详情显示在下方（已有副标题不覆盖，章节显示名不派生）。
  if (!meta.chapterMarker) {
    const bCode = meta.code || comic.code || '';
    let alt = '';
    if (meta.title) {
      const fromMeta = pickTitlesFromName(meta.title, bCode, { authors: meta.authors });
      if (fromMeta.altTitle) alt = fromMeta.altTitle;
    }
    if (!alt && comic.folderName) alt = parseFolderName(comic.folderName).altTitle || '';
    if (alt && !comic.altTitle && alt !== comic.title) comic.altTitle = alt;
  }
  const lim = { tags: [30, 40], authors: [40, 10], characters: [40, 10], works: [60, 20] };
  // 用户手工删掉的标签/作者/人物/作品不再被自动抓取写回来（各抓取入口都走这里）。
  const excluded = comic.excludedMeta || {};
  const authorTitles = [comic.folderName, meta.title, comic.title].filter(Boolean);
  for (const key of ['tags', 'authors', 'characters', 'works']) {
    if (!Array.isArray(meta[key])) continue;
    // 抓错页面时标签/作者会被别人的数据污染，写入前再洗一遍（来源可能是插件、手工传入）。
    let clean = cleanList(meta[key], lim[key][0], lim[key][1]);
    // 作者先按 author-tags 规则规范化（去括号别名、按原标题把带空格社团名的碎片合并成整体），再走标签规范化。
    if (key === 'authors') clean = normalizeAuthorTagsForTitle(clean, authorTitles, lim.authors[1]);
    // 原作：除站点字段外，「作品名 (原作)」括号也补进原作（保留原文，不翻译）。
    if (key === 'works') {
      const fromTitle = [];
      for (const t of [meta.title, comic.folderName, comic.title].filter(Boolean)) {
        for (const w of titleWorkNames(t, meta.code || comic.code)) fromTitle.push(w);
      }
      if (fromTitle.length) clean = canonicalTagList('works', cleanList([...clean, ...fromTitle], lim.works[0], lim.works[1]));
    }
    clean = canonicalTagList(key, clean);
    // 排除清单按「去空格 + 小写」比对：网站返回的大小写/空格变体同样会被挡住。
    const bannedKey = x => String(x).trim().toLowerCase();
    const banned = new Set((excluded[key] || []).map(bannedKey));
    if (banned.size) clean = clean.filter(x => !banned.has(bannedKey(x)));
    // 作者标签：用完整原标题里的 [社团 (作者)] 段把作品已认识其一的另一个独立标签补齐；
    // 只补缺失项，排除清单里的名字不补回，不登记等效、不把两个名字当同一人。
    const withAuthorPairs = arr => {
      if (key !== 'authors') return arr;
      let next = canonicalTagList('authors', fillAuthorsFromTitle(arr, authorTitles, lim.authors[1]));
      // 标题头部的「[社团 (作者)]」作者段与站点作者合并（标题作者往往比站点作者更准，如漏括号写法的作品）。
      const fromTitle = [];
      for (const t of authorTitles) for (const n of leadingAuthorNames(t)) fromTitle.push(n);
      if (fromTitle.length) next = canonicalTagList('authors', normalizeAuthorTags([...next, ...fromTitle], lim.authors[1]));
      if (banned.size) next = next.filter(x => !banned.has(bannedKey(x)));
      // 同音异写作者：あおそら ↔ Aosora 是同一作者，出现其一就把另一种写法也补上（excludedMeta 里的不补回）。
      next = expandAuthorReadingAliases(next, lim.authors[1], excluded.authors || []);
      return next;
    };
    if (excluded[key] && excluded[key].length) {
      // 即使本次抓到的全是用户删掉的项，也按空处理，不能靠「洗成空就跳过」把它们带回来。
      const kept = canonicalTagList(key, cleanList([...(comic[key] || []), ...clean], lim[key][0], lim[key][1])
        .filter(x => !banned.has(bannedKey(x))));
      comic[key] = withAuthorPairs(kept);
      continue;
    }
    // 洗成空说明这次没取到有效值（页面缺少该区块），不要拿空列表把已有数据冲掉。
    if (!clean.length) continue;
    comic[key] = withAuthorPairs(options.replaceLists ? clean
      : canonicalTagList(key, cleanList([...(comic[key] || []), ...clean], lim[key][0], lim[key][1])));
  }
  // 分集归属：章节页确认是某个合集的分集时记下合集号、话序与合集名；
  // 抓到的是普通合集/单本时清掉旧分集字段（避免旧数据残留）。
  if (meta.isChapter && meta.albumId) {
    comic.albumId = String(meta.albumId);
    if (meta.chapterSort !== undefined) comic.chapterSort = String(meta.chapterSort || '');
    if (meta.albumTitle) comic.albumTitle = String(meta.albumTitle);
    if (meta.chapterMarker) comic.chapterMarker = String(meta.chapterMarker);
    if (meta.chapterBaseTitle) comic.chapterBaseTitle = String(meta.chapterBaseTitle);
  } else if (meta.albumId) {
    delete comic.albumId; delete comic.chapterSort; delete comic.albumTitle;
    delete comic.chapterMarker; delete comic.chapterBaseTitle;
  }
  comic.metaSource = source || comic.metaSource;
  comic.metaUpdatedAt = nowISO();
  // 成功抓到元数据即解除「移出失败库后被忽略」标记：这部作品已经被用户处理好了。
  delete comic.failedDismissed; delete comic.failedDismissedAt;
  return comic;
}

/* ---------------- 在线抓取：单一稳定直连通道 ---------------- */

/** 尽量贴近真实浏览器的请求头：不少站点对非浏览器请求直接回 403。 */
const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'sec-ch-ua': '"Chromium";v="131", "Not(A:Brand";v="24", "Google Chrome";v="131"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'same-origin',
  'Upgrade-Insecure-Requests': '1',
  'Cache-Control': 'max-age=0'
};

const CHALLENGE_RE = /Just a moment|cf-challenge|challenge-platform|cf-browser-verification|turnstile|Verifying you are human|Attention Required|安全检查|正在验证/i;
/**
 * 验证页/错误页绝不能当作品页解析，否则会把别人的名字填进来。
 */
function isChallengePage(html) {
  return !html || html.length < 500 || CHALLENGE_RE.test(html.slice(0, 8000));
}

/**
 * 站点的「作品不存在」页（/error/album_missing）：这是可信的「没有这部」，
 * 不是站点故障。浏览器扩展过完验证后拿到这一页，就该记入失败库，不该停掉整批。
 */
function isAlbumMissingPage(html) {
  return !!html && /\/error\/album_missing|album_missing/i.test(String(html).slice(0, 60000));
}

/** 浏览器扩展桥接通道：用户自己的正常 Chrome 已登录，扩展通过本机端口回传页面 HTML。 */
let bridgeMod = null;
function getBridge() {
  if (bridgeMod === null) {
    try { bridgeMod = require('./extension-bridge'); } catch (_) { bridgeMod = false; }
  }
  return bridgeMod || null;
}
let lastBrowserError = ''; // 浏览器扩展最近一次失败原因，便于把「为什么没拿到」写进错误提示
let browserFetchMark = { at: 0, loggedIn: false }; // 最近一次经扩展取回页面的时间与扩展登录态：给结果补 loggedIn
let browserEnabled = true; // 设置页开关：站点被拦时是否借正常浏览器扩展抓
let blockedHook = null; // 导入管道传入：一旦站点失控（403/验证页/超时）立即熔断本次联网
function notifyBlocked(reason) {
  if (typeof blockedHook === 'function') { try { blockedHook(reason); } catch (_) {} }
}
async function browserHtml(url) {
  if (!browserEnabled) return '';
  lastBrowserError = '';
  const bridge = getBridge();
  if (!bridge) return '';
  try {
    const r = await bridge.requestHtml(url, { waitMs: 25000 });
    if (r && r.html) {
      // 记下这次页面确实由正常浏览器扩展取回，以及扩展回报的登录态；
      // fetchOnlineImpl 据此给结果打 loggedIn，详情提示才不会把已登录误报成「未登录抓取」。
      const st = bridge.status();
      browserFetchMark = { at: Date.now(), loggedIn: !!(st && st.online && st.loggedIn) };
      return r.html;
    }
    return '';
  } catch (e) {
    if (e && e.soft) throw e;
    lastBrowserError = (e && e.message) || '浏览器扩展抓取失败';
    return '';
  }
}

/* ---------------- 浏览器通道的登录态 ---------------- */
/**
 * 用户在自己正常浏览器里登录禁漫后，扩展只回报「是否已登录」的布尔结论，
 * 不向软件传输任何 Cookie 值；抓取时由扩展在正常浏览器里打开页面并回传 HTML。
 */
let browserLoginCache = { at: 0, key: '', value: null };
async function browserLogin(settings, options = {}) {
  const bridge = getBridge();
  if (!bridge) return { available: false, loggedIn: false };
  const base = baseCandidates(settings)[0];
  if (!base) return { available: false, loggedIn: false };
  const cached = browserLoginCache.value;
  // 已登录的结论缓存久一点；「未登录」只缓存 15 秒——
  // 用户很可能刚在正常浏览器里登录完就点抓取，不能拿一分钟前的旧结论把他拦下。
  const ttl = cached && cached.loggedIn ? 60000 : 15000;
  if (!options.force && cached && browserLoginCache.key === base
    && Date.now() - browserLoginCache.at < ttl) return cached;
  let v;
  try { v = bridge.loginState(); }
  catch (e) { v = { available: false, loggedIn: false, error: e.message || '读取扩展登录态失败' }; }
  browserLoginCache = { at: Date.now(), key: base, value: v };
  return v;
}

/**
 * 用已登录的浏览器扩展再取一次作品页：直连是匿名的，登录后才显示的字段（作者、人物、原作）
 * 拿不到时靠这条路补。只在「扩展已连接并已登录」时做，不主动打开任何浏览器。
 */
async function browserDetailFor(raw, settings) {
  const bridge = getBridge();
  if (!bridge) return null;
  const st = bridge.status();
  if (!st.online || !st.loggedIn) return null;
  const br = await browserLogin(settings);
  if (!br || !br.loggedIn) return null;
  const id = (String(raw).trim().match(/^(?:JM)?(\d+)$/i) || [])[1];
  if (!id) return null;
  const base = String(lastGoodBase || baseCandidates(settings)[0] || '').replace(/\/+$/, '');
  if (!base) return null;
  try {
    const r = await bridge.requestHtml(base + '/album/' + id, { waitMs: 20000 });
    const html = r && r.html;
    if (!html) return null;
    const m = parse18ComicHtml(html, raw);
    if (m && m.loggedIn === undefined && st.loggedIn) m.loggedIn = true;
    return (m && (m.title || (m.tags || []).length)) ? m : null;
  } catch (_) { return null; }
}

/** 轻量判断扩展回报的登录态（不开窗口、不加载页面），给抓取前的门控用。 */
async function browserHasLogin() {
  const bridge = getBridge();
  if (!bridge) return false;
  try { return !!bridge.loginState().loggedIn; } catch (_) { return false; }
}

/**
 * 请求页面 HTML：直连 + 15 秒超时；网络错误最多重试 2 次（1s / 2s 退避）。
 * HTTP 403/404/429 与安全验证页不重试——重试只会更慢且更容易被风控。
 */
async function requestHtml(url, base, cancelToken = '') {
  if (typeof doFetch !== 'function') throw siteError('当前运行环境不支持在线请求');
  let lastErr = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (isCanceled(cancelToken)) throw cancelError();
    await pace();
    if (isCanceled(cancelToken)) throw cancelError();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    const offCancel = onCancel(cancelToken, () => ctrl.abort()); // 点取消立即掐断在途请求，不等 6 秒超时
    try {
      const res = await doFetch(url, {
        signal: ctrl.signal, redirect: 'follow',
        headers: Object.assign({}, BROWSER_HEADERS, { Referer: base + '/' })
      });
      if (res.status === 403 || res.status === 429) {
        throw siteError(`站点拒绝了请求（HTTP ${res.status}）：可能触发了安全验证或反爬，请在「设置 → 自动抓取设置」里按说明安装浏览器扩展并在正常浏览器登录禁漫，或改用数据爬取复制导入`, res.status);
      }
      if (res.status === 404) {
        const err = new Error('页面不存在（HTTP 404）'); err.status = 404; err.soft = true; throw err;
      }
      if (!res.ok) throw siteError(`网站返回 HTTP ${res.status}`, res.status);
      const html = await res.text();
      if (isChallengePage(html)) {
        throw siteError('站点返回的是安全验证页，软件直连拿不到作品页；请在「设置 → 自动抓取设置」里按说明安装浏览器扩展并在正常浏览器登录禁漫，或改用数据爬取复制导入', 403);
      }
      return html;
    } catch (e) {
      if (isCanceled(cancelToken)) throw cancelError();
      lastErr = e;
      if (e.name === 'AbortError') {
        lastErr = siteError(`请求超时（${REQUEST_TIMEOUT_MS / 1000} 秒）：站点不可达或网络不通`, 408);
        notifyBlocked('timeout');
      }
      // 断网 / 代理（梯子）断开时 DNS 或连接会直接失败：这类错误重试也没用，
      // 立即按站点级失败抛出，让批量抓取马上停下，而不是每部都空等三遍重试。
      const netCode = (e && e.code) || (e && e.cause && e.cause.code) || '';
      if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH'].includes(netCode)) {
        lastErr = siteError(`网络不可用（${netCode}）：代理或网络连接可能已断开，请检查后重试`, 503);
        lastErr.noRetry = true;
      }
      // 明确被站点拒绝/页面不存在/网络硬失败时，重试没有意义。
      if ([403, 404, 429].includes(lastErr.status) || lastErr.noRetry) {
        // 被 Cloudflare 这类反爬挡在门口：软件直连拿不到，改用软件内浏览器扩展取一次。
        if (lastErr.status === 403 || lastErr.status === 429) {
          notifyBlocked('browser:' + lastErr.status);
          const viaBrowser = await browserHtml(url);
          if (viaBrowser) return viaBrowser;
          if (lastBrowserError) {
            lastErr = siteError(`${lastErr.message}；浏览器扩展也没拿到：${lastBrowserError}`, lastErr.status);
          }
        }
        throw lastErr;
      }
      if (attempt < MAX_ATTEMPTS - 1) await sleep(1000 * (attempt + 1));
    } finally { clearTimeout(timer); offCancel(); }
  }
  throw lastErr || siteError('请求失败');
}

/** 每个站点地址只预热一次：建立 Cookie/会话，失败也不阻断。 */
const warmedBases = new Set();
async function warmup(base) {
  if (warmedBases.has(base) || typeof doFetch !== 'function') return;
  warmedBases.add(base);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3000);
  try {
    await doFetch(base + '/', {
      signal: ctrl.signal, redirect: 'follow',
      headers: Object.assign({}, BROWSER_HEADERS, { Referer: base + '/' })
    });
  } catch (_) { /* 首页不通不代表详情页不通 */ }
  finally { clearTimeout(timer); }
}

/** 站点地址可填多个（逗号 / 换行 / 空格分隔）；成功过的地址本次运行内优先，不写盘。 */
let lastGoodBase = '';
function baseCandidates(settings) {
  const raw = String(settings.metadataBaseUrl || 'https://18comic.vip');
  const list = [...new Set(raw.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean)
    .map(s => (/^https?:\/\//i.test(s) ? s : 'https://' + s).replace(/\/+$/, '')))];
  if (!list.length) list.push('https://18comic.vip');
  if (lastGoodBase && list.includes(lastGoodBase)) return [lastGoodBase, ...list.filter(b => b !== lastGoodBase)];
  return list;
}

/** 用合集页 + 章节列表拼出分集元数据：/photo/<id> 打不开或只拿到合集页时使用。
 *  始终保留请求号 wantId 作为 code，绝不把合集号 / 首话号写回记录。 */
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

async function tryOneBase(raw, base, settings, cancelToken = '') {
  await warmup(base);
  if (isCanceled(cancelToken)) throw cancelError();
  const idMatch = raw.match(/^(?:JM)?(\d+)$/i);
  const wantId = idMatch ? idMatch[1] : '';
  if (wantId) {
    try {
      let html = await requestHtml(base + '/album/' + wantId, base, cancelToken);
      // 匿名直连常被导到 album_missing：登录后才可见的作品也会这样，不能就此判「不存在」。
      // 已登录的浏览器扩展先取一次 /album/<id>；分集号（/photo/<id>）打不开合集页时再走章节探测。
      let chapterChecked = false;
      if (isAlbumMissingPage(html)) {
        // 匿名直连常被导到 album_missing：登录后才可见的旧作很常见。
        // 已登录的浏览器扩展先取一次 /album/<id>：单本旧作一次往返就拿到登录态整页，
        // 不再先花一趟扩展去探测无用的 /photo；只有页面确实指向别处（分集/改号）才做分集探测。
        let browserPage = '';
        const browserLoggedIn = browserEnabled && await browserHasLogin();
        if (browserLoggedIn) browserPage = await browserHtml(base + '/album/' + wantId);
        if (browserPage && !isAlbumMissingPage(browserPage)) {
          const bCanon = albumIdOf(browserPage);
          const bPhoto = photoIdOf(browserPage);
          if (!bPhoto && (!bCanon || String(bCanon) === String(wantId))) {
            html = browserPage; // 浏览器回的就是这一部的详情页
          } else {
            // 浏览器回的是章节页 / 导去了别的合集号：先按分集确认，别把分集写成单本或合集
            const ch = await probeChapterPhoto(wantId, base, browserPage);
            if (ch && ch.isChapter) return ch;
            if (ch && ch.unavailable) {
              const err = softError(`站点上打不开禁漫号 ${wantId} 的章节页（可能需要登录），未填写作品名`);
              err.chapterUnavailable = true;
              throw err;
            }
            chapterChecked = true;
            html = browserPage; // 确实不是分集：保留站点重新指向的页面，交给后面的改号解析
          }
        } else {
          // 分集号在合集页上常常就是 album_missing：先确认它是不是章节页
          const ch = await probeChapterPhoto(wantId, base, '');
          if (ch && ch.isChapter) return ch;
          if (!browserLoggedIn && browserEnabled) {
            browserPage = await browserHtml(base + '/album/' + wantId);
          }
          if (browserPage && !isAlbumMissingPage(browserPage)) html = browserPage;
          else throw softError(`站点上搜不到禁漫号 ${wantId}（站点返回作品不存在提示页），未填写作品名`);
        }
      }
      // 站点把分集号导到了所属合集（canonical 不等于请求号）：先请求章节页确认。
      // 确认是分集就保留原号，不能按「站点改号」写成合集号；
      // 章节页打不开（可能需登录）时不能贸然改成合集号，抛业务错误让登录通道/jmcomic 兜底裁决。
      const canonId = albumIdOf(html);
      if (canonId && String(canonId) !== String(wantId) && !chapterChecked) {
        const ch = await probeChapterPhoto(wantId, base, html);
        if (ch && ch.isChapter) return ch;
        if (ch && ch.unavailable) {
          const err = softError(`站点上打不开禁漫号 ${wantId} 的章节页（可能需要登录），合集页被导向 #${canonId}，未填写作品名`);
          err.chapterUnavailable = true; // 不再用搜索兜底把原因盖掉，交给登录通道/jmcomic 裁决
          throw err;
        }
      }
      // 合集首话：站点上合集号就是第 1 话的章节号（1439022 既是合集也是第 1 话），
      // 合集页 canonical 与请求号相等，但章节列表有多话且包含本号。
      // 不识别成分集的话第 1 话会被当成合集本体，和后续分话的名称/归属对不上。
      if (wantId && canonId === String(wantId)) {
        const chs = parseChapterList(html);
        if (chs.length >= 2 && chs.some(c => c.id === wantId)) {
          let ch = null;
          try { ch = await probeChapterPhoto(wantId, base, html); } catch (_) { ch = null; }
          if (ch && ch.isChapter) return ch;
          // 章节页打不开（直连被拦/验证页）：用合集页 + 章节列表拼出分集信息，不退回成合集本体。
          const built = chapterMetaFromAlbumPage(html, wantId, raw, chs);
          if (built) return built;
        }
      }
      // 站点把分集号导向了合集页（canonical ≠ 请求号）：/photo/<id> 探测失败时也不能当成「改号」。
      // 章节列表含本号 → 明确是分集，保留原号并用合集页章节表取标题；多章合集却不含本号 → 拒绝覆盖。
      if (canonId && String(canonId) !== String(wantId)) {
        const chs = parseChapterList(html);
        if (chs.some(c => String(c.id) === String(wantId))) {
          const built = chapterMetaFromAlbumPage(html, wantId, raw, chs);
          if (built) return built;
          throw softError(`站点把禁漫号 ${wantId} 导向合集 #${canonId}，但无法从合集页提取分集信息，未填写作品名`);
        }
        if (chs.length >= 2) {
          throw softError(`站点把禁漫号 ${wantId} 导向多章合集 #${canonId}，但章节列表里没有这个号，未填写作品名（避免把合集号当成改号覆盖）`);
        }
      }
      // parse18ComicHtml 内部会校验「这页到底是不是作品详情页」：
      // 200 但只是镜像首页（换域名/路由失效）时会抛站点级错误，不再落到下面判成「搜不到」。
      const meta = parse18ComicHtml(html, raw);
      if (meta.title || meta.tags.length) {
        // 站点把旧编号跳到新编号（1167470 → 1167288）：记下来，并把记录里的编号更新成站点当前编号。
        if (wantId && meta.albumId && String(meta.albumId) !== String(wantId)) {
          meta.redirectedFrom = wantId;
          meta.code = meta.albumId;
        }
        return meta;
      }
      // 页面确实是作品页（有封面/标题结构），但标题和标签都提不出来：
      // 这不是「站点上没有这部」，别再用「搜不到」误导用户。
      if (meta.albumId) {
        const err = new Error(`作品页已打开（编号 ${meta.albumId}），但页面里没有标题和标签可提取；可能这部作品没填标签，或站点页面改版`);
        err.partial = true; // 算这一部失败，但不停整批、也不当站点故障
        throw err;
      }
    } catch (e) {
      // 分集页打不开：原因已经明确（可能需登录），别再用搜索兜底把错误信息盖成站点级故障。
      if (e.chapterUnavailable) throw e;
      // 404 / 业务错误：记下原因，再用站内搜索按禁漫号精确兜底；其余（站点级）换下一个地址。
      if (e.soft || e.status === 404) { /* 继续搜索兜底 */ }
      else throw e;
    }
  }
  const tpl = String(settings.metadataSearchPath || '/search/photos?search_query={code}');
  const searchUrl = base + (tpl.includes('{code}')
    ? tpl.replace(/\{code\}/g, encodeURIComponent(raw))
    : tpl + encodeURIComponent(raw));
  let searchHtml = await requestHtml(searchUrl, base, cancelToken);
  // 搜索页被导到 album_missing 时先登录复核：匿名看不到、登录能搜到的作品很常见，
  // 直接判「不存在」会把这些作品全标进失败库（用户明明在浏览器扩展里搜得到）。
  if (isAlbumMissingPage(searchHtml)) {
    const viaBrowser = await browserHtml(searchUrl);
    if (viaBrowser && !isAlbumMissingPage(viaBrowser)) searchHtml = viaBrowser;
    else throw softError(wantId
      ? `站点上搜不到禁漫号 ${wantId}（搜索页也提示作品不存在），未填写作品名`
      : '未找到对应作品，请检查禁漫号或站点地址');
  }
  // 结果链接有相对（/album/1）和绝对（https://域名/album/1）两种写法，都要认。
  const links = [...searchHtml.matchAll(/href=["'](?:https?:\/\/[^"']*?)?\/album\/(\d+)/gi)].map(m => m[1]);
  // 一整页搜索结果里一个作品链接都没有：说明拿到的根本不是搜索页（换域名 / 改版 / 反爬页）。
  if (!links.length) {
    throw siteError(`站点地址 ${base} 的搜索页没有返回任何作品链接（镜像域名可能已更换或页面改版），请更新站点地址`, 502);
  }
  // 只有搜索结果里的禁漫号与目标完全一致才认；绝不拿「第一条结果」顶替，那正是失联作品被乱填名字的根源。
  let hit = wantId ? (links.includes(wantId) ? wantId : '') : (links[0] || '');
  if (!hit && wantId && browserEnabled) {
    // 匿名搜索结果里没有这个号：登录态可能才有（部分作品仅登录可见）。用浏览器扩展复核一次。
    const viaBrowser = await browserHtml(searchUrl);
    const bLinks = viaBrowser ? [...viaBrowser.matchAll(/href=["'](?:https?:\/\/[^"']*?)?\/album\/(\d+)/gi)].map(m => m[1]) : [];
    if (bLinks.includes(wantId)) { hit = wantId; searchHtml = viaBrowser; }
  }
  if (!hit) {
    throw softError(wantId
      ? `站点上搜不到禁漫号 ${wantId}（站点地址或搜索路径可能已变更），未填写作品名`
      : '未找到对应作品，请检查禁漫号或站点地址');
  }
  const html = await requestHtml(base + '/album/' + hit, base, cancelToken);
  return parse18ComicHtml(html, wantId || raw);
}

/**
 * 本地 jmcomic 兜底抓取：HTTP 直连的站点域名失效时，改用本地安装的 jmcomic（自动更新 API 域名、走系统代理）。
 * 返回与 tryOneBase 相同的 remote 结构；失败返回 null。纯 Node 无 Python/jmcomic 时静默跳过。
 */
const { spawn } = require('child_process');
const pathMod = require('path');
let _jmcomicPy = null;
function jmcomicScriptPath() {
  if (_jmcomicPy === null) {
    _jmcomicPy = pathMod.join(__dirname, 'jmcomic_fetch.py');
  }
  return _jmcomicPy;
}
/**
 * 启动 jmcomic 兜底抓取（异步，绝不阻塞事件循环）。
 * 之前用 spawnSync：站点被墙时这一次调用要 50 秒，整台服务（含页面请求）全部卡死，
 * 表现出来就是「抓取一直没反应 / 别的页面也转圈」。
 * 返回 { promise, cancel }：直连成功时 cancel() 直接杀掉子进程，不白等。
 *
 * Python 解释器按候选依次尝试并记住能用的那个：桌面端从图形界面启动时 PATH 常和终端不同，
 * 「python」可能落到 Microsoft Store 的空壳上（一跑就退），不换一个就永远抓不到东西。
 */
const PY_CANDIDATES = () => {
  if (process.env.PYTHON) return [process.env.PYTHON];
  return process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];
};
let workingPython = null;
/** 禁漫账号从设置里取（已配置就一律带登录态抓；未配置则匿名抓）。 */
function jmEnv(settings) {
  const env = Object.assign({}, process.env);
  const u = String((settings && settings.jmUser) || '').trim();
  const p = String((settings && settings.jmPass) || '');
  if (u && p) { env.ICEDAY_JM_USER = u; env.ICEDAY_JM_PASS = p; }
  return env;
}
/* ---------------- 常驻 jmcomic 工作进程 ---------------- */

/**
 * 以前每部作品单起一个 python 进程：每次都要重新探测域名、重新登录禁漫，光启动就 5~10 秒。
 * 批量几百部时这部分开销远大于抓取本身，登录态也被白白重建几百次（容易被站点当成异常账号）。
 * 现在只起一个常驻 worker，用 stdin/stdout 逐行 JSON 收发：域名探测和登录各做一次，
 * 之后每部只发一个 API 请求（1~2 秒）。
 */
const JM_IDLE_MS = 180000;    // 空闲 3 分钟自动退出，不常驻占内存
const JM_START_MS = 60000;    // 首次启动要探测域名 + 登录，给足时间
const JM_REQUEST_MS = 45000;  // 单个禁漫号

const jmWorker = {
  child: null,
  key: '',        // 当前 worker 对应的账号；账号改了必须重启，别拿旧登录态去抓
  seq: 0,
  ready: null,    // 启动中 / 已就绪：Promise<{ ok, error?, login?, loggedIn?, user? }>
  pending: new Map(),
  blocked: null,  // 同一账号下已判定起不来（登录失败 / 环境不可用），不再每部都白等一分钟
  idle: null,
};

/** 账号变了就换一个 worker：旧进程里的登录态属于旧账号。 */
function jmWorkerKey(settings) {
  const u = String((settings && settings.jmUser) || '').trim();
  const p = String((settings && settings.jmPass) || '');
  return (u && p) ? u + '\u0000' + p : '';
}

function stopJmWorker(reason) {
  const child = jmWorker.child;
  jmWorker.child = null;
  jmWorker.ready = null;
  if (jmWorker.idle) { clearTimeout(jmWorker.idle); jmWorker.idle = null; }
  const tasks = [...jmWorker.pending.values()];
  jmWorker.pending.clear();
  for (const t of tasks) {
    clearTimeout(t.timer);
    t.resolve({ error: reason || 'jmcomic 工作进程已停止' });
  }
  if (child) { try { child.kill(); } catch (_) {} }
}

function touchJmIdle() {
  if (jmWorker.idle) clearTimeout(jmWorker.idle);
  jmWorker.idle = setTimeout(() => stopJmWorker('jmcomic 空闲退出'), JM_IDLE_MS);
  if (jmWorker.idle.unref) jmWorker.idle.unref();
}

/** 起一个 worker 并等它回报登录结果；解释器按候选依次尝试（桌面端 PATH 常和终端不同）。 */
function spawnJmWorker(settings) {
  const env = jmEnv(settings);
  const pyList = workingPython ? [workingPython] : PY_CANDIDATES();
  return new Promise(resolve => {
    let idx = 0;
    let settled = false;
    let sawOutput = false;
    let child = null;
    const finish = v => { if (!settled) { settled = true; resolve(v); } };
    const start = () => {
      if (settled) return;
      if (idx >= pyList.length) {
        return finish({ ok: false, login: false, error: '没有可用的 Python 环境，无法登录禁漫' });
      }
      let out = '';
      try {
        child = spawn(pyList[idx], [jmcomicScriptPath(), '--serve'],
          { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env });
      } catch (_) { idx++; return start(); }
      jmWorker.child = child;
      const onLine = line => {
        let j = null;
        try { j = JSON.parse(line); } catch (_) { return; } // jmcomic 自己的日志行，丢掉
        if (!j) return;
        if (j.event === 'ready') {
          if (!j.ok) {
            jmWorker.blocked = { key: jmWorker.key, error: j.error || '禁漫登录失败', login: !!j.login };
            try { child.kill(); } catch (_) {}
            return finish({ ok: false, login: !!j.login, error: j.error || '禁漫登录失败' });
          }
          workingPython = pyList[idx];
          touchJmIdle();
          return finish({ ok: true, loggedIn: !!j.loggedIn, user: j.user || '' });
        }
        const t = jmWorker.pending.get(j.seq);
        if (!t) return;
        jmWorker.pending.delete(j.seq);
        clearTimeout(t.timer);
        touchJmIdle();
        t.resolve(j.skipped ? null : j);
      };
      child.stdout.on('data', d => {
        sawOutput = true;
        out += String(d);
        let i;
        while ((i = out.indexOf('\n')) >= 0) {
          const line = out.slice(0, i).trim();
          out = out.slice(i + 1);
          if (line) onLine(line);
        }
        // 只剩没写完的半行；日志刷屏时别让缓冲无限增长
        if (out.length > 65536) out = out.slice(-4096);
      });
      // spawn 失败（解释器不存在）只会发 error + close，统一交给 close 换下一个候选，
      // 这里再调 start 会同时起两个子进程。
      child.on('error', () => {});
      // 子进程在代理断开/退出时可能先退出，之后管道写入失败的 EPIPE 是异步 error 事件，
      // try/catch 抓不到；不监听会变成主进程未捕获异常（Electron 会弹错误框）。
      try { if (child.stdin) child.stdin.on('error', () => {}); } catch (_) {}
      child.on('close', () => {
        if (jmWorker.child === child) {
          jmWorker.child = null;
          jmWorker.ready = null;
          if (jmWorker.idle) { clearTimeout(jmWorker.idle); jmWorker.idle = null; }
          const tasks = [...jmWorker.pending.values()];
          jmWorker.pending.clear();
          for (const t of tasks) { clearTimeout(t.timer); t.resolve({ error: 'jmcomic 工作进程已退出' }); }
        }
        if (settled) return;
        // 还没回 ready 就退出：解释器不存在 / Microsoft Store 空壳 —— 换下一个候选。
        if (!sawOutput) { idx++; return start(); }
        finish({ ok: false, login: false, error: 'jmcomic 工作进程启动后立即退出（可能没装 jmcomic）' });
      });
    };
    start();
  });
}

function ensureJmWorker(settings) {
  const key = jmWorkerKey(settings);
  if (jmWorker.blocked && jmWorker.blocked.key === key) {
    const b = jmWorker.blocked;
    return Promise.resolve({ ok: false, login: b.login, error: b.error });
  }
  if (jmWorker.ready && jmWorker.child && !jmWorker.child.killed && jmWorker.key === key) return jmWorker.ready;
  if (jmWorker.key !== key) {
    jmWorker.key = key;
    jmWorker.blocked = null;
    stopJmWorker('禁漫账号已变更，重启 jmcomic');
  }
  if (jmWorker.ready) return jmWorker.ready;
  let startTimer = null;
  const timeoutP = new Promise(resolve => {
    startTimer = setTimeout(() => {
      stopJmWorker('jmcomic 启动超时');
      resolve({ ok: false, login: false, error: '禁漫抓取启动超时（网络不通，或本机没装 jmcomic）' });
    }, JM_START_MS);
    if (startTimer.unref) startTimer.unref();
  });
  jmWorker.ready = Promise.race([spawnJmWorker(settings), timeoutP]).then(v => {
    clearTimeout(startTimer);
    if (!v || !v.ok) jmWorker.ready = null;
    return v;
  });
  return jmWorker.ready;
}

/**
 * 让 worker 抓一个禁漫号。返回 { promise, cancel }：直连已经拿到数据时 cancel() 把还没开始
 * 的请求丢掉（worker 里标 discard），不白耗一次站点请求、也不丢登录态。
 */
function jmWorkerFetch(raw, settings, cancelToken = '') {
  const state = { canceled: false, seq: 0 };
  const promise = (async () => {
    if (isCanceled(cancelToken)) return null;
    const ready = await ensureJmWorker(settings);
    if (isCanceled(cancelToken)) return null;
    if (!ready || !ready.ok) {
      const msg = (ready && ready.error) || '禁漫登录失败';
      return { error: msg, loginError: ready && ready.login ? msg : '' };
    }
    if (state.canceled) return null;
    const child = jmWorker.child;
    if (!child || !child.stdin || child.stdin.destroyed) return { error: 'jmcomic 工作进程不可用' };
    const seq = ++jmWorker.seq;
    state.seq = seq;
    return await new Promise(resolve => {
      const timer = setTimeout(() => {
        jmWorker.pending.delete(seq);
        stopJmWorker('jmcomic 请求超时');
        resolve({ error: '抓取超时（站点无响应或域名失效）' });
      }, JM_REQUEST_MS);
      jmWorker.pending.set(seq, { resolve, timer });
      try {
        child.stdin.write(JSON.stringify({ cmd: 'fetch', seq, code: String(raw) }) + '\n');
      } catch (_) {
        jmWorker.pending.delete(seq);
        clearTimeout(timer);
        resolve({ error: '无法向 jmcomic 工作进程发送请求' });
      }
    });
  })();
  const task = {
    promise,
    cancel() {
      state.canceled = true;
      const t = jmWorker.pending.get(state.seq);
      if (!t) return;
      jmWorker.pending.delete(state.seq);
      clearTimeout(t.timer);
      t.resolve(null);
      try {
        if (jmWorker.child && jmWorker.child.stdin) {
          jmWorker.child.stdin.write(JSON.stringify({ cmd: 'discard', seq: state.seq }) + '\n');
        }
      } catch (_) { /* 进程已退出，无所谓 */ }
    }
  };
  onCancel(cancelToken, () => task.cancel()); // 点取消立即丢掉在途 jmcomic 请求，不白等超时
  return task;
}

/** 与原一次性进程时代的接口保持一致，上层（fetchOnline）不用改。 */
function startJmcomicFallback(raw, settings, cancelToken = '') {
  const task = jmWorkerFetch(raw, settings, cancelToken);
  let lastError = '';
  const promise = task.promise.then(item => {
    if (!item) return null;
    if (item.error) {
      lastError = item.loginError ? '禁漫登录失败：' + item.loginError : String(item.error);
      return null;
    }
    return (item.title || (item.tags || []).length) ? item : null;
  });
  return { promise, getError: () => lastError, cancel: task.cancel };
}

/* ---------------- 抓取结果的字段完整度 ---------------- */

/** 直连是静态 HTML，站点按登录态/渲染顺序给出的字段可能不全；等兜底补字段的上限。 */
const RICH_WAIT_MS = 9000;
/** 一份结果算「够全」的标准：有作者，且标签不少于 5 个。 */
function isRichMeta(m) {
  if (!m) return false;
  return (m.authors || []).length > 0 && (m.tags || []).length >= 5;
}
/** 把两份结果合并：数组字段取并集（直连优先保序），标量字段谁有值用谁。 */
function mergeMeta(a, b) {
  const out = Object.assign({}, a);
  for (const k of ['tags', 'authors', 'characters', 'works']) {
    const av = Array.isArray(a && a[k]) ? a[k] : [];
    const bv = Array.isArray(b && b[k]) ? b[k] : [];
    out[k] = uniq([...av, ...bv]);
  }
  for (const k of ['title', 'description', 'publishDate', 'uploader', 'albumTitle']) {
    if (!out[k] && b && b[k]) out[k] = b[k];
  }
  // 分集归属只认「确认是分集」的那份结果：普通合集页不能把分集标记冲掉。
  if (b && b.isChapter) {
    out.isChapter = true;
    if (b.albumId) out.albumId = b.albumId;
    if (b.chapterSort !== undefined && b.chapterSort !== '') out.chapterSort = b.chapterSort;
    if (b.albumTitle) out.albumTitle = b.albumTitle;
    if (b.chapterMarker && !out.chapterMarker) out.chapterMarker = b.chapterMarker;
    if (b.chapterBaseTitle && !out.chapterBaseTitle) out.chapterBaseTitle = b.chapterBaseTitle;
    if (!out.title && b.title) out.title = b.title;
  }
  if (!out.albumId && b && b.albumId) out.albumId = b.albumId;
  if (!out.chapterSort && b && b.chapterSort) out.chapterSort = b.chapterSort;
  if (b && b.loggedIn) out.loggedIn = true;
  return out;
}

/**
 * 用设置里的账号确认登录态（设置页「测试登录」按钮、批量抓取开跑前的预检）。
 * options.reuse=true：worker 已经登录成功就直接复用，不为了「测一次」把登录态扔掉重建。
 * 返回 { ok, loginError?, user? }；没有 Python / jmcomic 时给出可读原因。
 */
/** 登录测试的总上界：浏览器通道 ≈15 秒、Python 通道首次启动可能 60 秒，
 *  两条串起来会让人以为界面卡死，所以对外统一封顶。 */
const LOGIN_TEST_MS = 40000;

async function testJmLogin(settings, options = {}) {
  let timer = null;
  const guard = new Promise(resolve => {
    timer = setTimeout(() => resolve({
      ok: false,
      code: 'timeout',
      loginError: `检查登录态超过 ${Math.round(LOGIN_TEST_MS / 1000)} 秒还没结果：站点没响应，或正常浏览器停在验证页。`
        + '先在正常浏览器里过一次验证再点「测试登录」；不填账号、只在浏览器里登录也能用。'
    }), LOGIN_TEST_MS);
    if (timer.unref) timer.unref();
  });
  try {
    return await Promise.race([testJmLoginInner(settings, options), guard]);
  } finally {
    clearTimeout(timer);
  }
}

async function testJmLoginInner(settings, options = {}) {
  // 1) 先看浏览器扩展：用户在自己正常 Chrome 里登录过禁漫，扩展只回报布尔结论，
  //    抓取时由扩展在正常浏览器里打开页面并回传 HTML —— 不需要 Python/jmcomic。
  const br = await browserLogin(settings, { force: !options.reuse });
  if (br && br.loggedIn) {
    return {
      ok: true, loggedIn: true, via: 'browser', user: br.user || '',
      note: br.note || '正常浏览器已登录禁漫，抓取会经扩展复用该登录态'
    };
  }

  const key = jmWorkerKey(settings);
  if (!key) {
    return {
      ok: false, loginError: '未填写禁漫账号或密码；也可以在设置里按说明安装浏览器扩展，在正常 Chrome 登录禁漫',
      code: 'no_account',
      browserNote: (br && br.error) || ''
    };
  }
  if (options.reuse && jmWorker.ready && jmWorker.child && !jmWorker.child.killed && jmWorker.key === key) {
    return jmWorker.ready.then(v => (v && v.ok)
      ? { ok: true, loggedIn: !!v.loggedIn, user: v.user || '', via: 'jmcomic' }
      : loginFail(v, br));
  }
  // 用户主动点「测试登录」：清掉上次的失败结论，真的重试一次（改了密码也走这条）。
  jmWorker.blocked = null;
  stopJmWorker('重新测试登录');
  const v = await ensureJmWorker(settings);
  return (v && v.ok)
    ? { ok: true, loggedIn: !!v.loggedIn, user: v.user || '', via: 'jmcomic' }
    : loginFail(v, br);
}

/** 区分「Python 环境里没有 jmcomic」和「账号密码不对」：前者不是登录失败，不该让用户去改密码。 */
function loginFail(v, br) {
  const msg = (v && (v.error || v.loginError)) || '登录失败';
  const noJm = /jmcomic 不可用|没有可用的 Python|没装 jmcomic|No module named/i.test(msg);
  return {
    ok: false,
    code: noJm ? 'no_jmcomic' : 'bad_login',
    loginError: noJm
      ? `本机 Python 里没有可用的 jmcomic（${msg}），账号密码没法由 Python 校验。`
        + '抓取仍可走「浏览器扩展」：在设置里按说明安装扩展并在正常 Chrome 登录禁漫，再点一次测试即可确认。'
      : msg,
    // 浏览器通道为什么没算作已登录：让用户看到真实原因（扩展未连 / 未登录 / 停在验证页）。
    browserNote: (br && br.error) || ''
  };
}

/**
 * 根据禁漫号抓取详情页元数据。默认失败返回 null（添加书库时不影响导入）；
 * strict=true 时抛出可展示的错误，供详情页手动抓取与批量抓取使用。
 * 多个站点地址依次尝试；站点级失败带 siteFailure 标记，供批量抓取熔断整批。
 */
async function fetchOnline(code, settings = {}, options = {}) {
  const prevHook = blockedHook;
  blockedHook = typeof options.onBlocked === 'function' ? options.onBlocked : null;
  try { return await fetchOnlineImpl(code, settings, options); }
  finally { blockedHook = prevHook; }
}

async function fetchOnlineImpl(code, settings = {}, options = {}) {
  const cancelToken = options.cancelToken || '';
  if (isCanceled(cancelToken)) throw cancelError();
  if (!options.force && !settings.onlineMetadata) return null;
  browserEnabled = settings.browserFetch !== false;
  const raw = String(code || '').trim();
  if (!raw) {
    if (options.strict) throw new Error('缺少禁漫号');
    return null;
  }
  const errors = [];
  let siteFailure = false;
  // 本次抓取开始前扩展取回页面的时间点：只有本次确实经扩展取回过页面，才把扩展登录态算进结果。
  const browserMarkAt0 = browserFetchMark.at;
  const withBrowserAuth = m => {
    if (m && !m.loggedIn && browserFetchMark.loggedIn && browserFetchMark.at > browserMarkAt0) m.loggedIn = true;
    return m;
  };
  // 单部抓取：一上来就并行启动 jmcomic 兜底 —— 站点 403 时 requestHtml 还会去试正常浏览器扩展
  // （最长等 25 秒），等它失败再兜底就太晚了。批量抓取不提前发请求：worker 是常驻的，
  // 但直连能成功的作品没必要再白白消耗一次站点 API（容易触发风控），仍按「直连失败后再兜底」走。
  let jmTask = options.batch ? null : startJmcomicFallback(raw, settings, cancelToken);
  const ensureJm = () => (jmTask || (jmTask = startJmcomicFallback(raw, settings, cancelToken)));
  const directP = (async () => {
    for (const base of baseCandidates(settings)) {
      try {
        const meta = await tryOneBase(raw, base, settings, cancelToken);
        if (meta && (meta.title || meta.tags.length)) {
          lastGoodBase = base;
          return meta;
        }
        errors.push(base + '：未解析到作品信息（页面结构可能已改版）');
        siteFailure = true;
        ensureJm();
      } catch (e) {
        errors.push(base + '：' + (e.message || '请求失败'));
        // 只有真正的站点级故障才熔断整批：作品不存在（soft）与「页面打开了但没内容可提」（partial）都不算。
        if (!e.soft && !e.partial) siteFailure = true;
        ensureJm();
      }
    }
    return null;
  })();
  // 哪条通道先拿到作品信息就用哪条：直连卡在验证页时，兜底不必等它 25 秒。
  let meta = null;
  if (jmTask) {
    const jmReady = jmTask.promise.then(v => (v && (v.title || (v.tags || []).length)) ? { jm: v } : new Promise(() => {}));
    // 登录只是可选增强，不是抓取前提：jmcomic 登录失败不该让整部作品抓不到。
    // 直连 / 浏览器扩展（匿名或已登录 Cookie）继续跑，拿到什么就用什么；登录失败只记进
    // lastBrowserError 供提示，不再中断这一部。jmTask 内部已缓存失败结论，不会每部重试。
    const winner = await Promise.race([directP.then(m => ({ meta: m })), jmReady]);
    if (isCanceled(cancelToken)) throw cancelError();
    if (winner.jm) return winner.jm;
    meta = winner.meta;
    // 直连是匿名的：站点对未登录用户常常不显示作者 / 人物 / 原作。
    // 用户已经在浏览器扩展里登录过的话，借那个正常浏览器再取一次并合并，比等 jmcomic 更直接。
    if (meta && browserEnabled && !(meta.authors || []).length) {
      const bm = await browserDetailFor(raw, settings);
      if (bm) meta = mergeMeta(meta, bm);
    }
    // 直连拿到的是静态 HTML：站点按登录态/渲染顺序给出的字段可能不全（典型是少了作者、
    // 人物或一部分标签）。这时如果兜底还能补，就再等它一小会儿把缺的字段并进来，
    // 别让「先返回的那份」把更完整的 API 结果挡掉。
    if (meta && !isRichMeta(meta) && jmTask) {
      const jm = await Promise.race([jmTask.promise, sleep(RICH_WAIT_MS).then(() => null)]);
      if (jm && (jm.title || (jm.tags || []).length)) return withBrowserAuth(mergeMeta(meta, jm));
    }
  } else {
    meta = await directP;
    if (isCanceled(cancelToken)) throw cancelError();
    // 批量抓取不走 jm 并行，同样补一次：没作者时用已登录的浏览器扩展取详情页。
    if (meta && browserEnabled && !(meta.authors || []).length) {
      const bm = await browserDetailFor(raw, settings);
      if (bm) meta = mergeMeta(meta, bm);
    }
  }
  if (isCanceled(cancelToken)) { if (jmTask) jmTask.cancel(); throw cancelError(); }
  if (meta) { if (jmTask) jmTask.cancel(); return withBrowserAuth(meta); }
  // 直连全部失败（域名失效 / 被墙 / 改版）时，用本地 jmcomic 兜底；成功即返回，避免误报「不存在」。
  const jm = jmTask ? await jmTask.promise : null;
  if (jm && (jm.title || (jm.tags || []).length)) return jm;
  if (options.strict) {
    const jmErr = (jmTask && jmTask.getError && jmTask.getError()) || '';
    // 登录失败是账号问题，跟站点/域名无关：优先原样告诉用户，别让他去换站点地址。
    // 但浏览器扩展里的登录态是好的时候，不能因为 Python 账号问题把整批拦下来。
    const browserOk = !!(browserLoginCache.value && browserLoginCache.value.loggedIn);
    if (/登录失败/.test(jmErr) && !browserOk) {
      const err = new Error(jmErr
        + '。请到「设置 → 禁漫账号」检查账号密码，或按「设置 → 自动抓取设置」的说明装好扩展并在正常浏览器（Chrome / Firefox）登录禁漫后再抓');
      err.siteFailure = false;
      throw err;
    }
    const blocked = /403|Cloudflare|验证|Just a moment|被拦截/i.test(errors.join(' '));
    const err = new Error(errors.join('；')
      + (blocked ? '。直连被站点反爬拦截（HTTP 403 / 验证页），本地 jmcomic 兜底也没拿到数据，请检查网络或代理' : '')
      + (siteFailure && !blocked ? '。可在设置里更换站点地址，或粘贴页面 HTML 提取' : '')
      + '。');
    // 区分「站点整体不可达」与「单个禁漫号搜不到」，供批量抓取决定是否中止整批。
    err.siteFailure = siteFailure;
    throw err;
  }
  return null;
}

async function enrich(comic, options = {}) {
  if (options.html) {
    applyMetadata(comic, parseMetadataHtml(options.html, comic.code), 'html');
    return comic;
  }
  const settings = options.settings || {};
  let pm = null;
  try { pm = require('./plugin-manager'); } catch (_) { /* 独立脚本/单测环境无插件管理器 */ }
  const jmOn = options.jmEnabled !== undefined
    ? !!options.jmEnabled
    : (!pm || typeof pm.isEnabled !== 'function' ? true : pm.isEnabled('JMComic-Tag-Skill'));
  if (jmOn) {
    const remote = await fetchOnline(comic.code, settings, { onBlocked: options.onBlocked, cancelToken: options.cancelToken });
    // 禁漫抓取成功即返回，绝不触发 Ehentai 回退；成功后按统一规则把本地目录改成「作品名_禁漫号」。
    if (remote) {
      const wasManual = comic.metaSource === 'manual';
      applyMetadata(comic, remote, 'online');
      try {
        // 延迟 require：api-shared 顶层已引入本模块，避免循环依赖。
        const rename = require('./api-shared').renameComicFolderForFetched(comic, remote);
        if (rename && rename.name && !wasManual) comic.title = rename.name;
      } catch (e) { console.error('抓取后重命名文件夹失败（元数据已保留）', comic.id, e && e.message); }
      return comic;
    }
  }
  // 只有显式开启在线抓取时，才走插件注册的回退（如 Ehentai-Tag）；受同一熔断开关约束。
  if (settings.onlineMetadata && pm && typeof pm.runEnrichFallbacks === 'function') {
    await pm.runEnrichFallbacks(comic, {
      settings,
      onBlocked: options.onBlocked,
      deferSave: !!options.deferSave,
      cancelToken: options.cancelToken,
      source: 'enrich'
    });
  }
  return comic;
}

module.exports = { parseMetadataHtml, parse18ComicHtml, parsePhotoChapterHtml, siteRawTitleOf, comicFromEntry, applyMetadata, enrich, fetchOnline, testJmLogin, stopJmWorker, decodeEntities, pickTitle, isSiteName, cleanTitle, guessAlbumId, chapterTitleInfo, chapterDisplayTitle };
