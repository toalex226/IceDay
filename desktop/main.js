'use strict';

const { app, BrowserWindow, Menu, shell, dialog, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const { start } = require('../server.js');
const store = require('../src/store');
const { applyProxy } = require('../src/proxy');
const { startMaximized } = require('./window-bounds');

let win = null;
let server = null;

app.setName('IceDay');
Menu.setApplicationMenu(null); // 原生客户端不需要浏览器式菜单

/* ---------------- 主进程异常兜底 ----------------
 * Electron 默认会给主进程的未捕获异常/未处理 Promise 拒绝弹系统错误框
 * （「A JavaScript error occurred in the main process」）。
 * 后台任务（代理断开后的抓取、Python 子进程管道出错、退出时的清理）不该用错误框打断用户，
 * 这里接管为只写日志：userData/main-errors.log（超过 512KB 轮转一份 .1）。 */
let mainErrorLog = '';
try { mainErrorLog = path.join(app.getPath('userData'), 'main-errors.log'); } catch (_) { mainErrorLog = ''; }
function logMainError(kind, err) {
  try {
    const text = err && err.stack ? err.stack : String(err);
    const line = '[' + new Date().toISOString() + '] ' + kind + ': ' + text + '\n';
    console.error(line.trim());
    if (!mainErrorLog) return;
    try {
      if (fs.existsSync(mainErrorLog) && fs.statSync(mainErrorLog).size > 512 * 1024) {
        fs.renameSync(mainErrorLog, mainErrorLog + '.1');
      }
    } catch (_) {}
    fs.appendFileSync(mainErrorLog, line, 'utf8');
  } catch (_) { /* 记录失败也不能影响应用 */ }
}
try { process.removeAllListeners('uncaughtException'); } catch (_) {}
process.on('uncaughtException', err => logMainError('uncaughtException', err));
process.on('unhandledRejection', reason => logMainError('unhandledRejection', reason));
// 去掉自动化指纹：抓取窗口要过站点的人机验证，不能带 Electron/自动化标识。
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else app.on('second-instance', () => {
  // win 可能指向已关闭的主窗口（旧实例退出过程中又开了一个）：先判活再操作，
  // 否则在销毁对象上调 isMinimized()/focus() 会抛「Object has been destroyed」把主进程打崩。
  if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.focus(); }
  else createWindow().catch(e => console.error(e)); // 主窗口已不在就重新开一个
});
if (!gotLock) return;

async function createWindow() {
  // 端口 0 = 由系统分配空闲端口，避免与已运行的服务/浏览器模式冲突
  const { port, server: srv } = await start(0);
  server = srv;
  // 启动即最大化（全屏工作区，保留标题栏，大窗口 8 本/行）。用工作区尺寸做初始尺寸，
  // 让页面首帧就按大档渲染，避免「先窗口化、再跳全屏」的闪烁。
  let initW = 1180, initH = 800, waW = 0, waH = 0;
  try {
    const wa = screen.getPrimaryDisplay().workAreaSize;
    if (wa && wa.width > 0 && wa.height > 0) {
      waW = wa.width; waH = wa.height;
      initW = waW; initH = waH;
    }
  } catch (_) { /* 无屏幕信息时退回默认尺寸 */ }
  win = new BrowserWindow({
    x: 0, y: 0, width: initW, height: initH, minWidth: 760, minHeight: 520,
    title: 'IceDay', backgroundColor: '#ffffff', show: false,
    icon: path.join(__dirname, '..', 'public', 'icon.png'),
    webPreferences: { nodeIntegration: false, contextIsolation: true, spellcheck: false }
  });
  // 隐藏状态下设置「向下还原」默认尺寸（一行 4 部）并最大化，再显示窗口：
  // 首帧即最大化的工作区大档，且系统记住 4 部还原尺寸。规则全部在 desktop/window-bounds.js。
  win.once('ready-to-show', () => {
    if (!win || win.isDestroyed()) return; // 窗口在显示前已被销毁（例如很快退出）时不要再操作它
    startMaximized(win, { width: waW, height: waH }, msg => console.log(msg));
    win.show();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // 主窗口关闭后把引用置空：second-instance / 退出逻辑不会再拿到已销毁对象。
  win.on('closed', () => { win = null; });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r'))) {
      e.preventDefault(); win.webContents.reload();
    }
  });
  // 关闭前先问页面：有没有正在抓取 / 未发表书评 / 阅读中 / 批量操作等，按情况给不同提示。
  let forceClose = false, closingGuard = false;
  win.on('close', async e => {
    if (forceClose) return;
    e.preventDefault();
    if (closingGuard) return; // 正在弹确认框，忽略重复的关闭请求
    closingGuard = true;
    let reasons = [];
    try {
      reasons = await Promise.race([
        win.webContents.executeJavaScript('window.__iceDayExitState ? window.__iceDayExitState() : []', true),
        new Promise(r => setTimeout(() => r([]), 1500))
      ]);
    } catch (_) { reasons = []; }
    if (!Array.isArray(reasons)) reasons = [];

    // 正常情况用软件内的确认卡；只有页面已崩溃/重载无法执行脚本时才退回系统弹窗。
    let confirmed = false;
    try {
      confirmed = await win.webContents.executeJavaScript(
        'window.__iceDayAskExit ? window.__iceDayAskExit(' + JSON.stringify(reasons) + ') : Promise.resolve(true)', true);
    } catch (_) {
      const message = !reasons.length ? '确定要退出 IceDay 吗？'
        : reasons.length === 1 ? reasons[0].text + '，是否退出？'
          : `有 ${reasons.length} 项操作尚未完成，是否退出？`;
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['取消', '退出软件'], defaultId: 0, cancelId: 0,
        title: '退出 IceDay', message, detail: reasons.length > 1 ? reasons.map(r => '· ' + r.text).join('\n') : (reasons[0]?.detail || '')
      }).catch(() => ({ response: 0 }));
      confirmed = response === 1;
    }
    closingGuard = false;
    if (confirmed) {
      // 抓取中退出：先让后端停止后续抓取，已抓到的每部都已落盘。
      if (reasons.some(r => r && r.key === 'fetch')) {
        fetch('http://127.0.0.1:' + port + '/api/metadata/batch-cancel', { method: 'POST' }).catch(() => {});
      }
      forceClose = true;
      // 直接 app.quit() 而不只是 win.close()：抓取窗口（隐藏 BrowserWindow）也算窗口，
      // 只关主窗口不会触发 window-all-closed，进程会带着后台抓取/网络请求继续挂着，
      // 之后退出代理（Clash）时后台请求失败就会弹错。app.quit 会关掉所有窗口再走 before-quit 清理。
      app.quit();
    }
  });
  // 先加载本地页面：此时默认 session 完全没有代理，127.0.0.1 必定可达。
  await win.loadURL('http://127.0.0.1:' + port);
  // 页面就绪后再套代理，代理只用于联网抓取。若代理地址不通也不会再让软件打不开
  // （本地页面已加载完成）；抓取时连接失败由抓取逻辑自己报错处理。
  try {
    const applied = await applyProxy(store.settings.proxy);
    if (applied) console.log('IceDay 网络代理已启用：' + applied);
  } catch (e) { console.error('应用网络代理失败：' + e.message); }
}

app.whenReady().then(async () => {
  // 启动先把上次保存的禁漫登录 Cookie 恢复到会话，避免重启/次日打开软件后登录态丢失。
  try { await require('../src/fetch-window').restoreSessionCookies(); } catch (_) {}
  await createWindow();
}).catch(e => {
  console.error(e);
  dialog.showErrorBox('IceDay 启动失败', String(e.message || e));
  app.quit();
});
app.on('window-all-closed', () => app.quit());
// 退出清理（幂等）：隐藏的抓取窗口不关掉进程就退不干净；Python 抓取子进程也要主动结束。
let backgroundStopped = false;
function stopBackground() {
  if (backgroundStopped) return;
  backgroundStopped = true;
  try { require('../src/fetch-window').flushSessionCookies(); } catch (_) {}
  try { require('../src/fetch-window').close(); } catch (_) {}
  try { require('../src/browser-cdp').releaseWorker(); } catch (_) {}
  try { require('../src/metadata').stopJmWorker('应用退出'); } catch (_) {}
  try { if (server) server.close(); } catch (_) {}
}
app.on('before-quit', stopBackground);
