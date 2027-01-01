/* IceDay 后端 · duplicate-review-link.js
 * 重复检视库（可选插件 plugins/duplicate-review）的兼容链接层。
 * 核心其它模块不直接 require 插件文件，统一经这里访问：
 *   - active() 判断插件是否已安装且已加载（pluginManager.isEnabled）；
 *   - 领域函数在插件加载时转发到插件 domain.js，未加载/已删除时返回安全空值（不抛错、不写盘、不建目录）；
 *   - sameWork / isSequelPair / sequelInfo 属于作品身份规则，留在核心 work-identity.js，不随插件消失。
 * 接口清单与消失条件见 ARCHITECTURE.md「功能模块接口」。
 */
'use strict';
const path = require('path'); const { APP_ROOT } = require('./root');
const { sequelInfo, isSequelPair, sameWork } = require('./work-identity');

const PLUGIN_ID = 'duplicate-review';
const DUPLICATES_DIR = path.join(APP_ROOT, 'duplicates');
let cached = null;

function active() {
  try {
    const pm = require('./plugin-manager');
    return !!(pm && typeof pm.isEnabled === 'function' && pm.isEnabled(PLUGIN_ID));
  } catch (_) { return false; }
}
function domain() {
  if (!active()) return null;
  const file = path.join(APP_ROOT, 'plugins', PLUGIN_ID, 'domain.js');
  try { return cached || (cached = require(file)); } catch (_) { cached = null; return null; }
}
function callSync(name, fallback, args) {
  const d = domain();
  if (!d || typeof d[name] !== 'function') return fallback;
  return d[name](...args);
}
async function callAsync(name, fallback, args) {
  const d = domain();
  if (!d || typeof d[name] !== 'function') return fallback;
  return d[name](...args);
}

module.exports = {
  PLUGIN_ID,
  DUPLICATES_DIR,
  active,
  domain,
  sameWork, isSequelPair, sequelInfo,
  ensureFolder: () => callSync('ensureFolder', undefined, []),
  adoptOrphans: () => callSync('adoptOrphans', undefined, []),
  duplicateStatus: () => callSync('duplicateStatus', { pending: 0, stored: 0, total: 0, scannedAt: '', available: false }, []),
  findDuplicates: () => callSync('findDuplicates', { items: [], count: 0 }, []),
  listDuplicates: () => callSync('listDuplicates', { items: [], count: 0 }, []),
  compareDuplicate: id => callSync('compareDuplicate', null, [id]),
  healDuplicates: () => callAsync('healDuplicates', { repairedCovers: 0, promoted: 0, droppedLost: 0 }, []),
  moveDuplicates: ids => callAsync('moveDuplicates', { moved: [], failed: [], duplicatesDir: DUPLICATES_DIR }, [ids]),
  restoreDuplicates: ids => callAsync('restoreDuplicates', { restored: [], failed: [] }, [ids]),
  deleteDuplicates: ids => callAsync('deleteDuplicates', { deleted: [], removed: 0, failed: [], deleteDir: '' }, [ids]),
  replaceKeeper: id => callAsync('replaceKeeper', null, [id])
};
