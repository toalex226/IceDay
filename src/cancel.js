'use strict';

/* IceDay · 进程内可取消操作注册表（唯一权威）
 * 前端每次发起可中断的耗时请求时生成一个 token 并随请求带上；
 * 点「取消」时 POST /api/cancel {token}，后端标记取消并立即触发挂在该 token 上的中断回调
 * （如 AbortController.abort / jmWorkerFetch.cancel），不必等超时。
 * 耗时循环必须异步分片让出事件循环，才能收到 /api/cancel 并及时停下。
 */
const crypto = require('crypto');

const MAX_TOKENS = 128; // 异常未释放时淘汰最旧条目，避免长时间运行内存缓慢增长
const tokens = new Map();

function ensure(id) {
  const key = String(id);
  let t = tokens.get(key);
  if (!t) {
    if (tokens.size > MAX_TOKENS) tokens.delete(tokens.keys().next().value);
    t = { canceled: false, listeners: new Set() };
    tokens.set(key, t);
  }
  return t;
}

function createToken() {
  const id = crypto.randomBytes(8).toString('hex');
  ensure(id);
  return id;
}

function isCanceled(id) {
  return !!(id && tokens.get(String(id))?.canceled);
}

/** 标记取消并立即触发所有中断回调；token 可由前端生成，首次出现时直接建条目。 */
function cancelToken(id) {
  if (!id) return false;
  const t = ensure(id);
  if (t.canceled) return true;
  t.canceled = true;
  for (const fn of [...t.listeners]) {
    try { fn(); } catch (_) { /* 单个中断回调失败不影响其它 */ }
  }
  return true;
}

function releaseToken(id) {
  if (id) tokens.delete(String(id));
}

/** 注册取消时的即时中断回调（如 abort 在途 HTTP 请求），返回注销函数。 */
function onCancel(id, fn) {
  if (!id || typeof fn !== 'function') return () => {};
  const t = ensure(id);
  if (t.canceled) { fn(); return () => {}; }
  t.listeners.add(fn);
  return () => t.listeners.delete(fn);
}

function canceller(id) {
  return () => isCanceled(id);
}

/** 取消信号：上层据此跳过失败计数/失败库标记/失联检测，只落盘已完成部分。 */
function cancelError() {
  const e = new Error('操作已取消');
  e.canceled = true;
  return e;
}

module.exports = { createToken, isCanceled, cancelToken, releaseToken, onCancel, canceller, cancelError };
