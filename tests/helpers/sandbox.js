'use strict';
/**
 * L2 接口测试隔离沙盒（零依赖）：
 *  - 在系统临时目录 iceday-test-<rand>/ 复制 src/、server.js、public/、plugins/（空目录）
 *  - 写入最小确定性夹具 data/library.json + data/user.json（不复制真实书库内容）
 *  - ICEDAY_BACKUP_DIR / ICEDAY_BRIDGE_CONFIG 指向沙盒，避免触碰真实 Documents 与桥接配置
 *  - require 沙盒内 server.js 后 start(0) 取系统分配端口
 *  - 测试前后记录真实 data/library.json、data/user.json 的 SHA-256
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const REAL_ROOT = path.resolve(__dirname, '..', '..');

function sha256(file) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
  catch (_) { return ''; }
}

function realDataHashes() {
  return {
    library: sha256(path.join(REAL_ROOT, 'data', 'library.json')),
    user: sha256(path.join(REAL_ROOT, 'data', 'user.json'))
  };
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name), d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDir(s, d);
    else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}

const iso = (d) => new Date(d).toISOString();

function createSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-test-'));
  // 假书库根与沙盒程序目录分开（否则会被 sanitizeAppRoot 当成程序目录内的误判记录清掉）
  const libBase = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-test-lib-'));
  const libRoot = path.join(libBase, 'manga');
  let t = Date.parse('2026-01-01T00:00:00.000Z');
  const nextIso = () => iso(t += 60000);

  // 复制被测代码（沙盒副本，后续所有写盘只落在沙盒）
  copyDir(path.join(REAL_ROOT, 'src'), path.join(dir, 'src'));
  fs.copyFileSync(path.join(REAL_ROOT, 'server.js'), path.join(dir, 'server.js'));
  fs.copyFileSync(path.join(REAL_ROOT, 'package.json'), path.join(dir, 'package.json'));
  // 空 plugins/public 目录：插件管理器与静态资源扫描不依赖真实插件产物
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
  fs.mkdirSync(libRoot, { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });

  const made = new Map(); // folderName -> abs path
  function mkFolder(name, opts = {}) {
    const p = path.join(opts.root || libRoot, name);
    fs.mkdirSync(p, { recursive: true });
    fs.writeFileSync(path.join(p, '00001.webp'), Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 '));
    fs.writeFileSync(path.join(p, '00002.webp'), Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 '));
    made.set(name, p);
    return p;
  }

  function comic(id, name, extra = {}) {
    const p = mkFolder(name, extra.__folder || {});
    const o = {
      id, path: p, folderPath: p, folderName: name, folderRoot: extra.__folder?.root || libRoot,
      title: name, code: extra.code || '', authors: ['测试作者'], tags: ['测试', '中文'],
      characters: [], works: [], description: '', uploader: '', pageCount: 2,
      cover: path.join(p, '00001.webp'),
      chapters: [{ name: '正篇', start: 0, count: 2 }],
      addedAt: nextIso(), metaSource: 'online', favorite: false
    };
    const out = Object.assign(o, extra);
    delete out.__folder; delete out.__noFolder;
    return out;
  }
  function bundle(id, title, memberIds, extra = {}) {
    return Object.assign({
      id, title, isBundle: true, bundleIds: memberIds.slice(), tags: ['合集'],
      authors: [], characters: [], works: [], folderRoot: libRoot, code: '',
      addedAt: nextIso(), metaSource: 'manual'
    }, extra);
  }

  const comics = [];
  const add = (c) => { comics.push(c); return c; };

  // 普通作品
  const A = add(comic('t-normal-a', '正常作品A', { code: '900001', tags: ['纯爱', '中文'] }));
  const C = add(comic('t-normal-c', '普通作品C', { code: '900002', tags: ['NTR'] }));
  const F = add(comic('t-fav-f', '收藏作品F', { code: '900003', tags: ['纯爱'] }));
  // 失败库作品
  const FAIL = add(comic('t-failed', '失败库作品', { code: '900004', inFailed: true, failedReason: '测试失败' }));

  // 各组夹具：在回调里拿到已建好的成员，再写合集记录
  const pendingBundles = [];
  const mkMembers = (idPrefix, n, opts = {}) => {
    const arr = [];
    for (let i = 1; i <= n; i++) {
      const extra = Object.assign({ code: '91' + String(i).padStart(4, '0') }, opts.extra || {});
      arr.push(add(comic(`${idPrefix}-m${i}`, `${opts.name || idPrefix}成员${i}`, extra)));
    }
    return arr;
  };

  // B0：选择模式混选对象（3 成员合集，成员 m1 收藏）
  const bSelMembers = mkMembers('tsel', 3, { name: '混选合集成员' });
  const BSEL = add(bundle('t-bundle-sel', '混选合集', bSelMembers.map(m => m.id)));


  // B1：3 成员合集（R-02/R-03）
  const b1Members = mkMembers('tb1', 3, { name: '三成员合集成员' });
  const B1 = add(bundle('t-bundle-1', '三成员合集', b1Members.map(m => m.id)));


  // 失败库成员合集（R-04）
  const bfMembers = mkMembers('tbf', 2, { name: '失败库成员合集成员' });
  const BF = add(bundle('t-bundle-fail', '失败库成员合集', bfMembers.map(m => m.id)));
  bfMembers[0].inFailed = true; bfMembers[0].failedReason = '抓取失败';

  // 文件夹缺失成员合集（R-08）：m1 不建目录
  const bdMembers = mkMembers('tbd', 2, { name: '缺目录合集成员' });
  const BD = add(bundle('t-bundle-drop', '缺目录合集', bdMembers.map(m => m.id)));
  fs.rmSync(bdMembers[0].path, { recursive: true, force: true });

  // 已失联成员合集（R-09）：m1 预失联（带书评，避免启动清理）
  const blMembers = mkMembers('tbl', 2, { name: '已失联成员合集成员' });
  const BL = add(bundle('t-bundle-lost', '已失联成员合集', blMembers.map(m => m.id)));
  blMembers[0].lost = true;
  blMembers[0].reviews = [{ id: 'rv-bl', text: '保留的书评', score: 8, at: nextIso() }];

  // 路径越界成员合集（R-10）：m1 路径改到另一目录（不在书库根下）
  const boMembers = mkMembers('tbo', 2, { name: '越界成员合集成员' });
  const BO = add(bundle('t-bundle-out', '越界成员合集', boMembers.map(m => m.id)));
  const outBase = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-test-out-'));
  const outRoot = path.join(outBase, 'outside-root');
  const outDir = mkFolder('越界成员1', { root: outRoot });
  boMembers[0].path = outDir; boMembers[0].folderPath = outDir; boMembers[0].folderRoot = outRoot;

  // 程序目录成员合集（R-11）：m1 的 path 由测试运行时改写到程序目录（启动自愈会先清理启动前就在程序目录的记录）
  const bpMembers = mkMembers('tbp', 2, { name: '程序目录成员合集成员' });
  const BP = add(bundle('t-bundle-app', '程序目录成员合集', bpMembers.map(m => m.id)));
  const appDir = path.join(dir, 'data', 'fakecomic');
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(path.join(appDir, '00001.webp'), Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 '));

  // 空合集（R-12）
  const BEMPTY = add(bundle('t-bundle-empty', '空合集', []));

  // 含已回收成员的合集（R-13）：m1 已 lost 且带 recycledPath（在 delete/ 下的文件夹）
  const brMembers = mkMembers('tbr', 3, { name: '含已回收成员合集成员' });
  const BR = add(bundle('t-bundle-re', '含已回收成员合集', brMembers.map(m => m.id)));
  const delDirEarly = path.join(dir, 'delete');
  fs.mkdirSync(delDirEarly, { recursive: true });
  const recycledDir = mkFolder('已回收独立目录', { root: delDirEarly });
  brMembers[0].lost = true; brMembers[0].recycledPath = recycledDir; brMembers[0].recycledAt = nextIso();

  // 两个合集同时选（R-14）
  const b2a = mkMembers('tb2a', 2, { name: '双合集甲成员' });
  const b2b = mkMembers('tb2b', 2, { name: '双合集乙成员' });
  const B2A = add(bundle('t-bundle-2a', '双合集甲', b2a.map(m => m.id)));
  const B2B = add(bundle('t-bundle-2b', '双合集乙', b2b.map(m => m.id)));

  // 还原/彻底删除合集（R-15/R-16）
  const brsMembers = mkMembers('tbrs', 2, { name: '待还原合集成员' });
  const BRS = add(bundle('t-bundle-rs', '待还原合集', brsMembers.map(m => m.id)));

  // 解散合集（R-17）
  const bdisMembers = mkMembers('tbdis', 2, { name: '待解散合集成员' });
  const BDIS = add(bundle('t-bundle-dis', '待解散合集', bdisMembers.map(m => m.id)));

  // 幂等/重启（R-20/R-21）各一个 2 成员合集
  const bpsMembers = mkMembers('tbps', 2, { name: '重启用合集成员' });
  const BPS = add(bundle('t-bundle-persist', '重启用合集', bpsMembers.map(m => m.id)));
  const bimMembers = mkMembers('tbim', 2, { name: '重复删合集成员' });
  const BIM = add(bundle('t-bundle-idem', '重复删合集', bimMembers.map(m => m.id)));

  // 所有成员回填 inBundleId（合集归属）
  for (const b of [BSEL, B1, BF, BD, BL, BO, BP, BR, B2A, B2B, BRS, BDIS, BPS, BIM]) {
    for (const mid of b.bundleIds) {
      const m = comics.find(x => x.id === mid);
      if (m && !m.inBundleId) m.inBundleId = b.id;
    }
  }

  const library = {
    version: 1,
    folders: [{ path: libRoot, addedAt: iso(t) }],
    comics,
    createdAt: iso(t),
    scanIndex: {}
  };
  const user = {
    schema: 1,
    collections: [], shelfTags: [], pinTags: [], tagOrder: [], ignoredTags: [],
    tagAliases: {}, equivalentTags: [], readerThemes: [], bookmarks: [], readStats: {},
    user: {}, settings: {}, comics: {}
  };
  // 书签：让预失联成员保留一条（store 启动清理无用户数据的失联记录）
  user.bookmarks = [{ id: 'bm-bl', comicId: blMembers[0].id, page: 1, createdAt: nextIso() }];
  // 收藏与书评属于用户数据，放在 user 覆盖层（store 加载时与 library.json 合并）
  user.comics[blMembers[0].id] = { reviews: [{ id: 'rv-bl', text: '保留的书评', score: 8, at: nextIso() }] };
  user.comics[F.id] = { favorite: true, collectionId: 'default' };
  user.comics[bSelMembers[0].id] = { favorite: true, collectionId: 'default' };
  user.comics[b1Members[1].id] = { favorite: true, collectionId: 'default' };

  fs.writeFileSync(path.join(dir, 'data', 'library.json'), JSON.stringify(library, null, 1), 'utf8');
  fs.writeFileSync(path.join(dir, 'data', 'user.json'), JSON.stringify(user, null, 1), 'utf8');

  const envBefore = {
    ICEDAY_BACKUP_DIR: process.env.ICEDAY_BACKUP_DIR,
    ICEDAY_BRIDGE_CONFIG: process.env.ICEDAY_BRIDGE_CONFIG,
    ICEDAY_BRIDGE_TOKEN: process.env.ICEDAY_BRIDGE_TOKEN
  };
  process.env.ICEDAY_BACKUP_DIR = path.join(dir, 'backups');
  process.env.ICEDAY_BRIDGE_CONFIG = path.join(dir, 'bridge.json');
  process.env.ICEDAY_BRIDGE_TOKEN = 'test-token';

  let server = null;
  let port = 0;

  return {
    dir, libRoot, libBase, outBase, deleteDir: path.join(dir, 'delete'),
    fixtures: {
      A, C, F, FAIL, BSEL, B1, BF, BD, BL, BO, BP, BEMPTY, BR, B2A, B2B, BRS, BDIS, BPS, BIM,
      members: {
        sel: bSelMembers, b1: b1Members, bf: bfMembers, bd: bdMembers, bl: blMembers, bo: boMembers,
        bp: bpMembers, br: brMembers, b2a, b2b, brs: brsMembers, dis: bdisMembers, ps: bpsMembers, im: bimMembers
      }
    },
    /** 读取沙盒落盘数据（library.json + user.json） */
    readDisk() {
      const lib = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'library.json'), 'utf8'));
      const usr = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'user.json'), 'utf8'));
      return { lib, usr };
    },
    async start() {
      if (server) return port;
      const srv = require(path.join(dir, 'server.js'));
      const r = await srv.start(0);
      server = r.server; port = r.port;
      return port;
    },
    async stop() {
      if (server) await new Promise(res => { try { server.close(() => res()); } catch (_) { res(); } });
      server = null; port = 0;
    },
    async api(method, urlPath, body, headers = {}) {
      const opt = { method, headers: Object.assign({ 'Content-Type': 'application/json' }, headers) };
      if (body !== undefined) opt.body = typeof body === 'string' ? body : JSON.stringify(body);
      const r = await fetch(`http://127.0.0.1:${port}${urlPath}`, opt);
      const text = await r.text();
      let json = null; try { json = JSON.parse(text); } catch (_) {}
      return { status: r.status, json, text, headers: r.headers };
    },
    cleanup() {
      for (const k of Object.keys(envBefore)) {
        if (envBefore[k] === undefined) delete process.env[k]; else process.env[k] = envBefore[k];
      }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
      try { fs.rmSync(libBase, { recursive: true, force: true }); } catch (_) {}
      try { fs.rmSync(outBase, { recursive: true, force: true }); } catch (_) {}
    }
  };
}

module.exports = { createSandbox, realDataHashes, REAL_ROOT };
