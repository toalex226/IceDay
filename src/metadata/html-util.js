'use strict';
/** 元数据 HTML 与标题清洗工具（纯函数，无网络调用）。 */
const { uniq } = require('../util');
const { pickTitleFromName, stripLeadingIndex } = require('../scanner');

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
function metaContent(html, key) {
  const re = new RegExp('<meta[^>]+(?:name|property)=["\']' + key + '["\'][^>]*content=["\']([^"\']*)["\']', 'i');
  let m = html.match(re);
  if (!m) {
    const re2 = new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:name|property)=["\']' + key + '["\']', 'i');
    m = html.match(re2);
  }
  return m ? decodeEntities(m[1]) : '';
}


module.exports = {
  decodeEntities, stripTags, stripTagsKeepLines, cleanDescription,
  elementInner, dataTypeTexts, SITE_NAME_RE, UI_TEXT_RE,
  normalizeSiteTitle, siteRawTitleOf, cleanTitle, isSiteName,
  cleanList, allInner, pickTitle, albumIdOf, photoIdOf, metaContent
};
