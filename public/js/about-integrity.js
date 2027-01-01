/* IceDay 前端 · about-integrity.js
 * 关于页「版本更新」子页的本地文件校验区块：进入版本更新（检查更新）、重新检查、重试时自动调用
 * GET /api/update/integrity，展示加载中、校验通过、与官方不一致（修改/缺失文件清单）、无法校验四种状态。
 * 经 window.IceDay.aboutIntegrity.run(box) 暴露；加载顺序见 public/index.html。
 */
'use strict';
(function () {
  // 本地别名：esc/api 是 core.js 的全局常量，这里只引用不直接调用，避免增加跨文件全局调用点。
  const E = esc;
  const A = api;
  const MAX_LIST = 60;
  let seq = 0;

  const diffList = r => {
    const items = [
      ...(r.modified || []).map(p => `<li><b class="mod">已修改</b>${E(p)}</li>`),
      ...(r.missing || []).map(p => `<li><b class="miss">已缺失</b>${E(p)}</li>`)
    ];
    const shown = items.slice(0, MAX_LIST).join('');
    const more = items.length > MAX_LIST ? `<li class="more">… 另有 ${items.length - MAX_LIST} 个文件</li>` : '';
    return `<details class="ver-integ-detail"><summary>查看差异文件（共 ${items.length} 个）</summary><ul>${shown}${more}</ul></details>`;
  };

  const html = r => {
    if (!r || r.ok === false) {
      return `<div class="ver-integ err"><b>本地文件校验未完成</b><span>${E((r && r.message) || '请稍后重试')}</span></div>`;
    }
    if (r.verified) {
      return `<div class="ver-integ ok"><b>✓ 本地文件校验通过</b><span>已核对 ${Number(r.checked) || 0} 个程序文件，与官方 ${E(r.tag)} 完全一致。</span></div>`;
    }
    const mod = (r.modified || []).length;
    const miss = (r.missing || []).length;
    const parts = [];
    if (mod) parts.push(`被修改 ${mod} 个`);
    if (miss) parts.push(`缺失 ${miss} 个`);
    return `<div class="ver-integ warn">
      <b>本地程序文件与官方 ${E(r.tag)} 不一致</b>
      <span>已核对 ${Number(r.checked) || 0} 个程序文件，其中${parts.join('、')}。</span>
      ${diffList(r)}
      <span class="ver-integ-note">若你正在本地开发，未提交的改动会显示在这里；否则本地程序可能已被改动，建议前往 GitHub 下载官方版本覆盖。</span>
    </div>`;
  };

  const run = async box => {
    if (!box) return;
    const my = ++seq;
    box.innerHTML = '<div class="ver-integ neutral"><span>正在校验本地程序文件…</span></div>';
    let r = null;
    try { r = await A('/api/update/integrity'); }
    catch (e) { r = { ok: false, message: (e && e.message) || '请求失败' }; }
    if (my !== seq || !box.isConnected) return;
    box.innerHTML = html(r);
  };

  window.IceDay = window.IceDay || {};
  window.IceDay.aboutIntegrity = { run };
})();
