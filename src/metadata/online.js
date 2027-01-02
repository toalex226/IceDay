'use strict';
/** 在线元数据抓取总编排：多源并行合并、登录测试、熔断控制与作品 enrich 写回。 */
const { uniq } = require('../util');
const { isCanceled, cancelError } = require('../cancel');
const { renameComicFolderForFetched } = require('../comic-rename');
const { netState, sleep, siteError, browserLogin, baseCandidates } = require('./http');
const { parseMetadataHtml } = require('./parse');
const { applyMetadata } = require('./apply');
const { jmWorker, jmWorkerKey, stopJmWorker, ensureJmWorker, startJmcomicFallback } = require('./jm-worker');
const { browserDetailFor, tryOneBase } = require('./try-base');

/* ---------------- 抓取结果的字段完整度 ---------------- */
/** 直连是静态 HTML 字段可能不全；等兜底补字段上限与「够全」标准（有作者且≥5 标签）。 */
const RICH_WAIT_MS = 9000;
function isRichMeta(m) {
  if (!m) return false;
  return (m.authors || []).length > 0 && (m.tags || []).length >= 5;
}
/** 抓到真标签：标签列表非空，且至少有一个不是作者/原作名（只抓到作者占位的页面算不完整）。 */
function hasRealTags(m) {
  const tags = (m && m.tags) || [], others = new Set([...((m && m.authors) || []), ...((m && m.works) || [])].map(x => String(x).trim().toLowerCase()).filter(Boolean));
  return tags.some(t => !others.has(String(t).trim().toLowerCase()));
}
/** 把两份结果合并：数组字段取并集（直连优先保序），标量字段谁有值用谁。 */
function mergeMeta(a, b) {
  const out = Object.assign({}, a);
  for (const k of ['tags', 'authors', 'characters', 'works']) {
    const av = Array.isArray(a && a[k]) ? a[k] : [];
    const bv = Array.isArray(b && b[k]) ? b[k] : [];
    out[k] = uniq([...av, ...bv]);
  }
  for (const k of ['title', 'description', 'publishDate', 'uploader', 'albumTitle']) {
    if (!out[k] && b && b[k]) out[k] = b[k];
  }
  // 分集归属只认「确认是分集」的那份结果：普通合集页不能把分集标记冲掉。
  if (b && b.isChapter) {
    out.isChapter = true;
    if (b.albumId) out.albumId = b.albumId;
    if (b.chapterSort !== undefined && b.chapterSort !== '') out.chapterSort = b.chapterSort;
    if (b.albumTitle) out.albumTitle = b.albumTitle;
    if (b.chapterMarker && !out.chapterMarker) out.chapterMarker = b.chapterMarker;
    if (b.chapterBaseTitle && !out.chapterBaseTitle) out.chapterBaseTitle = b.chapterBaseTitle;
    if (!out.title && b.title) out.title = b.title;
  }
  if (!out.albumId && b && b.albumId) out.albumId = b.albumId;
  if (!out.chapterSort && b && b.chapterSort) out.chapterSort = b.chapterSort;
  if (b && b.loggedIn) out.loggedIn = true;
  return out;
}

/**
 * 用设置里的账号确认登录态（设置页「测试登录」按钮、批量抓取开跑前的预检）。
 * options.reuse=true：worker 已经登录成功就直接复用，不为了「测一次」把登录态扔掉重建。
 * 返回 { ok, loginError?, user? }；没有 Python / jmcomic 时给出可读原因。
 */
/** 登录测试的总上界：浏览器通道 ≈15 秒、Python 通道首次启动可能 60 秒，
 *  两条串起来会让人以为界面卡死，所以对外统一封顶。 */
const LOGIN_TEST_MS = 40000;

async function testJmLogin(settings, options = {}) {
  let timer = null;
  const guard = new Promise(resolve => {
    timer = setTimeout(() => resolve({
      ok: false,
      code: 'timeout',
      loginError: `检查登录态超过 ${Math.round(LOGIN_TEST_MS / 1000)} 秒还没结果：站点没响应，或正常浏览器停在验证页。`
        + '先在正常浏览器里过一次验证再点「测试登录」；不填账号、只在浏览器里登录也能用。'
    }), LOGIN_TEST_MS);
    if (timer.unref) timer.unref();
  });
  try {
    return await Promise.race([testJmLoginInner(settings, options), guard]);
  } finally {
    clearTimeout(timer);
  }
}

async function testJmLoginInner(settings, options = {}) {
  // 1) 先看浏览器扩展：用户在自己正常 Chrome 里登录过禁漫，扩展只回报布尔结论，
  //    抓取时由扩展在正常浏览器里打开页面并回传 HTML —— 不需要 Python/jmcomic。
  const br = await browserLogin(settings, { force: !options.reuse });
  if (br && br.loggedIn) {
    return {
      ok: true, loggedIn: true, via: 'browser', user: br.user || '',
      note: br.note || '正常浏览器已登录禁漫，抓取会经扩展复用该登录态'
    };
  }

  const key = jmWorkerKey(settings);
  if (!key) {
    return {
      ok: false, loginError: '未填写禁漫账号或密码；也可以在设置里按说明安装浏览器扩展，在正常 Chrome 登录禁漫',
      code: 'no_account',
      browserNote: (br && br.error) || ''
    };
  }
  if (options.reuse && jmWorker.ready && jmWorker.child && !jmWorker.child.killed && jmWorker.key === key) {
    return jmWorker.ready.then(v => (v && v.ok)
      ? { ok: true, loggedIn: !!v.loggedIn, user: v.user || '', via: 'jmcomic' }
      : loginFail(v, br));
  }
  // 用户主动点「测试登录」：清掉上次的失败结论，真的重试一次（改了密码也走这条）。
  jmWorker.blocked = null;
  stopJmWorker('重新测试登录');
  const v = await ensureJmWorker(settings);
  return (v && v.ok)
    ? { ok: true, loggedIn: !!v.loggedIn, user: v.user || '', via: 'jmcomic' }
    : loginFail(v, br);
}

/** 区分「Python 环境里没有 jmcomic」和「账号密码不对」：前者不是登录失败，不该让用户去改密码。 */
function loginFail(v, br) {
  const msg = (v && (v.error || v.loginError)) || '登录失败';
  const noJm = /jmcomic 不可用|没有可用的 Python|没装 jmcomic|No module named/i.test(msg);
  return {
    ok: false,
    code: noJm ? 'no_jmcomic' : 'bad_login',
    loginError: noJm
      ? `本机 Python 里没有可用的 jmcomic（${msg}），账号密码没法由 Python 校验。`
        + '抓取仍可走「浏览器扩展」：在设置里按说明安装扩展并在正常 Chrome 登录禁漫，再点一次测试即可确认。'
      : msg,
    // 浏览器通道为什么没算作已登录：让用户看到真实原因（扩展未连 / 未登录 / 停在验证页）。
    browserNote: (br && br.error) || ''
  };
}

/**
 * 根据禁漫号抓取详情页元数据。默认失败返回 null（添加书库时不影响导入）；
 * strict=true 时抛出可展示的错误，供详情页手动抓取与批量抓取使用。
 * 多个站点地址依次尝试；站点级失败带 siteFailure 标记，供批量抓取熔断整批。
 */
async function fetchOnline(code, settings = {}, options = {}) {
  const prevHook = netState.blockedHook;
  netState.blockedHook = typeof options.onBlocked === 'function' ? options.onBlocked : null;
  try { return await fetchOnlineImpl(code, settings, options); }
  finally { netState.blockedHook = prevHook; }
}

async function fetchOnlineImpl(code, settings = {}, options = {}) {
  const cancelToken = options.cancelToken || '';
  if (isCanceled(cancelToken)) throw cancelError();
  if (!options.force && !settings.onlineMetadata) return null;
  netState.browserEnabled = settings.browserFetch !== false;
  const raw = String(code || '').trim();
  if (!raw) {
    if (options.strict) throw new Error('缺少禁漫号');
    return null;
  }
  const errors = [];
  let siteFailure = false;
  // 本次抓取开始前扩展取回页面的时间点：只有本次确实经扩展取回过页面，才把扩展登录态算进结果。
  const browserMarkAt0 = netState.browserFetchMark.at;
  const withBrowserAuth = m => {
    if (m && !m.loggedIn && netState.browserFetchMark.loggedIn && netState.browserFetchMark.at > browserMarkAt0) m.loggedIn = true;
    return m;
  };
  // 直连缺作者或没有有效标签（只有标题/作者占位）时，借已登录的浏览器扩展再取一次详情页并合并。
  const supplement = async m => {
    if (!m || !netState.browserEnabled || ((m.authors || []).length && hasRealTags(m))) return m;
    const bm = await browserDetailFor(raw, settings);
    return bm ? mergeMeta(m, bm) : m;
  };
  // 单部抓取：一上来就并行启动 jmcomic 兜底（站点 403 时 requestHtml 还会试正常浏览器扩展，
  // 最长等 25 秒）。批量抓取不提前发请求：直连能成功的不浪费站点 API，仍按「直连失败后再兜底」走。
  let jmTask = options.batch ? null : startJmcomicFallback(raw, settings, cancelToken);
  const ensureJm = () => (jmTask || (jmTask = startJmcomicFallback(raw, settings, cancelToken)));
  const directP = (async () => {
    for (const base of baseCandidates(settings)) {
      try {
        const meta = await tryOneBase(raw, base, settings, cancelToken);
        if (meta && (meta.title || meta.tags.length)) {
          netState.lastGoodBase = base;
          return meta;
        }
        errors.push(base + '：未解析到作品信息（页面结构可能已改版）');
        siteFailure = true;
        ensureJm();
      } catch (e) {
        errors.push(base + '：' + (e.message || '请求失败'));
        // 只有真正的站点级故障才熔断整批：作品不存在（soft）与「页面打开了但没内容可提」（partial）都不算。
        if (!e.soft && !e.partial) siteFailure = true;
        ensureJm();
      }
    }
    return null;
  })();
  // 哪条通道先拿到作品信息就用哪条：直连卡在验证页时，兜底不必等它 25 秒。
  let meta = null;
  if (jmTask) {
    const jmReady = jmTask.promise.then(v => (v && (v.title || (v.tags || []).length)) ? { jm: v } : new Promise(() => {}));
    // 登录只是可选增强，不是抓取前提：jmcomic 登录失败不该让整部作品抓不到。
    // 直连 / 浏览器扩展（匿名或已登录 Cookie）继续跑，拿到什么就用什么；登录失败只记进
    // lastBrowserError 供提示，不再中断这一部。jmTask 内部已缓存失败结论，不会每部重试。
    const winner = await Promise.race([directP.then(m => ({ meta: m })), jmReady]);
    if (isCanceled(cancelToken)) throw cancelError();
    if (winner.jm) return winner.jm;
    meta = winner.meta;
    // 直连是匿名的：可能缺作者/人物/原作或整块标签，缺任一项都用已登录扩展再取一次并合并。
    if (meta && (!(meta.authors || []).length || !hasRealTags(meta))) meta = await supplement(meta);
    // 直连拿到的是静态 HTML：站点按登录态/渲染顺序给出的字段可能不全（典型是少了作者、
    // 人物或一部分标签）。这时如果兜底还能补，就再等它一小会儿把缺的字段并进来，
    // 别让「先返回的那份」把更完整的 API 结果挡掉。
    if (meta && !isRichMeta(meta) && jmTask) {
      const jm = await Promise.race([jmTask.promise, sleep(RICH_WAIT_MS).then(() => null)]);
      if (jm && (jm.title || (jm.tags || []).length)) return withBrowserAuth(mergeMeta(meta, jm));
    }
  } else {
    meta = await directP;
    if (isCanceled(cancelToken)) throw cancelError();
    // 批量抓取不走 jm 并行，同样补一次：缺作者或缺有效标签时用已登录的浏览器扩展取详情页。
    if (meta && (!(meta.authors || []).length || !hasRealTags(meta))) meta = await supplement(meta);
  }
  if (isCanceled(cancelToken)) { if (jmTask) jmTask.cancel(); throw cancelError(); }
  if (meta) { if (jmTask) jmTask.cancel(); return withBrowserAuth(meta); }
  // 直连全部失败（域名失效 / 被墙 / 改版）时，用本地 jmcomic 兜底；成功即返回，避免误报「不存在」。
  const jm = jmTask ? await jmTask.promise : null;
  if (jm && (jm.title || (jm.tags || []).length)) return jm;
  if (options.strict) {
    const jmErr = (jmTask && jmTask.getError && jmTask.getError()) || '';
    // 登录失败是账号问题，跟站点/域名无关：优先原样告诉用户，别让他去换站点地址。
    // 但浏览器扩展里的登录态是好的时候，不能因为 Python 账号问题把整批拦下来。
    const browserOk = !!(netState.browserLoginCache.value && netState.browserLoginCache.value.loggedIn);
    if (/登录失败/.test(jmErr) && !browserOk) {
      const err = new Error(jmErr
        + '。请到「设置 → 禁漫账号」检查账号密码，或按「设置 → 自动抓取设置」的说明装好扩展并在正常浏览器（Chrome / Firefox）登录禁漫后再抓');
      err.siteFailure = false;
      throw err;
    }
    const blocked = /403|Cloudflare|验证|Just a moment|被拦截/i.test(errors.join(' '));
    const err = new Error(errors.join('；')
      + (blocked ? '。直连被站点反爬拦截（HTTP 403 / 验证页），本地 jmcomic 兜底也没拿到数据，请检查网络或代理' : '')
      + (siteFailure && !blocked ? '。可在设置里更换站点地址，或粘贴页面 HTML 提取' : '')
      + '。');
    // 区分「站点整体不可达」与「单个禁漫号搜不到」，供批量抓取决定是否中止整批。
    err.siteFailure = siteFailure;
    throw err;
  }
  return null;
}

async function enrich(comic, options = {}) {
  if (options.html) {
    applyMetadata(comic, parseMetadataHtml(options.html, comic.code), 'html');
    return comic;
  }
  const settings = options.settings || {};
  let pm = null;
  try { pm = require('../plugin-manager'); } catch (_) { /* 独立脚本/单测环境无插件管理器 */ }
  const jmOn = options.jmEnabled !== undefined
    ? !!options.jmEnabled
    : (!pm || typeof pm.isEnabled !== 'function' ? true : pm.isEnabled('JMComic-Tag-Skill'));
  if (jmOn) {
    const remote = await fetchOnline(comic.code, settings, { onBlocked: options.onBlocked, cancelToken: options.cancelToken, batch: true });
    // 禁漫抓取成功即返回，绝不触发 Ehentai 回退；成功后按统一规则把本地目录改成「作品名_禁漫号」。
    if (remote) {
      const wasManual = comic.metaSource === 'manual';
      applyMetadata(comic, remote, 'online');
      try {
        const rename = renameComicFolderForFetched(comic, remote);
        if (rename && rename.name && !wasManual) comic.title = rename.name;
      } catch (e) { console.error('抓取后重命名文件夹失败（元数据已保留）', comic.id, e && e.message); }
      return comic;
    }
  }
  // 只有显式开启在线抓取时，才走插件注册的回退（如 Ehentai-Tag）；受同一熔断开关约束。
  if (settings.onlineMetadata && pm && typeof pm.runEnrichFallbacks === 'function') {
    await pm.runEnrichFallbacks(comic, {
      settings,
      onBlocked: options.onBlocked,
      deferSave: !!options.deferSave,
      cancelToken: options.cancelToken,
      source: 'enrich'
    });
  }
  return comic;
}

module.exports = { isRichMeta, mergeMeta, testJmLogin, fetchOnline, enrich };
