'use strict';

/* JMComic-Tag-Skill 前端：详情页单部抓取 + 设置页自动抓取 / 批量抓取。
 * 加载时机：设置里该插件勾选「加载」后，bootstrap 在渲染详情前加载本文件。
 * 未加载或被删除时，详情页字段/按钮和设置页抓取区块都不会出现，后端接口也不会被分发。 */
(function () {
  const jm = {};

  /** 未填禁漫号时先让用户填写（抓取必须按禁漫号查）；取消返回空串。 */
  jm.askFetchMetaCode = function () {
    return new Promise(resolve => {
      const body = `<div class="form-row"><label>禁漫号</label><input type="text" id="fetchMetaCode" autocomplete="off" placeholder="例如 123456 或 JM123456"></div>
        <div class="hint">只支持 5–9 位数字，可带 JM 前缀。也可以先点详情页禁漫号旁的「编辑」填写。</div>`;
      modal('填写禁漫号', body, `<span class="spacer"></span><button class="btn" data-close id="fetchMetaCodeCancel">取消</button><button class="btn primary" id="fetchMetaCodeOk">保存并抓取</button>`, true);
      const done = v => { pendingConfirm = null; closeModal(); resolve(v); };
      pendingConfirm = () => done('');
      $('#fetchMetaCodeCancel').onclick = () => done('');
      document.querySelector('.modal-close').onclick = () => done('');
      const submit = () => {
        const v = String($('#fetchMetaCode')?.value || '').trim();
        if (!/^(?:JM)?\d{5,9}$/i.test(v)) return toast('禁漫号需为 5–9 位数字（可带 JM 前缀）');
        done(v);
      };
      $('#fetchMetaCodeOk').onclick = submit;
      $('#fetchMetaCode').onkeydown = e => { if (e.key === 'Enter') submit(); };
      $('#fetchMetaCode').focus();
    });
  };

  jm.fetchMeta = async function () {
    const c = state.detail;
    if (!c) return;
    if (!c.code) {
      const code = await jm.askFetchMetaCode();
      if (!code) return;
      try {
        await api('/api/comics/' + encodeURIComponent(c.id) + '/meta', { method: 'POST', body: { code } });
        c.code = code;
        const el = document.querySelector('.code-text');
        if (el) el.textContent = code;
        const b = $('#fetchMeta');
        if (b) b.title = '根据禁漫号从禁漫天堂抓取作品详情';
      } catch (e) {
        return toast('保存禁漫号失败：' + (e.message || '未知错误'));
      }
    }
    const btn = $('#fetchMeta');
    if (btn) { btn.disabled = true; btn.textContent = '抓取中…'; }
    try {
      const r = await api('/api/comics/' + encodeURIComponent(c.id) + '/fetch-metadata', { method: 'POST', body: {} });
      state.detail = r;
      await refreshBootMeta(); // 抓回的新标签要立刻进标签库候选
      await render();
      // 一次抓取可能同时改名、站点改号：把有的提示都拼上，别漏掉改名结果。
      const notes = [r.renameNote, r.codeNote, r.authNote].filter(Boolean);
      // 抓回来的字段是空的：不是「成功了但没内容」，要明确说明原因，别让用户以为标签被吞了。
      const thin = !(r.tags || []).length && !(r.authors || []).length;
      if (thin) notes.push('这次没抓到标签和作者：可能未登录（登录后才可见部分标签），或这部页面本身没填');
      else if (!state.boot?.settings?.jmPassSet) notes.push('提示：未配置禁漫账号，少数标签只有登录后才显示');
      toast(notes.length ? notes.join('；') : '已从禁漫天堂更新元数据');
    } catch (e) {
      toast(e.message);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '抓取tag'; }
    }
  };

  jm.editCode = function () {
    const c = state.detail;
    if (!c) return;
    const curVal = c.code || '';
    promptModal('修改禁漫号', '禁漫号', curVal, async v => {
      await api('/api/comics/' + encodeURIComponent(c.id) + '/meta', { method: 'POST', body: { code: v } });
      await render();
      toast('已保存');
    });
  };

  jm.detailFieldHtml = function (c) {
    if (!c) return '';
    const canEdit = !c.isBundle && !state.detailEditing;
    return `<div class="field"><label>禁漫号</label><div class="field-values"><span class="code-text">${esc(c.code || '—')}</span>${canEdit ? '<span class="chip add" data-jmtag="edit-code" title="修改禁漫号">编辑</span>' : ''}</div></div>`;
  };

  jm.detailActionHtml = function (c) {
    if (!c || c.isBundle || c.lost) return '';
    return `<button class="btn" id="fetchMeta" data-jmtag="fetch" title="${c.code ? '根据禁漫号从禁漫天堂抓取作品详情' : '未填写禁漫号：点击后先填写禁漫号再抓取'}">抓取tag</button>`;
  };

  document.addEventListener('click', e => {
    const t = e.target instanceof Element ? e.target.closest('[data-jmtag]') : null;
    if (!t) return;
    const action = t.getAttribute('data-jmtag');
    if (action === 'edit-code') { e.preventDefault(); jm.editCode(); return; }
    if (action === 'fetch') { e.preventDefault(); jm.fetchMeta(); }
  });

  function fetchHtml() {
    const s = state.boot?.settings || {};
    return `  <details class="advanced-net set-card" id="setFetch" data-setcat="extra">
    <summary>自动抓取设置（直连 + 软件内抓取窗口）</summary>
    <div class="advanced-body">
      <div class="hint" style="margin:0 0 10px">先走软件内直连，遇到 Cloudflare 验证时自动改用抓取窗口；断网或镜像失效会立即停止整批。</div>
      <label class="opt-row"><input type="checkbox" id="setOnline" ${s.onlineMetadata ? 'checked' : ''}>默认启用在线元数据（添加书库时仍可单独选择）</label>
      <div class="form-row"><label>站点地址</label><input type="text" id="setBase" value="${esc(s.metadataBaseUrl || 'https://18comic.vip')}"></div>
      <div class="form-row" style="margin:-8px 0 4px"><label>常用地址</label><div class="site-presets">
        <button type="button" class="chip click" data-basepreset="https://18comic.vip">18comic.vip</button>
        <button type="button" class="chip click" data-basepreset="https://18comic.org">18comic.org</button>
        <button type="button" class="chip click" data-basepreset="https://jmcomic.me">jmcomic.me</button>
      </div></div>
      <div class="hint" style="margin:-4px 0 10px 120px">填浏览器能打开的地址，可填多个（逗号分隔），依次尝试；18comic.ink 已失效，勿填。</div>
      <div class="detail-sep" style="margin:6px 0 14px"></div>
      <div class="form-row"><label>网络代理</label><input type="text" id="setProxy" placeholder="留空=用系统代理；off=直连" value="${esc(s.proxy || '')}"></div>
      <div class="hint" style="margin:-4px 0 10px 120px" id="proxyHint">检测到系统代理：<b id="sysProxyLabel">检测中…</b>。留空或填 auto 用系统代理，off 直连，也可手动填地址。</div>
      <div class="form-row" style="margin:-4px 0 12px"><label>&nbsp;</label><button class="btn small" id="proxyApplyBtn">应用代理</button><button class="btn small" id="proxyTestBtn">测试连通</button><span class="hint" id="proxyResult" style="margin:0"></span></div>
      <div class="detail-sep" style="margin:6px 0 14px"></div>
      <div class="form-row"><label>搜索路径模板</label><input type="text" id="setPath" value="${esc(s.metadataSearchPath || '/search/photos?search_query={code}')}"></div>
      <div class="hint" style="margin:-4px 0 10px 120px">{code} 替换为禁漫号；按编号打不开详情页时，用此路径站内搜索。</div>
      <div class="detail-sep" style="margin:6px 0 14px"></div>
      <div class="form-row"><label>禁漫账号</label><input type="text" id="setJmUser" placeholder="用户名 / 邮箱" autocomplete="off" value="${esc(s.jmUser || '')}"></div>
      <div class="form-row"><label>密码</label>
        <input type="text" id="setJmPass" autocomplete="off" placeholder="未设置">
        <button class="btn small eye-btn" id="jmPassEye" type="button" title="隐藏密码" aria-label="显示或隐藏密码">${EYE_OFF_ICON}</button>
      </div>
      <div class="form-row" style="margin:6px 0 12px"><label>&nbsp;</label>
        <button class="btn small primary" id="jmSaveBtn">保存账号</button>
        <button class="btn small" id="jmTestBtn">测试登录</button>
        <button class="btn small danger" id="jmClearBtn" ${s.jmPassSet ? '' : 'disabled'}>清除账号</button>
        <span class="hint" id="jmResult" style="margin:0">${s.jmPassSet ? '已配置，抓取以登录态进行' : '未填账号时，也可以直接在下方抓取窗口里登录'}</span></div>
      <div class="hint" style="margin:-6px 0 10px 120px">离开输入框自动保存，密码会回填，右侧小眼睛可切换显示。</div>
      <div class="hint" style="margin:-4px 0 10px 120px">登录为可选增强，能多拿到未登录看不到的元数据；登录失败自动退回匿名或抓取窗口，不中断抓取。账号只存本机，不上传；也可直接在抓取窗口里登录。</div>
      <div class="detail-sep" style="margin:6px 0 14px"></div>
      <label class="opt-row"><input type="checkbox" id="setBrowserFetch" ${s.browserFetch !== false ? 'checked' : ''}>站点被 Cloudflare 拦住时，自动用软件内抓取窗口</label>
      <div class="hint" style="margin:0 0 10px">直连遇到验证页时自动用抓取窗口打开，过一次验证即可；Cookie 留在本机，后续抓取复用。</div>
      <div class="form-row" style="margin:-4px 0 8px"><label>&nbsp;</label>
        <button class="btn primary small" id="browserOpenBtn">打开抓取窗口</button>
        <button class="btn small" id="browserCheckBtn">检测状态</button>
        <span class="hint" id="browserResult" style="margin:0">未检测</span></div>
      <div class="form-row" style="margin:-4px 0 4px"><label>&nbsp;</label>
        <button class="lnk" id="browserCloseBtn">关闭抓取窗口</button>
        <span class="hint" id="browserDetail" style="margin:0"></span></div>
    </div>
  </details>
`;
  }
  function batchHtml() {
    return `  <section class="set-card" id="setBatch" data-setcat="extra"><h2>批量抓取元数据</h2>
    <div class="hint" style="margin:0 0 8px">按禁漫号抓取标签、作者、登场人物、简介等元数据；已抓取过、无禁漫号或手动标注过的作品自动跳过。</div>
    <div class="form-row"><label>抓取范围</label><select id="batchScope">
      <option value="pending">待抓取作品（跳过已抓取与失败库）</option>
      <option value="failed">抓取失败库里的作品（重抓）</option>
      <option value="all">全部作品（重抓全库，含已抓取过、合集成员）</option>
    </select></div>
    <div class="hint" style="margin:-4px 0 10px 120px">选「失败库」只重抓失败作品，选「全部作品」会重抓所有有禁漫号的作品。<br>待抓取 <b id="batchPending">—</b> 部 · 失败库可重抓 <b id="batchFailedPending">—</b> 部 · 全库可重抓 <b id="batchAll">—</b> 部 · 已手动打标签跳过 <b id="batchManual">—</b> 部。</div>
    <label class="opt-row" style="margin:0 0 8px 120px"><input type="checkbox" id="batchIncludeManual" ${state.batchIncludeManual ? 'checked' : ''}>重抓全库时，连我手动标注过的作品也一起覆写（默认跳过以保护你的标注）</label>
    <div class="form-row"><label>&nbsp;</label><button class="btn primary small" id="batchFetchBtn">开始批量抓取</button><button class="btn small danger" id="batchCancelBtn" hidden>取消抓取</button><button class="btn small" id="failedListBtn">打开失败名单</button><button class="btn small" id="failedOpenBtn">打开名单位置</button></div>
    <div class="hint" id="batchStatus" style="margin:0"></div>
  </section>
`;
  }

  jm.fetchHtml = fetchHtml;
  jm.batchHtml = batchHtml;

  window.IceDayJmTag = jm;
  // 兼容旧引用：批量设置函数现在由本插件提供。
  window.IceDayExtraFetch = { fetchHtml, batchHtml };
  // 兼容旧的脚本/测试直接调用全局函数；真正的实现仍在本插件文件里。
  window.fetchMeta = jm.fetchMeta;
  window.askFetchMetaCode = jm.askFetchMetaCode;
})();
