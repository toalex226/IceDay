'use strict';
/** 单站点域名探测流程：扩展通道详情页、直连/扩展协同抓取与单话页回退。 */
const { isCanceled, cancelError } = require('../cancel');
const { netState, softError, siteError, isAlbumMissingPage, getBridge, browserHtml, browserLogin, browserHasLogin, requestHtml, warmup, baseCandidates } = require('./http');
const { albumIdOf, photoIdOf } = require('./html-util');
const { parse18ComicHtml, parseMetadataHtml } = require('./parse');
const { parseChapterList, probeChapterPhoto, chapterMetaFromAlbumPage } = require('./chapters');

async function browserDetailFor(raw, settings) {
  const bridge = getBridge();
  if (!bridge) return null;
  const st = bridge.status();
  if (!st.online || !st.loggedIn) return null;
  const br = await browserLogin(settings);
  if (!br || !br.loggedIn) return null;
  const id = (String(raw).trim().match(/^(?:JM)?(\d+)$/i) || [])[1];
  if (!id) return null;
  const base = String(netState.lastGoodBase || baseCandidates(settings)[0] || '').replace(/\/+$/, '');
  if (!base) return null;
  try {
    const r = await bridge.requestHtml(base + '/album/' + id, { waitMs: 20000 });
    const html = r && r.html;
    if (!html) return null;
    const m = parse18ComicHtml(html, raw);
    if (m && m.loggedIn === undefined && st.loggedIn) m.loggedIn = true;
    return (m && (m.title || (m.tags || []).length)) ? m : null;
  } catch (_) { return null; }
}

/** 轻量判断扩展回报的登录态（不开窗口、不加载页面），给抓取前的门控用。 */
async function tryOneBase(raw, base, settings, cancelToken = '') {
  await warmup(base);
  if (isCanceled(cancelToken)) throw cancelError();
  const idMatch = raw.match(/^(?:JM)?(\d+)$/i);
  const wantId = idMatch ? idMatch[1] : '';
  if (wantId) {
    try {
      let html = await requestHtml(base + '/album/' + wantId, base, cancelToken);
      // 匿名直连常被导到 album_missing：登录后才可见的作品也会这样，不能就此判「不存在」。
      // 已登录的浏览器扩展先取一次 /album/<id>；分集号（/photo/<id>）打不开合集页时再走章节探测。
      let chapterChecked = false;
      if (isAlbumMissingPage(html)) {
        // 匿名直连常被导到 album_missing：登录后才可见的旧作很常见。
        // 已登录的浏览器扩展先取一次 /album/<id>：单本旧作一次往返就拿到登录态整页，
        // 不再先花一趟扩展去探测无用的 /photo；只有页面确实指向别处（分集/改号）才做分集探测。
        let browserPage = '';
        const browserLoggedIn = netState.browserEnabled && await browserHasLogin();
        if (browserLoggedIn) browserPage = await browserHtml(base + '/album/' + wantId);
        if (browserPage && !isAlbumMissingPage(browserPage)) {
          const bCanon = albumIdOf(browserPage);
          const bPhoto = photoIdOf(browserPage);
          if (!bPhoto && (!bCanon || String(bCanon) === String(wantId))) {
            html = browserPage; // 浏览器回的就是这一部的详情页
          } else {
            // 浏览器回的是章节页 / 导去了别的合集号：先按分集确认，别把分集写成单本或合集
            const ch = await probeChapterPhoto(wantId, base, browserPage);
            if (ch && ch.isChapter) return ch;
            if (ch && ch.unavailable) {
              const err = softError(`站点上打不开禁漫号 ${wantId} 的章节页（可能需要登录），未填写作品名`);
              err.chapterUnavailable = true;
              throw err;
            }
            chapterChecked = true;
            html = browserPage; // 确实不是分集：保留站点重新指向的页面，交给后面的改号解析
          }
        } else {
          // 分集号在合集页上常常就是 album_missing：先确认它是不是章节页
          const ch = await probeChapterPhoto(wantId, base, '');
          if (ch && ch.isChapter) return ch;
          if (!browserLoggedIn && netState.browserEnabled) {
            browserPage = await browserHtml(base + '/album/' + wantId);
          }
          if (browserPage && !isAlbumMissingPage(browserPage)) html = browserPage;
          else throw softError(`站点上搜不到禁漫号 ${wantId}（站点返回作品不存在提示页），未填写作品名`);
        }
      }
      // 站点把分集号导到了所属合集（canonical 不等于请求号）：先请求章节页确认。
      // 确认是分集就保留原号，不能按「站点改号」写成合集号；
      // 章节页打不开（可能需登录）时不能贸然改成合集号，抛业务错误让登录通道/jmcomic 兜底裁决。
      const canonId = albumIdOf(html);
      if (canonId && String(canonId) !== String(wantId) && !chapterChecked) {
        const ch = await probeChapterPhoto(wantId, base, html);
        if (ch && ch.isChapter) return ch;
        if (ch && ch.unavailable) {
          const err = softError(`站点上打不开禁漫号 ${wantId} 的章节页（可能需要登录），合集页被导向 #${canonId}，未填写作品名`);
          err.chapterUnavailable = true; // 不再用搜索兜底把原因盖掉，交给登录通道/jmcomic 裁决
          throw err;
        }
      }
      // 合集首话：站点上合集号就是第 1 话的章节号（1439022 既是合集也是第 1 话），
      // 合集页 canonical 与请求号相等，但章节列表有多话且包含本号。
      // 不识别成分集的话第 1 话会被当成合集本体，和后续分话的名称/归属对不上。
      if (wantId && canonId === String(wantId)) {
        const chs = parseChapterList(html);
        if (chs.length >= 2 && chs.some(c => c.id === wantId)) {
          let ch = null;
          try { ch = await probeChapterPhoto(wantId, base, html); } catch (_) { ch = null; }
          if (ch && ch.isChapter) return ch;
          // 章节页打不开（直连被拦/验证页）：用合集页 + 章节列表拼出分集信息，不退回成合集本体。
          const built = chapterMetaFromAlbumPage(html, wantId, raw, chs);
          if (built) return built;
        }
      }
      // 站点把分集号导向了合集页（canonical ≠ 请求号）：/photo/<id> 探测失败时也不能当成「改号」。
      // 章节列表含本号 → 明确是分集，保留原号并用合集页章节表取标题；多章合集却不含本号 → 拒绝覆盖。
      if (canonId && String(canonId) !== String(wantId)) {
        const chs = parseChapterList(html);
        if (chs.some(c => String(c.id) === String(wantId))) {
          const built = chapterMetaFromAlbumPage(html, wantId, raw, chs);
          if (built) return built;
          throw softError(`站点把禁漫号 ${wantId} 导向合集 #${canonId}，但无法从合集页提取分集信息，未填写作品名`);
        }
        if (chs.length >= 2) {
          throw softError(`站点把禁漫号 ${wantId} 导向多章合集 #${canonId}，但章节列表里没有这个号，未填写作品名（避免把合集号当成改号覆盖）`);
        }
      }
      // parse18ComicHtml 内部会校验「这页到底是不是作品详情页」：
      // 200 但只是镜像首页（换域名/路由失效）时会抛站点级错误，不再落到下面判成「搜不到」。
      const meta = parse18ComicHtml(html, raw);
      if (meta.title || meta.tags.length) {
        // 站点把旧编号跳到新编号（1167470 → 1167288）：记下来，并把记录里的编号更新成站点当前编号。
        if (wantId && meta.albumId && String(meta.albumId) !== String(wantId)) {
          meta.redirectedFrom = wantId;
          meta.code = meta.albumId;
        }
        return meta;
      }
      // 页面确实是作品页（有封面/标题结构），但标题和标签都提不出来：
      // 这不是「站点上没有这部」，别再用「搜不到」误导用户。
      if (meta.albumId) {
        const err = new Error(`作品页已打开（编号 ${meta.albumId}），但页面里没有标题和标签可提取；可能这部作品没填标签，或站点页面改版`);
        err.partial = true; // 算这一部失败，但不停整批、也不当站点故障
        throw err;
      }
    } catch (e) {
      // 分集页打不开：原因已经明确（可能需登录），别再用搜索兜底把错误信息盖成站点级故障。
      if (e.chapterUnavailable) throw e;
      // 404 / 业务错误：记下原因，再用站内搜索按禁漫号精确兜底；其余（站点级）换下一个地址。
      if (e.soft || e.status === 404) { /* 继续搜索兜底 */ }
      else throw e;
    }
  }
  const tpl = String(settings.metadataSearchPath || '/search/photos?search_query={code}');
  const searchUrl = base + (tpl.includes('{code}')
    ? tpl.replace(/\{code\}/g, encodeURIComponent(raw))
    : tpl + encodeURIComponent(raw));
  let searchHtml = await requestHtml(searchUrl, base, cancelToken);
  // 搜索页被导到 album_missing 时先登录复核：匿名看不到、登录能搜到的作品很常见，
  // 直接判「不存在」会把这些作品全标进失败库（用户明明在浏览器扩展里搜得到）。
  if (isAlbumMissingPage(searchHtml)) {
    const viaBrowser = await browserHtml(searchUrl);
    if (viaBrowser && !isAlbumMissingPage(viaBrowser)) searchHtml = viaBrowser;
    else throw softError(wantId
      ? `站点上搜不到禁漫号 ${wantId}（搜索页也提示作品不存在），未填写作品名`
      : '未找到对应作品，请检查禁漫号或站点地址');
  }
  // 结果链接有相对（/album/1）和绝对（https://域名/album/1）两种写法，都要认。
  const links = [...searchHtml.matchAll(/href=["'](?:https?:\/\/[^"']*?)?\/album\/(\d+)/gi)].map(m => m[1]);
  // 一整页搜索结果里一个作品链接都没有：说明拿到的根本不是搜索页（换域名 / 改版 / 反爬页）。
  if (!links.length) {
    throw siteError(`站点地址 ${base} 的搜索页没有返回任何作品链接（镜像域名可能已更换或页面改版），请更新站点地址`, 502);
  }
  // 只有搜索结果里的禁漫号与目标完全一致才认；绝不拿「第一条结果」顶替，那正是失联作品被乱填名字的根源。
  let hit = wantId ? (links.includes(wantId) ? wantId : '') : (links[0] || '');
  if (!hit && wantId && netState.browserEnabled) {
    // 匿名搜索结果里没有这个号：登录态可能才有（部分作品仅登录可见）。用浏览器扩展复核一次。
    const viaBrowser = await browserHtml(searchUrl);
    const bLinks = viaBrowser ? [...viaBrowser.matchAll(/href=["'](?:https?:\/\/[^"']*?)?\/album\/(\d+)/gi)].map(m => m[1]) : [];
    if (bLinks.includes(wantId)) { hit = wantId; searchHtml = viaBrowser; }
  }
  if (!hit) {
    throw softError(wantId
      ? `站点上搜不到禁漫号 ${wantId}（站点地址或搜索路径可能已变更），未填写作品名`
      : '未找到对应作品，请检查禁漫号或站点地址');
  }
  const html = await requestHtml(base + '/album/' + hit, base, cancelToken);
  return parse18ComicHtml(html, wantId || raw);
}

/**
 * 本地 jmcomic 兜底抓取：HTTP 直连的站点域名失效时，改用本地安装的 jmcomic（自动更新 API 域名、走系统代理）。
 * 返回与 tryOneBase 相同的 remote 结构；失败返回 null。纯 Node 无 Python/jmcomic 时静默跳过。
 */

module.exports = { browserDetailFor, tryOneBase };
