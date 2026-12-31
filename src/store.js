'use strict';
/**
 * 数据层门面：装配 Store 类与各领域原型混入，导出全局单例（对外 API 与拆分前完全一致）。
 * 各模块位于 src/store/：shared / class / normalize / persist / save / tags / ignored / library。
 */
const Store = require('./store/class');

const mixin = proto => {
  const descs = Object.getOwnPropertyDescriptors(proto);
  delete descs.constructor;
  Object.defineProperties(Store.prototype, descs);
};

mixin(require('./store/normalize'));
mixin(require('./store/persist'));
mixin(require('./store/save'));
mixin(require('./store/tags'));
mixin(require('./store/ignored'));
mixin(require('./store/library'));

module.exports = new Store();
