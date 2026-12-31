/* IceDay 后端 · display-title.js（叶子模块）
 * 展示用作品名降噪：只剥括号标签与禁漫号，不碰磁盘与 store。
 */
'use strict';
const { repairTitle, pickTitleFromName, stripLeadingIndexNumber, hasResidualBrackets, simNameKey } = require('./scanner');
const { isSiteName } = require('./site-name');

/**
 * 展示用作品名：只留作品名本身，不把「_禁漫号」带进界面。
 * 抓取结果里站点标题常是「[汉化组] (Cxx) [社团 (作者)] 作品名 (原作)【中国翻訳】」格式：
 * 传入抓取到的作者名后，按作者段/作品名段区分（见 scanner.pickTitleFromName），
 * 再剥掉末尾编号。manual=true 时保留用户手填标题，不做括号解析。
 */
function displayTitleOf(title, code, authors, options = {}) {
  const raw = String(title || '').replace(/\s+/g, ' ').trim();
  if (!raw || isSiteName(raw)) return '';
  const c = String(code || '').trim();
  const strict = !!options.strict;
  let t;
  if (!options.manual && /[\[\]【】()（）{}〔〕]/.test(raw)) {
    t = pickTitleFromName(raw, c, { authors, strict });
    if (!t) {
      // 严格模式：括号标题里拿不准作品名就放弃，不拿原始字符串/旧解析硬凑一个名字。
      if (strict) return '';
      t = repairTitle(raw, '') || raw;
    }
  } else {
    t = repairTitle(raw, '') || raw;
  }
  if (c) {
    // 只剥末尾的编号后缀，避免误伤标题里的数字（repairTitle 只看文件夹名，这里按实际禁漫号再兜一层）。
    const re = new RegExp('[\\s_\\-—·]*' + c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'i');
    t = t.replace(re, '');
  }
  t = stripLeadingIndexNumber(String(t || '').replace(/^[\s_\-—·,.、|]+|[\s_\-—·,.、|]+$/g, '').trim());
  if (strict) {
    // 解析完还残留括号标签 / 纯数字 / 站点名 / 纯翻译词，都说明没抓到可信作品名：宁可不命名。
    // 唯一允许的括号是作品名后的刊物期号（如 ヨゴレタカノジョ(COMIC X-EROS #37)），属于作品名。
    if (!t || t.length < 2 || /^[A-Za-z]?\d+$/.test(t) || hasResidualBrackets(t)) return '';
    if (isSiteName(t)) return '';
    // 显示名等于作者名说明把作者段当成了作品名：宁可不命名（记入疑问清单）也不能拿作者当作品名。
    if ((Array.isArray(authors) ? authors : []).some(a => simNameKey(a) && simNameKey(a) === simNameKey(t))) return '';
    if (/^(?:汉化|漢化|翻译|翻譯|翻訳|中文|官中|中国翻訳|中文翻訳|中國翻訳|dl版|r-?18g?|無修正|无修正|オリジナル|同人誌)$/i.test(t)) return '';
  }
  return t;
}

module.exports = { displayTitleOf };
