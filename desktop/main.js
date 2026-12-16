'use strict';

const { app, BrowserWindow, Menu, shell, dialog, screen } = require('electron');
const path = require('path');
const { start } = require('../server.js');
const store = require('../src/store');
const { applyProxy } = require('../src/proxy');

let win = null;
let server = null;

app.setName('IceDay');
Menu.setApplicationMenu(null); // 原生客户端不需要浏览器式菜单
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
  // 启动即最大化（保留标题栏）。关键：用屏幕工作区尺寸做初始尺寸，让页面首帧就按全屏渲染。
  // 若先用 1180x800 建窗、ready-to-show 再 maximize，页面会先按小窗口画一遍（4 列/32 本），
  // resize 后才重绘成全屏数量（8 列/64 本），用户就看到「先窗口化、再跳全屏」的闪烁。
  // 用工作区尺寸初始化既不破坏 ready-to-show 的无闪烁显示，也让首帧档位一次到位。
  let initW = 1180, initH = 800;
  try {
    const wa = screen.getPrimaryDisplay().workAreaSize;
    if (wa && wa.width > 0 && wa.height > 0) { initW = wa.width; initH = wa.height; }
  } catch (_) { /* 无屏幕信息时退回默认尺寸 */ }
  win = new BrowserWindow({
    width: initW, height: initH, minWidth: 760, minHeight: 520,
    title: 'IceDay', backgroundColor: '#ffffff', show: false,
    icon: path.join(__dirname, '..', 'public', 'icon.png'),
    webPreferences: { nodeIntegration: false, contextIsolation: true, spellcheck: false }
  });
  // 置为最大化状态；页面首帧已是全屏尺寸，不会再跳档。
  // 用 setNormalBounds 把「还原」后的尺寸设回原来的 1180x800（居中），保留原来的窗口语义。
  win.once('ready-to-show', () => {
    try {
      const wa = screen.getPrimaryDisplay().workAreaSize;
      const nx = Math.max(0, Math.round((wa.width - 1180) / 2));
      const ny = Math.max(0, Math.round((wa.height - 800) / 2));
      win.setNormalBounds({ x: nx, y: ny, width: 1180, height: 800 });
    } catch (_) {}
    win.maximize();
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
      win.close();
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

app.whenReady().then(createWindow).catch(e => {
  console.error(e);
  dialog.showErrorBox('IceDay 启动失败', String(e.message || e));
  app.quit();
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { if (server) try { server.close(); } catch (_) {} });
