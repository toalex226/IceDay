/* IceDay 后端路由 · comics.js
 * 作品列表、首页、个人中心数据、合集创建/编辑/解散与候选。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const { alignedRanges, matchQuery, queryTerms, publicComic, queryComics, sortComics } = require('../services/read-models');
const { bundleMembers, createBundle, dissolveBundle, editBundle, mergeByDrop, visibleComics } = require('../services/bundles-service');
const { sendJson } = require('../util');
const store = require('../store');
const { windowPerRow } = require('../services/backgrounds');

/* 精选作品：只保留仍可见的记录，旧 id 原样留在用户数据里不删，失联 / 停用 / 合集成员暂不展示。 */
const PROFILE_REVIEW_SHOW_MAX = 10; // 个人中心「我的书评」最多展示条数（用户可挑选展示哪些）
const PROFILE_FAV_SHOW_MAX = 12; // 个人中心「我的收藏」最多展示部数（用户可挑选展示哪些）
const PROFILE_AVATAR_HISTORY_MAX = 8; // 个人中心历史头像最多保留张数（不含当前头像）
const PROFILE_AVATAR_RE = /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const PROFILE_AVATAR_MAX_LEN = 600 * 1024;
const isProfileAvatar = v => typeof v === 'string' && v.length <= PROFILE_AVATAR_MAX_LEN && PROFILE_AVATAR_RE.test(v);
function featuredOf(user) {
  const ids = Array.isArray(user?.featured) ? user.featured.slice(0, 8) : [];
  const visible = new Set(visibleComics().map(c => c.id));
  const out = [];
  for (const id of ids) {
    const c = store.comic(id);
    if (!c || c.lost || !visible.has(c.id) || out.some(x => x.id === c.id)) continue;
    out.push(publicComic(c));
  }
  return out;
}

module.exports = async function handleComics(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();


  if (p === '/api/comics' && method === 'GET') {
    const list = queryComics(u.searchParams);
    const total = list.length;
    // 只取 id 列表（首页「换一批」的洗牌袋用）：不带 ids=1 的全量返回要把 3800+ 部作品的
    // 完整字段（标签/简介/作者…）序列化再让渲染进程 parse 成几万个对象，最后却只用 id；
    // 峰值内存与 V8 堆水位白白抬高，这里直接回未失联作品的 id。
    if (u.searchParams.get('ids') === '1') {
      return sendJson(res, 200, { total, ids: list.filter(c => !c.lost).map(c => c.id) });
    }
    // 搜索命中里有多少部属于「抓取失败库」：前端据此提示，避免用户以为这些记录丢了。
    const failedCount = list.filter(c => c.inFailed).length;
    const q = u.searchParams.get('q') || '';
    // 搜索词命中了已合并的同义别名时，回传给前端提示「已按同义标签…匹配」。
    const aliasHints = q ? store.matchAliasHints(q) : [];
    // 不传 page 时保持原来的全量返回；传 page 时按 limit 切片，页码自动钳制到有效范围
    const rawPage = u.searchParams.get('page');
    if (rawPage === null) return sendJson(res, 200, { total, failedCount, aliasHints, items: list.map(c => publicComic(c)) });
    const limit = Math.max(1, Math.min(500, Number(u.searchParams.get('limit')) || 100));
    const rawCols = u.searchParams.get('cols');
    const cols = rawCols === null ? 0 : Math.max(1, Math.min(limit, Number(rawCols) || 0));
    const ranges = cols ? alignedRanges(total, cols, limit) : null;
    const pages = ranges ? ranges.length : Math.max(1, Math.ceil(total / limit));
    const nPage = Number(rawPage);
    const page = Math.max(1, Math.min(Number.isFinite(nPage) ? Math.floor(nPage) || 1 : 1, pages));
    const [from, to] = ranges ? ranges[page - 1] : [(page - 1) * limit, page * limit];
    const pageItems = list.slice(from, to);
    // 缺缓存的封面由前端解码后回填（POST /api/thumb），后端不再排队生成。
    return sendJson(res, 200, {
      total, failedCount, aliasHints, page, pages, limit,
      items: pageItems.map(c => publicComic(c))
    });
  }

  if (p === '/api/home' && method === 'GET') {
    const all = visibleComics().filter(c => !c.lost);
    const take = windowPerRow();
    // 收藏（最近收藏作品）/ 随机推荐各一行；最近添加初始两行，前端「查看更多」每次加两行，
    // 由 recent/random 参数按行数要数据，避免一次把整个书库下发给首页。
    const want = (key, fallback) => {
      const raw = Number(u.searchParams.get(key));
      return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
    };
    const recentTake = Math.min(all.length, Math.max(take, want('recent', take * 2)));
    const randomTake = Math.min(all.length, Math.max(1, want('random', take)));
    const byAdded = sortComics(all, 'added'); // 最近添加与收藏共用一次排序，不再对同一库排两遍
    const newlyAdded = byAdded.slice(0, recentTake).map(c => publicComic(c));
    const favorites = byAdded.filter(c => c.favorite).slice(0, take).map(c => publicComic(c));
    const random = (() => {
      const pool = (u.searchParams.get('pool') || '').split(',').filter(Boolean);
      if (!pool.length) return sortComics(all, 'random').slice(0, randomTake).map(c => publicComic(c));
      const seen = new Set(), picked = [];
      for (const id of pool) {
        const c = store.comic(id);
        if (c && !c.lost && !seen.has(c.id)) { seen.add(c.id); picked.push(c); }
        if (picked.length >= randomTake) break;
      }
      // 缓存池比当前窗口的一行容量短（小窗口切大窗口：池里只有 4 个 id，一行要 8 部），
      // 用新随机作品补足满一行，已展示的那几部保持不动，切窗口不该把整批随机推荐换掉。
      if (picked.length < randomTake) {
        for (const c of sortComics(all, 'random')) {
          if (seen.has(c.id)) continue;
          seen.add(c.id); picked.push(c);
          if (picked.length >= randomTake) break;
        }
      }
      return picked.slice(0, randomTake).map(c => publicComic(c));
    })();
    // 首页封面（含合集前 5 张成员封面）缺缓存时同样由前端解码后回填，后端不再排队生成，
    // 主进程保持空闲，滚动加载不再被同步解码打断。
    return sendJson(res, 200, {
      recentTotal: all.length, // 「最近添加」还能再展开多少，前端据此决定是否显示「查看更多」
      newlyAdded, favorites, random
    });
  }

  /* 个人中心编辑资料：名字 / 头像 / 个性签名 / 精选作品 / 展示书评 / 展示收藏，其余用户数据不开放写入。
     头像由前端裁成 256px 正方形 JPEG 的 dataURL 后随库文件一起持久化，不依赖本地图片路径。
     avatarHistory 由后端维护（只记录用过的旧头像，不含当前头像），不接受客户端提交。 */
  if (p === '/api/profile' && method === 'POST') {
    const name = String(body.name ?? '').trim().slice(0, 40);
    const signature = String(body.signature ?? '').trim().slice(0, 120);
    const avatar = String(body.avatar ?? '').trim();
    if (!name) return sendJson(res, 400, { error: '名字不能为空' });
    if (avatar && avatar.length > PROFILE_AVATAR_MAX_LEN) return sendJson(res, 400, { error: '头像图片过大' });
    if (avatar && !PROFILE_AVATAR_RE.test(avatar))
      return sendJson(res, 400, { error: '头像格式无效' });
    const prev = store.data.user || {};
    /* 历史头像：筛掉新头像与本轮之外的脏数据，去重；旧头像换了才记入队首，选回历史头像则旧当前头像入队。 */
    const prevAvatar = isProfileAvatar(prev.avatar) ? prev.avatar : '';
    let avatarHistory = (Array.isArray(prev.avatarHistory) ? prev.avatarHistory : [])
      .filter(v => v !== avatar && isProfileAvatar(v));
    avatarHistory = [...new Set(avatarHistory)];
    if (prevAvatar && prevAvatar !== avatar) {
      avatarHistory = [prevAvatar, ...avatarHistory.filter(v => v !== prevAvatar)];
    }
    avatarHistory = avatarHistory.slice(0, PROFILE_AVATAR_HISTORY_MAX);
    let featured = Array.isArray(prev.featured) ? prev.featured.filter(x => typeof x === 'string').slice(0, 8) : [];
    if (Array.isArray(body.featured)) {
      const visible = new Set(visibleComics().map(c => c.id));
      const seen = new Set(); featured = [];
      for (const v of body.featured) {
        const id = String(v ?? '');
        if (!id || seen.has(id) || !visible.has(id) || !store.comic(id)) continue;
        seen.add(id); featured.push(id);
        if (featured.length >= 8) break;
      }
    }
    const next = { ...prev, name, avatar, signature, featured };
    if (avatarHistory.length) next.avatarHistory = avatarHistory;
    else delete next.avatarHistory;
    /* 我的书评展示选择：用户挑用的书评 id（最多 PROFILE_REVIEW_SHOW_MAX 条）。
       null / 空数组 = 恢复默认（展示最新 10 条），删掉字段；不传该字段 = 保持原设置不变。 */
    if (body.reviewShow === null || (Array.isArray(body.reviewShow) && !body.reviewShow.length)) {
      delete next.reviewShow;
    } else if (Array.isArray(body.reviewShow)) {
      const valid = new Set();
      for (const c of store.comics) for (const r of c.reviews || []) if (r && r.id) valid.add(String(r.id));
      const seen = new Set(), ids = [];
      for (const v of body.reviewShow) {
        const id = String(v ?? '');
        if (!id || seen.has(id) || !valid.has(id)) continue;
        seen.add(id); ids.push(id);
        if (ids.length >= PROFILE_REVIEW_SHOW_MAX) break;
      }
      if (ids.length) next.reviewShow = ids;
      else delete next.reviewShow;
    }
    /* 我的收藏展示选择：用户挑用的收藏作品 id（最多 PROFILE_FAV_SHOW_MAX 部，只接受当前可见且仍收藏的作品）。
       null / 空数组 = 恢复默认（展示最近收藏的 12 部），删掉字段；不传该字段 = 保持原设置不变。 */
    if (body.favShow === null || (Array.isArray(body.favShow) && !body.favShow.length)) {
      delete next.favShow;
    } else if (Array.isArray(body.favShow)) {
      const valid = new Set();
      for (const c of visibleComics()) if (!c.lost && c.favorite) valid.add(String(c.id));
      const seen = new Set(), ids = [];
      for (const v of body.favShow) {
        const id = String(v ?? '');
        if (!id || seen.has(id) || !valid.has(id)) continue;
        seen.add(id); ids.push(id);
        if (ids.length >= PROFILE_FAV_SHOW_MAX) break;
      }
      if (ids.length) next.favShow = ids;
      else delete next.favShow;
    }
    store.data.user = next;
    store.save();
    return sendJson(res, 200, { user: store.data.user, featured: featuredOf(store.data.user) });
  }

  /* 阅读统计上报：前端阅读器周期性上报「本次新增的阅读秒数 / 翻页数」，后端只做累加持久化。
     用增量而非总量，避免多标签页/重开覆盖；上限在 store.addReadStats 里统一约束。 */
  if (p === '/api/read-stats' && method === 'POST') {
    const rs = store.addReadStats(body.seconds, body.pages, body);
    return sendJson(res, 200, { ok: true, readStats: rs });
  }
  if (p === '/api/read-stats' && method === 'GET') {
    return sendJson(res, 200, { readStats: store.readStats });
  }

  if (p === '/api/profile' && method === 'GET') {
    const all = visibleComics().filter(c => !c.lost);
    const reviews = [];
    // 书评是用户数据，失联作品的也保留展示；但数字统计一律按可见作品计算。
    for (const c of store.comics) for (const r of c.reviews || []) reviews.push({ ...r, comic: publicComic(c) });
    reviews.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return sendJson(res, 200, {
      user: store.data.user,
      featured: featuredOf(store.data.user),
      favorites: sortComics(all.filter(c => c.favorite), 'added').map(c => publicComic(c)),
      reviews,
      stats: {
        comics: all.length,
        favorites: all.filter(c => c.favorite).length,
        reviews: reviews.length,
        readStats: store.readStats
      }
    });
  }

  /* 精选作品挑选器：只从书库可见作品里按关键词取一批，避免把整库下发到前端。
     sort=added 最近添加（默认）/ pages 页数最多；其余值一律按 added 处理。 */
  if (p === '/api/profile/candidates' && method === 'GET') {
    const q = String(u.searchParams.get('q') || '').trim().slice(0, 80);
    const sort = u.searchParams.get('sort') === 'pages' ? 'pages' : 'added';
    const limit = Math.max(1, Math.min(80, Number(u.searchParams.get('limit')) || 60));
    const terms = q ? queryTerms(q) : null;
    const items = sortComics(visibleComics().filter(c => !c.lost && matchQuery(c, q, terms)), sort)
      .slice(0, limit).map(c => publicComic(c));
    return sendJson(res, 200, { items });
  }

  /* ---------- 合集：创建 / 编辑 / 解散 / 成员 / 候选 ---------- */
  if (p === '/api/bundles' && method === 'POST') {
    try {
      // 手动制作合集：锚定到所选作品中最靠前那部的位置（不传 anchorId 时自动选）。
      const { bundle: b, released } = createBundle({ ...body, anchorId: body.anchorId || 'auto' });
      return sendJson(res, 200, {
        bundle: publicComic(b, true),
        message: `已把 ${b.bundleIds.length} 部作品整合成合集` + (released ? `，其中 ${released} 部已移出抓取失败库` : '')
      });
    } catch (e) { return sendJson(res, 400, { error: e.message }); }
  }
  if (p === '/api/bundles/edit' && method === 'POST') {
    const b = store.comic(String(body.id || ''));
    if (!b || !b.isBundle) return sendJson(res, 404, { error: '合集不存在' });
    try {
      const { bundle: edited, released } = editBundle(b, body);
      return sendJson(res, 200, {
        bundle: publicComic(edited, true),
        message: '合集已更新' + (released ? `，其中 ${released} 部已移出抓取失败库` : '')
      });
    } catch (e) { return sendJson(res, 400, { error: e.message }); }
  }
  if (p === '/api/bundles/dissolve' && method === 'POST') {
    const b = store.comic(String(body.id || ''));
    if (!b || !b.isBundle) return sendJson(res, 404, { error: '合集不存在' });
    const n = dissolveBundle(b);
    return sendJson(res, 200, { removed: n, title: b.title, message: `已解散合集，${n} 部作品已回到书库` });
  }
  /* 长按卡片拖到另一张卡片/合集上松手：一次请求完成合并（普通↔普通/普通→合集/合集→普通/合集→合集）。 */
  if (p === '/api/bundles/merge' && method === 'POST') {
    try {
      const { bundle: merged, message } = mergeByDrop(body.sourceId, body.targetId);
      return sendJson(res, 200, { bundle: publicComic(merged, true), message });
    } catch (e) { return sendJson(res, 400, { error: e.message }); }
  }
  const bundleMembersRoute = p.match(/^\/api\/bundles\/([^/]+)\/members$/);
  if (bundleMembersRoute && method === 'GET') {
    const b = store.comic(decodeURIComponent(bundleMembersRoute[1]));
    if (!b || !b.isBundle) return sendJson(res, 404, { error: '合集不存在' });
    return sendJson(res, 200, {
      total: (b.bundleIds || []).length,
      items: bundleMembers(b).map((m, i) => ({ ...publicComic(m), order: i + 1 }))
    });
  }
  if (p === '/api/bundles/candidates' && method === 'GET') {
    // 制作/编辑合集时的候选：排除失联、合集本身、已在其他合集的作品、以及当前作品本体（self）；支持标题/禁漫号搜索。
    // source=favorite 只列收藏夹里的作品，其余排除规则与书库来源完全一致；缺省/非法值按 library 处理。
    const q = (u.searchParams.get('q') || '').trim().toLowerCase();
    const source = u.searchParams.get('source') === 'favorite' ? 'favorite' : 'library';
    const exceptId = u.searchParams.get('except') || '';
    const selfId = u.searchParams.get('self') || '';
    const limit = Math.max(1, Math.min(200, Number(u.searchParams.get('limit')) || 80));
    // 检视库里的重复件不该进合集：它同时带 inDuplicates，加入后会既在检视库又在合集，状态错乱。
    // 抓取失败件则允许选：合集代表整部作品、标签从成员并集继承，加入时会自动移出失败库。
    let list = store.comics.filter(c => !c.lost && !c.inDuplicates && !c.isBundle && c.id !== selfId && (!(c.inBundleId) || c.inBundleId === exceptId));
    if (source === 'favorite') list = list.filter(c => c.favorite);
    if (q) list = list.filter(c => matchQuery(c, q));
    list = sortComics(list, 'added').slice(0, limit);
    return sendJson(res, 200, { total: list.length, source, items: list.map(c => publicComic(c)) });
  }
  return false;
};
