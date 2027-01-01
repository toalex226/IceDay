'use strict';
/**
 * L1 回归测试：src/archive-existing.js 的磁盘残留同禁漫号文件夹识别。
 * 防回归：旧版解压失败留下同编号文件夹时，再次刷新不能重新解压生成 (2)/(3)/(4) 副本。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findExistingCodeFolder } = require('../../src/archive-existing');

function mkRoot(dirs) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'iceday-arch-existing-'));
  for (const [name, files] of Object.entries(dirs)) {
    const d = path.join(root, name);
    fs.mkdirSync(d, { recursive: true });
    for (const f of files) fs.writeFileSync(path.join(d, f), 'x');
  }
  return root;
}

test('命中 标题_编号 与 标题_编号 (N) 残留目录，且优先无后缀的', () => {
  const root = mkRoot({
    '作品A_123456': ['001.jpg'],
    '作品A_123456 (2)': ['001.jpg']
  });
  try {
    assert.equal(findExistingCodeFolder(root, '123456'), path.join(root, '作品A_123456'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('命中只有 (N) 后缀的残留目录与纯编号目录', () => {
  const r1 = mkRoot({ '作品B_654321 (3)': ['1.png'] });
  const r2 = mkRoot({ '987654 (2)': ['1.webp'] });
  try {
    assert.equal(findExistingCodeFolder(r1, '654321'), path.join(r1, '作品B_654321 (3)'));
    assert.equal(findExistingCodeFolder(r2, '987654'), path.join(r2, '987654 (2)'));
  } finally { fs.rmSync(r1, { recursive: true, force: true }); fs.rmSync(r2, { recursive: true, force: true }); }
});

test('空目录或无图片目录不算残留（不能误拦正常解压）', () => {
  const root = mkRoot({ '作品C_111': [], '作品D_222': ['readme.txt'] });
  try {
    assert.equal(findExistingCodeFolder(root, '111'), '');
    assert.equal(findExistingCodeFolder(root, '222'), '');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('不同编号/仅编号包含关系不误命中', () => {
  const root = mkRoot({ '作品_12345': ['1.jpg'], '作品_1234567': ['1.jpg'] });
  try {
    assert.equal(findExistingCodeFolder(root, '123456'), '');
    assert.equal(findExistingCodeFolder(root, ''), '');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
