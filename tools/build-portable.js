'use strict';
/**
 * 零依赖绿色便携版打包脚本：
 *  - 基于本地 node_modules/electron/dist 构建开箱即用的绿色目录 output/IceDay-v<ver>-portable/
 *  - 裁剪非必需 Electron 语言包（默认仅保留 zh-CN.pak 与 en-US.pak，省 ~47.7 MB）
 *  - 剔除 .git / tests / tools / 非运行时 node_modules / 个人 data，保留 LICENSE 与 LICENSES.chromium.html
 *  - 保留全部功能、扩展目录（extension / extension-firefox）、内置插件（plugins/）与 CHANGELOG.md
 * 用法：
 *   node tools/build-portable.js           # 生成绿色目录 + zip 分发包
 *   node tools/build-portable.js --no-zip  # 仅生成绿色目录
 */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { findAppRoot } = require('../src/util');

const ROOT = findAppRoot(__dirname);
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = PKG.version || '0.46.0';
const ELECTRON_DIST = path.join(ROOT, 'node_modules', 'electron', 'dist');
const OUT_ROOT = path.join(ROOT, 'output');
const DIR_NAME = `IceDay-v${VERSION}-portable`;
const OUT_DIR = path.join(OUT_ROOT, DIR_NAME);
const APP_DIR = path.join(OUT_DIR, 'resources', 'app');
const ZIP_PATH = path.join(OUT_ROOT, `IceDay-v${VERSION}-win-x64-portable.zip`);

const KEEP_LOCALES = new Set(
  (process.argv.find(a => a.startsWith('--keep-locales='))?.split('=')[1] || 'zh-CN,en-US')
    .split(',').map(s => s.trim()).filter(Boolean).map(s => (s.endsWith('.pak') ? s : `${s}.pak`))
);
const SKIP_ZIP = process.argv.includes('--no-zip');

function copyDir(src, dst, filter = null) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (filter && !filter(ent.name, s, ent.isDirectory())) continue;
    if (ent.isDirectory()) copyDir(s, d, filter);
    else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}

function dirBytes(dir) {
  let sum = 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) sum += dirBytes(p);
    else if (ent.isFile()) sum += fs.statSync(p).size;
  }
  return sum;
}

const fmtMB = b => (b / 1048576).toFixed(2) + ' MB';

function main() {
  if (!fs.existsSync(path.join(ELECTRON_DIST, 'electron.exe'))) {
    console.error('缺少 Electron 运行时：' + ELECTRON_DIST + '，请先执行 npm install');
    process.exit(1);
  }

  console.log(`== 构建 IceDay v${VERSION} 绿色便携版 ==`);
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  if (fs.existsSync(OUT_DIR)) fs.rmSync(OUT_DIR, { recursive: true, force: true });
  if (fs.existsSync(ZIP_PATH)) fs.rmSync(ZIP_PATH, { force: true });

  // 1. 复制 Electron 运行时并裁剪 locales 与 default_app.asar
  const rawDistBytes = dirBytes(ELECTRON_DIST);
  copyDir(ELECTRON_DIST, OUT_DIR, (name, fullPath) => {
    if (fullPath === path.join(ELECTRON_DIST, 'resources', 'default_app.asar')) return false;
    if (path.dirname(fullPath) === path.join(ELECTRON_DIST, 'locales')) return KEEP_LOCALES.has(name);
    return true;
  });

  // 重命名可执行文件为 IceDay.exe
  fs.renameSync(path.join(OUT_DIR, 'electron.exe'), path.join(OUT_DIR, 'IceDay.exe'));
  const runtimeBytes = dirBytes(OUT_DIR);
  console.log(`运行时裁剪：${fmtMB(rawDistBytes)} → ${fmtMB(runtimeBytes)}（保留语言包：${[...KEEP_LOCALES].join(', ')}）`);

  // 2. 装配 resources/app/（仅运行必需文件，不含 .git / tests / tools / node_modules / 个人数据）
  fs.mkdirSync(APP_DIR, { recursive: true });
  for (const file of ['package.json', 'server.js', 'CHANGELOG.md', 'LICENSE']) {
    const src = path.join(ROOT, file);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(APP_DIR, file));
  }
  for (const dir of ['desktop', 'src', 'public', 'extension', 'extension-firefox']) {
    copyDir(path.join(ROOT, dir), path.join(APP_DIR, dir));
  }
  // 仅带内置插件（duplicate-review 与 screen-lock），不带用户本地下载的商店插件缓存
  const builtinPlugins = ['duplicate-review', 'screen-lock'];
  fs.mkdirSync(path.join(APP_DIR, 'plugins'), { recursive: true });
  for (const pid of builtinPlugins) {
    const pSrc = path.join(ROOT, 'plugins', pid);
    if (fs.existsSync(pSrc)) copyDir(pSrc, path.join(APP_DIR, 'plugins', pid));
  }
  // 预建空运行目录
  for (const emptyDir of ['data', 'exports', 'delete']) {
    fs.mkdirSync(path.join(APP_DIR, emptyDir), { recursive: true });
  }

  // 3. 写入便携版简要说明
  const guide = [
    `IceDay v${VERSION} 绿色便携版`,
    '========================================',
    '1. 双击 IceDay.exe 直接启动，无需安装 Node.js 或任何运行库。',
    '2. 请解压到可写目录（如 D:\\IceDay 或 U 盘），不要放在只读目录或 Program Files。',
    '3. 数据保存位置：resources\\app\\data\\（书库索引与设置，随文件夹一起带走）。',
    '4. 浏览器扩展位于 resources\\app\\extension\\（Chrome/Edge）与 extension-firefox\\。',
    '5. 每日自动备份默认保存在「文档\\IceDayBackups」，可通过环境变量 ICEDAY_BACKUP_DIR 修改。',
    '6. 开源协议：MIT（见 LICENSE）；Chromium 第三方许可见 LICENSES.chromium.html。',
    ''
  ].join('\r\n');
  fs.writeFileSync(path.join(OUT_DIR, '使用说明-便携版.txt'), guide, 'utf8');

  const appBytes = dirBytes(APP_DIR);
  const totalBytes = dirBytes(OUT_DIR);
  console.log(`应用源码与内置插件：${fmtMB(appBytes)}`);
  console.log(`绿色便携版总占用：${fmtMB(totalBytes)} → ${OUT_DIR}`);

  // 4. 打包 zip 分发包（优先用 Windows 自带 tar -a -cf，速度快且零依赖）
  if (!SKIP_ZIP) {
    console.log('正在生成 zip 分发包…');
    const r = cp.spawnSync('tar', ['-a', '-c', '-f', ZIP_PATH, '-C', OUT_ROOT, DIR_NAME], { stdio: 'inherit' });
    if (r.status !== 0 || !fs.existsSync(ZIP_PATH)) {
      console.error('zip 打包失败（tar exit=' + r.status + '）');
      process.exit(1);
    }
    console.log(`zip 分发包已生成：${fmtMB(fs.statSync(ZIP_PATH).size)} → ${ZIP_PATH}`);
  }
}

main();
