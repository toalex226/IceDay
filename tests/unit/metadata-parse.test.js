'use strict';
/**
 * L1 单元测试：元数据门面导出契约、HTML 解析、标题清洗与 Python 脚本路径校验。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const meta = require('../../src/metadata');
const { jmcomicScriptPath } = require('../../src/metadata/jm-worker');

test('src/metadata 门面保持完整 17 个导出函数', () => {
  const expected = [
    'applyMetadata', 'chapterDisplayTitle', 'chapterTitleInfo', 'cleanTitle',
    'comicFromEntry', 'decodeEntities', 'enrich', 'fetchOnline', 'guessAlbumId',
    'isSiteName', 'parse18ComicHtml', 'parseMetadataHtml', 'parsePhotoChapterHtml',
    'pickTitle', 'siteRawTitleOf', 'stopJmWorker', 'testJmLogin'
  ];
  assert.deepEqual(Object.keys(meta).sort(), expected);
});

test('decodeEntities / cleanTitle / isSiteName 基本清洗正确', () => {
  assert.equal(meta.decodeEntities('A &amp; B &lt;3 &quot;ok&quot;'), 'A & B <3 "ok"');
  assert.equal(meta.isSiteName('禁漫天堂'), true);
  assert.equal(meta.isSiteName('18comic.vip'), true);
  assert.equal(meta.isSiteName('正常作品标题'), false);
  assert.equal(meta.cleanTitle('[社团A] 标题 - 禁漫天堂'), '标题');
});

test('parse18ComicHtml 正确提取标题、标签、作者与简介', () => {
  const html = `<html><head>
    <title>[社团A (画师Bob)] 测试漫画 123456 - 禁漫天堂</title>
    <meta property="og:title" content="[社团A (画师Bob)] 测试漫画">
  </head><body>
    <h1 id="book-name">[社团A (画师Bob)] 测试漫画</h1>
    <div><span data-type="tags"><a href="/t/1">纯爱</a><a href="/t/2">中文</a></span></div>
    <div><span data-type="author"><a href="/a/1">画师Bob</a></span></div>
    <div id="intro-block"><p class="p-t-5">一段简介</p></div>
  </body></html>`;
  const parsed = meta.parse18ComicHtml(html, '123456');
  assert.equal(parsed.title, '[社团A (画师Bob)] 测试漫画');
  assert.deepEqual(parsed.tags, ['纯爱', '中文']);
  assert.deepEqual(parsed.authors, ['画师Bob']);
  assert.equal(parsed.description, '一段简介');
});

test('chapterTitleInfo 与 chapterDisplayTitle 识别章节号', () => {
  const info = meta.chapterTitleInfo('第1話 - 序章', '1', 1);
  assert.deepEqual(info, { no: '1', marker: '第1話', base: '序章' });
  const disp = meta.chapterDisplayTitle('第1話 - 序章', '1', 1, '总标题');
  assert.ok(disp.includes('第1話') && disp.includes('序章'));
});

test('jmcomicScriptPath 指向仓库内存在的 src/jmcomic_fetch.py', () => {
  const p = jmcomicScriptPath();
  assert.ok(p && fs.existsSync(p), `脚本不存在: ${p}`);
  assert.ok(p.endsWith('jmcomic_fetch.py'));
});
