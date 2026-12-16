'use strict';

/* JMComic-Tag-Skill 前端：详情页的禁漫号字段/编辑与单部抓取。
 * 加载时机：设置里该插件勾选「加载」后，bootstrap 在渲染详情前加载本文件。
 * 未加载或被删除时，详情页不会出现禁漫号字段和抓取tag按钮，后端接口也不会被分发。 */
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

  window.IceDayJmTag = jm;
  // 兼容旧的脚本/测试直接调用全局函数；真正的实现仍在本插件文件里。
  window.fetchMeta = jm.fetchMeta;
  window.askFetchMetaCode = jm.askFetchMetaCode;
})();
