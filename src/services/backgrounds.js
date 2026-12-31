/* IceDay 后端 · services/backgrounds.js
 * 设置投影（密码不下发）与内容区/导航区背景：适配方式、历史缓存、旧版迁移、窗口密度档位。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('../store');
const { APP_ROOT, isUnder } = require('../util');

/** 下发到前端的设置：禁漫账号密码绝不出后端，只回「是否已设置」。 */
function publicSettings() {
  const s = Object.assign({}, store.settings);
  s.jmPassSet = !!(store.settings.jmUser && store.settings.jmPass);
  delete s.jmPass;
  // 和谐模式的密码与密保答案只留在本机校验，不下发前端；只回状态与展示用配置。
  s.harmonyPassSet = !!store.settings.harmonyPass;
  s.harmonySecuritySet = (store.settings.harmonySecurityAnswers || []).some(x => String(x || '').trim());
  // 自定义密保问题文本要下发（校验弹窗与设置页按它显示），数组长度就是问题道数，空串=回落内置预设题。
  s.harmonySecurityQuestions = (store.settings.harmonySecurityQuestions || ['']).map(x => String(x || '').trim());
  delete s.harmonyPass;
  delete s.harmonySecurityAnswers;
  // 转发压缩包密码只留本机，前端只拿到「是否已设置」的状态。
  s.zipPassSet = !!store.settings.zipPass;
  delete s.zipPass;
  return s;
}

/**
 * 背景分为内容区 / 左侧导航两个独立区域。
 * 图片固定存在 data/ 下，文件名只由后端生成；区域参数不在白名单时一律按内容区处理。
 */
const BG_AREAS = {
  content: { mode: 'appBgMode', color: 'appBgColor', image: 'appBgImage', fit: 'appBgFit', pos: 'appBgPos',
    edge: 'appBgEdge', edgeColor: 'appBgEdgeColor', edgeBlur: 'appBgEdgeBlur', file: 'app-background', fallback: '#f4f6fa' },
  nav: { mode: 'navBgMode', color: 'navBgColor', image: 'navBgImage', fit: 'navBgFit', pos: 'navBgPos',
    edge: 'navBgEdge', edgeColor: 'navBgEdgeColor', edgeBlur: 'navBgEdgeBlur', file: 'nav-background', fallback: '#edf0f6' }
};

/** 背景图片适配方式与对齐位置白名单；不在白名单的值一律回退到 cover / center。 */
const BG_FITS = new Set(['cover', 'contain', 'fill', 'tile']);

const BG_POSITIONS = new Set(['center', 'top', 'bottom', 'left', 'right']);

/** 完整显示时留边过渡方式：模糊延展 / 纯色填充。 */
const BG_EDGES = new Set(['blur', 'color']);

const BG_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.jfif', '.png', '.webp', '.gif', '.bmp', '.avif']);

/* 窗口大小只分两档：大窗口维持原有密度，小窗口减少每行/每页数量换取更大的封面。
 * 前端的 --cols / pageCapacity 与这里的 /api/home 行容量都由同一组数值派生，保证前后端一致。 */
const WINDOW_PRESETS = { large: { perRow: 8, rows: 8 }, small: { perRow: 4, rows: 8 } };

function windowKey() { return store.settings.windowSize === 'small' ? 'small' : 'large'; }

function windowPerRow() { return WINDOW_PRESETS[windowKey()].perRow; }

const BG_MIME_EXT = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp',
  'image/gif': '.gif', 'image/bmp': '.bmp', 'image/avif': '.avif'
};

function bgExtOk(ext) { return BG_IMAGE_EXTS.has(String(ext || '').toLowerCase()); }

function bgAreaName(value) { return Object.hasOwn(BG_AREAS, String(value || '')) ? String(value) : 'content'; }

/** 读取原始二进制请求体（背景图片上传用）；超过 limit 立即拒绝并断开，防止内存被大文件打爆。 */
function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('too-large')); try { req.destroy(); } catch (_) {} return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * 背景图片缓存（历史记录）：每次上传的图片都复制进 data/bg-history/，用唯一 id 命名，
 * 索引单独存 index.json；设置里只保存 id，不再引用用户本地原路径，也不再换一张就覆盖旧图。
 * 原文件删除 / 改名 / 软件重启都不影响已保存的背景；用户可在设置页按需清除历史缓存。
 */
const BG_HISTORY_DIR = path.join(APP_ROOT, 'data', 'bg-history');

const BG_HISTORY_INDEX = path.join(BG_HISTORY_DIR, 'index.json');

const BG_ID_RE = /^[a-f0-9]{16}$/;

function bgHistoryRead() {
  try {
    const j = JSON.parse(fs.readFileSync(BG_HISTORY_INDEX, 'utf8'));
    return { items: (Array.isArray(j.items) ? j.items : [])
      .filter(x => x && BG_ID_RE.test(String(x.id)) && bgExtOk(x.ext))
      .map(x => ({ id: String(x.id), name: String(x.name || '').slice(0, 120), ext: String(x.ext).toLowerCase(),
        size: Number(x.size) || 0, addedAt: String(x.addedAt || '') })) };
  } catch (_) { return { items: [] }; }
}

function bgHistoryWrite(data) {
  fs.mkdirSync(BG_HISTORY_DIR, { recursive: true });
  const tmp = BG_HISTORY_INDEX + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, BG_HISTORY_INDEX);
}

function bgHistoryFile(item) {
  const fp = path.join(BG_HISTORY_DIR, String(item.id) + String(item.ext));
  return isUnder(fp, BG_HISTORY_DIR) ? fp : '';
}

function bgHistoryFind(id) {
  return bgHistoryRead().items.find(x => x.id === String(id || '')) || null;
}

/** 下发设置页的历史列表：附带每个区域正在使用哪条，供前端标注与「只清未使用」。 */
function bgHistoryPayload() {
  const { items } = bgHistoryRead();
  const used = {};
  for (const [area, cfg] of Object.entries(BG_AREAS)) {
    const v = String(store.settings[cfg.image] || '');
    if (BG_ID_RE.test(v)) (used[v] = used[v] || []).push(area);
  }
  return {
    items: items.map(x => Object.assign({}, x, { usedBy: used[x.id] || [] }))
      .sort((a, b) => String(b.addedAt).localeCompare(String(a.addedAt))),
    count: items.length,
    bytes: items.reduce((n, x) => n + x.size, 0),
    dir: BG_HISTORY_DIR
  };
}

function bgHistoryAdd(buf, ext, name) {
  const item = { id: crypto.randomBytes(8).toString('hex'), name: String(name || '未命名图片').slice(0, 120),
    ext: String(ext).toLowerCase(), size: buf.length, addedAt: new Date().toISOString() };
  fs.mkdirSync(BG_HISTORY_DIR, { recursive: true });
  const fp = bgHistoryFile(item), tmp = fp + '.tmp';
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, fp);
  const data = bgHistoryRead();
  data.items.push(item);
  bgHistoryWrite(data);
  return item;
}

/** 删除历史条目：磁盘文件与索引同步清理；正在使用的区域切回默认，避免留下指向空文件的设置。 */
function bgHistoryRemove(ids) {
  const set = new Set(ids.map(String));
  if (!set.size) return { removed: 0, released: [] };
  const data = bgHistoryRead();
  const keep = [], removedIds = [];
  for (const it of data.items) {
    if (!set.has(it.id)) { keep.push(it); continue; }
    const fp = bgHistoryFile(it);
    if (fp) { try { fs.unlinkSync(fp); } catch (_) {} }
    removedIds.push(it.id);
  }
  bgHistoryWrite({ items: keep });
  const released = [];
  for (const [area, cfg] of Object.entries(BG_AREAS)) {
    if (!removedIds.includes(String(store.settings[cfg.image] || ''))) continue;
    store.settings[cfg.image] = '';
    if (store.settings[cfg.mode] === 'image') store.settings[cfg.mode] = 'default';
    released.push(area);
  }
  if (released.length) store.save();
  return { removed: removedIds.length, released };
}

/** 旧版本把当前背景存成 data/<area>-background.<ext>，换图即覆盖。启动时迁移进历史缓存，避免用户现有背景丢失。 */
function migrateLegacyBg() {
  let changed = false;
  for (const [area, cfg] of Object.entries(BG_AREAS)) {
    const name = String(store.settings[cfg.image] || '');
    if (!new RegExp('^' + cfg.file + '\\.[a-z0-9]{3,5}$', 'i').test(name)) continue;
    const fp = path.join(APP_ROOT, 'data', name);
    if (!fs.existsSync(fp)) continue;
    try {
      const item = bgHistoryAdd(fs.readFileSync(fp), path.extname(name).toLowerCase(), name);
      store.settings[cfg.image] = item.id;
      changed = true;
      try { fs.unlinkSync(fp); } catch (_) {}
    } catch (e) { console.error('[背景迁移失败]', name, e.message); }
  }
  if (changed) store.save();
}

function bgImagePath(area = 'content') {
  const cfg = BG_AREAS[bgAreaName(area)];
  const name = String(store.settings[cfg.image] || '');
  if (BG_ID_RE.test(name)) {
    const item = bgHistoryFind(name);
    const fp = item ? bgHistoryFile(item) : '';
    return fp && fs.existsSync(fp) ? fp : '';
  }
  // 兼容尚未迁移的旧文件名（正常启动会自动迁移，这里只作兜底）。
  if (!new RegExp('^' + cfg.file + '\\.[a-z0-9]{3,5}$', 'i').test(name)) return '';
  const fp = path.join(APP_ROOT, 'data', name);
  return isUnder(fp, path.join(APP_ROOT, 'data')) ? fp : '';
}
// 旧版单文件背景迁进历史缓存。必须放在 BG_AREAS / BG_HISTORY_DIR 等常量初始化之后，
// 否则模块顶层调用会撞上 const 的暂时性死区（TDZ）。
try { migrateLegacyBg(); } catch (e) { console.error('背景缓存迁移失败', e.message); }

/** 旧版 5 档分辨率收敛成「大 / 小窗口」两档：720p / 900p 归小窗口，其余归大窗口。 */
function migrateWindowSize() {
  if (store.settings.windowSize) return;
  const r = String(store.settings.resolution || '');
  store.settings.windowSize = (r === '720p' || r === '900p') ? 'small' : 'large';
  store.settings.perRow = WINDOW_PRESETS[store.settings.windowSize].perRow;
  delete store.settings.resolution;
  store.save();
}
try { migrateWindowSize(); } catch (e) { console.error('窗口档位迁移失败', e.message); }

/** 和谐模式密码归一化：只支持 4–12 位纯数字，非法返回空串。 */
function normalizeHarmonyPass(raw) {
  const v = String(raw ?? '').trim();
  return /^\d{4,12}$/.test(v) ? v : '';
}

module.exports = {
  publicSettings, BG_AREAS, BG_FITS, BG_POSITIONS, BG_EDGES, BG_IMAGE_EXTS, WINDOW_PRESETS, windowKey, windowPerRow, BG_MIME_EXT, bgExtOk, bgAreaName, readRaw, BG_HISTORY_DIR, BG_HISTORY_INDEX, BG_ID_RE, bgHistoryRead, bgHistoryWrite, bgHistoryFile, bgHistoryFind, bgHistoryPayload, bgHistoryAdd, bgHistoryRemove, migrateLegacyBg, bgImagePath, migrateWindowSize, normalizeHarmonyPass
};
