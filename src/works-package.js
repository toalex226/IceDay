'use strict';

/**
 * 数据打包：作品数据（可分享的作品元数据包）与用户数据（仅限本机备份的个人数据包）。
 * 产物存放在程序根目录 exports/ 下；zip 用 Node 内置 zlib 手写最小 ZIP（deflate + UTF-8 文件名），
 * 不引入任何第三方依赖。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { APP_ROOT, nowISO } = require('./util');
const { encodeWorkPackage } = require('./works-crypto'); const { workCoverRel } = require('./path-ref');

const EXPORTS_DIR = path.join(APP_ROOT, 'exports');
// 作品数据包字段（白名单，绝不带 path/id/cover/收藏/评分/进度等）。
const WORK_FIELDS = [
  'folderName', 'title', 'altTitle', 'code', 'authors', 'tags', 'characters', 'works',
  'description', 'uploader', 'pageCount', 'publishDate', 'metaSource', 'metaUpdatedAt', 'metaFetchedAt'
];
const LIST_FIELDS = new Set(['authors', 'tags', 'characters', 'works']);
const TEXT_FIELDS = new Set(['description', 'uploader']);

/* ---------------- 最小 ZIP 写入器（无依赖） ---------------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function dosDateTime(d) {
  const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | (Math.floor(d.getSeconds() / 2) & 31);
  const date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  return { time, date };
}
/** @param {Array<{name:string,data:string|Buffer}>} entries */
function buildZip(entries) {
  const chunks = [], central = [];
  let offset = 0;
  const dt = dosDateTime(new Date());
  for (const e of entries) {
    const name = Buffer.from(String(e.name), 'utf8');
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data), 'utf8');
    const comp = zlib.deflateRawSync(raw);
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    lh.writeUInt16LE(8, 8);      // deflate
    lh.writeUInt16LE(dt.time, 10);
    lh.writeUInt16LE(dt.date, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    chunks.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(dt.time, 12);
    ch.writeUInt16LE(dt.date, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + comp.length;
  }
  const cd = Buffer.concat(central), eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(0, 20);
  return Buffer.concat([Buffer.concat(chunks), cd, eocd]);
}

function stamp(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/* ---------------- 作品数据 ---------------- */
function buildWorksPackage(store) {
  const items = [];
  for (const c of store.comics || []) {
    // 失联/失败库/重复检视库里的记录不在书库文件夹里，不随包分享。
    if (!c.folderName || c.inFailed || c.inDuplicates || c.lost) continue;
    const o = {};
    for (const k of WORK_FIELDS) {
      // 四类元数据按规范化 key 合并 + 别名解析后导出（扶他→扶她、NTR/ntr 只留一个），
      // 避免对方导入后再出现同一标签的多个写法。
      if (LIST_FIELDS.has(k)) {
        const raw = Array.isArray(c[k]) ? c[k].slice() : [];
        o[k] = typeof store.canonicalizeList === 'function' ? store.canonicalizeList(k, raw) : raw;
        continue;
      }
      if (TEXT_FIELDS.has(k)) { o[k] = c[k] == null ? '' : String(c[k]); continue; }
      if (c[k] !== undefined && c[k] !== null) o[k] = c[k];
    }
    if (c.dupChecked || c.dupExempt) o.dupChecked = true; if (c.failChecked || c.failedDismissed) o.failChecked = true;
    const coverRel = workCoverRel(c); if (coverRel) o.coverRel = coverRel;
    items.push(o);
  }
  // 合集属于作品数据：成员用 folderName 引用（不写本地路径哈希 id），元数据已在 items 里。
  const bundles = [];
  for (const c of store.comics || []) {
    if (!c.isBundle || !Array.isArray(c.bundleIds)) continue;
    const members = [];
    for (const id of c.bundleIds) {
      const m = typeof store.comic === 'function' ? store.comic(id) : null;
      if (!m || m.lost || m.inFailed || m.inDuplicates || !m.folderName) continue;
      if (!members.includes(m.folderName)) members.push(m.folderName);
    }
    if (members.length < 2) continue; // 成员凑不齐 2 部的合集没法重建，跳过
    const merged = typeof store.withBundleTags === 'function' ? store.withBundleTags(c) : c;
    const b = { title: c.title || '', ...(c.altTitle ? { altTitle: c.altTitle } : {}), members };
    for (const k of ['tags', 'authors', 'characters', 'works']) {
      const raw = Array.isArray(merged[k]) ? merged[k].slice() : [];
      b[k] = typeof store.canonicalizeList === 'function' ? store.canonicalizeList(k, raw) : raw;
    }
    bundles.push(b);
  }
  return {
    kind: 'chaste-workdata', schema: 1, exportedAt: nowISO(),
    count: items.length, bundleCount: bundles.length, items, bundles
  };
}

/* ---------------- 用户数据 ---------------- */
function readPluginState() {
  try { return JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'data', 'plugin-state.json'), 'utf8')); }
  catch (_) { return {}; }
}
function clone(v) {
  try { return JSON.parse(JSON.stringify(v)); } catch (_) { return v; }
}
function buildUserData(store) {
  const d = store.data;
  const comics = {};
  for (const c of d.comics || []) {
    // 只导出该作品上的个人行为字段；空值不写，减少体积。
    const u = {};
    if (c.favorite) { u.favorite = true; if (c.collectionId) u.collectionId = c.collectionId; }
    if (c.liked) u.liked = true;
    if (typeof c.rating === 'number' && c.rating) u.rating = c.rating;
    if (Array.isArray(c.reviews) && c.reviews.length) u.reviews = clone(c.reviews);
    if (c.views) u.views = c.views;
    if (c.lastRead) u.lastRead = c.lastRead;
    if (c.progress) u.progress = c.progress;
    if (c.excludedMeta && typeof c.excludedMeta === 'object' && Object.keys(c.excludedMeta).length) u.excludedMeta = clone(c.excludedMeta);
    if (Object.keys(u).length) comics[c.id] = u;
  }
  return {
    schema: 1,
    exportedAt: nowISO(),
    user: clone(d.user || {}),
    pinTags: clone(d.pinTags || []),
    shelfTags: clone(d.shelfTags || []),
    ignoredTags: clone(d.ignoredTags || []),
    collections: clone(d.collections || []),
    bookmarks: clone(d.bookmarks || []),
    readerThemes: clone(d.readerThemes || []),
    settings: clone(d.settings || {}),
    plugins: clone(readPluginState()),
    comics
  };
}

const USER_README = [
  'IceDay 用户数据包（仅限本机备份与恢复，请勿分享给他人）',
  '',
  '本包包含：个人中心资料与精选、快捷访问标签、自建标签、无效标签库、收藏夹、书签、',
  '阅读背景方案、阅读行为（收藏/评分/书评/进度等）、全部设置，以及禁漫 / 和谐 / 压缩等账号凭据。',
  '',
  '恢复方法：将本压缩包里的 data/user.json 放回项目目录的 data/ 文件夹内。',
  '注意：该文件含个人隐私与账号凭据，请勿上传网盘或发给他人。',
  ''
].join('\r\n');

/* ---------------- 生成压缩包 ---------------- */
function ensureExportsDir() {
  fs.mkdirSync(EXPORTS_DIR, { recursive: true });
}
function createPackage(store, type) {
  const t = String(type || '');
  if (t !== 'works' && t !== 'user') throw new Error('未知的打包类型，只支持「作品数据」或「用户数据」');
  ensureExportsDir();
  const now = new Date();
  let baseName, entries;
  if (t === 'works') {
    baseName = `作品数据_${stamp(now)}`;
    // 作品数据加密防篡改：zip 内 data/works-meta.json 保存 AES-256-GCM 密文外壳，
    // 软件读取时解密并校验，任何字节被改动都会校验失败被拒绝加载。
    entries = [{ name: 'data/works-meta.json', data: JSON.stringify(encodeWorkPackage(buildWorksPackage(store)), null, 2) }];
  } else {
    baseName = `用户数据_${stamp(now)}`;
    entries = [
      { name: 'data/user.json', data: JSON.stringify(buildUserData(store), null, 2) },
      { name: '说明.txt', data: USER_README }
    ];
  }
  let name = baseName + '.zip';
  for (let i = 2; fs.existsSync(path.join(EXPORTS_DIR, name)); i++) name = `${baseName}_${i}.zip`;
  const target = path.join(EXPORTS_DIR, name);
  const zip = buildZip(entries);
  const tmp = path.join(EXPORTS_DIR, `.tmp-${process.pid}-${Date.now()}.zip`);
  try {
    fs.writeFileSync(tmp, zip);
    fs.renameSync(tmp, target);
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
    throw new Error('写入导出文件失败：' + (e.message || e.code || '未知错误'));
  }
  const st = fs.statSync(target);
  return {
    ok: true,
    type: t,
    typeName: t === 'works' ? '作品数据' : '用户数据',
    name,
    path: target,
    dir: EXPORTS_DIR,
    size: st.size,
    encrypted: t === 'works',
    createdAt: st.mtime.toISOString()
  };
}

/* ---------------- 产物列表 / 定位 ---------------- */
function listExports() {
  try { ensureExportsDir(); } catch (_) { /* 读取阶段只列出，不因创建失败报错 */ }
  let names = [];
  try { names = fs.readdirSync(EXPORTS_DIR); } catch (_) {}
  const items = [];
  for (const n of names) {
    if (n.startsWith('.') || !/\.zip$/i.test(n)) continue;
    let st;
    try { st = fs.statSync(path.join(EXPORTS_DIR, n)); } catch (_) { continue; }
    if (!st.isFile()) continue;
    const type = n.startsWith('作品数据_') ? 'works' : (n.startsWith('用户数据_') ? 'user' : 'other');
    items.push({
      name: n,
      type,
      typeName: type === 'works' ? '作品数据' : (type === 'user' ? '用户数据' : '导出文件'),
      size: st.size,
      mtime: st.mtime.toISOString()
    });
  }
  items.sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)) || String(b.name).localeCompare(String(a.name)));
  return { dir: EXPORTS_DIR, items };
}

/** 按文件名解析 exports/ 下的真实文件路径；只接受 exports/ 目录内的 .zip 文件，防路径穿越。 */
function exportFile(name) {
  const n = String(name || '');
  if (!n || n !== path.basename(n) || /[\\/]/.test(n) || n.startsWith('.') || !/\.zip$/i.test(n)) return null;
  const fp = path.join(EXPORTS_DIR, n);
  const rel = path.relative(EXPORTS_DIR, fp);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  try { return fs.statSync(fp).isFile() ? fp : null; } catch (_) { return null; }
}

module.exports = {
  EXPORTS_DIR,
  buildZip,
  buildWorksPackage,
  buildUserData,
  createPackage,
  listExports,
  exportFile
};
