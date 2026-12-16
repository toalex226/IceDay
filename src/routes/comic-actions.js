/* IceDay 后端路由 · comic-actions.js
 * 单部作品的元数据与阅读动作：评分、书评、收藏、喜欢、标签、进度、访问、封面、刷新、习惯、重抓元数据。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';

const {
  HABIT_IDS,
  bundleMembers,
  collectPages,
  displayTitleOf,
  idFrom,
  nowISO,
  publicComic,
  renameComicFolderToTitle,
  sendJson,
  snapshotBundleMeta,
  store,
  uniq
} = require('../api-shared');

module.exports = async function handleComicActions(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();


  const action = p.match(/^\/api\/comics\/([^/]+)\/(rate|review|favorite|like|meta|bundleMeta|progress|visit|cover|refresh|shelfTag|habit)$/);
  if (action && method === 'POST') {
    const c = store.comic(decodeURIComponent(action[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const what = action[2];
    let renamedFolder = false; // 磁盘文件夹是否真的换了名字（编辑改名）
    // 阅读进度：翻页时高频触发。只改内存 + 节流写盘，且跳过 collectPages（不扫描几百页目录），
    // 避免每翻一页就同步写 3.1MB 并遍历磁盘——这是书库大时阅读卡顿的主因。
    if (what === 'bundleMeta') {
      // 合集标签是成员并集，所以任何修改都要落到每一部分册上：
      // add = 没有的补上；remove = 有的都删掉；rename = 旧值换新值，没有旧值的也补上新值。
      if (!c.isBundle) return sendJson(res, 400, { error: '只有合集支持此操作' });
      const field = String(body.field || 'tags').trim();
      if (!['tags', 'authors', 'characters', 'works'].includes(field)) return sendJson(res, 400, { error: '字段类型无效' });
      const members = bundleMembers(c);
      if (!members.length) return sendJson(res, 400, { error: '合集里没有可修改的作品' });
      const clean = x => String(x ?? '').trim();
      const key = x => clean(x).toLowerCase();
      const op = String(body.op || '');
      const label = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' }[field];
      const touch = (m, arr) => {
        m[field] = uniq(arr.map(clean).filter(Boolean).filter(x => !store.isIgnoredTag(field, x)));
      };
      const unexclude = (m, name) => {
        if (!m.excludedMeta?.[field]) return;
        m.excludedMeta[field] = m.excludedMeta[field].filter(x => key(x) !== key(name));
        if (!m.excludedMeta[field].length) delete m.excludedMeta[field];
      };
      const exclude = (m, name) => {
        m.excludedMeta = m.excludedMeta || {};
        m.excludedMeta[field] = uniq([...(m.excludedMeta[field] || []), clean(name)]);
      };
      let changed = 0;
      if (op === 'add') {
        const v = clean(body.value);
        if (!v) return sendJson(res, 400, { error: label + '不能为空' });
        if (v.length > 60) return sendJson(res, 400, { error: label + '过长（最多 60 字）' });
        if (store.isIgnoredTag(field, v)) return sendJson(res, 400, { error: `「${v}」已设为无效标签，不能添加` });
        for (const m of members) {
          const arr = Array.isArray(m[field]) ? m[field] : [];
          if (arr.some(x => key(x) === key(v))) continue;
          touch(m, [...arr, v]); unexclude(m, v); store.upsertComic(m); changed++;
        }
      } else if (op === 'remove') {
        const v = clean(body.value);
        if (!v) return sendJson(res, 400, { error: label + '不能为空' });
        for (const m of members) {
          const arr = Array.isArray(m[field]) ? m[field] : [];
          if (!arr.some(x => key(x) === key(v))) continue;
          touch(m, arr.filter(x => key(x) !== key(v))); exclude(m, v); store.upsertComic(m); changed++;
        }
      } else if (op === 'rename') {
        const from = clean(body.from), to = clean(body.to);
        if (!from || !to) return sendJson(res, 400, { error: '原名称和新名称都不能为空' });
        if (to.length > 60) return sendJson(res, 400, { error: label + '过长（最多 60 字）' });
        if (store.isIgnoredTag(field, to)) return sendJson(res, 400, { error: `「${to}」已设为无效标签，不能改名成它` });
        if (key(from) === key(to)) return sendJson(res, 400, { error: '新旧名称相同，无需修改' });
        for (const m of members) {
          const arr = Array.isArray(m[field]) ? m[field] : [];
          const out = [], seen = new Set();
          for (const x of arr) {
            const k = key(x);
            const v = k === key(from) || k === key(to) ? to : clean(x);
            if (!v || seen.has(v.toLowerCase())) continue;
            seen.add(v.toLowerCase()); out.push(v);
          }
          if (!seen.has(key(to))) out.push(to); // 没有旧值的分册也补上新值
          touch(m, out); unexclude(m, to); store.upsertComic(m); changed++;
        }
      } else if (op === 'set') {
        // 详情编辑模式的整字段保存：合集标签是成员并集，把用户填的完整清单写进每一部分册。
        // 不再存在的旧值登记排除（抓取不写回），新填的值解除排除；无效标签直接忽略。
        if (!Array.isArray(body.values)) return sendJson(res, 400, { error: 'values 必须是数组' });
        const seen = new Set(), next = [];
        for (const raw of body.values) {
          const v = clean(raw);
          if (!v || seen.has(key(v))) continue;
          if (v.length > 60) return sendJson(res, 400, { error: label + '过长（最多 60 字）' });
          if (store.isIgnoredTag(field, v)) continue;
          seen.add(key(v)); next.push(v);
        }
        for (const m of members) {
          const old = Array.isArray(m[field]) ? m[field] : [];
          if (old.length === next.length && old.every((x, i) => key(x) === key(next[i]))) continue;
          for (const x of old) if (!seen.has(key(x))) exclude(m, x);
          for (const x of next) unexclude(m, x);
          touch(m, next); store.upsertComic(m); changed++;
        }
      } else return sendJson(res, 400, { error: '未知操作' });
      snapshotBundleMeta(c);
      store.upsertComic(c);
      return sendJson(res, 200, { ok: true, members: members.length, changed, comic: publicComic(c, true) });
    }
    if (what === 'cover') {
      // 封面方向（旋转 + 左右镜像）与编辑模式调整的宽度都按作品记住，所有展示封面处统一套用。
      const r = Number(body.rotate);
      c.coverRotate = [0, 90, 180, 270].includes(r) ? r : (c.coverRotate || 0);
      if ('mirror' in body) c.coverMirror = !!body.mirror;
      if ('width' in body) {
        const w = Number(body.width);
        if (body.width === null || !Number.isFinite(w) || w <= 0) delete c.coverW;
        else c.coverW = Math.round(Math.max(160, Math.min(1200, w)));
      }
      c.coverUpdatedAt = nowISO();
      store.save();
      return sendJson(res, 200, { ok: true, rotate: c.coverRotate, mirror: !!c.coverMirror, width: c.coverW || 0 });
    }
    if (what === 'visit') {
      // 打开作品详情即记入阅读历史：只更新 lastRead，不动 progress（保留原有阅读页码）。
      // 合集成员本身不进历史（历史页已过滤 inBundleId），记了也白记，跳过。
      if (!c.inBundleId) { c.lastRead = nowISO(); store.saveSoon(); }
      return sendJson(res, 200, { ok: true, lastRead: c.lastRead || null });
    }
    if (what === 'progress') {
      if (body.clear === true) {
        // 详情页「清空进度」：连上次阅读时间一起清掉，回到从未读过的状态。
        c.progress = 0;
        c.lastRead = null;
      } else {
        c.progress = Math.max(0, Number(body.page) || 0);
        c.lastRead = nowISO();
      }
      store.saveSoon();
      return sendJson(res, 200, { ok: true, progress: c.progress });
    }
    if (what === 'rate') {
      c.rating = Math.max(0, Math.min(5, Number(body.score) || 0));
    } else if (what === 'review') {
      const text = String(body.text || '').trim();
      if (!text) return sendJson(res, 400, { error: '书评不能为空' });
      c.reviews = c.reviews || [];
      // 本地单机书库：书评只需要一条。已有就更新第一条并记 updatedAt，不再堆积多条。
      // 旧数据里可能已有多条，只动第一条，其余原样保留，绝不擅自删除用户数据。
      const existing = c.reviews[0];
      if (existing) {
        existing.text = text;
        existing.updatedAt = nowISO();
      } else {
        // 前端已去掉星级：新书评不再继承旧评分，score 缺省为 0。
        c.reviews.unshift({ id: idFrom(nowISO() + Math.random()), text, score: Math.max(0, Math.min(5, Number(body.score) || 0)), createdAt: nowISO() });
      }
      if (body.score) c.rating = Math.max(0, Math.min(5, Number(body.score)));
    } else if (what === 'favorite') {
      const on = body.value === undefined ? !c.favorite : !!body.value;
      if (on && c.lost) return sendJson(res, 400, { error: '失联作品无法收藏' });
      c.favorite = on;
      if (on) {
        const want = String(body.collectionId || c.collectionId || 'default');
        c.collectionId = store.collection(want) ? want : 'default';
      } else delete c.collectionId;
    } else if (what === 'like') {
      c.liked = body.value === undefined ? !c.liked : !!body.value;
    } else if (what === 'meta') {
      // 用户手工删除的标签/作者/人物/作品要记住：之后自动抓取不再把这些值写回来。
      // 登记的是「删掉的差集」，用户重新手工加回的项会从排除清单里移除。
      if (Array.isArray(body.excludedMeta) || body.excludedMeta === null) c.excludedMeta = {};
      for (const k of ['tags', 'authors', 'characters', 'works']) {
        if (!Array.isArray(body[k])) continue;
        const raw = uniq(body[k].map(String));
        // 无效标签在任何写入口都不能重新出现；被拦下的值继续留在排除表里。
        const droppedIgnored = raw.filter(x => store.isIgnoredTag(k, x));
        const next = raw.filter(x => !store.isIgnoredTag(k, x));
        const before = c[k] || [];
        if (body.excludedMeta !== null) {
          const ex = new Set([...(c.excludedMeta?.[k] || []), ...before.filter(x => !next.includes(x))]);
          // 手工加回来的项解除排除，否则下次抓取仍会被挡住。
          for (const x of next) ex.delete(x);
          for (const x of droppedIgnored) ex.add(x);
          if (ex.size) { c.excludedMeta = c.excludedMeta || {}; c.excludedMeta[k] = [...ex]; }
          else if (c.excludedMeta) delete c.excludedMeta[k];
        } else if (droppedIgnored.length) {
          const ex = new Set([...(c.excludedMeta?.[k] || []), ...droppedIgnored]);
          c.excludedMeta = c.excludedMeta || {};
          c.excludedMeta[k] = [...ex];
        }
        c[k] = next;
      }
      for (const k of ['code', 'description', 'uploader']) if (k in body) c[k] = String(body[k] || '');
      if ('title' in body) {
        const t = String(body.title || '').trim();
        // 详情编辑模式带 renameFolder：作品名必填，并同步重命名磁盘文件夹（ID 不变）。
        // 其他调用方仍走原来的「只改元数据」语义，不受影响。
        if (body.renameFolder && !t) return sendJson(res, 400, { error: '作品名不能为空' });
        c.title = t || c.title;
        if (body.renameFolder && t && !c.isBundle) {
          renamedFolder = renameComicFolderToTitle(c, t);
          // 显示只用作品名；「作品名_禁漫号」只作为磁盘文件夹名。
          if (renamedFolder) c.title = displayTitleOf(t, c.code) || t;
        }
      }
      if (c.excludedMeta && !Object.keys(c.excludedMeta).length) delete c.excludedMeta;
      c.metaSource = 'manual'; c.metaUpdatedAt = nowISO();
    } else if (what === 'refresh') {
      const { pages, chapters } = collectPages(c.path);
      if (pages.length) { c.cover = pages[0]; c.pageCount = pages.length; c.chapters = chapters; }
    } else if (what === 'habit') {
      const id = String(body.habitId || '').trim();
      if (id && !HABIT_IDS.has(id)) return sendJson(res, 400, { error: '未知的阅读习惯' });
      if (id) c.habitId = id; else delete c.habitId;
    } else if (what === 'shelfTag') {
      c.shelfTags = c.shelfTags || [];
      const t = String(body.tag || '').trim();
      if (!t) return sendJson(res, 400, { error: '标签不能为空' });
      c.shelfTags = body.remove ? c.shelfTags.filter(x => x !== t) : uniq([...c.shelfTags, t]);
    }
    store.upsertComic(c);
    const out = publicComic(c, true);
    if (renamedFolder) out.renamedFolder = true;
    return sendJson(res, 200, out);
  }

  const delReview = p.match(/^\/api\/comics\/([^/]+)\/review\/([^/]+)$/);
  if (delReview && method === 'DELETE') {
    const c = store.comic(decodeURIComponent(delReview[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    c.reviews = (c.reviews || []).filter(r => r.id !== delReview[2]);
    // 评分依附于已发表的书评：删掉最后一条书评就把分数清零，
    // 否则作品会顶着旧分数继续出现在首页「推荐高分作品」里。
    c.rating = c.reviews.length ? Math.max(0, ...c.reviews.map(r => Number(r.score) || 0)) : 0;
    store.upsertComic(c);
    return sendJson(res, 200, publicComic(c, true));
  }
  return false;
};
