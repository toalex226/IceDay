/* IceDay 前端 · profile-state.js
 * 个人中心：编辑常量、展示名单计算与草稿状态工具。由 profile.js 拆分而来。
 * 加载顺序见 public/index.html；本项目不使用打包器，脚本按顺序共享全局声明。
 */
'use strict';

/* ---------------- 个人中心资料编辑（页内编辑态） ----------------
 * 点「编辑个人资料」不弹窗：留在个人中心进入编辑态，草稿放在 state.profileEdit；
 * 头像右上角「编辑」换头像、名字 / 个性签名直接变输入框，各展柜标题条右侧出现「编辑」按钮；
 * 顶部「保存」统一提交，点「取消」或离开个人中心丢弃草稿。 */
const PROFILE_REVIEW_SHOW_MAX = 10; // 个人中心「我的书评」最多展示条数
const PROFILE_FAV_SHOW_MAX = 12; // 个人中心「我的收藏」最多展示部数
const PROFILE_SIGNATURE_MAX = 64; // 个性签名最多字数（当前横幅宽度下约 4 行，自动换行）
const PROFILE_AVATAR_HISTORY_MAX = 8; // 历史头像最多保留张数（不含当前头像，与后端一致）

/** 按用户挑选的书评 id 取出有效书评（保持传入顺序，去重，最多 PROFILE_REVIEW_SHOW_MAX 条）。 */
function profileShownReviews(ids, reviews) {
  const out = [], seen = new Set();
  for (const raw of ids || []) {
    const id = String(raw ?? '');
    if (!id || seen.has(id)) continue;
    const r = reviews.find(x => String(x.id) === id);
    if (!r) continue;
    seen.add(id); out.push(r);
    if (out.length >= PROFILE_REVIEW_SHOW_MAX) break;
  }
  return out;
}
/** 编辑态草稿对应的展示书评：reviewShow=null 表示未固定（默认最新 10 条），数组按所选固定名单展示。 */
function profileEditShownReviews(ed, reviews) {
  return Array.isArray(ed.reviewShow) ? profileShownReviews(ed.reviewShow, reviews) : reviews.slice(0, PROFILE_REVIEW_SHOW_MAX);
}
/** 按用户挑选的收藏 id 取出有效收藏（保持传入顺序，去重，最多 PROFILE_FAV_SHOW_MAX 部）。 */
function profileShownFavorites(ids, favorites) {
  const out = [], seen = new Set();
  for (const raw of ids || []) {
    const id = String(raw ?? '');
    if (!id || seen.has(id)) continue;
    const c = favorites.find(x => String(x.id) === id);
    if (!c) continue;
    seen.add(id); out.push(c);
    if (out.length >= PROFILE_FAV_SHOW_MAX) break;
  }
  return out;
}
/** 默认展示的收藏 id：最近收藏的 PROFILE_FAV_SHOW_MAX 部（favorites 已按收藏时间倒序）。 */
function profileDefaultFavoriteIds(favorites) {
  return (favorites || []).slice(0, PROFILE_FAV_SHOW_MAX).map(c => String(c.id));
}
/** 编辑态草稿对应的展示收藏：favShow=null 表示默认（最近 12 部），数组按所选展示。 */
function profileEditShownFavorites(ed, favorites) {
  return Array.isArray(ed.favShow) ? profileShownFavorites(ed.favShow, favorites) : favorites.slice(0, PROFILE_FAV_SHOW_MAX);
}
/* ---------------- 个人中心编辑交互风格（个性化设置里切换） ----------------
 * 展示态（非编辑）三块展柜外观不变；编辑态由两个设置分流：
 *   profileReviewStyle：'a' 原位勾选墙 / 'b' 角标+添加抽屉 / 'c' 侧滑双栏管理
 *   profileShowcaseStyle：'1' 原位编辑+选书抽屉 / '2' 侧滑管理面板 / '3' 原位候选墙
 * 所有编辑界面只改 state.profileEdit 草稿，统一由顶部「保存」提交。 */
function profileReviewStyle() {
  const v = state.boot?.settings?.profileReviewStyle;
  return v === 'b' || v === 'c' ? v : 'a';
}
function profileShowcaseStyle() {
  const v = state.boot?.settings?.profileShowcaseStyle;
  return v === '2' || v === '3' ? v : '1';
}
/** 本文件统一用这两个薄封装调用跨文件函数（重绘容器并保留滚动 + 封面懒加载 / 轻提示），调用点不散落。 */
function pePaint(box, html) {
  if (!box) return;
  const sc = box.scrollTop;
  box.innerHTML = html;
  box.scrollTop = sc;
  setupCoverLoading(box);
}
function peToast(msg) { toast(msg); }

/** 按草稿顺序写回展示书评：keepOrder=false 时按「最新在前」的接口顺序归一（A/B 两套用），
 *  keepOrder=true 保留草稿顺序（C 套可调序）；只要在编辑态动过就写入显式固定名单
 *  （不再「恰好等于默认前 10 条就折叠成 null」），保存后新增书评不会顶替这 10 条；
 *  要回到跟随最新请用「恢复默认」（ed.reviewShow = null）。 */
function profileSetReviewShow(ed, ids, reviews, keepOrder) {
  const list = reviews || [];
  const valid = new Set(list.map(r => String(r.id)));
  const seen = new Set(), out = [];
  for (const raw of ids || []) {
    const id = String(raw ?? '');
    if (!id || seen.has(id) || !valid.has(id)) continue;
    seen.add(id); out.push(id);
    if (out.length >= PROFILE_REVIEW_SHOW_MAX) break;
  }
  ed.reviewShow = keepOrder ? out : list.map(r => String(r.id)).filter(x => seen.has(x));
}
/** 按草稿顺序写回展示收藏（最多 12 部）；恰好等于默认 12 部时存 null。 */
function profileSetFavShow(ed, ids, favorites) {
  const list = favorites || [];
  const valid = new Set(list.map(c => String(c.id)));
  const seen = new Set(), out = [];
  for (const raw of ids || []) {
    const id = String(raw ?? '');
    if (!id || seen.has(id) || !valid.has(id)) continue;
    seen.add(id); out.push(id);
    if (out.length >= PROFILE_FAV_SHOW_MAX) break;
  }
  const def = profileDefaultFavoriteIds(list);
  const isDef = out.length === def.length && out.every((x, i) => x === def[i]);
  ed.favShow = isDef ? null : out;
}
/** 我的收藏网格列数：每行最多 7 格（桌面容器约 814px 时 7×104 + 6×12 = 800 恰好放满），
 *  按数量均衡分行，例如 12 部 = 6+6 两行铺满，不再出现 7+5 第二行空两格。 */
