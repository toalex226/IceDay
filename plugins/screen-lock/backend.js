'use strict';

/**
 * 锁屏插件后端：4–12 位数字 PIN（scrypt 加盐哈希）、立即锁定/解锁与无操作自动锁屏设置。
 * 状态只保存在本机 data/screen-lock.json；该文件属于插件私有数据，不会随 /api/bootstrap 下发。
 * 仅当插件已加载时由 src/plugin-manager.js 分发；插件停用后以下接口均返回 404。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sendJson } = require('../../src/api-shared');

const FILE = path.join(__dirname, '..', '..', 'data', 'screen-lock.json');
const PIN_RE = /^\d{4,12}$/;
// 锁屏外观：默认「暖纸 paper」，其余三套在个性化设置里切换。
const THEMES = ['paper', 'hush', 'aurora', 'dial'];
const DEFAULT_THEME = 'paper';
const normTheme = v => (THEMES.includes(v) ? v : DEFAULT_THEME);

function readState() {
  let raw = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed;
  } catch (_) { /* 还没有锁屏配置 */ }
  const n = Number(raw.idleMinutes);
  return {
    salt: typeof raw.salt === 'string' ? raw.salt : '',
    hash: typeof raw.hash === 'string' ? raw.hash : '',
    idleMinutes: Number.isFinite(n) ? Math.max(0, Math.min(1440, Math.floor(n))) : 0,
    theme: normTheme(raw.theme),
    locked: !!raw.locked
  };
}
function isConfigured(d) { return !!(d.salt && d.hash); }
function status(d) {
  // 密码是可选的：configured 仅表示是否设置了密码，锁定状态与自动锁屏不依赖它。
  return { configured: isConfigured(d), locked: d.locked, idleMinutes: d.idleMinutes, theme: d.theme };
}
function save(d) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(d, null, 2));
}
function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), Buffer.from(salt, 'hex'), 32).toString('hex');
}
function checkPin(pin, d) {
  if (!isConfigured(d) || !PIN_RE.test(String(pin ?? ''))) return false;
  const want = Buffer.from(d.hash, 'hex');
  const got = Buffer.from(hashPin(pin, d.salt), 'hex');
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
function sendStatus(res, d, extra = {}) {
  sendJson(res, 200, { ...status(d), ...extra });
  return true;
}
function fail(res, error) {
  sendJson(res, 400, { error });
  return true;
}

async function handle(req, res, u, body) {
  const p = u.pathname;
  if (!p.startsWith('/api/screen-lock/')) return null;
  const method = req.method.toUpperCase();
  const b = body && typeof body === 'object' ? body : {};
  try {
    if (p === '/api/screen-lock/status' && method === 'GET') return sendStatus(res, readState());

    if (p === '/api/screen-lock/lock' && method === 'POST') {
      const d = readState();
      d.locked = true;
      save(d);
      return sendStatus(res, d, { ok: true });
    }

    if (p === '/api/screen-lock/verify' && method === 'POST') {
      const d = readState();
      // 未设置密码时直接解锁；设置密码后才必须校验 PIN。
      if (isConfigured(d) && !checkPin(b.pin, d)) return fail(res, '锁屏密码错误');
      const noPass = !isConfigured(d);
      d.locked = false;
      save(d);
      return sendStatus(res, d, { ok: true, noPass });
    }

    if (p === '/api/screen-lock/password' && method === 'POST') {
      const d = readState();
      if (isConfigured(d) && !checkPin(b.currentPin, d)) return fail(res, '当前锁屏密码不正确');
      if (b.clear === true) {
        // 清除密码只取消解锁校验；锁屏与自动锁屏偏好保留。
        d.salt = ''; d.hash = '';
        save(d);
        return sendStatus(res, d, { ok: true });
      }
      const next = String(b.newPin ?? '');
      if (!PIN_RE.test(next)) return fail(res, '锁屏密码需为 4–12 位数字');
      const salt = crypto.randomBytes(16).toString('hex');
      d.salt = salt;
      d.hash = hashPin(next, salt);
      d.locked = false;
      save(d);
      return sendStatus(res, d, { ok: true });
    }

    if (p === '/api/screen-lock/settings' && method === 'POST') {
      const d = readState();
      if (b.idleMinutes !== undefined) {
        const n = Number(b.idleMinutes);
        if (!Number.isInteger(n) || n < 0 || n > 1440) return fail(res, '自动锁屏时间需为 0–1440 的整数分钟');
        d.idleMinutes = n;
      }
      if (b.theme !== undefined) {
        if (!THEMES.includes(b.theme)) return fail(res, '锁屏外观需为 paper / hush / aurora / dial 之一');
        d.theme = b.theme;
      }
      save(d);
      return sendStatus(res, d, { ok: true });
    }

    return null;
  } catch (e) {
    sendJson(res, 500, { error: '锁屏插件内部错误：' + (e.message || e) });
    return true;
  }
}

module.exports = function create() { return { handle }; };
