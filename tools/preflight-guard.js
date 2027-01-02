'use strict';

/* IceDay · 流程门禁（零依赖）
 * 把「六步 + 归属评估 + 关联清点 + 验证」从口头承诺变成可执行的收工检查。
 * 用法：
 *   node tools/preflight-guard.js plan  <plan.json>   开工前：校验声明齐全，并快照当前工作树基线
 *   node tools/preflight-guard.js check               收工前：校验声明、范围锁、单一真相、语法与日志
 *   node tools/preflight-guard.js prove               用真实历史错误回放，证明每条检查都拦得住
 * 决策与规则表见 AGENTS.md；本脚本与 check/prove 共用同一个 evaluate()，本地与 CI 跑同一命令。
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { findAppRoot } = require('../src/util');

const ROOT = findAppRoot(__dirname);
const PLAN_PATH = path.join(ROOT, '.workbuddy', 'preflight-plan.json');
const LOG_DIR = path.join(ROOT, '.workbuddy', 'memory');

const OWNER = ['owner', 'candidates', 'notDoing'];
const STEPS = ['discover', 'related', 'inspect', 'propose', 'review', 'decide'];
const STEP_LABEL = '发掘/关联清点/检查/提出想法/审视/决策';
const RELATED_FIELDS = ['op', 'module', 'file', 'action', 'handling'];
const REQUIRED = [...OWNER, 'allowedFiles', 'verify', 'branches'];

function gitStatus() {
  // -uall 必须带：否则未追踪的新目录只报目录名（?? tools/），目录内新增文件会绕过范围锁
  const out = execFileSync('git', ['status', '--porcelain', '-z', '-uall'], { cwd: ROOT, encoding: 'utf8' });
  return out.split('\0').filter(Boolean).map(line => line.slice(3).replace(/\\/g, '/')).sort();
}
/** 未追踪文件的内容指纹：git status 对未追踪文件只报 ?? 路径，改了内容也不会变，
 *  单靠路径差集会漏掉「修改基线里已有的未追踪文件」，故 plan 时记哈希、check 时复比。 */
function untrackedHashes() {
  const out = execFileSync('git', ['ls-files', '--others', '--exclude-standard', '-z'], { cwd: ROOT, encoding: 'utf8' });
  const hashes = {};
  for (const rel of out.split('\0').filter(Boolean)) {
    const abs = path.join(ROOT, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile())
      hashes[rel] = require('crypto').createHash('sha1').update(fs.readFileSync(abs)).digest('hex');
  }
  return hashes;
}
function todayLog() {
  const d = new Date();
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.md`;
  const file = path.join(LOG_DIR, key);
  return { file, text: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '' };
}
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function syntaxOf(files) {
  const bad = [];
  for (const rel of files) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) { bad.push(`${rel}: 文件不存在`); continue; }
    const src = fs.readFileSync(abs, 'utf8');
    if (rel.endsWith('.js')) {
      try { new Function(src); } catch (e) { bad.push(`${rel}: JS 语法错误 ${e.message}`); }
    } else if (rel.endsWith('.css')) {
      const open = (src.match(/\{/g) || []).length, close = (src.match(/\}/g) || []).length;
      if (open !== close) bad.push(`${rel}: CSS 花括号不平衡 ${open}/${close}`);
    }
  }
  return bad;
}
function duplicateRules(files) {
  const bad = [];
  for (const rel of files) {
    if (!rel.endsWith('.js')) continue;
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    const src = fs.readFileSync(abs, 'utf8');
    // 单一真相：ignoredKey 现有前后端两份历史实现（src/tag-normalize.js + public/js/core.js），
    // 只对「新增第三处 / 在既有文件里再加一份」失败，不因改动既有文件而误报，架构收敛另立单项。
    const defs = (src.match(/function\s+ignoredKey\s*\(/g) || []).length;
    const baseline = { 'src/tag-normalize.js': 1, 'public/js/core.js': 1 }[rel] || 0;
    if (defs > baseline)
      bad.push(`${rel}: 新增 ignoredKey() 定义（现有 ${defs} 处，基线 ${baseline}）；唯一权威在 src/tag-normalize.js，前端应消费 bootstrap 的 ignoredTags[].key`);
    // 单一真相：合集成员排除只允许在 src/services/bundles-service.js 的 visibleComics() 等既有入口
    if (/\!\w+\.inBundleId/.test(src) && rel !== 'src/services/bundles-service.js')
      bad.push(`${rel}: 新增散落的 inBundleId 排除规则，请统一走 src/services/bundles-service.js 的 visibleComics()（api-shared.js 仅兼容门面）`);
  }
  return bad;
}

/** 纯函数：真实 check 与历史 prove 共用，保证「检查」不是自说自话。 */
function evaluate({ plan, changes = [], baseline = [], syntax = [], duplicates = [], logText = '', mode = 'check' }) {
  const errors = [];
  if (!plan || typeof plan !== 'object') return { ok: false, errors: ['缺少开工声明 .workbuddy/preflight-plan.json'] };
  for (const key of REQUIRED) {
    const v = plan[key];
    const empty = Array.isArray(v) ? v.length === 0 : (v === undefined || v === null || String(v).trim() === '');
    if (empty) errors.push(`开工声明缺少「${key}」——请先走完六步（${STEP_LABEL}）并给出唯一归属、不做项与允许文件`);
  }
  // 第 2 步「关联清点」必须落成结构化清单，防止只写一句「已检查」或只列正在改的那一个入口
  const six = plan.six || {};
  for (const key of STEPS) {
    if (typeof six[key] !== 'string' || six[key].trim() === '')
      errors.push(`六步审视缺少「${key}」——六步（${STEP_LABEL}）必须走完，其中 related 需写清关联模块与相关操作清点`);
  }
  if (!Array.isArray(plan.relatedOps) || plan.relatedOps.length === 0) {
    errors.push('关联清点缺少「relatedOps」——必须逐条罗列所有相关操作（op/module/file/action/handling）');
  } else {
    plan.relatedOps.forEach((item, i) => {
      const miss = RELATED_FIELDS.filter(k => !item || typeof item[k] !== 'string' || item[k].trim() === '');
      if (miss.length) errors.push(`relatedOps 第 ${i + 1} 条缺少「${miss.join('/')}」——每条相关操作必须写清操作/入口、所属模块、文件:位置、动作与处理`);
    });
  }
  if (!Array.isArray(plan.allowedFiles) || plan.allowedFiles.length === 0)
    errors.push('allowedFiles 不能为空——必须先定唯一归属模块与允许改动的文件');
  const base = new Set(baseline || []);
  const delta = changes.filter(f => !base.has(f));
  const bh = plan.baselineHashes || {};
  const ch = plan.currentHashes || bh;
  for (const f of Object.keys(ch)) if (ch[f] !== bh[f] && !delta.includes(f)) delta.push(f);
  const allowed = new Set(plan.allowedFiles || []);
  for (const f of delta) {
    if (!allowed.has(f))
      errors.push(`范围越界：${f} 不在本轮声明的允许文件内；唯一归属=${plan.owner || '未声明'}；如确需修改，先停下重新确认边界`);
  }
  if (!Array.isArray(plan.branches) || plan.branches.length === 0 || plan.branches.some(b => typeof b !== 'string' || !b.trim()))
    errors.push('开工声明缺少「branches」——必须写明本次要提交的分支（如 ["main"] 或 ["main","plugin-store"]），用户确认方案即按此清单提交推送');
  for (const m of syntax) errors.push(m);
  for (const m of duplicates) errors.push(m);
  // 分支归属：插件源码在 main 被 .gitignore 忽略，用户装的是 plugin-store 分支的 zip；
  // 只改本地或只推 main，用户重装插件就会回退到旧包，故涉及 plugins/ 必须声明并提交 plugin-store。
  const branchFiles = [...(plan.allowedFiles || []), ...delta];
  if (branchFiles.some(f => /(^|\/)plugins\//.test(f) || /plugin-store/.test(f)) && !(plan.branches || []).includes('plugin-store'))
    errors.push('分支提交缺失：本次涉及 plugins/ 插件改动，却未在 branches 中声明并提交 plugin-store 分支（须同步插件 zip 与 index.json）；只改本地或只推 main 不算完成');
  if (plan.dataTouched && !plan.backup)
    errors.push('涉及真实 data/ 改动却未声明备份路径——先备份再动手');
  if (mode === 'check') {
    if (!/六步/.test(logText))
      errors.push('当天开发日志缺少「六步」记录——边做边记，收工前补齐');
    if (delta.length && !/验证/.test(logText))
      errors.push('当天开发日志缺少「验证」记录——改完必须验证并落盘');
  } else if (mode === 'prove' && plan.expectLog && !/验证/.test(logText)) {
    errors.push('当天开发日志缺少「验证」记录');
  }
  return { ok: errors.length === 0, errors, delta };
}

function doPlan(file) {
  const plan = readJson(file);
  const pre = evaluate({ plan, changes: [], baseline: [], mode: 'plan' });
  if (!pre.ok) { console.error(pre.errors.join('\n')); process.exit(1); }
  plan.baseline = gitStatus();
  plan.baselineHashes = untrackedHashes();
  fs.mkdirSync(path.dirname(PLAN_PATH), { recursive: true });
  fs.writeFileSync(PLAN_PATH, JSON.stringify(plan, null, 2), 'utf8');
  console.log(`开工声明已登记：${plan.owner}，基线 ${plan.baseline.length} 项，允许文件 ${plan.allowedFiles.join(', ')}`);
}

function doCheck() {
  const plan = readJson(PLAN_PATH);
  const changes = gitStatus();
  const { text: logText } = todayLog();
  plan.currentHashes = untrackedHashes();
  const delta = changes.filter(f => !(plan.baseline || []).includes(f));
  const r = evaluate({
    plan, changes, baseline: plan.baseline || [],
    syntax: syntaxOf(delta), duplicates: duplicateRules(delta),
    logText, mode: 'check'
  });
  // 把未追踪文件的哈希变化落回声明，供下次 check 作为新基线
  plan.baselineHashes = plan.currentHashes;
  if (!r.ok) { console.error('流程门禁未通过：\n- ' + r.errors.join('\n- ')); process.exit(1); }
  console.log(`流程门禁通过：六步/归属/关联清点齐全，本轮改动 ${r.delta.length} 个文件均在声明范围内，语法与日志已核对。`);
}

/* 真实历史错误回放：每例都取自 2026-12-23 / 12-26 日志中的实际纠偏，断言 evaluate() 必然拒绝。 */
function doProve() {
  const basePlan = {
    task: '回放基线', want: '改搜索栏叉号对齐', how: '只改一条 CSS 规则', steps: ['评估', '改', '验证'],
    owner: 'public/styles.css', candidates: ['public/styles.css', 'public/js/search.js'],
    notDoing: ['不改搜索框宽度', '不新增 UI 要素'],
    six: { discover: 'd', related: 'r', inspect: 'i', propose: 'p', review: 'v', decide: 'c' },
    relatedOps: [{ op: '改搜索栏叉号', module: 'styles', file: 'public/styles.css .sh-item-del', action: '改样式', handling: '一起改' }],
    allowedFiles: [], verify: ['CSS 花括号平衡'], branches: ['main'], baseline: []
  };
  const cases = [
    {
      name: '12:10 只要求移「×」却拉宽搜索栏与下拉（范围越界）',
      plan: { ...basePlan, allowedFiles: ['public/styles.css .sh-item-del'] },
      changes: ['public/styles.css', '.search-wrap', '.search-history'],
      expect: '范围越界'
    },
    {
      name: '11:28 只要求章节栏左移却挤压作品详情（范围越界）',
      plan: { ...basePlan, allowedFiles: ['.detail.has-chapters>.detail-chapters'] },
      changes: ['public/styles.css', '.detail.has-chapters{max-width:1120px}'],
      expect: '范围越界'
    },
    {
      name: '11:46 编辑模式新增徽章/放弃按钮（违背 notDoing）',
      plan: { ...basePlan, allowedFiles: ['public/js/detail.js'], notDoing: ['不新增 UI 要素'] },
      changes: ['public/js/detail.js', '.detail-edit-mode-tag'],
      expect: '范围越界'
    },
    {
      name: '12:13 跳过六步审视直接动手（声明缺失）',
      plan: { ...basePlan, six: { ...basePlan.six, review: '' } },
      changes: [], expect: '六步审视缺少'
    },
    {
      name: '12-26 只改单个入口、未做关联清点（related 缺失）',
      plan: { ...basePlan, six: { ...basePlan.six, related: '' } },
      changes: [], expect: '六步审视缺少「related」'
    },
    {
      name: '12-26 关联清点只写「已检查」、未罗列相关操作（relatedOps 为空）',
      plan: { ...basePlan, relatedOps: [] },
      changes: [], expect: '关联清点缺少「relatedOps」'
    },
    {
      name: '12-26 相关操作清单缺处理方式（relatedOps 字段不全）',
      plan: { ...basePlan, relatedOps: [{ op: '批量抓取', module: 'batch.js', file: 'plugins/JMComic-Tag-Skill/batch.js', action: '读写 tags' }] },
      changes: [], expect: 'relatedOps 第 1 条缺少「handling」'
    },
    {
      name: '12:15 只做语法检查、未验证真实交互路径（验证缺失）',
      plan: { ...basePlan, allowedFiles: ['desktop/main.js'] },
      changes: ['desktop/main.js'], mode: 'check', logText: '### 12:15 六步', expect: '缺少「验证」记录'
    },
    {
      name: 'C4 新增散落 ignoredKey 实现（单一真相被破坏）',
      plan: { ...basePlan, allowedFiles: ['public/js/core.js'] },
      changes: ['public/js/core.js'], duplicates: ['public/js/core.js: 新增 ignoredKey() 定义'], expect: '新增 ignoredKey'
    },
    {
      name: '真实 data/ 改动无备份（数据安全）',
      plan: { ...basePlan, allowedFiles: ['data/library.json'], dataTouched: true, backup: '' },
      changes: ['data/library.json'], expect: '未声明备份路径'
    },
    {
      name: '2027-01-02 改插件功能却未声明并提交 plugin-store 分支（旧按钮重装即回退）',
      plan: { ...basePlan, allowedFiles: ['plugins/JMComic-Tag-Skill/frontend.js'], branches: ['main'] },
      changes: [], expect: '声明并提交 plugin-store'
    },
    {
      name: '未声明本次要提交的分支（branches 缺失）',
      plan: { ...basePlan, branches: [] },
      changes: [], expect: '缺少「branches」'
    }
  ];
  let pass = 0;
  for (const c of cases) {
    const r = evaluate({ ...c, logText: c.logText || '### 回放 六步 验证' });
    const hit = !r.ok && r.errors.some(e => e.includes(c.expect));
    console.log(`${hit ? 'PASS' : 'FAIL'}  ${c.name}${hit ? '' : '  => ' + JSON.stringify(r.errors)}`);
    if (hit) pass++;
  }
  console.log(`历史错误回放 ${pass}/${cases.length} 通过`);
  if (pass !== cases.length) process.exit(1);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'plan' && arg) doPlan(arg);
else if (cmd === 'check') doCheck();
else if (cmd === 'prove') doProve();
else { console.error('用法: node tools/preflight-guard.js plan <plan.json> | check | prove'); process.exit(1); }
