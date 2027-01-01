'use strict';
/** 常驻 Python jmcomic 子进程管理：启动、登录态复用、空闲退出与单次抓取调度。 */
const { isCanceled, onCancel, cancelError } = require('../cancel');
const { siteError } = require('./http');

const { spawn } = require('child_process');
const pathMod = require('path');
let _jmcomicPy = null;
function jmcomicScriptPath() {
  if (_jmcomicPy === null) {
    _jmcomicPy = pathMod.join(require('../root').APP_ROOT, 'src', 'jmcomic_fetch.py');
  }
  return _jmcomicPy;
}
/**
 * 启动 jmcomic 兜底抓取（异步，绝不阻塞事件循环）。
 * 之前用 spawnSync：站点被墙时这一次调用要 50 秒，整台服务（含页面请求）全部卡死，
 * 表现出来就是「抓取一直没反应 / 别的页面也转圈」。
 * 返回 { promise, cancel }：直连成功时 cancel() 直接杀掉子进程，不白等。
 *
 * Python 解释器按候选依次尝试并记住能用的那个：桌面端从图形界面启动时 PATH 常和终端不同，
 * 「python」可能落到 Microsoft Store 的空壳上（一跑就退），不换一个就永远抓不到东西。
 */
const PY_CANDIDATES = () => {
  if (process.env.PYTHON) return [process.env.PYTHON];
  return process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];
};
let workingPython = null;
/** 禁漫账号从设置里取（已配置就一律带登录态抓；未配置则匿名抓）。 */
function jmEnv(settings) {
  const env = Object.assign({}, process.env);
  const u = String((settings && settings.jmUser) || '').trim();
  const p = String((settings && settings.jmPass) || '');
  if (u && p) { env.ICEDAY_JM_USER = u; env.ICEDAY_JM_PASS = p; }
  return env;
}
/* ---------------- 常驻 jmcomic 工作进程 ---------------- */

/**
 * 以前每部作品单起一个 python 进程：每次都要重新探测域名、重新登录禁漫，光启动就 5~10 秒。
 * 批量几百部时这部分开销远大于抓取本身，登录态也被白白重建几百次（容易被站点当成异常账号）。
 * 现在只起一个常驻 worker，用 stdin/stdout 逐行 JSON 收发：域名探测和登录各做一次，
 * 之后每部只发一个 API 请求（1~2 秒）。
 */
const JM_IDLE_MS = 180000;    // 空闲 3 分钟自动退出，不常驻占内存
const JM_START_MS = 60000;    // 首次启动要探测域名 + 登录，给足时间
const JM_REQUEST_MS = 45000;  // 单个禁漫号

const jmWorker = {
  child: null,
  key: '',        // 当前 worker 对应的账号；账号改了必须重启，别拿旧登录态去抓
  seq: 0,
  ready: null,    // 启动中 / 已就绪：Promise<{ ok, error?, login?, loggedIn?, user? }>
  pending: new Map(),
  blocked: null,  // 同一账号下已判定起不来（登录失败 / 环境不可用），不再每部都白等一分钟
  idle: null,
};

/** 账号变了就换一个 worker：旧进程里的登录态属于旧账号。 */
function jmWorkerKey(settings) {
  const u = String((settings && settings.jmUser) || '').trim();
  const p = String((settings && settings.jmPass) || '');
  return (u && p) ? u + '\u0000' + p : '';
}

function stopJmWorker(reason) {
  const child = jmWorker.child;
  jmWorker.child = null;
  jmWorker.ready = null;
  if (jmWorker.idle) { clearTimeout(jmWorker.idle); jmWorker.idle = null; }
  const tasks = [...jmWorker.pending.values()];
  jmWorker.pending.clear();
  for (const t of tasks) {
    clearTimeout(t.timer);
    t.resolve({ error: reason || 'jmcomic 工作进程已停止' });
  }
  if (child) { try { child.kill(); } catch (_) {} }
}

function touchJmIdle() {
  if (jmWorker.idle) clearTimeout(jmWorker.idle);
  jmWorker.idle = setTimeout(() => stopJmWorker('jmcomic 空闲退出'), JM_IDLE_MS);
  if (jmWorker.idle.unref) jmWorker.idle.unref();
}

/** 起一个 worker 并等它回报登录结果；解释器按候选依次尝试（桌面端 PATH 常和终端不同）。 */
function spawnJmWorker(settings) {
  const env = jmEnv(settings);
  const pyList = workingPython ? [workingPython] : PY_CANDIDATES();
  return new Promise(resolve => {
    let idx = 0;
    let settled = false;
    let sawOutput = false;
    let child = null;
    const finish = v => { if (!settled) { settled = true; resolve(v); } };
    const start = () => {
      if (settled) return;
      if (idx >= pyList.length) {
        return finish({ ok: false, login: false, error: '没有可用的 Python 环境，无法登录禁漫' });
      }
      let out = '';
      try {
        child = spawn(pyList[idx], [jmcomicScriptPath(), '--serve'],
          { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env });
      } catch (_) { idx++; return start(); }
      jmWorker.child = child;
      const onLine = line => {
        let j = null;
        try { j = JSON.parse(line); } catch (_) { return; } // jmcomic 自己的日志行，丢掉
        if (!j) return;
        if (j.event === 'ready') {
          if (!j.ok) {
            jmWorker.blocked = { key: jmWorker.key, error: j.error || '禁漫登录失败', login: !!j.login };
            try { child.kill(); } catch (_) {}
            return finish({ ok: false, login: !!j.login, error: j.error || '禁漫登录失败' });
          }
          workingPython = pyList[idx];
          touchJmIdle();
          return finish({ ok: true, loggedIn: !!j.loggedIn, user: j.user || '' });
        }
        const t = jmWorker.pending.get(j.seq);
        if (!t) return;
        jmWorker.pending.delete(j.seq);
        clearTimeout(t.timer);
        touchJmIdle();
        t.resolve(j.skipped ? null : j);
      };
      child.stdout.on('data', d => {
        sawOutput = true;
        out += String(d);
        let i;
        while ((i = out.indexOf('\n')) >= 0) {
          const line = out.slice(0, i).trim();
          out = out.slice(i + 1);
          if (line) onLine(line);
        }
        // 只剩没写完的半行；日志刷屏时别让缓冲无限增长
        if (out.length > 65536) out = out.slice(-4096);
      });
      // spawn 失败（解释器不存在）只会发 error + close，统一交给 close 换下一个候选，
      // 这里再调 start 会同时起两个子进程。
      child.on('error', () => {});
      // 子进程在代理断开/退出时可能先退出，之后管道写入失败的 EPIPE 是异步 error 事件，
      // try/catch 抓不到；不监听会变成主进程未捕获异常（Electron 会弹错误框）。
      try { if (child.stdin) child.stdin.on('error', () => {}); } catch (_) {}
      child.on('close', () => {
        if (jmWorker.child === child) {
          jmWorker.child = null;
          jmWorker.ready = null;
          if (jmWorker.idle) { clearTimeout(jmWorker.idle); jmWorker.idle = null; }
          const tasks = [...jmWorker.pending.values()];
          jmWorker.pending.clear();
          for (const t of tasks) { clearTimeout(t.timer); t.resolve({ error: 'jmcomic 工作进程已退出' }); }
        }
        if (settled) return;
        // 还没回 ready 就退出：解释器不存在 / Microsoft Store 空壳 —— 换下一个候选。
        if (!sawOutput) { idx++; return start(); }
        finish({ ok: false, login: false, error: 'jmcomic 工作进程启动后立即退出（可能没装 jmcomic）' });
      });
    };
    start();
  });
}

function ensureJmWorker(settings) {
  const key = jmWorkerKey(settings);
  if (jmWorker.blocked && jmWorker.blocked.key === key) {
    const b = jmWorker.blocked;
    return Promise.resolve({ ok: false, login: b.login, error: b.error });
  }
  if (jmWorker.ready && jmWorker.child && !jmWorker.child.killed && jmWorker.key === key) return jmWorker.ready;
  if (jmWorker.key !== key) {
    jmWorker.key = key;
    jmWorker.blocked = null;
    stopJmWorker('禁漫账号已变更，重启 jmcomic');
  }
  if (jmWorker.ready) return jmWorker.ready;
  let startTimer = null;
  const timeoutP = new Promise(resolve => {
    startTimer = setTimeout(() => {
      stopJmWorker('jmcomic 启动超时');
      resolve({ ok: false, login: false, error: '禁漫抓取启动超时（网络不通，或本机没装 jmcomic）' });
    }, JM_START_MS);
    if (startTimer.unref) startTimer.unref();
  });
  jmWorker.ready = Promise.race([spawnJmWorker(settings), timeoutP]).then(v => {
    clearTimeout(startTimer);
    if (!v || !v.ok) jmWorker.ready = null;
    return v;
  });
  return jmWorker.ready;
}

/**
 * 让 worker 抓一个禁漫号。返回 { promise, cancel }：直连已经拿到数据时 cancel() 把还没开始
 * 的请求丢掉（worker 里标 discard），不白耗一次站点请求、也不丢登录态。
 */
function jmWorkerFetch(raw, settings, cancelToken = '') {
  const state = { canceled: false, seq: 0 };
  const promise = (async () => {
    if (isCanceled(cancelToken)) return null;
    const ready = await ensureJmWorker(settings);
    if (isCanceled(cancelToken)) return null;
    if (!ready || !ready.ok) {
      const msg = (ready && ready.error) || '禁漫登录失败';
      return { error: msg, loginError: ready && ready.login ? msg : '' };
    }
    if (state.canceled) return null;
    const child = jmWorker.child;
    if (!child || !child.stdin || child.stdin.destroyed) return { error: 'jmcomic 工作进程不可用' };
    const seq = ++jmWorker.seq;
    state.seq = seq;
    return await new Promise(resolve => {
      const timer = setTimeout(() => {
        jmWorker.pending.delete(seq);
        stopJmWorker('jmcomic 请求超时');
        resolve({ error: '抓取超时（站点无响应或域名失效）' });
      }, JM_REQUEST_MS);
      jmWorker.pending.set(seq, { resolve, timer });
      try {
        child.stdin.write(JSON.stringify({ cmd: 'fetch', seq, code: String(raw) }) + '\n');
      } catch (_) {
        jmWorker.pending.delete(seq);
        clearTimeout(timer);
        resolve({ error: '无法向 jmcomic 工作进程发送请求' });
      }
    });
  })();
  const task = {
    promise,
    cancel() {
      state.canceled = true;
      const t = jmWorker.pending.get(state.seq);
      if (!t) return;
      jmWorker.pending.delete(state.seq);
      clearTimeout(t.timer);
      t.resolve(null);
      try {
        if (jmWorker.child && jmWorker.child.stdin) {
          jmWorker.child.stdin.write(JSON.stringify({ cmd: 'discard', seq: state.seq }) + '\n');
        }
      } catch (_) { /* 进程已退出，无所谓 */ }
    }
  };
  onCancel(cancelToken, () => task.cancel()); // 点取消立即丢掉在途 jmcomic 请求，不白等超时
  return task;
}

/** 与原一次性进程时代的接口保持一致，上层（fetchOnline）不用改。 */
function startJmcomicFallback(raw, settings, cancelToken = '') {
  const task = jmWorkerFetch(raw, settings, cancelToken);
  let lastError = '';
  const promise = task.promise.then(item => {
    if (!item) return null;
    if (item.error) {
      lastError = item.loginError ? '禁漫登录失败：' + item.loginError : String(item.error);
      return null;
    }
    return (item.title || (item.tags || []).length) ? item : null;
  });
  return { promise, getError: () => lastError, cancel: task.cancel };
}


module.exports = {
  jmcomicScriptPath, jmWorker, jmWorkerKey, stopJmWorker,
  ensureJmWorker, jmWorkerFetch, startJmcomicFallback
};
