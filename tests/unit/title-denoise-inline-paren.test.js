'use strict';
/**
 * 标题降噪回归：标题内紧贴正文的圆括号（偶像部!(暫) 無修正改版 / 爆乳（Mcup）ギャル…）是标题本身，
 * 不是作者/版本/翻译标签分界，不能被拆成两个候选后取最长片段。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFolderName, pickTitlesFromName, titleWorkNames } = require('../../src/scanner');
const { displayTitleOf } = require('../../src/display-title');

test('TD-01 真实报告：偶像部!(暫) 無修正改版_226784 不再截成「無修正改版」', () => {
  const folder = '偶像部!(暫) 無修正改版 [風的工房] [師走の翁] アイブカ!(仮) (無修正)_226784';
  const p = parseFolderName(folder);
  assert.equal(p.title, '偶像部!(暫) 無修正改版');
  assert.equal(p.altTitle, 'アイブカ!(仮)');
  assert.equal(p.code, '226784');
  assert.equal(displayTitleOf(folder, '226784', []), '偶像部!(暫) 無修正改版');
});

test('TD-02 标题内括号紧贴正文：爆乳（Mcup）ギャル… 保留完整标题', () => {
  const p = parseFolderName('[ぶた小屋 (ケミガワ)] 爆乳（Mcup）ギャルがオッサンとラブホで汗だくSEXする理由 [中国翻訳]_1171913');
  assert.equal(p.title, '爆乳（Mcup）ギャルがオッサンとラブホで汗だくSEXする理由');
  assert.equal(p.altTitle, '');
});

test('TD-03 括号前正文与括号后短续写同属一个标题', () => {
  const p = parseFolderName('[エイトビート (伊藤エイト)] 僕の心のNTR(ヤバイ)妄想 (僕の心のヤバイやつ) [中国翻訳]_206918');
  assert.equal(p.title, '僕の心のNTR(ヤバイ)妄想');
});

test('TD-04 日文标题后接中文译名仍识别为双语标题，不合并成一段', () => {
  const folder = '[イパルプア] （短編）大学初日からメカクレ巨乳ちゃんとホテルいってみた（表紙＋9ページ） 大学第一天就和遮眼刘海巨乳妹去开房了 [中国翻訳] [AI翻訳]_1496842';
  const p = parseFolderName(folder);
  assert.equal(p.title, '大学第一天就和遮眼刘海巨乳妹去开房了');
  assert.equal(p.altTitle, '大学初日からメカクレ巨乳ちゃんとホテルいってみた（表紙＋9ページ）');
});

test('TD-05 噪音括号、作者括号、带空格 (原作) 与原作提取保持原语义', () => {
  assert.equal(parseFolderName('作品名(無修正) [社]_123456').title, '作品名');
  assert.equal(parseFolderName('[社团B] 中文单本作品_123456').title, '中文单本作品');
  assert.equal(parseFolderName('[XX汉化组] 星夜物语 [中文]_123456').title, '星夜物语');
  const p = parseFolderName('作品名 (原作) [社]_123456');
  assert.equal(p.title, '作品名');
  assert.deepEqual(titleWorkNames('作品名 (原作) [社]_123456', '123456'), ['原作']);
  assert.deepEqual(titleWorkNames('作品名 (原作)_123456', '123456'), ['原作']);
});

test('TD-06 严格模式仍保留双语副标题，括号内含禁漫号（缺右括号）不并入标题', () => {
  const t = pickTitlesFromName('偶像部!(暫) 無修正改版 [風的工房] [師走の翁] アイブカ!(仮) (無修正)_226784', '226784', { authors: [], strict: true });
  assert.equal(t.title, '偶像部!(暫) 無修正改版');
  assert.equal(t.altTitle, 'アイブカ!(仮)');
  const broken = parseFolderName('[Temp個人翻譯][ユメジダケ]ココロミダラニソマリテ（コッコロ嚮導幼君NTRafter_1458569');
  assert.equal(broken.title, 'ココロミダラニソマリテ');
});

test('TD-07 严格模式放行标题内紧贴正文的非噪音圆括号，显示标题与抓取写回一致', () => {
  const folder = '偶像部!(暫) 無修正改版 [風的工房] [師走の翁] アイブカ!(仮) (無修正)_226784';
  assert.equal(displayTitleOf(folder, '226784', ['師走の翁'], { strict: true }), '偶像部!(暫) 無修正改版');
  assert.equal(
    displayTitleOf('爆乳（Mcup）ギャルがオッサンとラブホで汗だくSEXする理由 [中国翻訳]', '1171913', ['ケミガワ'], { strict: true }),
    '爆乳（Mcup）ギャルがオッサンとラブホで汗だくSEXする理由'
  );
  assert.equal(displayTitleOf('作品名(無修正) [社]', '123456', [], { strict: true }), '作品名');
  const { applyMetadata } = require('../../src/metadata');
  const c = { title: '旧标题', code: '226784', authors: [], tags: [], characters: [], works: [], description: '', uploader: '' };
  applyMetadata(c, {
    code: '226784', title: '偶像部!(暫) 無修正改版 [風的工房] [師走の翁] アイブカ!(仮) (無修正)',
    authors: ['師走の翁'], tags: []
  }, 'online', { replaceLists: true, overwriteText: true });
  assert.equal(c.title, '偶像部!(暫) 無修正改版');
});
