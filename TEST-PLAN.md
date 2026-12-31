# IceDay 测试方案与模块化评估

> 适用版本：v0.45（`0.45.0`）｜编制：2026-12-31｜状态：**待审查，未执行**
>
> 关联文档：`ARCHITECTURE.md`（架构与接口总表）、`AGENTS.md`（六步与门禁）。本方案只定义「测什么、怎么测、怎样算过、怎么降耦」；本轮不写测试代码、不改产品源码。

---

## 1. 结论摘要

- **P0 被测接口**：`POST /api/comics/recycle`（刚完成的「删除合集 = 连同全部成员移入回收站」改动）。先把它测透，再按业务域铺开。
- **覆盖范围**：18 个路由模块、116 条可按字面量枚举的 `/api/` 路径（另有 `/api/comics/:id/<what>` 等动态子操作）；31 个前端脚本；插件接口只测契约与启停，不测第三方站点真实行为。
- **测试方式**：零新增依赖，使用 Node 18+ 内置 `node:test` + 复制式隔离沙盒 + 真实 HTTP 请求；UI 流程用现有客户端做半自动/人工流程卡核对。绝不拿真实 `data/` 做破坏性测试。
- **模块化结论**：**C 级（约 45/100，中等偏耦合）**。已有较清楚的领域模块与纯函数，但存在 1 个上帝模块 `src/api-shared.js`（1868 行、170 个导出、22 个模块引用它、2 个循环依赖）、1963 行的 `store.js`、以及前端 31 个脚本全共享全局作用域（约 1211 处跨文件全局调用）。
- **降耦路线**：**先测试护栏，再拆结构**——P0 沙盒与接口测试 → P1 打破 2 个循环依赖 → P2 把 `api-shared.js` 拆成领域模块（原文件保留门面兼容）→ P3 前端模块边界与事件分发拆分 → P4（可选、高风险）拆 `store.js`。每阶段独立登记计划、独立验收、可单独回退。

---

## 2. 测试目标、范围与优先级

### 2.1 目标

1. **接口正确**：每个被测接口的入参、返回体、状态码、落盘副作用和失败路径符合契约。
2. **流程闭环**：从界面操作到接口、JSON、磁盘文件夹、重新加载后的状态一致，无「界面说删了、磁盘还在」或反向问题。
3. **不破坏真实数据**：测试在隔离沙盒运行，真实 `data/library.json`、`data/user.json`、书库文件夹前后 SHA-256 不变。
4. **可回归**：新增测试可重复执行，失败能定位到接口/模块；为后续降耦提供安全网。
5. **可度量**：用依赖图、循环依赖、扇入扇出、文件规模、跨模块调用数衡量模块化程度与降耦效果。

### 2.2 范围与优先级

| 优先级 | 范围 | 说明 |
| --- | --- | --- |
| **P0** | 回收站与删除链路：`POST /api/comics/recycle`、`GET /api/recycle`、`POST /api/recycle/restore`、`POST /api/recycle/purge`、`POST /api/comics/purge-lost`、选择模式删除、卡片 `×` 删除、合集删除确认/结果弹窗 | 刚改动的接口，回归风险最高；接口 + 流程都必须全过 |
| **P1** | 作品列表/详情/搜索分页；书库添加/刷新；合集 CRUD；标签体系；收藏夹；书评/收藏；重复检视库；阅读/进度/书签/历史；备份 | 核心日常使用链路，至少覆盖正常流 + 关键边界 |
| **P2** | 元数据抓取（用本地 mock 页面/固定响应，不依赖站点在线）、失败库、导出/转发、统计/年度报告、个人中心、设置/背景/主题、插件启停、扩展桥接、防盗链/静态资源 | 按域补契约与冒烟；外部站点只测可离线复现的部分 |

### 2.3 明确不做

- 不做真实 `data/`、真实书库目录上的删除/移动/回收站/还原/覆盖测试。
- 不把真实禁漫/E-Hentai 站点可用性当作测试通过条件；抓取类只测解析纯函数、降级与失败路径。
- 不做压力/容量/性能基准与完整安全渗透；只保留回环校验、路径穿越、程序目录保护、请求体上限等基础负向用例。
- 不测试第三方插件内部实现，只测试「未加载 404 / 已加载路由可用 / 免责声明拦截 / 启用禁用后设置保留」。

---

## 3. 测试分层与落盘结构

### 3.1 分层

| 层级 | 名称 | 工具 | 覆盖对象 | 执行时机 |
| --- | --- | --- | --- | --- |
| **L0** | 架构与静态检查 | `node` 脚本（零依赖） | 语法、require 循环依赖、扇入扇出阈值、超大文件、`api-shared` 引用数、前端跨文件调用 | 每次收工 / CI |
| **L1** | 纯模块测试 | `node:test` | `scanner`、`folder-naming`、`tag-normalize`、`search-query`、`bundles`、`recycle`、`author-tags`、`data-backup` 等纯逻辑 | 改到对应模块时 |
| **L2** | API 集成测试 | `node:test` + 真实 HTTP + 临时沙盒 | 18 个路由模块、116 条路径的契约、落盘、失败路径 | 版本验证窗口 / 改到接口时 |
| **L3** | 功能流程测试 | 沙盒 + 现有客户端/浏览器页面 | 从 UI 点击到磁盘/JSON 的端到端流程 | 版本验证窗口 |
| **L4** | 发布验收 | 人工核对 + 门禁 | 测试结果、遗留缺陷、真实数据哈希、GitHub 提交前确认 | 升版本 / 发布前 |

### 3.2 建议目录（后续实施时创建）

```text
tests/
  helpers/
    sandbox.js        # 在系统临时目录搭建隔离副本并启动真实 HTTP 服务
    fixtures.js       # 最小作品/合集/标签/书库夹具与真实数据快照加载
    http.js           # 轻量 fetch 封装：JSON、状态码、错误断言
  unit/               # L1 纯模块 *.test.js
  api/                # L2 接口 *.test.js（recycle.test.js 为 P0 起点）
  flows/              # L3 可选：借助现有 Electron/浏览器驱动的流程脚本
  arch/               # L0 依赖图扫描与阈值断言
```

建议 npm 脚本（零新增依赖，确认后再加）：

```json
{
  "scripts": {
    "test": "node --test tests/",
    "test:api": "node --test tests/api/",
    "test:unit": "node --test tests/unit/",
    "arch:check": "node tests/arch/check.js"
  }
}
```

> 说明：Node 18 起自带 `node:test`，不需要 Jest/Vitest/Playwright。UI 流程优先用现有客户端与浏览器调试能力核对，避免引入新依赖。

---

## 4. 隔离沙盒与数据规范（所有 L2/L3 测试必须遵守）

### 4.1 沙盒搭建

1. 在系统临时目录创建 `os.tmpdir()/iceday-test-<pid>-<随机>/`，**不放在项目目录内**，避免被 `store` 误判为程序目录或污染 git。
2. 复制运行所需文件到沙盒：`src/`、`server.js`、`public/`、`plugins/`（按用例需要）；复制 `data/library.json`、`data/user.json` 作为种子。
3. 在临时目录另建假书库根（例如 `iceday-test-lib-.../manga`），为需要测试的作品创建假文件夹和 1~2 张最小图片文件；把所有作品的 `path / folderPath / folderRoot / cover / recycledPath` 重写到假书库和沙盒 `delete/`，`folders` 同步重写。
4. `ICEDAY_BACKUP_DIR` 指向临时目录，防止测试触发真实 Documents 备份；`PORT` 不使用固定 17820，直接调用沙盒内 `server.start(0)` 获取系统分配端口。
5. 每个用例（或每组用例）重建沙盒；`after` 钩子关闭服务并删除临时目录；失败时保留日志到 `.workbuddy/tmp/` 供排查，排查后立即清理。

### 4.2 两套测试数据

| 数据集 | 内容 | 用途 |
| --- | --- | --- |
| **最小夹具**（确定性优先） | 6~8 部：普通作品、收藏作品、失联作品、3 成员合集、空合集、4 成员合集、重复检视库件、失败库件；每部保证 `metaSource` 存在 | 接口契约、状态转换、错误路径 |
| **真实数据只读快照**（覆盖优先） | 复制当前 `data/library.json` + `user.json` 到沙盒，路径全量重写 | 列表/分页/搜索/标签/合集/统计等回归；不得写回真实文件 |

### 4.3 数据安全红线

- 测试进程启动参数或辅助函数必须打印「沙盒根目录」，断言文件操作都落在沙盒或系统临时目录内。
- 测试前后对真实 `data/library.json`、`data/user.json` 计算 SHA-256 并断言一致（在真实服务未运行时执行；若客户端正在运行，须在报告中注明可能的实时写入来源，不把变化当成本次测试写入）。
- 任何测试失败不得自动回滚真实 `data/`；不运行真实 `delete/`、`duplicates/`、`failed/` 上的清理脚本。
- 不把 `extension.pem`、令牌、账号密码等敏感文件复制进测试产物或上传。

---

## 5. 接口测试方案

### 5.1 接口清单与契约基线（L0/L2）

1. **生成接口清单**：从 18 个 `src/routes/*.js` 中提取字面量路径 + 允许的方法，与 `ARCHITECTURE.md §7` 人工核对，形成 `tests/arch/api-inventory.json`（计划产物）。当前静态扫描：**18 个路由文件、116 条字面量 `/api/` 路径**。
2. **统一契约断言**（每个接口至少覆盖）：
   - 成功：HTTP 200、`Content-Type: application/json`、关键字段存在且类型正确；
   - 业务失败：400/404/409 且 `{ error: string }` 可被前端 `api()` 直接抛给用户；
   - 未命中：`404 { error: '未找到接口：...' }`；
   - 异常：非法 JSON / 缺少 body / 非数组 ids 不导致进程崩溃（当前非法 JSON 由 `server.js` 统一返回 500 `{error:'JSON 格式错误'}`，记为待改进项，不强行改成 400）；
   - 副作用：响应声称的写入必须在重新读取 JSON 或重启沙盒服务后仍成立；
   - 安全基线：`Host` 非回环、`Origin: null` 或跨站 `Sec-Fetch-Site` 被拒绝；`/media` 只允许白名单书库根；静态资源拒绝路径穿越。

### 5.2 P0：`POST /api/comics/recycle` 详细用例矩阵

**接口契约（当前实现）**

- 请求：`POST /api/comics/recycle`，JSON body `{ "ids": string[] }`；非数组或缺失按空数组处理。
- 成功响应（200）：

```json
{
  "recycled": ["作品标题"],
  "dropped": ["文件夹已缺失被移除记录的标题"],
  "failed": [{ "id": "…", "title": "…", "error": "…" }],
  "deleteDir": "…/delete",
  "moved": 0,
  "removed": 0,
  "bundles": ["被移除的合集标题"]
}
```

- 关键语义：
  - 普通作品：文件夹移入 `delete/`（重名走 `uniqueDest`），记录标 `lost`、写 `recycledPath/recycledAt`、`favorite=false`、清除 `collectionId` 与失败库字段；`moved` 增加。
  - 合集 id：没有自身磁盘目录，**展开为 `bundleIds` 全部成员**逐个走普通回收；最后移除合集记录；`bundles` 返回被移除合集标题；成员 `inBundleId` 通过权威 `src/bundles.js#detachByIds` 清理。
  - 成员文件夹已不存在：不移动，进 `dropped`，最后移除记录。
  - 成员移入失败（路径不在书库、程序目录、已在回收站）：该成员进 `failed`，被摘出合集后回到书库显示；其余成员照常回收；合集记录仍移除。

**用例矩阵（R = recycle）**

| 编号 | 类别 | 前置/输入 | 操作 | 期望结果 |
| --- | --- | --- | --- | --- |
| R-01 | 正常 | 普通作品 A（无书评） | `POST {ids:[A]}` | 200；`moved=1`、`recycled=[A.title]`、`failed=[]`；A 文件夹在 `delete/`、原路径消失；A `lost=true`、`recycledPath` 指向新位置、`favorite=false`、`collectionId` 不存在；`GET /api/recycle` 含 A |
| R-02 | 正常 | 合集 B 含 3 部成员 | `POST {ids:[B]}` | 200；`moved=3`、`bundles=[B.title]`、`recycled` 为 3 个成员标题；3 部成员文件夹都在 `delete/` 且 `lost=true`；合集记录从 `library.json` 消失；3 部成员 `inBundleId` 均无；`GET /api/comics/<B>` 为 404 |
| R-03 | 正常 | 合集内有收藏成员、带 `collectionId` | 删除该合集 | 成员 `favorite=false`、`collectionId` 清除；文件夹仍移入回收站 |
| R-04 | 正常 | 合集成员处于失败库（`inFailed=true, failedReason`） | 删除该合集 | 成员失败字段清除；`failed/` 名单文件同步重写，不再列出该成员；其余回收行为不变 |
| R-05 | 边界 | 选中 `[合集 B, B 的成员 M1, 普通作品 C]`（ids 有重复/包含关系） | 调用接口 | 去重后每部只移动一次；`moved = 成员数 + 1`；不会因重复 id 报错或重复进 `failed`；`bundles=[B.title]` |
| R-06 | 边界 | `ids: []`、缺失 `ids`、`ids` 含重复 id | 调用接口 | 不报错；空输入全为 0/空数组；重复 id 第二次不产生新记录 |
| R-07 | 边界 | `ids: ['not-exist-id']` | 调用接口 | 200；`failed` 含 `{id:'not-exist-id', title:'', error:'记录不存在'}`；其余计数为 0，不 500 |
| R-08 | 边界 | 合集成员 M2 的文件夹已从磁盘消失 | 删除该合集 | `dropped` 含 M2 标题；`removed` 增加 1；M2 记录被移除；其余成员正常回收；不把合集壳误报成失联 |
| R-09 | 边界 | 合集成员 M3 已 `lost=true`（此前已移除/已在回收站） | 删除该合集 | M3 不在 `recycled/dropped/failed`；其原状态不被二次移动；合集移除后 M3 无残留 `inBundleId` |
| R-10 | 异常 | 合集成员 M4 的 `path` 不在已添加书库根内 | 删除该合集 | M4 进 `failed`（`路径不在已添加的书库内`）；M4 文件夹原地不动、解除合集归属后在书库可见；其他成员照常回收；合集记录移除 |
| R-11 | 异常 | 成员路径指向程序目录（需合成夹具；可在单元级调用 `recycleIds`） | 删除 | 进 `failed`，错误含「软件程序目录，不能删除」；磁盘不动 |
| R-12 | 边界 | 空合集（`bundleIds: []`） | 删除该合集 | 200；`moved=0`、`bundles=[title]`；合集记录移除，不报错 |
| R-13 | 边界 | 4 成员合集，其中 1 部此前已回收（剩 3 部）；或 3 成员合集已先被摘到 <2 部 | 删除该合集 | 只回收仍在合集内的成员；已回收成员不做二次操作；无孤儿 `inBundleId`；`bundles` 恰好含 1 个标题 |
| R-14 | 边界 | 同时选两个合集 B1、B2 | 调用接口 | `moved` 为两合集成员总数；`bundles` 含两个标题；两者记录均移除 |
| R-15 | 关联 | 删除合集后逐部 `POST /api/recycle/restore {ids: 成员ids}` | 还原 | 每部文件夹回到原路径，`lost/recycledPath/recycledAt` 清除，`pageCount/cover` 重扫；**合集壳不重建**；还原后成员正常显示 |
| R-16 | 关联 | 删除合集后 `POST /api/recycle/purge {ids:[某成员]}` | 彻底删除 | 该成员 `delete/` 文件夹与记录被移除；其余成员不受影响；`GET /api/recycle` 不再列该成员 |
| R-17 | 回归 | 合集 C 仅调用 `POST /api/bundles/dissolve {id:C}` | 解散 | 只移除合集记录并清成员 `inBundleId`；**不移动任何文件夹、不进回收站** |
| R-18 | 回归 | 普通收藏作品调用 `POST /api/comics/unfavorite` 或选择模式「仅取消收藏」 | 取消收藏 | 只清 `favorite/collectionId`；文件夹与记录不动；不进回收站 |
| R-19 | 健壮性 | body 非数组（`ids:"x"` / `{}` / 非法 JSON） | 调用接口 | 非数组按空 ids 返回全零结果；非法 JSON 返回错误 JSON 且服务不崩（当前 500，记录为契约改进项） |
| R-20 | 持久化 | 删除合集后重启沙盒服务（重新加载 `library.json`/`user.json`）或重新 `require` store | 重新读取 | 合集记录仍不存在，成员仍 `lost` 且在回收站列表，`inBundleId` 仍为空；书评/标签/进度仍在 `user.json`/记录覆盖层 |
| R-21 | 幂等/并发 | 同一合集连点两次删除（两次 `POST {ids:[B]}`）；或并发两个相同请求 | 连续调用 | 第一次生效；第二次不产生重复文件夹、不 500、不复活合集；最终 `delete/` 中每个成员只有一份，缺失项以 `failed: 记录不存在` 如实返回 |
| R-22 | 安全/边界 | 在回收站中的记录再次 `ids` 传入 | 调用接口 | 已 `lost` 记录被跳过（不二次移动、不报成功 `moved`）；若为合集成员，合集移除后其 `inBundleId` 仍清除 |

> 说明：R-01~R-22 与上一轮隔离沙盒 34 项断言一一对应并补齐 HTTP 层、持久化、幂等、安全基线。每个用例同时断言真实 `data/` SHA-256 未变化。

### 5.3 P1/P2 各域接口测试矩阵（摘要）

| 域 | 代表接口 | 必测要点 | 优先级 |
| --- | --- | --- | --- |
| 启动与系统 | `GET /api/bootstrap`、`POST /api/flush`、`GET /api/home`、`GET/POST/DELETE /api/reader-themes`、`/api/cache`、`/api/thumb` | bootstrap 不泄露密码/答案；home 行数与 `pool/recent/random`；flush 落盘；主题同名覆盖/删除正在用主题清空 `readerThemeId`；thumb 有/无指纹的缓存头与回退原图 | P1 |
| 列表/详情/搜索 | `GET /api/comics`、`GET /api/comics/:id`、`GET /api/comics/:id/recommendations` | `q/tag/tagField/favorite/collection/folder/sort/page/limit/cols` 过滤排序；整行分页与 `alignedRanges`；`inBundleId` 成员不在普通列表单独出现；合集详情 `bundleItems/bundleProgress`；失联/失败/检视库件可见性；`withPages=true` 才带 `pageUrls` | P1 |
| 作品子操作 | `POST /api/comics/:id/{favorite,like,review,rate,meta,bundleMeta,progress,cover,refresh,shelfTag,habit}`、`DELETE /api/comics/:id/review/:reviewId` | `meta` 排除名单登记与解除、`renameFolder:true` 重命名目录并保留 ID；`bundleMeta` 同步全部分册（add/remove/rename/set）；`progress` 节流后 flush；`cover` 旋转/镜像/宽度范围 160–1200；`review` 默认 score=0；非法字段/越界值 400 | P1 |
| 书库导入/刷新 | `POST /api/library/{preview,add,refresh,import/cancel}`、`/api/library/move`、`/api/library/enabled`、`/api/library/remove`、`/api/library/remove-missing` | 预览会话与添加阶段链；同名/同号去重只提示不删除；增量扫描命中缓存；改名文件夹认领；缺失文件夹标 `lost`；移动书库后路径与记录一致；取消导入保留已完成部分 | P1 |
| 合集 | `POST /api/bundles`、`/api/bundles/edit`、`/api/bundles/dissolve`、`/api/bundles/merge`、`GET /api/bundles/candidates`、`GET /api/bundles/:id/members` | 至少 2 部、最多 100 部；不能套合集/成员重入；创建锚定最靠前作品；编辑保留成员与标签重算；解散只清归属；候选排除失联/检视库/已有合集成员 | P1 |
| 标签/收藏夹 | `POST /api/collections`、`/api/collections/rename`、`DELETE /api/collections`、`/api/shelf-tags`、`/api/pin-tags`、`/api/ignored-tags`、`/api/ignored-tags/purge`、`/api/tags/{rename,similar,merge,suggest}`、`DELETE /api/tags/{aliases,equivalents}` | 无效标签严格 1:1 精确匹配（不做全半角/繁简/大小写归一），全库清理覆盖四字段 + shelfTags + pinTags + 合集派生标签；作者禁止合并 400；收藏夹重命名/删除后作品 `collectionId` 回落；内置默认收藏夹不可删/不可改名 | P1 |
| 删除/回收站/书签/历史 | `POST /api/comics/unfavorite`、`/api/comics/purge-lost`、`POST /api/recycle/restore`、`/api/recycle/purge`、`/api/bookmarks`、`GET /api/history`、`/api/failed/*` | 见 §5.2；书签同作品同页唯一、页码越界 400、失联不可加书签；历史排序与 `historyLimit` 钳制；失败库重抓/还原/忽略标记 | P0 |
| 重复检视库 | `GET /api/duplicates*`、`POST /api/duplicates/{move,restore,delete,replace,to-bundle,edit,heal}` | 共享 `folder=duplicates` 视图放行 `inDuplicates`（不按 lost/inFolder 过滤）；无实体影子记录删除只移记录；正主失联也可删；替换失败回滚；成集后成员不单独显示 | P1 |
| 个人中心/统计 | `GET/POST /api/profile`、`GET /api/stats`、`GET /api/year-report` | `reviewShow/favShow` 校验与 null 恢复默认；头像历史最多 8 张；统计只算可见作品（书评保留失联）；年度报告口径与跨年边界 | P2 |
| 设置/背景/集成/插件 | `POST /api/settings`、`/api/settings/bg-*`、`/api/proxy/*`、`/api/jm/*`、`/api/extension/*`、`/api/plugins/*` 及插件路由 | 设置字段校验与密码不下发；背景上传/历史/清理；代理状态；扩展桥接；插件未加载 404、免责声明未同意 403、启停后路由与前端资源出现/消失、数据保留 | P2 |

---

## 6. 全功能流程测试（L3 端到端）

每个流程都必须同时验证 **界面/接口表现 + `library.json`/`user.json` 落盘字段 + 磁盘文件夹结果**；除标注外均在沙盒进行。

| 编号 | 流程 | 关键步骤 | 必须断言 |
| --- | --- | --- | --- |
| **F-01** | 首次启动/空库 | 沙盒空 `library.json` 启动 → 打开首页/本地库/收藏夹 | bootstrap 成功；页面无未捕获异常；空态提示正确；默认收藏夹、默认阅读习惯存在 |
| **F-02** | 添加书库 | 添加假书库根 → 预览 → 添加 → 列表出现 | 预览不重复弹窗；入库后记录 `path/folderName/pageCount/cover` 正确；重复添加同目录/同号走重复提示，不自动删除 |
| **F-03** | 刷新与增量扫描 | 增加/删除图片、改文件夹名、删除整个作品目录后刷新 | 未变目录命中扫描缓存；改名目录保留 ID 不产生重复记录；缺图更新页数；消失目录标 `lost` 并退出普通列表 |
| **F-04** | 抓取与失败库（离线） | 用假响应/固定 HTML 走单部或批量抓取；构造站点失败 | 成功后标题/标签/目录名按规则写回；失败件进失败库且文件夹留在原库；成功抓取后清除失败字段并把标签中无效项当场剥离 |
| **F-05** | 浏览/搜索/分页 | 切首页/本地库/标签/搜索；输入中英文与全半角关键词；切字段；翻页 | 综合搜索与字段搜索命中符合预期；双语标题中/日文均可搜；除末页外整行分页；页码记忆、返回恢复；切换 `perRow` 后重排 |
| **F-06** | 详情查看与编辑 | 打开普通作品详情 → 编辑模式改标题/标签/封面方向与宽度 → 保存 → 再进入 | 详情字段即时更新；`metaSource=manual`；重命名目录保留 ID 与引用；四类标签增删正确；未保存离开有提示 |
| **F-07** | 合集全生命周期 | 多选 3 部做成合集 → 查看落位 → 详情编辑成员 → 成员单独点击重定向 → 删除合集（选择模式/卡片 ×）→ 回收站逐部还原 | 合集占参与作品最靠前位置；成员不再在普通列表/搜索/首页单独出现；删除合集时全部成员进回收站、合集记录移除；可逐部还原且合集壳不重建；「解散合集」仍只解散不删成员 |
| **F-08** | 删除与收藏夹 | 收藏作品 → 选择模式删除 → 选「仅取消收藏」；再删除 → 移入回收站 → 还原 → 彻底删除 | 仅取消收藏不动文件；移入回收站后文件在 `delete/`、书评保留；还原回原目录；彻底删除后记录与文件消失 |
| **F-09** | 收藏夹与标签入口 | 新建/重命名收藏夹 → 移动作品到收藏夹 → 卡片拖到左栏收藏夹 → 删除空收藏夹 | 作品 `collectionId` 正确；默认收藏夹受保护；删除收藏夹后作品不丢、回落默认；左栏计数刷新 |
| **F-10** | 重复检视库 | 导入同号/同名重复件 → 移入检视库 → 打开左栏检视库 → 比对 → 还原/删除/替换/做成合集 | 检视库条目真实可见（不漏「徽标有数点进去空」）；删除无实体影子记录只清记录；替换失败回滚；成集后成员只归合集 |
| **F-11** | 阅读器与进度 | 从列表/详情/合集开始阅读 → 翻页/切习惯/缩放 → 关闭阅读器 → 重开；添加/编辑/删除书签；顺序连播 | 进度按作品保存并节流落盘，关闭阅读器后详情即时更新；合集进度取自分册；书签同页唯一；顺序播完自动下一部；退出回合集详情 |
| **F-12** | 标签体系与无效标签 | 添加/重命名/合并标签；登记无效标签并全库清理；把标签拖到左栏「我的标签」；详情标签拖动移位 | 合并保留目标写法并同步 shelfTags/pinTags/ignoredTags；无效标签 1:1 精确全库删除、后续抓取写回被拦截；作者标签不能合并；左栏固定入口按字段筛选 |
| **F-13** | 统计/年度报告/个人中心 | 构造阅读记录、书评、收藏、合集后打开统计/年度报告/个人中心；编辑资料与展柜 | 统计只算可见作品、书评含失联；年度报告数字与夹具一致；资料/头像历史/精选/书评/收藏展柜保存后刷新仍一致 |
| **F-14** | 设置、主题与备份 | 修改每行列数/历史数量/快捷键/阅读背景 → 保存 → 刷新；触发一次数据备份 | 非法值被钳制或 400；密码/答案不下发；设置落盘 `user.json` 且重载生效；备份目录在临时目录生成有效快照且保留 5 份不碰真实 Documents |
| **F-15** | 插件启停与免责声明 | 卸载/禁用/启用插件（如 harmony-mode、screen-lock、JM 插件）→ 刷新页面 | 未加载时界面元素与专属接口消失并 404；启用且同意免责声明后恢复；禁用后已保存的密码/设置保留；锁屏锁定状态持久化 |
| **F-16** | 安全与静态资源 | 构造非回环 Host、`Origin: null`、跨站 `Sec-Fetch-Site`；请求 `/media` 越界路径、`/..%2f` 静态路径、超大请求体 | 返回 403/404/4xx，不泄露书库外文件；正常同源页面/媒体/缩略图可用；服务进程不崩 |

**L3 执行方式**：沙盒先起后端；用现有客户端/浏览器打开沙盒端口逐条走流程卡，关键步骤记录请求响应与落盘 diff。能自动化的只读断言优先写成脚本；涉及复杂交互的保留人工核对清单，不强行引入浏览器自动化依赖。

---

## 7. 模块化程度评估

> 方法：对 `src/**/*.js` 做正则级 `require()` 依赖图解析，结合文件行数、导出规模、路由引用关系与前端全局函数跨文件调用统计。结论是工程判断，不是形式化证明。

### 7.1 评分卡

| 维度 | 评分 | 依据 | 结论 |
| --- | --- | --- | --- |
| 领域拆分 | 7 / 10 | 18 个按业务域拆分的路由模块；已抽出 `bundles`、`search-query`、`author-tags`、`folder-naming`、`recycle`、`fsmove`、`cancel`、`data-backup` 等独立模块 | 较好，继续保住 |
| 依赖方向 | 4 / 10 | `api-shared.js` 被 22 个模块引用；存在 2 个循环依赖 | 差，优先修 |
| 单一职责 | 4 / 10 | `api-shared.js` 1868 行 / 170 个导出；`store.js` 1963 行；`metadata.js` 1794 行 | 明显过载 |
| 接口收敛 | 3 / 10 | 16/18 个路由模块直接 `require('../api-shared')`；插件也依赖它；改一处共享层波及面大 | 上帝模块 |
| 前端封装 | 2 / 10 | 31 个脚本共享全局作用域，无 import/export；约 297 个函数被跨文件调用 1211 处；依赖 `index.html` 脚本顺序 | 隐式耦合高 |
| 可测试性 | 3 / 10 | 仓库无自动化测试；`api-shared` 加载即执行启动自愈写盘；数据目录相对 `src` 固定，只能复制沙盒 | 护栏缺失 |
| **综合** | **约 45 / 100（C 级）** | 已有领域拆分与零依赖优势，但被共享层与全局作用域抵消 | 中等偏耦合，可逐步收敛 |

### 7.2 关键发现（证据）

1. **上帝模块 `src/api-shared.js`**
   - 1868 行，`module.exports` 暴露 **170 个符号**（常量、工具、查询、合集动作、媒体服务、背景、启动自愈全部混在一起）。
   - 扇入 22（`src/api.js`、16 个路由、`import-stages.js`、`metadata.js`、`duplicates.js`、多个插件），扇出 22。
   - 后果：任何领域的改动都可能影响整个 API 层；新路由天然继续依赖它，耦合会自我强化；无法单独替换或测试某个领域。

2. **两个循环依赖（靠惰性 `require` 掩盖）**
   - `api-shared.js → metadata.js → api-shared.js`：`metadata.js:1775` 在函数内 `require('./api-shared').renameComicFolderForFetched`。
   - `api-shared.js → duplicates.js → api-shared.js`：`duplicates.js:394`、`:682` 在函数内 `require('./api-shared').refreshBundleCover`。
   - 惰性引用只是避开启动时 TDZ/初始化顺序问题，依赖方向仍然成环，加载顺序一变就可能出错。

3. **数据层与业务层混合**
   - `src/store.js` 1963 行，同时承担 JSON 持久化、写入校验/备份、数据规范化、标签合并、合集成员清理、文件夹树、启动迁移等职责。
   - 它被 `api-shared` 与少数模块直接引用，实际通过共享层扩散到几乎所有路由；拆分数据层收益大但风险也最高。

4. **前端是「隐式单例 + 全局作用域」**
   - `public/index.html` 按固定顺序加载 31 个 `public/js/*.js`，全部运行在全局作用域，没有模块边界。
   - 粗略静态统计：297 个函数被其他文件调用约 **1211 处**；`toast()` 被 25 个文件调用 340 次，`render()` 69 次、`bootstrap()` 43 次。
   - `public/js/ui-events.js` 832 行，一个全局 `click` 委托同时了解卡片、导航、标签、设置、弹窗、回收站等所有 `data-*`；`public/js/library-actions.js` 556 行，混合「添加/导入、删除决策、收藏夹、合集编辑」，其中 `deleteComic()` 还需理解合集成员身份与合集是否已解散（`state.bundleMemberId`、`state.detail.bundleInfo`），是跨域知识泄漏的典型。
   - 后果：改一个按钮容易误伤同前缀选择器；无法判断某个函数属于谁；文件只能按加载顺序推理。

5. **有利条件（降耦的基础）**
   - 零第三方运行时依赖、纯 CommonJS，依赖图可静态解析。
   - 已有多个边界清晰的小模块（`search-query.js` 295 行、`bundles.js` 51 行、`folder-naming.js`、`fsmove.js` 47 行、`recycle.js` 223 行），说明团队已在做抽取，只差统一收敛与护栏。

### 7.3 目标架构（后端依赖方向）

```text
现在：
  routes/* ──▶ api-shared.js（170 exports, 1868L）──▶ store / scanner / metadata / duplicates / recycle / failed / ...
                    ▲     │
                    │     ├──▶ metadata.js ──(lazy require)──┐
                    │     └──▶ duplicates.js ─(lazy require)─┤ 形成 2 个环
                    └─────────────────────────────────────────┘

目标（P2 完成后）：
  routes/<域>.js ──▶ services/<域>.js ──▶ store / domain（纯模块）
  api-shared.js 退化为薄门面（仅兼容旧引用，最终 ≤ 200 行或删除）
  metadata.js / duplicates.js 通过注入回调或独立叶子模块获取能力，依赖图零环
```

---

## 8. 降耦方案（分阶段执行，本轮只给方案）

**总原则**：行为不变、测试先绿、先加门面再迁移、每阶段单独登记六步与白名单、可单独回退；不一次性大重写。

| 阶段 | 目标 | 主要改动 | 风险 | 验收 / 回退 |
| --- | --- | --- | --- | --- |
| **P0 测试护栏** | 先有安全网 | 新增 `tests/helpers/sandbox.js`、`tests/api/recycle.test.js`（R-01~R-22）、`tests/arch/check.js`（输出依赖图、循环、扇入、行数基线，不设严阈值）；加 npm 脚本 | 低（不改产品代码） | 测试全绿、真实 `data/` 哈希不变；基线数据落盘到报告 |
| **P1 破循环** | 循环依赖 2 → 0 | ① `metadata.js:1775` 改名调用改为注入回调/独立 `comic-rename` 叶子模块，`api-shared.js` 只负责装配；② `duplicates.js:394/682` 刷新合集封面改为参数/回调注入（如 `deps.refreshBundleCover`）；③ 加 `arch:check` 断言 cycles=0 | 中低 | 涉及抓取改名、重复替换/成集的既有测试与专项冒烟全绿；回退 2~4 个文件 |
| **P2 拆 `api-shared`** | 上帝模块退化为门面 | 按内聚拆 4 个领域模块：`media`（serveMedia/serveThumb/allowedRoots）、`backgrounds`、`read-models`（publicComic/query/bootstrap/home 投影）、`bundle-service`（create/edit/dissolve/bundleMeta/mergeByDrop）；`api-shared.js` 先只做 `module.exports = {...}` 兼容重导出；再按路由分 3 批改为直接引用领域模块；启动自愈迁出为显式 `initialize()`，`require` 不再写盘 | 中 | 每批路由迁移后跑该域 API 测试 + 全量 P0；`api-shared` 扇入逐批下降，门面 ≤ 200 行；回退按批次 revert |
| **P3 前端边界** | 全局隐式耦合 → 显式模块 | ① 加 `public/js/modules.json` 声明每个文件对外导出的函数白名单，`arch:check` 对新增未声明跨文件调用报错（存量基线只降不升）；② 优先把 `ui-events.js` 的 `data-*` 分发拆成按域处理函数（卡片/导航/标签/设置/删除），`library-actions.js` 拆为 `actions/delete.js`、`actions/import.js`、`actions/bundle.js`、`actions/collection.js`；③ 新代码以 IIFE + `window.IceDay.<域>` 暴露最小 API，旧全局函数保留兼容包装逐步迁移；④ 把 `deleteComic()` 里「合集是否解散、是否回退两层」的判断下沉回合集/路由模块 | 中 | 每拆一个域跑对应流程卡（F-06~F-09、F-11、F-12）；目标：`ui-events.js` ≤ 250 行、单文件新增 ≤ 500 行、跨文件全局调用只降不升 |
| **P4 拆 `store`（可选）** | 数据层按聚合拆分 | 拆为 `store/persistence`、`store/comics`、`store/bundles`、`store/tags`、`store/folders`、`store/migrations`，`store.js` 保留兼容门面；先移无状态纯函数，再移持久化 | 高（涉及启动迁移、节流写盘、备份恢复） | 仅在 P0~P3 稳定后单独立项；全量 API + 备份/恢复/迁移专项通过才合并 |

### 8.1 架构门禁指标（建议写入 `arch:check`）

| 指标 | 当前基线 | 目标 |
| --- | --- | --- |
| `src` 循环依赖 | 2 | P1 后 0，之后禁止新增 |
| `api-shared.js` 行数 / 导出数 | 1868 行 / 170 导出 | P2 后门面 ≤ 200 行 / 导出只减不增 |
| `api-shared.js` 扇入 | 22 个模块 | 每迁移一批下降，最终仅保留未迁移路由与 `src/api.js` |
| 单文件行数 > 800 行 | store / api-shared / metadata / scanner 等 | 不新增；逐步降到 ≤ 600 行 |
| 前端跨文件全局调用点 | 约 1211 处（297 函数） | 门禁只降不升；P3 目标 ≤ 300 处 |
| 路由直接引用共享层 | 16 / 18 | P2 后按域改为引用领域模块 |
| 测试失败即阻断 | 当前无 | `test:api`、`arch:check` 进入收工门禁（或与 `guard:check` 串联） |

---

## 9. 执行顺序、缺陷分级与验收

### 9.1 建议执行顺序

1. **审查本方案** → 确认测试范围、P0 用例与降耦阶段。
2. **P0 测试护栏**：搭建沙盒 → 实现 `tests/api/recycle.test.js`（R-01~R-22）→ 跑通并保存依赖基线与真实数据哈希。
3. **P1 接口扩展**：按域补契约/冒烟测试（先列表/搜索/合集/标签，再书库导入/检视库/阅读）。
4. **L3 流程测试**：F-01~F-16 在版本验证窗口集中执行一次，不重复跑历史脚本。
5. **降耦 P1 → P2 → P3**：每个阶段单独立计划；测试先绿再改结构；每阶段结束重跑对应专项 + P0 冒烟 + `arch:check`。
6. **P4 视收益与风险再决定**。

### 9.2 缺陷分级

| 级别 | 定义 | 例子 |
| --- | --- | --- |
| **S1 阻断** | 数据丢失、误删真实文件、服务崩溃、接口 500 导致主流程不可用 | 删除合集把未选作品移走；真实 `data/` 被写坏 |
| **S2 严重** | 主要功能结果错误或状态不一致，但可恢复 | 合集删了成员没进回收站；`inBundleId` 残留导致成员不显示 |
| **S3 一般** | 提示文案、计数、非关键边界、体验问题 | 确认按钮数量少算；结果弹窗写错分类 |

### 9.3 通过标准（退出条件）

- **P0**：R-01~R-22 以及对应 F-07/F-08 流程 **100% 通过**；无 S1/S2 缺陷。
- **P1**：计划内接口与流程全部通过；S3 缺陷记录在案并确认是否阻塞发布。
- **数据安全**：真实 `data/library.json`、`data/user.json` 前后 SHA-256 在报告里一致（或变化来源可解释且非测试写入）。
- **架构门禁**：`node --check`、`npm run guard:check`、`npm run guard:prove`、`npm run arch:check` 通过；降耦阶段达到 §8.1 对应指标。
- **交付物**：测试记录（用例 ID、实际结果、证据文件）、缺陷清单、架构指标前后对比、遗留风险与回退说明。
- 遵循项目约定：**测试集中到版本验证窗口执行一次**；旧断言被新需求推翻时直接更新断言，不因此反复重跑无关历史脚本。

---

## 10. 待确认事项

1. 是否同意按本方案先落 **P0 沙盒 + `POST /api/comics/recycle` 的 R-01~R-22 自动化测试**（新增 `tests/`，不动产品代码）？
2. 全功能流程测试 F-01~F-16 以「沙盒 API/脚本可自动化的部分自动化 + 客户端人工流程卡」执行，是否接受？还是要进一步把 UI 流程也做成自动化驱动？
3. 降耦是否按 **P1 破循环 → P2 拆 `api-shared` 门面 → P3 前端边界** 的顺序推进，每阶段单独确认后执行？`P4 store 拆分` 是否暂缓？
4. 是否同意把 `test:api` / `arch:check` 接入收工门禁（`guard:check` 或 npm script 组合），还是只作为版本验证命令？
