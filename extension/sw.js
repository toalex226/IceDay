'use strict';

/* 扩展安装 / Chrome 启动时自动打开常驻桥接标签；点击扩展图标可重新唤起。 */

const PAGE = 'bridge.html';

async function ensureBridgeTab() {
  try {
    const url = chrome.runtime.getURL(PAGE);
    const tabs = await chrome.tabs.query({ url });
    if (tabs.length) {
      await chrome.tabs.update(tabs[0].id, { active: true });
      return;
    }
    await chrome.tabs.create({ url });
  } catch (_) { /* 首次安装或权限不足时由用户在扩展详情页点「扩展程序选项」打开 */ }
}

chrome.runtime.onInstalled.addListener(ensureBridgeTab);
chrome.runtime.onStartup.addListener(ensureBridgeTab);
chrome.action.onClicked.addListener(ensureBridgeTab);
