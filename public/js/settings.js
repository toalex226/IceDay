/* IceDay 前端 · settings.js
 * 设置页主视图（viewSettings）与排序菜单。由原 settings.js 拆分后保留的部分。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

function viewSettings() {
  const s = state.boot.settings, dh = habitById(s.defaultHabitId);
  const q = ['auto', 'high', 'original'].includes(s.readerPageQuality) ? s.readerPageQuality : 'auto';
  const rs = ['a', 'b', 'c'].includes(s.profileReviewStyle) ? s.profileReviewStyle : 'a';
  const sc = ['1', '2', '3'].includes(s.profileShowcaseStyle) ? s.profileShowcaseStyle : '1';
  const profOpts = (key, cur, items) => `<div class="pfstyle-opts" data-pestyle="${key}" role="group" aria-label="${key === 'profileReviewStyle' ? '我的书评编辑方式' : '精选与收藏编辑方式'}">${items.map(([v, name, desc]) => `<button type="button" class="pfstyle-opt ${cur === v ? 'on' : ''}" data-pestyleval="${v}" aria-pressed="${cur === v ? 'true' : 'false'}"><b>${esc(name)}</b><small>${esc(desc)}</small></button>`).join('')}</div>`;
  return `<div class="settings-page">
  <div class="page-head"><h1>设置</h1><span class="sub">修改后点「保存设置」</span></div>
  <div class="settings-savebar"><span class="hint" style="margin:0">改动点「保存设置」，禁漫账号自动保存</span><span class="spacer"></span><button class="btn primary small" id="saveSettings">保存设置</button></div>
  <div class="settings-layout">
    <nav class="settings-cats" aria-label="设置分类">
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'security' ? 'active' : ''}" data-settingscat="security"><svg viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 5-3.4 8.4-8 9-4.6-.6-8-4-8-9V6z"/></svg><span>安全设置</span><small>${['压缩设置', window.IceDayHarmony ? '和谐模式' : '', window.IceDayScreenLock ? '锁屏' : ''].filter(Boolean).join(' · ')}</small></button>
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'personal' ? 'active' : ''}" data-settingscat="personal"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/></svg><span>个性化设置</span><small>${['阅读习惯', '背景主题', '白边裁剪', window.IceDayScreenLock ? '锁屏外观' : ''].filter(Boolean).join(' · ')}</small></button>
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'tags' ? 'active' : ''}" data-settingscat="tags"><svg viewBox="0 0 24 24"><path d="M12.6 3.4l8 8a1.5 1.5 0 010 2.1l-7.1 7.1a1.5 1.5 0 01-2.1 0l-8-8V3.4h9.2z"/><circle cx="7.6" cy="7.6" r="1.3"/></svg><span>标签库设置</span><small>无效标签 · 合并标签 · 相似标签</small></button>
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'general' ? 'active' : ''}" data-settingscat="general"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="8" cy="17" r="2"/></svg><span>通用设置</span><small>书库 · 常规 · 备份 · 快捷键</small></button>
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'extra' ? 'active' : ''}" data-settingscat="extra"><svg viewBox="0 0 24 24"><path d="M12 2l3 3-3 3-3-3zM5 9l3 3-3 3-3-3zM19 9l3 3-3 3-3-3zM12 16l3 3-3 3-3-3z"/><path d="M9 5h6M5 12h6M13 12h6M9 19h6"/></svg><span>额外设置</span><small>批量抓取 · 自动抓取 · 插件包</small></button>
      <button type="button" class="settings-cat ${state.harmonySettingCat === 'about' ? 'active' : ''}" data-settingscat="about"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg><span>关于 IceDay</span><small>版本信息</small></button>
    </nav>
    <div class="settings-main">
    <button type="button" class="settings-back" id="settingsBack" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg><span id="settingsBackCat">返回</span></button>
    <div class="settings-groups">
  <section class="set-card" id="setHabit" data-setcat="personal"><h2>阅读习惯</h2>
    <div class="hint" style="margin:0;font-weight:600;color:#555">每屏页数</div>
    <div class="habit-opts">${HABIT_PAGES.map(([id, , name]) => `<button class="habit-opt ${String(dh.pages) === id ? 'active' : ''}" data-defaulthabitpages="${id}">${name}</button>`).join('')}</div>
    <div class="hint" style="margin:0;font-weight:600;color:#555">阅读方向</div>
    <div class="habit-opts">${HABIT_DIRS.map(([id, name]) => `<button class="habit-opt ${dh.direction === id ? 'active' : ''}" data-defaulthabitdir="${id}">${name}</button>`).join('')}</div>
    <div class="hint" style="margin:16px 0 0;font-weight:600;color:#555">阅读画质（超大图片优化）</div>
    <div class="form-row" style="margin-top:8px;align-items:flex-start"><label>大图处理</label>
      <select id="setReaderQuality" style="min-width:320px">
        <option value="auto" ${q === 'auto' ? 'selected' : ''}>自动（推荐，长边 3000px）</option>
        <option value="high" ${q === 'high' ? 'selected' : ''}>极致清晰（4000px）</option>
        <option value="original" ${q === 'original' ? 'selected' : ''}>原图（不处理）</option>
      </select></div>
    <div class="hint" style="margin:0 0 8px">仅显示层缩放，不改原图。</div>
    <div class="form-row"><label>阅读缓存</label><span id="readerCacheInfo" class="hint" style="margin:0">读取中…</span>
      <button type="button" class="btn small" id="readerCacheClear">清除缓存</button></div>
  </section>
  <section class="set-card" id="setProfileStyle" data-setcat="personal"><h2>个人中心编辑方式</h2>
    <div class="hint" style="margin:0 0 12px">点「编辑个人资料」后，「精选 / 我的书评 / 我的收藏」采用哪套挑选与排序界面；点一下立刻生效，不用再点保存设置。</div>
    <div class="hint" style="margin:0 0 8px;font-weight:600;color:#555">我的书评</div>
    ${profOpts('profileReviewStyle', rs, [
      ['a', 'A · 原位勾选墙（推荐）', '进入编辑直接改：卡片右上角「✓ 展示中」点一下取消，下方列表点「＋ 展示」按最新加回，可一键恢复默认。'],
      ['b', 'B · 角标 + 添加抽屉', '展示区只留右上角「×」取消；要添加时点「＋ 添加书评」打开底部抽屉，全部书评按最新排列、可搜索。'],
      ['c', 'C · 侧滑双栏管理', '展示区保持原样；点右上角「管理展示书评」打开右侧抽屉，上半是展示顺序（可 ↑↓ 调序、× 移除），下半按最新挑选。']
    ])}
    <div class="hint" style="margin:16px 0 8px;font-weight:600;color:#555">精选 + 我的收藏</div>
    ${profOpts('profileShowcaseStyle', sc, [
      ['1', '1 · 原位编辑 + 选书抽屉（推荐）', '封面右上角「×」移除，鼠标移上去用「‹ ›」调顺序；点「＋ 添加精选 / 收藏」打开底部抽屉，按最近添加 / 我的收藏 / 页数最多挑选，可搜索。'],
      ['2', '2 · 侧滑管理面板', '展柜保持干净，右侧滑出「展示管理」：上半是已选（带序号，可调位 / 移除），下半是候选（可搜索、切来源），用标签页切换精选与收藏。'],
      ['3', '3 · 原位候选墙', '展柜下方直接展开候选墙：封面右上角数字 = 展柜顺序，点一下加入、再点取消；可搜索、切来源，收藏可一键恢复默认。']
    ])}
    <div class="hint" data-pestylemsg style="margin:8px 0 0"></div>
  </section>
  <section class="set-card" id="setAppBg" data-setcat="personal"><h2>软件背景</h2>
    ${appBgAreaHtml('content', '内容区', '作品列表与详情页')}
    ${appBgAreaHtml('nav', '左侧导航栏', '书库与标签入口')}
    <div class="appbg-history-block" id="setBgHistory">
      <h2 class="appbg-subhead"><span class="set-row-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 109-9 9 9 0 00-6.4 2.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg></span><span class="set-row-text"><span class="set-row-title">历史背景</span><small class="set-row-desc">用过的背景记录，随时切回去</small></span></h2>
      <div class="appbg-history" id="bgHistoryBox">${bgHistoryHtml()}</div>
    </div>
  </section>
  <section class="set-card" id="setTheme" data-setcat="personal"><h2>阅读背景颜色</h2>
    <label class="opt-row"><input type="checkbox" id="setReaderBgOn" ${s.readerBgEnabled ? 'checked' : ''}>自定义阅读背景（关闭时使用黑色）</label>
    <div class="color-picker">
      <div class="cp-wheel" id="cpWheel"><span class="cp-dot" id="cpDot"></span></div>
      <div class="cp-preview" id="cpPreview"></div>
      <div class="cp-value" id="cpValue"><span class="cp-handle" id="cpHandle"></span></div>
      <div class="cp-hexrow"><input type="text" id="cpHex" maxlength="7" spellcheck="false" value="${esc(currentBg().toUpperCase())}"><span class="hint" style="margin:0;white-space:nowrap">可输入 #RRGGBB</span></div>
    </div>
    <div class="cp-presets">${BG_PRESETS.map(([c, n]) => `<button class="cp-preset" data-preset="${c}" title="${esc(n)}"><span style="background:${c}"></span>${esc(n)}</button>`).join('')}</div>
    <div class="form-row" style="margin-top:16px"><label>方案名称</label><input type="text" id="themeName" placeholder="给当前背景起个名字"><button class="btn small" id="saveTheme">保存当前方案</button></div>
    <div class="theme-list" id="themeList">${themeChips()}</div>
  </section>
  <section class="set-card" id="setNavText" data-setcat="personal"><h2>导航栏文字</h2>
    <div class="form-row"><label>文字颜色</label>
      <div class="appbg-presets" id="navTextPresets">
        ${[['', '跟随背景', 'linear-gradient(135deg,#1f2937 50%,#f8fafc 50%)'], ['#000000', '纯黑', '#000000'], ['#4b5563', '深灰', '#4b5563'], ['#cbd5e1', '浅灰', '#cbd5e1'], ['#ffffff', '纯白', '#ffffff']]
          .map(([v, l, bg]) => `<button type="button" class="appbg-preset ${v === navTextColorVal() ? 'on' : ''}" data-navtext="${v}" title="${esc(l)}"><span style="background:${bg}"></span>${esc(l)}</button>`).join('')}
      </div>
      <input type="color" id="setNavTextColor" value="${esc(navTextColorVal() || '#1f2937')}" title="自定义颜色">
      <span class="hint" style="margin:0">选完即生效</span></div>
  </section>
  <div id="setScreenLockStyleSlot"></div>
  <section class="set-card" id="setNavSection" data-setcat="general"><h2>左侧导航栏</h2>
    <div class="form-row"><label>显示方式</label>
      <select id="setNavModeSel" style="width:260px">
        <option value="fixed" ${navMode() === 'fixed' ? 'selected' : ''}>常驻导航栏（始终展开）</option>
        <option value="collapsible" ${navMode() === 'collapsible' ? 'selected' : ''}>收纳导航栏（点三条杠弹出）</option>
        <option value="hover" ${navMode() === 'hover' ? 'selected' : ''}>悬停导航栏（鼠标移到左侧自动展开，移走收起）</option></select></div>
  </section>
  <section class="set-card" id="setZip" data-setcat="security"><h2>压缩设置</h2>
    <div class="hint" style="margin:0 0 10px">转发压缩包的默认密码，留空不加密。</div>
    <div class="form-row"><label>默认压缩密码</label><input type="text" id="setZipPass" value="" placeholder="${state.boot?.settings?.zipPassSet ? '已设置（留空表示保持原密码）' : '未设置（留空则不加密）'}" style="width:260px" autocomplete="off">
      ${state.boot?.settings?.zipPassSet ? '<button type="button" class="btn small" id="clearZipPass">清除密码</button>' : ''}</div>
    <div class="hint" style="margin:0">收件人改回 .zip 后输入此密码解压。</div>
  </section>
  <div id="setHarmonySlot"></div>
  <div id="setScreenLockSlot"></div>
  <section class="set-card" id="setFolders" data-setcat="general"><h2>已添加的书库</h2>
  ${state.boot.folders.length ? state.boot.folders.map(f => {
    const stopped = f.enabled === false;
    const managed = f.isDuplicates || f.isFailed; // 检视库/失败库由程序管理，不给停用开关
    return `<div class="preview-row${stopped ? ' folder-stopped' : ''}"><div class="pinfo"><div class="ptitle">${esc(f.path)}${f.exists ? '' : ' <span class="missing-tag">书库缺失</span>'}${stopped ? ' <span class="stopped-tag">已停用</span>' : ''}</div>
    <div class="pmeta">添加于 ${esc(f.addedAt.slice(0, 10))} · ${f.count} 部${stopped ? ' · 已停用' : ''}${f.exists ? '' : ' · 书库缺失'}</div></div>${!f.exists && !managed ? `<button class="btn small primary" data-rebindfolder="${esc(f.path)}" title="为搬走或换盘的书库指定新位置">重新定位</button>` : ''}${managed ? '' : `<button class="btn small${stopped ? ' primary' : ''}" data-togglefolder="${esc(f.path)}" data-enable="${stopped ? '1' : '0'}" title="${stopped ? '恢复显示' : '暂时隐藏'}">${stopped ? '启用' : '停用'}</button>`}<button class="btn small" data-rmfolder="${esc(f.path)}">移除</button></div>`;
  }).join('')
    : '<div class="hint">尚未添加书库</div>'}
  <div class="hint" style="margin:8px 0 0">停用仅隐藏，不移除任何数据。</div>
  </section>
  <section class="set-card" id="setGeneral" data-setcat="general"><h2>阅读历史记录保留</h2>
  <div class="form-row"><label>历史阅读保留页数</label><input type="number" id="setHistoryPages" min="1" max="3" step="1" value="${historyPagesCap()}"></div>
  <div class="hint" style="margin:8px 0 0">1–3 页，每页 64 本。</div>
  </section>
  <section class="set-card" id="setExports" data-setcat="general"><h2>本地文件产出</h2>
    <div class="hint" style="margin:0 0 10px">保存右上角「打包」生成的文件。</div>
    <div class="form-row"><label>产出目录</label><code id="exportsDir" class="exports-dir">读取中…</code><button class="btn small" id="exportsOpenDir">打开目录</button></div>
    <div class="exports-list" id="exportsList"><div class="hint" style="margin:0">加载中…</div></div>
  </section>
  <section class="set-card" id="setCrop" data-setcat="personal"><h2>自动裁剪白边</h2>
    <div class="hint" style="margin:0 0 10px">只裁显示，不改原图。</div>
    <label class="opt-row" style="margin-top:0"><input type="checkbox" id="setAutoCrop" ${s.autoCrop ? 'checked' : ''}>开启自动裁剪白边</label>
    <div class="form-row"><label>判定容差</label>
      <input type="range" id="setCropTolerance" min="4" max="80" step="2" value="${Math.max(4, Math.min(80, Number(s.cropTolerance) || 28))}" style="width:220px;accent-color:var(--accent)">
      <span class="hint" style="margin:0;min-width:24px" id="cropTolVal">${Math.max(4, Math.min(80, Number(s.cropTolerance) || 28))}</span>
      <span class="hint" style="margin:0">越大裁得越多</span></div>
    <label class="opt-row"><input type="checkbox" id="setCropSmartBg" ${s.cropSmartBg !== false ? 'checked' : ''}>智能识别底色（黑边 / 泛黄）</label>
    <div class="form-row"><label>&nbsp;</label><button type="button" class="btn small" id="cropResetBtn">恢复默认</button>
      <span class="hint" style="margin:0">自动保存生效</span></div>
  </section>
  <section class="set-card" id="setIgnored" data-setcat="tags"><h2>无效标签</h2>
    <div class="hint" style="margin:0 0 10px">屏蔽不想要的标签：按字段分别生效，只删除所选字段里的同名值，其它字段不受影响；登记后之后抓取也不会再写回。</div>
    <div class="tag-pick-types" id="ignTypes"></div>
    <input type="hidden" id="ignField" value="tags">
    <div class="form-row" style="margin-top:10px"><label>添加无效标签</label>
      <input type="text" id="ignName" placeholder="${esc(ignFieldPlaceholder('tags'))}" maxlength="60">
      <button class="btn primary small" id="ignAdd">加入并清理</button></div>
    <div class="hint" id="ignScopeHint" style="margin:0 0 8px 120px">${esc(ignScopeHintText('tags'))}</div>
    <div class="hint" id="ignListLabel" style="margin:10px 0 0"></div>
    <div class="tag-ign-list" id="ignList"></div>
    <div class="form-row" style="margin-top:12px"><label>&nbsp;</label><button class="btn small" id="ignPurge">按清单重新清理全库</button>
      <span class="hint" id="ignMsg" style="margin:0"></span></div>
  </section>
  <section class="set-card" id="setMerge" data-setcat="tags"><h2>合并标签</h2>
    <div class="hint" style="margin:0 0 10px">把写法相近或同义的标签统一成一个：先选<b>主标签</b>（保留），再在右侧多选<b>副标签</b>合并进去。合并会改写全库作品并登记别名，之后搜索旧写法也会关联到主标签；<b>作者标签不参与合并</b>：社团名与作者名是彼此独立的作者标签，抓取或填写「社团(作者)」时会自动拆成两个标签。</div>
    <div class="tag-pick-types" id="mergeTypes"></div>
    <div class="merge-blocked" id="mergeBlocked" hidden>作者标签不支持合并：社团名与作者名是彼此独立的作者标签，合并会改写作品作者字段；抓取或填写「社团(作者)」时会自动拆成两个独立标签。下方仍可解除以前合并过的作者别名。</div>
    <div class="merge-board" id="mergeBoard">
      <div class="merge-col">
        <div class="merge-col-title">主标签（保留）</div>
        <div class="merge-main-box" id="mergeMainBox"></div>
        <button type="button" class="btn primary small" id="mergePickMain">选择主标签…</button>
      </div>
      <div class="merge-col">
        <div class="merge-col-title">副标签（合并到主标签）<span class="hint" id="mergeSubHint" style="margin:0 0 0 6px"></span></div>
        <div class="merge-cands" id="mergeSubs"></div>
        <div class="merge-ops">
          <button type="button" class="btn small" id="mergeAddOther">从标签库添加…</button>
          <span class="spacer"></span>
          <button type="button" class="btn primary small" id="mergeDo" disabled>合并到主标签</button>
        </div>
      </div>
    </div>
    <div class="merge-alias-block">
      <div class="merge-col-title">已合并的别名（<span id="mergeAliasCount">0</span> 条）</div>
      <div class="tag-rel-list" id="mergeAliasList"></div>
    </div>
  </section>
  <section class="set-card" id="setSimilar" data-setcat="tags"><h2>相似标签</h2>
    <div class="hint" style="margin:0 0 10px">等效关系只影响搜索：搜同一组里任一名字，都会同时命中只标了另一个名字的作品；<b>不会合并、不会改写</b>作品标签。暂不支持手动新增；解除只删关系，不会改写作品标签。</div>
    <div class="tag-pick-types" id="simTypes"></div>
    <div class="form-row" style="margin-top:10px"><label>搜索</label><input type="text" id="simSearch" placeholder="输入名字筛选，例如 うさぎなごむ"></div>
    <div class="hint" id="simHint" style="margin:0">当前类型共 <b id="simTotal">0</b> 组。</div>
    <div class="tag-rel-list" id="simList"></div>
  </section>
  <section class="set-card" id="setHotkeys" data-setcat="general"><h2>快捷键</h2>
    <div class="hk-list">${hotkeyRowsHtml()}</div>
  </section>
  <section class="set-card" id="setExtraPlugin" data-setcat="extra"><h2>插件包管理</h2>
    <div class="plugin-panel" id="pluginPanel" data-plugin-tab="installed">
      <div class="plugin-tabs" role="tablist" aria-label="插件包管理">
        <button type="button" class="plugin-tab active" role="tab" data-plugintab="installed" aria-selected="true">已安装<span class="plugin-tab-count" id="pluginCountInstalled">0</span></button>
        <button type="button" class="plugin-tab" role="tab" data-plugintab="store" aria-selected="false" tabindex="-1">插件商店<span class="plugin-tab-count" id="pluginCountStore">0</span></button>
      </div>
      <div class="plugin-pane" data-pluginpane="installed" role="tabpanel">
        <div class="plugin-pane-head">
          <span class="hint" id="extraPluginStatus">检测中…</span>
          <span class="hint">打开开关启用；删除后可从插件商店重新下载。</span>
        </div>
        <div id="pluginList" class="plugin-grid"></div>
      </div>
      <div class="plugin-pane" data-pluginpane="store" role="tabpanel" hidden>
        <div id="pluginAvailable"></div>
      </div>
      <div class="hint" id="extraPluginMsg" style="margin:0"></div>
    </div>
  </section>
  <div id="setFetchSlot"></div>${window.IceDay?.backup?.cardHtml?.() || ''}
  <div id="setBatchSlot"></div>
  <div id="setEhBatchSlot"></div>
  <section class="set-card" id="setLost" data-setcat="general"><h2>失联作品</h2>
    <div class="hint" style="margin:0 0 10px">本地文件夹丢失后标记为失联。</div>
    <div class="hint" style="margin:0 0 10px">当前失联：<b id="lostCount">—</b> 部</div>
    <div class="form-row"><label>&nbsp;</label><button class="btn small danger" id="purgeLostBtn">清理全部失联记录</button></div>
  </section>
      </div>
      ${versionPageHtml()}
    </div>
  </div>
  <div class="settings-foot">IceDay v0.53 · 数据保存在 <code>data/library.json</code> · 图片始终从本地磁盘读取</div>
  </div>`;
}
function openSortMenu() {
  closeMenus();
  const opts = [['added', '最近添加'], ['title', '按名称'], ['pages', '按页数'], ['views', '按阅读'], ['random', '随机']];
  // 旧会话可能残留已删除的评分排序，兜底回默认，避免出现无高亮的空档。
  if (!opts.some(([v]) => v === state.sort)) state.sort = 'added';
  const m = document.createElement('div');
  m.className = 'menu';
  m.innerHTML = opts.map(([v, l]) => `<button data-sort="${v}" class="${state.sort === v ? 'active' : ''}">${l}</button>`).join('');
  $('.topbar').appendChild(m);
}
