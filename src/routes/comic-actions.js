/* IceDay 后端路由 · comic-actions.js
 * 单部作品的元数据与阅读动作：评分、书评、收藏、喜欢、标签、进度、访问、封面、刷新、习惯、重抓元数据。
 * 由 src/api.js 按顺序调度；业务代码从原 handle() 原样迁出，统一从 api-shared 取共享能力。
 */
'use strict';
const { HABIT_IDS } = require('../habits');
const { bundleCoverSources, publicComic } = require('../services/read-models');
const { bundleMembers, bundleReadingProgress, snapshotBundleMeta } = require('../services/bundles-service');
const { collectPages } = require('../scanner');
const { displayTitleOf } = require('../display-title');
const fs = require('fs');
const { idFrom, isImage, nowISO, sendJson, uniq } = require('../util');
const { isAllowed } = require('../media-roots');
const path = require('path');
const { refreshBundleCover } = require('../bundle-cover');
const { renameComicFolderToTitle } = require('../comic-rename');
const store = require('../store');
const tagBackup = require('../tag-backup');
const { thumbPath } = require('../thumbs');
module.exports = async function handleComicActions(req, res, u, body, rawBgUpload) {
  const p = u.pathname;
  const method = req.method.toUpperCase();

  const action = p.match(/^\/api\/comics\/([^/]+)\/(review|favorite|like|meta|bundleMeta|progress|visit|cover|refresh|shelfTag|habit)$/);
  if (action && method === 'POST') {
    const c = store.comic(decodeURIComponent(action[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    const what = action[2];
    let renamedFolder = false; // 磁盘文件夹是否真的换了名字（编辑改名）
    let ignoredDropped = []; // 手工保存时被无效标签库拦下的值（回传前端提示）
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
      // 规范化身份：别名解析到规范写法 + 忽略大小写/括号/空白差异（NTR 与 ntr 视为同一标签）。
      const canonical = x => store.resolveAlias(field, clean(x));
      const key = x => store.canonicalKey(field, x);
      const op = String(body.op || '');
      const label = { tags: '分类标签', authors: '作者', characters: '登场人物', works: '原作' }[field];
      if (['remove', 'rename', 'set'].includes(String(body.op || ''))) tagBackup.backupBeforeTagDelete({ action: 'bundle-tag', detail: `${c.title || ''} · ${label}` });
      const touch = (m, arr) => {
        m[field] = store.canonicalizeList(field, arr.map(canonical).filter(x => x && !store.isIgnoredTag(field, x)));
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
        const raw = clean(body.value);
        const v = canonical(raw);
        if (!v) return sendJson(res, 400, { error: label + '不能为空' });
        if (v.length > 60) return sendJson(res, 400, { error: label + '过长（最多 60 字）' });
        if (store.isIgnoredTag(field, v)) {
          const hit = store.findIgnoredTag(field, v);
          return sendJson(res, 400, { error: `「${raw}」已设为无效标签${hit && hit.name !== raw ? `（命中无效标签库中的「${hit.name}」）` : ''}，不能添加` });
        }
        for (const m of members) {
          const arr = Array.isArray(m[field]) ? m[field] : [];
          if (arr.some(x => key(x) === key(v))) continue;
          touch(m, [...arr, v]); unexclude(m, v); store.upsertComic(m); changed++;
        }
      } else if (op === 'remove') {
        const v = canonical(body.value);
        if (!v) return sendJson(res, 400, { error: label + '不能为空' });
        for (const m of members) {
          const arr = Array.isArray(m[field]) ? m[field] : [];
          if (!arr.some(x => key(x) === key(v))) continue;
          touch(m, arr.filter(x => key(x) !== key(v))); exclude(m, v); store.upsertComic(m); changed++;
        }
      } else if (op === 'rename') {
        const from = canonical(body.from), to = canonical(body.to);
        if (!from || !to) return sendJson(res, 400, { error: '原名称和新名称都不能为空' });
        if (to.length > 60) return sendJson(res, 400, { error: label + '过长（最多 60 字）' });
        if (store.isIgnoredTag(field, to)) {
          const hit = store.findIgnoredTag(field, to);
          return sendJson(res, 400, { error: `「${to}」已设为无效标签${hit && hit.name !== to ? `（命中无效标签库中的「${hit.name}」）` : ''}，不能改名成它` });
        }
        if (key(from) === key(to)) return sendJson(res, 400, { error: '新旧名称相同，无需修改' });
        for (const m of members) {
          const arr = Array.isArray(m[field]) ? m[field] : [];
          const out = [], seen = new Set();
          for (const x of arr) {
            const k = key(x);
            const v = k === key(from) || k === key(to) ? to : canonical(x);
            if (!v || seen.has(key(v))) continue;
            seen.add(key(v)); out.push(v);
          }
          if (!seen.has(key(to))) out.push(to); // 没有旧值的分册也补上新值
          touch(m, out); unexclude(m, to); store.upsertComic(m); changed++;
        }
        // 记录别名，后续抓取带回旧写法时自动转成新名字（不全局改写其他作品）。
        if (key(from) !== key(to)) store.rememberTagAlias(field, from, to);
      } else if (op === 'set') {
        // 详情编辑模式的整字段保存：合集标签是成员并集，把用户填的完整清单写进每一部分册。
        // 不再存在的旧值登记排除（抓取不写回），新填的值解除排除；无效标签直接忽略。
        if (!Array.isArray(body.values)) return sendJson(res, 400, { error: 'values 必须是数组' });
        const seen = new Set(), next = [];
        for (const raw of body.values) {
          const v = canonical(raw);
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
      // 阅读器右键「设为作品封面 / 设为合集封面」：仍走同一个封面接口（不另开入口）。
      if ('page' in body) {
        // 合集：从分册阅读页把这一页固定为合集封面（堆叠首图）；分册自身封面不动。
        // coverPinnedBy 记录来源分册，之后成员改封面/扫描/编辑合集时都不会把固定封面覆盖回第一话。
        if (c.isBundle) {
          if (c.lost) return sendJson(res, 400, { error: '失联作品无法更换封面' });
          const memberId = String(body.memberId || '').trim();
          if (!memberId) return sendJson(res, 400, { error: '合集封面需要指定来源分册' });
          if (!Array.isArray(c.bundleIds) || !c.bundleIds.includes(memberId)) {
            return sendJson(res, 400, { error: '该分册不属于这个合集' });
          }
          const m = store.comic(memberId);
          if (!m || m.isBundle) return sendJson(res, 400, { error: '来源分册不存在' });
          if (m.lost) return sendJson(res, 400, { error: '失联作品无法更换封面' });
          const page = Number(body.page);
          if (!Number.isInteger(page) || page < 0) return sendJson(res, 400, { error: '页码无效' });
          const { pages } = collectPages(m.path);
          if (!pages.length) return sendJson(res, 400, { error: '作品目录里没有找到图片，无法设置封面' });
          if (page >= pages.length) return sendJson(res, 400, { error: `页码超出范围（共 ${pages.length} 页）` });
          const file = pages[page];
          if (!file || !isImage(file) || !isAllowed(file) || !fs.existsSync(file)) {
            return sendJson(res, 400, { error: '这一页的图片文件不存在或不可用' });
          }
          const same = c.coverPinnedBy === memberId && !!c.cover && path.resolve(c.cover) === path.resolve(file);
          if (same) return sendJson(res, 200, { ok: true, unchanged: true, comic: publicComic(c) });
          c.cover = file;
          c.coverPinnedBy = memberId;
          // 旧的旋转/镜像/宽度是相对旧封面调的，换新页后一律回到默认。
          c.coverRotate = 0;
          delete c.coverMirror;
          delete c.coverW;
          c.coverUpdatedAt = nowISO();
          try { const fp = thumbPath(c.id); if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (_) {}
          store.upsertComic(c);
          return sendJson(res, 200, { ok: true, page, comic: publicComic(c) });
        }
        if (c.lost) return sendJson(res, 400, { error: '失联作品无法更换封面' });
        const page = Number(body.page);
        if (!Number.isInteger(page) || page < 0) return sendJson(res, 400, { error: '页码无效' });
        const { pages } = collectPages(c.path);
        if (!pages.length) return sendJson(res, 400, { error: '作品目录里没有找到图片，无法设置封面' });
        if (page >= pages.length) return sendJson(res, 400, { error: `页码超出范围（共 ${pages.length} 页）` });
        const file = pages[page];
        if (!file || !isImage(file) || !isAllowed(file) || !fs.existsSync(file)) {
          return sendJson(res, 400, { error: '这一页的图片文件不存在或不可用' });
        }
        const same = !!c.cover && path.resolve(c.cover) === path.resolve(file);
        if (same) return sendJson(res, 200, { ok: true, unchanged: true, comic: publicComic(c) });
        c.cover = file;
        // 旧的旋转/镜像/宽度是相对旧封面调的，换新页后一律回到默认，避免新封面带着旧方向。
        c.coverRotate = 0;
        delete c.coverMirror;
        delete c.coverW;
        c.coverUpdatedAt = nowISO();
        // 旧缩略图缓存必须作废，否则 /thumb 仍返回旧封面图。
        try { const fp = thumbPath(c.id); if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (_) {}
        // 分册属于合集且改的是合集封面来源（首话）时，合集封面跟着更新并作废合集缩略图。
        if (c.inBundleId) {
          const b = store.comic(c.inBundleId);
          if (b && refreshBundleCover(b)) {
            try { const bf = thumbPath(b.id); if (fs.existsSync(bf)) fs.unlinkSync(bf); } catch (_) {}
            b.coverUpdatedAt = nowISO();
            store.upsertComic(b);
          }
        }
        store.upsertComic(c);
        return sendJson(res, 200, { ok: true, page, comic: publicComic(c) });
      }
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
      const memberOfBundle = Boolean(c.inBundleId);
      if (!memberOfBundle) { c.lastRead = nowISO(); store.saveSoon(); }
      return sendJson(res, 200, { ok: true, lastRead: c.lastRead || null });
    }
    if (what === 'progress') {
      // 合集进度由各分册进度派生：清空合集进度 = 把全部分册的页进度与上次阅读时间归零。
      if (c.isBundle) {
        if (body.clear === true) {
          const members = bundleMembers(c);
          for (const m of members) { m.progress = 0; m.lastRead = null; }
          c.progress = 0; c.lastRead = null;
          store.saveSoon();
          return sendJson(res, 200, { ok: true, progress: 0, cleared: members.length });
        }
        return sendJson(res, 200, { ok: true, progress: 0 });
      }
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
    if (what === 'review') {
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
        // 书评满 10 条后展示名单固定：追加前先冻结当时最新 10 条（已有 10 条时新书评不入选）；
        // 追加后若刚好满 10 条也立即冻结（把这 10 条连同新书评一起固定）。
        store.freezeReviewShowIfFull();
        c.reviews.unshift({ id: idFrom(nowISO() + Math.random()), text, createdAt: nowISO() });
        store.freezeReviewShowIfFull();
      }
    } else if (what === 'favorite') {
      const on = body.value === undefined ? !c.favorite : !!body.value;
      if (on && c.lost) return sendJson(res, 400, { error: '失联作品无法收藏' });
      c.favorite = on;
      if (on) {
        c.favoritedAt = nowISO();
        const want = String(body.collectionId || c.collectionId || 'default');
        c.collectionId = store.collection(want) ? want : 'default';
      } else { delete c.collectionId; delete c.favoritedAt; }
    } else if (what === 'like') {
      c.liked = body.value === undefined ? !c.liked : !!body.value;
    } else if (what === 'meta') {
      if (tagBackup.metaDeletesTag(c, body)) tagBackup.backupBeforeTagDelete({ action: 'meta', detail: c.title || c.folderName || c.id });
      // 用户手工删除的标签/作者/人物/作品要记住：之后自动抓取不再把这些值写回来。
      // 登记的是「删掉的差集」，用户重新手工加回的项会从排除清单里移除。
      if (Array.isArray(body.excludedMeta) || body.excludedMeta === null) c.excludedMeta = {};
      for (const k of ['tags', 'authors', 'characters', 'works']) {
        if (!Array.isArray(body[k])) continue;
        // 写前先按别名/规范化 key 合并：输入「扶他」→「扶她」，「（松果）」与「松果」同键去重；
        // 无效标签在任何写入口都不能重新出现；被拦下的值继续留在排除表里。
        const raw = body[k].map(String).map(x => x.trim()).filter(Boolean);
        const mapped = raw.map(x => store.resolveAlias(k, x));
        const droppedIgnored = [], cleanList = [];
        for (const x of mapped) {
          if (store.isIgnoredTag(k, x)) droppedIgnored.push(x);
          else cleanList.push(x);
        }
        let next = store.canonicalizeList(k, cleanList);
        ignoredDropped.push(...droppedIgnored);
        const before = c[k] || [];
        const nextKeys = new Set(next.map(x => store.canonicalKey(k, x)));
        if (body.excludedMeta !== null) {
          const ex = new Set(c.excludedMeta?.[k] || []);
          // 旧值按规范化 key 比对：删掉「NTR」时，同键的「ntr」不算仍存在。
          for (const x of before) if (!nextKeys.has(store.canonicalKey(k, x))) ex.add(x);
          // 手工加回来的项解除排除（同键/别名写法一并解除），否则下次抓取仍会被挡住。
          for (const e of [...ex]) if (nextKeys.has(store.canonicalKey(k, e))) ex.delete(e);
          for (const x of droppedIgnored) ex.add(x);
          if (ex.size) { c.excludedMeta = c.excludedMeta || {}; c.excludedMeta[k] = [...ex]; }
          else if (c.excludedMeta) delete c.excludedMeta[k];
        } else if (droppedIgnored.length) {
          const ex = new Set(c.excludedMeta?.[k] || []);
          for (const x of droppedIgnored) ex.add(x);
          c.excludedMeta = c.excludedMeta || {};
          c.excludedMeta[k] = [...ex];
        }
        // 同音异写作者：あおそら ↔ Aosora 读音相同即同一作者，手工保存时出现其一也补另一种写法；
        // 用户手工删掉的写法已进 excludedMeta，不会在这里被自动补回。
        if (k === 'authors') next = store.expandAuthorReadingAliases(next, 10, c.excludedMeta?.authors || []);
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
          // 显示只用作品名；「作品名_禁漫号」只作为磁盘文件夹名。手填标题不做括号解析，保留用户原意。
          if (renamedFolder) c.title = displayTitleOf(t, c.code, null, { manual: true }) || t;
        }
      }
      if ('title' in body) {
        // 作品名手工修正后，之前「Ehentai 没有同名作品」的跳过标记作废，允许以后再检索。
        delete c.ehSkipped; delete c.ehSkippedAt; delete c.ehSkipReason; delete c.ehNote;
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
    if (ignoredDropped.length) out.ignoredDropped = [...new Set(ignoredDropped)];
    return sendJson(res, 200, out);
  }

  const delReview = p.match(/^\/api\/comics\/([^/]+)\/review\/([^/]+)$/);
  if (delReview && method === 'DELETE') {
    const c = store.comic(decodeURIComponent(delReview[1]));
    if (!c) return sendJson(res, 404, { error: '作品不存在' });
    c.reviews = (c.reviews || []).filter(r => r.id !== delReview[2]);
    store.upsertComic(c);
    return sendJson(res, 200, publicComic(c, true));
  }
  return false;
};
