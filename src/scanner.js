'use strict';

const fs = require('fs');
const path = require('path');
const { isImage, naturalCompare, idFrom, uniq, normalizePath, isAppDir, isUnder } = require('./util');
const { toSimplified } = require('./zh-convert');

const APP_ROOT = path.join(__dirname, '..');
const DUP_DIR = path.join(APP_ROOT, 'duplicates');
const DEL_DIR = path.join(APP_ROOT, 'delete');
const FAILED_DIR = path.join(APP_ROOT, 'failed');

/**
 * 软件安装目录内放的是程序文件、缓存、缩略图，不是漫画。把它们当作品收录，
 * 全选删除时会直接移走 src/、data/、public/ 导致软件损坏，必须跳过。
 * 例外：duplicates/（检视库）、delete/（回收站）、failed/（抓取失败库）里确实是漫画，照常扫描。
 * 书库根若选了软件目录本身或其父级，这种情况也能正确跳过程序目录。
 */
function isReservedAppPath(full) {
  if (!isAppDir(full)) return false;
  return !isUnder(full, DUP_DIR) && !isUnder(full, DEL_DIR) && !isUnder(full, FAILED_DIR);
}

/** Extract bracket blocks such as 【xx】, [xx], (xx). */
function bracketBlocks(name) {
  // 全角/半角括号可能混用（如「（36）」），开闭括号分别匹配。
  const re = /【([^】]*)】|\[([^\]]*)\]|[(（]([^)）]*)[)）]/g;
  const out = [];
  let m;
  while ((m = re.exec(name)) !== null) {
    out.push({ text: m[1] ?? m[2] ?? m[3] ?? '', start: m.index, end: re.lastIndex });
  }
  // 文件夹名偶尔漏掉右括号（如「[中國翻訳85345」）：把末尾未闭合的括号内容也当标签，
  // 否则它会被当成作品名的一部分。
  const tail = String(name || '').replace(/(?:[A-Za-z]{0,4}[-_]?)?\d{5,9}\s*$/, '');
  const open = /[\[【(（]([^\[\]【】()（）]*)$/.exec(tail);
  if (open) out.push({ text: open[1], start: open.index, end: tail.length });
  return out;
}

/**
 * 命名约定：下划线用来分隔「作品名里的数字」与「禁漫号」，下划线前才是真正的作品名。
 * 例：ハメられたがり 5_1496080 → 标题「ハメられたがり 5」，禁漫号 1496080。
 * 下划线后紧跟的编号即禁漫号，后面即使还有 [DL版] 之类的后缀也不属于作品名。
 */
const UNDERSCORE_CODE = /_([A-Za-z]{1,4}[-_]?\d{4,9}|\d{5,9})(?![0-9A-Za-z])/i;

function splitTitleCode(name) {
  const m = UNDERSCORE_CODE.exec(name);
  if (!m) return null;
  return { index: m.index, code: m[1].toUpperCase().replace(/_/g, '-'), end: m.index + m[0].length };
}

/** Extract a trailing "禁漫号" like JM286368 / 286368. 以末尾纯数字为准。 */
function extractCode(name) {
  const split = splitTitleCode(name);
  if (split) return split.code;
  const cleaned = name.replace(/[\[\]【】()（）]/g, ' ').trim();
  // 禁漫号是末尾数字。不要抢标题里的英文尾巴：
  // 「Belfast1241322」的编号是 1241322，而不是 FAST1241322；「Beyond Blue579338」同理。
  let m = cleaned.match(/(\d{5,9})\s*$/);
  if (m) return m[1];
  m = cleaned.match(/\bJM[-_]?(\d{4,9})\s*$/i);
  if (m) return m[1];
  // 仅保留「字母-数字」这种明确用分隔符标出的编号（如 ABC-123456）。
  m = cleaned.match(/([A-Za-z]{1,4})[-_](\d{4,9})\s*$/);
  return m ? (m[1] + '-' + m[2]).toUpperCase() : '';
}

/** keepNumbers=true 时保留作品名自带的数字（下划线已明确标出禁漫号的位置）。 */
function cleanTitle(s, keepNumbers) {
  let out = s.replace(/[\[\]【】()（）]/g, ' ');
  if (!keepNumbers) out = out.replace(/JM[-_]?\d{4,9}/gi, '').replace(/\b\d{5,9}\b/g, '');
  return out.replace(/^[_\-—\s·,.、|]+|[_\-—\s·,.、|]+$/g, '').trim();
}

/** 括号块之外的文本里，明显不属于作品名的噪音（站点名 / 版本 / 翻译说明等）。 */
const NAME_NOISE_RE = /^(?:禁漫天堂|禁漫|jmcomic\d*|18comic(?:\.[a-z]+)*|nhentai|原创|原創|オリジナル|dl版|漢化|汉化|中国翻訳|中文翻訳|無修正|无修正|完結|完结|連載|连载)$/i;
/** 汉化组 / 翻译说明：包含这些字样的括号段一律忽略（汉化组名、中国翻訳等都不算作品名）。 */
const TRANSLATION_NOISE_RE = /汉化|漢化|翻译|翻譯|翻訳|中文|官中|扫图|掃圖|嵌字|修图|修圖|校对|校對|润色|潤色|字幕/i;
/** 同人展 / 批次号：如 (C79)、(C104)、(COMIC1☆13)，整段忽略。 */
const BATCH_NOISE_RE = /^(?:c\d{2,3}[a-z]?|comic\s*1(?:☆\d*)?|例大祭\d*|紅楼夢\d*|红楼梦\d*|とらまつり\d*|サンクリ\d*|コミティア\d*|m3(?:[-−]?\d+)?|砲雷撃戦!?\d*)$/i;
/** 分级 / 版本 / 类型噪音：R18、DL版、オリジナル、同人誌、全彩… 整段或独立词忽略。 */
const META_NOISE_RE = /^(?:r-?18g?|r18\+?|18\+?|18禁|成年(?:向け)?|無修正|无修正|dl版|dl|デジタル版|オリジナル|原创|原創|同人誌|同人志|同人|単行本|单行本|新装版|完結|完结|連載(?:中)?|连载(?:中)?|全彩|フルカラー(?:版)?|カラー|モノクロ|白黒|無碼|无码|有碼|有码|高清|官中|中文|中国翻訳|中文翻訳|中國翻訳|漢化|汉化|中字|字幕)$/i;
/** 刊物期号信息：标题括号里的「(COMIC X-EROS #37)」「(2024年3月号)」「(Vol.12)」等属于作品名的一部分（用户约定）。 */
const ISSUE_INFO_RE = /#\s*\d+|vol\.?\s*\d+|no\.?\s*\d+|第\s*\d+\s*[号期]|\d{4}\s*年(?:\s*\d{1,2}\s*月)?|\d{1,2}\s*月号|(?:comic|コミック|アンソロジー|magazine|anthology)[^()（）\n]*\d/i;

/** 是否只是刊物期号 / 日期信息（用于识别「作品名(杂志 #期号)」整段是作品名，不当作者段也不剥掉）。 */
function isIssueInfo(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return !!t && ISSUE_INFO_RE.test(t);
}

/** 显示名残留括号检查：允许「作品名(刊物期号)」这一种括号，其余括号都视为没清理干净。 */
function hasResidualBrackets(text) {
  const s = String(text || '');
  if (/[\[\]【】{}〔〕]/.test(s)) return true;
  const rest = s.replace(/[（(]([^()（）]*)[)）]/g, (m, inner) => (isIssueInfo(inner) ? '' : m));
  return /[\[\]【】()（）{}〔〕]/.test(rest);
}

const OPEN_BRACKETS = new Set(['[', '【', '(', '（', '{', '〔']);
const CLOSE_BRACKETS = new Set([']', '】', ')', '）', '}', '〕']);
const TITLE_TRIM_RE = /^[\s_\-—·,.、|]+|[\s_\-—·,.、|]+$/g;

/** 归一化名字用于比较：忽略大小写/全半角/空白/标点括号。 */
function nameKey(s) {
  return String(s || '').normalize('NFKC').toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[()[\]{}【】（）〔〕·・.,，、_\-—~～!！?？"'“”‘’:：;；/\\|&＆+＋]/g, '');
}

/**
 * 把名字切成顶层段：括号块（支持嵌套与错配闭合，如 [1787 (作者)]、【中国翻訳]、[A (B]）与括号外文本。
 * 用开括号栈处理：关闭符优先与栈顶配对；若只与外层配对（内层漏闭，如「[ドラムス元老院 (ドラムス]」），
 * 则连同未闭合内层一起收掉该外层块，避免后续作品名被整串吞进块里；找不到配对开括号时同样收掉当前块
 * （错配闭合，如「【中国翻訳]」）。
 */
const BRACKET_CLOSE_OF = { '[': ']', '【': '】', '(': ')', '（': '）', '{': '}', '〔': '〕' };
const BRACKET_OPEN_OF = { ']': '[', '】': '【', ')': '(', '）': '（', '}': '{', '〕': '〔' };

/** 同一类括号的全角/半角视为可配对（「（…）」「（…)」「[…】」都算闭合），只把真正缺边/错位的串判为未闭合。 */
function bracketMatches(open, close) {
  if (open === '[' || open === '【') return close === ']' || close === '】';
  if (open === '(' || open === '（') return close === ')' || close === '）';
  return BRACKET_CLOSE_OF[open] === close;
}

function bracketsBalanced(s) {
  const stack = [];
  for (const ch of s) {
    if (BRACKET_CLOSE_OF[ch]) { stack.push(ch); continue; }
    if (!BRACKET_OPEN_OF[ch]) continue;
    if (!stack.length || !bracketMatches(stack[stack.length - 1], ch)) return false;
    stack.pop();
  }
  return !stack.length;
}

/**
 * 降噪（切段）前先补全原标题里没闭合的括号，让后续括号分词能正常工作：
 *  - 「括号之后一定会有一个中括号」：`[社团 (作者) 作品名…` 这类方括号未闭合、但内含已闭合圆括号组的，
 *    右方括号补在圆括号组的右括号之后（任意位置都生效，不限开头）；`[社团 (作者]` 这种内层漏闭的，先在 `]` 前补 `)`；
 *  - 末尾仍未闭合的开括号，右括号补在末尾（如 `…[中国翻訳` → `…[中国翻訳]`）；
 *  - 孤立右括号（缺左括号，如 `黑条汉化] (C91)…`）在该段文本开头补左括号；
 *  - 已经配平（全角/半角同类括号视为配对）的串原样返回，零改动。
 */
function completeTitleBrackets(raw) {
  const s = String(raw || '');
  if (!s || bracketsBalanced(s)) return s;
  const out = [];
  // innerClosedAt：直接内层「圆括号组」闭合后的输出位置，用于把外层方括号的 `]` 补在该组之后。
  const stack = [];
  const markParent = childCh => {
    const parent = stack[stack.length - 1];
    if (parent && (childCh === '(' || childCh === '（') && parent.innerClosedAt < 0) parent.innerClosedAt = out.length;
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (BRACKET_CLOSE_OF[ch]) { out.push(ch); stack.push({ ch, innerClosedAt: -1 }); continue; }
    if (!BRACKET_OPEN_OF[ch]) { out.push(ch); continue; }
    if (stack.length && bracketMatches(stack[stack.length - 1].ch, ch)) {
      const top = stack.pop();
      out.push(ch);
      markParent(top.ch);
      continue;
    }
    let k = -1;
    for (let j = stack.length - 1; j >= 0; j--) if (bracketMatches(stack[j].ch, ch)) { k = j; break; }
    if (k >= 0) {
      // 内层圆括号漏闭（如「[ドラムス元老院 (ドラムス]」）：在当前右括号之前把内层补上。
      while (stack.length - 1 > k) {
        const inner = stack.pop();
        out.push(BRACKET_CLOSE_OF[inner.ch]);
        markParent(inner.ch);
      }
      stack.pop();
      out.push(ch);
      markParent(ch);
      continue;
    }
    // 孤立右括号：缺左括号时，在这一段文本（到空白或括号为止）开头补上对应的左括号。
    let start = out.length;
    while (start > 0 && !/[\s\[\]【】()（）{}〔〕]/.test(out[start - 1])) start--;
    out.splice(start, 0, BRACKET_OPEN_OF[ch]);
    out.push(ch);
  }
  if (stack.length) {
    const inserts = [];
    stack.forEach((op, depth) => {
      const isSquare = op.ch === '[' || op.ch === '【';
      inserts.push({ at: (isSquare && op.innerClosedAt >= 0) ? op.innerClosedAt : out.length, depth, close: BRACKET_CLOSE_OF[op.ch] });
    });
    // 同一插入点：外层先插、内层后插（splice 同位置后插者在前），保证嵌套闭合顺序是 `)]` 而不是 `])`。
    inserts.sort((a, b) => b.at - a.at || a.depth - b.depth);
    for (const ins of inserts) out.splice(ins.at, 0, ins.close);
  }
  return out.join('');
}

function splitNameSegments(raw) {
  const s = completeTitleBrackets(String(raw || ''));
  const segs = [];
  let text = '';
  let start = -1;
  let stack = [];
  const PAIR = { ']': '[', '】': '【', ')': '(', '）': '（', '}': '{', '〕': '〔' };
  const closeAt = i => {
    segs.push({ type: 'block', text: s.slice(start + 1, i), raw: s.slice(start, i + 1) });
    start = -1; text = ''; stack = [];
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (!stack.length) {
      if (OPEN_BRACKETS.has(ch)) {
        if (text.trim()) segs.push({ type: 'text', text });
        text = '';
        start = i; stack = [ch];
      } else {
        text += ch;
      }
      continue;
    }
    if (OPEN_BRACKETS.has(ch)) { stack.push(ch); continue; }
    if (CLOSE_BRACKETS.has(ch)) {
      if (stack[stack.length - 1] === PAIR[ch]) {
        stack.pop();
        if (!stack.length) closeAt(i);
        continue;
      }
      closeAt(i);
      continue;
    }
  }
  if (stack.length && start >= 0) {
    segs.push({ type: 'block', text: s.slice(start + 1), raw: s.slice(start) });
  } else if (text.trim()) {
    segs.push({ type: 'text', text });
  }
  return segs;
}

/** 整段是否只是噪音（汉化组 / 批次号 / R18 / 版本 / 纯数字）。 */
function isNoiseSegment(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim().replace(TITLE_TRIM_RE, '');
  if (!t) return true;
  if (NAME_NOISE_RE.test(t) || META_NOISE_RE.test(t)) return true;
  if (BATCH_NOISE_RE.test(t)) return true;
  if (TRANSLATION_NOISE_RE.test(t)) return true;
  // 分集规范显示名「原标题（第N話）」里的（第N話）是话序标记，不是原作/标签。
  if (/^第\s*\d+\s*[話话章回卷]$/.test(t)) return true;
  // 独立的长数字（5~9 位，等同禁漫号形态）才是噪音；标题里的「2」「2015」要保留。
  if (/^\d{5,9}$/.test(t)) return true;
  return false;
}

function escapeRe(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 名字比较键（简繁归一版）：只用于匹配，不改写展示值（如 大槍葦人=大枪苇人、鬱村=郁村）。 */
function simNameKey(s) {
  return toSimplified(nameKey(s));
}

/** 作者名归一化后的键：支持数组与「A、B」写法，过短碎片丢弃。 */
function authorKeys(authors) {
  const out = [];
  for (const a of Array.isArray(authors) ? authors : []) {
    for (const part of String(a || '').split(/[、,，]/)) {
      const k = simNameKey(part);
      if (k.length >= 2) out.push(k);
    }
  }
  return out;
}

/** 段落与抓取到的作者比对：完全相等，或（较长名字时）互相包含。 */
function textMatchesAuthor(text, keys) {
  const k = simNameKey(text);
  if (!k) return false;
  for (const ak of keys) {
    if (k === ak) return true;
    if (ak.length >= 4 && k.includes(ak)) return true;
    if (k.length >= 4 && ak.includes(k)) return true;
  }
  return false;
}

/** 提取括号块内嵌套的括号内容，如「1787 (マカロニandチーズ)」→「マカロニandチーズ」。 */
function blockInnerTexts(text) {
  const out = [];
  const re = /[（(]([^()（）]+)[)）]/g;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    const t = String(m[1]).replace(/\s+/g, ' ').trim();
    if (t) out.push(t);
  }
  return out;
}

/**
 * 去掉正文开头独立的期数/序号（1~4 位纯数字 + 分隔符）。
 * 例：「41 母さんはホームヘルパー…」→「母さんはホームヘルパー…」。
 * 只剥「开头且后面还有文字」的情况；末尾数字（ハメられたがり 2）、紧贴文字的数字（20年分…）、
 * 5 位以上编号都不动。
 */
function stripLeadingIndexNumber(t) {
  const s = String(t || '').trim();
  const m = s.match(/^(\d{1,4})[\s\u3000.、_-]+(.+)$/);
  if (!m) return s;
  const rest = m[2].replace(TITLE_TRIM_RE, '').trim();
  if (rest.length >= 2 && /[^\d\s]/.test(rest)) return rest;
  return s;
}

/** 括号外文本：去编号、按空白词过滤噪音（R18 / C79 / 中国翻訳 / 汉化…）。 */
function cleanPlainPart(text, code) {
  let t = String(text || '').replace(/[\[\]【】()（）{}〔〕]/g, ' ').replace(/\s+/g, ' ').trim();
  if (code) t = t.replace(new RegExp(escapeRe(code), 'gi'), ' ');
  const toks = t.split(' ').filter(tok => {
    const k = tok.replace(TITLE_TRIM_RE, '');
    return k && !isNoiseSegment(k);
  });
  // 开头单独的 1~4 位数字多半是期数/序号（如「41 母さんは…」），不算标题词元。
  if (toks.length > 1 && /^\d{1,4}$/.test(toks[0])) toks.shift();
  return stripLeadingIndexNumber(toks.join(' ').replace(TITLE_TRIM_RE, '').trim());
}

/** 括号内文本：只去禁漫号与首尾分隔符，保留内部标点。 */
function cleanBlockPart(text, code) {
  let t = String(text || '').replace(/\s+/g, ' ').trim();
  if (code) t = t.replace(new RegExp(escapeRe(code), 'gi'), ' ');
  return t.replace(TITLE_TRIM_RE, '').replace(/\s+/g, ' ').trim();
}

/**
 * 从文件夹名 / 站点标题里取「真正的作品名」。
 *
 * 命名约定：一系列括号标签（汉化组、同人展届数、同人社团+作者、版本、翻译说明…）之后是
 * 作品名，最后跟禁漫号。例：
 *   （ESTEST个人汉化）(C104) [超斬開 (TER)] オナホ売りの少女2 ～わるい子とパパのエロい漫画～ (オリジナル) [DL版] [中国翻訳]618802
 *   → 作品名「オナホ売りの少女2 ～わるい子とパパのエロい漫画～」，禁漫号 618802。
 *
 * 规则：
 *  - 含「汉化 / 翻訳 / 中文」等字样的括号段是汉化组/翻译说明，忽略；
 *  - (C79)/(C104) 等批次号、R18/DL版/オリジナル 等分级版本噪音，忽略；
 *  - 剩下的括号段里，若某段（或其嵌套括号内容）与抓取到的作者名匹配，该段是作者/社团段，排除；
 *  - 括号外的主标题（如「作画崩壊」「PT&NS」）优先；没有时再从剩余括号段里取最长的；
 *  - 例：[古月个人汉化] (C79) [1787 (マカロニandチーズ)] R18 (パンティ&ストッキングwithガーターベルト)【中国翻訳]1196139
 *    → 作者是 マカロニandチーズ，作品名取 パンティ&ストッキングwithガーターベルト。
 */
const KANA_RE = /[\u3040-\u30ff\u31f0-\u31ff]/;
const HAN_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/** 两个标题候选之间的括号段是否是「标题分界」：汉化组/版本噪音、含假名或汉字的名字块、
 *  带嵌套括号的「社团 (作者)」块。像「爆乳（Mcup）ギャルが…」这种被尺码小括号拆开的
 *  同一日文标题不算分界，避免把片段误当成中文标题。 */
function isTitleBoundaryBlock(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return false;
  if (isNoiseSegment(t)) return true;
  if (KANA_RE.test(t) || HAN_RE.test(t)) return true;
  if (/[（(][^()（）]+[)）]/.test(t)) return true;
  return false;
}

/** 括号外候选里同时有中文标题与日文原标题时：中文做主标题、日文做副标题。
 *  中文候选至少 3 个字，或两候选之间隔着真正的标题分界括号块，才承认是一对双语标题。 */
function pickBilingualPair(plain, segs) {
  const jp = plain.filter(p => KANA_RE.test(p.text));
  const zh = plain.filter(p => !KANA_RE.test(p.text) && HAN_RE.test(p.text));
  if (!jp.length || !zh.length) return null;
  const longest = arr => arr.slice().sort((a, b) => b.length - a.length)[0] || '';
  const bestJp = longest(jp.map(p => p.text));
  const bestZh = longest(zh.map(p => p.text));
  if (!bestJp || !bestZh || bestJp === bestZh) return null;
  const z = zh.find(p => p.text === bestZh), j = jp.find(p => p.text === bestJp);
  const lo = Math.min(z.idx, j.idx), hi = Math.max(z.idx, j.idx);
  let boundary = false;
  for (let i = lo + 1; i < hi; i++) {
    if (segs[i].type === 'block' && isTitleBoundaryBlock(segs[i].text)) { boundary = true; break; }
  }
  if ([...bestZh].length < 3 && !boundary) return null;
  return { title: bestZh, altTitle: bestJp };
}

/**
 * 从文件夹名 / 站点标题里取「真正的作品名」与双语副标题。
 * 返回 { title, altTitle }：title 为界面主标题（有双语时优先中文），altTitle 为日文原标题（无则空）。
 * 其余规则同原 pickTitleFromName：括号外主标题优先，作者/汉化组/版本括号段排除，严格模式宁缺勿滥。
 */
function pickTitlesFromName(raw, code, opts = {}) {
  const c = String(code || '').trim();
  const aKeys = authorKeys(opts && opts.authors);
  const segs = splitNameSegments(raw);
  const plain = [], blockTitles = [], authorLike = [];
  let authorMatched = false; // 是否确实识别并排除了一个作者/社团括号段（严格模式判断可信度用）
  for (let idx = 0; idx < segs.length; idx++) {
    const seg = segs[idx];
    if (seg.type === 'text') {
      const t = cleanPlainPart(seg.text, c);
      // 括号外的整段文本若正好等于作者名（如「NovemberRain 【警告】作品名」），它是作者不是作品名。
      if (t && aKeys.length && aKeys.includes(simNameKey(t))) {
        authorMatched = true;
        continue;
      }
      // 整段只剩数字（如括号后紧贴的「9519」编号）不算标题；标题里的「2」「2015」是词元，不受影响。
      if (t && t.length >= 2 && !/^\d+$/.test(t) && !isNoiseSegment(t)) plain.push({ text: t, idx });
      continue;
    }
    const content = String(seg.text || '').replace(/\s+/g, ' ').trim();
    if (!content || /^\d+$/.test(content) || isNoiseSegment(content)) continue;
    const inners = blockInnerTexts(content);
    // 「社团 (作者)」段里外层社团名与内层作者名任一命中作者都算作者段；
    // 外层命中用「括号前文本」比对，避免「鬱村(鬱)」这种外简内异写法（郁村 vs 鬱村）漏判。
    const outerText = content.split(/[（(]/)[0].trim();
    if (aKeys.length && (textMatchesAuthor(content, aKeys) || (outerText.length >= 2 && textMatchesAuthor(outerText, aKeys))
      || inners.some(x => textMatchesAuthor(x, aKeys)))) {
      authorMatched = true;
      continue;
    }
    if (inners.length) {
      // 「作品名(刊物期号)」结构：如「[ヨゴレタカノジョ(COMIC X-EROS #37)]」，
      // 刊物期号属于作品名的一部分，整段（连同期号括号）作为标题候选，不是「社团 (作者)」作者段。
      if (inners.some(x => isIssueInfo(x)) && !inners.some(x => isNoiseSegment(x))) {
        const t = cleanBlockPart(content, c);
        if (t && t.length >= 2 && !isNoiseSegment(t)) blockTitles.push(stripLeadingIndexNumber(t));
        continue;
      }
      if (inners.every(x => isNoiseSegment(x))) continue;
      // 「社团 (作者)」结构：有作者名时已精确命中；没有作者名时先按作者块降权。
      authorLike.push(cleanBlockPart(content, c));
      continue;
    }
    const t = cleanBlockPart(content, c);
    if (t && t.length >= 2 && !isNoiseSegment(t)) blockTitles.push(stripLeadingIndexNumber(t));
  }
  const pickLongest = arr => arr.slice().sort((a, b) => b.length - a.length)[0] || '';
  // 括号外的主标题优先（[汉化] [社团 (作者)] 作品名 (原作) → 作品名）。
  if (plain.length) {
    const pair = pickBilingualPair(plain, segs);
    if (pair) return pair;
    return { title: pickLongest(plain.map(p => p.text)), altTitle: '' };
  }
  if (blockTitles.length) {
    // 严格模式（自动改名/写回标题用）：没有括号外主标题时，只有「括号段里出现多个不同候选」
    // 或「根本没有识别到作者段来排除」都说明拿不准哪个才是作品名。
    // 宁可放弃命名（保留原目录名/原标题），也不要猜错。
    if (opts && opts.strict) {
      const uniqTitles = [...new Set(blockTitles)];
      if (uniqTitles.length !== 1) return { title: '', altTitle: '' };
      if (!authorMatched) return { title: '', altTitle: '' };
      return { title: uniqTitles[0], altTitle: '' };
    }
    return { title: pickLongest(blockTitles), altTitle: '' };
  }
  // 严格模式绝不把作者/社团名当作品名：没有可信主标题就返回空。
  if (opts && opts.strict) return { title: '', altTitle: '' };
  // 没有更好选择时才退回「社团 (作者)」块，避免整部作品无标题可显示（仅展示用宽松模式）。
  // 「社团 (41)」里的纯数字是期数/序号，不能当标题；只保留社团名。
  const like = authorLike.map(x => {
    const stripped = String(x || '')
      .replace(/\s*[（(]\s*\d{1,4}\s*[)）]\s*$/g, '')
      .replace(TITLE_TRIM_RE, '').trim();
    return stripLeadingIndexNumber(stripped);
  }).filter(x => x && x.length >= 2 && !/^\d+$/.test(x) && !isNoiseSegment(x));
  if (like.length) return { title: pickLongest(like), altTitle: '' };
  return { title: '', altTitle: '' };
}

/** 兼容旧调用：只取主标题。 */
function pickTitleFromName(raw, code, opts = {}) {
  return pickTitlesFromName(raw, code, opts).title;
}

/**
 * 作品名后面紧跟的括号内容 = 原作名（约定：`作品名 (原作) [翻译/版本噪声]`）。
 * 只取「括号外主标题」之后、非汉化/版本/期号噪音的第一个括号段，返回清好的名字；拿不准返回 []。
 */
function titleWorkNames(raw, code) {
  const c = String(code || '').trim();
  const segs = splitNameSegments(raw);
  let seenTitle = false;
  for (const seg of segs) {
    if (seg.type === 'text') {
      if (seenTitle) continue;
      const t = cleanPlainPart(seg.text, c);
      if (t && t.length >= 2 && !/^\d+$/.test(t) && !isNoiseSegment(t)) seenTitle = true;
      continue;
    }
    if (!seenTitle) continue;
    const content = String(seg.text || '').replace(/\s+/g, ' ').trim();
    if (!content || /^\d+$/.test(content) || isNoiseSegment(content)) continue;
    if (blockInnerTexts(content).length || isIssueInfo(content)) continue;
    const t = cleanBlockPart(content, c);
    if (t && t.length >= 2 && !isNoiseSegment(t)) return [t];
  }
  return [];
}

/** 旧版标题提取：只供 repairTitle 的存量书名自愈沿用，避免新解析规则在启动时批量改写旧标题。 */
function pickTitleFromNameLegacy(raw, code) {
  const blocks = bracketBlocks(raw);
  const parts = [];
  let pos = 0;
  for (const b of blocks) {
    if (b.start > pos) parts.push(raw.slice(pos, b.start));
    pos = b.end;
  }
  if (pos < raw.length) parts.push(raw.slice(pos));
  const codeRe = code ? new RegExp(code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null;
  const candidates = parts.map(s => {
    let t = cleanTitle(s, false);
    if (codeRe) t = t.replace(codeRe, ' ');
    t = t.replace(/^[\s_\-—·,.、|]+|[\s_\-—·,.、|]+$/g, '').replace(/\s+/g, ' ').trim();
    return t;
  }).filter(t => t && t.length >= 2 && !/^\d+$/.test(t) && !NAME_NOISE_RE.test(t));
  if (!candidates.length) return '';
  candidates.sort((a, b) => b.length - a.length);
  return candidates[0];
}

/** repairTitle 用的旧版解析结果（字段集与原 parseFolderName 一致）。 */
function legacyFolderMeta(folderName) {
  const raw = String(folderName || '');
  const split = splitTitleCode(raw);
  const code = split ? split.code : extractCode(raw);
  const title = pickTitleFromNameLegacy(raw, code) || cleanTitle(raw) || raw;
  const allBracketTexts = uniq(bracketBlocks(raw).map(b => cleanTitle(b.text)).filter(Boolean));
  const bracketTags = allBracketTexts.filter(t => t.length <= 20);
  return { title, code, bracketTags, allBracketTexts, folderName: raw };
}

function parseFolderName(folderName, opts = {}) {
  const raw = String(folderName || '');
  const split = splitTitleCode(raw);
  const code = split ? split.code : extractCode(raw);
  const picked = pickTitlesFromName(raw, code, opts);
  // 分集目录命名规则为「原标题_第N話_禁漫号」：中间的 _第N話 是话序标记，不属于作品名。
  const stripChapter = s => String(s || '').replace(/_\s*第\s*\d+\s*[話话章回卷]\s*$/, '').trim();
  const title = stripChapter(picked.title) || cleanTitle(raw) || raw;
  const altTitle = stripChapter(picked.altTitle);
  const allBracketTexts = uniq(bracketBlocks(raw).map(b => cleanTitle(b.text)).filter(Boolean));
  const bracketTags = allBracketTexts.filter(t => t.length <= 20);
  return { title, altTitle, code, bracketTags, allBracketTexts, folderName: raw };
}

/** 目录里的图片文件名（自然序）。collectPages 同步/异步版共用，保证排序规则只有一份。 */
function imageNames(entries) {
  return entries.filter(e => e.isFile() && isImage(e.name) && !e.name.startsWith('.'))
    .map(e => e.name).sort(naturalCompare);
}
/** 目录里的子文件夹名（自然序），同样供同步/异步版共用。 */
function subDirNames(entries) {
  return entries.filter(e => e.isDirectory() && !e.name.startsWith('.'))
    .map(e => e.name).sort(naturalCompare);
}
/** 页列表组装规则（同步/异步共用）：同层有图片 → 「正篇」；否则每个含图子目录按自然序成一章。 */
function buildPages(dir, files, subFolders) {
  if (files.length) {
    return {
      pages: files.map(f => path.join(dir, f)),
      chapters: [{ name: '正篇', start: 0, count: files.length }]
    };
  }
  const pages = [], chapters = [];
  for (const { name, imgs } of subFolders) {
    if (!imgs.length) continue;
    chapters.push({ name, start: pages.length, count: imgs.length });
    for (const f of imgs) pages.push(path.join(dir, name, f));
  }
  return { pages, chapters };
}

/** Collect images of a comic folder, flattening chapter sub-folders when needed. */
function collectPages(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (_) { return { pages: [], chapters: [] }; }
  const files = imageNames(entries);
  const subFolders = [];
  if (!files.length) {
    for (const sub of subDirNames(entries)) {
      let subEntries;
      try { subEntries = fs.readdirSync(path.join(dir, sub), { withFileTypes: true }); } catch (_) { continue; }
      const imgs = imageNames(subEntries);
      if (imgs.length) subFolders.push({ name: sub, imgs });
    }
  }
  return buildPages(dir, files, subFolders);
}

/** collectPages 的异步版本：规则完全一致（同层图片→正篇，否则子目录按自然序分章节），
 *  只把逐层 readdir 换成 fs.promises，避免大文件夹搬运后同步走盘卡住主进程。 */
async function collectPagesAsync(dir) {
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
  catch (_) { return { pages: [], chapters: [] }; }
  const files = imageNames(entries);
  const subFolders = [];
  if (!files.length) {
    for (const sub of subDirNames(entries)) {
      let subEntries;
      try { subEntries = await fs.promises.readdir(path.join(dir, sub), { withFileTypes: true }); } catch (_) { continue; }
      const imgs = imageNames(subEntries);
      if (imgs.length) subFolders.push({ name: sub, imgs });
    }
  }
  return buildPages(dir, files, subFolders);
}

/**
 * 作品目录的轻量签名：目录自身的 mtime + 章节子目录名与 mtime。
 * 只 stat 一层，不读任何图片文件名，比 collectPages（逐页 readdir + 自然排序）便宜几个数量级。
 * 图片新增/删除会更新所在目录的 mtime，所以签名变化即可判定「这个作品需要重扫」。
 */
function folderStamp(dir) {
  let st;
  try { st = fs.statSync(dir); } catch (_) { return ''; }
  let out = String(st.mtimeMs);
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      let sub;
      try { sub = fs.statSync(path.join(dir, e.name)); } catch (_) { continue; }
      out += '|' + e.name + ':' + sub.mtimeMs;
    }
  } catch (_) {}
  return out;
}

/** 目录签名索引：{ 路径小写: 签名 }，刷新时据此跳过未变化的作品。 */
function loadScanIndex(store) { return store.data.scanIndex || (store.data.scanIndex = {}); }

/** 该目录按 collectPages 的规则是否能扫出图片：自身有图，或下一层子目录里有图。 */
function dirHasPages(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return false; }
  if (entries.some(e => e.isFile() && isImage(e.name) && !e.name.startsWith('.'))) return true;
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    try {
      const sub = fs.readdirSync(path.join(dir, e.name), { withFileTypes: true });
      if (sub.some(x => x.isFile() && isImage(x.name) && !x.name.startsWith('.'))) return true;
    } catch (_) {}
  }
  return false;
}

/**
 * 子文件夹名看起来是「一话 / 一卷」而不是独立作品（第01话、第1話、ch01、ep01、part 1…）。
 * 作品目录下全是这种子目录时，应按「一部作品的分话」交给 collectPages 生成 chapters，
 * 不能把每个分话文件夹都当成独立作品（否则扫描/抓取会按分话逐个去搜元数据）。
 */
function isChapterFolderName(name) {
  const s = String(name || '').trim();
  if (!s) return false;
  return /^(?:第\s*[0-9０-９零一二三四五六七八九十百千]+\s*[话話集章回卷]|ch(?:apter)?[\s._-]*\d+|ep(?:isode)?[\s._-]*\d+|part[\s._-]*\d+)$/i.test(s);
}

/**
 * One level of sub folders under root; folders containing images count as a comic.
 * opts.scanIndex：传入后，签名未变且已有记录的目录直接复用上次的页数据，跳过 collectPages。
 *
 * 合集容器识别：某个顶层大文件夹下若存在 ≥2 个各自含图片的子文件夹，
 * 则不再把大文件夹当成一部作品（collectPages 原本会把子文件夹当成章节拼在一起），
 * 而是把每个子文件夹分别识别成一部作品，并返回 bundles[] 描述，
 * 由调用方创建/更新「以大文件夹名字命名」的合集。大文件夹自身的散图忽略。
 */
function scanRoot(root, opts = {}) {
  const abs = normalizePath(root);
  const errors = [];
  const entries = [];
  const bundles = [];
  if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    return { entries, errors: ['文件夹不存在或不是有效目录：' + root], bundles };
  }
  // 整个软件安装目录（或它的程序子目录）不能作为书库：下面的 collectPages 会把
  // src/、data/thumbs/、public/ 里的图标与缓存图当漫画页，删除时会移走程序文件。
  if (isReservedAppPath(abs)) {
    return { entries, errors: ['这是软件程序目录，不能添加为漫画书库'], bundles };
  }
  let dirs;
  try {
    dirs = fs.readdirSync(abs, { withFileTypes: true })
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .map(e => e.name).sort(naturalCompare);
  } catch (e) { return { entries, errors: [e.message], bundles }; }

  const scanIndex = opts.scanIndex || null;
  const known = opts.known || null; // Map<pathLower, comic>：已有记录，供命中缓存时复用派生字段
  const freshIndex = {};
  const cacheKey = p => String(p).replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();

  /** 扫一个「作品文件夹」：命中签名缓存直接复用，否则 collectPages + parseFolderName。 */
  const scanWorkDir = (full, name) => {
    const key = cacheKey(full);
    const stamp = folderStamp(full);
    const prev = scanIndex && scanIndex[key];
    if (prev && prev.stamp === stamp && known && known.has(key)) {
      const c = known.get(key);
      freshIndex[key] = prev;
      return {
        id: c.id, path: full, folderName: name,
        title: c.title, altTitle: c.altTitle || '', code: c.code, bracketTags: c.bracketTags || [],
        cover: c.cover || '', pageCount: c.pageCount || 0,
        pages: [], chapters: c.chapters || [], cached: true
      };
    }
    const { pages, chapters } = collectPages(full);
    if (!pages.length) return null;
    const meta = parseFolderName(name);
    freshIndex[key] = { stamp };
    return {
      id: idFrom(full.toLowerCase()),
      path: full,
      folderName: name,
      title: meta.title,
      altTitle: meta.altTitle || '',
      code: meta.code,
      bracketTags: meta.bracketTags,
      cover: pages[0],
      pageCount: pages.length,
      pages,
      chapters
    };
  };

  for (const name of dirs) {
    const full = path.join(abs, name);
    // 程序目录（软件安装目录内）一律跳过：里面的图片是图标/缩略图/缓存，不是漫画
    if (isReservedAppPath(full)) continue;
    let subNames;
    try {
      subNames = fs.readdirSync(full, { withFileTypes: true })
        .filter(e => e.isDirectory() && !e.name.startsWith('.'))
        .map(e => e.name).sort(naturalCompare);
    } catch (_) { subNames = []; }

    // 大文件夹 + 多个含图片的小文件夹 = 合集容器：小文件夹各自成作品，大文件夹做合集名。
    // 例外：子文件夹全是「第01话 / ch01 / ep01」这类分话命名时，是同一部作品的分话，不是多部作品。
    if (subNames.length >= 2 && !subNames.every(isChapterFolderName)) {
      const workSubs = subNames.filter(sub => {
        const subFull = path.join(full, sub);
        return !isReservedAppPath(subFull) && dirHasPages(subFull);
      });
      if (workSubs.length >= 2) {
        const bundleMeta = parseFolderName(name);
        const bundle = {
          key: cacheKey(full),
          containerPath: full,
          folderName: name,
          title: bundleMeta.title || name,
          altTitle: bundleMeta.altTitle || '',
          entryIds: []
        };
        for (const sub of workSubs) {
          const subFull = path.join(full, sub);
          const e = scanWorkDir(subFull, sub);
          if (!e) continue;
          entries.push(e);
          bundle.entryIds.push(e.id);
        }
        if (bundle.entryIds.length >= 2) bundles.push(bundle);
        continue;
      }
    }

    const e = scanWorkDir(full, name);
    if (e) entries.push(e);
  }
  if (scanIndex) opts.onIndex && opts.onIndex(freshIndex);
  // Root itself may be a single comic folder.
  if (!entries.length && !bundles.length) {
    const { pages, chapters } = collectPages(abs);
    if (pages.length) {
      const meta = parseFolderName(path.basename(abs));
      entries.push({
        id: idFrom(abs.toLowerCase()), path: abs, folderName: path.basename(abs),
        title: meta.title, altTitle: meta.altTitle || '', code: meta.code, bracketTags: meta.bracketTags,
        cover: pages[0], pageCount: pages.length, pages, chapters
      });
    }
  }
  return { entries, errors, bundles };
}

/** Directory picker data: parent, current and child directories. */
function browseFolders(input) {
  let base = normalizePath(input || '');
  if (!base) {
    if (process.platform === 'win32') {
      const drives = [];
      for (let i = 67; i <= 90; i++) {
        const d = String.fromCharCode(i) + ':\\';
        try { if (fs.existsSync(d)) drives.push(d); } catch (_) {}
      }
      return { current: '', parent: '', dirs: drives.map(d => ({ name: d, path: d })), root: true };
    }
    base = process.env.HOME || '/';
  }
  if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) {
    return { current: '', parent: '', dirs: [], root: true, error: '目录不存在' };
  }
  const dirs = [];
  try {
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const p = path.join(base, e.name);
      try { fs.readdirSync(p); } catch (_) { continue; }
      dirs.push({ name: e.name, path: p });
    }
  } catch (e) { return { current: base, parent: path.dirname(base), dirs: [], error: e.message }; }
  dirs.sort((a, b) => naturalCompare(a.name, b.name));
  const parent = path.dirname(base);
  return { current: base, parent: parent === base ? '' : parent, dirs, root: false };
}

/** 标题词元比较用的键：忽略大小写与首尾分隔符。 */
function tokenKey(s) {
  return String(s || '').toLowerCase().replace(/^[\s_\-—·,.、|]+|[\s_\-—·,.、|]+$/g, '');
}

/**
 * 修复旧版写进标题里的括号标签 / 禁漫号。
 * 只删除能从文件夹名括号中「证实」是标签的词，不推翻已经正确的书名；
 * 只有纯编号标题（旧版把禁漫号当书名）才整体替换。
 */
function repairTitle(title, folderName) {
  const raw = String(title || '').replace(/\s+/g, ' ').trim();
  // 沿用旧版解析（不用新 pickTitleFromName）：启动自愈只做小范围历史修复，
  // 不能因新规则把库里 100+ 个旧书名在两套规则间来回改写。
  const meta = legacyFolderMeta(folderName);
  if (!raw || !meta.title || raw === meta.title) return raw;

  // 旧版把禁漫号 / v2 / 435 这类编号当成了书名。
  if (/^(?:[A-Za-z]{1,4})?\d{1,9}$/i.test(raw.replace(/\s+/g, ''))) {
    const tags = meta.allBracketTexts || [];
    const low = meta.title.toLowerCase();
    const hits = tags.filter(t => t && low.includes(t.toLowerCase()));
    // 「[作者][作品名]编号」没有括号外文本时，取最长的括号段当作品名。
    const best = hits.length >= 2 ? hits.slice().sort((a, b) => b.length - a.length)[0] : meta.title;
    return /^\d+$/.test(best) ? raw : best;
  }

  const drop = new Set();
  for (const tag of meta.allBracketTexts || []) {
    for (const tok of String(tag).split(/\s+/)) {
      if (tok.length < 2 || /^\d+$/.test(tok)) continue;
      // 这个名字本身也含有该词，说明它可能不是标签，不能删。
      if (meta.title.toLowerCase().includes(tok.toLowerCase())) continue;
      drop.add(tokenKey(tok));
    }
  }
  let out = raw.split(' ').filter(t => t && !drop.has(tokenKey(t))).join(' ');
  if (meta.code) {
    // 只剥掉标题末尾的禁漫号，避免误伤标题内部的数字。
    const re = new RegExp(meta.code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'i');
    out = out.replace(re, ' ');
  }
  out = out.replace(/\s+/g, ' ').replace(/^[\s_\-—·,.、|]+|[\s_\-—·,.、|]+$/g, '').trim();
  if (!out) return meta.title;
  if (out.length < 2) return meta.title;
  // 删完只剩英文/数字碎片（如 aiwei、1280x），说明删过头了，用解析结果。
  if (/^[A-Za-z0-9]+$/.test(out) && meta.title.length > out.length) return meta.title;
  return out;
}

module.exports = { parseFolderName, pickTitleFromName, pickTitlesFromName, titleWorkNames, completeTitleBrackets, repairTitle, stripLeadingIndexNumber, collectPages, collectPagesAsync, folderStamp, loadScanIndex, scanRoot, browseFolders, nameKey, simNameKey, splitNameSegments, isNoiseSegment, isIssueInfo, hasResidualBrackets, isChapterFolderName };
