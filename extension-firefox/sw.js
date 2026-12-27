'use strict';

/* 扩展安装 / Firefox 启动时自动打开常驻桥接标签；点击工具栏按钮可重新唤起。 */

const api = (typeof browser !== 'undefined') ? browser : chrome;
const PAGE = 'bridge.html';

async function ensureBridgeTab() {
  const url = api.runtime.getURL(PAGE);
  try {
    const tabs = await api.tabs.query({});
    const hit = (tabs || []).find(t => String(t.url || '').split('#')[0] === url);
    if (hit) {
      await api.tabs.update(hit.id, { active: true });
      return;
    }
  } catch (_) { /* 查询失败则直接新开一个 */ }
  try { await api.tabs.create({ url }); } catch (_) { /* 权限不足时用户可在附加组件详情页打开选项页 */ }
}

api.runtime.onInstalled.addListener(ensureBridgeTab);
api.runtime.onStartup.addListener(ensureBridgeTab);
api.browserAction.onClicked.addListener(ensureBridgeTab);
