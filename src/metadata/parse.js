'use strict';
/** 站点作品页 HTML 解析：禁漫 18comic 专用解析器与通用页面元数据兜底解析器。 */
const { uniq } = require('../util');
const { softError, siteError } = require('./http');
const { decodeEntities, stripTags, stripTagsKeepLines, cleanDescription, elementInner, dataTypeTexts, siteRawTitleOf, cleanList, pickTitle, albumIdOf, metaContent } = require('./html-util');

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

module.exports = {
  guessAlbumId, ALBUM_MARK_RE, assertAlbumPage, parse18ComicHtml,
  linkTexts, labelledLinks, parseMetadataHtml
};
