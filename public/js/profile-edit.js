/* IceDay 前端 · profile-edit.js
 * 个人中心：页内编辑态启动、事件绑定与保存提交。由 profile.js 拆分而来。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

function startProfileEdit() {
  const p = state.profile; if (!p) return;
  const u = p.user || {}, reviews = p.reviews || [], favorites = p.favorites || [];
  const picked = Array.isArray(u.reviewShow) ? profileShownReviews(u.reviewShow, reviews).map(r => String(r.id)) : [];
  const pickedFav = Array.isArray(u.favShow) ? profileShownFavorites(u.favShow, favorites).map(c => String(c.id)) : [];
  state.profileEdit = {
    avatar: String(u.avatar || ''),
    avatarHistory: (Array.isArray(u.avatarHistory) ? u.avatarHistory : [])
      .filter(x => typeof x === 'string' && x && x !== String(u.avatar || ''))
      .slice(0, PROFILE_AVATAR_HISTORY_MAX),
    avatarHistoryOpen: false,
    name: String(u.name || '本地用户'),
    signature: String(u.signature || ''),
    featured: (p.featured || []).map(c => ({ id: String(c.id), title: c.title || '未知作品', coverUrl: c.coverUrl || '' })),
    reviewShow: picked.length ? picked : null, // null = 未固定（展示最新 10 条）
    favShow: pickedFav.length ? pickedFav : null, // null = 默认（最近 12 部）
    // 编辑界面运行态（全部随草稿丢弃）：书评 B 底部抽屉 / C 侧滑抽屉与搜索词；
    // 精选+收藏 1 底部选书抽屉 / 2 侧滑管理面板 / 3 候选墙的搜索词与来源；单槽候选缓存。
    reviewSheet: false, reviewDrawer: false, reviewQ: '',
    sheet: null, sheetQ: '', sheetSrc: 'added',
    drawer: false, drawerTab: 'feat', drawerQ: '', drawerSrc: 'added',
    wallSrcFeat: 'added', wallQFeat: '', wallQFav: '',
    candKey: '', candItems: null
  };
  render();
}
/** 保存编辑草稿：名字 / 头像 / 个性签名 / 精选 / 展示书评一次提交，成功后退出编辑态刷新个人中心。 */
async function saveProfileEdit() {
  const ed = state.profileEdit; if (!ed) return;
  const n = String(ed.name || '').trim();
  if (!n) return toast('名字不能为空');
  const reviews = state.profile?.reviews || [];
  const favorites = state.profile?.favorites || [];
  let reviewShow = null;
  if (reviews.length && Array.isArray(ed.reviewShow)) {
    const valid = new Set(reviews.map(r => String(r.id)));
    const ordered = [...new Set(ed.reviewShow.map(String))].filter(id => valid.has(id)).slice(0, PROFILE_REVIEW_SHOW_MAX);
    if (!ordered.length) return toast('至少保留 1 条要展示的书评，或点「恢复默认」后再保存');
    reviewShow = ordered; // 手动保存即固定名单（不再折叠回 null）；恢复默认（ed.reviewShow=null）才回到跟随最新
  }
  let favShow = null;
  if (favorites.length && Array.isArray(ed.favShow)) {
    const valid = new Set(favorites.map(c => String(c.id)));
    const ordered = [...new Set(ed.favShow.map(String))].filter(id => valid.has(id)).slice(0, PROFILE_FAV_SHOW_MAX);
    if (!ordered.length) return toast('至少保留 1 部要展示的收藏，或点「恢复默认」后再保存');
    const def = profileDefaultFavoriteIds(favorites);
    const isDef = ordered.length === def.length && ordered.every((x, i) => x === def[i]);
    favShow = isDef ? null : ordered; // 按草稿顺序提交；恰好等于默认最近 12 部时存 null，继续跟随最近收藏
  }
  try {
    const r = await api('/api/profile', { method: 'POST', body: {
      name: n, avatar: ed.avatar || '',
      signature: String(ed.signature || '').replace(/\s*\r?\n+\s*/g, ' ').trim().slice(0, PROFILE_SIGNATURE_MAX),
      featured: ed.featured.map(c => c.id), reviewShow, favShow
    } });
    state.boot.user = r.user;
    if (state.profile) { state.profile.user = r.user; state.profile.featured = r.featured || []; }
    applyTopAvatar(r.user);
    state.profileEdit = null;
    await render();
    toast('个人资料已保存');
  } catch (err) { toast(err.message); }
}
/** 编辑态事件绑定：每次 render() 渲染个人中心后由 render.js 调用；非编辑态直接返回。 */
function setupProfileEdit() {
  const ed = state.profileEdit; if (!ed) return;
  const reviews = state.profile?.reviews || [];
  const favorites = state.profile?.favorites || [];
  const byId = id => document.getElementById(id);

  /* 头像：右上角「编辑」选图 → 框选裁剪，「历史」展开用过的旧头像面板，「移除」回退首字母。 */
  const avatarText = nm => esc(String(nm || '').trim().slice(0, 1).toUpperCase() || '本');
  const markAvatarHistorySelection = () => {
    document.querySelectorAll('#peAhGrid [data-ah-idx]').forEach(btn => {
      const on = ed.avatarHistory[Number(btn.dataset.ahIdx)] === ed.avatar;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      const check = btn.querySelector('.avatar-history-check'); if (check) check.hidden = !on;
    });
  };
  const paintProfileAvatar = () => {
    const nm = String(ed.name || '').trim() || '本地用户';
    const html = ed.avatar ? `<img src="${esc(ed.avatar)}" alt="">` : avatarText(nm);
    const hero = byId('heroAvatar'); if (hero) hero.innerHTML = html;
    const sticky = byId('stickyAvatar'); if (sticky) sticky.innerHTML = html;
    const clear = byId('peAvatarClear'); if (clear) clear.hidden = !ed.avatar;
    markAvatarHistorySelection();
  };
  const nameInput = byId('peName'), sigInput = byId('peSignature'), fileInput = byId('peAvatarFile');
  if (nameInput) nameInput.oninput = () => {
    ed.name = nameInput.value;
    const stickyName = byId('stickyName'); if (stickyName) stickyName.textContent = nameInput.value || '本地用户';
    paintProfileAvatar();
  };
  /* 个性签名：多行输入自动换行（禁止手动换行，避免超出 4 行），实时字数 + 一键清空。 */
  if (sigInput) {
    sigInput.value = String(ed.signature || '').replace(/\r?\n+/g, ' ').slice(0, PROFILE_SIGNATURE_MAX);
    ed.signature = sigInput.value;
    const sigCount = byId('peSigCount'), sigClear = byId('peSigClear');
    const paintSig = () => {
      const len = sigInput.value.length;
      if (sigCount) {
        sigCount.textContent = `${len} / ${PROFILE_SIGNATURE_MAX}`;
        sigCount.classList.toggle('full', len >= PROFILE_SIGNATURE_MAX);
      }
      if (sigClear) sigClear.disabled = !len;
      sigInput.style.height = 'auto';
      sigInput.style.height = sigInput.scrollHeight + 'px';
    };
    sigInput.oninput = () => {
      if (/[\r\n]/.test(sigInput.value)) sigInput.value = sigInput.value.replace(/[\r\n]+/g, ' ');
      if (sigInput.value.length > PROFILE_SIGNATURE_MAX) sigInput.value = sigInput.value.slice(0, PROFILE_SIGNATURE_MAX);
      ed.signature = sigInput.value;
      paintSig();
    };
    sigInput.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) e.preventDefault(); };
    if (sigClear) sigClear.onclick = () => {
      sigInput.value = ''; ed.signature = '';
      paintSig(); sigInput.focus();
    };
    paintSig();
  }
  const avatarEditBtn = byId('peAvatarEdit');
  if (avatarEditBtn && fileInput) avatarEditBtn.onclick = () => fileInput.click();
  if (fileInput) fileInput.onchange = e => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    openAvatarCropper(f, dataUrl => { ed.avatar = dataUrl; paintProfileAvatar(); toast('头像已更新，点「保存」生效'); });
    e.target.value = '';
  };
  const avatarClearBtn = byId('peAvatarClear');
  if (avatarClearBtn) avatarClearBtn.onclick = () => { ed.avatar = ''; paintProfileAvatar(); };
  /* 历史头像：点「历史」展开面板，点选缩略图即时预览替换，统一由「保存」落盘。 */
  const historyBtn = byId('peAvatarHistoryBtn'), historyPanel = byId('peAvatarHistory');
  const setHistoryOpen = open => {
    ed.avatarHistoryOpen = !!open;
    if (historyPanel) historyPanel.hidden = !open;
    if (historyBtn) {
      historyBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      historyBtn.classList.toggle('on', !!open);
    }
  };
  const renderAvatarHistory = () => {
    const grid = byId('peAhGrid'), cnt = byId('peAhCount');
    if (cnt) cnt.textContent = ed.avatarHistory.length ? `已记录 ${ed.avatarHistory.length} / ${PROFILE_AVATAR_HISTORY_MAX} 张` : '暂无记录';
    if (!grid) return;
    if (!ed.avatarHistory.length) {
      grid.innerHTML = '<div class="avatar-history-empty">还没有历史头像。换一张新头像并保存后，现在这张会自动记录到这里。</div>';
      return;
    }
    grid.innerHTML = ed.avatarHistory.map((av, i) => {
      const on = av === ed.avatar;
      return `<button type="button" class="avatar-history-item${on ? ' on' : ''}" data-ah-idx="${i}" aria-pressed="${on}" title="使用这张历史头像">
        <img src="${esc(av)}" alt="">
        <span class="avatar-history-check"${on ? '' : ' hidden'}>✓</span>
      </button>`;
    }).join('');
    grid.querySelectorAll('[data-ah-idx]').forEach(btn => {
      btn.onclick = () => {
        const av = ed.avatarHistory[Number(btn.dataset.ahIdx)]; if (!av) return;
        ed.avatar = av; paintProfileAvatar();
      };
    });
  };
  if (historyBtn && historyPanel) historyBtn.onclick = () => {
    const open = !ed.avatarHistoryOpen;
    setHistoryOpen(open);
    if (open) renderAvatarHistory();
  };
  renderAvatarHistory();
  setHistoryOpen(ed.avatarHistoryOpen);
  const cancelBtn = byId('peCancel');
  if (cancelBtn) cancelBtn.onclick = () => { state.profileEdit = null; render(); };
  const saveBtn = byId('peSave');
  if (saveBtn) saveBtn.onclick = saveProfileEdit;

  /* ---------------- 编辑界面交互（按个性化设置里的三套风格分流） ----------------
   * 所有按钮/输入都委托到 .profile-page 根容器（每次 render() 重建，不会累积监听）：
   *   data-pe 动作 → 改草稿 → 局部重绘受影响的展柜/浮层；
   *   候选来源：精选「最近添加 / 页数最多」走后端 /api/profile/candidates，「我的收藏」与收藏候选直接用内存里的 favorites。 */
  const root = document.querySelector('#content .profile-page');
  if (root) {
    let candTimer = 0, candSeq = 0;
    const styleNow = () => ({ review: profileReviewStyle(), showcase: profileShowcaseStyle() });
    const favShownIds = () => profileEditShownFavorites(ed, favorites).map(c => String(c.id));
    const favLocalCands = q => {
      const kw = String(q || '').trim().toLowerCase();
      return kw ? favorites.filter(c => String(c.title || '').toLowerCase().indexOf(kw) >= 0) : favorites;
    };
    const reportCands = (kind, src, q) => {
      if (kind === 'fav' || src === 'fav') return favLocalCands(q);
      const key = src + '|' + q;
      return ed.candKey === key && Array.isArray(ed.candItems) ? ed.candItems : null;
    };
    const candDesc = () => {
      const st = styleNow().showcase;
      if (st === '1' && ed.sheet) return { host: 'peSheetGrid', kind: ed.sheet, src: ed.sheetSrc, q: ed.sheetQ || '' };
      if (st === '2' && ed.drawer) return { host: 'peDrawerGrid', kind: ed.drawerTab === 'fav' ? 'fav' : 'feat', src: ed.drawerSrc, q: ed.drawerQ || '' };
      if (st === '3') return { host: 'peWallFeatGrid', kind: 'feat', src: ed.wallSrcFeat || 'added', q: ed.wallQFeat || '' };
      return null;
    };
    const drawCandHost = (hostId, kind, list) => {
      const el = byId(hostId); if (!el) return;
      const ids = kind === 'feat' ? ed.featured.map(x => x.id) : favShownIds();
      pePaint(el, profileCandGridHtml(kind, list, ids));
    };
    /** 渲染当前可见的候选网格：本地来源立即画；库内来源查缓存 / 防抖请求（带序号丢弃过期响应）。 */
    const paintCands = immediate => {
      const desc = candDesc(); if (!desc) return;
      if (desc.kind === 'fav' || desc.src === 'fav') { drawCandHost(desc.host, desc.kind, favLocalCands(desc.q)); return; }
      const key = desc.src + '|' + desc.q;
      if (ed.candKey === key && Array.isArray(ed.candItems)) { drawCandHost(desc.host, desc.kind, ed.candItems); return; }
      drawCandHost(desc.host, desc.kind, null);
      const seq = ++candSeq;
      clearTimeout(candTimer);
      const run = () => {
        api(`/api/profile/candidates?q=${encodeURIComponent(desc.q)}&limit=60&sort=${desc.src === 'pages' ? 'pages' : 'added'}`)
          .then(r => {
            const items = r.items || [];
            ed.candKey = key; ed.candItems = items;
            if (seq !== candSeq) return;
            const now = candDesc();
            if (now && now.host === desc.host && (now.src + '|' + now.q) === key) drawCandHost(now.host, now.kind, items);
          })
          .catch(err => {
            if (seq !== candSeq) return;
            const now = candDesc();
            if (now && now.host === desc.host) pePaint(byId(desc.host), `<div class="pe-empty">${esc(err.message || '候选加载失败')}</div>`);
          });
      };
      if (immediate) run(); else candTimer = setTimeout(run, 220);
    };
    const paintReviewOverlay = () => pePaint(byId('prOverlayHost'), profileReviewOverlayHtml(ed, reviews));
    const paintReviewOverlayCand = () => { const el = byId('prDrawerCand'); if (el) pePaint(el, profileReviewDrawerCandHtml(ed, reviews)); };
    const paintReviewSheetList = () => { const el = byId('prSheetList'); if (el) pePaint(el, profileReviewSheetListHtml(ed, reviews)); };
    const paintReviews = () => {
      pePaint(byId('reviewsBody'), profileReviewBodyHtml(ed, reviews));
      const cnt = byId('prHeadCount'); if (cnt) cnt.innerHTML = `展示中 <b>${profileEditShownReviews(ed, reviews).length}</b> / ${PROFILE_REVIEW_SHOW_MAX}`;
    };
    const paintFeatured = () => {
      pePaint(byId('featuredBody'), profileFeaturedBodyHtml(ed));
      const cnt = byId('featHeadCount'); if (cnt) cnt.innerHTML = `展示中 <b>${ed.featured.length}</b> / 8`;
    };
    const paintFavorites = () => {
      pePaint(byId('favoritesBody'), profileFavoritesBodyHtml(ed, favorites));
      const cnt = byId('favHeadCount'); if (cnt) cnt.innerHTML = `展示中 <b>${favShownIds().length}</b> / ${PROFILE_FAV_SHOW_MAX}`;
    };
    const paintWall = kind => {
      const host = byId(kind === 'feat' ? 'peWallFeat' : 'peWallFav'); if (!host) return;
      const list = kind === 'feat'
        ? reportCands('feat', ed.wallSrcFeat || 'added', ed.wallQFeat || '')
        : favLocalCands(ed.wallQFav || '');
      pePaint(host, profileWallHtml(kind, ed, favorites, list));
    };
    const paintShowcaseOverlay = () => pePaint(byId('peOverlayHost'), profileShowcaseOverlayHtml(ed, favorites));
    /** 展柜增删/调序后统一刷新：三块展柜计数 + 对应风格的浮层或候选墙。 */
    const refreshShowcaseUi = () => {
      const st = styleNow().showcase;
      paintFeatured(); paintFavorites();
      if (st === '1' && ed.sheet) { paintShowcaseOverlay(); paintCands(true); }
      else if (st === '2' && ed.drawer) { paintShowcaseOverlay(); paintCands(true); }
      else if (st === '3') { paintWall('feat'); paintWall('fav'); paintCands(true); }
    };

    /* 书评：增删（A/B 按最新归一顺序，C 保留草稿顺序）、调序、恢复默认。 */
    const toggleReview = (id, force) => {
      const style = styleNow().review;
      const ids = profileEditShownReviews(ed, reviews).map(r => String(r.id));
      const i = ids.indexOf(id);
      if (i >= 0 && force !== true) ids.splice(i, 1);
      else if (i < 0) {
        if (ids.length >= PROFILE_REVIEW_SHOW_MAX) return peToast(`最多展示 ${PROFILE_REVIEW_SHOW_MAX} 条书评，先取消一条再选`);
        ids.push(id);
      } else return;
      profileSetReviewShow(ed, ids, reviews, style === 'c');
      paintReviews(); paintReviewOverlay();
    };
    const moveReview = (id, dir) => {
      const ids = profileEditShownReviews(ed, reviews).map(r => String(r.id));
      const i = ids.indexOf(id), j = i + dir;
      if (i < 0 || j < 0 || j >= ids.length) return;
      ids[i] = ids[j]; ids[j] = id;
      profileSetReviewShow(ed, ids, reviews, true);
      paintReviews(); paintReviewOverlay();
    };
    /* 精选 / 收藏：移除、‹ › 调序、候选点选（上限 8 / 12）。 */
    const findWork = id => favorites.find(c => String(c.id) === id) || (ed.candItems || []).find(c => String(c.id) === id) || null;
    const removeWork = (kind, id) => {
      if (kind === 'feat') {
        const i = ed.featured.findIndex(x => x.id === id);
        if (i < 0) return;
        ed.featured.splice(i, 1);
      } else {
        profileSetFavShow(ed, favShownIds().filter(x => x !== id), favorites);
      }
      refreshShowcaseUi();
    };
    const moveWork = (kind, id, dir) => {
      if (kind === 'feat') {
        const arr = ed.featured, i = arr.findIndex(x => x.id === id), j = i + dir;
        if (i < 0 || j < 0 || j >= arr.length) return;
        const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
      } else {
        const ids = favShownIds(), i = ids.indexOf(id), j = i + dir;
        if (i < 0 || j < 0 || j >= ids.length) return;
        ids[i] = ids[j]; ids[j] = id;
        profileSetFavShow(ed, ids, favorites);
      }
      refreshShowcaseUi();
    };
    const toggleWork = (kind, id) => {
      if (kind === 'feat') {
        const i = ed.featured.findIndex(x => x.id === id);
        if (i >= 0) ed.featured.splice(i, 1);
        else {
          if (ed.featured.length >= 8) return peToast('精选最多展示 8 部，先移除一部再加');
          const c = findWork(id); if (!c) return;
          ed.featured.push({ id, title: c.title || '未知作品', coverUrl: c.coverUrl || '' });
        }
      } else {
        const ids = favShownIds(), i = ids.indexOf(id);
        if (i >= 0) ids.splice(i, 1);
        else {
          if (ids.length >= PROFILE_FAV_SHOW_MAX) return peToast(`我的收藏最多展示 ${PROFILE_FAV_SHOW_MAX} 部，先移除一部再加`);
          if (!favorites.some(c => String(c.id) === id)) return;
          ids.push(id);
        }
        profileSetFavShow(ed, ids, favorites);
      }
      refreshShowcaseUi();
    };

    root.addEventListener('click', e => {
      const t = e.target.closest ? e.target.closest('[data-pe]') : null;
      if (!t || !root.contains(t)) return;
      const act = t.dataset.pe, id = t.dataset.id || '', kind = t.dataset.kind === 'fav' ? 'fav' : 'feat';
      switch (act) {
        case 'pr-rm': return toggleReview(id, false);
        case 'pr-add': return toggleReview(id, true);
        case 'pr-add-full': return peToast(`最多展示 ${PROFILE_REVIEW_SHOW_MAX} 条书评，先取消一条再选`);
        case 'pr-toggle': return toggleReview(id);
        case 'pr-up': return moveReview(id, -1);
        case 'pr-down': return moveReview(id, 1);
        case 'pr-reset': ed.reviewShow = null; paintReviews(); paintReviewOverlay(); return peToast(`已恢复默认：最新 ${PROFILE_REVIEW_SHOW_MAX} 条书评`);
        case 'pr-sheet-open': ed.reviewSheet = true; ed.reviewQ = ''; return paintReviewOverlay();
        case 'pr-sheet-close': ed.reviewSheet = false; return paintReviewOverlay();
        case 'pr-drawer-open': ed.reviewDrawer = true; ed.reviewQ = ''; return paintReviewOverlay();
        case 'pr-drawer-close': ed.reviewDrawer = false; return paintReviewOverlay();
        case 'pe-rm': return removeWork(kind, id);
        case 'pe-mv': return moveWork(kind, id, Number(t.dataset.dir) < 0 ? -1 : 1);
        case 'pe-reset':
          if (kind !== 'fav') return;
          ed.favShow = null; refreshShowcaseUi(); return peToast(`已恢复默认：最近收藏的 ${PROFILE_FAV_SHOW_MAX} 部`);
        case 'pe-sheet-open': ed.sheet = kind; ed.sheetQ = ''; ed.sheetSrc = 'added'; paintShowcaseOverlay(); paintCands(true); return;
        case 'pe-sheet-close': ed.sheet = null; return paintShowcaseOverlay();
        case 'pe-drawer-open': ed.drawer = true; ed.drawerTab = kind; ed.drawerQ = ''; ed.drawerSrc = 'added'; paintShowcaseOverlay(); paintCands(true); return;
        case 'pe-drawer-close': ed.drawer = false; return paintShowcaseOverlay();
        case 'pe-drawer-tab': ed.drawerTab = t.dataset.tab === 'fav' ? 'fav' : 'feat'; ed.drawerQ = ''; paintShowcaseOverlay(); paintCands(true); return;
        case 'pe-src': {
          const src = ['added', 'fav', 'pages'].includes(t.dataset.src) ? t.dataset.src : 'added';
          const scope = t.dataset.scope;
          if (scope === 'sheet') { ed.sheetSrc = src; ed.sheetQ = ''; paintShowcaseOverlay(); paintCands(true); }
          else if (scope === 'drawer') { ed.drawerSrc = src; ed.drawerQ = ''; paintShowcaseOverlay(); paintCands(true); }
          else if (scope === 'wall') { ed.wallSrcFeat = src; ed.wallQFeat = ''; paintWall('feat'); paintCands(true); }
          return;
        }
        case 'pe-toggle': return toggleWork(kind, id);
        default: return;
      }
    });
    root.addEventListener('input', e => {
      const t = e.target, id = t && t.id;
      if (!id) return;
      if (id === 'prSheetSearch') { ed.reviewQ = t.value; paintReviewSheetList(); return; }
      if (id === 'prDrawerSearch') { ed.reviewQ = t.value; paintReviewOverlayCand(); return; }
      if (id === 'peSheetSearch') { ed.sheetQ = t.value; paintCands(false); return; }
      if (id === 'peDrawerSearch') { ed.drawerQ = t.value; paintCands(false); return; }
      if (id === 'peWallFeatQ') { ed.wallQFeat = t.value; paintCands(false); return; }
      if (id === 'peWallFavQ') {
        ed.wallQFav = t.value;
        const el = byId('peWallFavGrid');
        if (el) pePaint(el, profileCandGridHtml('fav', favLocalCands(ed.wallQFav), favShownIds()));
      }
    });
    // 方案 3 候选墙初始加载精选候选（其余风格进入编辑态时浮层都是关的，等点开再取）。
    if (styleNow().showcase === '3') paintCands(true);
  }
}
