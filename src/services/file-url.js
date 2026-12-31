/* IceDay 后端 · services/file-url.js
 * 本地绝对路径 → 前端 /media 可访问 URL 的编码（仅返回相对路径部分？保留原实现）。
 */
'use strict';


function fileUrl(abs) {
  return abs ? '/media?p=' + encodeURIComponent(abs) : '';
}

module.exports = {
  fileUrl
};
