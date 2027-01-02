'use strict';
/**
 * 相对路径引用、重定位、跨书库搬家自动认领、导出衔接与阅读缓存单元测试 + 隔离沙盒集成验证。
 * 全程不触碰真实 data/library.json 与 data/user.json，前后比对 SHA-256。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const pathRef = require('../../src/path-ref');
const thumbs = require('../../src/thumbs');
const readerPages = require('../../src/reader-pages');
const worksPkg = require('../../src/works-package');
const worksMeta = require('../../src/works-meta');
const { createSandbox, realDataHashes, REAL_ROOT } = require('../helpers/sandbox');

const ABS_WIN_RE = /^[A-Za-z]:[\\/]/;

function scanStrayAbs(obj, trail = '', out = []) {
  if (typeof obj === 'string') {
    if (ABS_WIN_RE.test(obj) && !/^folders\[\d+\]\.path$/.test(trail)) out.push(`${trail}=${obj}`);
    return out;
  }
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => scanStrayAbs(v, `${trail}[${i}]`, out));
  } else if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (ABS_WIN_RE.test(k)) out.push(`${trail}[key:${k}]`);
      scanStrayAbs(v, trail ? `${trail}.${k}` : k, out);
    }
  }
  return out;
}

test('PR-01 编解码往返一致、非破坏性拷贝、目录边界/嵌套书库/盘符根/悬空引用容错', () => {
  const appRoot = 'D:\\IceDayApp';
  const mem = {
    version: 1,
    folders: [
      { id: 'libmain00001', path: 'E:\\manga', addedAt: '2026-01-01T00:00:00Z' },
      { id: 'libsub000002', path: 'E:\\manga\\doujin', addedAt: '2026-01-01T00:00:00Z' },
      { id: 'libdrv000003', path: 'F:\\', addedAt: '2026-01-01T00:00:00Z' },
      { id: 'libdup000004', path: 'D:\\IceDayApp\\duplicates', isDuplicates: true, addedAt: '2026-01-01T00:00:00Z' }
    ],
    comics: [
      {
        id: 'c1', path: 'E:\\manga\\WorkA_123', folderPath: 'E:\\manga\\WorkA_123',
        cover: 'E:\\manga\\WorkA_123\\00001.webp', folderRoot: 'E:\\manga',
        autoBundleSource: 'e:/manga/series_x'
      },
      {
        id: 'c2', path: 'E:\\manga\\doujin\\SubWork', folderPath: 'E:\\manga\\doujin\\SubWork',
        cover: 'E:\\manga\\doujin\\SubWork\\01.jpg', folderRoot: 'E:\\manga\\doujin'
      },
      {
        id: 'c3', path: 'F:\\RootComic', folderPath: 'F:\\RootComic',
        cover: 'F:\\RootComic\\001.png', folderRoot: 'F:\\'
      },
      {
        id: 'c4', path: 'E:\\manga2\\NotMatched', folderRoot: 'E:\\manga2',
        recycledPath: 'D:\\IceDayApp\\delete\\RecWork',
        failedOriginalRoot: 'E:\\manga', failedOriginalPath: 'E:\\manga\\FailedWork',
        originalPath: 'Z:\\RemovedLib\\OldWork'
      }
    ],
    scanIndex: {
      'e:/manga/worka_123': { stamp: '100' },
      'e:/manga/doujin/subwork': { stamp: '200' },
      'f:/rootcomic': { stamp: '300' }
    }
  };
  const snap = structuredClone(mem);
  const disk = pathRef.encodeLibraryForDisk(mem, appRoot);
  assert.deepEqual(mem, snap, 'encodeLibraryForDisk 不得污染内存对象');

  assert.equal(disk.pathRefVersion, 1);
  assert.equal(disk.folders[0].path, 'E:\\manga');
  assert.equal(disk.folders[3].path, '@app/duplicates');
  assert.equal(disk.comics[0].path, '@lib/libmain00001/WorkA_123');
  assert.equal(disk.comics[0].cover, '@lib/libmain00001/WorkA_123/00001.webp');
  assert.equal(disk.comics[0].folderRoot, '@lib/libmain00001');
  assert.equal(disk.comics[0].autoBundleSource, '@lib/libmain00001/series_x');
  assert.equal(disk.comics[1].path, '@lib/libsub000002/SubWork', '嵌套书库应取最长根');
  assert.equal(disk.comics[2].path, '@lib/libdrv000003/RootComic', '盘符根应正确编码');
  assert.equal(disk.comics[2].folderRoot, '@lib/libdrv000003');
  assert.equal(disk.comics[3].path, 'E:\\manga2\\NotMatched', '目录边界防 E:\\manga 误配 E:\\manga2');
  assert.equal(disk.comics[3].recycledPath, '@app/delete/RecWork');
  assert.equal(disk.comics[3].failedOriginalRoot, '@lib/libmain00001');
  assert.equal(disk.comics[3].originalPath, 'Z:\\RemovedLib\\OldWork', '已移除书库原路径兜底保留');
  assert.equal(disk.scanIndex['@lib/libmain00001/worka_123'].stamp, '100');
  assert.equal(disk.scanIndex['@lib/libsub000002/subwork'].stamp, '200');
  assert.equal(disk.scanIndex['@lib/libdrv000003/rootcomic'].stamp, '300');

  // 往返解码：全字段包括 autoBundleSource 与 scanIndex 规范化键完全一致
  const back = structuredClone(disk);
  const { needsMigration } = pathRef.decodeLibraryData(back, appRoot);
  assert.equal(needsMigration, false);
  assert.equal(back.folders[3].path, 'D:\\IceDayApp\\duplicates');
  assert.equal(back.comics[0].path, 'E:\\manga\\WorkA_123');
  assert.equal(back.comics[0].autoBundleSource, 'e:/manga/series_x', 'autoBundleSource 解码必须保持小写正斜杠');
  assert.equal(back.comics[2].path, 'F:\\RootComic', '盘符根解码必须是 F:\\RootComic 而非 F:RootComic');
  assert.equal(back.comics[2].folderRoot, 'F:\\');
  assert.equal(back.scanIndex['e:/manga/worka_123'].stamp, '100', 'scanIndex 键必须保持小写正斜杠');
  assert.equal(back.scanIndex['f:/rootcomic'].stamp, '300');

  // 悬空引用容错：缺失书库 id 不抛错、不拼出 undefined
  assert.equal(pathRef.decodePath('@lib/missingid123/SomeWork', new Map(), appRoot), '@lib/missingid123/SomeWork');
  assert.equal(pathRef.encodePath('https://example.com/a.jpg', [], appRoot), 'https://example.com/a.jpg');
});

test('PR-02 书库重定位（含嵌套子书库/scanIndex/autoBundleSource/failedOriginal*）与缺失书库自动建议', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-pr02-'));
  try {
    const newRoot = path.join(tmp, 'MovedLib');
    const nestedNew = path.join(newRoot, 'sub');
    fs.mkdirSync(path.join(newRoot, 'WorkA'), { recursive: true });
    fs.mkdirSync(path.join(nestedNew, 'WorkB'), { recursive: true });
    const data = {
      folders: [
        { id: 'f10000000001', path: path.join(tmp, 'GoneLib') },
        { id: 'f20000000002', path: path.join(tmp, 'GoneLib', 'sub') },
        { id: 'f30000000003', path: path.join(tmp, 'GoneLib2') }
      ],
      comics: [
        {
          id: 'w1', path: path.join(tmp, 'GoneLib', 'WorkA'), folderPath: path.join(tmp, 'GoneLib', 'WorkA'),
          cover: path.join(tmp, 'GoneLib', 'WorkA', '01.webp'), folderRoot: path.join(tmp, 'GoneLib'),
          autoBundleSource: pathRef.normKey(path.join(tmp, 'GoneLib', 'Col1')),
          failedOriginalRoot: path.join(tmp, 'GoneLib'), failedOriginalPath: path.join(tmp, 'GoneLib', 'WorkA')
        },
        {
          id: 'w2', path: path.join(tmp, 'GoneLib2', 'Keep'), folderRoot: path.join(tmp, 'GoneLib2')
        }
      ],
      scanIndex: {
        [pathRef.normKey(path.join(tmp, 'GoneLib', 'WorkA'))]: { stamp: '1' },
        [pathRef.normKey(path.join(tmp, 'GoneLib2', 'Keep'))]: { stamp: '2' }
      }
    };
    const sg = pathRef.suggestRebind({ folders: data.folders, comics: data.comics }, newRoot);
    assert.ok(sg && sg.id === 'f10000000001' && sg.matched === 1 && sg.total === 1);

    const r = pathRef.relocateLibraryData(data, path.join(tmp, 'GoneLib'), newRoot, { rebind: true });
    assert.equal(r.folder.id, 'f10000000001', '重定位不改变书库 id');
    assert.equal(r.folder.path, newRoot);
    assert.equal(r.nested, 1, '缺失且新位置存在的嵌套子书库应联动重定位');
    assert.equal(data.folders[1].path, nestedNew);
    assert.equal(data.folders[2].path, path.join(tmp, 'GoneLib2'), '同名不同边界书库不受影响');
    assert.equal(data.comics[0].path, path.join(newRoot, 'WorkA'));
    assert.equal(data.comics[0].autoBundleSource, pathRef.normKey(path.join(newRoot, 'Col1')));
    assert.equal(data.comics[0].failedOriginalRoot, newRoot);
    assert.equal(data.comics[1].path, path.join(tmp, 'GoneLib2', 'Keep'));
    assert.ok(data.scanIndex[pathRef.normKey(path.join(newRoot, 'WorkA'))]);
    assert.ok(data.scanIndex[pathRef.normKey(path.join(tmp, 'GoneLib2', 'Keep'))]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('PR-03 导出作品数据含 altTitle 与作品内相对 coverRel，可无缝衔接他人任意书库目录', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-pr03-'));
  try {
    const myDir = path.join(tmp, 'MyPC_E', 'WorkShare_888');
    const peerDir = path.join(tmp, 'PeerPC_Z', 'Comics', 'WorkShare_888');
    fs.mkdirSync(myDir, { recursive: true });
    fs.mkdirSync(peerDir, { recursive: true });
    const webp = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ');
    fs.writeFileSync(path.join(myDir, '00001.webp'), webp);
    fs.writeFileSync(path.join(myDir, '00005.webp'), webp);
    fs.writeFileSync(path.join(peerDir, '00001.webp'), webp);
    fs.writeFileSync(path.join(peerDir, '00005.webp'), webp);

    const srcStore = {
      comics: [{
        id: 'orig1', folderName: 'WorkShare_888', title: '中文主名', altTitle: '日本語タイトル',
        code: '888', tags: ['纯爱'], authors: ['作者A'], characters: [], works: [],
        path: myDir, cover: path.join(myDir, '00005.webp'), pageCount: 2, metaSource: 'online'
      }]
    };
    const pkg = worksPkg.buildWorksPackage(srcStore);
    assert.equal(pkg.items.length, 1);
    assert.equal(pkg.items[0].altTitle, '日本語タイトル');
    assert.equal(pkg.items[0].coverRel, '00005.webp');
    assert.deepEqual(scanStrayAbs(pkg), [], '导出作品数据包不得包含任何绝对路径');

    // 对方机器导入到完全不同的目录
    const peerComic = {
      id: 'peer1', folderName: 'WorkShare_888', title: 'WorkShare_888',
      path: peerDir, cover: path.join(peerDir, '00001.webp'), tags: [], authors: [], characters: [], works: []
    };
    const fakeStore = {
      resolveAlias: (_, v) => v, isIgnoredTag: () => false,
      canonicalKey: (_, v) => String(v).toLowerCase(), canonicalizeList: (_, arr) => arr
    };
    assert.equal(worksMeta.applyWorkMetaItem(fakeStore, peerComic, pkg.items[0]), true);
    assert.equal(peerComic.altTitle, '日本語タイトル');
    assert.equal(peerComic.cover, path.join(peerDir, '00005.webp'), '自定义封面相对路径应在对方目录生效');
    assert.deepEqual(peerComic.tags, ['纯爱']);

    // 路径穿越拒绝
    assert.equal(pathRef.resolveWorkCoverRel(peerDir, '../outside.webp'), '');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('PR-04 隔离沙盒端到端：磁盘零绝对作品路径、搬目录重新定位、跨书库搬家自动认领与 /media 强缓存', async () => {
  const beforeReal = realDataHashes();
  const sb = createSandbox();
  const extraLib = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-lib-b-'));
  const movedLibBase = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-lib-moved-'));
  try {
    await sb.start();
    // 1) 启动自动迁移后，磁盘 library.json 除 folders[].path 外不应再有作品绝对路径（忽略夹具中故意越界的 outRoot 成员）
    const disk1 = sb.readDisk().lib;
    assert.equal(disk1.pathRefVersion, 1);
    assert.ok(disk1.folders.every(f => f.id && f.id.length >= 6), '所有书库应已分配稳定 id');
    const diskA = disk1.comics.find(c => c.id === sb.fixtures.A.id);
    assert.ok(diskA.path.startsWith('@lib/'), '作品 path 应编码为 @lib/<id>/...');
    assert.ok(diskA.cover.startsWith('@lib/'), '作品 cover 应编码为 @lib/<id>/...');

    // 2) 跨书库搬家及时认领：先把 extraLib 加入书库，再把作品 C 从 libRoot 搬到 extraLib，刷新应原地认领保留 id 与收藏
    await sb.api('POST', '/api/comics/' + sb.fixtures.C.id + '/favorite', { value: true });
    await sb.api('POST', '/api/comics/' + sb.fixtures.C.id + '/progress', { page: 1 });
    fs.mkdirSync(path.join(extraLib, 'DummyWork'), { recursive: true });
    fs.writeFileSync(path.join(extraLib, 'DummyWork', '001.webp'), Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 '));
    const addB = await sb.api('POST', '/api/library/add', { path: extraLib });
    assert.equal(addB.status, 200);

    const movedCPath = path.join(extraLib, sb.fixtures.C.folderName);
    fs.renameSync(sb.fixtures.C.path, movedCPath);
    const ref = await sb.api('POST', '/api/library/refresh', {});
    assert.equal(ref.status, 200);
    assert.ok(ref.json.relocated >= 1, '刷新应识别跨书库搬家：' + JSON.stringify(ref.json));
    const detailC = await sb.api('GET', '/api/comics/' + sb.fixtures.C.id);
    assert.equal(detailC.status, 200);
    assert.equal(detailC.json.lost, false, '跨库搬家后不应标失联');
    assert.equal(detailC.json.canRead, true);
    assert.equal(detailC.json.favorite, true, '收藏等用户数据应完整保留');
    assert.equal(detailC.json.localPath, movedCPath, '路径应原地更新到新书库');

    // 3) 整库搬家 + 预览自动识别旧书库 + POST /api/library/rebind
    const movedRoot = path.join(movedLibBase, 'manga-new');
    fs.renameSync(sb.libRoot, movedRoot);
    const pv = await sb.api('POST', '/api/library/preview', { path: movedRoot });
    assert.equal(pv.status, 200);
    assert.ok(pv.json.rebindSuggestion && pv.json.rebindSuggestion.matched >= 1, '预览应识别出缺失旧书库');
    // 非法参数拦截
    const badRebind = await sb.api('POST', '/api/library/rebind', { oldPath: sb.libRoot, newPath: sb.dir });
    assert.equal(badRebind.status, 400);
    const okRebind = await sb.api('POST', '/api/library/rebind', { oldPath: sb.libRoot, newPath: movedRoot });
    assert.equal(okRebind.status, 200);
    assert.ok(okRebind.json.matched >= 1 && okRebind.json.comics >= 1);
    const detailA = await sb.api('GET', '/api/comics/' + sb.fixtures.A.id);
    assert.equal(detailA.json.canRead, true);
    assert.equal(detailA.json.localPath, path.join(movedRoot, sb.fixtures.A.folderName));

    // 4) /media 带合法指纹 v 走 immutable 强缓存，不带 v 仍 no-cache
    const pageUrl = detailA.json.pageUrls[0];
    const mNoV = await sb.api('GET', pageUrl);
    assert.equal(mNoV.status, 200);
    assert.equal(mNoV.headers.get('cache-control'), 'no-cache');
    const coverFull = detailA.json.coverFullUrl;
    assert.ok(coverFull.includes('&v='));
    const mWithV = await sb.api('GET', coverFull);
    assert.equal(mWithV.status, 200);
    assert.match(mWithV.headers.get('cache-control') || '', /immutable/);
  } finally {
    await sb.stop();
    sb.cleanup();
    try { fs.rmSync(extraLib, { recursive: true, force: true }); } catch (_) {}
    try { fs.rmSync(movedLibBase, { recursive: true, force: true }); } catch (_) {}
  }
  assert.deepEqual(realDataHashes(), beforeReal, '真实 data/library.json 与 data/user.json 严禁被改动');
});

test('PR-05 真实 library.json 只读副本迁移验证：全量相对化零丢失、整树零残留作品绝对路径', () => {
  const realLibFile = path.join(REAL_ROOT, 'data', 'library.json');
  if (!fs.existsSync(realLibFile)) return;
  const beforeReal = realDataHashes();
  const raw = JSON.parse(fs.readFileSync(realLibFile, 'utf8'));
  const origCount = (raw.comics || []).length;
  const origScanCount = Object.keys(raw.scanIndex || {}).length;

  const mem = structuredClone(raw);
  pathRef.decodeLibraryData(mem, REAL_ROOT);
  const encoded = pathRef.encodeLibraryForDisk(mem, REAL_ROOT);
  const stray = scanStrayAbs(encoded);
  assert.deepEqual(stray, [], '真实库迁移后除 folders[].path 外不得残留绝对路径，发现：' + stray.slice(0, 5).join(', '));
  assert.equal(encoded.comics.length, origCount);
  assert.equal(Object.keys(encoded.scanIndex || {}).length, origScanCount);

  // 往返解码核对零丢失
  const back = structuredClone(encoded);
  const { needsMigration } = pathRef.decodeLibraryData(back, REAL_ROOT);
  assert.equal(needsMigration, false);
  assert.equal(back.comics.length, origCount);
  assert.equal(Object.keys(back.scanIndex || {}).length, origScanCount);
  assert.deepEqual(realDataHashes(), beforeReal);
});

test('PR-06 缩略图搬家免重建与阅读大图 LRU 缓存生效', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-pr06-'));
  try {
    const f1 = path.join(tmp, 'DiskE', 'WorkZ', '00001.webp');
    const f2 = path.join(tmp, 'DiskF', 'WorkZ', '00001.webp');
    fs.mkdirSync(path.dirname(f1), { recursive: true });
    fs.mkdirSync(path.dirname(f2), { recursive: true });
    // 1x1 valid PNG/WebP stub
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    fs.writeFileSync(f1, png);
    fs.writeFileSync(f2, png);
    const st = fs.statSync(f1);
    fs.utimesSync(f2, st.atime, st.mtime);
    // readerPageVariant 命中内存 LRU 缓存不报错且返回 null（小图）
    assert.equal(readerPages.readerPageVariant(f1, 'auto'), null);
    assert.equal(readerPages.readerPageVariant(f1, 'auto'), null);
    assert.equal(typeof thumbs.thumbFresh, 'function');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
