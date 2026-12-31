'use strict';
/**
 * L2 接口测试：插件生命周期（发现 / 静态资源 / 后端路由分发 / 启停 / 免责声明 / 卸载清理）。
 * 全程在独立沙盒执行，真实 data/ 前后 SHA-256 校验不变。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createSandbox, realDataHashes } = require('../helpers/sandbox');

let sb, hashesBefore, pluginDir;

test.before(async () => {
  hashesBefore = realDataHashes();
  sb = createSandbox();
  // 在沙盒 plugins/ 下放入一个最小测试插件（不触碰真实仓库 plugins/）
  pluginDir = path.join(sb.dir, 'plugins', 'test-demo');
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify({
    id: 'test-demo',
    name: '测试插件',
    version: '1.0.0',
    description: '用于验证插件启停、资源服务与卸载清理',
    frontend: 'frontend.js',
    backend: 'backend.js'
  }, null, 2));
  fs.writeFileSync(path.join(pluginDir, 'frontend.js'), 'window.__ICEDAY_TEST_DEMO = true;\n');
  fs.writeFileSync(path.join(pluginDir, 'backend.js'), [
    "'use strict';",
    "module.exports = function create() {",
    "  async function handle(req, res, u) {",
    "    if (u.pathname === '/api/test-demo/ping') {",
    "      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });",
    "      res.end(JSON.stringify({ ok: true, plugin: 'test-demo' }));",
    "      return true;",
    "    }",
    "    return false;",
    "  }",
    "  return { handle };",
    "};"
  ].join('\n'));
  await sb.start();
});

test.after(async () => {
  try { await sb.api('POST', '/api/flush', {}); } catch (_) {}
  await sb.stop();
  sb.cleanup();
  assert.deepEqual(realDataHashes(), hashesBefore, '真实 data/library.json 与 data/user.json 不得被测试改动');
});

test('P-01 GET /api/plugins 能发现沙盒插件并默认启用', async () => {
  const r = await sb.api('GET', '/api/plugins');
  assert.equal(r.status, 200);
  const item = (r.json.plugins || []).find(p => p.id === 'test-demo');
  assert.ok(item, '插件列表应包含 test-demo');
  assert.equal(item.installed, true);
  assert.equal(item.enabled, true);
});

test('P-02 插件前端资源与后端路由在启用态正常工作', async () => {
  const asset = await sb.api('GET', '/api/plugins/test-demo/asset?file=frontend.js');
  assert.equal(asset.status, 200);
  assert.ok(asset.text.includes('__ICEDAY_TEST_DEMO'));

  const ping = await sb.api('GET', '/api/test-demo/ping');
  assert.equal(ping.status, 200);
  assert.equal(ping.json.ok, true);
  assert.equal(ping.json.plugin, 'test-demo');
});

test('P-03 停用插件后后端路由失效，重新启用后恢复', async () => {
  const off = await sb.api('POST', '/api/plugins/test-demo/toggle', { enabled: false });
  assert.equal(off.status, 200);
  assert.equal(off.json.enabled, false);

  const pingOff = await sb.api('GET', '/api/test-demo/ping');
  assert.equal(pingOff.status, 404);

  const on = await sb.api('POST', '/api/plugins/test-demo/toggle', { enabled: true });
  assert.equal(on.status, 200);
  assert.equal(on.json.enabled, true);

  const pingOn = await sb.api('GET', '/api/test-demo/ping');
  assert.equal(pingOn.status, 200);
  assert.equal(pingOn.json.ok, true);
});

test('P-04 免责声明接口返回三语正文', async () => {
  const r = await sb.api('GET', '/api/plugins/disclaimer');
  assert.equal(r.status, 200);
  const codes = (r.json.languages || []).map(x => x.code).sort();
  assert.deepEqual(codes, ['en', 'ja', 'zh']);
});

test('P-05 卸载插件后目录与路由均清理', async () => {
  const del = await sb.api('DELETE', '/api/plugins/test-demo');
  assert.equal(del.status, 200);
  assert.equal(fs.existsSync(pluginDir), false, '插件目录应已删除');

  const list = await sb.api('GET', '/api/plugins');
  assert.ok(!(list.json.plugins || []).some(p => p.id === 'test-demo'));

  const ping = await sb.api('GET', '/api/test-demo/ping');
  assert.equal(ping.status, 404);
});
