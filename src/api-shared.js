/* IceDay 后端 · api-shared.js（兼容门面，拆分后仅做装配重导出）
 * 共享层已拆分为领域服务（src/services/）与叶子模块：
 *   services/backgrounds.js      设置投影与背景/窗口
 *   services/bundles-service.js  合集领域服务
 *   services/read-models.js      读模型投影（bootstrap/列表/搜索/详情）
 *   services/import-edit.js      抓取落库/导入/手动编辑
 *   services/media.js            /media 与 /thumb 媒体服务
 *   services/startup.js          启动自愈与旧数据迁移（server.start() 调 startup.initOnce()）
 *   services/file-url.js         路径 → /media URL
 *   media-roots / bundle-cover / app-paths / display-title / comic-rename / site-name（叶子）
 * 路由与主程序已直接引用 services/*；本文件只保留 170 个旧导出给插件与未迁移调用兼容，
 * require 本身不写盘。新代码请直接引用对应 services 模块。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const store = require('./store');
const archive = require('./archive');
const forward = require('./forward');
const pluginManager = require('./plugin-manager');
const { APP_ROOT, idFrom, isAppDir, isImage, isUnder, normalizePath, nowISO, readBody, sendJson, splitBilingualTitle, uniq } = require('./util');
const { browseFolders, collectPages, loadScanIndex, parseFolderName, repairTitle, scanRoot } = require('./scanner');
const { applyMetadata, comicFromEntry, enrich, fetchOnline, guessAlbumId, isSiteName, parse18ComicHtml, parseMetadataHtml, testJmLogin } = require('./metadata');
const { DELETE_DIR, listRecycle, purgeIds, recycleIds, restoreIds } = require('./recycle');
const { DUPLICATES_DIR, adoptOrphans, compareDuplicate, deleteDuplicates, duplicateStatus, ensureFolder, findDuplicates, healDuplicates, isSequelPair, listDuplicates, moveDuplicates, replaceKeeper, restoreDuplicates, sameWork, sequelInfo } = require('./duplicate-review-link');
const { FAILED_DIR, LIST_FILE: FAILED_LIST_FILE, ensureFolder: ensureFailedFolder, failedStatus, inFailedDir, listFailed, markFailed, restoreFailed, writeFailureList } = require('./failed');
const { HABITS, HABIT_IDS } = require('./habits');
const { recommend } = require('./recommend');
const { THUMBS_DIR, thumbPath } = require('./thumbs');
const { applyProxy, detectProxyAuto, detectSystemProxy, normalize: normalizeProxy, probe: probeProxy } = require('./proxy');
const { BG_AREAS, BG_EDGES, BG_FITS, BG_HISTORY_DIR, BG_HISTORY_INDEX, BG_ID_RE, BG_IMAGE_EXTS, BG_MIME_EXT, BG_POSITIONS, WINDOW_PRESETS, bgAreaName, bgExtOk, bgHistoryAdd, bgHistoryFile, bgHistoryFind, bgHistoryPayload, bgHistoryRead, bgHistoryRemove, bgHistoryWrite, bgImagePath, migrateLegacyBg, migrateWindowSize, normalizeHarmonyPass, publicSettings, readRaw, windowKey, windowPerRow } = require('./services/backgrounds');
const { bundleMembers, bundleReadingProgress, createBundle, dissolveBundle, editBundle, mergeByDrop, refreshBundleSnapshots, releaseFailedMembers, snapshotBundleMeta, validateBundleIds, visibleCache, visibleComics } = require('./services/bundles-service');
const { TAG_FIELD_KEYS, alignedRanges, bookmarksPayload, bootCache, bootstrapPayload, bundleCoverSources, HISTORY_PAGE_SIZE, clampHistoryLimit, clampHistoryPages, collectionsPayload, folderEntry, folderStats, harmonyKeys, harmonyKeysCache, historyLimitOf, inFolder, isHarmonyExempt, matchQuery, normSearch, publicComic, queryCache, queryComics, queryKey, queryTerms, searchHay, sortComics } = require('./services/read-models');
const { CLIP_CHALLENGE_RE, applyFetched, canAdoptFetchedCode, clipMetaBrief, deleteImportedArchive, editComicInfo, importArchive, importFromClipboard, normCode, parseMetadataAny, readClipboardHtml, sanitizeFolderName } = require('./services/import-edit');
const { MIME, pickDialog, previewEntry, serveMedia, serveThumb } = require('./services/media');
const { fileUrl } = require('./services/file-url');
const { DEL_DIR, DUP_DIR, isReservedAppPath } = require('./app-paths');
const { allowCache, allowedRoots, isAllowed, previewRoots } = require('./media-roots');
const { displayTitleOf } = require('./display-title');
const { healStaleCover, refreshBundleCover } = require('./bundle-cover');
const { renameComicFolderForFetched, renameComicFolderToTitle, titledFolderName } = require('./comic-rename');
const { sanitizeAppRoot } = require('./services/startup');

module.exports = {
  APP_ROOT, BG_AREAS, BG_EDGES, BG_FITS, BG_HISTORY_DIR, BG_HISTORY_INDEX, BG_ID_RE, BG_IMAGE_EXTS,
  BG_MIME_EXT, BG_POSITIONS, CLIP_CHALLENGE_RE, DELETE_DIR, DEL_DIR, DUPLICATES_DIR, DUP_DIR, FAILED_DIR,
  FAILED_LIST_FILE, HABITS, HABIT_IDS, MIME, TAG_FIELD_KEYS, THUMBS_DIR, WINDOW_PRESETS, adoptOrphans,
  alignedRanges, allowCache, allowedRoots, applyFetched, applyMetadata, applyProxy, archive, bgAreaName,
  bgExtOk, bgHistoryAdd, bgHistoryFile, bgHistoryFind, bgHistoryPayload, bgHistoryRead, bgHistoryRemove, bgHistoryWrite,
  bgImagePath, bookmarksPayload, bootCache, bootstrapPayload, browseFolders, bundleMembers, bundleCoverSources, bundleReadingProgress,
  canAdoptFetchedCode, HISTORY_PAGE_SIZE, clampHistoryLimit, clampHistoryPages, clipMetaBrief, collectPages, collectionsPayload, comicFromEntry,
  compareDuplicate, createBundle, crypto, deleteDuplicates, deleteImportedArchive, detectProxyAuto, detectSystemProxy, displayTitleOf,
  dissolveBundle, duplicateStatus, editBundle, editComicInfo, enrich, ensureFailedFolder, ensureFolder, failedStatus,
  fetchOnline, fileUrl, findDuplicates, folderEntry, folderStats, forward, fs, guessAlbumId,
  harmonyKeys, harmonyKeysCache, healDuplicates, healStaleCover, historyLimitOf, idFrom, importArchive, importFromClipboard,
  inFailedDir, inFolder, isAllowed, isAppDir, isHarmonyExempt, isImage, isReservedAppPath, isSequelPair,
  isSiteName, isUnder, listDuplicates, listFailed, listRecycle, loadScanIndex, markFailed, matchQuery,
  mergeByDrop, migrateLegacyBg, migrateWindowSize, moveDuplicates, normCode, normSearch, normalizeHarmonyPass, normalizePath,
  normalizeProxy, nowISO, os, parse18ComicHtml, parseFolderName, parseMetadataAny, parseMetadataHtml, path,
  pickDialog, pluginManager, previewEntry, previewRoots, probeProxy, publicComic, publicSettings, purgeIds,
  queryCache, queryComics, queryKey, queryTerms, readBody, readClipboardHtml, readRaw, recommend,
  recycleIds, refreshBundleCover, refreshBundleSnapshots, releaseFailedMembers, renameComicFolderForFetched, renameComicFolderToTitle, repairTitle, replaceKeeper,
  restoreDuplicates, restoreFailed, restoreIds, sameWork, sanitizeAppRoot, sanitizeFolderName, scanRoot, searchHay,
  sendJson, sequelInfo, serveMedia, serveThumb, snapshotBundleMeta, sortComics, splitBilingualTitle, store,
  testJmLogin, thumbPath, titledFolderName, uniq, validateBundleIds, visibleCache, visibleComics, windowKey,
  windowPerRow, writeFailureList,
};
