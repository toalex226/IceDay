'use strict';
/** 作品条目初始化与抓取结果写回（标签规范化、读音等效扩展、标题降噪、目录重命名）。 */
const { uniq, nowISO } = require('../util');
const { pickTitleFromName, pickTitlesFromName, parseFolderName, titleWorkNames, repairTitle, stripLeadingIndexNumber, hasResidualBrackets } = require('../scanner');
const { fillAuthorsFromTitle, normalizeAuthorTagsForTitle, normalizeAuthorTags, leadingAuthorNames } = require('../author-tags');
const { renameComicFolderForFetched } = require('../comic-rename');
const { cleanDescription, isSiteName, cleanList } = require('./html-util');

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
      const mod = require('../store');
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
      const mod = require('../store');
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
    const codeTitle = key === 'title' && /^(?:JM)?[0-9]{3,10}$/i.test(String(comic.title || '').trim());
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


module.exports = {
  comicFromEntry, canonicalTagList, expandAuthorReadingAliases, cleanFetchedTitle, applyMetadata
};
