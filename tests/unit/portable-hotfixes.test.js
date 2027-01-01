'use strict';
/**
 * L1 回归测试：覆盖 v0.49 热修回收与自动抓取修复
 *  - src/metadata/online.js 正确加载 ../plugin-manager 并触发 Ehentai 回退
 *  - userFailReason 准确区分「未开启自动抓取」与「网络错误 / 需要登录」
 *  - 3~10 位禁漫号识别与括号年份/中间数字防误判
 *  - failed-counterpart 副本识别与 fsmove-rollback 删源失败回滚
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { extractCode, splitTitleCode } = require('../../src/code-extract');
const { parseFolderName } = require('../../src/scanner');
const { hasProcessedCounterpart, isUnprocessedShell } = require('../../src/failed-counterpart');
const { dirStats, settleFailedRemoveSync, settleFailedRemoveAsync } = require('../../src/fsmove-rollback');
const { userFailReason } = require('../../src/failed');
const pluginManager = require('../../src/plugin-manager');
const { enrich } = require('../../src/metadata');

test('H-01 enrich() 正确加载 ../plugin-manager 并在无禁漫号时触发回退', async () => {
  const origFallback = pluginManager.runEnrichFallbacks;
  let called = false;
  pluginManager.runEnrichFallbacks = async (comic, opts) => {
    called = true;
    comic.tags = ['回退命中'];
    comic.metaSource = 'ehentai';
    assert.equal(opts.source, 'enrich');
  };
  try {
    const comic = { id: 't1', title: '无编号测试作品', code: '', metaSource: 'local', tags: [] };
    await enrich(comic, { settings: { onlineMetadata: true }, jmEnabled: false });
    assert.equal(called, true, '应当调用 pluginManager.runEnrichFallbacks');
    assert.deepEqual(comic.tags, ['回退命中']);
  } finally {
    pluginManager.runEnrichFallbacks = origFallback;
  }
});

test('H-02 userFailReason 准确提示「未开启自动抓取」而非误报网络错误', () => {
  const msg1 = userFailReason('未抓取：在线抓取未开启，未获取元数据');
  const msg2 = userFailReason('未开启「默认启用在线元数据」，跳过自动抓取');
  assert.ok(msg1.includes('未开启自动抓取'), msg1);
  assert.ok(msg2.includes('未开启自动抓取'), msg2);
  assert.equal(userFailReason('本次导入已熔断联网，跳过抓取'), '网络错误');
  assert.equal(userFailReason('缺少禁漫号'), '没有禁漫号，未抓取作品');
});

test('H-03 3~10 位禁漫号正确识别且不把年份或中间数字当编号', () => {
  assert.equal(extractCode('老作品_8118'), '8118');
  assert.equal(extractCode('老作品_675'), '675');
  assert.equal(extractCode('老作品 675'), '675');
  assert.equal(extractCode('新作品_1234567890'), '1234567890');
  assert.equal(extractCode('作品名 [DL版] 987'), '987');
  assert.equal(extractCode('作品名 (2015)'), '');
  assert.equal(extractCode('作品名 (C104)'), '');
  assert.equal(splitTitleCode('社团_3000_作品名'), null);
  const parsed = parseFolderName('[社团A] 标题_8118');
  assert.equal(parsed.code, '8118');
});

test('H-04 hasProcessedCounterpart 识别已处理正主的本地空壳副本', () => {
  const fakeStore = {
    _rev: 99,
    comics: [
      { id: 'done1', title: '测试漫画完整名', altTitle: 'テスト漫画', folderName: '[社团A] 测试漫画完整名_123456', pageCount: 24, metaSource: 'online', metaFetchedAt: '2026-01-01T00:00:00Z', tags: ['纯爱'] }
    ]
  };
  const shellByFolder = { id: 's1', title: '测试漫画完整名', folderName: '测试漫画完整名', pageCount: 24, metaSource: 'local', tags: [] };
  const shellUnrelated = { id: 's2', title: '完全不同的漫画', folderName: '完全不同的漫画', pageCount: 24, metaSource: 'local', tags: [] };
  assert.equal(isUnprocessedShell(shellByFolder), true);
  assert.equal(hasProcessedCounterpart(fakeStore, shellByFolder), true);
  assert.equal(hasProcessedCounterpart(fakeStore, shellUnrelated), false);
});

test('H-05 fsmove-rollback 删源失败时源完整则撤 dest，源残缺则补回 src', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-fsmove-rb-'));
  try {
    // 场景 A：源完好无损 → 撤销 dest
    const srcA = path.join(tmp, 'srcA'), destA = path.join(tmp, 'destA');
    fs.mkdirSync(srcA); fs.writeFileSync(path.join(srcA, '1.jpg'), 'hello');
    fs.cpSync(srcA, destA, { recursive: true });
    const beforeA = dirStats(srcA);
    assert.equal(settleFailedRemoveSync(srcA, destA, beforeA), 'removed-dest');
    assert.equal(fs.existsSync(destA), false);
    assert.equal(fs.existsSync(path.join(srcA, '1.jpg')), true);

    // 场景 B：源已删掉一半 → 从 dest 补回 src 并清 dest
    const srcB = path.join(tmp, 'srcB'), destB = path.join(tmp, 'destB');
    fs.mkdirSync(srcB); fs.writeFileSync(path.join(srcB, '1.jpg'), 'hello'); fs.writeFileSync(path.join(srcB, '2.jpg'), 'world');
    fs.cpSync(srcB, destB, { recursive: true });
    const beforeB = dirStats(srcB);
    fs.unlinkSync(path.join(srcB, '2.jpg'));
    assert.equal(await settleFailedRemoveAsync(srcB, destB, beforeB), 'restored-src');
    assert.equal(fs.existsSync(destB), false);
    assert.equal(fs.existsSync(path.join(srcB, '2.jpg')), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
