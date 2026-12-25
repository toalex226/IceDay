'use strict';

/**
 * 呼吸柔雾背景色插件后端：内容区 / 左栏各自独立的配色 id 与呼吸动画开关。
 * 状态只保存在插件私有文件 data/breath-bloom.json，不进 library.json 的 settings 白名单；
 * 仅当插件已加载时由 src/plugin-manager.js 分发，插件停用后接口自然返回 404。
 */
const fs = require('fs');
const path = require('path');
const { sendJson } = require('../../src/api-shared');

const FILE = path.join(__dirname, '..', '..', 'data', 'breath-bloom.json');
/** 与前端 BLOOM_PALETTES 对应的合法配色 id；空串表示该区域不使用呼吸柔雾。 */
const VALID_IDS = new Set([
  '', 'optimus-peach', 'glacier-mist', 'sakura-silk', 'citrus-sun', 'wisteria-air',
  'matcha-dew', 'coral-dawn', 'honey-champagne', 'lagoon-breeze', 'rose-quartz'
]);

function readState() {
  let raw = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed;
  } catch (_) { /* 首次使用或配置损坏时按关闭处理 */ }
  return {
    content: VALID_IDS.has(raw.content) ? raw.content : '',
    nav: VALID_IDS.has(raw.nav) ? raw.nav : '',
    motion: raw.motion !== false
  };
}

function save(d) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(d, null, 2));
}

async function handle(req, res, u, body) {
  const p = u.pathname;
  if (!p.startsWith('/api/breath-bloom/')) return null;
  const method = req.method.toUpperCase();
  const b = body && typeof body === 'object' ? body : {};
  try {
    if (p === '/api/breath-bloom/status' && method === 'GET') {
      return sendJson(res, 200, readState());
    }
    if (p === '/api/breath-bloom/settings' && method === 'POST') {
      const d = readState();
      for (const area of ['content', 'nav']) {
        if (b[area] !== undefined) {
          const id = String(b[area] ?? '').trim();
          if (!VALID_IDS.has(id)) return sendJson(res, 400, { error: '呼吸柔雾配色不存在' });
          d[area] = id;
        }
      }
      if (b.motion !== undefined) d.motion = !!b.motion;
      save(d);
      return sendJson(res, 200, { ...d, ok: true });
    }
    return null;
  } catch (e) {
    return sendJson(res, 500, { error: e.message || '保存呼吸柔雾设置失败' });
  }
}

module.exports = function create() { return { handle }; };
