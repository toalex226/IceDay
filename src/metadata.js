'use strict';
/**
 * 元数据模块门面：保持对外 17 个导出函数签名与行为完全不变。
 * 实现按职责拆在 src/metadata/：http / html-util / parse / apply / chapters / jm-worker / try-base / online。
 */
const { decodeEntities, cleanTitle, isSiteName, pickTitle, siteRawTitleOf } = require('./metadata/html-util');
const { parseMetadataHtml, parse18ComicHtml, guessAlbumId } = require('./metadata/parse');
const { comicFromEntry, applyMetadata } = require('./metadata/apply');
const { parsePhotoChapterHtml, chapterTitleInfo, chapterDisplayTitle } = require('./metadata/chapters');
const { stopJmWorker } = require('./metadata/jm-worker');
const { fetchOnline, testJmLogin, enrich } = require('./metadata/online');

module.exports = {
  parseMetadataHtml, parse18ComicHtml, parsePhotoChapterHtml, siteRawTitleOf,
  comicFromEntry, applyMetadata, fetchOnline, testJmLogin, enrich,
  cleanTitle, isSiteName, decodeEntities, guessAlbumId, pickTitle,
  chapterTitleInfo, chapterDisplayTitle, stopJmWorker
};
