'use strict';
/**
 * 抓取插件总门禁（叶子模块）：
 * 只有至少启用了 JMComic-Tag-Skill 或 Ehentai-Tag 之一，才允许触发抓取与未抓取失败归类。
 */
function hasFetchPluginEnabled() {
  try {
    const pm = require('./plugin-manager');
    return !!(pm && typeof pm.isEnabled === 'function'
      && (pm.isEnabled('JMComic-Tag-Skill') || pm.isEnabled('Ehentai-Tag')));
  } catch (_) { return false; }
}

module.exports = { hasFetchPluginEnabled };
