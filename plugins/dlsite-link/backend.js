'use strict';

/**
 * dlsite-link 插件后端：按作品日文名在 DLsite 同人（maniax）搜索正版商品页。
 *
 * 只在用户点「找正版」或 JM / Ehentai 抓取插件成功后自动匹配时联网：搜索 JSON → 解析商品卡
 * （商品号 / 标题 / 社团 / 价格 / 类型）→ 按标题相似度 + 社团命中打分排序。
 * 人工确认或严格同名自动匹配后，把商品页 URL 写入作品记录字段 comic.dlsiteUrl（随 library.json 保存），
 * 不再使用独立的 data/dlsite-links.json；不下载任何内容。
 */

const https = require('https');
const tls = require('tls');
const zlib = require('zlib');
const dns = require('dns');
const store = require('../../src/store');
const { sendJson } = require('../../src/api-shared');
const { parseFolderName } = require('../../src/scanner');
const { japaneseTitleOf } = require('../../src/title-jpn');

const SEARCH_BASE = 'https://www.dlsite.com/maniax/fsr/=/language/jp/keyword/';
// DLsite 搜索页现由 Vue 渲染，真正的搜索结果来自这个 AJAX 接口的 JSON（search_result 为 HTML 片段）。
const AJAX_SEARCH_BASE = 'https://www.dlsite.com/maniax/fsr/ajax/=/language/jp/keyword/';
const WORKNO_RE = /^(?:RJ|VJ|RE|BJ|AJ)\d{4,10}$/;
const PRODUCT_URL_RE = /^https:\/\/www\.dlsite\.com\/(?:maniax|books|girls|pro|soft)\/work\/=\/product_id\/[A-Z]{2}\d{4,10}\.html$/;
const SURFACES = new Set(['maniax', 'books', 'girls', 'pro', 'soft']);
const TIMEOUT_MS = Number(process.env.ICEDAY_DLSITE_TIMEOUT_MS) || 15000;
const MAX_QUERIES = 3;
const MAX_RESULTS = 8;
const MAX_BLOCKS = 40;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const KANA_RE = /[\u3040-\u30ff\u31f0-\u31ff]/;

function getFetch() {
  try {
    if (process.versions.electron) {
      const { net } = require('electron');
      if (net && typeof net.fetch === 'function') return net.fetch.bind(net);
    }
  } catch (_) { /* 非 Electron */ }
  return typeof global.fetch === 'function' ? global.fetch : null;
}

function decodeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const cp = parseInt(h, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, d) => {
      const cp = Number(d);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

function stripTags(s) {
  return decodeHtml(String(s == null ? '' : s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** 仅保留字母与数字（NFKC + 小写），用于标题/社团比对。 */
function normTitle(s) {
  return String(s == null ? '' : s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function bigrams(s) {
  const a = Array.from(s);
  const set = new Set();
  for (let i = 0; i < a.length - 1; i++) set.add(a[i] + a[i + 1]);
  return set;
}

function dice(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return (2 * inter) / (A.size + B.size);
}

/**
 * 搜索词候选：title → ehTitleJpn（去掉 [社团 (作者)] 与前缀噪声）→ 目录名解析结果 → altTitle。
 * 带假名的候选优先（更可能是日文原名），但不再丢弃纯汉字标题——纯汉字的日文作品名同样能搜到，
 * 之前强制要求假名会直接跳过正确标题。去重后最多取 MAX_QUERIES 条。
 */
function buildQueries(comic) {
  if (!comic) return [];
  const kanaCands = [];
  const otherCands = [];
  const seen = new Set();
  const add = raw => {
    let s = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
    s = s.replace(/[_\s-]+\d{4,9}$/, '').trim();
    if (s.length < 2) return;
    s = s.slice(0, 120);
    const key = normTitle(s);
    if (!key || seen.has(key)) return;
    seen.add(key);
    (KANA_RE.test(s) ? kanaCands : otherCands).push(s);
  };
  add(comic.title);
  if (comic.ehTitleJpn) add(japaneseTitleOf(comic.ehTitleJpn, { code: comic.code || '', fallbackTitle: '' }).title);
  if (comic.folderName) {
    const parsed = parseFolderName(comic.folderName, { authors: comic.authors || [], strict: true });
    add(parsed && parsed.title);
  }
  add(comic.altTitle);
  return kanaCands.concat(otherCands).slice(0, MAX_QUERIES);
}

/** DLsite 搜索路由不接受 %20 空格（直接返回 403），空格必须编码成 + 再拼进路径。 */
function encodeQuery(query) {
  return encodeURIComponent(String(query || '')).replace(/%20/g, '+');
}

function fallbackSearchUrl(query) {
  return SEARCH_BASE + encodeQuery(query) + '/';
}

function ajaxSearchUrl(query) {
  return AJAX_SEARCH_BASE + encodeQuery(query) + '/';
}

function productUrlOf(workno, surface) {
  const no = String(workno || '').trim().toUpperCase();
  if (!WORKNO_RE.test(no)) return '';
  const prefix = no.slice(0, 2);
  const s = SURFACES.has(String(surface || '')) ? String(surface) : (prefix === 'BJ' ? 'books' : 'maniax');
  return `https://www.dlsite.com/${s}/work/=/product_id/${no}.html`;
}

/** 取带某个 class 的最近元素块：返回开标签、标签名与内部 HTML（零依赖，足够覆盖 DLsite 商品卡）。 */
function findClassChunk(html, cls, span = 1200) {
  const s = String(html || '');
  const re = new RegExp('<([a-z][a-z0-9]*)\\b[^>]*\\bclass\\s*=\\s*["\'][^"\']*\\b' + cls + '\\b[^"\']*["\'][^>]*>', 'i');
  const m = re.exec(s);
  if (!m) return null;
  const tag = m[1].toLowerCase();
  const openEnd = m.index + m[0].length;
  const rest = s.slice(openEnd, openEnd + span);
  const cm = new RegExp('</' + tag + '\\s*>', 'i').exec(rest);
  const inner = cm ? rest.slice(0, cm.index) : rest;
  return { tag, open: m[0], openStart: m.index, inner };
}

/** 读开标签里的属性值（支持双引号/单引号/无引号），并解码实体。 */
function attrOf(tagHtml, name) {
  const re = new RegExp('\\b' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i');
  const m = re.exec(String(tagHtml || ''));
  if (!m) return '';
  return decodeHtml(m[1] != null ? m[1] : (m[2] != null ? m[2] : (m[3] || ''))).trim();
}

const WORK_TYPE_LABELS = {
  SOU: 'ボイス', MNG: '漫画', GMB: 'ゲーム', ICG: 'イラスト', NRE: 'ノベル',
  MOV: '動画', MUS: '音楽', TOL: 'ツール', ETC: 'その他'
};

function extractTitle(chunk) {
  const wn = findClassChunk(chunk, 'work_name', 700);
  if (wn) {
    let t = attrOf(wn.open, 'title');
    if (!t) {
      const am = /<a\b[^>]*>/i.exec(wn.inner);
      if (am) t = attrOf(am[0], 'title');
    }
    if (!t) t = stripTags(wn.inner);
    if (t) return t.replace(/\s+/g, ' ').trim();
  }
  // 兜底：商品链接锚点的 title 属性或可见文字（跳过只有缩略图、无文字的第一个锚点）
  const linkRe = /<a\b[^>]*href=["'][^"']*\/work\/=\/product_id\/[A-Za-z]{2}\d{4,10}\.html[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = linkRe.exec(chunk)) !== null) {
    const tagEnd = m[0].indexOf('>');
    const t = attrOf(m[0].slice(0, tagEnd + 1), 'title') || stripTags(m[1]);
    if (t) return t.replace(/\s+/g, ' ').trim();
  }
  return '';
}

function extractCircle(chunk) {
  const mk = findClassChunk(chunk, 'maker_name', 600);
  if (!mk) return '';
  let c = '';
  if (mk.tag === 'a') c = stripTags(mk.inner);
  else {
    const am = /<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(mk.inner);
    c = stripTags(am ? am[1] : mk.inner);
  }
  return c.replace(/\s+/g, ' ').trim();
}

function extractPrice(chunk) {
  const base = findClassChunk(chunk, 'work_price_base', 240);
  if (base) {
    const t = stripTags(base.inner).replace(/\s+/g, ' ').trim();
    if (t) return (/円|¥|￥|無料|FREE/i.test(t) ? t : t + '円').slice(0, 40);
  }
  const wp = findClassChunk(chunk, 'work_price', 500);
  if (wp) {
    const t = stripTags(wp.inner).replace(/\s+/g, ' ').trim();
    const pm = /(無料|\d[\d,]*\s*円)/.exec(t);
    if (pm) return pm[1].replace(/\s+/g, '').slice(0, 40);
    if (t) return t.slice(0, 40);
  }
  return '';
}

function extractType(chunk) {
  const wc = findClassChunk(chunk, 'work_category', 300);
  if (wc) {
    const text = stripTags(wc.inner).replace(/\s+/g, ' ').trim();
    if (text && text.length <= 30) return text;
    const tm = /\btype_([A-Za-z0-9_]+)/.exec(wc.open);
    if (tm) {
      const code = tm[1].toUpperCase();
      return WORK_TYPE_LABELS[code] || code;
    }
  }
  // 旧结构 class="work_type" 的文本
  const wt = findClassChunk(chunk, 'work_type', 200);
  if (wt) {
    const t = stripTags(wt.inner).replace(/\s+/g, ' ').trim();
    if (t) return t.slice(0, 40);
  }
  return '';
}

function worknoIn(chunk) {
  const attrRe = /\bdata-(?:list_item_)?product[_-]?id\s*=\s*["']([A-Za-z]{2}\d{4,10})["']/i;
  const m = attrRe.exec(String(chunk || ''));
  if (m) return m[1].toUpperCase();
  const linkRe = /\/work\/=\/product_id\/([A-Za-z]{2}\d{4,10})\.html/i;
  const lm = linkRe.exec(String(chunk || ''));
  return lm ? lm[1].toUpperCase() : '';
}

/** 收集顶层 <li> / <tr> 块（按同名标签嵌套深度配对，避免卡片内部的嵌套列表截断）。 */
function collectTagBlocks(src, tag) {
  const token = new RegExp(`<${tag}\\b[^>]*>|</${tag}\\s*>`, 'gi');
  const out = [];
  let depth = 0;
  let start = -1;
  let m;
  while ((m = token.exec(src)) !== null) {
    const t = m[0];
    if (t[1] === '/') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start >= 0) {
          out.push(src.slice(start, m.index + t.length));
          start = -1;
        }
      }
    } else {
      if (depth === 0) start = m.index;
      depth++;
    }
  }
  if (depth > 0 && start >= 0) out.push(src.slice(start));
  return out;
}

/**
 * 解析 DLsite 搜索结果 HTML（零依赖），兼容三种真实/历史结构：
 * 1) 网格搜索片段：#search_result_img_box > li，内部 div[data-product_id]（当前 AJAX search_result 的真实结构）
 * 2) 表格搜索页：tr[data-list_item_product_id] / .work_1col_table.n_worklist
 * 3) 旧结构：li 自身带 data-product_id
 * 没有 li/tr 包裹的片段则按商品标记位置切片兜底。
 */
function parseSearchHtml(html) {
  const src = String(html || '');
  if (!src) return [];
  const blocks = [];
  const seenBlock = new Set();
  const addBlocks = list => {
    for (const chunk of list) {
      if (blocks.length >= MAX_BLOCKS) return;
      const workno = worknoIn(chunk);
      if (!workno || seenBlock.has(workno)) continue;
      seenBlock.add(workno);
      blocks.push({ workno, chunk });
    }
  };
  addBlocks(collectTagBlocks(src, 'li'));
  if (blocks.length < MAX_BLOCKS) addBlocks(collectTagBlocks(src, 'tr'));
  if (!blocks.length) {
    const markerRe = /\bdata-(?:list_item_)?product[_-]?id\s*=\s*["']([A-Za-z]{2}\d{4,10})["']|\/work\/=\/product_id\/([A-Za-z]{2}\d{4,10})\.html/gi;
    const marks = [];
    let mm;
    while ((mm = markerRe.exec(src)) !== null && marks.length < MAX_BLOCKS * 3) {
      const workno = String(mm[1] || mm[2] || '').toUpperCase();
      if (workno) marks.push({ workno, index: mm.index });
    }
    const firsts = [];
    const seen = new Set();
    for (const mk of marks) {
      if (seen.has(mk.workno)) continue;
      seen.add(mk.workno);
      firsts.push(mk);
    }
    for (let i = 0; i < firsts.length && blocks.length < MAX_BLOCKS; i++) {
      const cur = firsts[i];
      const end = i + 1 < firsts.length ? firsts[i + 1].index : Math.min(src.length, cur.index + 4000);
      const after = src.slice(cur.index, end);
      const chunk = extractTitle(after) ? after : src.slice(Math.max(0, cur.index - 1500), end);
      blocks.push({ workno: cur.workno, chunk });
    }
  }
  const out = [];
  for (const { workno, chunk } of blocks) {
    const title = extractTitle(chunk);
    if (!title) continue;
    const url = productUrlOf(workno, '');
    if (!url) continue;
    out.push({
      workno,
      url,
      title: title.slice(0, 200),
      circle: extractCircle(chunk).slice(0, 120),
      price: extractPrice(chunk),
      workType: extractType(chunk)
    });
  }
  return out;
}

/** 解析 AJAX 搜索接口的 JSON：返回 { html: search_result, count: page_info.count }；非 JSON 返回 null。 */
function parseAjaxPayload(text) {
  let data;
  try { data = JSON.parse(String(text || '')); } catch (_) { return null; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const raw = data.search_result;
  const html = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.join('') : '';
  let count = null;
  const pi = data.page_info;
  if (pi && typeof pi === 'object') {
    const n = Number(pi.count);
    if (Number.isFinite(n)) count = n;
  }
  if (count === null) {
    const n = Number(data.count);
    if (Number.isFinite(n)) count = n;
  }
  if (!html && count === null) return null;
  return { html, count };
}

function looksBlocked(html) {
  const head = String(html || '').slice(0, 5000);
  return /<title[^>]*>\s*(?:Just a moment|Attention Required|403 Forbidden|Access Denied)/i.test(head)
    || /cf-chl-|hcaptcha|captcha/i.test(head);
}

/* ---------------- 被污染 DNS 的直连通道 ----------------
 * 系统 DNS 会把 www.dlsite.com 解析成 Facebook 网段的污染地址（173.252.x / 157.240.x），
 * Electron net.fetch 直连时只表现为 net::ERR_CONNECTION_TIMED_OUT，与「搜不到」无关。
 * 这里先用 HTTPS（DoH）查真实 IP，再对该 IP 做 TLS 证书主机名校验（过滤污染 IP），
 * 通过后以原主机名（SNI + Host）直连该 IP 发请求；解析不到 IP 或直连失败时再回退 net.fetch
 * （有系统代理或系统 DNS 正常的环境走原路径）。 */
const DOH_ENDPOINTS = [
  'https://1.12.12.12/dns-query', // 腾讯 DNSPod（实测能返回 DLsite 真实 Cloudflare IP）
  'https://doh.pub/dns-query',
  'https://223.5.5.5/resolve',    // 阿里公共 DNS（部分网络返回污染 IP，靠 TLS 校验过滤）
  'https://dns.alidns.com/resolve'
];
const DOH_TIMEOUT_MS = 5000;
const IP_CACHE_MS = 5 * 60 * 1000;
const ipCache = new Map(); // host -> { ip, expiresAt }
let directGetHook = null; // 仅测试用：替换 DoH 直连实现

/** Node http/https GET：可用 ip 覆盖 DNS 解析结果（保留原 hostname 做 SNI 与证书校验）。 */
function rawGet(urlStr, headers, timeoutMs, ip) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (e) { return reject(new Error('无效地址')); }
    const isHttps = u.protocol === 'https:';
    const lib = isHttps ? https : require('http');
    const merged = Object.assign({
      'User-Agent': UA,
      'Accept-Language': 'ja,en;q=0.8',
      'Accept-Encoding': 'gzip, deflate, br'
    }, headers || {});
    const opts = {
      method: 'GET',
      hostname: u.hostname,
      port: u.port || (isHttps ? 443 : 80),
      path: u.pathname + u.search,
      headers: merged,
      timeout: timeoutMs,
      agent: false
    };
    if (ip) {
      const fam = ip.includes(':') ? 6 : 4;
      opts.lookup = (hostname, options, cb) => {
        if (typeof options === 'function') { cb = options; options = {}; }
        if (options && options.all) return cb(null, [{ address: ip, family: fam }]);
        cb(null, ip, fam);
      };
    }
    let req;
    try { req = lib.request(opts, res => {
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      let stream = res;
      if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      const chunks = [];
      let size = 0;
      stream.on('data', c => {
        size += c.length;
        if (size <= 6 * 1024 * 1024) chunks.push(c);
      });
      stream.on('end', () => resolve({
        status: res.statusCode || 0,
        location: String(res.headers.location || ''),
        text: Buffer.concat(chunks).toString('utf8'),
        url: urlStr
      }));
      stream.on('error', reject);
    }); } catch (e) { return reject(e); }
    req.on('timeout', () => { req.destroy(new Error('DLsite 搜索超时')); });
    req.on('error', reject);
    req.end();
  });
}

/** 请求 DoH JSON 接口，返回 A 记录 IP 列表（失败/非 JSON 返回空数组）。 */
async function dohIps(endpoint, host) {
  try {
    const url = endpoint + '?name=' + encodeURIComponent(host) + '&type=A';
    const r = await rawGet(url, { 'Accept': 'application/dns-json, application/json' }, DOH_TIMEOUT_MS, '');
    if (r.status !== 200) return [];
    const j = JSON.parse(r.text);
    const ans = Array.isArray(j && j.Answer) ? j.Answer : [];
    return ans.filter(a => a && a.type === 1 && typeof a.data === 'string' && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(a.data))
      .map(a => a.data);
  } catch (_) { return []; }
}

/** 对候选 IP 做 TLS 握手并按原主机名校验证书：污染 IP 会握手超时或证书不匹配，从而被过滤掉。 */
function verifyTlsIp(host, ip, timeoutMs = 4500) {
  return new Promise(resolve => {
    let done = false;
    let sock = null;
    const finish = v => {
      if (done) return;
      done = true;
      try { if (sock) sock.destroy(); } catch (_) {}
      resolve(v);
    };
    try {
      sock = tls.connect({
        host: ip, port: 443, servername: host, rejectUnauthorized: true, timeout: timeoutMs,
        checkServerIdentity: (srv, cert) => tls.checkServerIdentity(host, cert)
      }, () => finish(true));
      sock.on('timeout', () => finish(false));
      sock.on('error', () => finish(false));
    } catch (_) { finish(false); }
  });
}

/** 解析并验证某主机名的真实 IP：DoH 依序尝试（候选 IP 逐个 TLS 校验），最后退回系统 DNS 候选。 */
async function resolveHostIp(host) {
  const key = String(host || '').toLowerCase();
  if (!key) return '';
  const cached = ipCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.ip;
  const tried = new Set();
  const tryIp = async ip => {
    if (!ip || tried.has(ip)) return '';
    tried.add(ip);
    if (await verifyTlsIp(key, ip)) {
      ipCache.set(key, { ip, expiresAt: Date.now() + IP_CACHE_MS });
      return ip;
    }
    return '';
  };
  for (const ep of DOH_ENDPOINTS) {
    for (const ip of await dohIps(ep, key)) {
      const good = await tryIp(ip);
      if (good) return good;
    }
  }
  try {
    const r = await dns.promises.lookup(key, { family: 4 });
    const good = r && r.address ? await tryIp(r.address) : '';
    if (good) return good;
  } catch (_) { /* 解析失败交给 net.fetch 兜底 */ }
  return '';
}

/** 直连请求 DLsite：*.dlsite.com 先 DoH 解析真实 IP 再请求，跟随少量重定向；解析不到返回 null。 */
async function directGetText(url, headers, timeoutMs) {
  if (typeof directGetHook === 'function') return directGetHook(url, headers, timeoutMs);
  let cur = url;
  for (let hop = 0; hop < 4; hop++) {
    let u;
    try { u = new URL(cur); } catch (_) { return null; }
    const host = u.hostname.toLowerCase();
    if (!/(^|\.)dlsite\.com$/.test(host)) return null;
    const ip = await resolveHostIp(host);
    if (!ip) return null;
    const r = await rawGet(cur, headers, timeoutMs, ip);
    if (r.status >= 300 && r.status < 400 && r.location) {
      try { cur = new URL(r.location, cur).toString(); } catch (_) { return r; }
      continue;
    }
    return r;
  }
  return null;
}

async function fetchDlsiteText(fn, url, accept, extraHeaders) {
  const headers = Object.assign({
    'User-Agent': UA,
    'Accept': accept,
    'Accept-Language': 'ja,en;q=0.8'
  }, extraHeaders || {});
  // 1) 首选：DoH 解析真实 IP 后直连，绕开被污染的系统 DNS
  let directErr = null;
  try {
    const r = await directGetText(url, headers, TIMEOUT_MS);
    if (r) {
      if (r.status >= 200 && r.status < 300) return r.text;
      const err = new Error('DLsite 搜索返回 HTTP ' + r.status);
      // 404/5xx 是站点明确响应（如尾斜杠写法差异），交给 searchDlsite 处理即可，不再重复请求；
      // 只有 403/429/503 可能是 Cloudflare 对 Node 请求的挑战，值得用原网络栈再试一次。
      if (![403, 429, 503].includes(r.status)) throw err;
      directErr = err;
    }
  } catch (e) {
    // 站点已明确返回 HTTP（404/5xx 等）：不重复请求，直接交给 searchDlsite 处理
    if (e && /^DLsite 搜索返回 HTTP /.test(e.message || '')) throw e;
    const msg = (e && e.message) || '';
    directErr = (e && e.name === 'AbortError') || /超时/.test(msg) || e.code === 'ETIMEDOUT'
      ? new Error('DLsite 搜索超时') : e;
  }
  // 2) 兜底：原网络栈（有系统代理或系统 DNS 正常的环境）
  if (typeof fn !== 'function') {
    if (directErr) throw directErr;
    throw new Error('当前运行环境不支持网络请求');
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.min(TIMEOUT_MS, 8000));
  try {
    const res = await fn(url, { signal: ctrl.signal, redirect: 'follow', headers });
    if (!res || !res.ok) throw new Error('DLsite 搜索返回 HTTP ' + (res ? res.status : '无响应'));
    return await res.text();
  } catch (e) {
    if (directErr) throw directErr;
    if (e && e.name === 'AbortError') throw new Error('DLsite 搜索超时');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 先用 DLsite 搜索页实际使用的 AJAX 接口拿 JSON（search_result 为结果 HTML 片段，page_info.count 为总数）；
 * 整页 HTML 现在通常是 Vue 壳、不含商品卡，只在 AJAX 不可用或解析异常时回退整页兜底。
 */
async function searchDlsite(query) {
  const fn = getFetch(); // 允许为 null：DoH 直连不需要它，只有回退时才用
  const url = fallbackSearchUrl(query);
  const ajaxUrl = ajaxSearchUrl(query);
  // 末尾斜杠两种写法都试：与参考实现一致的 /keyword/<q> 优先备选，避免边缘路由差异导致整页壳解析为空。
  const ajaxVariants = [ajaxUrl, ajaxUrl.replace(/\/$/, '')];
  let blockedErr = null;
  for (const au of ajaxVariants) {
    try {
      const text = await fetchDlsiteText(fn, au, 'application/json, text/javascript, */*; q=0.01', {
        'X-Requested-With': 'XMLHttpRequest',
        'Referer': url
      });
      const payload = parseAjaxPayload(text);
      if (payload) {
        const items = payload.html ? parseSearchHtml(payload.html) : [];
        if (items.length || payload.count === 0) return { url, ajaxUrl: au, items, source: 'ajax' };
        break; // JSON 有效且 count>0 却解析不出商品卡：换整页兜底
      }
      if (looksBlocked(text)) {
        blockedErr = new Error('DLsite 返回了验证页或拒绝访问，请稍后重试');
        break;
      }
    } catch (e) {
      const msg = (e && e.message) || '';
      if (/验证页|拒绝访问/.test(msg)) { blockedErr = e; break; }
      // 只有 404 可能是末尾斜杠写法差异，换另一种写法再试；其它错误（5xx/超时/断网）直接走整页兜底
      if (!/HTTP 404/.test(msg)) break;
    }
  }
  if (blockedErr) throw blockedErr;
  const html = await fetchDlsiteText(fn, url, 'text/html,application/xhtml+xml', {
    'Referer': 'https://www.dlsite.com/maniax/'
  });
  if (looksBlocked(html)) throw new Error('DLsite 返回了验证页或拒绝访问，请稍后重试');
  return { url, ajaxUrl, items: parseSearchHtml(html), source: 'page' };
}

/** 标题相似度（主）+ 社团命中作者名（辅）；只用于候选排序，最终由用户人工确认。 */
function scoreCandidate(cand, comic, query) {
  const nq = normTitle(query);
  const nt = normTitle(cand && cand.title);
  let score = 0;
  if (nt && nq) {
    if (nt === nq) score += 100;
    else if (nt.startsWith(nq) || nq.startsWith(nt)) score += 65;
    else if (nt.includes(nq) || nq.includes(nt)) score += 50;
    else score += Math.round(dice(nt, nq) * 45);
  }
  const circle = normTitle(cand && cand.circle);
  if (circle && comic) {
    const authors = (comic.authors || []).map(normTitle).filter(Boolean);
    if (authors.some(a => a === circle || a.includes(circle) || circle.includes(a))) score += 25;
  }
  return score;
}

/**
 * 搜索并返回按相似度排序的候选：/search 与 autoLinkComic 共用同一份查询/合并/评分逻辑。
 * 不写任何作品数据；调用方决定展示给用户还是严格匹配后写入 comic.dlsiteUrl。
 */
async function searchComicCandidates(comic) {
  const queries = buildQueries(comic);
  const fallbackQuery = queries[0] || String(comic.title || '').replace(/[_\s-]+\d{4,9}$/, '').trim();
  const fallbackUrl = fallbackSearchUrl(fallbackQuery);
  if (!queries.length) {
    return { ok: false, error: '这部作品没有可搜索的标题', queries, fallbackUrl };
  }
  const collected = new Map();
  let usedQuery = queries[0];
  let bestOverall = -1;
  for (const q of queries) {
    const r = await searchDlsite(q);
    let bestScore = -1;
    for (const it of (r.items || [])) {
      const sc = scoreCandidate(it, comic, q);
      if (sc > bestScore) bestScore = sc;
      const prev = collected.get(it.workno);
      if (!prev || sc > prev.score) collected.set(it.workno, { ...it, score: sc });
    }
    if (bestScore > bestOverall) { bestOverall = bestScore; usedQuery = q; }
    // 找到一个可信的匹配就停止继续请求；全是无关结果则换下一个候选词再搜
    if (bestScore >= 40) break;
  }
  const candidates = [...collected.values()]
    .sort((x, y) => y.score - x.score || x.title.localeCompare(y.title, 'ja'))
    .slice(0, MAX_RESULTS);
  return {
    ok: true,
    query: usedQuery,
    queries,
    searchUrl: fallbackSearchUrl(usedQuery),
    fallbackUrl,
    candidates
  };
}

/** 从 DLsite 商品页 URL 提取商品号（仅认完整合法商品页地址）。 */
function worknoFromUrl(url) {
  const u = String(url || '').trim();
  if (!PRODUCT_URL_RE.test(u)) return '';
  const m = /\/product_id\/([A-Z]{2}\d{4,10})\.html$/.exec(u);
  return m ? m[1] : '';
}

/** 作品记录 → 前端沿用的链接条目（只从 comic.dlsiteUrl 派生，不额外存元数据）。 */
function linkEntryOf(comic) {
  if (!comic || comic.isBundle) return null;
  const url = String(comic.dlsiteUrl || '').trim();
  const workno = worknoFromUrl(url);
  if (!workno) return null;
  return {
    workno,
    url,
    title: String(comic.title || '').slice(0, 200),
    circle: Array.isArray(comic.authors) ? comic.authors.filter(Boolean).join(' / ').slice(0, 120) : '',
    price: '',
    workType: '',
    query: '',
    savedAt: ''
  };
}

/** 所有已保存链接：直接从作品记录派生（唯一真相 = library.json 里的 dlsiteUrl）。 */
function readLinks() {
  const out = {};
  for (const c of (Array.isArray(store.comics) ? store.comics : [])) {
    const entry = linkEntryOf(c);
    if (entry) out[c.id] = entry;
  }
  return out;
}

/**
 * 自动补链（JM / Ehentai 标签抓取成功后调用）：只接受「归一化标题完全一致（score >= 100）」
 * 且最高分唯一的候选；近似、低分、同分歧义都不写。只做判断不改数据，异常一律吞掉不抛。
 */
async function autoLinkComic(comic) {
  if (!comic || typeof comic !== 'object') return { ok: false, reason: 'no-comic' };
  if (comic.lost || comic.isBundle || comic.inDuplicates) return { ok: false, reason: 'not-eligible' };
  if (worknoFromUrl(comic.dlsiteUrl)) return { ok: false, reason: 'already-linked', url: comic.dlsiteUrl };
  let result;
  try {
    result = await searchComicCandidates(comic);
  } catch (e) {
    return { ok: false, reason: 'search-failed', error: (e && e.message) || 'DLsite 搜索失败', network: true };
  }
  if (!result || result.ok === false) {
    return { ok: false, reason: 'no-query', error: (result && result.error) || '这部作品没有可搜索的标题' };
  }
  const list = Array.isArray(result.candidates) ? result.candidates : [];
  const exact = list.filter(c => c && typeof c.score === 'number' && c.score >= 100);
  if (!exact.length) {
    const topScore = list.reduce((m, c) => Math.max(m, Number(c.score) || 0), 0);
    return { ok: false, reason: 'no-match', query: result.query, topScore };
  }
  const top = Math.max(...exact.map(c => c.score));
  const tied = exact.filter(c => c.score === top);
  if (tied.length !== 1) {
    return {
      ok: false,
      reason: 'ambiguous',
      query: result.query,
      candidates: tied.slice(0, 5).map(c => ({ workno: c.workno, title: c.title, circle: c.circle || '', score: c.score }))
    };
  }
  const best = tied[0];
  const url = String(best.url || '').trim();
  const workno = worknoFromUrl(url);
  if (!workno || workno !== String(best.workno || '').trim().toUpperCase()) {
    return { ok: false, reason: 'invalid-url', query: result.query };
  }
  return {
    ok: true,
    url,
    workno,
    title: String(best.title || '').slice(0, 200),
    circle: String(best.circle || '').slice(0, 120),
    score: best.score,
    query: result.query,
    queries: result.queries || []
  };
}

function respond(res, status, body) {
  sendJson(res, status, body);
  return true;
}

async function handle(req, res, u, body) {
  const p = u.pathname;
  if (!p.startsWith('/api/dlsite-link/')) return null;
  const method = String(req.method || 'GET').toUpperCase();
  const b = body && typeof body === 'object' ? body : {};
  try {
    if (p === '/api/dlsite-link/links' && method === 'GET') {
      return respond(res, 200, { ok: true, links: readLinks() });
    }

    if (p === '/api/dlsite-link/search' && method === 'POST') {
      const id = String(b.comicId || b.id || '').trim();
      const comic = id ? store.comic(id) : null;
      if (!comic) return respond(res, 404, { ok: false, error: '作品不存在' });
      const r = await searchComicCandidates(comic);
      if (!r || r.ok === false) {
        return respond(res, 200, { ok: false, error: (r && r.error) || '这部作品没有可搜索的标题', fallbackUrl: r && r.fallbackUrl });
      }
      return respond(res, 200, {
        ok: true,
        comicId: comic.id,
        query: r.query,
        queries: r.queries,
        searchUrl: r.searchUrl,
        fallbackUrl: r.fallbackUrl,
        candidates: r.candidates
      });
    }

    if (p === '/api/dlsite-link/save' && method === 'POST') {
      const id = String(b.comicId || '').trim();
      const comic = id ? store.comic(id) : null;
      if (!comic) return respond(res, 404, { ok: false, error: '作品不存在' });
      const workno = String(b.workno || '').trim().toUpperCase();
      if (!WORKNO_RE.test(workno)) return respond(res, 400, { ok: false, error: '商品号不合法' });
      const surface = String(b.surface || '').trim().toLowerCase();
      const url = productUrlOf(workno, SURFACES.has(surface) ? surface : '');
      if (!PRODUCT_URL_RE.test(url)) return respond(res, 400, { ok: false, error: '链接不合法' });
      // 唯一真相：写进作品记录的 dlsiteUrl，随 library.json 一起保存；不再维护 data/dlsite-links.json。
      comic.dlsiteUrl = url;
      store.save();
      return respond(res, 200, { ok: true, comicId: comic.id, link: linkEntryOf(comic) });
    }

    if (p === '/api/dlsite-link/remove' && method === 'POST') {
      const id = String(b.comicId || '').trim();
      if (!id) return respond(res, 400, { ok: false, error: '缺少作品 ID' });
      const comic = store.comic(id);
      if (!comic) return respond(res, 404, { ok: false, error: '作品不存在' });
      if (comic.dlsiteUrl) {
        delete comic.dlsiteUrl;
        store.save();
      }
      return respond(res, 200, { ok: true, comicId: id, removed: true });
    }

    return null;
  } catch (e) {
    return respond(res, 200, { ok: false, error: (e && e.message) || 'DLsite 搜索失败' });
  }
}

module.exports = () => ({
  handle,
  // 供 JM / Ehentai 抓取插件通过 plugin-manager.handler('dlsite-link') 调用；不直接改作品数据。
  autoLinkComic,
  searchComicCandidates,
  debug: {
    buildQueries,
    fallbackSearchUrl,
    ajaxSearchUrl,
    parseAjaxPayload,
    productUrlOf,
    parseSearchHtml,
    scoreCandidate,
    normTitle,
    readLinks,
    linkEntryOf,
    worknoFromUrl,
    searchComicCandidates,
    autoLinkComic,
    directGetText,
    resolveHostIp,
    verifyTlsIp,
    rawGet,
    dohIps,
    setDirectGetHook: fn => { directGetHook = typeof fn === 'function' ? fn : null; },
    clearIpCache: () => ipCache.clear()
  }
});
