'use strict';

/**
 * 合集副名字（altTitle）自动选取的唯一实现。
 *
 * 规则：合集主名只有一种语言（中文或日文）；当合集成员里存在另一种语言的名字时，
 * 按合集成员顺序（bundleIds，第 1 部起）找第一部拥有另一语言名字的作品，把那个名字
 * 填为合集副名字。只补空缺、不覆盖已有副名字；主名本身已是「中文｜日文」双语
 * （展示时自带副标题）或主名不是中文/日文时不处理。
 *
 * 本模块不依赖 store（调用方传入 getComic / store），可安全用于单元测试与只读读模型。
 */

const { splitBilingualTitle } = require('./util');

const KANA_RE = /[\u3040-\u30ff\u31f0-\u31ff]/;
const HAN_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/** 名字语言：含假名=日文 jp；无假名含汉字=中文 zh；仅拉丁字母=en；判断不出返回 ''。 */
function titleLang(text) {
  const s = String(text || '');
  if (KANA_RE.test(s)) return 'jp';
  if (HAN_RE.test(s)) return 'zh';
  return /[A-Za-z]/.test(s) ? 'en' : '';
}

/**
 * 给合集挑副名字（只读）：按成员顺序找第一部「另一语言（中文↔日文）」的名字。
 * 每部成员先看它的第二名字（altTitle），再看它的主名；找不到返回空串。
 */
function pickBundleAltTitle(bundle, getComic) {
  if (!bundle || !bundle.isBundle || typeof getComic !== 'function') return '';
  if (String(bundle.altTitle || '').trim()) return ''; // 已有副名字不覆盖
  const rawMain = String(bundle.title || '').trim();
  const bi = splitBilingualTitle(rawMain);
  if (bi.altTitle) return ''; // 主名自带「中文｜日文」双语副标题
  const main = (bi.title || rawMain).trim();
  const mainLang = titleLang(main);
  if (mainLang !== 'zh' && mainLang !== 'jp') return '';
  const want = mainLang === 'zh' ? 'jp' : 'zh';
  for (const id of (Array.isArray(bundle.bundleIds) ? bundle.bundleIds : [])) {
    const m = getComic(String(id));
    if (!m || m.isBundle) continue;
    const mb = splitBilingualTitle(m.title);
    for (const raw of [mb.altTitle || m.altTitle || '', mb.title || String(m.title || '')]) {
      const name = String(raw || '').trim().slice(0, 120);
      if (!name || name.toLowerCase() === main.toLowerCase()) continue;
      if (titleLang(name) !== want) continue;
      return name;
    }
  }
  return '';
}

/** 空缺时把副名字写入合集记录；有改动返回 true。 */
function fillBundleAltTitle(bundle, getComic) {
  const alt = pickBundleAltTitle(bundle, getComic);
  if (!alt) return false;
  bundle.altTitle = alt;
  return true;
}

/** 启动/刷新兜底：给库内所有缺副名字的合集补齐。返回本次补齐的合集数量。 */
function syncBundleAltTitles(store) {
  const getComic = id => (store && typeof store.comic === 'function' ? store.comic(id) : null);
  let n = 0;
  for (const b of (store && Array.isArray(store.comics) ? store.comics : [])) {
    if (fillBundleAltTitle(b, getComic)) n++;
  }
  return n;
}

module.exports = { titleLang, pickBundleAltTitle, fillBundleAltTitle, syncBundleAltTitles };
