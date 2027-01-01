/* IceDay 后端 · changelog.js
 * 「关于 IceDay → 功能介绍」的本地开发历史：解析项目根目录 CHANGELOG.md。
 * 该文件是唯一来源，不请求 GitHub；按文件 mtime + size 缓存解析结果。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const CHANGELOG_FILE = path.join(require('./root').APP_ROOT, 'CHANGELOG.md');
let cache = { key: '', items: [] };

/**
 * 解析 CHANGELOG.md：按 `## ` 级标题切分版本条目。
 * 标题形如 `v0.41 — 标题` 或 `未发布 — 标题`：破折号前为 tag，破折号后为 name，其余为 body。
 */
function parseChangelog(md) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const items = [];
  let cur = null;
  const push = () => {
    if (!cur) return;
    const raw = cur.heading.trim();
    let tag = raw, name = '';
    const m = raw.match(/^(\S+?)\s*[—–-]\s+(.+)$/);
    if (m) { tag = m[1]; name = m[2].trim(); }
    items.push({ tag, name, body: cur.lines.join('\n').trim() });
  };
  for (const line of lines) {
    const m = line.match(/^##\s+(.+?)\s*$/);
    if (m) { push(); cur = { heading: m[1], lines: [] }; continue; }
    if (cur) cur.lines.push(line);
  }
  push();
  return items;
}

/** 读取本地开发历史；文件更新（mtime/size 变化）后自动重新解析。 */
function readFeatures() {
  const st = fs.statSync(CHANGELOG_FILE);
  const key = `${st.mtimeMs}:${st.size}`;
  if (cache.key !== key) {
    cache = { key, items: parseChangelog(fs.readFileSync(CHANGELOG_FILE, 'utf8')) };
  }
  return {
    items: cache.items,
    source: 'local',
    file: 'CHANGELOG.md',
    updatedAt: new Date(st.mtimeMs).toISOString()
  };
}

module.exports = { CHANGELOG_FILE, parseChangelog, readFeatures };
