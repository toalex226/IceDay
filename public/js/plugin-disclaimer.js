/* IceDay 前端 · plugin-disclaimer.js
 * 联网抓取插件（JMComic-Tag-Skill / Ehentai-Tag）下载或加载前的免责声明确认弹窗。
 * 三语正文由 /api/plugins/disclaimer 下发（唯一来源 src/plugin-disclaimer.js）；
 * 必须把当前语言滚动到底部才可点击「确认」，取消/×/Esc/遮罩关闭不记录同意。
 * 加载顺序见 public/index.html；依赖 core.js 的 api/toast/esc 与 modals.js 的 modal/closeModal。
 */
'use strict';

let discData = null;
let discDataPromise = null;
let discOpening = false;

/** 拉取免责声明数据（版本、受管插件、三语正文、当前有效同意记录），页面内缓存。 */
async function loadDisclaimerData(force = false) {
  if (!force && discData) return discData;
  if (discDataPromise) return discDataPromise;
  discDataPromise = (async () => {
    const r = await api('/api/plugins/disclaimer');
    discData = {
      version: r.version,
      pluginIds: Array.isArray(r.pluginIds) ? r.pluginIds : [],
      languages: Array.isArray(r.languages) ? r.languages : [],
      consent: r.consent && typeof r.consent === 'object' ? r.consent : {}
    };
    return discData;
  })().finally(() => { discDataPromise = null; });
  return discDataPromise;
}

/**
 * 每次下载或勾选加载插件前调用：
 * 非受管插件或已有同意记录直接放行；否则弹窗阅读，确认后记录 agree 再放行。
 * 返回 true 才可继续安装/启用；取消、关闭或接口失败返回 false。
 */
async function ensurePluginDisclaimer(id) {
  let data;
  try { data = await loadDisclaimerData(); }
  catch (e) { toast('读取免责声明失败：' + e.message); return false; }
  if (!data.pluginIds.includes(id) || data.consent[id]) return true;
  if (discOpening) return false;
  discOpening = true;
  try {
    const lang = await showDisclaimerModal(id, data);
    if (!lang) return false;
    const r = await api('/api/plugins/' + encodeURIComponent(id) + '/consent', { method: 'POST', body: { lang } });
    data.consent[id] = r.consent || { version: data.version, lang };
    return true;
  } catch (e) {
    toast('记录免责声明确认失败：' + e.message);
    return false;
  } finally {
    discOpening = false;
  }
}

/** 免责声明确认弹窗：返回确认的语言 code；取消/关闭返回 null。 */
function showDisclaimerModal(pluginId, data) {
  return new Promise(resolve => {
    const langs = (data.languages || []).filter(l => l && l.code && l.body);
    if (!langs.length) { toast('免责声明内容为空，无法继续'); resolve(null); return; }
    // 弹窗里直接显示插件包名（与 plugin.json 的 id/name 一致），不另起中文别名。
    const pluginName = pluginId;
    let lang = langs[0].code;
    const readLangs = new Set();
    let settled = false;

    const langBtns = langs.map((l, i) =>
      `<button type="button" class="disc-lang${i === 0 ? ' active' : ''}" data-disclang="${esc(l.code)}" role="tab" aria-selected="${i === 0 ? 'true' : 'false'}">${esc(l.label)}</button>`
    ).join('');
    const bodyHtml = `<div class="disc-intro">即将加载 <b>${esc(pluginName)}</b>。请完整阅读对应语言的免责声明，滚动到底部后点击「确认」。</div>
      <div class="disc-langs" role="tablist" aria-label="免责声明语言">${langBtns}</div>
      <div class="disc-scroll" id="discScroll" tabindex="0" aria-label="免责声明正文">
        <h4 class="disc-doc-title" id="discDocTitle"></h4>
        <div class="disc-doc-body" id="discDocBody"></div>
      </div>
      <div class="disc-hint" id="discHint"></div>`;
    const footHtml = `<span class="disc-ok-hint" id="discOkHint">请先滚动阅读到底部</span><button type="button" class="btn" id="discCancel">取消</button><button type="button" class="btn primary" id="discOk" disabled>确认</button>`;

    modal('请阅读免责声明并确认', bodyHtml, footHtml, false);

    const scrollEl = $('#discScroll'), titleEl = $('#discDocTitle'), bodyEl = $('#discDocBody');
    const okBtn = $('#discOk'), cancelBtn = $('#discCancel'), hintEl = $('#discHint'), okHint = $('#discOkHint');

    const curLang = () => langs.find(l => l.code === lang) || langs[0];
    const atBottom = () => scrollEl.scrollHeight <= scrollEl.clientHeight + 2
      || scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 8;
    const refresh = () => {
      const read = readLangs.has(lang);
      okBtn.disabled = !read;
      hintEl.textContent = read ? '已阅读到底部，可以点击「确认」继续。' : '请向下滚动阅读完整内容，滚动到底部后可点击「确认」。';
      hintEl.classList.toggle('done', read);
      okHint.textContent = read ? '' : '请先滚动阅读到底部';
    };
    const checkRead = () => {
      if (settled || readLangs.has(lang)) return;
      if (!atBottom()) return;
      readLangs.add(lang);
      refresh();
    };
    const paintLang = () => {
      const l = curLang();
      lang = l.code;
      titleEl.textContent = l.title || '';
      bodyEl.textContent = l.body || '';
      scrollEl.scrollTop = 0;
      document.querySelectorAll('.disc-lang').forEach(b => {
        const on = b.dataset.disclang === lang;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      refresh();
      // 内容不足一屏时没有滚动条：等布局完成后按「已读到底」处理。
      setTimeout(checkRead, 0);
    };
    const onResize = () => checkRead();
    const done = v => {
      if (settled) return;
      settled = true;
      window.removeEventListener('resize', onResize);
      pendingConfirm = null;
      closeModal();
      resolve(v);
    };

    pendingConfirm = () => done(null);
    cancelBtn.onclick = () => done(null);
    okBtn.onclick = () => { if (!okBtn.disabled) done(lang); };
    document.querySelectorAll('.disc-lang').forEach(b => {
      b.onclick = () => {
        if (b.dataset.disclang === lang) return;
        lang = b.dataset.disclang;
        paintLang();
      };
    });
    scrollEl.addEventListener('scroll', checkRead, { passive: true });
    window.addEventListener('resize', onResize);

    paintLang();
  });
}
