/* IceDay 前端 · harmony.js
 * 和谐模式：密码/密保问答、模糊开关、封面类名与样式。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 和谐模式 ---------------- */
/** 内置预设密保问题：问题道数与文本都可自定义，某项为空时按序号回落到这里。 */
const HARMONY_QUESTIONS = [
  '你第一只宠物（或最熟悉的小动物）叫什么？',
  '你出生城市的名字是什么？',
  '你初中同桌姓什么？'
];
const HARMONY_QA_MAX = 5;
/** 实际生效的问题列表：数组长度即道数，自定义优先，未自定义的用内置预设题。 */
function harmonyQuestions() {
  const custom = state.boot?.settings?.harmonySecurityQuestions;
  const list = Array.isArray(custom) && custom.length ? custom : [''];
  return list.map((q, i) => String(q || '').trim() || HARMONY_QUESTIONS[i] || `密保问题 ${i + 1}`);
}
/** 设置页里一道密保问题的编辑行（问题 + 答案 + 移除按钮）。 */
function harmonyQaRowHtml(i, q) {
  return `<div class="qa-row" data-qa-row="${i}">
      <div class="form-row"><label>问题 ${i + 1}</label><input type="text" class="qa-q" data-qa-q="${i}" value="${esc(q)}" maxlength="80" autocomplete="off" placeholder="填写你自己的问题">
        <button type="button" class="btn small qa-del" data-qadel="${i}" title="移除这道题">移除</button></div>
      <div class="form-row"><label>答案 ${i + 1}</label><input type="text" class="qa-a" data-qa-a="${i}" autocomplete="off" placeholder="保存时需填写答案"></div>
    </div>`;
}
/** 增删行后重新编号，并维护「至少 1 道 / 最多 5 道」的按钮可用态。 */
function syncQaRows() {
  const rows = [...document.querySelectorAll('#harmonyQaRows .qa-row')];
  rows.forEach((row, i) => {
    row.dataset.qaRow = i;
    const q = row.querySelector('.qa-q'), a = row.querySelector('.qa-a'), del = row.querySelector('.qa-del');
    if (q) q.dataset.qaQ = i;
    if (a) a.dataset.qaA = i;
    const labels = row.querySelectorAll('.form-row label');
    if (labels[0]) labels[0].textContent = `问题 ${i + 1}`;
    if (labels[1]) labels[1].textContent = `答案 ${i + 1}`;
    if (del) { del.dataset.qadel = i; del.disabled = rows.length === 1; }
  });
  const add = $('#harmonyQaAdd');
  if (add) add.disabled = rows.length >= HARMONY_QA_MAX;
  const cnt = $('#harmonyQaCount');
  if (cnt) cnt.textContent = `当前 ${rows.length} 道 · 可设 1–${HARMONY_QA_MAX} 道`;
}
/** 和谐模式密码：只支持 4–12 位纯数字，非法返回空串。 */
function normalizeHarmonyInput(raw) {
  const v = String(raw ?? '').trim();
  return /^\d{4,12}$/.test(v) ? v : '';
}
/** 把和谐模式状态同步到 body、开关按钮与提示。 */
function applyHarmony() {
  const on = !!state.harmony;
  document.body.classList.toggle('harmony-mode', on);
  const t = $('#harmonyToggle');
  if (!t) return;
  t.classList.toggle('on', on);
  t.setAttribute('aria-checked', String(on));
  t.title = on ? '和谐模式已开启：点击退出（已设密码时需校验）' : '和谐模式已关闭：点击进入';
}
/** 进出和谐模式：进入无需密码；设置密码后仅退出需要校验。 */
async function toggleHarmony() {
  const next = !state.harmony;
  if (!next && state.boot?.settings?.harmonyPassSet) {
    const ok = await askHarmonyPass('退出和谐模式');
    if (!ok) return;
  }
  // 开关状态持久化：写回设置后，退出软件再进来仍是上次的状态。只存布尔，密码仍留本机。
  try {
    await api('/api/settings', { method: 'POST', body: { harmonyDefaultOn: next } });
  } catch (e) {
    return toast('保存和谐模式状态失败：' + (e.message || '未知错误'));
  }
  if (state.boot?.settings) state.boot.settings.harmonyDefaultOn = next;
  state.harmony = next;
  applyHarmony();
  toast(next ? '已进入和谐模式（下次启动保持）' : '已退出和谐模式（下次启动保持）');
}
/** 密码校验弹窗（纯数字密码）。 */
function askHarmonyPass(title) {
  return new Promise(resolve => {
    const body = `<div class="form-row"><label>数字密码</label><input type="password" inputmode="numeric" id="harmonyUnlockPin" maxlength="12" autocomplete="off"></div><div class="hint">4–12 位数字</div>`;
    modal(title, body, `<span class="spacer"></span><button class="btn" data-close id="harmonyUnlockCancel">取消</button><button class="btn primary" id="harmonyUnlockOk">确定</button>`, true);
    const done = ok => { pendingConfirm = null; closeModal(); resolve(ok); };
    pendingConfirm = () => done(false);
    const submit = async () => {
      const raw = $('#harmonyUnlockPin')?.value || '';
      if (!normalizeHarmonyInput(raw)) return toast('请输入 4–12 位数字');
      try {
        const r = await api('/api/harmony/verify', { method: 'POST', body: { pass: raw } });
        if (!r.ok) return toast('密码不正确');
        done(true);
      } catch (e) { toast(e.message); }
    };
    $('#harmonyUnlockOk').onclick = submit;
    $('#harmonyUnlockCancel').onclick = () => done(false);
    document.querySelector('.modal-close').onclick = () => done(false);
    $('#harmonyUnlockPin').onkeydown = e => { if (e.key === 'Enter') submit(); };
    $('#harmonyUnlockPin').focus();
  });
}
/** 清除密码前的身份校验：输入当前密码，或答对任意一道密保问题，满足其一即可。 */
function askHarmonyClearAuth() {
  return new Promise(resolve => {
    const canSecurity = !!state.boot?.settings?.harmonySecuritySet;
    const qs = canSecurity ? harmonyQuestions() : [];
    const secRows = canSecurity ? `<div class="hint" style="margin-top:10px">或者回答任意一道密保问题：</div>` + qs.map((q, i) =>
      `<div class="form-row"><label>${esc(q)}</label><input type="text" id="harmonyClearSec${i}" autocomplete="off" placeholder="答对任意一题即可"></div>`).join('') : '';
    const body = `<div class="form-row"><label>当前密码</label><input type="password" inputmode="numeric" id="harmonyClearPin" maxlength="12" autocomplete="off" placeholder="输入 4–12 位数字"></div>
      ${secRows}<div class="hint">输入正确密码，或答对任意一道密保问题，二者满足其一即可。</div>`;
    modal('清除和谐模式密码', body, `<span class="spacer"></span><button class="btn" data-close id="harmonyClearCancel">取消</button><button class="btn primary" id="harmonyClearOk">验证并清除</button>`, true);
    const done = v => { pendingConfirm = null; closeModal(); resolve(v); };
    pendingConfirm = () => done(false);
    $('#harmonyClearCancel').onclick = () => done(false);
    document.querySelector('.modal-close').onclick = () => done(false);
    $('#harmonyClearOk').onclick = async () => {
      const pin = String($('#harmonyClearPin')?.value || '').trim();
      const answers = qs.map((_, i) => String($('#harmonyClearSec' + i)?.value || ''));
      const hasPin = !!pin;
      const hasAnswer = answers.some(v => v.trim());
      if (!hasPin && !hasAnswer) return toast('请输入当前密码或回答任意一道密保问题');
      try {
        if (hasPin) {
          const r = await api('/api/harmony/verify', { method: 'POST', body: { pass: pin } });
          if (r.ok) return done(true);
        }
        if (canSecurity && hasAnswer) {
          const r = await api('/api/harmony/security-check', { method: 'POST', body: { answers } });
          if (r.ok) return done(true);
        }
        toast(hasPin ? '密码不正确，密保答案也未通过' : '密保答案不正确');
      } catch (e) { toast(e.message); }
    };
    $('#harmonyClearPin').focus();
  });
}
/** 整份保存当前编辑的密保问题与答案；增删后各题答案需重新填写，避免与旧答案错配。 */
async function saveHarmonyQa() {
  const rows = [...document.querySelectorAll('#harmonyQaRows .qa-row')];
  if (!rows.length) return toast('至少保留一道密保问题');
  const effective = harmonyQuestions();
  const saved = state.boot?.settings?.harmonySecurityQuestions || [];
  const qa = rows.map((row, i) => {
    const raw = String(row.querySelector('.qa-q')?.value || '').trim();
    // 与当前显示文本一致且原本就是预设题：继续存空串，让前端按序号回落。
    const question = (raw === effective[i] && !String(saved[i] || '').trim()) ? '' : raw;
    return { question, answer: String(row.querySelector('.qa-a')?.value || '') };
  });
  if (!qa.some(x => x.answer.trim())) return toast('请至少填写一道问题的答案');
  try {
    await api('/api/settings', { method: 'POST', body: { harmonySecurityQa: qa } });
    await bootstrap(true); // 整页重绘，按保存后的道数重新生成编辑行
    toast(`已保存 ${qa.length} 道密保问题；清除密码时可作为验证方式`);
  } catch (e) { toast(e.message); }
}
/** 直接设置纯数字密码（两次输入一致）；设置/修改密码不再要求先答密保题。 */
async function openHarmonyPasswordSetup() {
  return new Promise(resolve => {
    const body = `<div class="form-row"><label>数字密码</label><input type="password" inputmode="numeric" id="harmonySetPin1" maxlength="12" autocomplete="off"></div>
         <div class="form-row"><label>确认密码</label><input type="password" inputmode="numeric" id="harmonySetPin2" maxlength="12" autocomplete="off"></div>
         <div class="hint">4–12 位数字</div>`;
    modal('设置和谐模式密码', body,
      `<span class="spacer"></span><button class="btn" data-close id="harmonySetCancel">取消</button><button class="btn primary" id="harmonySetOk">保存密码</button>`, true);
    const cancel = () => { closeModal(); resolve(false); };
    $('#harmonySetCancel').onclick = cancel;
    document.querySelector('.modal-close').onclick = cancel;
    $('#harmonySetOk').onclick = async () => {
      const v = normalizeHarmonyInput($('#harmonySetPin1').value || '');
      if (!v) return toast('请输入 4–12 位数字');
      if (v !== normalizeHarmonyInput($('#harmonySetPin2').value || '')) return toast('两次密码不一致');
      closeModal();
      try {
        await api('/api/settings', { method: 'POST', body: { harmonyPass: v } });
        await bootstrap(true);
        toast('数字密码已设置');
        resolve(true);
      } catch (e) { toast(e.message); resolve(false); }
    };
  });
}
async function clearHarmonyPassword() {
  const ok = await askHarmonyClearAuth();
  if (!ok) return;
  try {
    await api('/api/settings', { method: 'POST', body: { clearHarmonyPass: true, harmonyDefaultOn: false } });
    state.harmony = false; applyHarmony(); // 清除密码即退出并落盘，避免下次启动又恢复成开启
    await bootstrap(true);
    toast('和谐模式密码已清除');
  } catch (e) { toast(e.message); }
}
function coverClass(c) {
  const s = coverState(c);
  return `cover-r${s.rot}${s.mirror ? ' cover-mirror' : ''}`;
}
function coverStyle(c) {
  const s = coverState(c);
  return `--cov-rot:${s.rot}deg;--cov-flip:${s.mirror ? -1 : 1}`;
}
