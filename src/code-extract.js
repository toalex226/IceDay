'use strict';
/**
 * 文件夹名禁漫号提取（3~10 位）：
 *  - 早期作品是 3~4 位老编号（如「作品名_675」「作品名 8118」），新作品 7 位；
 *  - 3~4 位老编号只认写在名称最末尾的，中间的「_3000」「_0319更新」与末尾括号「(2015)」「(C104)」不当编号。
 */
const UNDERSCORE_CODE = /_([A-Za-z]{1,4}[-_]?\d{3,10}|\d{5,10})(?![0-9A-Za-z])/i;
const UNDERSCORE_CODE_TAIL = /_(\d{3,4})\s*$/;

function splitTitleCode(name) {
  let m = UNDERSCORE_CODE.exec(name);
  if (!m) m = UNDERSCORE_CODE_TAIL.exec(name);
  if (!m) return null;
  return { index: m.index, code: m[1].toUpperCase().replace(/_/g, '-'), end: m.index + m[0].length };
}

function extractCode(name) {
  const split = splitTitleCode(name);
  if (split) return split.code;
  const cleaned = String(name || '').replace(/[\[\]【】()（）]/g, ' ').trim();
  // 去掉末尾单个文字括号段（如「[DL版]」）后再看末尾数字；"(2015)" 这类整段括号会一起被去掉。
  const tailName = String(name || '').trim().replace(/\s*(?:\[[^\]]*\]|【[^】]*】|[(（][^)）]*[)）])\s*$/, '');
  // 禁漫号是末尾数字。不要抢标题里的英文尾巴（如 Belfast1241322 → 1241322）。
  let m = tailName.match(/(\d{3,10})\s*$/);
  if (m) return m[1];
  // 编号被括号包住或前面还有括号标签时，退回去掉括号后的匹配（5 位以上才认，避免年份被当编号）。
  m = cleaned.match(/(\d{5,10})\s*$/);
  if (m) return m[1];
  m = cleaned.match(/\bJM[-_]?(\d{3,10})\s*$/i);
  if (m) return m[1];
  // 仅保留「字母-数字」这种明确用分隔符标出的编号（如 ABC-123456）。
  m = cleaned.match(/([A-Za-z]{1,4})[-_](\d{3,10})\s*$/);
  return m ? (m[1] + '-' + m[2]).toUpperCase() : '';
}

module.exports = { UNDERSCORE_CODE, UNDERSCORE_CODE_TAIL, splitTitleCode, extractCode };
