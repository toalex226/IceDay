'use strict';
/**
 * L0 架构与静态检查（零依赖）：
 *  - src 相对 require 依赖图：循环依赖、扇入/扇出、api-shared 行数/导出数
 *  - 超大文件（>800 行）清单
 *  - 前端 public/js 跨文件全局函数调用点统计
 * 与 tests/arch/baseline.json 对比：循环依赖数、api-shared 行数/导出数、单文件行数、单文件导出数、前端跨文件调用点、public/js 子目录禁令
 * 只允许持平或下降；退化则非零退出。`node tests/arch/check.js --write` 更新基线（也不允许写回更差的值）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'src');
const BASELINE_FILE = path.join(__dirname, 'baseline.json');
/** 单文件体量门禁：新增文件不得超过此行数；既有文件行数只降不升（按 baseline 棘轮）。 */
const NEW_FILE_MAX_LINES = 400;
/** 新增前端脚本允许声明的导出上限；既有脚本按基线棘轮，不要求一步降到 12。 */
const MAX_EXPORTS_PER_SCRIPT = 12;
/** 统一按换行计数（与 wc -l 一致，避免末尾换行导致 split('\n').length 差 1）。 */
const countLines = text => (text.length ? text.replace(/\r?\n$/, '').split('\n').length : 0);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

/** 数 module.exports 对象字面量的顶层键个数（兼容简写、key: expr、一行多键；...spread 不计）。 */
function countExports(block) {
  const start = block.indexOf('{');
  if (start < 0) return 0;
  const skipStr = (s, i) => {
    const q = s[i]; i++;
    while (i < s.length && s[i] !== q) { if (s[i] === '\\') i++; i++; }
    return i;
  };
  let i = start, depth = 0, end = -1;
  for (; i < block.length; i++) {
    const c = block[i];
    if (c === '/' && block[i + 1] === '/') { while (i < block.length && block[i] !== '\n') i++; continue; }
    if (c === '/' && block[i + 1] === '*') { i += 2; while (i < block.length && !(block[i] === '*' && block[i + 1] === '/')) i++; i++; continue; }
    if (c === "'" || c === '"' || c === '`') { i = skipStr(block, i); continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (!depth) { end = i; break; } }
  }
  const body = block.slice(start + 1, end < 0 ? block.length : end);
  let count = 0, buf = '', d = 0;
  for (i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '/' && body[i + 1] === '/') { while (i < body.length && body[i] !== '\n') i++; continue; }
    if (c === '/' && body[i + 1] === '*') { i += 2; while (i < body.length && !(body[i] === '*' && body[i + 1] === '/')) i++; i++; continue; }
    if (c === "'" || c === '"' || c === '`') { const e = skipStr(body, i); buf += body.slice(i, e + 1); i = e; continue; }
    if (c === '{' || c === '[' || c === '(') d++;
    else if (c === '}' || c === ']' || c === ')') d--;
    else if (c === ',' && d === 0) { if (buf.trim() && !buf.trim().startsWith('...')) count++; buf = ''; continue; }
    buf += c;
  }
  if (buf.trim() && !buf.trim().startsWith('...')) count++;
  return count;
}

function analyzeBackend() {
  const files = walk(SRC);
  const rel = f => path.relative(ROOT, f).replace(/\\/g, '/');
  const lines = new Map(), graph = new Map(), brokenRequires = [];
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8');
    lines.set(f, countLines(s));
    const deps = new Set();
    const codeNoComments = s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    const re = /require\(\s*['"](\.[^'"]+)['"]\s*\)/g;
    let m;
    while ((m = re.exec(codeNoComments))) {
      let t = path.normalize(path.join(path.dirname(f), m[1]));
      if (fs.existsSync(t) && fs.statSync(t).isFile()) { /* exact file */ }
      else if (fs.existsSync(t + '.js')) t += '.js';
      else if (fs.existsSync(t) && fs.statSync(t).isDirectory()) t = path.join(t, 'index.js');
      else if (!t.endsWith('.js')) t += '.js';
      if (!fs.existsSync(t)) brokenRequires.push(`${rel(f)} -> ${m[1]}`);
      if (files.includes(t) && t !== f) deps.add(t);
    }
    graph.set(f, [...deps]);
  }
  const fanIn = new Map(files.map(f => [f, 0]));
  for (const [, deps] of graph) for (const d of deps) fanIn.set(d, fanIn.get(d) + 1);
  // 循环依赖（DFS 找回边）
  const color = new Map(), stack = [], cycles = [];
  const dfs = u => {
    color.set(u, 1); stack.push(u);
    for (const v of graph.get(u) || []) {
      if (color.get(v) === 1) cycles.push(stack.slice(stack.indexOf(v)).concat(v).map(rel).join(' -> '));
      else if (!color.get(v)) dfs(v);
    }
    stack.pop(); color.set(u, 2);
  };
  for (const f of files) if (!color.get(f)) dfs(f);
  const shared = path.join(SRC, 'api-shared.js');
  const sharedSrc = fs.readFileSync(shared, 'utf8');
  const expBlock = sharedSrc.slice(sharedSrc.indexOf('module.exports = {'));
  const exportCount = countExports(expBlock);
  const bigFiles = [...lines].filter(([, n]) => n > 800).map(([f, n]) => ({ file: rel(f), lines: n })).sort((a, b) => b.lines - a.lines);
  const fileLines = Object.fromEntries([...lines].map(([f, n]) => [rel(f), n]));
  return {
    files: files.length,
    cycles: { count: cycles.length, list: cycles },
    brokenRequires,
    apiShared: { lines: lines.get(shared), exports: exportCount, fanIn: fanIn.get(shared) },
    bigFiles,
    fileLines,
    topFanIn: [...fanIn].map(([f, n]) => ({ file: rel(f), fanIn: n })).sort((a, b) => b.fanIn - a.fanIn).slice(0, 8),
    maxLines: [...lines].map(([f, n]) => ({ file: rel(f), lines: n })).sort((a, b) => b.lines - a.lines).slice(0, 6)
  };
}

function analyzeFrontend() {
  const dir = path.join(ROOT, 'public', 'js');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'));
  const texts = new Map(files.map(f => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
  const defs = new Map();
  for (const f of files) {
    const re = /(?:^|\n)\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g;
    let m;
    while ((m = re.exec(texts.get(f)))) {
      if (!defs.has(m[1])) defs.set(m[1], []);
      defs.get(m[1]).push(f);
    }
  }
  let callSites = 0, funcs = 0;
  const examples = [];
  // 前端边界契约：public/js/modules.json 声明每个脚本对外导出的全局函数白名单。
  let contract = null;
  try { contract = JSON.parse(fs.readFileSync(path.join(dir, 'modules.json'), 'utf8')); } catch (_) {}
  const missingFiles = [];
  const unexported = [];
  if (contract && contract.files) {
    for (const f of files) if (!contract.files[f]) missingFiles.push(f);
  }
  for (const [name, owners] of defs) {
    if (owners.length !== 1 || name.length < 4) continue;
    const owner = owners[0];
    let n = 0;
    const re = new RegExp('(?:^|[^\\w$.])' + name.replace(/\$/g, '\\$&') + '\\s*\\(', 'g');
    for (const f of files) {
      if (f === owner) continue;
      n += (texts.get(f).match(re) || []).length;
    }
    if (n) {
      callSites += n; funcs++; examples.push({ name, owner, calls: n });
      if (contract && contract.files && contract.files[owner] && !contract.files[owner].exports.includes(name))
        unexported.push({ name, owner, calls: n });
    }
  }
  const fileLines = Object.fromEntries(files.map(f => [f, countLines(texts.get(f))]));
  const exportCounts = {};
  if (contract && contract.files) for (const [f, c] of Object.entries(contract.files))
    exportCounts[f] = Array.isArray(c.exports) ? c.exports.length : 0;
  const subdirs = fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
  examples.sort((a, b) => b.calls - a.calls);
  unexported.sort((a, b) => b.calls - a.calls);
  return {
    files: files.length, globalCrossFileCalls: callSites, exportedGlobals: funcs,
    missingFiles, unexported, fileLines, exportCounts, subdirs,
    maxFile: [...texts].map(([f, s]) => ({ file: f, lines: countLines(s) })).sort((a, b) => b.lines - a.lines).slice(0, 5)
  };
}

function collect() {
  return { generatedAt: new Date().toISOString(), backend: analyzeBackend(), frontend: analyzeFrontend() };
}

const mode = process.argv.includes('--write');
const cur = collect();
console.log('== 架构基线检查 ==');
console.log(`src 文件 ${cur.backend.files} 个；循环依赖 ${cur.backend.cycles.count} 个`);
for (const c of cur.backend.cycles.list) console.log('  cycle: ' + c);
console.log(`api-shared.js：${cur.backend.apiShared.lines} 行 / ${cur.backend.apiShared.exports} 导出 / 扇入 ${cur.backend.apiShared.fanIn}`);
console.log(`>800 行文件 ${cur.backend.bigFiles.length} 个：` + cur.backend.bigFiles.map(b => `${b.file}(${b.lines})`).join(', '));
console.log('最大文件：' + cur.backend.maxLines.map(b => `${b.file}(${b.lines})`).join(', '));
console.log(`前端 ${cur.frontend.files} 个脚本，跨文件全局调用 ${cur.frontend.globalCrossFileCalls} 处 / ${cur.frontend.exportedGlobals} 个函数`);
console.log('前端最大文件：' + cur.frontend.maxFile.map(b => `${b.file}(${b.lines})`).join(', '));
const allRanked = [
  ...Object.entries(cur.backend.fileLines).map(([file, n]) => ({ file, lines: n })),
  ...Object.entries(cur.frontend.fileLines).map(([file, n]) => ({ file: 'public/js/' + file, lines: n }))
].sort((a, b) => b.lines - a.lines);
const over400 = allRanked.filter(x => x.lines > NEW_FILE_MAX_LINES);
console.log(`结构巡检：>${NEW_FILE_MAX_LINES} 行共 ${over400.length} 个；Top 10：` + allRanked.slice(0, 10).map(x => `${x.file}(${x.lines})`).join(', '));
if (!fs.existsSync(path.join(ROOT, 'public', 'js', 'modules.json'))) {
  console.error('缺少 public/js/modules.json（前端脚本导出白名单契约）');
  process.exit(1);
}
if (cur.frontend.missingFiles.length) console.log('未在 modules.json 登记的前端脚本：' + cur.frontend.missingFiles.join(', '));
if (cur.frontend.unexported.length) console.log('未声明导出的跨文件调用：' + cur.frontend.unexported.slice(0, 8).map(u => `${u.name}(${u.owner})`).join(', '));

if (mode) {
  let prev = {};
  try { prev = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')); } catch (_) {}
  if (prev.backend) {
    const worse = [];
    if (cur.backend.cycles.count > prev.backend.cycles.count) worse.push('cycles');
    if (cur.backend.apiShared.lines > prev.backend.apiShared.lines && !process.argv.includes('--force')) worse.push('api-shared lines');
    if (cur.backend.apiShared.exports > prev.backend.apiShared.exports) worse.push('api-shared exports');
    const allowSplit = process.argv.includes('--allow-split')
      && cur.frontend.files > (prev.frontend?.files || 0)
      && !cur.frontend.missingFiles.length
      && !cur.frontend.unexported.length
      && !cur.frontend.subdirs.length;
    if (cur.frontend.globalCrossFileCalls > prev.frontend.globalCrossFileCalls) {
      if (allowSplit) {
        console.log(`前端拆文件重基线：globalCrossFileCalls ${prev.frontend.globalCrossFileCalls} → ${cur.frontend.globalCrossFileCalls}（脚本数 ${prev.frontend.files} → ${cur.frontend.files}）`);
      } else {
        worse.push('frontend cross-file calls（若是拆文件导致，请加 --allow-split）');
      }
    }
    if (cur.frontend.subdirs.length) worse.push('public/js subdirs');
    if (worse.length) { console.error('基线只能改善，不能回退：' + worse.join(', ')); process.exit(1); }
  }
  // 单文件体量棘轮：已有文件取 min(旧基线, 当前)；首次迁移（旧基线没有该字段）原样落盘。
  const ratchetMap = (curMap, prevMap, cap, label) => {
    const out = {};
    const hasPrev = !!(prevMap && typeof prevMap === 'object' && Object.keys(prevMap).length);
    for (const [k, v] of Object.entries(curMap || {})) {
      const p = hasPrev ? prevMap[k] : undefined;
      if (p != null) out[k] = Math.min(p, v);
      else if (hasPrev && v > cap) { console.error(`拒绝写入基线：${label} ${k} 当前 ${v} 超过上限 ${cap}（请先拆文件）`); process.exit(1); }
      else out[k] = v;
    }
    return out;
  };
  cur.backend.fileLines = ratchetMap(cur.backend.fileLines, prev.backend && prev.backend.fileLines, NEW_FILE_MAX_LINES, 'src 新文件行数');
  cur.frontend.fileLines = ratchetMap(cur.frontend.fileLines, prev.frontend && prev.frontend.fileLines, NEW_FILE_MAX_LINES, '前端新文件行数');
  cur.frontend.exportCounts = ratchetMap(cur.frontend.exportCounts, prev.frontend && prev.frontend.exportCounts, MAX_EXPORTS_PER_SCRIPT, '前端新脚本导出数');
  fs.writeFileSync(BASELINE_FILE, JSON.stringify(cur, null, 2), 'utf8');
  console.log('baseline 已写入：' + path.relative(ROOT, BASELINE_FILE));
  process.exit(0);
}

let base;
try { base = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')); }
catch (_) { console.error('缺少 tests/arch/baseline.json，请先执行 node tests/arch/check.js --write'); process.exit(1); }

const fails = [];
const cmp = (label, curV, baseV) => {
  if (curV > baseV) fails.push(`${label} 退化：${curV} > 基线 ${baseV}`);
};
cmp('src 循环依赖数', cur.backend.cycles.count, base.backend.cycles.count);
cmp('api-shared.js 行数', cur.backend.apiShared.lines, base.backend.apiShared.lines);
cmp('api-shared.js 导出数', cur.backend.apiShared.exports, base.backend.apiShared.exports);
cmp('api-shared.js 扇入', cur.backend.apiShared.fanIn, base.backend.apiShared.fanIn);
cmp('>800 行文件数', cur.backend.bigFiles.length, base.backend.bigFiles.length);
cmp('前端跨文件全局调用点', cur.frontend.globalCrossFileCalls, base.frontend.globalCrossFileCalls);
if (base.backend.cycles.count === 0 && cur.backend.cycles.count > 0) fails.push('循环依赖必须保持 0');
// P3 前端边界：新增脚本必须登记到 modules.json；跨文件调用必须属于 owner 声明的导出白名单。
if (cur.frontend.missingFiles.length) fails.push('前端脚本未在 modules.json 登记：' + cur.frontend.missingFiles.join(', '));
if (cur.frontend.unexported.length)
  fails.push('跨文件调用了未在 modules.json 声明导出的函数：' + cur.frontend.unexported.slice(0, 10).map(u => `${u.name}(${u.owner})`).join(', ') + (cur.frontend.unexported.length > 10 ? ` 等 ${cur.frontend.unexported.length} 个` : ''));

// 单文件体量棘轮：既有文件行数 / 导出数只降不升；新增文件不得超过上限。
const ratchetFails = (label, curMap, baseMap, cap, unit) => {
  for (const [k, v] of Object.entries(curMap || {})) {
    const b = baseMap ? baseMap[k] : undefined;
    if (b != null) { if (v > b) fails.push(`${label}：${k} ${v} ${unit} > 基线 ${b}（只准降不准升，请拆文件）`); }
    else if (v > cap) fails.push(`${label}新增超限：${k} ${v} ${unit} > 上限 ${cap}`);
  }
};
ratchetFails('src 文件行数退化', cur.backend.fileLines, base.backend.fileLines, NEW_FILE_MAX_LINES, '行');
ratchetFails('前端脚本行数退化', cur.frontend.fileLines, base.frontend.fileLines, NEW_FILE_MAX_LINES, '行');
ratchetFails('前端导出数退化', cur.frontend.exportCounts, base.frontend.exportCounts, MAX_EXPORTS_PER_SCRIPT, '个导出');
if (cur.backend.brokenRequires && cur.backend.brokenRequires.length) {
  fails.push(`src 存在断链相对 require：${cur.backend.brokenRequires.join(', ')}`);
}
if (cur.frontend.subdirs && cur.frontend.subdirs.length) {
  fails.push(`public/js/ 下不允许建子目录（check.js 不递归会脱管）：${cur.frontend.subdirs.join(', ')}`);
}

if (fails.length) {
  console.error('\n架构门禁未通过：');
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log('\n架构门禁通过（环比基线：只降不升）');
