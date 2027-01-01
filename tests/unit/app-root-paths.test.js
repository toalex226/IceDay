'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { findAppRoot, APP_ROOT, INSTALL_ROOT, isAppDir } = require('../../src/util');

function walkJs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'output' || ent.name === 'data') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJs(full, out);
    else if (ent.isFile() && ent.name.endsWith('.js')) out.push(full);
  }
  return out;
}

test('APP-01: findAppRoot 动态向上定位根目录（不依赖固定目录层级）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-root-'));
  try {
    // 模拟便携版深层嵌套：tmp/IceDay-portable/resources/app/src/a/b/c
    const appDir = path.join(tmp, 'IceDay-portable', 'resources', 'app');
    const deepDir = path.join(appDir, 'src', 'a', 'b', 'c');
    fs.mkdirSync(deepDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'package.json'), '{"name":"iceday"}', 'utf8');
    fs.writeFileSync(path.join(appDir, 'server.js'), '// stub', 'utf8');

    assert.equal(findAppRoot(appDir), appDir);
    assert.equal(findAppRoot(path.join(appDir, 'src')), appDir);
    assert.equal(findAppRoot(deepDir), appDir);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('APP-02: 当前仓库 APP_ROOT 与 INSTALL_ROOT 准确且受 isAppDir 保护', () => {
  assert.ok(fs.existsSync(path.join(APP_ROOT, 'package.json')));
  assert.ok(fs.existsSync(path.join(APP_ROOT, 'server.js')));
  assert.equal(INSTALL_ROOT, APP_ROOT);
  assert.equal(isAppDir(path.join(APP_ROOT, 'src', 'util.js')), true);
});

test('APP-03: 生产代码与脚本不再写死 path.join/resolve(__dirname, "..") 爬根目录', () => {
  const targets = [
    path.join(APP_ROOT, 'server.js'),
    ...walkJs(path.join(APP_ROOT, 'src')),
    ...walkJs(path.join(APP_ROOT, 'desktop')),
    ...walkJs(path.join(APP_ROOT, 'plugins')),
    ...walkJs(path.join(APP_ROOT, 'tools'))
  ];
  const offenders = [];
  const re = /path\.(?:join|resolve)\s*\(\s*__dirname\s*,\s*['"]\.\.['"]/;
  for (const file of targets) {
    const rel = path.relative(APP_ROOT, file).replace(/\\/g, '/');
    if (rel === 'src/root.js') continue; // 仅允许 root.js 的 findAppRoot 兜底分支
    const src = fs.readFileSync(file, 'utf8');
    if (re.test(src)) offenders.push(rel);
  }
  assert.deepEqual(offenders, [], '以下文件仍写死了 __dirname 向上爬根目录：' + offenders.join(', '));
});

test('APP-04: duplicate-review 确认删除移入回收站时使用 DEL_DIR 而非 plugins/delete', () => {
  const domainFile = path.join(APP_ROOT, 'plugins', 'duplicate-review', 'domain.js');
  const src = fs.readFileSync(domainFile, 'utf8');
  assert.ok(src.includes('const deleteDir = DEL_DIR;'), 'deleteDuplicates 应使用 DEL_DIR');
  assert.ok(!src.includes("path.join(__dirname, '..', 'delete')"), '不能再写死向上一级指向 plugins/delete');
});
