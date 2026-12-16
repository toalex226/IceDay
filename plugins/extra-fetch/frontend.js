'use strict';
/* 额外功能插件前端：设置页里「自动抓取 / 批量抓取」两块由插件提供。 */
(function () {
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
  window.IceDayExtraFetch = { fetchHtml, batchHtml };
})();
