'use strict';

/**
 * 转发压缩包：把选中的作品文件夹用 Bandizip 打成带密码的 zip，
 * 再伪装成 .png（内容仍是 zip，改回扩展名即可解压）。
 * 元数据（批次 / 包含作品 / 命名 / 时间）单独存 data/archives/index.json，
 * 压缩包本体存 data/archives/，不污染用户书库。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { APP_ROOT } = require('./util');

const FORWARD_DIR = path.join(APP_ROOT, 'data', 'archives');
const INDEX_FILE = path.join(FORWARD_DIR, 'index.json');

function ensureDir() { try { fs.mkdirSync(FORWARD_DIR, { recursive: true }); } catch (_) {} }

/** 找 Bandizip 命令行工具 bz.exe（优先常见安装路径）。 */
function bzExe() {
  const candidates = [
    'C:\\Program Files\\Bandizip\\bz.exe',
    'C:\\Program Files (x86)\\Bandizip\\bz.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Bandizip', 'bz.exe')
  ];
  return candidates.find(p => p && fs.existsSync(p)) || '';
}

function readIndex() {
  try {
    const j = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
    return Array.isArray(j.items) ? j.items : [];
  } catch (_) { return []; }
}
function writeIndex(items) {
  ensureDir();
  const tmp = INDEX_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ items }, null, 2), 'utf8');
  fs.renameSync(tmp, INDEX_FILE);
}

/**
 * 批次命名：YYYY.MM.DDD.png，DDD 为当天第几批（3 位，从 001 起）。
 * 同一天多次压缩递增，跨天重置。已有同名则继续递增，避免覆盖。
 */
function nextName(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const prefix = `${y}.${m}.${d}.`;
  let batch = 1;
  const items = readIndex();
  for (const it of items) {
    const mm = /^\d{4}\.\d{2}\.\d{2}\.(\d{3})\.png$/i.exec(it.name || '');
    if (mm) batch = Math.max(batch, parseInt(mm[1], 10) + 1);
  }
  let name = prefix + String(batch).padStart(3, '0') + '.png';
  let i = 1;
  while (fs.existsSync(path.join(FORWARD_DIR, name))) {
    name = prefix + String(batch + i).padStart(3, '0') + '.png';
    i++;
  }
  return name;
}

/** 列出转发压缩包（按创建时间倒序），带是否实体存在。 */
function listForwards() {
  ensureDir();
  return readIndex().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .map(it => ({ ...it, exists: fs.existsSync(path.join(FORWARD_DIR, it.name)) }));
}

function run(exe, args) {
  return new Promise((resolve, reject) => {
    execFile(exe, args, { windowsHide: true, maxBuffer: 1024 * 1024, timeout: 30 * 60 * 1000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || stdout || err.message || '压缩失败').toString().slice(0, 500)));
      resolve(stdout);
    });
  });
}

/**
 * 把多部作品压缩成一个伪装成 .png 的加密 zip。
 * @param {Array} comics 作品对象数组（需有 id/title/path）
 * @param {string} password 压缩密码（空串则不加密）
 * @returns {Promise<object>} 新增的元数据条目
 */
async function createForward(comics, password = '') {
  const exe = bzExe();
  if (!exe) throw new Error('未找到 Bandizip 命令行工具（bz.exe），无法压缩');
  const valid = (comics || []).filter(c => c && c.path && fs.existsSync(c.path));
  if (!valid.length) throw new Error('没有可压缩的有效作品文件夹');
  ensureDir();
  const name = nextName();
  const target = path.join(FORWARD_DIR, name);
  const args = ['c', '-r', '-aoa'];
  if (password) args.push('-p:' + password);
  args.push(target);
  for (const c of valid) args.push(c.path);
  await run(exe, args);
  if (!fs.existsSync(target)) throw new Error('压缩未完成，未生成文件');
  const stat = fs.statSync(target);
  const entry = {
    id: name.replace(/\.png$/i, ''),
    name,
    size: stat.size,
    createdAt: new Date().toISOString(),
    passwordUsed: !!password,
    comics: valid.map(c => ({ id: c.id, title: c.title, path: c.path }))
  };
  const items = readIndex();
  items.push(entry);
  writeIndex(items);
  return entry;
}

/** 删除一个转发包（含元数据），只认白名单 id，防路径穿越。 */
function deleteForward(id) {
  const items = readIndex();
  const idx = items.findIndex(it => it.id === id);
  if (idx < 0) return false;
  const entry = items[idx];
  if (/^[A-Za-z0-9._-]+$/.test(entry.name || '')) {
    try { fs.unlinkSync(path.join(FORWARD_DIR, entry.name)); } catch (_) {}
  }
  items.splice(idx, 1);
  writeIndex(items);
  return true;
}

/** 用 Bandizip 列出压缩包内容（需密码时传密码）。 */
async function listForwardContents(id, password = '') {
  const entry = readIndex().find(it => it.id === id);
  if (!entry) throw new Error('转发包不存在');
  const fp = path.join(FORWARD_DIR, entry.name);
  if (!fs.existsSync(fp)) throw new Error('压缩包文件已丢失');
  const exe = bzExe();
  if (!exe) throw new Error('未找到 Bandizip 命令行工具（bz.exe）');
  const args = ['l'];
  if (password) args.push('-p:' + password);
  args.push(fp);
  const out = await run(exe, args);
  const lines = String(out || '').split(/\r?\n/);
  const files = lines.filter(l => /\d{4}-\d{2}-\d{2}\s/.test(l))
    .map(l => l.replace(/^\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\s+\S+\s+\d+\s+\d+\s+/, '').trim())
    .filter(Boolean);
  return { entry, files };
}

module.exports = {
  FORWARD_DIR, bzExe, nextName, listForwards, createForward,
  deleteForward, listForwardContents
};
