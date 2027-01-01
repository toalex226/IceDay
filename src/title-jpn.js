'use strict';

/**
 * 日文名清洗（纯函数、无依赖、可单独测试）。
 *
 * 目标：把 E-Hentai 的 title_jpn 洗成「可以直接当作品名」的日文标题，
 * 同时严守「必须保证保留正确名字」：只做删减（白名单括号 / 末尾禁漫号 / 首尾分隔符），
 * 绝不改写字符、不重排、不动内部数字与标点，清洗结果必须仍是原标题的连续子串。
 */

const KANA_RE = /[\u3040-\u30ff\u31f0-\u31ff]/;
const EDGE_SEP_RE = /^[\s\u3000_\-—–·,.、|]+|[\s\u3000_\-—–·,.、|]+$/g;

/** 白名单：这些括号内容是明确的版本 / 语言 / 状态噪声，可以整块删除。 */
const NOISE_BRACKET_RES = [
  /^(?:dl版|ダウンロード版|電子版|電子書籍版|digital\s*edition|dl)$/i,
  /^(?:カラー版|カラー|フルカラー|モノクロ版?|白黒版?|グレースケール版?)$/i,
  /^(?:中国翻訳|中国翻譯|中文翻訳|中文翻譯|漢化|汉化|中文|中国語|中国語版|翻訳|翻译)$/i,
  /^(?:無修正|無修正版|修正版|モザイク修正|無修正モザイク)$/i,
  /^(?:進行中|連載中|連載|完結|完結済み?|完結版|短編|読み切り|読みきり)$/i,
  /^(?:同人cg集|同人cg|同人誌|同人漫画|商業誌|商業漫画|cg集|成年向け|r-?18)$/i,
  /^(?:オリジナル|原创|原創|アンソロジー|アンソロ|アンソロジーコミック)$/i,
  /^(?:日本語|日本語版|英語|英語版|英訳)$/i
];

function isNoiseBracket(inner) {
  const s = String(inner || '').replace(/\s+/g, ' ').trim();
  if (!s) return false;
  return NOISE_BRACKET_RES.some(re => re.test(s));
}

function charLen(s) { return Array.from(String(s || '')).length; }

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/**
 * 只从首尾剥离：前缀 [作者] / 【作者】 标签，以及首尾白名单噪声括号块。
 * 只删两端 → 结果必然仍是原标题的连续子串；中间的括号块（无论是否白名单）一律保留，
 * 宁可少删也绝不破坏「保留正确名字」的最后一道闸。
 */
function stripBracketsAndPrefix(s) {
  let out = String(s || '').trim();
  for (let guard = 0; guard < 8; guard++) {
    let changed = false;
    // 前缀作者 / 社团标签：[作者] 作品名、[circle (artist)] 作品名、［作者］。
    const lead = /^(?:\[([^\]]{1,80})\]|【([^】]{1,80})】|［([^］]{1,80})］)\s*/.exec(out);
    if (lead) {
      out = out.slice(lead[0].length);
      changed = true;
    } else {
      // 前缀白名单噪声括号（如 (同人CG集) / (カラー版)）。
      const leadParen = /^[(（]([^)）]{1,80})[)）]\s*/.exec(out);
      if (leadParen && isNoiseBracket(leadParen[1])) {
        out = out.slice(leadParen[0].length);
        changed = true;
      }
    }
    if (changed) continue;
    // 尾部白名单噪声括号块（可连续多个，如 [DL版] [中国翻訳]）。
    const tail = /\s*(?:\[([^\]]{1,80})\]|【([^】]{1,80})】|［([^］]{1,80})］|[(（]([^)）]{1,80})[)）])\s*$/.exec(out);
    if (tail) {
      const inner = tail[1] !== undefined ? tail[1] : tail[2] !== undefined ? tail[2] : tail[3] !== undefined ? tail[3] : tail[4];
      if (isNoiseBracket(inner)) {
        out = out.slice(0, tail.index);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return out;
}

/**
 * @param {string} raw title_jpn 原始值
 * @param {{code?:string, fallbackTitle?:string}} options
 * @returns {{title:string, changed:boolean, reason:string, usable:boolean}}
 *   usable：title 是否是可采用的日文标题（含本来就干净、无需清洗的 unchanged 标题）；
 *   changed 只表示是否发生了删减，不能用它判断标题是否可用。
 */
function japaneseTitleOf(raw, options = {}) {
  const original = String(raw == null ? '' : raw).trim();
  const fallback = String(options.fallbackTitle == null ? '' : options.fallbackTitle).trim();
  const fail = (reason, title = fallback) => ({ title: title || fallback, changed: false, reason, usable: false });

  // 空或纯符号（没有任何文字）：不改名。
  if (!original) return fail('no-japanese-title');
  // 纯数字或纯编号标题一律不认（必须先于「无文字」判断，才能给出 code-only）。
  const compact = original.replace(/\s+/g, '');
  if (/^\d+$/.test(compact) || /^[A-Za-z]{1,4}[-_]?\d{3,10}$/.test(compact)) {
    return fail('code-only');
  }
  if (!/\p{L}/u.test(original)) return fail('no-japanese-title');
  if (fallback && original.normalize('NFKC').toLowerCase() === fallback.normalize('NFKC').toLowerCase()) {
    return fail('no-japanese-title');
  }

  let base = original;
  // 双语标题：取含假名的一段。段数不对 / 两段都含或都不含假名时原样返回，不劈开。
  if (/[｜|]/.test(original)) {
    const parts = original.split(/\s*[｜|]\s*/).map(x => x.trim()).filter(Boolean);
    if (parts.length !== 2) return { title: original, changed: false, reason: 'bilingual-ambiguous', usable: false };
    const jp = parts.filter(p => KANA_RE.test(p));
    const other = parts.filter(p => !KANA_RE.test(p));
    if (jp.length !== 1 || other.length !== 1) return { title: original, changed: false, reason: 'bilingual-ambiguous', usable: false };
    base = jp[0];
  }

  let cleaned = base;

  // 只剥末尾的禁漫号：用 code 精确匹配，且必须紧跟结尾（前面允许分隔符）。
  const code = String(options.code == null ? '' : options.code).trim();
  if (code) {
    const codeRe = new RegExp('[\\s\\u3000_\\-—–·]*' + escapeRe(code) + '\\s*$', 'i');
    cleaned = cleaned.replace(codeRe, '');
  }

  cleaned = stripBracketsAndPrefix(cleaned);
  // 只清首尾空白与分隔符；内部标点、全角空格、数字一概保留。
  cleaned = cleaned.replace(EDGE_SEP_RE, '');
  if (!cleaned || !/\p{L}/u.test(cleaned)) return fail('over-cleaned');

  // 过度清洗保护：清洗后 <2 字必回退；剩余不足 4 字且比原长少一半以上也回退。
  // 真实 title_jpn 常是「[作者/社团] 标题 [中国翻訳] [DL版]」，括号块本就可能比标题长，
  // 若死守「<50%」会把「[ベルエンネーア (すかいれーだー)] 地味なあの子にただ襲われたい2
  // [中国翻訳] [DL版]」这类合法标题误杀；只要标题核心本身够长就应当采用。
  const cleanedLen = charLen(cleaned);
  if (cleanedLen < 2 || (cleanedLen < 4 && cleanedLen < charLen(original) * 0.5)) {
    return { title: original, changed: false, reason: 'over-cleaned', usable: false };
  }
  // 连续子串硬保证：结果必须是原标题的连续子串（只删不改，防止全半角转换等改写混入）。
  if (!original.includes(cleaned)) {
    return { title: original, changed: false, reason: 'not-substring', usable: false };
  }
  return { title: cleaned, changed: cleaned !== original, reason: cleaned !== original ? 'ok' : 'unchanged', usable: true };
}

module.exports = { japaneseTitleOf, isNoiseBracket };
