'use strict';
/**
 * 绿色便携版自动化验收脚本（SZ-01 / SZ-02 / SZ-07 / SZ-13 + 全量语法 + 沙盒启动接口冒烟）：
 *   node tools/verify-portable.js
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const { findAppRoot } = require('../src/util');

const ROOT = findAppRoot(__dirname);
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = PKG.version || '0.46.0';
const OUT_DIR = path.join(ROOT, 'output', `IceDay-v${VERSION}-portable`);
const APP_DIR = path.join(OUT_DIR, 'resources', 'app');
const MAX_MB = 320;

function fail(msg) { console.error('✗ ' + msg); process.exit(1); }
function ok(msg) { console.log('✔ ' + msg); }

function walkFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(p, out);
    else if (ent.isFile()) out.push(p);
  }
  return out;
}

async function main() {
  if (!fs.existsSync(OUT_DIR)) fail('便携版目录不存在，请先运行 npm run build:portable：' + OUT_DIR);

  // 1. 关键运行时与合规文件完整性
  for (const reqFile of [
    'IceDay.exe', 'LICENSE', 'LICENSES.chromium.html', 'icudtl.dat', 'resources.pak', '使用说明-便携版.txt',
    'resources/app/package.json', 'resources/app/server.js', 'resources/app/CHANGELOG.md',
    'resources/app/desktop/main.js', 'resources/app/public/index.html',
    'resources/app/plugins/screen-lock/plugin.json', 'resources/app/plugins/duplicate-review/plugin.json',
    'resources/app/extension/manifest.json', 'resources/app/extension-firefox/manifest.json'
  ]) {
    if (!fs.existsSync(path.join(OUT_DIR, reqFile))) fail('缺少必需文件：' + reqFile);
  }
  for (const forbidden of ['electron.exe', 'resources/default_app.asar', 'resources/app/.git', 'resources/app/node_modules', 'resources/app/tests', 'resources/app/tools']) {
    if (fs.existsSync(path.join(OUT_DIR, forbidden))) fail('发现不应打包的残留文件：' + forbidden);
  }
  ok('运行时、合规许可与目录隔离检查通过');

  // 2. 语言包裁剪验收
  const locales = fs.readdirSync(path.join(OUT_DIR, 'locales')).sort();
  if (locales.length > 4 || !locales.includes('zh-CN.pak') || !locales.includes('en-US.pak')) {
    fail('语言包裁剪异常：' + locales.join(', '));
  }
  ok(`语言包裁剪通过：保留 ${locales.length} 个（${locales.join(', ')}）`);

  // 3. 体积预算检查（≤ 320 MB）
  const files = walkFiles(OUT_DIR);
  const totalBytes = files.reduce((s, f) => s + fs.statSync(f).size, 0);
  const totalMB = totalBytes / 1048576;
  if (totalMB > MAX_MB) fail(`体积超预算：${totalMB.toFixed(2)} MB > ${MAX_MB} MB`);
  ok(`体积预算通过：${totalMB.toFixed(2)} MB（≤ ${MAX_MB} MB，共 ${files.length} 个文件）`);

  // 4. 全量 JS 语法检查
  const jsFiles = walkFiles(APP_DIR).filter(f => f.endsWith('.js'));
  for (const jf of jsFiles) {
    const r = cp.spawnSync(process.execPath, ['--check', jf], { encoding: 'utf8' });
    if (r.status !== 0) fail(`语法错误 ${path.relative(APP_DIR, jf)}: ${r.stderr}`);
  }
  ok(`全量 JS 语法检查通过（${jsFiles.length} 个文件）`);

  // 5. 隔离副本启动 server.js 冒烟（不污染便携版目录内的 data/）
  const tmpCopy = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-portable-smoke-'));
  const backupDir = path.join(tmpCopy, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const copyDir = (s, d) => {
    fs.mkdirSync(d, { recursive: true });
    for (const e of fs.readdirSync(s, { withFileTypes: true })) {
      const sp = path.join(s, e.name), dp = path.join(d, e.name);
      if (e.isDirectory()) copyDir(sp, dp);
      else if (e.isFile()) fs.copyFileSync(sp, dp);
    }
  };
  const appCopy = path.join(tmpCopy, 'app');
  copyDir(APP_DIR, appCopy);
  const child = cp.spawn(process.execPath, ['server.js'], {
    cwd: appCopy,
    env: { ...process.env, PORT: '0', ICEDAY_BACKUP_DIR: backupDir },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let port = 0;
  try {
    port = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('便携版服务启动超时')), 8000);
      child.stdout.on('data', d => {
        buf += d.toString('utf8');
        const m = buf.match(/http:\/\/127\.0\.0\.1:(\d+)/);
        if (m) { clearTimeout(timer); resolve(Number(m[1])); }
      });
      child.stderr.on('data', d => { buf += d.toString('utf8'); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error('服务异常退出 code=' + code + ' ' + buf)); });
    });
    const base = `http://127.0.0.1:${port}`;
    for (const u of ['/', '/api/bootstrap', '/api/plugins', '/styles/tokens.css', '/styles/profile.css', '/js/profile.js', '/js/settings.js', '/js/ui-events.js', '/js/reader-ui.js']) {
      const res = await fetch(base + u);
      if (res.status !== 200) fail(`便携版服务接口失败：${u} -> ${res.status}`);
    }
    const boot = await (await fetch(base + '/api/bootstrap')).json();
    if (!Array.isArray(boot.collections) || !boot.settings) fail('bootstrap 结构异常');
    ok(`便携版服务启动与静态/接口冒烟全通（9 项 HTTP 200，端口 ${port}）`);
  } finally {
    child.kill();
    await new Promise(r => setTimeout(r, 200));
    fs.rmSync(tmpCopy, { recursive: true, force: true });
  }
  console.log(`\n便携版 v${VERSION} 验收全部通过！`);
}

main().catch(e => { console.error(e); process.exit(1); });
