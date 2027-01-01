# IceDay 系统架构与接口文档

> 适用版本：v0.48（`0.48.0`）。最后整理：2027-01-01。
>
> 这份文档面向后续开发者与 AI 协作者：先讲**系统怎么分层**，再讲**数据长什么样**，然后按**业务链路**把功能串起来，最后给出**完整接口清单**与**开发约定**。
> 不需要先读完全部源码；遇到某个功能时，从「功能链路」找到入口，再回到「接口表」查参数和副作用即可。

---

## 0. 快速索引（AI 协作必读）

| 想做什么 | 先看哪里 |
| --- | --- |
| 加一个前端页面 / 改交互 | §4 前端架构（模块地图）→ §5.9 导航与分页 → `public/js/core.js` 的 `state`、`render.js` 的 `render()`、`ui-events.js` 的点击事件委托 |
| 加一个 HTTP 接口 | §3 后端架构 → §7 接口总表 → `src/api.js` 的 `handle()` 调度 → `src/routes/<业务域>.js` |
| 改数据字段 / 默认值 | §2 数据模型 → `src/store.js` 的 `DEFAULT()` / `normalize*()` |
| 改阅读器 / 翻页 / 书签 | §5.7 阅读链路 → `public/js/reader.js` / `reader-ui.js` / `reader-crop.js`，习惯表在 `src/habits.js` |
| 改合集逻辑 | §5.4 合集链路 → 成员归属规则只在 `src/bundles.js`（`attachByIds/detachByIds`）；`src/store.js#withBundleTags()` 读时派生；`src/api-shared.js` 的 `createBundle/editBundle/dissolveBundle`，路由在 `src/routes/comics.js` |
| 改标签逻辑 | §5.5 标签体系 → `src/store.js#renameTag/suggestTags/purgeIgnored*` / `/api/tags/*` |
| 改抓取 / 反爬 | §5.2 元数据链路 → `src/metadata.js` / `src/fetch-window.js` / `src/browser-cdp.js` / `src/proxy.js` |
| 查某个接口的参数 | §7 按业务域分组的接口表 |
| 查某个功能模块对外暴露哪些接口 / 依赖哪个插件 | §9 功能模块接口（逐模块契约） |
| 避免踩坑 | §8 开发约定与已知边界（尤其是沙箱测试不要写真实数据） |

---

## 1. 系统总览

### 1.1 运行形态

IceDay 是**本地单机**漫画书库与阅读器，无账号、无云端、无内置内容，所有数据只存在用户机器。

两种启动方式：

| 方式 | 入口 | 说明 |
| --- | --- | --- |
| 桌面客户端（默认） | `desktop/main.js` → `server.start(0)` | Electron 窗口，`port=0` 由系统分配空闲端口，避免冲突；窗口启动最大化，关闭时按当前操作弹确认 |
| 浏览器调试 | `server.js` | `http://127.0.0.1:17820`，可用 `PORT=xxxx` 覆盖 |

两者复用同一套 HTTP 服务与前端页面，区别只在 Electron 额外提供原生文件夹选择、资源管理器定位、内置抓取窗口等能力。

### 1.2 启动链路

```
start.bat / npm start
  └─ desktop/main.js
       ├─ 单实例锁 requestSingleInstanceLock()（second-instance 先判 win 是否 isDestroyed，失效则重建；主窗口 closed 时把 win 置空，避免对已销毁对象调 focus/isMinimized 抛「Object has been destroyed」打崩主进程）
       ├─ server.start(0)  ── 创建 http 服务，绑定 127.0.0.1:<动态端口>
       │    └─ src/api.js#handle()   ── 所有 /api/* 请求（顺序调度 src/routes/*.js）
       ├─ BrowserWindow 加载 http://127.0.0.1:<port>
       ├─ 页面就绪后 applyProxy(store.settings.proxy)（只影响联网抓取，不影响本地页面）
       └─ 关闭窗口时执行 JS 钩子 window.__iceDayExitState() 判断未完成操作
```

启动自愈与旧数据迁移已迁到 `src/services/startup.js#initialize()`，由 `server.start()` 调 `startup.initOnce()` 显式执行（`require api-shared` 不再写盘）：`sanitizeAppRoot()` 防止把程序目录当书库，`adoptOrphans()` 处理检视库孤儿，失败库 `ensureFolder()`、无效标签库兜底清理等。

### 1.3 技术栈与约束

- Node.js 18+，零第三方运行时依赖（HTTP 服务手写）。
- 前端：原生 HTML/CSS/JS，无构建步骤；按职责拆为 `public/js/*.js`，由 `public/index.html` 按依赖顺序加载，共享全局作用域；`public/app.js` 是最后的启动入口。
- Electron 仅用于桌面壳与原生能力；浏览器模式下相关接口返回「仅桌面客户端可用」。
- 所有图片从本地磁盘读取；列表用 `/thumb` 缩略图，详情阅读用 `/media` 原图。
- 本地 HTTP 服务虽然只绑 `127.0.0.1`，仍会被任意网页经 CSRF / DNS rebinding 打到本地端口；`server.js` 统一校验 `Host` 必须是回环、`Origin` 必须是回环且不接受 `null`、`Sec-Fetch-Site` 不接受 `cross-site`。桌面端与浏览器模式都是同源访问，主进程 Node fetch 不带这些头，不受影响。
- 数据文件：`data/library.json`；用户数据/设置：`data/user.json`；缩略图缓存：`data/thumbs/`；阅读页降采样缓存：`data/page-cache/`；回收站：`delete/`；重复检视库：`duplicates/`；失败库：`failed/`（具体以 `src/failed.js` 的 `FAILED_DIR` 为准）；插件加载状态：`data/plugin-state.json`；免责声明同意记录：`data/plugin-consent.json`；自动备份快照：`Documents/IceDayBackups/YYYYMMDD-HHMMSS/`（含 `library.json` + `user.json` + `meta.json`，每天一份、保留最近 5 份，约 4.55MB/份、共约 22.7MB；可用环境变量 `ICEDAY_BACKUP_DIR` 覆盖目录，损坏件另存 `data/*.corrupt-*.bak`）。

### 1.4 分层数据流

```
磁盘文件夹 ──scanRoot()──> entry ──comicFromEntry()/enrich()──> comic 记录 ──> library.json
                                                                    │
                                                          withBundleTags() 读时派生
                                                                    ↓
                                HTTP /api/*  ──publicComic()──> JSON ──> 前端 state ──> view*() ──> DOM
                                                                    ↑
用户操作 ──事件委托──> api() POST ──> store.upsertComic() / 业务模块 ──┘
```

关键原则：**磁盘是真相源，library.json 是索引与用户数据；合集标签、失败库状态、失联状态都是派生物理状态或标记，不复制文件。**

---

## 2. 核心数据模型

### 2.1 `data/library.json` 顶层结构

定义于 `src/store.js#DEFAULT()`：

```js
{
  version: 1,
  comics: [],          // 所有作品记录（含合集、失败件、检视库件、失联件）
  folders: [],         // 已添加书库：{ path, name, level, isDuplicates?, isFailed? }
  collections: [],     // 收藏夹，内置 default
  shelfTags: [],       // 左栏「我的标签」
  pinTags: [],         // 左栏快捷入口：[{ tag, field }]，详情长按拖来，按字段筛作品
  ignoredTags: [],     // 无效标签库：[{ field, name, createdAt }]
  readerThemes: [],    // 阅读背景方案：[{ id, name, color, createdAt }]
  bookmarks: [],       // [{ id, comicId, page, reason, createdAt, updatedAt }]
  user: { name, avatar },
  settings: { ... },   // 见 2.4
  createdAt
}
```

### 2.2 comic 记录字段

一条 `comics[]` 记录大致包含：

| 字段 | 含义 |
| --- | --- |
| `id` | 由文件夹路径/名称派生的稳定 ID；改名时尽量保留，避免引用失效 |
| `title` / `folderName` / `path` / `folderRoot` | 展示名、磁盘文件夹名、绝对路径、所属书库根 |
| `altTitle` / `fullTitle`（接口派生） | 双语名用 `splitBilingualTitle()` 在 `publicComic()` 读时拆：竖线分隔且恰有一段含假名时，中文名作 `title`、日文原名作 `altTitle`，`fullTitle` 保留完整原名；磁盘 `title` 与文件夹名一律不改。卡片/详情标题下多一行日文原名 |
| `harmonyExempt`（接口派生） | `publicComic()` 按 `harmonyExemptTags` 在四类元数据字段上派生；和谐模式下带豁免标记的作品封面/名称/标签不模糊 |
| `code` | 禁漫号（支持 `JM123456` / 纯数字 / 下划线约定） |
| `cover` / `pageCount` / `chapters` | 封面文件路径、页数、章节分组（由 `scanRoot()/collectPages()` 派生） |
| `coverRotate` / `coverMirror` | 封面方向：旋转 0/90/180/270 与左右镜像；所有封面展示处统一套用 |
| `coverW` | 编辑模式里调整的封面宽度（160–1200px），按作品保存；详情封面列按此值等比缩放，列表/推荐卡片不受影响 |
| `tags` / `authors` / `characters` / `works` | 四类元数据；无效标签与排除表按字段精确作用 |
| `description` / `uploader` / `publishDate` | 抓取/粘贴导入的文本字段 |
| `metaSource` | `local`（文件夹解析）/ `online` / `html` / `manual` / `bundle` |
| `metaFetchedAt` / `metaUpdatedAt` | 抓取与手工编辑时间；批量抓取据此跳过 |
| `excludedMeta` | `{ tags: [], authors: [], ... }`，用户手动删过的字段值，抓取时不再写回 |
| `favorite` / `collectionId` | 是否收藏、所属收藏夹（缺省 `default`） |
| `rating` / `reviews[]` | 评分与书评；界面已去掉星级，新书评 `score=0` 且不再继承旧评分；旧评分保留用于高分榜/统计，只有已发表书评的评分进高分榜 |
| `progress` / `lastRead` | 阅读进度（0-based 页索引）与最后阅读时间；阅读历史据此生成；合集本身不另存进度，由各分册进度派生 `bundleProgress`（上次读到的第几部 + 该部页数） |
| `habitId` | 本部作品单独设置的阅读习惯；未偏离默认时不存 |
| `shelfTags` | 作品级自建标签字段 |
| `lost` / `lostAt` | 磁盘文件夹消失后的失联标记 |
| `inFailed` / `failedReason` | 抓取失败库标记与原因；文件仍在原书库 |
| `failedDismissed` / `failedDismissedAt` | 用户手动「移出失败栏」后记下的忽略标记：启动自愈、`markFailed`、批量待抓都不再自动归入失败库；成功抓到元数据（`applyMetadata`）时自动清除 |
| `albumId` / `chapterSort` / `albumTitle` | 分集（章节）归属：所属合集号、第几话、合集名；仅在确认是分集时由 `applyMetadata` 写入，抓到普通合集/单本时清除。同 `albumId` 不同分集号不算重复 |
| `inDuplicates` / `duplicateOf` / `duplicateHandled` | 检视库标记、正主 ID、已处理标记 |
| `isBundle` / `bundleIds[]` / `inBundleId` | 合集标记、成员 ID 列表、成员所属合集 ID |
| `archiveImported` | 压缩包导入件标记（扫描/导入据此识别同一目录，避免重复入库；改名不再依赖该字段，抓取成功即统一改名） |

### 2.3 合集的派生规则

- 合集是一条 `isBundle=true` 的虚拟 comic；成员原样保留，只设 `inBundleId=合集.id`，磁盘文件不动。
- `store.withBundleTags(c)` 在**读取时**把成员的 `tags/authors/characters/works` 取并集，并注入内置标签 `合集`，写时不落盘。
- 因此合集标签、作者、人物、原作会随成员元数据/成员增减实时变化；详情页展示、标签云、筛选、搜索、相似推荐都调用它。
- 合集标签可编辑：`POST /api/comics/:id/bundleMeta` 把增删改同步到**该合集内每一部分册**：
  - `add`：没有的补上；
  - `remove`：有的删掉，并登记 `excludedMeta` 防抓取写回；
  - `rename`：有旧值的换成新值，**没有旧值的也补上新值**，并去重；
  - `set`：把完整清单写入**每一部分册**；删掉的登记 `excludedMeta`，无效标签直接忽略（接口保留，供整字段替换场景使用）。
- 解散合集只清标记与合集记录，成员回到书库。

### 2.4 settings 关键字段

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `perRow` | 8 | 每行本数 2–12，决定分页容量与封面大小 |
| `historyLimit` | 192 | 阅读历史保留条数，前后端同规则钳到 1–192；一页固定 64 本、最多 3 页（192 本），非法值回 192；旧版默认 50 启动时一次性升到 192 |
| `readerBg` / `readerBgEnabled` / `readerThemeId` | `#1c1c1c` / false / '' | 阅读背景与当前方案 |
| `defaultHabitId` | `1-ltr` | 默认阅读习惯，指向 `src/habits.js` 的 6 种组合 |
| `autoReadInterval` / `autoReadHotkey` | 5 / `Ctrl+Shift+KeyA` | 自动阅读间隔与快捷键 |
| `hotkey*` | 见 `DEFAULT()` | 导入元数据、抓取、和谐模式切换、立即锁屏、全屏、返回等快捷键，按 `e.code` 组合校验；插件动作只在对应插件加载后显示 |
| `bookMode` | false | 书卷模式开关 |
| `browserFetch` | true | 站点拦截时是否借软件内抓取窗口 |
| `jmUser` / `jmPass` | '' / '' | 禁漫账号。**登录是可选增强、不是前提**：填了就带登录态抓（字段更全），登不上（VPN 不通 / 密码错 / 本机没 jmcomic）照常退回匿名 / 抓取窗口，不中断抓取，只在状态栏记一句本次未登录；`optionalJmLogin()` 预检失败不返回 400，`loginNote` 随批量状态回传。密码存本机 `data/library.json`，`publicSettings()`/bootstrap 仍不下发、只回 `jmPassSet`，设置页改用 `GET /api/jm/account` 单独回填（输入框默认明文 + 小眼睛切换掩码） |
| `harmonyDefaultOn` / `harmonyPass` / `harmonyPassType` | false / '' / 'pin' | 和谐模式开关状态（**顶栏一键切换后写回，退出软件再进仍是上次状态**；设置页 checkbox 与顶栏开关共用此字段、双向同步）、密码固定为 `pin`（4–12 位数字）。进入和谐模式无需密码，仅退出时需要校验；设置/修改密码不再要求先答密保。密码不下发 bootstrap，只回 `harmonyPassSet` / `harmonyPassType` |
| `harmonySecurityQuestions` / `harmonySecurityAnswers` / `harmonyExemptTags` | [''] / [''] / [] | 1–5 道密保问题与答案（保存时至少一道有答案；答案仅用于清除密码时验证，答对任意一道即可，或改输正确当前密码）；豁免标签命中任一元数据字段时该作品不模糊，接口派生 `harmonyExempt` |

| `onlineMetadata` / `metadataProvider` / `metadataBaseUrl` / `metadataSearchPath` | 见 `DEFAULT()` | 在线元数据配置，站点地址可填多个 |
| `proxy` | '' | `off` / `auto` / `system` / `http://host:port` |

### 2.5 状态标记之间的关系

```
visibleComics() = !inBundleId && !inFailed
queryComics 有 q/tag 时 = !inBundleId（仍排除 lost，包含失败件）
失联 lost：文件夹不在磁盘，隐藏于正常视图，数据保留，可从回收站还原
在回收站可读 inRecycle/canRead：lost 且 recycledPath 在 delete/ 下且文件夹仍存在 → 仍不出现在书库/搜索/推荐/合集/收藏，但详情可读、封面/原图/本地路径可用（唯一权威 src/recycle-path.js：readableDirOf/effectiveCoverOf/localPathOf）；只有目录已消失才是「真失联」
失败 inFailed：文件夹还在原书库，只从书库视图移到失败栏，搜索/标签仍可命中
检视 inDuplicates：实体文件夹在 duplicates/，正主并行展示，可还原/删除/替换/成集
```

---

## 3. 后端架构（`src/api.js` + `src/routes/`）

### 3.1 请求分发

`server.js` 的统一入口：

```
/api/*  → api.handle(req, res, url)      入口只读请求体，然后按顺序调度 src/routes/*.js
/media  → api.serveMedia(res, url)       原图（实现位于 src/services/media.js），受 allowedRoots() 白名单保护
/thumb  → api.serveThumb(res, url)       220px 缩略图（实现位于 src/services/media.js），缺失时回退原图
其它 GET → public/ 静态文件
异常 → sendJson(res, 500, { error: e.message })
```

`api.handle()` 仍是**顺序匹配、没有中间件框架**：它按 `sections` 数组顺序依次 `await` 每个路由模块，模块返回真值或已写出响应（`res.headersSent`）就停止，否则继续；全部未命中最后统一 404。模块顺序与拆分前的 `if` 链一致，因此保留了匹配优先级——静态路径（如 `/api/comics/move`）仍在动态 `/api/comics/:id` 之前。

| 路由模块（`src/routes/`） | 职责 |
| --- | --- |
| `plugins.js` | 插件包列表、安装/启停/删除、前端资源；已加载插件的后端接口统一分发（批量抓取、单部抓取等） |
| `system.js` | bootstrap、落盘、缩略图回填、阅读背景方案 |
| `comics.js` | 作品列表、首页、个人中心数据、合集与候选 |
| `comics-actions.js` | 移动、相似推荐、详情、删除、批量删除、取消收藏、回收站、书签 |
| `comic-actions.js` | 单部作品的评分/书评/收藏/标签/进度/访问/封面/刷新/习惯/重抓元数据 |
| `library.js` | 书库根目录浏览、选择、预览、添加、刷新扫描 |
| `duplicates.js` | 重复作品检视库的清单、比对、编辑、自愈、删除/移动/还原/替换 |
| `history-failed.js` | 阅读历史与抓取失败库 |
| `library-nav.js` | 左侧书库导航排序/显示名/层级/属性/定位 |
| `forward.js` | 转发压缩包列表、创建、内容、删除、定位 |
| `library-ops.js` | 书库目录移动、移除书库、清理缺失书库与失联记录 |
| `tags.js` | 收藏夹、书架标签、固定标签、无效标签库、标签重命名/建议/清理 |
| `settings.js` | 代理设置与 `/api/settings` 保存 |
| `backgrounds.js` | 背景图片与历史背景的上传/读取/删除/清理 |
| `integrations.js` | 禁漫账号、抓取窗口、剪贴板/元数据导入 |

原 `src/api-shared.js` 已按领域拆到 `src/services/`（P2）：`backgrounds`（设置投影与背景/窗口）、`bundles-service`（合集领域服务）、`read-models`（bootstrap/列表/搜索/详情读模型）、`import-edit`（抓取落库/导入/手动编辑）、`media`（/media、/thumb、文件选择）、`file-url`、`startup`（启动自愈与旧数据迁移）。路由与 `src/api.js` 直接引用这些服务；`src/api-shared.js` 仅保留 170 键兼容门面（装配重导出，`require` 不写盘）给插件与旧引用。`src/api.js` 对外仍只导出 `handle / serveMedia / serveThumb` 与插件使用的 `helpers`，`server.js` 和插件无需感知拆分。

独立的后端共享子模块（不依赖 api-shared，供各业务模块直接引用，避免循环依赖与重复实现）：

| 子模块 | 职责 |
| --- | --- |
| `src/recycle-path.js` | 回收站有效路径与可读性唯一权威：`RECYCLE_DIR`、`inRecycleDir`、`inRecycle`、`readableDirOf`、`canRead`、`localPathOf`、`effectiveCoverOf`（回收站封面按相对路径映射到 delete/，失败退回目录第一页）。 |
| `src/fsmove.js` | 文件夹搬运公共实现：`uniqueDest` 重名落点、`moveFolderSync` 同步搬运、`moveFolderAsync` 异步搬运（走 libuv 线程池，失败清理半成品）。归档 / 失败库 / 回收站 / 书库整体移动 / 重复检视库全部引用它，不再各自复制。 |
| `src/bundles.js` | 合集成员归属规则唯一实现：`attachByIds/attachMember` 写 `inBundleId` 并置 `duplicateHandled=true`（不抢其它合集的成员）；`detachByIds/detachMember` 只清指向该合集的 `inBundleId`、保留 `duplicateHandled`。手动建集/编辑/解散、导入合集、自动合集、store 删合集/删成员都只调它。 |
| `src/scanner.js#collectPagesAsync` | 页收集的异步版，与同步 `collectPages` 共用 `imageNames/subDirNames/buildPages` 规则（同层图片→正篇，否则子目录按自然序分章节），只差读盘方式。 |
| `src/folder-naming.js` | 本地文件夹命名规则唯一权威：`folderNameOf(完整原标题, 禁漫号)` = 「完整原标题_禁漫号」；完整原标题保留站点标题/压缩包名里的全部括号段不做降噪，只归一空白并做 Windows 安全化；标题过长只截断原标题部分，`_禁漫号` 后缀绝不被截掉；标题已带 `_禁漫号` 不重复追加。刷新/解压压缩包、单部抓取、批量抓取、添加书库自动抓取、详情编辑改名全部经此函数，禁止别处手拼。 |
| `src/title-noise-memory.js` | 标题降噪记忆与疑问清单唯一归属（2026-12-23）：`api-shared.js#renameComicFolderForFetched()` 每次抓取到完整原标题都调用 `record()`，把「完整原标题 → 降噪显示名」记入 `data/title-noise-memory.json`（按原标题去重、重复抓取累加 count）；严格模式拿不准（显示名为空）的标题另写 `data/title-noise-doubts.json` 并导出可读 `data/标题降噪疑问清单.txt`，抓取流程不中断；`stats()/getDoubts()/getEntries()/flush()` 供批量状态、`GET /api/metadata/title-noise` 读取。只记录与反馈，不参与降噪计算、不改作品库字段；测试用 `create(dataDir)` 隔离。 |
| `src/author-tags.js` | 作者标签拆分规则唯一权威：`splitAuthorTag()` 把「社团(作者)」拆成两个独立作者标签；整条作者名被括号包住时去掉括号只留作者名（全角/方括号/【】同样处理），括号内并列多个作者拆开，首尾孤立/残缺括号剥除；`normalizeAuthorTags()` 拆分并按 `nameKey` 去重保序（最多 10 个）；`normalizeAuthorTagsForTitle(list, titles, max)` 在此基础上用完整原标题的 `[社团 (作者)]` 段把被空格拆开的连续碎片合并回完整名（如 `Heavy`/`Bunny`/`Addiction` → `Heavy Bunny Addiction`；社团/作者名里的空格属于名字本身，绝不按空格拆人），供 `renameComicFolderForFetched`（显示名与降噪记忆）、`applyMetadata` 写回作者与 `title-noise-memory#record` 共用；`extractAuthorPairs()` / `fillAuthorsFromTitle()` 从完整原标题的 `[社团 (作者)]` 段给作品补上缺失的另一个独立标签（只补作品已认识其一的、尊重排除名单、不登记等效）。只处理 `authors` 字段，保守跳过并列多作者分隔符、期号/纯数字内层与嵌套/残缺括号。`store.canonicalizeList('authors', …)`、抓取写入 `applyMetadata()` 与启动迁移 `normalizeLegacyAuthorTags()` 都只调用它。 |
| `src/cancel.js` | 进程内可取消操作令牌唯一权威（2026-12-23）：`createToken()` 生成令牌、`POST /api/cancel {token}` 调 `cancelToken()` 标记取消并立即触发 `onCancel()` 挂接的中断回调（AbortController.abort / jmWorkerFetch.cancel）、`isCanceled()/canceller()` 供分片循环检查、`releaseToken()` 收尾释放、`cancelError()` 生成带 `canceled:true` 的取消信号。占用体积 `folderStats` 异步分片、刷新 `/api/library/refresh`、批量抓取 `/api/metadata/batch-cancel` 全部共用；取消时跳过依赖完整扫描的失联检测/合集清理，只落盘已完成作品。 |
| `src/search-query.js` | 搜索查询唯一权威（2026-12-23）：`normSearch/queryTerms/searchHay` 与 `parseSearchQuery/matchSimple/matchComplex` 全本地解析与匹配，索引按 `store.revision` 失效。运算符号仅 `/` 与 `+`（普通标点不算）：无运算符号 → 简单搜索（全字段多词 AND，原行为不变）；含运算符号 → 复杂搜索，`/段` 按 `store.canonicalKey('tags', ...)` 精确匹配标签（含别名与合集继承标签），无 `/` 段只用 `titleHay`（title / 双语 altTitle / folderName，只搜本地文件夹标题名，不扫元数据），`+` 表示交集。只依赖 `util`/`zh-convert`/`tag-normalize`，`store` 显式传入避免与 `api-shared.js` 循环依赖；`queryComics` 与旧签名兼容包装均委托此模块。 |
| `src/split.js` | 作品文件夹「切分」唯一实现（2026-12-23）：把平铺图片的作品目录按话拆进子文件夹（一话一个子目录），供 `scanner.collectPages` 直接派生 `chapters`。`planFolder(dir, {strategy:'firstPage'|'counts', …})` 只读生成计划：`firstPage` 按 `_001.<ext>` 后缀定位每话第一页（第 1 话前的封面等前置图归第 1 话），`counts` 按用户逐话报的页数累计（末项可写 `剩余`/`rest`，合计必须等于图片总数）；`executeSplit(plan)` 校验计划连续覆盖全部图片、目标子目录不存在/不重名/不越界，先写 `data/split-manifests/<id>.json` 移动清单再逐话 `mkdir + rename`（只动图片、保留原文件名、非图片文件留存原位），中途失败按逆序回滚已搬文件并清理新建空目录；`undoSplit(id)` 按清单还原图片回根目录、删空话目录并标记 `undone`。只改磁盘并返回结果，不读写书库记录（调用方切完调 `collectPages` 刷新该作品 `cover/pageCount/chapters`）。 |
| `src/data-backup.js` | 数据自动备份（滚动快照轮转）唯一权威：`backupRoot()` 默认 `Documents/IceDayBackups`（`ICEDAY_BACKUP_DIR` 可覆盖）；`createSnapshot()` 把 `library.json` + `user.json` 复制到临时目录并校验 JSON 有效后才改名为 `YYYYMMDD-HHMMSS` 快照目录，保留最近 5 份（`DEFAULT_KEEP`），`pruneSnapshots()` 只删除匹配快照命名的自家目录；`hasSnapshotOn()` 供 store 判断当天是否已有快照；`latestValidSnapshot()` 供损坏恢复找最近一份有效备份。写盘本身（fsync + 回读校验 + Windows rename 重试/回落）与启动恢复接线归 `src/store.js`。 |

`src/plugin-manager.js` 统一管理 `plugins/` 下的插件包：扫描 `plugin.json`、维护 `data/plugin-state.json` 的加载状态、读取前端资源、懒加载后端 handler，并把非 `/api/plugins*` 请求按「已加载插件」依次分发。已安装插件目录存在即存在；是否加载由 enabled 控制（缺省加载）。删除会移除整个插件目录、对应 zip 与状态记录。`src/plugin-disclaimer.js` 是三语免责声明的唯一来源与同意记录（`data/plugin-consent.json`）读写方，`install()` 与 `setEnabled(id, true)` 在未同意时返回 403；`src/changelog.js` 解析项目根目录的 `CHANGELOG.md`（按 mtime/size 缓存），供「关于 IceDay → 功能介绍」离线读取。

### 3.2 响应约定

- 成功：`sendJson(res, 200, body)`；业务失败多为 `400 { error }`，缺失 `404`，批量冲突 `409`。
- 前端 `api()` 把 `!r.ok` 转成 `throw new Error(j.error || '请求失败 <status>')`，所以后端只要给 `error` 就能在界面上显示。
- 无鉴权；服务只绑定 `127.0.0.1`。

### 3.3 性能与缓存设计

| 机制 | 位置 | 说明 |
| --- | --- | --- |
| `store.comic(id)` 惰性 Map 索引 | `src/store.js` | 约 20x 查找提速；`upsertComic()` 失效索引 |
| `facets/stats` 按 `_rev` 缓存 | `src/store.js` | 数据不变不重算标签云与统计 |
| `queryCache` 按 `_rev + 查询条件` 缓存 | `src/api-shared.js` | 翻页/切视图不重排 2500+ 条 |
| `saveSoon()` 节流写盘 | `src/store.js` | 阅读进度高频写只改内存，1.2s 后合并落盘；关 reader 时 `/api/flush` 立即落盘 |
| `alignedRanges()` 整行分页 | `src/api-shared.js` | 页码按「列数 × 行数」切，除末页外都是整行 |
| `queueThumbs()` 缩略图异步队列 | `src/thumbs.js` | 当前页优先生成，不阻塞列表响应；`/thumb` 缺缓存时只排高优队列并回退原图，**绝不在请求里同步 `makeThumb()` 解码大图**（一屏几十张会打满主进程）；带合法 `v` 指纹且命中新鲜缓存的 `/thumb` 走 `immutable` 强缓存，重复打开列表不再发条件请求 |
| Fisher–Yates 随机洗牌 | `src/api-shared.js#sortComics` | 换一批等概率；旧的 `sort(() => Math.random()-0.5)` 比较器不一致，分布偏向原顺序 |
| `compactExcludedMeta()` 一次性瘦身 | `src/store.js` | 旧版把全局无效标签抄进每部作品的 `excludedMeta`（本机 258851/258863 条、约 4.7MB）；启动时只删「同字段同名且与 `ignoredTags` 重合」的登记，保留用户单独删过的值，改动前留 `.excluded-compact.bak` |
| 批量抓取合并落盘 | `plugins/JMComic-Tag-Skill/batch.js` | 每 1.5s 写一次，结束强写；失败名单收尾统一重写 |

---

## 4. 前端架构（`public/js/` + `public/app.js`）

前端不使用打包器，但不再是单文件：`public/index.html` 按依赖顺序用普通 `<script>` 加载 `public/js/*.js`，最后加载 `public/app.js` 启动。所有脚本共享全局作用域（函数/常量直接用全局名互相调用），因此新增模块时只需把文件加入 `index.html` 且保证依赖在前；无需 import/export。

| 前端模块（`public/js/`） | 职责 |
| --- | --- |
| `core.js` | 基础层：`$`/`esc`/`api` 请求、Toast、耗时遮罩、SVG 图标、全局 `state`、`visibleMeta` 等共享工具 |
| `plugins.js` | 插件运行时：拉取 `/api/plugins`、查询启停状态、按顺序加载启用插件的 frontend.js |
| `plugin-disclaimer.js` | 抓取插件三语免责声明弹窗：`ensurePluginDisclaimer(id)` 按需拉取 `/api/plugins/disclaimer`，滚动到底检测、语言切换置灰、确认后 `POST /api/plugins/:id/consent`；下载（`ui-events.js`）与勾选加载（`settings-events.js`）入口接入，取消不发起后续请求 |
| `routing.js` | bootstrap、hash 路由、返回栈、详情草稿离开确认、左侧导航与标签渲染 |
| `appearance.js` | 窗口档位、每行列数、导航模式、两区背景（内容区/导航栏）应用、分页与首页数量、背景保存 |
| `render.js` | 主渲染器、作品卡片、懒加载封面队列、缩略图回填 |
| `views-home.js` | 首页/书库/合集/搜索/文件夹/历史/转发等列表视图 |
| `duplicates.js` | 重复作品检视库全链路：检视库判断 `isDupFolder`、列表卡片 `dupCard`、专用选择栏 `dupSelectBar`、批量移回 `restoreSelectedDuplicates` / 批量删除 `deleteSelectedDuplicates`、比对、编辑、预览、还原/替换/删除；回收站与书签视图 |
| `profile.js` | 个人中心与资料编辑 |
| `detail.js` | 作品详情、书评展示/编辑、详情刷新、清空阅读进度 |
| `recommend.js` | 相似推荐的稳定分批抽签算法与推荐视图 |
| `detail-edit.js` | 详情编辑模式：封面旋转/镜像/宽度、标签批量删除 |
| `carousels.js` | 详情推荐轮播与合集分册轮播 |
| `modals.js` | 通用弹窗、确认框、标签选择器 |
| `library-actions.js` | 书库动作（删除/回收站域）：删除决策弹窗、取消收藏、移入回收站、详情移动收藏夹；经 `window.IceDay.actionsDelete` 暴露删除域函数 |
| `actions-import.js` | 书库动作（导入域）：添加菜单、路径导入与结果汇总、重复作品清单移入检视库；`window.IceDay.actionsImport` |
| `actions-bundle.js` | 书库动作（合集域）：合集制作/编辑弹窗、分册候选搜索、拖拽排序、保存与解散；`window.IceDay.actionsBundle` |
| `selection.js` | 通用多选模式批量操作（移动/删除/做成合集/压缩转发）、失败库选择栏、转发页、回收站操作；检视库专用栏与动作为 `duplicates.js` 公开函数，由 `updateSelectionUI` / `deleteSelected` 分发调用 |
| `drag.js` | 卡片/导航项/标签拖拽 |
| `nav.js` | 抓取失败库、书库右键菜单、文件夹导航动作、框选 |
| `backgrounds.js` | 阅读背景与颜色选择器、历史背景、各区域背景预览 |
| `settings.js` | 设置页：快捷键、标签库设置（无效/合并/相似三页）、插件包列表（加载/删除）、设置分类与二级页 |
| `about.js` | 「关于 IceDay → 版本信息」浅色卡片页面（自有 `ver-row-*` 样式，不耦合设置页 `.set-row-*`）：版本展示、功能介绍（读取本地 `CHANGELOG.md`）、版本更新检查（GitHub 最新 Release）、清理缓存（`/api/cache`）；年度报告入口由 `ABOUT_YEAR_REPORT_ENABLED=false` 隐藏并拦截 `report` 子页（代码保留） |
| `year-report.js` | 年度报告 12 页翻页（进度条/步骤名/翻页动效）与「统计数据」子页 |
| `reader.js` / `reader-crop.js` / `reader-ui.js` | 阅读器核心（习惯/自动阅读/缩放/滚动/翻页）、自动裁剪白边、界面与书签/顺序阅读 |
| `ui-events.js` | 全局 UI 事件：焦点刷新、滚轮、全局点击事件委托 |
| `fetch-tools.js` | 剪贴板导入、代理、禁漫账号、抓取窗口、批量抓取状态 |
| `settings-events.js` | 设置页/全局输入事件 |
| `search.js` | 搜索历史与搜索框联动；搜索框里打出 `+` 或 `/` 输入标签时，下拉从搜索历史切为「标签推荐」（`GET /api/tags/recommend`，常看优先，点选只填入不搜索、不写历史） |
| `keyboard.js` | 键盘导航模式 |
| `public/app.js` | 最后加载的启动入口：窗口事件、退出确认、hashchange、滚动节流、悬浮导航、`bootstrap()` |

### 4.1 全局状态 `state`

无构建的多脚本状态机，所有模块共享 `core.js` 声明的 `state`。核心字段：

- 视图：`view / comicId / tag / tagField / q / sort / folderPath / collectionId`
- 数据：`boot / home / comics / detail / profile / recycle / bookmarks / recommend / failed`
- 分页：`page / pages / total / pageMemory / pendingResume / restoreScroll`
- 导航：`backStack[] / recReading / recLast / recReturn`
- 交互：`selectMode / selectKind / selected / bundleDraft / showAllTags / sidebar`
- 阅读器：独立在 `reader` 对象与 `readerZoom / autoRead / seqMode` 等模块级变量中。

### 4.2 视图与路由

`location.hash` 支持：

```
#home  #library  #favorites  #bookmarks  #profile  #settings
#tag/<field>|<tag>       （field 省略按 tags）
#detail/<comicId>
#folder/<encodedPath>
#collection/<collectionId>
#recycle  #failed
```

- 搜索词**不写 hash**，刷新后不会恢复关键词，避免误判。
- `go(view, extra, noHistory)` 是唯一导航入口：重复导航不压栈；历史里绕回的界面直接截断中间栈；离开详情前拦截未发表书评；分页前后保留页码与滚动位置。
- 书评草稿按作品归属：`state.reviewDraftFor` 标记当前 DOM 的 textarea 属于哪部作品，`render()` / `refreshDetail()` 只从匹配的作品收拢草稿；换作品、发表成功、确认离开都走 `discardDetailDraft()` 连 DOM 一起清空，避免草稿串到下一部作品或已发表仍提示未发表。
- `render()` 用 `renderToken` 丢弃过期异步结果；按 `state.view` 分支取数据并 `content.innerHTML = viewXxx()`；末尾统一恢复滚动、插入分页/返回/进度恢复提示、重绘左栏标签。
- **列表/首页滚动性能**：`card()` 封面只写 `data-src` + `decoding="async"`，`setupCoverLoading()` 用 IntersectionObserver（`root=#content`、上下左右各提前 200px，横向轮播也预载）把进入视口附近的图排进低并发队列（`COVER_MAX_ACTIVE=3`），避免原生 `loading="lazy"` 一次放出几十个 `/thumb` 请求、在主进程里同步解码大图生成缩略图导致下滑掉帧；滚动期间 `body.is-scrolling` 关掉卡片 hover 的阴影/位移/按钮淡入过渡，停稳 100ms 恢复。翻页（`appearance.js#gotoPage`）与窗口跨档重绘都调 `render({ reuseDom: true })`，同 `data-card-id` 卡片节点直接复用。列表横版封面也保持 220px `/thumb` 缩略图，不再换成 `data-full` 原图（详情页仍直接展示 `coverFullUrl` 原图），缺缩略图时由前端回填 220px 缓存。**凡是重建 `#content` 的路径（`render()`、`refreshDetail()`、首页增量追加）都必须再调一次 `setupCoverLoading()`**，否则新卡片停在 `data-src` 上全是空白封面。在途项由 `coverInFlight` Set 跟踪：节点被重绘摘掉或 8s 超时即释放名额，避免 3 个并发位被永久占住。

### 4.3 事件模型

- 全局 `document.addEventListener('click', ...)` 事件委托，`e.target.closest(...)` 匹配带 `data-*` 的元素。
- 按钮、chip、导航项等可点控件统一 `user-select:none`，点击时清掉残留文字选区；只有键盘 `:focus-visible` 保留轮廓，避免鼠标点完出现灰底“已选中”假象。
- **新增可点元素必须把其 `data-*` 加进 selector**，否则会误命中父元素（例如合集标签的 `data-bundledel` / `data-bundleedit` 必须优先于父级 `data-searchtag`）。
- 弹窗统一走 `modal()/closeModal()/askConfirm()/promptModal()`，`#overlay` 承载。
- 快捷键在全局 keydown 处理，`hotkey*` 设置按 `e.code` 组合匹配。

### 4.4 阅读器状态机

`openReader(id, page = null, opts = {})`：

- 不传 `page` 时从 `comic.progress` 续读；显式 `0` / `-1` / 书签不受影响。
- `reader = { comic, index, ... }`；`show(i)` 负责重排与页码更新；`maybeProgress()` 上报 `/api/comics/:id/progress`。
- 阅读习惯来自 `src/habits.js` 的 6 种组合（`1/2` 页 × `ltr/rtl/down`），作品 `habitId` 优先于 `settings.defaultHabitId`。
- 两种舞台：
  - 普通模式：`#rPages` 纵向胶片 / 双页排布，`animateTo()` 平滑滚动，`down` 方向连续滚动。
  - 书卷模式：`bookMode`，`renderBookStage()` / `animateBookFlip()` 用 6 段关键帧 + `translateZ` 做 3D 翻页；收尾顺序必须是 `done() → remove → cancel`，末段保持 `translateZ(7px)` 防 z-fighting。
- 自动阅读：`autoRead.on` + 定时器；任何用户操作走 `onAnyUserAction()` 立即停止。
- 合集顺序播放：`startBundlePlay()` / `seqGo()`，读到末页自动接下一部，退出时回到合集详情；默认从 `bundle.bundleProgress`（由分册进度派生的上次读到第几部）续读，该首部沿用自身页进度，显式传 `0`（从头开始）/ 选集则从第 1 页进入；单独从某分册详情阅读时也会自动补上所属合集的顺序上下文，读到末页同样接下一部。

---

## 5. 功能链路（端到端）

### 5.1 书库添加与刷新

1. 顶栏「+ 添加」→ `openAddMenu()` → 原生对话框 `/api/fs/pick-folder|pick-file` → `importPath()`。
2. `/api/library/preview` 用签名缓存扫一次并创建会话（返回 `sessionId`），不再弹重复询问；`/api/library/add` 交给 `import-pipeline` 的管道-过滤器：`discover → validate → archive → transform → persist → finalize`，阶段只经 `ctx` 通信、独立 try/catch，单阶段失败记入 `stageErrors` 并继续。
   - `discover` 直接复用预览结果，避免第二次全量 `collectPages()`；`archive` 逐包 `extractArchive()` → 抓号 → 抓名 → 重命名 → 入库，失败只记状态、不拖垮其他作品；原包在 `finalize` 落盘成功后才删，避免写盘失败时数据与原包双失。
   - `transform` 构造 `comicFromEntry()`、可选 `enrich()`（默认关闭，且需 `JMComic-Tag-Skill` 显式启用；禁漫抓取成功后目录会改名「作品全名_禁漫号」，这里同步扫描条目 `e` 的路径/封面/章节与 `processedDirs`，预览与断点续跑沿用新路径）；回收站同路径恢复原记录；同名/同号重复一律跳过，留给导入后的检视库清单统一处理（只移动不删除）。
   - `persist` 只改内存（`upsertComic(deferred)`），`finalize` 清无效标签、同步自动合集、应用作品数据（固定 `data/works-meta.json` + 启用中的书库根与本次新增根目录里发现的作品数据文件）后**整批只调一次 `store.save()`**；`data/import-checkpoint.json` 原子记录阶段/已处理目录/熔断与取消标志，支持断点续跑。
   - 联网兜底一次失控（403/验证页/超时）即置 `ctx.onlineDisabled`，本次后续作品与压缩包全部跳过联网，降级为纯本地元数据。
3. `/api/library/refresh`：先对所有书库根 `listArchives()` 并 `importArchive()`（自动解压新丢进来的压缩包、抓取改名、入库/归入失败库，原包按添加时规则删除）；再预建 `byId/byPath/byKey` 索引；认领改名文件夹（`byPath` 防重复记录）；同步页数/封面/章节；磁盘消失的标 `lost`；顺带 `healDuplicates()`；整批只写一次盘；末尾调用 `applyWorksMeta(store, { roots })` 应用作品数据（结果写入 `worksMeta` 并单独落盘）。
   - **书库根作品数据自动读取**（`src/works-meta.js`）：除固定入口 `data/works-meta.json` 外，刷新与添加文件夹时发现每个启用书库根目录下的根级 `*.json`（任意命名，靠内容识别）与 `作品数据 / 作品元数据 / works-meta / works-data` 等子目录里的 `*.json`，内容为加密作品数据包（外层 `kind:'chaste-workdata-enc'`，AES-256-GCM 认证加密，解密后内层 `kind:'chaste-workdata'` 且 `items` 为数组）且校验通过才加载；匹配沿用 `folderName → 唯一 code → 唯一 title`，只补空/追加（不动已有标签顺序、本地 path/进度/收藏，尊重无效标签与排除名单），幂等；拆分包里 `partial:true` 的跨组合集按标题合并成员后再重建（与同名完整合集取并集）；按 大小+mtime 缓存解析结果，无关/损坏 JSON 静默跳过；**旧明文作品数据和校验失败（被篡改/损坏）的文件一律跳过**，记入 `worksMeta.warnings` 并在刷新汇总/添加提示里显示（`skipped` 计数），防止用明文替换密文绕过校验；只读浅层不吃大书库扫描性能。
4. 增量扫描：`data/library.json` 的 `scanIndex` 按目录路径存 `{stamp}`；`folderStamp()` 用目录自身 + 一层章节子目录的 `mtimeMs` 做签名，只 `stat` 不读图片。签名与缓存一致且记录仍在时，`scanRoot()` 直接复用已有 `cover/pageCount/chapters`（`entries[].cached=true`），跳过 `collectPages()` 的逐页 readdir + 自然排序；图片增删改会改变目录 mtime 触发重扫。刷新结果 `cached` 即略过数，前端提示「略过未变化 N 部」。缓存按库根隔离替换，某库扫描失败只保留该库旧签名。
5. 耗时交互：前端 `withBusy(promise, text, immediate, onCancel)` 包住「添加」的 `preview/add/bootstrap` 与「刷新」的 `refresh/bootstrap`。超过 400ms 才显示 `#busyOverlay`（整页 `backdrop-filter: blur(6px)` + 屏幕中心 CSS 转圈），小库瞬时完成不闪动画；并发时用 `busyDepth` 计数，短任务先结束不提前收起遮罩。导入时可点「取消导入」→ `/api/library/import/cancel` 置检查点标志，阶段间/逐本前检查，已写数据保留、下次同路径续跑；退出确认卡 z-index 10001 盖过遮罩 10000，加载中也能退出。

### 5.2 元数据抓取与失败库

1. 统一改名规则（2026-12-22 二次收口）：任何禁漫抓取/刷新解压/添加书库成功后，本地目录都改成「完整原标题_禁漫号」——完整原标题原样保留站点标题里的社团/作者/汉化组等括号段，只做空白归一与文件系统安全化，规则唯一实现在 `src/folder-naming.js#folderNameOf()`；界面显示标题另经 `displayTitleOf(title, code, authors, {strict:true})` 按作者段降噪为作品名，二者不再混用同一个清洗步骤。所有抓取入口统一经 `api-shared.js#renameComicFolderForFetched(c, remote)`：目录名取 `remote.title` 完整原标题，显示名取降噪结果，交 `renameComicFolderToTitle()` 落地（ID 不变、书签/合集/书评引用不受影响）；没有禁漫号/没有原标题/合集本体/失联/应用保留目录自动跳过；目标同名沿用 `uniqueDest` 加 ` (2)`；改名失败只记日志不影响元数据。站点解析 `pickTitle()` 保留完整原标题（`normalizeSiteTitle()` 只去站点前后缀），不再在解析阶段提前降噪。所有抓取入口（详情页单部、批量待抓取/失败库/全库重抓、添加书库 `enrich()` 自动抓取、压缩包 `importArchive()`）都走这一入口；入口内还会调 `title-noise-memory.js#record()` 记降噪记忆、拿不准的标题写入疑问清单（见 `src/title-noise-memory.js` 行，不影响抓取）。
   - **标题段判定（2026-12-23 增补，同日 09:25 修正）**：刊物期号属于作品名的一部分（用户约定）——`[作品名(COMIC X-EROS #37)]`、`[作品名(2024年3月号)]` 这类「作品名(期号)」括号段整段（含期号括号）作为标题候选，不再当「社团 (作者)」作者段降权、也不剥掉期号（`scanner.js#ISSUE_INFO_RE/isIssueInfo/hasResidualBrackets`；`displayTitleOf()` 严格模式允许作品名后带刊物期号括号，其余残留括号仍判不可信）。例 `[愛上陸][ヨゴレタカノジョ(COMIC X-EROS #37)]_26283` → 作者段 `愛上陸` 排除，显示名 `ヨゴレタカノジョ(COMIC X-EROS #37)`。严格模式显示名若与作者名相同则判为不可信（返回空、保留原标题并记入疑问清单）。
   - **标题段判定（2026-12-22）**：`scanner.js#pickTitleFromName(raw, code, { authors })` 用括号分词器切段——含「汉化/漢化/翻译/翻譯/翻訳/中文」等字样的括号段是汉化组/翻译说明忽略；`(C79)/(C104)` 等批次号、`R18`/`DL版`/`オリジナル`/`同人誌`等分级版本噪音忽略；嵌套括号段（如 `[1787 (マカロニandチーズ)]`）或与抓取到的 `authors` 归一化后匹配的括号段判为作者/社团段排除；括号外主标题优先，没有时取剩余括号段最长者。例：`[古月个人汉化] (C79) [1787 (マカロニandチーズ)] R18 (パンティ&ストッキングwithガーターベルト)【中国翻訳]1196139` → 作者 `マカロニandチーズ`，作品名 `パンティ&ストッキングwithガーターベルト`。纯数字段仅过滤 5~9 位编号形态，标题内「2」「2015」等数字保留；**开头独立的 1~4 位数字视为期数/序号剥掉**（如 `41 母さんは…`、`(41)`、`[88]`、`(IDOL STAR FESTIV@L 13)` 里的数字不得进入标题，`stripLeadingIndexNumber()` 同时用于 `displayTitleOf()` / `cleanFetchedTitle()` / 括号段落兜底；末尾数字如 `ハメられたがり 2`、紧贴文字的数字如 `20年分…` 不受影响）；手工标题（`options.manual`）不做括号解析。
2. 单部（由 `JMComic-Tag-Skill` 插件后端提供）：`/api/comics/:id/fetch-metadata` → `fetchOnline(code, settings, {strict,force,retry})`。抓取成功后写标签/作者/人物/简介，`renameComicFolderForFetched()` 同时把 `c.title` 写成降噪后的作品名、把目录改成「完整原标题_禁漫号」，返回 `renameNote` 供前端提示；站点改号时用新编号拼目录名。详情编辑改名的展示名也统一按此约定（显示仅作品名，文件夹才带编号），但手填标题保留原意不做括号解析。
3. 批量：`/api/metadata/batch-fetch` 按 `scope` 分三路 → `startBatch(batchPending())`（待抓取，写完整元数据）、`startFailedRetry()`（失败库，写完整元数据）、`startBatch(batchAllTargets(true), 'all')`（**全库重抓只做两件事**：按「完整原标题_禁漫号」重命名本地文件夹 + 更新降噪后的 `title`，**不写回**标签/作者/人物/原作/简介/封面/来源/抓取时间等任何现有元数据，也不改 `code`；手动标注作品也一并处理但保留其手工标题；失败不进失败库；scope=all 开跑前先只读 `hasLogin()` 检查禁漫登录 Cookie（不关窗/不导航/不刷新），未登录返回 `started:false, needLogin:true` 提示先登录，避免整批失败误写断点；批量结束/取消**不再关闭抓取窗口**，保留登录态，手动关闭走 `/api/browser/close`）；待抓取/失败库成功后照常 `applyFetched` 写回完整元数据并调用 `renameComicFolderForFetched()` 改名——改名与 scope/来源无关，抓到元数据写完就改（不再只限 `archiveImported`，全库重抓、待抓取、添加/刷新自动抓取都改），拿不准作品名时严格模式返回空显示名（不改 `c.title`），本地目录仍按「完整原标题_禁漫号」改名；批量状态返回 `renamed` 计数、`recent` 附带「已重命名：目录名」，前端完成提示与状态汇总展示改名数。`batchPending()` 只按「还没抓到元数据 / 抓到但标题仍是纯禁漫号」判定，与 `archiveImported` 无关：压缩包导入件在添加/刷新书库时已解压+抓取+改名，失败件直接进失败库由失败库重抓处理；`applyMetadata()` 只覆盖「看起来像禁漫号」的标题（不碰用户自定义名）；抓取成功且非手工标题（`metaSource!=='manual'`）时同步纠正 `title`，手工标题保留用户命名（目录仍按抓取结果改名）。
3. **命名核心原则（宁可少命名，不要错命名）**：自动改名/写回标题走严格模式（`pickTitleFromName(..., {strict:true})` + `displayTitleOf(..., {strict:true})` + `cleanFetchedTitle()`）——只接受括号外主标题，或「已识别并排除作者段后唯一可信的括号标题」；出现多个不同候选、只有作者/社团块、解析后仍带括号/纯数字/站点名/纯翻译词时，一律放弃覆盖界面显示标题：本地目录仍可用完整原标题安全命名（`folderNameOf` 不依赖降噪结果）（`renameComicFolderForFetched` 返回 `name:''`，`applyMetadata` 跳过写入）。扫描展示仍用宽松模式（`parseFolderName`），仅影响界面显示，不影响磁盘命名。
4. 添加书库/刷新扫描：`src/metadata.js#enrich()` 在禁漫抓取成功后调用同一改名入口，并把非手工 `comic.title` 同步为新解析的作品名；`applyMetadata()` 的站点标题清洗复用 `cleanFetchedTitle()`（带括号时走 `pickTitleFromName` 并传 `meta.authors`）。
5. 作者标签拆分（2026-12-22 修正）：站点返回的 `authors` 与历史数据常把「社团名(作者名)」写成一条（如 `ディオゲネスクラブ(灰川ヘムレン)`），但社团名与作者名是两个独立身份，合在一条会导致作者标签与合集成员并集对不上。拆分规则唯一实现在 `src/author-tags.js`：`splitAuthorTag()` 把 `A(B)` 拆成 `A`、`B`（整条被括号包住的 `(A)` 去掉外层括号），保守跳过并列多作者分隔符（`、,，/／×＋+&＆`）、纯数字/期号内层、嵌套或残缺括号脏写法；`normalizeAuthorTags()` 拆分后按 `nameKey` 去重保序、最多 10 个；`normalizeAuthorTagsForTitle()` 再按完整原标题 `[社团 (作者)]` 段把被空格拆开的连续碎片合并回一个完整作者（括号别名一律剥净，社团名带空格整体保留，不按空格拆人）。抓取/存量迁移还会用 `extractAuthorPairs()` + `fillAuthorsFromTitle()` 从完整原标题的 `[社团 (作者)]` 段补全作品缺失的另一个独立标签（仅当作品已认识括号段中的一个名字，两个都不认识时不补，尊重 `excludedMeta.authors`，不登记等效）。写入统一入口 `store.canonicalizeList()` 对 `authors` 先拆分（抓取 `applyMetadata`、手工 `/meta`、`/bundleMeta`、作品包导入、合并改名均经过它）；存量旧数据由 `store.normalizeLegacyAuthorTags()` 在启动时幂等迁移，只动 `authors` 字段。原 `author-aliases.js` 把标题 `[社团 (作者)]` 误判为同一作者双名字去补全并登记等效，已于 2026-12-22 删除，抓取不再自动补全/登记；`equivalentTags` 机制保留供已有真实同写法与「相似标签」页查看/解除。
5. `src/metadata.js` 的 `fetchOnline()`：
   - 站点地址多候选，成功过的本次运行内优先；
   - `/album/<code>` 直连 → 失败则站内搜索严格匹配禁漫号 → 再取详情；
   - **分集（章节）识别**（2026-12-22 实测修正）：禁漫的合集（album）页只显示合集名；章节页（`/photo/<id>`）`h1` 为 `合集名 | 第X話 分集名`，合集页章节列表 `h3.h2_series` 也是每话自己的「第X話 分集名」，而章节页 `<title>` 在部分合集里所有分话都复用首话名（站点自身的坑，不能当章节名）。页面脚本 `var series_id = 合集号;`、`var sort = 第几话;` 给出归属；**独立单本的 `series_id` 为 0**，合集内分集（含首话）`series_id` 非 0。合集首话的禁漫号等于合集号本身（如 1439022 既是合集号又是第 1 话），不能因 `series_id === 自身` 就当单本——`tryOneBase()` 在 `/album/<id>` 返回 album_missing、canonical 与请求号不同（站点把分集号导到所属合集），或 canonical 等于请求号但合集页章节列表有 ≥2 话且包含本号时，都调 `probeChapterPhoto()` 请求 `/photo/<id>` 并按分集返回：保留原禁漫号（不改 code、不写 `redirectedFrom`）、`albumId` 取 `series_id`（首话即自身）、`chapterSort` 取 `sort`、`title` 为 `分集自己的完整名字 - 合集名`：分集名原样保留站点在合集章节列表/h1 里给出的「第X話 分集名」（如 `第2話 Part 2`，不改写、不丢名字；只有名字没话序时用 `sort` 或章节列表顺序补「第N話 」前缀，如 `第2話 后篇`），后面拼 ` - 合集名` 作归属（如 `第2話 Part 2 - 萝莉碧池CG集 美由酱的暑假 前篇`）；标签取章节页 `keywords` 与父合集并集，作者/人物/原作/简介/合集名从父合集页补全并写入 `albumId/chapterSort/albumTitle`；章节页打不开时：canonical 被导走的情况抛业务错误交给登录通道/jmcomic 兜底，首话情况用合集页 + 章节列表兜底拼出分集字段，不退回成合集本体。普通单本（合集页无多话章节列表且 `series_id=0`）仍走原单本路径并由 `applyMetadata` 清掉分集字段。Python 兜底 `jmcomic_fetch.py:fetch_one()` 的旧判定（`series_id` 非 0 且不等于自身才分集）尚未按实测修正（本机未装 jmcomic，待验证后再改），但 `_chapter_result()` 的标题已同步为「分集自己的名字（缺话序补第N話） - 合集名」；
   - 严格校验页面身份：首页冒充详情页、Cloudflare 验证页、站点错误页都不能串名；
   - 403/429 走 `browserHtml()`：优先软件内 `fetch-window`，回退外部 CDP；
   - **直连第一次失败就并行启动本地 jmcomic 兜底**（`startJmcomicFallback()`）：Node 只维护**一个常驻 worker**（`python jmcomic_fetch.py --serve`，stdin/stdout 逐行 JSON 收发），域名探测与登录各做一次，之后每部只发一个 API 请求（1~2 秒）；直连先拿到数据时 `cancel()` 只让 worker 丢弃还没开始的请求（`discard`），不杀进程、不丢登录态。**绝不用 `spawnSync`**——站点被墙时一次调用要几十秒，会把整个 Node 事件循环（含页面请求）堵住。worker 空闲 3 分钟自动退出，账号改了自动重启，同账号登录失败/环境不可用后不再每部都白等一分钟。Python 解释器按 `python → py → python3` 逐个尝试并记住能用的（桌面端 PATH 与终端不同，`python` 可能是 Microsoft Store 空壳）。脚本内部先并发探测 API 域名、按可达和快慢重排、关掉 jmcomic 的自动换域名（换来的列表常含失效地址），并给每个请求加 10 秒硬超时；stdin/stdout 两端都显式 UTF-8（Windows 管道默认 cp936 会让中文标题变乱码）；无 Python/jmcomic 时静默跳过；
   - **登录态抓取（可选增强）**：设置里存了禁漫账号就把凭据通过环境变量（`ICEDAY_JM_USER/PASS`，不走命令行参数以免出现在进程列表）传给脚本，worker 启动时 `login_with_option_auth()` 登录一次，登录态 cookie 常驻在这个进程的客户端里，后续每部直接复用——以前每部单起进程要重新登录，几百部下来既慢又容易被站点当成异常。**登录只是可选增强、不是抓取前提**：登不上（VPN 不通 / 密码错 / 本机没 jmcomic）不再抛错短路，也不拦下整批，照常退回匿名 / 抓取窗口继续抓，只在批量状态的 `loginNote` 与状态栏记一句「本次未登录、部分字段可能缺失」，账号或网络恢复后再抓一次补齐。批量与失败库重抓开跑前 `optionalJmLogin()` 预检失败也照常开跑（预检结论由 worker 短路缓存，不会每部重试登录）；单部抓取的 `jmFail` 竞速已移除，不再因登录失败中断整部。设置页「测试登录」走 `POST /api/jm/login-test`，会清掉上次结论、强制重登一次；
   - **浏览器通道登录态**（不依赖 Python）：`testJmLogin()` 先查软件内抓取窗口——`fetch-window.loginState()` 用页面上的登出入口（`sign/out`、`<a>登出</a>`）判定（2026-12-23 起严格只读：不新建/不关闭窗口、不调用 `loadURL` 导航或刷新；窗口没开时只读默认 session Cookie，仅窗口已打开且同主机时读当前页 HTML，绝不打断用户正在登录/已登录的窗口）；读不到可靠页面痕迹时才看本机 session 的 **IPB 登录凭据 `ipb_member_id`（非 0）**（`judgeLoginCookie()`），`ipb_pass_hash` 只作佐证（登出后可能残留为 0）。**`igneous` / `avs` 是站点反爬签名 Cookie，匿名访问也会下发，绝不能当登录凭据**——早期把它们算进白名单，导致窗口未登录也报「登录态可用：已通过 Cookie 确认」。判定为已登录时返回 `{ ok, via:'browser', note }`，`note` 说明依据（页面/ Cookie），不再因为 `No module named 'jmcomic'` 报「登录失败」。直连是匿名的、站点不给未登录用户显示作者/人物/原作：直连结果缺作者且抓取窗口开着并已登录时，`browserDetailFor()` 用窗口再取一次详情页并 `mergeMeta()` 合并。Python 侧「没有 jmcomic / 没有 Python」归类为环境不可用（`code:'no_jmcomic'`），与「账号密码错」区分，提示用户改走抓取窗口登录；批量预检在浏览器登录态可用时不再被 Python 账号问题拦下；
   - **album_missing 先用登录窗口复核**：匿名直连的作品页 / 搜索页被站点导到 `/error/album_missing` 时，旧版直接判「作品不存在」并 `softError` 标进失败库——但部分作品**仅登录可见**，用户在抓取窗口里明明搜得到却被误标（失败名单里连续多部同一句「搜索页也提示作品不存在」就是这么来的）。现在 `tryOneBase()` 在判不存在前先用 `browserHtml()`（抓取窗口登录态）复核同一页：登录页能拿到真实作品就解析返回，登录也确认 missing 才判不存在；匿名搜索结果里没有目标号时也用登录搜索页复核一次。复核才请求的窗口，搜得到的作品不再被误杀；
   - **抓取窗口秒显**：窗口 `show:false` 创建后不再等 `ready-to-show`（那个事件要等远程站点首次绘制，VPN 慢 / Cloudflare 验证页下几秒到十几秒才触发，表现为「点了打开却半天弹不出窗口」），而是创建后立即 `showInactive()`，页面在已显示的窗口里继续加载；`ready-to-show` 仅作幂等兜底。
   - **抓取窗口崩溃自愈**：VPN 切换 / 站点访问错误常让 Chromium 渲染进程崩溃，但 `BrowserWindow` 对象还在（`isDestroyed()=false`），旧版 `alive()` 只查这一项 → 状态报「已打开」、`open()` 复用坏窗口、`loadURL` 打在崩溃页面上没效果，用户卡在「显示已打开却打不开、无法重开」。现在 `alive()` 同时查 `webContents.isCrashed()`；`render-process-gone` / `crashed` 事件一崩就把 `win` 置空并关掉残留白窗口框架；`ensureWindow()` 每次先 `discardDeadWindow()` 回收崩溃/失联实例再决定复用还是新建。即使事件丢失，`open()` 也会因 `isCrashed()` 判死而重建。前端打开后回读一次真实状态纠正状态栏；
   - **登录测试必须有上界**：`testJmLogin()` 整体 40 秒封顶（浏览器通道读页面 ≈15s + Python 首次启动最长 60s，两条串起来原本能让人等到以为卡死）；`fetch-window.js` 里所有页面读取走 `jsEval(w, code, ms)`，因为站点被墙/卡在验证页时 Electron 的 `executeJavaScript` 会永不 resolve——`loginState()`、`peek()`、`fetchHtml()` 的轮询全部套上硬超时，`loadURL` 也用 `Promise.race` 封顶，否则一次网络卡死会把测试登录和整批抓取一起挂住；前端「测试登录」另有 45 秒 `AbortController` 兜底，并按秒显示已等时间、锁住按钮；
   - **字段完整度合并**：直连是静态 HTML，字段可能不全（典型是少作者、少人物/原作）。直连先返回时用 `isRichMeta()` 判一下（有作者且标签 ≥ 5 才算够全），不够就再等兜底最多 9 秒，用 `mergeMeta()` 取数组字段并集；不会让「先到但缺字段的那份」把更完整的 API 结果挡掉；
   - `cleanList()` 字符校验扩展为「中日文汉字 + 假名 + 拉丁字母」都算有效，避免纯平/片假名作者（如 `かろちー`）或日文汉字名字被当纯符号误过滤；
   - 作者/登场人物/原作除 `data-type` 外，再用 `labelledLinks()` 按「作者：/登場人物：/原作：」这类中文标签抓其后紧跟的链接文本——站点改版后常去掉 `data-type`，只留标签文字，导致页面上明明有作者、抓下来 `authors` 为空；`dataTypeTexts()` 同时兼容 `data-type` 直接挂在 `<a>` 上的写法；
   - `softError` = 作品确实不存在，`siteError` = 站点整体故障（批量据此熔断）。
4. 批量状态机：`runBatchFetch()` 记录 `done/updated/failed/markedFailed/bundled/manualSkipped/purged/ignoredStripped/refreshMissed` 等；连续失败用库里近期成功作品探针复核；断网只撤销「未确认」的失败标记；失败库重抓中断按原原因回滚。三种范围（`scope`）：
   - `pending`：只抓没抓过的，跳过失败库、合集成员与用户手动标注件；
   - `failed`：只抓失败库，先清标记，成功即移出；
   - `all`：**重抓全库**（`batchAllTargets()`），用于修「以前抓少了标签/作者」的部。有禁漫号、未失联、不在失败库/检视库的都要抓，**合集成员按个体单独抓**（合集只是合并显示的虚拟记录，不解散、不改成员文件夹、不重建合集，`renameComicFolderToTitle` 在此范围显式跳过）；用户手动标注件默认跳过，勾选 `includeManual` 才覆写。此范围抓失败**不进失败库**（`refreshMissed` 只计数），保留原数据，避免一次站点抖动把整库打成失败。
5. 失败件：`src/failed.js` 只打标记 + 写名单，文件夹留在原库；左栏「抓取失败库」可重抓、查看名单、还原。失败库入口属于联网抓取插件能力：前端 `fetchPluginsLoaded()` 只在 `JMComic-Tag-Skill` / `Ehentai-Tag`（兼容旧 id `JMComic`）任一已加载时为真；两个都未加载时左栏入口/徽标、失败库视图（`render()` 回落首页）、搜索结果失败提示与卡片「抓取失败」角标、设置页重抓/失败名单按钮全部不出现，`inFailed` 标记与 `data/抓取失败名单.txt` 保留不删，重新启用插件即恢复。核心 `/api/failed/*` 只读/数据接口保留（供插件后端与数据维护使用）。
6. 无效标签当场清理：所有抓取结果都经 `applyFetched()` 落库（内部 `applyMetadata()` + `store.stripIgnoredFrom(comic)`），抓回来的标签/作者/人物/原作只要在无效标签库里就**当场删掉**，并把原名登记进该作品的 `excludedMeta`，下次抓取也不会写回；扫描入库（`enrich` 之后）同样过一遍。批量收尾仍跑 `purgeIgnoredAll()` 兜底。

### 5.3 重复检视库（`duplicate-review` 插件）

> 本功能已整体插件化：领域逻辑在 `plugins/duplicate-review/domain.js`，HTTP 在 `plugins/duplicate-review/backend.js`，界面在 `plugins/duplicate-review/frontend.js` + `frontend.css`。核心只保留作品身份判定（`src/work-identity.js`: `sameWork/isSequelPair/sequelInfo`）与兼容链接层（`src/duplicate-review-link.js`，按 `pluginManager.isEnabled('duplicate-review')` 决定是否转发/建目录）。它不是用户可见可单独开关的独立插件：本地默认关闭（`data/plugin-state.json` 记 `"duplicate-review": false`），当 `JMComic-Tag-Skill` 或 `Ehentai-Tag` 任一已安装且已加载时自动启用、两者都未加载/未安装时自动关闭；不出现在设置页「已安装插件」列表、插件商店与计数中，`setEnabled/install/uninstall` 均返回 400 `AUTO_PLUGIN`。自动关闭（或目录不存在）时，`/api/duplicates/*` 全部 404，bootstrap 不返回 `isDuplicates` 文件夹且 `stats.dupCount=0`，`queryComics()` 不放行 `inDuplicates` 记录（缓存键带插件加载状态，切换后立即生效），左栏入口、检视库视图、「检测重复」入口与比对/编辑弹窗全部消失；`inDuplicates` 记录与 `duplicates/` 文件夹保留不删，抓取插件重新启用即恢复。接口清单见 §9.2、§7.7。

1. `sameWork()` 判同名/同号；`sequelInfo()/isSequelPair()` 识别明确分册（第一部/第二部、1/2、第X卷…），分册不判重。
2. `/api/duplicates` 返回待处理清单与检视库条目；`/api/duplicates/move` 把重复件**移动**到 `duplicates/`（实体文件夹）。
3. 列表渲染：左栏检视库是真实文件夹，前端走 `view=folder&folder=<duplicates 目录>` + `/api/comics`。`queryComics()` 平时把 `inDuplicates` 排除在书库之外（防影子记录泄漏成「无封面」空卡），但 **`folder` 命中 `store.folders` 里的 `isDuplicates` 文件夹时必须改池为 `comics.filter(c => c.inDuplicates)`**，且该视图不按 `lost`、不走 `inFolder` 过滤——否则会把检视库自己的记录全筛掉，表现为「徽标有数、点进去一部都不显示」。
3. `/api/duplicates/compare` 给出两侧图片数、体积、修改时间、封面、路径等事实；内嵌预览走阅读器同一套逻辑。比对弹窗两侧封面都可点（`data-dupdcover` → 关弹窗后 `go('detail',{comicId})`）直接进入该作品详情，不再只能预览内容。
4. 处理动作：
   - `restore` 移回原书库；右上角「选择」在检视库走专用 `dupSelectBar()`（`selectKind='dup'`：全选本页 / 移出所选 / 删除所选 / 退出，**不提供移动、压缩转发、做成合集**），`restoreSelectedDuplicates()` 把所选批量 POST `/api/duplicates/restore`（全屏遮罩「正在移回原书库…」）；离开检视库视图自动退出 dup 选择模式；
   - `delete` 确认重复 → 进回收站；**无实体（纯影子记录 / 文件夹已不在）时只 `removeComics()` 移除软件内记录并进 `removed` 清单回报，不动磁盘**；返回 `{ deleted, removed, failed }`。前端三个入口都能删：卡片常显 `×`（`data-dupdelete`）、选择模式「删除所选」（检视库 `deleteSelected()` 命中 `isDupFolder()` 时走 `/api/duplicates/delete`）、比对弹窗「确认重复，删除移出件」；正主已失联（`keeperGone`）也允许删，确认文案按「唯一实体 / 无实体」分别说明后果，**绝不自动删除或静默跳过**；
   - `replace` 反向替换：正主进回收站，移出件接管，用户数据迁移，失败回滚；
   - `to-bundle` 先转正再与正主成集，正主已在合集则追加为下一分册；
   - `edit` 改作品名/禁漫号/文件夹名，同步重命名磁盘目录但保留 ID。

### 5.4 合集

- 入口：详情「制作合集」、书库多选「做成合集」、检视库分册转正成集。两个入口都只是打 `inBundleId`，不动磁盘文件。
- **成员归属规则集中在 `src/bundles.js`**：加入合集一律用 `attachByIds()`（写 `inBundleId` + `duplicateHandled=true`，不抢已在其它合集的成员），移出/解散/删除一律用 `detachByIds()`（只清指向该合集的 `inBundleId`，保留用户「已处理」结论）。业务模块禁止再手写这两个字段。
- `createBundle()/editBundle()` 校验至少 2 部、最多 100 部、不能套合集/在检视库/失联；加入失败件先 `releaseFailedMembers()` 移出失败库。
- 不做「抓取后自动成集」：标题尾部的卷/话号极易误判（如 `作品名 1-6` 会被当成「作品名 1」的第 6 卷），一律由用户手动建集。
- 详情三栏：封面 / 信息 / 分册横向大卡；成员从任何外部入口点击都会重定向到合集主作品页（带 `fromBundle` 豁免）。
- 标签等元数据读时派生；编辑走 `/api/comics/:id/bundleMeta`，见 §2.3。

### 5.5 标签体系

| 能力 | 入口 | 实现 |
| --- | --- | --- |
| 左栏「我的标签」快速添加 | `openTagPicker()` | `/api/shelf-tags`，5×10 网格、搜索；先按分类标签/作者/登场人物/原作切换类型（facets 四类），再搜索；默认单选，「批量选择」进入多选，「全选」按当前筛选结果全选/取消；大小写变体按原文精确区分 |
| 详情页标签 → 左栏快捷入口 | 详情 chip 长按 0.4 秒拖到左栏「我的标签」 | `pinTags: [{tag, field}]`（field = tags/authors/characters/works）存顶层、`bootstrap` 下发；`POST/DELETE /api/pin-tags` 增删（按 tag+field 去重，不同字段可同名）；左栏 chip 带字段前缀、点击按对应 `tagField` 筛出所有作品（作者/人物/原作不走 tags），× 移除；拖重用自管 pointer（mousedown 长按 + mousemove 高亮 `#tagSection` 或详情页其它标签字段 `.field[data-tagfield]` + mouseup 落点），未长按需移动就取消以便 chip 正常点开搜索；拖到其它标签字段（原作/登场人物/分类标签/作者，不能拖回同字段）＝**移动**（剪切）：先把标签加进目标字段（普通作品 `/api/comics/:id/meta`，合集 `/bundleMeta` op=add；被无效标签库拦截或添加失败则保留来源字段不动），目标确认成功后再从来源字段移除（普通作品 `/meta` 传剩余数组，合集 `/bundleMeta` op=remove；目标已有同名标签则跳过添加只移除来源），完成后 `refreshDetail()` 重绘并提示移动结果；拖到左栏「我的标签」仍是固定快捷入口（复制，不删作品标签）；无效标签登记/全库重清时同步清掉对应字段的 pin，避免死入口 |
| 一键改名 | 标签库「一键修改」 | `/api/tags/rename` → `store.mergeTags()`：全库按规范化 key 改名/合并、去重、保留目标写法、自动登记别名，同步 shelfTags / pinTags / ignoredTags |
| 规范化 key | 全局读写层 | `src/tag-normalize.js` 的 `tagKey()`：NFKC 全半角 → 小写 → 去 Unicode 标点符号与空白（纯符号退化为 `sym:` 前缀）。`store.canonicalKey(field,name)` 先解析别名再取 key；读取层（facets 聚合 `{name,count,key,variants}`、标签筛选、搜索 hay/别名展开、标签推荐）与写入层（`applyMetadata`、`works-meta` 导入、`/meta`、`/bundleMeta`、打包导出）统一按 key 比较、去重、规整。同 key 多写法并列时展示名取计数最高，并列优先不带首尾标点、更短者 |
| 标签库设置（无效 / 合并 / 相似） | 设置 → 标签库设置（无效标签 / 合并标签 / 相似标签 三个二级页） | 一级分类 `tags`，三张卡片 `#setIgnored/#setMerge/#setSimilar` 均 `data-setcat="tags"`，点击 h2 进入二级页。**无效标签**：按类型页签（分类标签/作者/登场人物/原作）分开展示清单，登记/清理/解除/全库重清沿用 `ignoredTags` 原流程。**合并标签**：主标签单选（`openTagPicker({single:true,...})` 复用标签库网格，选中即返回），右侧按 `POST /api/tags/similar {field, seed}`（`store.similarTagsTo()`：同 key 异体写法 + `similarity` 相似候选，按分数/作品数排序）多选副标签（「从标签库添加…」兜底且锁定当前字段），确认后走 `POST /api/tags/merge`；**作者标签禁止合并**（前端不提供选主标签，后端 `/api/tags/merge` 直接 400；社团名与作者名是独立标签，写入/抓取时由 `src/author-tags.js` 自动拆分；作者 tab 只保留历史别名查看/解除）。合并完成后 `store.mergeTags()` 清理同字段涉及 from/to 的 `equivalentTags`。`tagAliases` 存 `user.json`，按字段隔离、链折叠、带环保护；`DELETE /api/tags/aliases?field=&alias=` 解除（不回退数据）；`matchAliasHints(q)` 返回 `aliasHints`。**相似标签**：按类型页签 + 搜索列出 `equivalentTags`（存 `user.json`，仅搜索等同、不折叠写入），暂不手动新增，逐条 `DELETE /api/tags/equivalents?field=&name=` 解除（不改写作品标签）；原作者双名字自动登记规则已移除。**只推荐、不自动合并不同 key 的标签** |
| 无效标签库 | 标签库「无效标签」/ 设置页 / 详情删除标签时勾选 | `/api/ignored-tags` 支持 `names[]`，全库清理；写回拦截统一由全局 `ignoredTags` 负责（抓取收尾 `stripIgnoredFrom()`、手工/合集 `isIgnoredTag()`），**不再给每部作品抄一份 `excludedMeta`**；启动时 `compactExcludedMeta()` 清掉旧版冗余登记。详情/卡片/标签库/我的标签统一隐藏；`releaseIgnoredTag()` 解除。详情单颗 × / 合集 × / 编辑模式「删除选中」统一走 `askDeleteTagOptions()` 弹窗，勾选「标记为无效标签，并应用到全库其他作品」时改调 `markTagsIgnored()`；登记/解除/全库重清后都跑 `refreshBundleSnapshots()` 同步合集快照 |
| 相关推荐 | 详情标签字段 `+` 弹窗 | `/api/tags/suggest` → `store.suggestTags()`，以本作其它字段为线索找相似作品，推荐目标字段值；点一下即添加 |
| 详情编辑模式 | 详情标题栏「✎ 编辑模式」 | 单部作品可在编辑框改作品名，「完成编辑」时 `/meta {renameFolder:true}` 同步重命名磁盘文件夹（ID 不变）；仅通过封面右侧拖拽手柄调整详情封面宽度（`--cov-w`，按作品存 `coverW`，「完成编辑」保存）；四类标签保持原 chip 外观、整颗可勾选，勾选后「删除选中」即时落库（普通作品 `/meta` 整体写回、合集逐字段 `/bundleMeta remove`），支持全选四类/清空选择；无 textarea、禁漫号不在编辑态修改；放弃则连作品名/封面草稿一起丢弃 |
| 连续添加 | 同上 | 弹窗内点推荐/回车即串行落库，不关闭；普通作品写自身 meta，合集写 bundleMeta |
| 合集标签编辑 | 合集详情 chip 上 ✎ / × / + | 见 §2.3，同步到所有分册 |
| 详情静默刷新 | 顶栏「刷新」（详情页仅刷新本作）/ 关闭阅读器 / 窗口回焦 | 详情页不再有独立刷新键，右上角全局刷新在详情页只调 `refreshDetail({manual:true})`，其他界面仍整库重扫；`refreshDetail()` 只重拉 `/api/comics/:id` 并重绘详情区，保留滚动位置、不动导航栈/页码/推荐批次；重绘后必须 `setupCoverLoading()` 重新登记相似推荐卡片的 `data-src` 封面（漏了就是阅读返回后推荐全空白）；编辑态、输入中、弹窗打开、阅读器打开时跳过自动刷新；关闭阅读器先等 `flushProgress()` 落盘再刷新，窗口回焦 1.5s 节流 |
| 书评 | 详情「我的书评」 | 只有输入框 + 发表按钮，不再有星级选择（详情与列表均无星星）；草稿按 `reviewDraftFor` 归属到当前作品，确认离开/发表成功后连 DOM 一起清空 |
| 标签筛选 | 左栏标签 / 搜索 | `/api/comics?tag=..&tagField=..`，支持 tags/authors/characters/works/shelfTags |

### 5.6 收藏、删除与回收站

- 收藏：`/api/comics/:id/favorite` 切换；多收藏夹时弹菜单；批量移动 `/api/comics/move`；卡片拖拽到侧栏收藏夹。
- 删除决策：`askRemove()` 按收藏/非收藏/失联给不同操作；`unfavorite` 只清标记，`recycle` 把文件夹移到 `delete/` 并标失联，`purge-lost` 只移除磁盘已不存在的记录。
- 回收站：`/api/recycle` 列出条目与孤儿文件夹；`restore` 移回原路径并重扫；`purge` 真删文件与记录，不可撤销。
- 回收站条目可读：`src/recycle-path.js` 是回收站有效目录/封面映射的唯一权威。`publicComic` 输出 `canRead / inRecycle / localPath` 并按有效目录生成封面与 `pageUrls`；`media-roots` 白名单只放行 delete/ 直属的回收站目录；`/thumb`、POST `/api/thumb`、`/api/comics/reveal`、`/api/comics/reveal-page`、书签添加都按 `canRead` 放行；详情页 `inRecycle` 显示「已移入回收站」横幅、阅读/本地路径/还原到书库/彻底删除，不再误报「关联漫画已失联」；书库/搜索/推荐/合集/收藏仍排除 `lost` 记录，回收站内不开放编辑与收藏。

### 5.7 阅读链路

- 列表卡片点封面 → `openReader()`；详情页「开始阅读 / 继续阅读」按 `progress` 续读；「从头开始」传 `0`；「清空进度」走 `/api/comics/:id/progress {clear:true}`。合集详情与普通作品一样显示进度（第 N/M 部 · 该部第 X/Y 页），主按钮为「继续阅读 · 第 N 部」；合集清空进度会把各分册的 `progress/lastRead` 归零。
- `/api/comics/:id` 带 `withPages=true` 返回 `pageUrls`；阅读器按习惯分组、渲染、绑定点击/滚轮/按键/缩放/进度条。
- 阅读器是覆盖层，退出时底层详情不会重绘：`closeReader()` 在 `flushProgress()` 落盘后调 `refreshDetail()` 静默重拉详情，进度/上次阅读时间即时可见；窗口回焦同样触发（节流）。顶栏「刷新」在详情页也只走 `refreshDetail({manual:true})`，不重扫整个书库。
- 书签：`/api/bookmarks` 按作品+页码唯一，写原因；左栏列表可跳转/编辑/删除。
- 阅读历史：`/api/history` 按 `lastRead` 倒序，排除失联/合集成员，数量由 `historyLimit` 控制（默认 192）；列表固定每页 64 本、最多 3 页，前端切片；详情页可清空进度，清后自动离开历史。
- 推荐阅读链：`/api/comics/:id/recommendations` 按共同标签排序；从推荐进阅读，退出时返回刚才那本详情，并提供一次性「返回刚才阅读」提示。

### 5.8 设置与个人中心

- 设置页：Windows 风格左侧分类导航（**安全设置 / 个性化设置 / 标签库设置 / 通用设置 / 额外设置 / 关于 IceDay**）+ 右侧卡片分组，点分类只显示对应 `data-setcat` 的卡片；整页 `.settings-page` 最宽 1240px，左栏 240px。分类导航做成无边框、无阴影的页面内轻量子栏（仅一条细分隔线 + 选中态左侧细条），不做悬浮卡片以免喧宾夺主，每项为「36px 图标瓦片 + 14px 实心名称 + 11.5px 浅色简介」。右侧入口卡片在 `applySetCards()` 里由 `decorateSetCards()` 幂等重组成「38px 图标瓦片 + `.set-row-title` 实心标题 + `.set-row-desc` 浅色简介」（元数据 `SET_CARD_META` 按卡片 id 取图标与简介，未知插件卡片只留标题；只换头部内容、保留 `h2/summary` 元素本身与 `data-decorated` 标记；`setCardKey` 兜底文本改读 `.set-row-title`）；进入二级页 `.set-open` 后图标放大为 44px、标题 20px。保存按钮在顶部 `.settings-savebar` 常驻条。安全组含和谐模式（可选插件 `harmony-mode`）、锁屏（可选插件 `screen-lock`）、压缩设置；个性化组含阅读习惯、个人中心编辑方式、背景（软件背景只分内容区/左侧导航栏两个二级区域，一级标题 20px → 二级标题 16px 递进；顶部栏固定浅色底不再支持自定义背景）、白边裁剪；**标签库设置**组含「无效标签 / 合并标签 / 相似标签」三个独立二级页（`#setIgnored/#setMerge/#setSimilar`，状态存 `state.tagUi` 跨重绘保留）；通用组含常规、快捷键、书库、失联；额外组含抓取插件与插件包管理。「关于 IceDay」分类沿用设置页壳（左侧分类导航保留），版本页 `#versionPage` 放在 `.settings-main` 内，仅隐藏 page-head / savebar / foot；首页为「返回设置」+ 应用信息浅色卡片 + 功能介绍 / 版本更新两个入口行（复用 `.set-row-*` 样式），直接叠在内容区背景上，不再铺深色整页；子页带浅色吸顶返回条，Release 列表与 Markdown 说明均为浅色主题。
- 保存设置走 `/api/settings`，校验 `defaultHabitId`、`autoReadInterval`、`historyLimit` 与所有 `hotkey*`；保存后 `bootstrap(true)` 保持滚动位置。
- 个人中心：`/api/profile` 汇总收藏、书评、统计；统计只算可见作品，但书评保留失联作品的。设计原则：展示用户想展示的内容——挑选展示的书评、挑选展示给别人的收藏、自动统计的历史数据。
- 个人中心编辑：点「编辑个人资料」不弹窗，留在主页进入编辑态（草稿 `state.profileEdit`，离开个人中心或点「取消」丢弃，点「保存」统一 POST `/api/profile`）。编辑态下头像框右上角叠「编辑 / 历史 / 移除」按钮：「编辑」选图后复用框选裁剪器；「历史」展开深色历史头像面板（`user.avatarHistory` 保存用过的旧头像 dataURL，不含当前头像、去重、最新在前，最多 8 张，由后端在保存新头像时自动把旧头像记入；点选缩略图即时预览，统一由「保存」落盘），名字变单行输入框，个性签名变多行输入框（自动换行、自动增高最多约 4 行，前端上限 64 字并带实时计数与「清空」按钮，展示态同样换行显示；服务端仍保留 120 字硬上限兜底）；进入编辑态后「精选」「我的书评」「我的收藏」三块展柜直接可编辑（不再有标题条「编辑」按钮和第二层面板），所有控件通过 `data-pe` 动作委托到 `.profile-page` 根容器（每次 `render()` 重建，不累积监听），改动只局部重绘受影响的展柜/浮层与计数、不整页重绘，所有修改只改草稿 `state.profileEdit`，统一由顶部「保存」提交。编辑界面按个性化设置分流（`state.boot.settings`，点选即存、后端白名单校验）：**我的书评** `profileReviewStyle`：`a`（默认）原位勾选墙——展示卡片右上角「✓ 展示中」取消、下方未展示列表点「＋ 展示」加回、支持恢复默认；`b` 角标 + 添加抽屉——展示卡片右上角「×」取消，点「＋ 添加书评」打开底部抽屉（全部书评最新在前、可搜索、点已展示的取消）；`c` 侧滑双栏管理——展示区保持原样，点「管理展示书评」打开右侧抽屉，上半展示顺序（↑↓ 调序、× 移除、恢复默认），下半未展示候选（可搜索）。A/B 两套的展示顺序始终按最新归一，C 套保留草稿自定义顺序。**精选 + 我的收藏** `profileShowcaseStyle`：`1`（默认）原位编辑 + 选书抽屉——封面右上角「×」移除、悬停 ‹ › 调序（精选上限 8、收藏上限 12，满额提示），点「＋ 添加精选 / 收藏」打开底部抽屉选书（精选候选来源：最近添加 / 我的收藏 / 页数最多，收藏候选直接用本地收藏列表，均可搜索）；`2` 侧滑管理面板——展柜只保留可点卡片（点开或标题条「管理」打开右侧「展示管理」面板，标签页切精选/收藏，上半已选可调序/移除，下半候选可搜索切来源）；`3` 原位候选墙——展柜下方直接展开候选墙，封面右上角数字 = 展柜顺序，点封面加入/再点取消，可搜索切来源，收藏可一键恢复默认。候选来源「最近添加 / 页数最多」走后端 `/api/profile/candidates?sort=added|pages`，「我的收藏」与收藏候选直接用内存里的 `favorites`；候选请求带序号丢弃过期响应。收藏重新加入时追加到末尾（与默认最近收藏顺序一致时 `favShow` 存 `null` 继续跟随默认）。展示态（非编辑）三块展柜外观不受这两个设置影响。`user.reviewShow` 是「我的书评」固定名单（最多 10 条，后端校验 id 存在、去重、截断）：未设置（`null`/空，含点「恢复默认」）时展示最新 10 条；书评总数满 10 条后由后端 `Store#freezeReviewShowIfFull` 把当时最新 10 条自动冻结写入（`Store` 启动加载迁移 + 新增书评追加前/后各调一次），之后新增书评只进候选、不顶替这 10 条（固定名单成员被删后展示少一条，不自动补位）；编辑态手动保存一律写显式固定名单（A/B 按最新归一、C 保留草稿顺序，不再把恰好等于默认最新 10 条折叠成 `null`）；`user.favShow` 保存挑选展示的收藏作品 id（最多 12 部，`null`/空 = 恢复默认最近收藏的 12 部，后端只收当前可见且仍收藏的作品、去重、截断），两者均按草稿顺序提交。个性化设置里的「个人中心编辑方式」卡片（`#setProfileStyle`，`data-pestyle` / `data-pestyleval` 两组三选一按钮，选中态 `.on` + `aria-pressed`）点一下即存 `POST /api/settings`，成功回填返回的 `settings`，失败回滚并提示。「我的收藏」展示态最多显示 12 部（未设置则默认最近收藏 12 部），计数显示「展示 N / M 部」。右栏「最近书评」显示最新 10 条（含标题、日期、两行正文摘要）。

### 5.9 导航、分页与返回

- 所有列表页（本地库/收藏夹/收藏夹子项/书库/标签/搜索/书签/回收站/失败库/历史）统一分页。
- 容量：`列数 × floor(100 / 列数)`；后端 `alignedRanges()` 保证除末页外整行；前端 `pager()` 居中显示「上一页 / 第 x/y 页 / 跳转 / 下一页」。
- `pageMemory` 按视图键记住页码；主动切页询问是否恢复，返回（含浏览器后退）直接恢复。
- `backStack` 记录视图、查询词、分组、页码与滚动位置；重复导航与绕圈导航会去重/截断，避免「返回」来回跳。
- **连点两次左栏「首页」＝清空所有浏览页**：`navHome()` 第一次点击仍走 `go('home')` 正常压栈，已在首页时的第二次点击调 `clearBrowsePages()` 清掉 `backStack / pageMemory / pendingResume / recReturn`，重绘后顶部「返回上一页」条消失并保留当前滚动位置；只清界面浏览状态，不动作品数据、阅读历史（阅读记录）与磁盘文件。

### 5.10 插件包（JMComic-Tag-Skill / Ehentai-Tag / harmony-mode / screen-lock / breath-bloom / dlsite-link / duplicate-review）

- 插件位于 `plugins/<目录>/`，必须包含 `plugin.json`（`id/name/version/backend/frontend`）；目录存在即已安装。`data/plugin-state.json` 按插件 id 记录 loaded 状态，缺省为加载。
- **主仓库不随附用户插件包**：`.gitignore` 忽略 `plugins/*`（仅豁免内部隐藏组件 `plugins/duplicate-review/`），从 GitHub 下载后 `plugins/` 里没有任何可安装插件，设置页「插件包管理」的已安装区为空；需要的插件在「插件商店」按需下载安装（`install()` 会 `mkdirSync` 创建 `plugins/<id>/` 并写入状态）。插件 zip 通过 `plugin-store` 分支分发；本地开发目录里的插件不再被 git 跟踪。
- 启动时前端 `bootstrap()` 调 `refreshPluginState()` 取列表，再 `loadPluginFrontends()` 逐个加载启用插件的 `frontend.js`（`/api/plugins/:id/asset` 只放行 `frontend.js/frontend.css`，且要求插件已加载）。后端由 `src/plugin-manager.js#dispatch()` 只把请求交给已加载插件；禁用的插件接口自然 404。
- 可安装插件共六个（下载后都可独立加载/删除，删除后可再从插件商店重新安装）：
  - `JMComic-Tag-Skill` (`plugins/JMComic-Tag-Skill/`)：详情页禁漫号字段/编辑、按禁漫号抓取 tag 按钮、`Ctrl+Shift+F` 抓取当前作品、`/api/comics/:id/fetch-metadata` 后端；同时包含设置页的自动/批量抓取区块，以及 `/api/metadata/batch-*`、`/api/failed/retry` 后端。详情页通过 `window.IceDayJmTag.detailFieldHtml/detailActionHtml` 接入，设置页通过 `window.IceDayJmTag.fetchHtml/batchHtml` 接入；未加载时字段、按钮和设置区块都不出现。
  - `Ehentai-Tag` (`plugins/Ehentai-Tag/`)：Ehentai 双语元数据抓取（英文/日文精确匹配 + 候选确认、`tags.zh.json` 中英词库）与批量抓取；与 `JMComic-Tag-Skill` 同为联网抓取插件，下载/加载前需通过免责声明确认。
  - 批量/自动抓取后端位于同插件的 `batch.js`，由 `backend.js` 统一分发；底层抓取引擎、抓取窗口、代理与登录设置仍由主程序共享。
  - `JMComic-Tag-Skill` 的浏览器扩展补充件：根目录 `extension/`（Chrome / Edge，MV3）与 `extension-firefox/`（Firefox，MV2），在插件 `plugin.json` 的 `supplements` 列表中声明（`id/name/platform/path`），由 `src/plugin-manager.js#normalizeSupplements` 清洗并通过 `/api/plugins` 下发，设置页插件卡片据此显示「补充件」标注；扩展通过 `/api/extension/*` 桥接在用户正常登录的浏览器里取页面 HTML 与登录态，目录保留在项目根目录，不随插件卸载删除。
  - `harmony-mode` (`plugins/harmony-mode/`)：可选和谐模式。启用时在顶栏插入「和谐」开关，在设置页安全分类的 `#setHarmonySlot` 中挂载和谐模式卡片，并注入 `frontend.css` 模糊样式；通过 `window.IceDayHarmony.init/mountSettings` 接入。`/api/harmony/verify` 与 `/api/harmony/security-check` 后端也随插件提供。未加载时上述界面、模糊样式与校验接口都不存在，但设置里的密码/密保/豁免标签保持原值，重新加载后可恢复。`/api/settings` 的和谐字段校验仍留在核心设置路由。
  - `duplicate-review` (`plugins/duplicate-review/`)：重复检视库。后端 `backend.js` 经插件分发接管 `/api/duplicates/*`（全部接口见 §7.7），领域逻辑 `domain.js`，前端 `frontend.js` 提供并排比对、编辑、内容预览、移回/替换/删除、转合集、检视库卡片与选择栏、检测重复并移入 `duplicates/`，并暴露 `window.IceDayDuplicates` 钩子；`frontend.css` 由插件前端加载时注入，仅含检视库/比对专属样式。它随 `JMComic-Tag-Skill` / `Ehentai-Tag` 自动启停（本地默认关闭），不在插件包界面/商店显示，不能单独开关/安装/删除；自动关闭时入口、视图、样式与全部接口消失，记录与 `duplicates/` 文件夹保留不删。
  - `screen-lock` (`plugins/screen-lock/`)：可选锁屏。启动时由 `window.IceDayScreenLock.init()` 读取 `/api/screen-lock/status`、在顶栏插入 `#screenLockTopBtn`，并在 `#setScreenLockSlot` 挂载设置卡片；任何状态下 `locked` 为真都会显示全屏 `#screenLockLayer`（未设密码时点击即可解锁，设置密码后需校验 PIN）（z-index 20000，覆盖 app / reader / 通用弹窗 / busy overlay，并把其它 body 子节点设为 inert）。数字密码为 4–12 位，后端用 scrypt 加盐哈希保存在 `data/screen-lock.json`（不下发 bootstrap）；无操作自动锁屏按 pointer/keyboard/wheel/touch 活动计时。接口 `/api/screen-lock/status|lock|verify|password|settings` 全由插件提供，停用即 404。
- **免责声明确认**：`src/plugin-disclaimer.js` 是三语（中文 / 日本語 / English）正文与版本唯一来源，正文同源写入两个抓取插件目录的 `Disclaimer-ZH/JA/EN.txt`；同意记录存 `data/plugin-consent.json`（按插件 id 记 `{version, lang, acceptedAt}`，不写入 `plugin-state.json`）。`pluginManager.install()` 与 `setEnabled(id, true)` 对未同意的受管插件返回 403 `DISCLAIMER_REQUIRED`，已加载（enabled）的旧用户放行，`uninstall()` 清除记录；前端 `public/js/plugin-disclaimer.js` 弹窗要求当前语言滚动到底才能确认。
- 插件的快捷键动作：`hotkeyHarmonyToggle`（默认 `Ctrl+Shift+KeyH`）与 `hotkeyScreenLock`（默认 `Ctrl+Shift+KeyL`）加入 `HOTKEY_ACTIONS`；`hotkeyActionVisible()` 只在对应插件已加载时显示这两行。全局 keydown 保持 `typing`/`hotkeyCapture` 守卫：和谐模式在主界面与阅读器内可用且有弹窗时不抢键；立即锁屏在阅读器、弹窗和输入中也可用，但录入快捷键时不触发。两项都支持录入、恢复默认、清除和冲突清理。
- 设置 → 插件包管理列出已安装插件，每行「加载」复选框（切换后自动刷新页面）与「删除插件」按钮；删除会递归移除插件目录、同名 zip 与状态记录，并按实际删掉的目录与 zip 字节数在响应里返回 `freedBytes`（`src/util.js#pathBytes` 统计，删除失败不计入），前端删除成功后提示释放了多少空间，保留约 2 秒再刷新页面。在线安装支持 `JMComic-Tag-Skill`、`Ehentai-Tag`、`harmony-mode`、`screen-lock`、`breath-bloom` 与 `dlsite-link`（从 `plugin-store` 分支按 `<id>.zip` 下载，校验 sha256），下载后默认加载，删除后可重新安装。`duplicate-review` 不在可安装/已安装列表展示，也不可单独安装（目录随主仓库分发，仅在抓取插件已加载时生效）。
- 单部抓取与批量/自动抓取接口都已由 `JMComic-Tag-Skill` 插件后端接管；`fetch-metadata` 和批量接口在插件禁用/卸载后返回 404，核心不再保留兜底实现。和谐校验接口同理，由 `harmony-mode` 插件接管；锁屏接口同理，由 `screen-lock` 插件接管；重复检视库接口同理，由 `duplicate-review` 插件接管。各模块完整接口契约见 §9。

---

## 6. 非 API 路由

| 路径 | 处理 | 说明 |
| --- | --- | --- |
| `/` 与静态资源 | `server.js#serveStatic` | 先解码路径、`isUnder(file, PUBLIC)` 判白名单，再从 `public/` 读 `index.html` / `app.js` / `js/*.js` / `styles.css` / `icon.png`；同前缀兄弟目录与 `..%2f` 穿越一律 404 |
| `/media?p=<绝对路径>` | `api.serveMedia` | 原图；`allowedRoots()` 限制在已添加书库与已入库作品目录内 |
| `/thumb?id=<comicId>&v=<封面指纹>` | `api.serveThumb` | 缩略图；无缓存/缓存失效或损坏（0 字节/非 JPEG 头）时删失效缓存并**本次直接回退原图**（流式发送，`no-cache`）。仅当 `v` 为合法白名单且与当前封面指纹一致、命中新鲜缩略图缓存时返回 `Cache-Control: public, max-age=31536000, immutable`（保留 ETag 兼容）；无 v、非法/超长 v、回退原图、404 仍为 `no-cache` / `no-store`，封面变化会随指纹改变 URL |

---

## 7. HTTP 接口总表

约定：所有接口前缀 `/api`；`GET` 参数在 query，`POST` 参数为 JSON body（除特别说明）；返回 `sendJson` 的 JSON。

### 7.1 启动、首页与设置

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| GET | `/api/bootstrap` | — | 书库树、收藏夹、shelfTags、pinTags（详情拖来的快捷入口）、ignoredTags、facets、user、settings、readerThemes、bookmarks、readerHabits、stats |
| POST | `/api/flush` | — | 节流中的进度立即落盘；`{flushed}` |
| GET | `/api/home` | `pool=<id,id,...>`、`recent=<条数>`、`random=<条数>` 可选 | `topRated / newlyAdded / favorites / random / recentTotal`；每行 `perRow` 本，`newlyAdded` 默认 4 行、`random` 默认 1 行（其余 1 行）；`recent` 按前端 `homeRecentRows` 行数请求，钳到 `recentTotal=可见未失联作品总数`，始终按 `addedAt` 降序；随机池缓存，仅刷新/换一批时换。首页「最近添加」右下角显示最后一部作品的入库时间（`YYYY-MM.DD`，本地时区）与「查看更多」，点击 `homeRecentRows += 2` 后**只把新增两行的卡片追加到 `#homeRecentGrid`、刷新 `#homeRecentFoot`**（不整页重绘，保留已解码封面/滚动位置/`content-visibility` 状态）；**返回前把本次显示作品与合集前 5 张成员封面排进高优缩略图预热队列**，避免滚动到附近时 `/thumb` 同步解码大图 |
| GET | `/api/profile` | — | `user / favorites / reviews / stats`；`user.reviewShow` / `user.favShow` 为挑选展示的书评 id / 收藏 id（均可缺省），`user.avatarHistory` 为历史头像 dataURL 数组（最多 8 张、不含当前头像，均可缺省）；`reviews` 始终返回全部（按 createdAt 倒序），`favorites` 始终返回全部可见收藏（按 added 倒序） |
| POST | `/api/profile` | `name / avatar / signature / featured[]`，可选 `reviewShow[] \| null`、`favShow[] \| null` | 校验后整体写回 `store.data.user` 并保存；`featured` 最多 8 部；后端维护 `avatarHistory`（旧头像与新头像不同才入队首，选回历史头像则原当前头像入队，过滤失效/重复项、截断 8 张，不含当前头像）；`reviewShow` 只收现有书评 id（去重、截断 10 条），`favShow` 只收可见且仍收藏的作品 id（去重、截断 12 部），两者 `null`/空数组删除该字段（恢复默认），不传则保留原设置；返回 `{user, featured}` |
| GET | `/api/profile/candidates` | `q`（最多 80 字）、`limit`（1–80，默认 60）、`sort=added\|pages`（默认 `added`，其余回落 `added`） | 个人中心挑精选时的候选作品：可见且未失联、按 `q` 匹配标题/标签等，`sort=pages` 按页数最多在前，返回 `{items}`（`publicComic` 投影） |
| POST | `/api/settings` | 任意 `settings` 字段 | 校验后 `Object.assign(store.settings, body)` 并保存；和谐模式字段另行校验密码格式、密保答案与豁免标签，密码/答案不下发；`profileReviewStyle` 只收 `a/b/c`（否则 400「书评编辑方式无效」）、`profileShowcaseStyle` 只收 `1/2/3`（否则 400「精选与收藏编辑方式无效」），默认 `a` / `1` |
| POST | `/api/harmony/verify` | `pass` | 校验和谐模式密码（退出和谐模式 / 清除密码时用）；没设密码回 `{ok:true,noPass:true}`，密码只在服务端比对。由 `harmony-mode` 插件后端提供，未加载时 404 |
| POST | `/api/harmony/security-check` | `answers[]` | 1–5 道密保答对任一题即 `{ok:true}`（清除密码时可代替当前密码）；未设置答案回 `notSet:true`。由 `harmony-mode` 插件后端提供，未加载时 404 |
| GET | `/api/screen-lock/status` | — | 返回 `configured / locked / idleMinutes`；由 `screen-lock` 插件提供，未加载时 404 |
| POST | `/api/screen-lock/lock` | — | 立即锁定（密码可选，未设密码也可锁定，解锁时点击即可）；返回状态并入 `data/screen-lock.json` |
| POST | `/api/screen-lock/verify` | `pin` | 校验数字密码并解锁（未设密码时直接解锁并返回 `noPass:true`）；密码错误返回 400 |
| POST | `/api/screen-lock/password` | `currentPin`、`newPin` 或 `clear:true` | 设置/修改/清除 4–12 位数字密码；清除密码只取消解锁校验，锁屏与无操作自动锁屏偏好保留 |
| POST | `/api/screen-lock/settings` | `idleMinutes` | 保存无操作自动锁屏（0–1440 分钟）；已移除启动自动锁屏选项，旧客户端多传的 `startupLock` 会被忽略 |
| POST | `/api/user` | `name / avatar` | 更新本地用户资料并保存 |
| GET | `/api/reader-themes` | — | `{themes}` |
| POST | `/api/reader-themes` | `name, color(#RRGGBB)` | 同名覆盖，返回 `{themes, theme}` |
| DELETE | `/api/reader-themes?id=` | `id` | 删除方案；若正在用则清空 `readerThemeId` |
| POST | `/api/reader-themes/apply` | `id` | 写入 `readerBg/readerBgEnabled/readerThemeId` |

### 7.2 作品列表与详情

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| GET | `/api/comics` | `q, tag, tagField, tagMode, author, favorite, collection, folder, sort, page, limit, cols` | 过滤排序；无 `page` 返回全量；有 `page` 按整行分页并返回 `page/pages/limit/total/failedCount/items`，当前页优先生成缩略图 |
| GET | `/api/comics/:id` | — | 详情；合集附 `bundleItems` 与 `bundleProgress`（由分册进度派生的上次阅读位置），成员附 `bundleInfo`；`withPages=true` 内部才带 `pageUrls` |
| DELETE | `/api/comics/:id` | — | 移除记录（含合集/引用清理），不删磁盘 |
| GET | `/api/comics/:id/recommendations` | `limit` | 按共同分类标签推荐；无共同标签时 `fallback:true` 并随机抽可见作品；返回 `sharedCount/sharedTags/similarity/fallback` |
| POST | `/api/comics/move` | `ids[], collectionId` | 批量移动到收藏夹，仅已收藏且未失联 |
| POST | `/api/comics/batch-delete` | `ids[]` | 批量移除记录 |
| POST | `/api/comics/unfavorite` | `ids[]` | 批量取消收藏 |
| POST | `/api/comics/recycle` | `ids[]` | 批量移入回收站（实体文件夹移动到 `delete/`） |
| POST | `/api/comics/reveal` | `id` | 系统文件管理器定位作品文件夹（仅桌面） |
| POST | `/api/comics/purge-lost` | `ids[]` 或 `all=true` | 只清「磁盘已消失」的失联记录 |

#### 作品子操作：`POST /api/comics/:id/<what>`

| `what` | body | 作用 |
| --- | --- | --- |
| `rate` | `score` | 0–5 星，界面已不再提供星级入口；仍用于清掉无书评的旧分数 |
| `review` | `text, score?` | 新增书评；`score` 缺省 0（不继承旧评分），带 score 时同步评分 |
| `favorite` | `value?, collectionId?` | 切换/设置收藏与收藏夹；失联不可收藏 |
| `like` | `value?` | 喜欢标记 |
| `meta` | `tags/authors/characters/works[]`, `title/code/description/uploader`, `excludedMeta`, `renameFolder?` | 手工编辑元数据；删掉的值登记排除，加回则解除；`metaSource='manual'`；带 `renameFolder:true` 时作品名必填并同步重命名磁盘文件夹（仅单部作品，目录为「作品名_禁漫号」、界面显示仅作品名），返回 `renamedFolder` |
| `bundleMeta` | `field, op(add/remove/rename/set), value / from,to / values[]` | **仅合集**：同步修改所有分册，见 §2.3；`set` 用于编辑模式整字段写入 |
| `progress` | `page` 或 `clear=true` | 0-based 页索引 + `lastRead`；节流写盘 |
| `cover` | `rotate?`, `mirror?`, `width?` | 封面方向（0/90/180/270 + 镜像）与编辑模式宽度（160–1200px，`null` 恢复默认）；前端所有封面处统一套用方向，宽度仅作用于详情封面 |
| `refresh` | — | 重扫页数/章节/封面 |
| `shelfTag` | `tag, remove?` | 作品级 shelfTags 增删 |
| GET/POST/DELETE | `/api/pin-tags` | `tag, field` | 左栏快捷入口增删（详情长按拖来，按字段筛作品） |
| `habit` | `habitId` | 本部阅读习惯；空串恢复默认 |
| `fetch-metadata` | — | **由 JMComic-Tag-Skill 插件后端接管**；未安装/未加载时无此接口。成功后一键按作品名重命名本地文件夹（显示仅名称、目录为「作品名_禁漫号」），返回 `renameNote/codeNote/renamedFolder` |

`DELETE /api/comics/:id/review/:reviewId`：删除书评；删完最后一条时评分归零（历史评分仍可被此接口清理）。

### 7.3 合集

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| POST | `/api/bundles` | `ids[], title?` | 新建合集；失败件自动移出失败库，`message` 说明数量 |
| POST | `/api/bundles/edit` | `id, ids[], title?` | 编辑成员/标题，重建标签快照 |
| POST | `/api/bundles/dissolve` | `id` | 解散，成员回书库 |
| GET | `/api/bundles/:id/members` | — | 成员列表带 `order` |
| GET | `/api/bundles/candidates` | `q, except, self, limit` | 可加入合集的候选；排除失联/检视库/其它合集成员 |

关键词匹配统一走 `normSearch()` + `matchQuery()`（书库查询与合集候选共用）：先 NFKC 归一（全角「？」→半角 `?`、全角英数字/片假名→半角），去标点与符号（「」、[]、_ 等），折叠空白并小写，再按空格分词做 AND 包含匹配。同系列分册标题常混用全/半角问号、有无引号与副标题，逐字匹配会让「搜完整标题」只命中其中一部。纯标点关键词归一后为空时退回字面匹配，不会突然放开成全库。双语标题先把中文主名与日文原名拆开、用空格并进检索池，两个名字（含片段）都能检索，且不会因归一化去掉竖线而产生跨段误命中；也认记录里显式存的 `altTitle`。

### 7.4 书签、回收站、阅读历史

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| GET | `/api/bookmarks` | — | `{items}`，按创建时间倒序，附作品快照 |
| POST | `/api/bookmarks` | `comicId, page, reason` 或 `id, reason` | 新增/覆盖（同作品同页唯一）或改原因 |
| DELETE | `/api/bookmarks?id=` | `id` | 删除书签 |
| GET | `/api/recycle` | — | 回收站条目 + 孤儿文件夹 |
| POST | `/api/recycle/restore` | `ids[]` | 还原文件夹并重扫，清除失联 |
| POST | `/api/recycle/purge` | `ids[]`（空=全部） | 彻底删除，不可撤销 |
| GET | `/api/history` | — | 最近阅读，排除 `lastRead` 空/失联/合集成员，返回条数上限 `historyLimit`（默认 192）；前端固定每页 64 本、最多 3 页 |

### 7.5 抓取失败库

> 前端入口仅在 `JMComic-Tag-Skill` 或 `Ehentai-Tag` 插件已加载时出现；两插件都未加载时入口/视图/提示全部隐藏，数据保留。`/api/failed/retry` 由 `JMComic-Tag-Skill` 插件后端提供。

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| GET | `/api/failed/list` | — | 失败件列表与原因 |
| GET | `/api/failed/status` | — | 计数状态 |
| POST | `/api/failed/restore` | `ids[]` | 清失败标记，回到待抓取 |
| POST | `/api/failed/open` | — | 在系统文件管理器定位失败名单（仅桌面） |
| POST | `/api/failed/open-list` | — | 打开失败名单文件（仅桌面） |
| POST | `/api/failed/retry` | `ids?[]` | 只重抓失败库；中断原样回滚 |

### 7.6 书库与文件系统

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| POST | `/api/fs/browse` | `path` | 目录浏览 |
| POST | `/api/fs/pick-folder` / `/api/fs/pick-file` | — | Electron 原生选择对话框 |
| POST | `/api/library/preview` | `path` | 扫描预览、重复冲突、压缩包列表 |
| POST | `/api/library/add` | `path, skipDuplicates?, overwrite?, onlineMetadata?, extractArchives?, html?` | 压缩包解压 + 扫描入库 + 恢复失联 + 清无效标签；`finalize` 应用作品数据（固定包 + 书库根/新根目录发现的作品数据文件），结果在 `worksMeta` |
| POST | `/api/library/refresh` | — | 自动解压书库内新增压缩包 + 增量重扫所有书库（签名未变的作品跳过逐页读取）+ 应用作品数据，返回 `archives/scanned/added/updated/restored/lost/skipped/cached/healedCovers/promoted/purged/worksMeta/errors` |
| POST | `/api/library/reorder` | `items[{path,level}]` 或 `paths[]` | 侧栏顺序与层级持久化 |
| POST | `/api/library/rename` | `path, name` | 只改显示名 |
| POST | `/api/library/level` | `path, level` | 一级/二级切换 |
| POST | `/api/library/info` | `path` | 占用空间、真实名、作品数、层级 |
| POST | `/api/library/reveal` | `path` | 资源管理器定位书库（仅桌面） |
| POST | `/api/library/move` | `path, parent` | 实体移动书库并同步所有作品路径，失败回滚 |
| POST | `/api/library/remove` | `path` | 移除书库与记录，不碰磁盘 |
| POST | `/api/library/remove-missing` | — | 一键清磁盘已消失的书库与记录 |

### 7.7 重复检视库（`duplicate-review` 插件）

> 以下接口全部由 `plugins/duplicate-review/backend.js` 接管；插件未安装/未加载时统一 404。

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| GET | `/api/duplicates` | — | `pending/pendingCount/items/count/duplicatesDir` |
| GET | `/api/duplicates/status` | — | 纯内存计数，不扫描 |
| GET | `/api/duplicates/list` | — | 轻量清单（比对弹窗秒开） |
| GET | `/api/duplicates/compare?id=` | `id` | 两文件夹事实对比 |
| POST | `/api/duplicates/fetch` | `code` 或 `html` | 只查询正确作品名，不写库 |
| POST | `/api/duplicates/edit` | `id, title?, code?, folderName?` | 改元数据并同步重命名磁盘目录 |
| POST | `/api/duplicates/heal` | — | 自愈检视库（修裂图、孤儿转正、清理失联记录） |
| POST | `/api/duplicates/delete` | `ids[]` | 确认重复 → 进回收站 |
| POST | `/api/duplicates/move` | `ids[]` | 移入检视库 |
| POST | `/api/duplicates/restore` | `ids[]` | 误判纠正，移回原书库 |
| POST | `/api/duplicates/to-bundle` | `id, title?` | 转正后与正主成集/追加分册 |
| POST | `/api/duplicates/replace` | `id` | 反向替换正主，用户数据迁移，失败回滚 |
| POST | `/api/duplicates/open` | — | 打开检视库文件夹（仅桌面） |

### 7.8 收藏夹与标签

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| POST | `/api/collections` | `name` | 新建收藏夹 |
| POST | `/api/collections/rename` | `id, name` | 重命名 |
| DELETE | `/api/collections?id=` | `id` | 删除；其中作品回默认夹 |
| POST | `/api/shelf-tags` | `tag` | 新增左栏自建标签 |
| DELETE | `/api/shelf-tags?tag=` | `tag` | 删除 |
| POST | `/api/ignored-tags` | `field, name` 或 `names[]` | 登记无效标签 + 全库清理；写回由全局 `ignoredTags` 拦截，不再逐部抄 `excludedMeta` |
| DELETE | `/api/ignored-tags?field=&name=` | `field, name` | 解除无效，并清掉旧版残留的同名 `excludedMeta` 登记 |
| POST | `/api/ignored-tags/purge` | — | 全库再清一遍无效标签 |
| POST | `/api/tags/rename` | `field, from[], to` | 全库按字段合并/改名、按 key 去重、自动登记别名、同步 shelfTags/pinTags/ignoredTags |
| POST | `/api/tags/similar` | `field, seed?` | 不传 seed：疑似重复分组 `groups[]` + 同 key 写法组 `variantGroups[]` + 本字段别名 `aliases[]`（旧全局分组，已停用）；传 seed（主标签名）：返回该标签的相似候选 `items[{name,count,reason,score}]`（`similarTagsTo`，供合并标签页右侧多选） |
| POST | `/api/tags/merge` | `field, from[], to` | 人工确认合并：改写全库、去重、登记别名、清理同字段等效组、同步快捷/固定/无效标签，返回 `{comics,renamed,deduped,aliases,shelfChanged,to}`；`field=authors` 返回 400（作者标签禁止合并） |
| DELETE | `/api/tags/aliases?field=&alias=` | `field, alias` | 解除已合并别名（不改回已合并的数据） |
| POST | `/api/tags/suggest` | `comicId, field, limit, q?` | 传 q 时按输入推荐已有标签（规范化 key 匹配），否则相关标签推荐，最多 30 |
| GET | `/api/tags/recommend` | `limit`（1–30，默认 20） | 搜索框标签推荐：`items[{name,count,readSeconds}]`；常看优先——`readStats.log` 按标签累计阅读秒数（无效标签 1:1 过滤、别名归并），其余按书库常用（`facets.tags` 作品数降序），只含 facets 中仍存在的标签；纯只读 |

### 7.9 代理、抓取任务与浏览器窗口

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| GET | `/api/proxy/status` | — | 当前代理与系统探测结果 |
| POST | `/api/proxy/apply` | `proxy` | 校验并应用到 Electron 网络栈，保存设置 |
| POST | `/api/proxy/test` | `url?, timeout?` | 连通性探测 |
| POST | `/api/jm/login-test` | `jmUser?, jmPass?`（缺省用已存密码） | 实际登录一次，返回 `{ ok, loginError?, user? }` |
| GET | `/api/jm/account` | — | 设置页回填用：返回 `{ user, pass }`（密码明文，供输入框显示；bootstrap 仍不下发） |
| GET | `/api/browser/status` | — | 内置抓取窗口优先，回退外部 CDP；附 `enabled` |
| POST | `/api/browser/open` | `url?` | 打开软件内抓取窗口 |
| POST | `/api/browser/close` | — | 关闭抓取窗口 |
| GET | `/api/metadata/batch-status` | — | 批量状态、速度、ETA、失败数、跳过数 |
| POST | `/api/metadata/batch-fetch` | `scope?=pending\|failed\|all, ids?, includeManual?` | 启动批量抓取（all=重抓全库，合集成员按个体抓）；重复启动 409 |
  - 前端重抓反馈：点「开始批量抓取 / 重抓失败作品」先即时写状态栏「正在检查禁漫登录态…（可选，登不上也会照常匿名抓取）」，登录预检（VPN 不通时最长 ~16 秒）期间不再静默；开跑后状态栏显示后端回传的 `loginNote`（本次是否未登录、为何），取消确认框复位状态栏。
| POST | `/api/metadata/batch-cancel` | — | 请求取消，当前这部完成后停 |
| POST | `/api/metadata/clipboard` | 见 `importFromClipboard()` | 读剪贴板 HTML，识别作品并写回 |
| POST | `/api/metadata/import` | `id, html` | 粘贴页面 HTML 离线导入到指定作品 |

### 7.10 插件包、缓存与关于信息

| 方法 | 路径 | 主要参数 | 返回 / 副作用 |
| --- | --- | --- | --- |
| GET | `/api/plugins` | — | 插件列表与安装/启用状态 |
| GET | `/api/plugins/disclaimer` | — | 三语免责声明正文、版本与受管插件 id（`src/plugin-disclaimer.js`） |
| POST | `/api/plugins/:id/consent` | `lang`（zh/ja/en） | 写入同意记录到 `data/plugin-consent.json`；非受管插件或非法语言返回 400 |
| POST | `/api/plugins/:id/install` | — | 下载并安装插件包；受管抓取插件未同意返回 403 `DISCLAIMER_REQUIRED` |
| POST | `/api/plugins/:id/toggle` | `enabled` | 加载/卸载插件；未同意的受管插件启用时返回 403 `DISCLAIMER_REQUIRED` |
| DELETE | `/api/plugins/:id` | — | 删除插件目录、zip、状态与同意记录，返回 `freedBytes` |
| GET | `/api/cache` | — | 返回 `{ thumbs:{count,bytes}, pages:{count,bytes}, totalBytes }`，不返回绝对路径 |
| POST | `/api/cache/clear` | — | 清理 `data/thumbs` 与 `data/page-cache` 白名单缓存，返回 `removed/thumbsRemoved/pagesRemoved/freed` |
| GET | `/api/about/features` | — | 读取本地 `CHANGELOG.md` 解析的版本列表 `{ items, source:'local', file, updatedAt }`；读取失败返回 500 |

---

## 8. 开发约定与已知边界

### 8.1 版本与发布

- 当前版本 `0.45.0`；**只有用户明确说「升版本」时才升**。
- 日常改代码/修 bug：不改版本号、不写 CHANGELOG、不提交、不推送。
- 升版本时统一同步版本串与文档：`package.json`、`package-lock.json`（顶层与 `packages.""` 两处）、`server.js` 启动日志、`public/app.js` 文件头、`public/js/settings.js` 设置页页脚、`public/js/about.js` 的 `ABOUT_APP_VERSION`、`README.md`、`ARCHITECTURE.md` 适用版本、`CHANGELOG.md`（头部当前版本 + 新条目）；补 CHANGELOG → 跑相关专项验证 → 提交/打 tag/Release → 同步 GitHub。

### 8.2 测试纪律

- 开发阶段不启动客户端、不跑历史测试集；验证用 `node --check`、CSS 括号平衡、纯 Node 沙箱。
- 升版本时只跑「改动模块 → 对应专项脚本」+ 一次关键冒烟；旧断言被新需求推翻就直接改断言。
- **重要教训**：沙箱验证不要 `require('./src/store.js')` 后调用 `upsertComic()/save()` 等真实方法——`upsertComic()` 内部会 `store.save()` 覆盖 `data/library.json`。要用纯假对象，或先备份数据文件。2026-12-10 曾因此误写 4 条测试数据，已从运行中的客户端内存导出 2536 条恢复。
- 沙箱里的作品数据必须带 `metaSource`（如 `'online'`），否则 `normalizeLocalTags()` 会清空 tags，造成假失败。

### 8.3 接口/前端改动检查清单

0. 新增前端脚本 → 在 `public/js/modules.json` 登记并声明对外导出的全局函数白名单，并同步 `public/index.html` 的 `<script>` 顺序与缓存参数；跨文件调用未声明导出会被 `npm run arch:check` 拒绝（新代码优先用 `window.IceDay.<域>`）。
1. 新增 `data-*` 可点元素 → 同步更新 `public/js/ui-events.js` 全局 click 的 selector。
2. 新增后端 action（如 `bundleMeta`）→ 同步更新 `src/routes/comic-actions.js` 的正则白名单，否则分支永远不可达。
3. 新增视图 → 同步 `applyHash()` 白名单、`render()` 分支、`PAGED_VIEWS`、`renderNav()` 计数。
4. 涉及排序字段 → 先 `String(v ?? '')` 再 `localeCompare`，避免历史数据缺字段导致整页 500。
5. 涉及合集元数据 → 记住标签是读时派生，写要落到分册或 `bundleMeta`。
6. 涉及文件移动/删除 → 先确认目标不在程序目录，失败要回滚，用户数据按 ID 迁移；搬文件夹统一用 `src/fsmove.js`（异步场景用 `moveFolderAsync`），重名落点用 `uniqueDest`，不要复制实现。
7. 涉及合集成员变更 → 统一调用 `src/bundles.js` 的 `attachByIds/detachByIds`，不要直接改 `inBundleId` / `duplicateHandled`。

### 8.4 已知边界

- 在线元数据适配器依赖站点结构，站点改版可能失效；建议配合手动录入/HTML 导入。
- 章节子目录会展平成一条阅读序列，暂无独立卷管理。
- `cbz/cbr/cb7` 未做内部页解析，压缩包入库依赖外部解压工具。
- 单用户本地 JSON，无云同步与账号体系；尚未打包单文件 exe。
- 浏览器模式下原生对话框、资源管理器定位、抓取窗口不可用，相关接口会返回明确错误。
- 本地 HTTP 没有用户账号体系，靠回环 Host / Origin / Sec-Fetch-Site 校验挡住网页跨站调用；同一台机器上的其他本地程序仍可直接请求，别把服务端口暴露到局域网。

---

## 9. 功能模块接口（逐模块契约）

> 每个功能模块一节：归属文件、依赖插件与消失条件、HTTP 路由、后端导出、前端接入、数据字段。
> 「核心」模块只依赖 `src/` 与 `public/js/`；「插件」模块的接口只在插件已安装且已加载时存在（`src/plugin-manager.js#dispatch` 只分发给已加载插件，未加载自然 404）。
> 插件后端统一导出 `create(ctx) => { handle(req,res,u,body) → falsy | 已写响应 }`；插件前端由 `loadPluginFrontends()` 加载，通过 `window.IceDay<域>` 暴露钩子给核心，核心调用一律用可选链。

### 9.1 插件管理（核心）

- **归属**：`src/plugin-manager.js`、`src/plugin-disclaimer.js`、`src/routes/plugins.js`；前端 `public/js/plugins.js`、`public/js/settings.js`、`public/js/settings-events.js`、`public/js/plugin-disclaimer.js`。
- **依赖与消失条件**：核心常驻。插件目录 `plugins/<目录>/plugin.json` 存在即已安装；`data/plugin-state.json` 的 `enabled:false` 为卸载（缺省加载，两个抓取插件缺省不加载，需显式 `true` 且通过免责声明）。
- **HTTP**：`GET /api/plugins`、`GET /api/plugins/store`、`POST /api/plugins/store/refresh`、`POST /api/plugins/:id/install`、`POST /api/plugins/:id/toggle`、`DELETE /api/plugins/:id`、`GET /api/plugins/:id/asset?file=frontend.js|frontend.css`、`GET /api/plugins/disclaimer`、`POST /api/plugins/:id/consent`；`src/routes/plugins.js` 在 `/api/plugins` 之外的请求上先调用 `pluginManager.dispatch()`，是所有插件路由的总入口。
- **后端导出**：`pluginManager.{ list, available, snapshot, store, storeSnapshot, status, install, uninstall, asset, handler, dispatch, setEnabled, isEnabled, findInstalled, setContext, invalidate, reload, runEnrichFallbacks, DOWNLOAD_URL, PLUGIN_DIR, PLUGINS_DIR, STATE_FILE }`，内置可安装清单 `KNOWN`（`duplicate-review` 虽登记在 `KNOWN` 供包地址解析，但 `available()/catalogFromKnown()/storeSnapshot()` 均过滤它，不出现在商店/可安装列表）。`entryStatus` 对 `duplicate-review` 返回 `hidden: true`（前端据此隐藏渲染，但仍保留在 `/api/plugins` 的 `plugins` 数组中供 `loadPluginFrontends()` 加载其前端脚本）。
- **前端**：`refreshPluginState()`、`pluginById(id)`、`pluginEnabled(id)`、`fetchPluginsLoaded()`、`fetchPluginStore(force)`、`storeItemsWithLocal()`、`loadPluginFrontend(plugin)`、`loadPluginFrontends(plugins)`；`state.plugins / state.pluginAvailable / state.plugin / state.pluginStore`。
- **数据字段**：`data/plugin-state.json`（`{ [id]: boolean }`）、`data/plugin-consent.json`（`{ [id]: { version, lang, acceptedAt } }`）、`plugins/<id>.zip`（离线安装包，zip 内为插件文件根目录）。

### 9.2 重复检视库（随抓取插件自动启停的插件 `duplicate-review`）

- **归属**：`plugins/duplicate-review/{plugin.json,backend.js,domain.js,frontend.js,frontend.css}` 与 `plugins/duplicate-review.zip`；核心保留 `src/work-identity.js`（作品身份判定）与 `src/duplicate-review-link.js`（兼容链接层，按插件启用状态转发或返回安全空值）。
- **依赖与消失条件**：`enabledFor()` 对 `duplicate-review` 返回派生值 `fetchPluginLoaded()`——`JMComic-Tag-Skill` 或 `Ehentai-Tag` 任一在 `data/plugin-state.json` 为 `true` 且目录已安装即启用；两者都未加载/未安装则自动关闭；自身状态不参与（本地默认记 `false`，仅作默认关闭标记）。它不出现在设置页插件列表/商店，`POST /api/plugins/duplicate-review/toggle|install` 与 `DELETE /api/plugins/duplicate-review` 均返回 400 `AUTO_PLUGIN`。自动关闭（目录不存在）时：`/api/duplicates/*` 404；bootstrap 过滤 `isDuplicates` 文件夹、`stats.dupCount=0`；`queryComics()` 不放行 `inDuplicates`（缓存键含插件状态）；启动不建 `duplicates/` 目录、不认领孤儿；左栏「重复检视库」、检视库视图、「检测重复」按钮、比对/编辑/预览弹窗与 `frontend.css` 全部不出现。`inDuplicates` 记录与 `duplicates/` 文件夹保留不删。
- **HTTP**（`backend.js` 分发）：`GET /api/duplicates`（待处理清单 + 检视库条目）、`GET /api/duplicates/status`、`GET /api/duplicates/list`、`GET /api/duplicates/compare?id=`、`POST /api/duplicates/fetch|edit|heal|delete|move|restore|to-bundle|replace|open`（参数见 §7.7）。
- **后端导出**：
  - `plugins/duplicate-review/domain.js`：`DUPLICATES_DIR, FOLDER_NAME, sameWork, sequelInfo, isSequelPair, findDuplicates, moveDuplicates, listDuplicates, restoreDuplicates, deleteDuplicates, replaceKeeper, ensureFolder, adoptOrphans, compareDuplicate, healDuplicates, duplicateStatus`；
  - `src/duplicate-review-link.js`：`PLUGIN_ID, DUPLICATES_DIR, active(), domain(), sameWork/isSequelPair/sequelInfo` 及上述领域函数的门面（未启用返回安全空值：`duplicateStatus → {pending:0,stored:0,total:0,scannedAt:'',available:false}`、`listDuplicates → {items:[],count:0}` 等）；核心 `src/services/read-models.js / startup.js / routes/library.js / api-shared.js` 只经此门面访问；
  - `plugins/duplicate-review/backend.js`：`module.exports = () => ({ handle })`。
- **前端**：`window.IceDayDuplicates = { isOpen, card, selectBar, updateSelectionUI, restoreSelected, deleteSelected, offerCleanup, resumeReaderReturn, clearReaderReturn, showCompare, preview, toBundle, restoreItem, deleteItem, replaceItem }`；核心在 `views-home.js / render.js / selection.js / ui-events.js / actions-import.js / reader-ui.js` 中一律以 `window.IceDayDuplicates?.xxx?.()` 可选调用，未加载不抛错；`public/js/modules.json` 不包含插件前端。
- **数据字段**：作品记录 `inDuplicates, duplicateOf, duplicateReason, duplicateAt, duplicateHandled, originalPath, dupExempt`；检视库文件夹在 `library.json#folders` 中带 `isDuplicates:true`；磁盘目录 `duplicates/`。

### 9.3 抓取失败库（核心数据 + 抓取插件门面）

- **归属**：`src/failed.js`、`src/routes/history-failed.js`、`src/services/startup.js`；前端 `public/js/views-home.js`（`viewGrid/isFailedFolder`）、`public/js/render.js`、`public/js/routing.js`、`public/js/nav.js`、`public/js/selection.js`、`plugins.js#fetchPluginsLoaded()`。
- **依赖与消失条件**：界面属于 `JMComic-Tag-Skill` / `Ehentai-Tag`（兼容 `JMComic`）插件能力，任一已加载才显示；两者都未加载时左栏入口/徽标、`view=failed`（自动回落 `home`）、搜索失败提示与卡片角标、设置页失败重抓/失败名单按钮不出现；`inFailed` 标记与失败名单保留，插件重新启用即恢复。
- **HTTP**（核心 `src/routes/history-failed.js`）：`GET /api/failed/list`、`GET /api/failed/status`、`POST /api/failed/restore`、`POST /api/failed/open`、`POST /api/failed/open-list`；重抓接口 `POST /api/failed/retry` 与 `POST /api/metadata/batch-fetch`（`scope:'failed'`）由 `JMComic-Tag-Skill` 插件后端提供。
- **后端导出**：`src/failed.js#ensureFolder, markFailed, restoreFailed, releaseFailedMembers, listFailed, failedStatus, writeFailureList`（`src/api-shared.js` 转出）。
- **前端**：`fetchPluginsLoaded()`、`isFailedFolder()`、`failedSelectBar()`（`selection.js`）、`retryFailedItems(ids)`、`restoreFailedItems(ids)`、`openFailedList()`、`openFailedLocation()`（`nav.js`）；`state.failed / state.failedReasons / state.selectKind='failed'`。
- **数据字段**：`inFailed, failedReason, failedAt, failedOriginalPath, failedOriginalRoot`；磁盘 `failed/`（迁移兜底）与 `data/抓取失败名单.txt`。

### 9.4 JM 抓取插件（`JMComic-Tag-Skill`）

- **归属**：`plugins/JMComic-Tag-Skill/{plugin.json,backend.js,batch.js,frontend.js}`；补充件 `extension/`、`extension-firefox/`（`plugin.json#supplements`）。
- **依赖与消失条件**：需用户通过免责声明确认且 `enabled:true`；未加载时详情页禁漫号字段/抓取按钮、设置页批量抓取卡片、快捷键 `hotkeyFetchMeta` 与全部后端接口消失（404）。
- **HTTP**：`POST /api/comics/:id/fetch-metadata`、`GET /api/metadata/batch-status`、`POST /api/metadata/batch-fetch`（`scope: pending|failed|all`）、`POST /api/metadata/batch-cancel`、`POST /api/failed/retry`、`/api/metadata/title-noise`；核心共享 `/api/jm/account`、`/api/jm/login-test`、`/api/browser/*`、`/api/extension/*` 仍在 `src/routes/integrations.js`。
- **后端导出**：`create() => { handle, batchStatus }`（`batch.js` 提供批量状态机 `startBatch/startFailedRetry/batchPending/runBatchFetch/...`）。
- **前端**：`window.IceDayJmTag = { detailFieldHtml, detailActionHtml, fetchHtml, batchHtml, fetchMeta, askFetchMetaCode, ... }`；`window.IceDayExtraFetch = { fetchHtml, batchHtml }` 兼容别名；核心接入点：`detail.js` 字段/按钮、`settings.js` 设置区块（`fetchHtml/batchHtml`）、`keyboard.js` 快捷键。
- **数据字段**：作品 `metaSource` 等抓取元数据、抓取任务状态、`data/import-checkpoint.json`（断点）、`data/抓取失败名单.txt`。

### 9.5 Ehentai 抓取插件（`Ehentai-Tag`）

- **归属**：`plugins/Ehentai-Tag/{plugin.json,backend.js,frontend.js}` 及 `tags.zh.json` 等词库。
- **依赖与消失条件**：需免责声明确认且 `enabled:true`；未加载时详情页 Ehentai 按钮、设置页批量区块与 `/api/ehentai-tag/*` 全部消失。
- **HTTP**：`POST /api/ehentai-tag/fetch`、`GET /api/ehentai-tag/status`、`GET /api/ehentai-tag/pending`、`POST /api/ehentai-tag/bind`、`GET /api/ehentai-tag/thumb`、`GET /api/ehentai-tag/batch-status`、`POST /api/ehentai-tag/batch-fetch`、`POST /api/ehentai-tag/batch-cancel`。
- **后端导出**：`create() => { handle }`。
- **前端**：`window.IceDayEhentaiTag = { pollPending, closeEhModal, dHashFromImage, hamming, batchHtml, initBatch, refreshEhBatch, detailActionHtml, fetchDetail }`；核心接入点 `detail.js#detailActionHtml`、`settings.js#batchHtml`。
- **数据字段**：作品 Ehentai 元数据字段与封面缓存。

### 9.6 和谐模式（插件 `harmony-mode`）

- **归属**：`plugins/harmony-mode/{plugin.json,backend.js,frontend.js,frontend.css}` 及同名 zip。
- **依赖与消失条件**：未加载时顶栏开关、设置卡片、模糊样式与校验接口消失；核心保存的密码/密保/豁免标签保留（`/api/settings` 的和谐字段校验留在核心）。
- **HTTP**：`POST /api/harmony/verify`、`POST /api/harmony/security-check`。
- **后端导出**：`create() => { handle }`。
- **前端**：`window.IceDayHarmony = { init, mountSettings, applyHarmony, askHarmonyPass, toggleHarmony, harmonyQuestions, harmonyQaRowHtml, syncQaRows, saveHarmonyQa, openHarmonyPasswordSetup, clearHarmonyPassword }`；核心接入点 `routing.js#init`、`render.js#mountSettings`、`ui-events.js`、`keyboard.js`（`hotkeyHarmonyToggle`）。
- **数据字段**：设置中的和谐密码哈希/密保/豁免标签（`harmonyExempt` 派生，核心 `/api/settings` 校验）。

### 9.7 锁屏（插件 `screen-lock`）

- **归属**：`plugins/screen-lock/{plugin.json,backend.js,frontend.js,frontend.css}` 及同名 zip。
- **依赖与消失条件**：未加载时顶栏「锁屏」、全屏遮罩、设置卡片、快捷键 `hotkeyScreenLock` 与接口消失；`data/screen-lock.json` 配置保留。
- **HTTP**：`GET /api/screen-lock/status`、`POST /api/screen-lock/lock`、`POST /api/screen-lock/verify`、`POST /api/screen-lock/password`、`POST /api/screen-lock/settings`。
- **后端导出**：`create() => { handle }`。
- **前端**：`window.IceDayScreenLock = { init, mountSettings, lock, refresh, getStatus }`；核心接入点 `routing.js` 启动时 `await init()`、`render.js#mountSettings`、`keyboard.js`（`hotkeyScreenLock`）、`settings.js` 快捷键可见性。
- **数据字段**：`data/screen-lock.json`（scrypt 加盐 PIN 哈希、自动锁屏分钟数、locked 状态）。

### 9.8 呼吸柔雾背景色（插件 `breath-bloom`）

- **归属**：`plugins/breath-bloom/{plugin.json,backend.js,frontend.js,frontend.css}` 及同名 zip。
- **依赖与消失条件**：未加载时设置卡片、背景色注入与接口消失。
- **HTTP**：`GET /api/breath-bloom/status`、`POST /api/breath-bloom/settings`。
- **后端导出**：`create() => { handle }`。
- **前端**：`window.IceDayBreathBloom = { init, mountSettings, applyBloom, palettes }`；核心接入点 `routing.js#init`、`render.js#mountSettings`。
- **数据字段**：设置中柔雾背景色选择（随插件状态保留）。

### 9.9 DLsite 正版链接（插件 `dlsite-link`）

- **归属**：`plugins/dlsite-link/{plugin.json,backend.js,frontend.js}`（及 zip）。
- **依赖与消失条件**：未加载时详情页 DLsite 按钮/链接面板与接口消失。
- **HTTP**：`GET /api/dlsite-link/links`、`POST /api/dlsite-link/search`、`POST /api/dlsite-link/save`、`POST /api/dlsite-link/remove`。
- **后端导出**：`create() => ({ handle })`。
- **前端**：`window.IceDayDlsiteLink = { detailActionHtml, loadLinks, openSearch }`；核心接入点 `detail.js#detailActionHtml`。
- **数据字段**：作品 `dlsiteUrl` 及相关匹配记录。

### 9.10 书库、扫描与文件管理（核心）

- **归属**：`src/routes/library.js`、`src/routes/library-nav.js`、`src/routes/library-ops.js`、`src/scanner.js`、`src/store.js`、`src/import-stages.js`；前端 `public/js/actions-import.js`、`library-actions.js`、`nav.js`、`drag.js`、`views-home.js`。
- **依赖与消失条件**：核心常驻（检视库相关 `healDuplicates`/`ensureFolder`/`adoptOrphans` 经链接层随插件门控）。
- **HTTP**：`POST /api/fs/browse|pick-folder|pick-file`、`POST /api/library/preview|add|refresh|import/cancel|reorder|rename|level|info|reveal|move|remove|remove-missing|enabled`、`GET /api/comics/reveal|reveal-page`、`GET /api/bootstrap`、`POST /api/flush`。
- **后端导出**：各路由处理函数；核心能力经 `src/api-shared.js` 提供（`scanRoot, loadScanIndex, importArchive, sanitizeAppRoot, ensureFailedFolder, folderEntry, folderStats, sameWork, ...`）；`src/services/read-models.js#{bootstrapPayload, queryComics, folderEntry, folderStats, inFolder, alignedRanges}`。
- **前端**：`window.IceDay.actionsImport = { closeMenus, openAddMenu, addLocalFolder, addLocalFile, importPath }`、`window.IceDay.actionsDelete = { knownComic, namesOf, askRemove, applyRemove, deleteComic, moveDetailToCollection }`；`bootstrap()`、`go()`、`navSidebar()` 等路由入口在 `routing.js`。
- **数据字段**：`library.json` 的 `folders[] / comics[] / scanIndex`（见 §2）；作品路径字段 `path/folderPath/folderName/folderRoot`；停用书库 `enabled`。

### 9.11 作品详情、元数据与转存（核心）

- **归属**：`src/routes/comics.js`、`src/routes/comic-actions.js`、`src/services/read-models.js`、`src/services/media.js`、`src/services/import-edit.js`、`src/metadata.js`；前端 `public/js/detail.js`、`detail-edit.js`、`modals.js`、`library-actions.js`。
- **依赖与消失条件**：核心常驻；单部抓取 `/api/comics/:id/fetch-metadata` 与 Ehentai 按钮属插件，未加载时对应入口隐藏、接口 404。
- **HTTP**：`GET /api/comics`、`GET /api/comics/:id`、`POST /api/comics/:id/<what>`（元数据/评分/书评/进度/收藏/封面、转存/应用抓取等，白名单见 `src/routes/comic-actions.js`）、`POST /api/comics/batch-delete|move|recycle|unfavorite`、`GET /api/home`、`GET /api/profile`、`GET /api/read-stats`、`GET /api/stats`、`GET /api/year-report`。
- **后端导出**：`src/services/import-edit.js#{applyFetched, canAdoptFetchedCode, editComicInfo, parseMetadataAny}`、`src/metadata.js#{fetchOnline, isSiteName, testJmLogin}`、`src/services/media.js#{serveMedia, serveThumb}`、`src/display-title.js#displayTitleOf`、`src/api.js#helpers`（`applyFetched, canAdoptFetchedCode, renameComicFolderToTitle, renameComicFolderForFetched, displayTitleOf, testJmLogin, fetchOnline`）。
- **前端**：`api()`、`go()`、`knownComic()`、`window.IceDay.actionsDelete` 等；详情页插件扩展点 `window.IceDayJmTag?.detailFieldHtml/detailActionHtml`、`window.IceDayEhentaiTag?.detailActionHtml`、`window.IceDayDlsiteLink?.detailActionHtml`。
- **数据字段**：§2.2 作品字段（`title, code, authors, tags, characters, works, description, favorite, collectionId, progress, reviews, ...`）。

### 9.12 合集（核心）

- **归属**：`src/bundles.js`、`src/services/bundles-service.js`、`src/routes/comics.js` 的 `/api/bundles/*`、`src/routes/comic-actions.js`；前端 `public/js/actions-bundle.js`、`detail.js`、`ui-events.js`。
- **依赖与消失条件**：核心常驻；检视库里的「与正主做成合集」入口随 `duplicate-review` 插件出现/消失。
- **HTTP**：`GET /api/bundles`、`GET /api/bundles/candidates`、`POST /api/bundles/merge|edit|dissolve`、`POST /api/duplicates/to-bundle`（插件提供）。
- **后端导出**：`src/bundles.js#{attachByIds, detachByIds}`、`src/services/bundles-service.js#{createBundle, editBundle, dissolveBundle, visibleComics, bundleMembers, bundleReadingProgress, refreshBundleCover, refreshBundleSnapshots}`；`store.withBundleTags()` 读时派生。
- **前端**：`window.IceDay.actionsBundle = { openBundleEditor, loadBundleCandidates, paintBundleEditor, paintBundleChosen, setupBundleDrag, startBundleRowDrag, paintBundleCandidates, saveBundle, dissolveCurrentBundle, bundleFromSelection }`。
- **数据字段**：合集记录 `isBundle, bundleIds, title, tags, authors, ...`；成员 `inBundleId, albumId, chapterSort, albumTitle`。

### 9.13 标签、搜索与个人中心（核心）

- **归属**：`src/routes/tags.js`、`src/tag-normalize.js`、`src/author-tags.js`、`src/search-query.js`、`src/store.js`；前端 `public/js/search.js`、`routing.js`（`renderTags`）、`detail-edit.js`、`profile.js`。
- **依赖与消失条件**：核心常驻。
- **HTTP**：`POST /api/tags/rename|merge|similar|suggest`、`GET /api/tags/recommend`、`/api/tags/aliases`、`/api/tags/equivalents`、`/api/ignored-tags`、`POST /api/ignored-tags/purge`、`/api/shelf-tags`、`/api/pin-tags`、`/api/tag-order`、`/api/collections`、`/api/collections/rename`；搜索走 `GET /api/comics?q=&searchField=&tag=&tagField=&tagMode=`。
- **后端导出**：`store.{renameTag, suggestTags, purgeIgnoredAll, stripIgnoredFrom, canonicalKey, withBundleTags}`、`tag-normalize.js#{ignoredKey}`、`author-tags.js#{splitAuthorTag, normalizeAuthorTags, normalizeAuthorTagsForTitle}`、`search-query.js#{parseSearchQuery, matchSimple, matchComplex, matchField}`。
- **前端**：`renderTags()`、`doSearch()`、`applyHash()`、`visibleMeta()`；`state.{q, searchField, tag, tagField, aliasHints}`。
- **数据字段**：`tags/authors/characters/works/shelfTags`、`excludedMeta`、`user.json` 的 `ignoredTags, tagAliases, equivalentTags, tagOrder, pinTags, collections`。

### 9.14 收藏夹、书签、回收站、阅读历史（核心）

- **归属**：`src/routes/comics-actions.js`、`src/routes/history-failed.js`、`src/recycle.js`、`src/recycle-path.js`、`src/services/read-models.js#bookmarksPayload`；前端 `public/js/bookmarks.js`、`views-home.js`（`viewRecycle` 与历史卡片）、`selection.js`、`profile.js`。
- **依赖与消失条件**：核心常驻（书签视图在 `public/js/bookmarks.js`、回收站视图在 `views-home.js#viewRecycle`，均已从原 `duplicates.js` 拆回核心，不随重复检视库插件消失）。
- **HTTP**：`GET /api/recycle`、`POST /api/recycle/restore|purge`、`POST /api/comics/recycle`、`GET /api/bookmarks`、`POST /api/bookmarks`、`POST /api/comics/unfavorite`、`GET /api/history`、`/api/collections`。
- **后端导出**：`src/recycle.js#listRecycle` 等回收站读写、`src/recycle-path.js#{RECYCLE_DIR, inRecycleDir, inRecycle, readableDirOf, canRead, localPathOf, effectiveCoverOf}`、`read-models.js#bookmarksPayload`、`routes/comics-actions.js` 路由。
- **前端**：`viewBookmarks()`、`bookmarkCapacity()`、`bookmarkLayout()`、`openBookmark(id)`、`editBookmarkReason(id)`、`deleteBookmark(id)`（`modules.json` 的 `bookmarks.js` 导出白名单）；`viewRecycle()`；`restoreRecycle(ids)`、`purgeRecycle(ids)`；`state.bookmarks / state.recycle`。
- **数据字段**：`favorite, collectionId`；`user.json#bookmarks[]`（`id, comicId, page, reason, createdAt`）；`lost, recycledPath, recycledAt, inRecycle`。

### 9.15 阅读器（核心）

- **归属**：`src/reader-pages.js`、`src/services/media.js`、`src/routes/system.js`（`/api/thumb`、`/api/flush`）、`src/routes/settings.js`（`/api/reader-cache*`）；前端 `public/js/reader.js`、`reader-ui.js`、`reader-crop.js`、`backgrounds.js`。
- **依赖与消失条件**：核心常驻；阅读器内「返回比对弹窗」行为由 `window.IceDayDuplicates.resumeReaderReturn/clearReaderReturn` 可选钩子提供，插件未加载时自动跳过。
- **HTTP**：`GET /media/*`、`GET /thumb?path=`、`POST /api/thumb`、`POST /api/flush`、`GET /api/reader-cache`、`POST /api/reader-cache/clear`、`/api/reader-themes`、`POST /api/reader-themes/apply`。
- **后端导出**：`src/services/media.js#{serveMedia, serveThumb}`、`src/reader-pages.js`、`src/habits.js#{HABITS}`、`src/display-title.js`；裁剪与高清化在前端 `reader-crop.js`/`reader.js`。
- **前端**：`openReader(id, page)`、`closeReader()`、`flip()`、`applyReaderBg()`、`applyComicHabit()`、`setDefaultHabit()`、`openBookmarkModal()`、`show()`、`seqGo()` 等（`reader-ui.js` 导出白名单见 `modules.json`）。
- **数据字段**：`progress, lastRead, readerHabit, pageCount, chapters`；书签 `page`；缓存 `data/page-cache`、`data/thumbs`。

### 9.16 导入导出、压缩包与转发（核心）

- **归属**：`src/routes/exports.js`、`src/routes/forward.js`、`src/routes/integrations.js`（剪贴板导入）、`src/import-stages.js`、打包/转发相关模块；前端 `public/js/package.js`、`views-home.js#viewForward`、`actions-import.js`。
- **依赖与消失条件**：核心常驻；压缩包自动解压抓取依赖联网抓取插件时，未加载则降级为纯本地元数据（入口不消失）。
- **HTTP**：`/api/exports*`、`POST /api/exports/open`、`POST /api/package`、`GET /api/forward/list`、`GET /api/forward/contents`、`POST /api/forward/create|delete|reveal`、`POST /api/metadata/clipboard`、`POST /api/metadata/import`。
- **后端导出**：`src/routes/exports.js`、`src/routes/forward.js` 路由函数；`import-stages.js`、`src/services/import-edit.js`、`src/util.js#pathBytes` 等。
- **前端**：`viewForward(items)`、`showForwardContents(id)`、`revealForward(id)`、`deleteForwardItem(id)`、`compressSelected()`（`selection.js`）、`importPath(folder)`。
- **数据字段**：转发记录、导出记录、作品 `archiveImported` 等导入标记。
- **作品数据加密防篡改**（`src/works-crypto.js` + `src/works-package.js` + `src/works-meta.js`）：顶栏「打包 → 作品数据」导出时把明文作品数据用 AES-256-GCM 认证加密后写入 zip 内 `data/works-meta.json`（外层 `kind:'chaste-workdata-enc'`，内置密钥，零新依赖；返回 `encrypted:true`）；读取端 `readWorkPackageInfo()` 只接受认证通过的加密包，文件任何字节被改动即 `tampered` 拒绝加载、旧明文包 `legacy` 跳过并警告，`applyWorksMeta` 结果带 `skipped/warnings`；用户数据包（`用户数据_*.zip`）不在此机制内。

### 9.17 设置、背景、缓存、关于与更新（核心）

- **归属**：`src/routes/settings.js`、`src/routes/backgrounds.js`、`src/routes/system.js`、`src/routes/stats.js`、`src/services/backgrounds.js`；前端 `public/js/settings.js`、`settings-events.js`、`backgrounds.js`、`appearance.js`、`about.js`、`year-report.js`、`fetch-tools.js`。
- **依赖与消失条件**：核心常驻；设置页中的和谐/锁屏/柔雾/插件卡片分别由对应插件挂载，插件未加载时槽位为空；失败库相关批量抓取设置由抓取插件提供。
- **HTTP**：`GET/POST /api/settings`、`POST /api/settings/bg-image`、`/api/settings/bg-history*`（含 `/bg-history/file`、`/scope`）、`GET /api/cache`、`POST /api/cache/clear`、`GET /api/stats`、`GET /api/year-report`、`GET /api/about/features`、`POST /api/proxy/apply|status|test`、`/api/plugins/*`（见 §9.1）。
- **后端导出**：`src/services/backgrounds.js#{publicSettings}`、`src/routes/settings.js`、`src/services/read-models.js` 统计与 bootstrap。
- **前端**：`render()` 设置分支、`applyAppBackground()`、`applyDisplayPreset()`、`applyReaderTheme()`、`openSettings` 相关渲染、可选挂载 `window.IceDayHarmony?.mountSettings?.()`、`window.IceDayScreenLock?.mountSettings?.()`、`window.IceDayBreathBloom?.mountSettings?.()`。
- **数据字段**：`user.json#settings`（阅读习惯、背景、显示、代办、和谐字段等）、背景历史、`data/thumbs`、`data/page-cache`。

