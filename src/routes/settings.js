/* IceDay 后端路由 · settings.js
 * 通用设置：代理状态/应用/测试与 /api/settings 保存。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const { BG_AREAS, BG_EDGES, BG_FITS, BG_POSITIONS, WINDOW_PRESETS, normalizeHarmonyPass, publicSettings } = require('../services/backgrounds');
const { HABIT_IDS } = require('../habits');
const { HISTORY_PAGE_SIZE, clampHistoryLimit, clampHistoryPages } = require('../services/read-models');
const { applyProxy, detectProxyAuto, detectSystemProxy, normalizeProxy, probeProxy } = require('../proxy');
const { sendJson } = require('../util');
const store = require('../store');
const readerPages = require('../reader-pages');

module.exports = async function handleSettings(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();

  // 网络代理：查看/应用设置。应用后立刻对 Chromium 网络栈生效，无需重启。
  if (p === '/api/proxy/status' && method === 'GET') {
    return sendJson(res, 200, { proxy: store.settings.proxy || '', system: await detectProxyAuto() });
  }
  if (p === '/api/proxy/apply' && method === 'POST') {
    const value = 'proxy' in body ? String(body.proxy || '').trim() : (store.settings.proxy || '');
    if (value && value !== 'off' && value !== 'auto' && value !== 'system') {
      const n = normalizeProxy(value);
      if (!/^https?:\/\/[^/:]+:\d+$/.test(n)) return sendJson(res, 400, { error: '代理地址格式应为 http://127.0.0.1:10810' });
    }
    const applied = await applyProxy(value).catch(e => { throw new Error('应用代理失败：' + e.message); });
    store.settings.proxy = value;
    store.save();
    return sendJson(res, 200, { proxy: value, applied, system: detectSystemProxy() });
  }
  if (p === '/api/proxy/test' && method === 'POST') {
    const url = String(body.url || 'https://www.baidu.com');
    const r = await probeProxy(url, Number(body.timeout) || 12000);
    return sendJson(res, 200, r);
  }

  // 阅读器大图降采样缓存：查看占用 / 清空。缓存随时可重建，清空不影响收藏、进度和原图。
  if (p === '/api/reader-cache' && method === 'GET') {
    return sendJson(res, 200, Object.assign({}, readerPages.cacheStats(), { mode: readerPages.modeOf(store.settings.readerPageQuality), modes: Object.values(readerPages.QUALITY_MODES).filter(Boolean).map(m => ({ maxEdge: m.maxEdge, quality: m.quality })) }));
  }
  if (p === '/api/reader-cache/clear' && method === 'POST') {
    const removed = readerPages.clearCache();
    return sendJson(res, 200, Object.assign({ ok: true, removed }, readerPages.cacheStats()));
  }

  if (p === '/api/settings' && method === 'POST') {
    if ('defaultHabitId' in body && !HABIT_IDS.has(String(body.defaultHabitId))) return sendJson(res, 400, { error: '未知的阅读习惯' });
    if ('readerPageQuality' in body) {
      const q = String(body.readerPageQuality ?? '');
      if (!Object.prototype.hasOwnProperty.call(readerPages.QUALITY_MODES, q)) return sendJson(res, 400, { error: '阅读画质档位无效' });
      body.readerPageQuality = q;
    }
    if ('autoReadInterval' in body) {
      const n = Number(body.autoReadInterval);
      if (!Number.isFinite(n) || n < 1 || n > 60) return sendJson(res, 400, { error: '翻页间隔需为 1–60 秒' });
      body.autoReadInterval = Math.round(n);
    }
    // 阅读历史按页保留（1–3 页，每页 64 本）；旧客户端仍可能传 historyLimit（按本），向上取整折算成页。
    if ('historyPages' in body) {
      body.historyPages = clampHistoryPages(body.historyPages);
      body.historyLimit = body.historyPages * HISTORY_PAGE_SIZE;
    } else if ('historyLimit' in body) {
      body.historyPages = clampHistoryPages(Math.ceil(clampHistoryLimit(body.historyLimit) / HISTORY_PAGE_SIZE));
      body.historyLimit = body.historyPages * HISTORY_PAGE_SIZE;
    }
    // 顶部栏背景已移除：丢弃旧客户端可能仍在提交的 topBg* 字段，避免废弃配置被写回。
    for (const k of Object.keys(body)) if (/^topBg[A-Z]/.test(k)) delete body[k];
    // 两个区域各自校验模式与颜色；图片仍只由专用接口写入，设置里只保存文件名。
    for (const [area, cfg] of Object.entries(BG_AREAS)) {
      if (cfg.mode in body) {
        if (!['default', 'color', 'image'].includes(body[cfg.mode])) return sendJson(res, 400, { error: `${area} 背景模式无效` });
        body[cfg.mode] = String(body[cfg.mode]);
      }
      if (cfg.color in body) {
        const c = String(body[cfg.color] || '').trim();
        if (!/^#[0-9a-f]{6}$/i.test(c)) return sendJson(res, 400, { error: '背景颜色格式应为 #RRGGBB' });
        body[cfg.color] = c.toLowerCase();
      }
      if (cfg.fit in body) {
        if (!BG_FITS.has(body[cfg.fit])) return sendJson(res, 400, { error: `${area} 背景适配方式无效` });
        body[cfg.fit] = String(body[cfg.fit]);
      }
      if (cfg.pos in body) {
        if (!BG_POSITIONS.has(body[cfg.pos])) return sendJson(res, 400, { error: `${area} 背景对齐位置无效` });
        body[cfg.pos] = String(body[cfg.pos]);
      }
      if (cfg.edge in body) {
        if (!BG_EDGES.has(body[cfg.edge])) return sendJson(res, 400, { error: `${area} 背景边缘过渡方式无效` });
        body[cfg.edge] = String(body[cfg.edge]);
      }
      if (cfg.edgeColor in body) {
        const c = String(body[cfg.edgeColor] || '').trim();
        if (!/^#[0-9a-f]{6}$/i.test(c)) return sendJson(res, 400, { error: '过渡色格式应为 #RRGGBB' });
        body[cfg.edgeColor] = c.toLowerCase();
      }
      if (cfg.edgeBlur in body) {
        const n = Number(body[cfg.edgeBlur]);
        if (!Number.isFinite(n) || n < 0 || n > 120) return sendJson(res, 400, { error: '过渡模糊强度需为 0–120' });
        body[cfg.edgeBlur] = Math.round(n);
      }
    }
    // 禁漫账号：密码会回填到设置页（本机应用，密码本来就明文存本机），
    // 空密码仍当「没改」处理，只有显式 clearJmPass 才清空。
    if ('jmUser' in body) body.jmUser = String(body.jmUser || '').trim().slice(0, 80);
    if (body.clearJmPass) { delete body.clearJmPass; body.jmPass = ''; }
    else if ('jmPass' in body) {
      const p = String(body.jmPass || '');
      if (!p) delete body.jmPass; else body.jmPass = p.slice(0, 120);
    }
    // 账号被清空就不该留着一个对不上号的密码（否则设置页看起来「有密码」，抓取却永远登不上）。
    if ('jmUser' in body && !body.jmUser) body.jmPass = '';
    // 通用快捷键面板：所有 hotkey* 字段统一按 e.code 组合校验，避免写入非法/危险值。
    for (const k of Object.keys(body)) {
      if (k !== 'autoReadHotkey' && !/^hotkey[A-Za-z0-9]+$/.test(k)) continue;
      const h = String(body[k] ?? '');
      if (h.length > 64 || !/^[A-Za-z0-9+]*$/.test(h)) return sendJson(res, 400, { error: '快捷键格式无效' });
      body[k] = h;
    }
    // 和谐模式：默认开关、数字密码、密保问题、豁免标签。密码类型固定为数字，不再接受该字段。
    if ('harmonyDefaultOn' in body) body.harmonyDefaultOn = !!body.harmonyDefaultOn;
    delete body.harmonyPassType;
    if (body.clearHarmonyPass) { delete body.clearHarmonyPass; body.harmonyPass = ''; }
    else if ('harmonyPass' in body) {
      const p = normalizeHarmonyPass(body.harmonyPass);
      if (!p) return sendJson(res, 400, { error: '数字密码需为 4–12 位数字' });
      body.harmonyPass = p;
    }
    // 转发压缩包默认密码：可留空（不加密），最长 120 字符；只存本机，不下发前端。
    if (body.clearZipPass) { delete body.clearZipPass; body.zipPass = ''; }
    else if ('zipPass' in body) {
      const zp = String(body.zipPass ?? '').slice(0, 120);
      body.zipPass = zp;
    }
    // 阅读器自动裁剪白边：三个字段都是显示层偏好，直接归一化后落盘。
    if ('autoCrop' in body) body.autoCrop = !!body.autoCrop;
    if ('cropSmartBg' in body) body.cropSmartBg = !!body.cropSmartBg;
    if ('cropTolerance' in body) {
      const n = Number(body.cropTolerance);
      if (!Number.isFinite(n) || n < 4 || n > 80) return sendJson(res, 400, { error: '白边判定容差需为 4–80' });
      body.cropTolerance = Math.round(n);
    }
    // 密保问题数量可变（1–5 道）：设置页整份提交 { question, answer }[]，保存即整体覆盖，
    // 避免增删行后旧答案与题目错配。question 空串=回落到前端内置预设题；answer 留空=该题不设答案。
    if ('harmonySecurityQa' in body) {
      const arr = Array.isArray(body.harmonySecurityQa) ? body.harmonySecurityQa : [];
      if (arr.length < 1 || arr.length > 5) return sendJson(res, 400, { error: '密保问题需为 1–5 道' });
      const questions = arr.map(x => String(x?.question ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80));
      const answers = arr.map(x => String(x?.answer ?? '').trim().toLowerCase().slice(0, 80));
      if (!answers.some(Boolean)) return sendJson(res, 400, { error: '请至少填写一道问题的答案' });
      body.harmonySecurityQuestions = questions;
      body.harmonySecurityAnswers = answers;
      delete body.harmonySecurityQa;
    }
    if ('harmonyExemptTags' in body) {
      const arr = Array.isArray(body.harmonyExemptTags) ? body.harmonyExemptTags : [];
      body.harmonyExemptTags = [...new Set(arr.map(x => String(x ?? '').trim()).filter(Boolean))].slice(0, 50);
    }
    // 搜索历史：最新在前，去空/去重/去控制字符，单词 120 字、最多 30 条。
    if ('searchHistory' in body) {
      const arr = Array.isArray(body.searchHistory) ? body.searchHistory : [];
      body.searchHistory = [...new Set(arr.map(x => String(x ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120)).filter(Boolean))].slice(0, 30);
    }
    // windowSize 不再有设置页入口：由前端按真实窗口尺寸自动判定后同步过来（内部字段），
    // 后端用它派生 /api/home 的每行容量；navMode / navTextColor 仍是设置页选完即存。
    if ('windowSize' in body) {
      const v = String(body.windowSize);
      if (!Object.hasOwn(WINDOW_PRESETS, v)) return sendJson(res, 400, { error: '窗口大小无效' });
      body.windowSize = v;
      body.perRow = WINDOW_PRESETS[v].perRow; // 派生字段，仅供旧逻辑兼容
    } else delete body.perRow; // 每行本数不再由用户调整，忽略旧客户端传来的值
    if ('navMode' in body) {
      const m = String(body.navMode);
      if (!['fixed', 'collapsible', 'hover'].includes(m)) return sendJson(res, 400, { error: '导航栏模式无效' });
      body.navMode = m;
    }
    if ('navTextColor' in body) {
      const c = String(body.navTextColor || '').trim().toLowerCase();
      if (c && !/^#[0-9a-f]{6}$/.test(c)) return sendJson(res, 400, { error: '导航栏文字颜色无效' });
      body.navTextColor = c;
    }
    // 书签页排布：grid=大封面＋醒目评论的卡片墙；list=原来的紧凑行。
    if ('bookmarkLayout' in body) {
      if (!['grid', 'list'].includes(body.bookmarkLayout)) return sendJson(res, 400, { error: '书签排布方式无效' });
      body.bookmarkLayout = String(body.bookmarkLayout);
    }
    // 个人中心编辑交互（个性化设置里切换）：两组白名单，只影响前端编辑态界面。
    if ('profileReviewStyle' in body) {
      const v = String(body.profileReviewStyle);
      if (!['a', 'b', 'c'].includes(v)) return sendJson(res, 400, { error: '书评编辑方式无效' });
      body.profileReviewStyle = v;
    }
    if ('profileShowcaseStyle' in body) {
      const v = String(body.profileShowcaseStyle);
      if (!['1', '2', '3'].includes(v)) return sendJson(res, 400, { error: '精选与收藏编辑方式无效' });
      body.profileShowcaseStyle = v;
    }
    if ('autoBackup' in body) body.autoBackup = !!body.autoBackup;
    Object.assign(store.settings, body);
    store.save();
    return sendJson(res, 200, { settings: publicSettings() });
  }
  return false;
};
