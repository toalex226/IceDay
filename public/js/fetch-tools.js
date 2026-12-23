/* IceDay 前端 · fetch-tools.js
 * 元数据导入与抓取工具：剪贴板、代理、禁漫账号、抓取窗口、批量抓取状态。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 剪贴板导入：数据爬取主通道（完全不走网络） ---------------- */
const clipLog = [];      // 一次连续导入的累计清单
let clipBusy = false;

/** 渲染进程能读到就带上；读不到留空，由后端主进程的 clipboard 兜底。 */
async function readClipboardHtmlFront() {
  try {
    if (navigator.clipboard?.read) {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        if (it.types && it.types.includes('text/html')) {
          const html = await (await it.getType('text/html')).text();
          if (html && html.length > 200) return html;
        }
      }
    }
  } catch (_) { /* 权限或格式不支持时交给后端 */ }
  try {
    const txt = navigator.clipboard?.readText ? await navigator.clipboard.readText() : '';
    if (txt && /<html|<div|data-type=|album_photo_cover|<a\b/i.test(txt)) return txt;
  } catch (_) {}
  return '';
}

/** 把解析到的字段逐项列出来，让用户看得到这次到底抓到了什么。 */
function clipFieldList(meta) {
  const rows = [
    ['作品名', meta.title], ['禁漫号', meta.albumId],
    ['分类标签', (meta.tags || []).join('、')], ['作者', (meta.authors || []).join('、')],
    ['登场人物', (meta.characters || []).join('、')], ['原作（角色出处）', (meta.works || []).join('、')],
    ['简介', meta.description], ['发布日期', meta.publishDate]
  ];
  return rows.filter(([, v]) => v && String(v).trim()).map(([k, v]) =>
    `<div class="clip-field"><span class="clip-k">${esc(k)}</span><span class="clip-v">${esc(String(v).slice(0, 800))}</span></div>`).join('')
    || '<div class="hint">这个页面里没有解析出任何可用字段</div>';
}

function showClipResult(r) {
  const c = r.comic || {}, m = r.meta || {}, k = r.counts || {};
  const continuous = clipLog.length > 1;
  const logHtml = continuous ? `<div class="clip-log"><div class="hint" style="margin:0 0 6px">本次连续导入 ${clipLog.length} 部：</div>${clipLog.map((x, i) =>
    `<div class="clip-log-row">${i + 1}. ${esc(x.comic?.title || '?')}<span>${esc(x.matchedBy || '')} · 标签 ${x.counts?.tags || 0} / 人物 ${x.counts?.characters || 0}</span></div>`).join('')}</div>` : '';
  modal(`已从剪贴板导入${continuous ? ' · 第 ' + clipLog.length + ' 部' : ''}`,
    `<div class="clip-result">
      <div class="clip-ok-head"><b>${esc(c.title || m.title || '已导入')}</b>
        <span class="clip-badge">${esc(r.matchedBy || '')}${r.clearedFailed ? ' · 已移出失败库' : ''}</span></div>
      <div class="hint" style="margin:0 0 10px">实际写回：${k.tags || 0} 个分类标签 · ${k.authors || 0} 位作者 · ${k.characters || 0} 位登场人物 · ${k.works || 0} 个原作。下面是这次从页面里解析到的内容：</div>
      <div class="clip-fields">${clipFieldList(m)}</div>
      ${logHtml}
      <div class="hint" style="margin:10px 0 0">想连续导入就别关这个窗口：切到浏览器复制下一部，回来再按一次 ${esc(hotkeyLabel(actionKey('hotkeyImportMeta')))}，结果会累计在下面。</div>
    </div>`,
    `<span class="spacer"></span><button class="btn" id="clipGoDetail">打开作品详情</button><button class="btn primary" data-close>完成</button>`);
  const goBtn = $('#clipGoDetail');
  if (goBtn) goBtn.onclick = () => { const id = c.id; closeModal(); if (id) go('detail', { comicId: id }); };
}

function showClipError(r) {
  modal('导入未成功',
    `<div class="clip-err">${esc(r.error || '未知原因')}</div>
     <div class="hint" style="margin:10px 0">常见原因：复制到了验证页 / 列表页、只选中了一小段文字，或库里没有这个禁漫号。${r.reason === 'no_match' ? '可先打开对应作品的详情页，再按一次快捷键，软件会以当前作品为准。' : ''}</div>
     ${r.meta ? `<div class="clip-fields">${clipFieldList(r.meta)}</div>` : ''}`,
    `<span class="spacer"></span><button class="btn" id="clipErrHelp">查看详细用法</button><button class="btn primary" data-close>知道了</button>`);
  const h = $('#clipErrHelp');
  if (h) h.onclick = showClipHelp;
}

function showClipHelp() {
  modal('复制页面的正确姿势',
    `<div class="clip-help">
      <p><b>方式一（最简单）</b>：在浏览器打开作品详情页，等真正加载出内容，按 <kbd>Ctrl</kbd>+<kbd>A</kbd> 全选、<kbd>Ctrl</kbd>+<kbd>C</kbd> 复制。复制的是渲染后的页面，软件会从里面的链接认出禁漫号。</p>
      <p><b>方式二（最稳）</b>：页面右键「查看网页源代码」，在新标签里 <kbd>Ctrl</kbd>+<kbd>A</kbd> → <kbd>Ctrl</kbd>+<kbd>C</kbd>。源码含 canonical 声明，识别最准。</p>
      <p><b>方式三</b>：把页面 HTML 粘进详情页「导入元数据」的输入框，点「解析并导入」。</p>
      <div class="hint" style="margin:0">注意：别停在 Cloudflare 的 <i>Just a moment…</i> 验证页复制；若库里没有这个禁漫号，先打开对应作品详情页，软件会以当前作品为准并做同号校验。结果窗口不关可以连续导入多部。</div>
    </div>`,
    `<span class="spacer"></span><button class="btn primary" data-close>知道了</button>`);
}

async function importMetaFromClipboard() {
  if (clipBusy) return toast('正在解析上一个页面，请稍候');
  clipBusy = true;
  try {
    const html = await readClipboardHtmlFront();
    const targetId = state.view === 'detail' && state.detail?.id ? state.detail.id : '';
    // 前端读到就带上；读不到时 body 很小，后端主进程会自己读系统剪贴板。
    const r = await api('/api/metadata/clipboard', { method: 'POST', body: html ? { html, targetId } : { targetId } });
    if (!r.ok) return showClipError(r);
    // 结果窗口还开着=连续导入，累计；已关闭=新一轮，清空重来。
    if ($('#overlay').hidden) clipLog.length = 0;
    clipLog.push(r);
    if (state.view === 'detail' && r.comic?.id === state.comicId) {
      state.detail = await api('/api/comics/' + encodeURIComponent(r.comic.id));
    }
    await bootstrap();
    showClipResult(r);
  } catch (e) { toast(e.message); }
  finally { clipBusy = false; }
}

function importMeta() {
  modal('导入元数据', `<div class="hint" style="margin:0 0 10px">粘贴对应作品页面的 HTML 源码，仅解析作品名、标签、作者、作品（角色出处）、登场人物、简介等纯文本要素并合并入本地库。</div>
    <textarea id="metaHtml" style="width:100%;min-height:180px;border:1px solid #ddd;border-radius:3px;padding:9px;font-size:12px" placeholder="在此粘贴页面 HTML…"></textarea>
    <div class="form-row" style="margin:10px 0 0"><label>&nbsp;</label>
      <button class="btn small" id="metaFromClip">从剪贴板读入上方输入框</button>
      <button class="btn small primary" id="metaClipAuto">一键导入（自动匹配作品）</button></div>`,
    `<span class="spacer"></span><button class="btn" data-close>取消</button><button class="btn primary" id="metaOk">解析并导入</button>`);
  const ta = $('#metaHtml');
  // 浏览器里 Ctrl+C 复制的是富文本：直接取 text/html，比粘进来的纯文本更完整。
  if (ta) ta.addEventListener('paste', e => {
    const h = e.clipboardData?.getData('text/html');
    if (h && h.length > 300) { e.preventDefault(); ta.value = h; toast('已读入页面 HTML'); }
  });
  const fromClip = $('#metaFromClip');
  if (fromClip) fromClip.onclick = async () => {
    const h = await readClipboardHtmlFront();
    if (h) { ta.value = h; toast('已读入剪贴板里的页面，点「解析并导入」生效'); }
    else toast('前端读不到剪贴板，请直接 Ctrl+V 粘贴到上面的输入框');
  };
  const auto = $('#metaClipAuto');
  if (auto) auto.onclick = () => importMetaFromClipboard();
  $('#metaOk').onclick = async () => {
    const html = $('#metaHtml').value.trim(); if (!html) return toast('请先粘贴 HTML');
    try {
      const r = await api('/api/metadata/import', { method: 'POST', body: { id: state.detail.id, html } });
      closeModal(); state.detail = r; await bootstrap(); toast('元数据已导入');
    } catch (e) { toast(e.message); }
  };
}

/* ---------------- 设置页：网络代理 ---------------- */
async function refreshProxyStatus() {
  try {
    const r = await api('/api/proxy/status');
    const lab = $('#sysProxyLabel');
    if (lab) lab.textContent = r.system || '未检测到系统代理';
    const inp = $('#setProxy');
    if (inp && !inp.value) inp.placeholder = r.system ? `留空=用系统代理（${r.system}）` : '留空=用系统代理；off=直连';
  } catch (_) { /* 非关键 */ }
}
async function applyProxySetting() {
  const val = $('#setProxy')?.value.trim() || '';
  const out = $('#proxyResult'); if (out) out.textContent = '应用中…';
  try {
    const r = await api('/api/proxy/apply', { method: 'POST', body: { proxy: val } });
    if (out) out.textContent = r.applied ? '已启用：' + r.applied : '已设为直连';
    toast(r.applied ? '网络代理已启用：' + r.applied : '已关闭代理，改为直连');
    await refreshProxyStatus();
  } catch (e) { if (out) out.textContent = e.message; toast(e.message); }
}
async function testProxy() {
  const out = $('#proxyResult'); if (out) out.textContent = '正在测试…';
  try {
    const r = await api('/api/proxy/test', { method: 'POST', body: { url: 'https://www.baidu.com', timeout: 12000 } });
    if (out) out.textContent = r.ok ? `连通正常（HTTP ${r.status}，${r.elapsed}ms）` : `连接失败：${r.error}（${r.elapsed}ms）`;
  } catch (e) { if (out) out.textContent = e.message; }
}

/**
 * 回填禁漫账号密码：密码只存本机（data/library.json），设置页直接显示在输入框里，
 * 需要遮挡时用右侧小眼睛切换掩码。只回填空输入框，不覆盖用户已经输入的内容。
 */
async function fillJmAccount() {
  const u = $('#setJmUser'), p = $('#setJmPass');
  if (!u && !p) return;
  let acc = null;
  try { acc = await api('/api/jm/account'); } catch (_) { return; }
  if (!acc) return;
  if (u && !u.value) u.value = acc.user || '';
  if (p && !p.value) p.value = acc.pass || '';
}

/**
 * 保存禁漫账号：填完就存。
 * 账号密码以前只在页面底部「保存设置」时才落盘，用户点「测试登录」测完就以为存过了，
 * 下次进来输入框空的、以为软件没记住——所以单独走这里，并在输入框失焦时自动调用。
 */
async function saveJmAccount(opts = {}) {
  const userEl = $('#setJmUser'), passEl = $('#setJmPass'), out = $('#jmResult');
  if (!userEl && !passEl) return false;
  const user = userEl ? userEl.value.trim() : '';
  const pass = passEl ? passEl.value : '';
  // 什么都没填：如果本来就没存过账号，那没什么可写；
  // 如果存过账号而用户把输入框清空了，那就是「要清掉」，得照清。
  const savedUser = String(state.boot?.settings?.jmUser || '');
  if (!user && !pass && !savedUser && !opts.force) return false;
  if (pass && !user) { if (out && !opts.keepHint) out.textContent = '请先填账号，再保存密码'; return false; }
  const body = { jmUser: user };
  if (pass) body.jmPass = pass;       // 密码框留空=保留原来那份，不覆盖
  if (!user) body.clearJmPass = true; // 把账号清空等于清除账号，别留下对不上号的旧密码
  try {
    const r = await api('/api/settings', { method: 'POST', body });
    // 不回整页 bootstrap：那会把设置页其他还没保存的输入（代理、站点地址…）一起刷掉。
    // 只把服务端确认过的状态合回本地，然后就地更新这几个控件。
    if (r && r.settings) {
      if (!state.boot.settings) state.boot.settings = {};
      Object.assign(state.boot.settings, r.settings);
    }
    const saved = !!(state.boot?.settings?.jmUser && state.boot.settings.jmPassSet);
    if (passEl) {
      // 不要清空密码框：清空会让人以为「密码没存上」。保留刚才输入的内容，想改直接改；
      // 留空提交仍然表示「沿用已存的那份」，不会把密码覆盖成空。
      passEl.placeholder = saved ? '已保存' : '未设置';
    }
    const clearBtn = $('#jmClearBtn'); if (clearBtn) clearBtn.disabled = !saved;
    if (out && !opts.keepHint) {
      out.textContent = !user ? '账号已清空'
        : saved ? `已保存账号 ${user}（密码已存本机）` : '账号已保存，还缺密码';
    }
    if (!opts.silent) toast(!user ? '已清除禁漫账号' : (saved ? '禁漫账号已保存' : '账号已保存，请再填密码'));
    return true;
  } catch (e) {
    if (out && !opts.keepHint) out.textContent = '保存失败：' + e.message;
    if (!opts.silent) toast(e.message);
    return false;
  }
}

/** 禁漫登录测试：先认「抓取窗口」里的登录态（不依赖 Python），再用账号走 jmcomic 校验。 */
async function jmTestLogin() {
  const out = $('#jmResult');
  const btn = $('#jmTestBtn');
  const user = $('#setJmUser') ? $('#setJmUser').value.trim() : '';
  const pass = $('#setJmPass') ? $('#setJmPass').value : '';
  if (out) out.textContent = '正在检查登录态…';
  // 两条通道串起来最长要几十秒（浏览器读页面 + Python 首次启动）：按钮要锁住、界面要报秒数，
  // 否则「正在检查登录态…」一动不动，看起来就是卡死。
  if (btn) { btn.dataset.label = btn.textContent; btn.textContent = '检查中…'; btn.disabled = true; }
  const t0 = Date.now();
  const tick = setInterval(() => {
    if (out) out.textContent = `正在检查登录态…（已等 ${Math.round((Date.now() - t0) / 1000)} 秒，最长 40 秒）`;
  }, 1000);
  const ctrl = new AbortController();
  const guard = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, 45000);
  const body = { jmUser: user };
  if (pass) body.jmPass = pass; // 留空=用已保存的密码，不覆盖
  try {
    const r = await api('/api/jm/login-test', { method: 'POST', body, signal: ctrl.signal });
    // 账号能登上去就顺手存下，不用再点一次保存：测试成功=这套凭据可用。
    if (r.ok && r.via !== 'browser') await saveJmAccount({ silent: true, keepHint: true });
    if (out) {
      out.textContent = r.ok
        ? (r.via === 'browser'
          ? `登录态可用：${r.note || '已在「抓取窗口」里登录禁漫'}，抓取会带这个登录态`
          : `登录成功${r.user ? '（账号 ' + r.user + '）' : ''}，账号已保存，之后抓取将带登录态`)
        : `登录失败：${r.loginError || '未知原因'}${r.browserNote ? `（抓取窗口：${r.browserNote}）` : ''}`;
    }
    toast(r.ok ? (r.via === 'browser' ? '浏览器登录态可用' : '禁漫登录成功，账号已保存') : '禁漫登录失败');
  } catch (e) {
    const aborted = e && (e.name === 'AbortError' || /abort/i.test(e.message || ''));
    if (out) out.textContent = aborted
      ? '登录态检查超时（45 秒）：站点没响应，或「抓取窗口」停在验证页。先在窗口里过一次验证，再点一次「测试登录」。'
      : '登录失败：' + e.message;
  } finally {
    clearInterval(tick); clearTimeout(guard);
    if (btn) { btn.textContent = btn.dataset.label || '测试登录'; delete btn.dataset.label; btn.disabled = false; }
  }
}

/* ---------------- 设置页：软件内抓取窗口 ---------------- */
/** 统一落文案：不管成功、失败、超时，都必须把结论写到界面上，不让用户看见按钮「没反应」。 */
function browserSay(text, detail) {
  const out = $('#browserResult'), sub = $('#browserDetail');
  if (out) out.textContent = text;
  if (sub) sub.textContent = detail || '';
}
async function refreshBrowserStatus(silent = true) {
  if (!silent) browserSay('正在检测…', '最多等 5 秒');
  try {
    const r = await api('/api/browser/status');
    if (!r.available) {
      browserSay('不可用：' + (r.error || '未知原因'));
      return;
    }
    const where = r.mode === 'cdp' ? '外部浏览器的调试端口已被检测到，可直接抓取' : '';
    if (r.opened) {
      browserSay('抓取窗口已打开', `${r.url ? '当前页面：' + r.url : ''}${r.title ? '（' + r.title + '）' : ''}`.trim());
    } else {
      browserSay('就绪：点「打开抓取窗口」过一次验证，之后自动使用', where);
    }
  } catch (e) {
    browserSay('检测失败：' + (e.message || '请求出错'));
  }
}
async function openBrowserWindow() {
  browserSay('正在打开抓取窗口…', '');
  try {
    const r = await api('/api/browser/open', { method: 'POST', body: {} });
    if (!r.opened) {
      const msg = r.error || '打开失败';
      browserSay('打开失败：' + msg);
      toast('打开失败：' + msg);
      return;
    }
    browserSay('抓取窗口已打开：在里面完成验证后可最小化，批量抓取会自动用它', r.url || '');
    toast('抓取窗口已打开，过完验证可最小化');
    refreshBrowserStatus(); // 回读真实状态，若窗口异常退出能立刻在状态栏纠正
  } catch (e) {
    browserSay('打开失败：' + e.message);
    toast('打开失败：' + e.message);
  }
}
async function closeBrowserWindow() {
  try {
    const r = await api('/api/browser/close', { method: 'POST', body: {} });
    browserSay(r.closed ? '抓取窗口已关闭，下次抓取时会重新打开' : '抓取窗口本来就没开', '');
  } catch (e) { browserSay('关闭失败：' + e.message); }
}

/* ---------------- 设置页：批量抓取元数据 ---------------- */
let batchPollTimer = null;
/** 供退出确认读取的抓取快照：executeJavaScript 在页面世界同步调用，不能用异步接口。 */
let batchRunning = false, batchProgress = '';
function fmtEta(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const m = Math.floor(sec / 60), r = Math.round(sec % 60);
  return m ? `${m} 分 ${String(r).padStart(2, '0')} 秒` : `${r} 秒`;
}
/** 最近抓取结果：一眼看出刚才是哪部成功、哪部失败及原因。 */
function batchRecentHtml(list) {
  if (!Array.isArray(list) || !list.length) return '';
  return `<div class="batch-recent">${list.slice(-6).reverse().map(x =>
    `<div class="batch-item ${x.ok ? 'ok' : 'bad'}"><b>${esc(x.title || x.code || '')}</b><span>${x.ok ? '✓ 成功' : '✗ 失败'}</span><span>${x.ms ?? 0} ms</span><em>${esc(String(x.detail || '').slice(0, 160))}</em></div>`).join('')}</div>`;
}
function paintBatchStatus(s) {
  const p = $('#batchPending'), fp = $('#batchFailedPending'), mp = $('#batchManual'), ap = $('#batchAll'), el = $('#batchStatus'), btn = $('#batchFetchBtn'), cancelBtn = $('#batchCancelBtn');
  batchRunning = !!s.running;
  batchProgress = s.running ? `${s.done}/${s.total} 部（成功 ${s.updated}，失败 ${s.failed}）` : '';
  if (p) p.textContent = s.pending;
  if (mp) mp.textContent = Number.isFinite(s.manualSkipped) ? s.manualSkipped : mp.textContent;
  if (fp) fp.textContent = Number.isFinite(s.failedPending) ? s.failedPending : (state.boot?.stats?.failedCount ?? 0);
  if (ap) ap.textContent = Number.isFinite(s.allPending) ? s.allPending : ap.textContent;
  if (el) {
    const live = s.running ? `<div class="batch-live">
      <div class="batch-line">正在抓取：<b>${esc(s.current || '准备中…')}</b></div>
      <div class="batch-line">进度 <b>${s.done}/${s.total}</b> · 成功 <b>${s.updated}</b> · 失败 <b>${s.failed}</b> · 速度 <b>${Number(s.speed) > 0 ? s.speed + ' 部/秒' : '统计中…'}</b> · 预计剩余 <b>${fmtEta(s.etaSec) || '统计中…'}</b></div>
      ${s.loginNote ? `<div class="batch-line" style="color:#b26a00">${esc(s.loginNote)}</div>` : ''}
    </div>` : '';
    const noise = (Number.isFinite(s.noiseMemoryCount) || Number.isFinite(s.noiseDoubtCount))
      ? `<div class="batch-line" style="margin-top:4px">标题降噪记忆：累计 <b>${Number(s.noiseMemoryCount) || 0}</b> 种完整原标题`
        + (Number(s.noiseDoubtCount) > 0
          ? `；<span style="color:#b26a00">降噪疑问 <b>${Number(s.noiseDoubtCount)}</b> 条</span>已记入 <code>${esc(s.noiseDoubtsFile || 'data/标题降噪疑问清单.txt')}</code>，抓取不中断，请帮我分析`
          : '；目前无疑问')
        + '</div>'
      : '';
    el.innerHTML = live + noise + batchRecentHtml(s.recent) + (s.running ? '' : s.canceled
        ? `已取消：抓到 ${s.done}/${s.total} 部即停止。未完成的作品仍留在待抓取列表，随时可以再点一次。${s.returnedToFailed ? `其中 ${s.returnedToFailed} 部原在「抓取失败库」重抓，已放回失败库。` : ''}${s.markedFailed ? `已确认失败的 ${s.markedFailed} 部已归入「抓取失败库」（文件仍在原书库）。` : ''}`
        : s.aborted
          ? `已中止：${esc(s.aborted)}${s.markedFailed ? `本次 ${s.markedFailed} 部失败作品已归入「抓取失败库」（文件仍在原书库）。` : ''}`
          : (s.done
            ? (s.scope === 'all'
              ? `上次重抓全库：共 ${s.total} 部，成功 ${s.updated}，本次没抓到 ${s.failed} 部（<b>保留原有数据，没有进失败库</b>）`
                + `${s.renamed ? `；本地文件夹改名 <b>${s.renamed}</b> 部` : ''}`
                + `${s.ignoredStripped ? `；顺手删掉无效标签 <b>${s.ignoredStripped}</b> 条` : ''}`
                + `；待抓取 ${s.pending} 部${s.failed && s.errors?.length ? '；没抓到的：' + s.errors.map(x => x.title || x.code).join('、') : ''}`
              : `上次完成：共 ${s.total} 部，成功 ${s.updated}，失败 ${s.failed}${s.markedFailed ? `（${s.markedFailed} 部已归入「抓取失败库」，文件仍在原书库）` : ''}${s.renamed ? `；本地文件夹改名 ${s.renamed} 部` : ''}${s.ignoredStripped ? `；顺手删掉无效标签 ${s.ignoredStripped} 条` : ''}；待抓取 ${s.pending} 部${s.failed && s.errors?.length ? '；失败：' + s.errors.map(x => x.title || x.code).join('、') : ''}`)
            : `待抓取 ${s.pending} 部`));
  }
  const scopeNow = $('#batchScope')?.value || 'pending';
  if (btn) {
    btn.disabled = !!s.running;
    btn.textContent = s.running ? '抓取中…'
      : scopeNow === 'failed' ? '重抓失败库作品'
        : scopeNow === 'all' ? '重抓全部作品' : '开始批量抓取';
  }
  if (cancelBtn) cancelBtn.hidden = !s.running;
  // 失败数在抓取过程中会变；徽标读的是启动时的 boot 快照，随进度实时同步，避免「页面 126 / 左栏 45」。
  if (state.boot?.stats && Number.isFinite(s.failedCount) && state.boot.stats.failedCount !== s.failedCount) {
    state.boot.stats.failedCount = s.failedCount;
    renderNav();
  }
}
async function cancelBatchFetch() {
  try {
    const r = await api('/api/metadata/batch-cancel', { method: 'POST', body: {} });
    toast(r.message || (r.canceled ? '已请求取消' : '当前没有正在进行的抓取'));
    refreshBatchStatus();
  } catch (e) { toast(e.message); }
}
async function refreshBatchStatus() {
  try { paintBatchStatus(await api('/api/metadata/batch-status')); } catch (_) { /* 设置页状态非关键 */ }
}
function stopBatchPoll() { if (batchPollTimer) { clearInterval(batchPollTimer); batchPollTimer = null; } }
async function pollBatchFetch() {
  // 批量抓取在后端独立跑，切到别的页面不该停轮询——否则看不到进度会误以为「抓取被中断」。
  // 各 DOM 更新都做了空值判断，非设置页时只更新内存状态，切回来 paintBatchStatus 会补画。
  const s = await api('/api/metadata/batch-status').catch(() => null);
  if (!s) return;
  paintBatchStatus(s);
  if (!s.running) {
    stopBatchPoll();
    // 抓取会写入新标签/作者；标签库候选来自启动快照，跑完必须立刻同步。
    await refreshBootMeta();
    toast(s.canceled
      ? `批量抓取已取消：完成 ${s.done} 部，成功 ${s.updated} 部${s.renamed ? `，改名 ${s.renamed} 部` : ''}`
      : `批量抓取完成：成功 ${s.updated} 部，失败 ${s.failed} 部${s.renamed ? `，改名 ${s.renamed} 部` : ''}`);
  }
}
async function startBatchFetch() {
  try {
    const picked = $('#batchScope')?.value || 'pending';
    const scope = picked === 'failed' || picked === 'all' ? picked : 'pending';
    // 登录预检已在后端改为后台预热、不再阻塞开跑；抓取本身会复用同一登录态。
    // 这里只给一句即时反馈，轮询会很快接上真实进度。
    const st = $('#batchStatus');
    if (st) st.innerHTML = '<span style="color:#b26a00">正在启动批量抓取…（登录态在后台准备，登不上也会照常匿名抓取）</span>';
    if (scope === 'all') {
      // 全库重抓只改本地文件夹名与界面显示标题，不覆写任何标签/作者等元数据。
      const nAll = ($('#batchAll')?.textContent || '').trim();
      const yes = await askConfirm('重抓全部作品',
        `<div style="font-size:13px;color:#666;line-height:1.9">将按禁漫号重抓全库 <b>${nAll || '全部'}</b> 部作品，<b>只做两件事</b>：<br>`
        + `· 把本地文件夹改名为「完整原标题_禁漫号」（原标题里的社团/作者/汉化组等括号段原样保留）；<br>`
        + `· 把界面前端显示的作品名更新为降噪后的作品名（手工标注过的标题保留不动）；<br>`
        + `· <b>不会改动</b>标签、作者、人物、原作、简介等任何现有数据；<br>`
        + `· 合集里的成员各自单独处理，合集不会被解散；<br>`
        + `· 这次没抓到的作品<b>保留原有数据，不会进失败库</b>；<br>`
        + `· 作品多的库会比较久，可随时点「取消抓取」。</div>`,
        '开始重抓');
      if (!yes) { refreshBatchStatus(); return; }
    }
    const body = { scope };
    const r = await api('/api/metadata/batch-fetch', { method: 'POST', body });
    toast(r.started
      ? `开始抓取 ${r.total} 部${scope === 'failed' ? '（失败库重抓，成功即移出失败栏）' : scope === 'all' ? '（全库重抓：只重命名文件夹与更新显示标题）' : ''}${r.loginNote ? '；未登录，按匿名抓取' : ''}`
      : r.message);
    if (r.started) {
      paintBatchStatus({ running: true, total: r.total, done: 0, updated: 0, failed: 0, pending: r.total, errors: [], current: '', recent: [], speed: 0, etaSec: 0, scope });
      stopBatchPoll();
      batchPollTimer = setInterval(pollBatchFetch, 500);
    } else refreshBatchStatus();
  } catch (e) {
    // 登录预检失败（VPN 不通 / 账号错 / 没装 jmcomic）时把原因留在状态栏，别只弹 2 秒就消失。
    const st = $('#batchStatus');
    if (st) st.innerHTML = '<span style="color:#c0392b">无法开始：' + esc(e.message || '未知错误')
      + '<br>网络/VPN 恢复后重试；或清空禁漫账号走匿名抓取。</span>';
    toast(e.message);
  }
}
