# PROJECT_MAP

本文件是项目的**结构与调用链地图**，用来回答"某个能力在哪、请求怎么走、
改一处会牵动谁"。

维护约定见 `AGENTS.md` §3：

- 模块 / 职责 / 接口签名 / 调用链变化时，**在同一逻辑单元内**更新本文件；
- 废弃内容**只标注不删除**（`（已废弃 YYYY-MM-DD：原因）` / `（已迁移至 X）`）；
- 末尾的「人工备注」由人维护，代理只可追加，不得重写既有内容。

> 最后核对：2026-11-24（全局外壳多级面包屑、上下文快捷新建与响应式三态侧栏落地）

---

## 1. 顶层结构

| 路径 | 作用 |
|---|---|
| `backend/` | Go 后端（单一 module `codefever-next/backend`），全部服务与工具 |
| `www/` | （**已删除 2026-10-24**：旧前端 `www/view`、`www/static` 与 `www/app` 软链全部移除；镜像内 `www/` 由 Dockerfile 用 `web/public` + `web/build` 生成） |
| `web/` | **唯一前端**（React 19 + TypeScript + Vite，自研设计令牌 + 组件库，零 UI 框架依赖）；产物 `web/build` 入库，Dockerfile 只 COPY；方案与进度见 `docs/FRONTEND_REWRITE_PLAN.md` |
| `backend/deploy/` | nginx vhost 模板、supervisor 配置、SQL 初始化脚本 |
| `codefever-data/` | 运行时数据（MySQL、裸仓库、附件、配置软链），可用 `CODEFEVER_DATA_DIR` 覆盖 |
| `docs/` | 设计规范（`docs/design-v5/DESIGN.md`）；历史重写计划、审计报告、design-v2/v3/v4 **已移除 2026-11-22（开源仓库精简）** |
| `doc/` | **站内文档中心内容**（`zh-cn` / `en-us` 双语 Markdown，含 2026-10-26 新增的 `api/` 公开 API 文档）；由 `/doc/*`（SPA 渲染）与 `/api/doc/{tree,content}` 提供 |
| `.github/workflows/ci.yml` | CI：gofmt / build / 交叉编译 / vet / test + compose 校验 |

---

## 2. 后端进程（5 个二进制 + 4 个工具）

生产进程：

| 二进制 | 职责 | 入口 |
|---|---|---|
| `codefever-api` | HTTP API、服务端渲染页面（登录/注册/文档等）、迁移、清理任务 | `cmd/codefever-api/main.go` |
| `codefever-worker` | 消费 `cc_events`，驱动通知 / 活动流 / webhook 投递 | `cmd/codefever-worker/` |
| `codefever-hook` | git hooks 回调（post-receive 等） | `cmd/codefever-hook/` |
| `codefever-http-gateway` | Git over HTTP（`net/http/cgi` 包装 git-http-backend） | `cmd/codefever-http-gateway/` |
| `codefever-ssh-gateway` | Git over SSH | `cmd/codefever-ssh-gateway/` |

开发/验证工具（不进生产镜像）：

| 工具 | 用途 |
|---|---|
| ~~`contract-collect` / `contract-compare`~~ | ~~HTTP 契约基线采集与比对（保证 PHP→Go 语义一致）~~（**已删除 2026-11-22**：开源仓库精简，连同 `backend/contract/`、`backend/testdata/` 一并移除） |
| ~~`page-compare` / `pagediff`~~ | ~~服务端渲染页面的 PHP 产物比对~~（**已删除 2026-10-24**：SSR 页面被 SPA 取代，比较对象不复存在） |
| `smoke-write` | 以 multipart 驱动**写端点成功路径**并断言，需隔离环境 |
| `stress` | 稳定性/性能门禁：QPS、p50/p95/p99、按端点分布、pprof 采样 |

---

## 3. 后端包职责（`backend/internal/`）

| 包 | 职责 |
|---|---|
| `httpapi` | HTTP 服务器装配、路由、中间件链（recover → log → limit → normalize）、API 分发、**SPA 壳下发**（`spa.go`）。页面模板层 `pages.go` / `templates/` / `pages_test.go` **已删除 2026-10-24**（前端重写） |
| `httpapi/publicapi` | **公开 REST API `/api/v1`**（2026-10-25 新增）：面向外部 CI / 脚本，与内部 `/api/*` **完全隔离** —— 自建 mux + `Wrap()` 前置分流、裸 JSON 响应、错误体 `{"message","url"}`、令牌鉴权（令牌 ≡ 用户）、私有资源越权返回 **404**（不泄露存在性）。**不复用 `contract.Envelope`**（PHP 兼容契约，123 条基线锁定）。错误体的 `url` 自 2026-10-26 起指向文档中心的 API 文档页（`DefaultDocPath = /doc/cn/api/overview.md`），此前误指向 `/api/v1` 前缀本身（浏览器访问是 404 死链）。**方法约束**自 2026-10-26 起由路由层包装器 `requireGet` 承担（只放行 GET / HEAD，其余 405 + `Allow`，且先于鉴权），命名空间根与未知子路径兜底为 JSON 404 —— 此前任意方法都会进 handler、未知路径回 Go 默认的 `text/plain` 404。对外数字 ID（`userNumericID`）同日改为「SHA-256 前 8 字节 **右移 11 位**」：恒非负且 ≤ 2^53-1（JS 可精确表示），此前 `int64(uint64)` 会让约一半对象得到负 ID、且 64 位值在 `JSON.parse` 里被四舍五入 |
| `contract` | 请求解析（JSON / form / multipart）、PHP 兼容的错误码与响应信封 |
| `handlers` | 各域 HTTP handler（user / admin / group / repository / internal / **home** / **search** / login / webvitals / doc）。仓库域含二进制流字面量路由 `GET /api/repository/archive`（`repository_archive.go`）与 `GET /api/repository/raw`（`repository_raw.go`，2026-12 新增：供 README/Markdown 加载仓库内相对路径图片与媒体，带权限校验、20 MiB 上限与 SVG CSP sandbox）。用户域含**访问令牌管理**三个动作（`user_token.go`：`listToken` / `createToken` / `deleteToken`，2026-10-27 新增；未注入 `AccessTokenRepo` 时这三个动作不注册）与**个人主页聚合** `GET user/profile`（`user_profile.go`，2026-11-16 新增：公开资料 + 创建的仓库 + 按请求者可见性过滤的动态；仓库字段补齐复用 `repository_list_view.go` 的共享逻辑）。**注意 `home` 有两个同名概念**：`handlers/home.go` 的 `HomeAPIHandler` 是 JSON API（`/api/home/overview`），`handlers/web.go` 的 `HomeHandler` 是 CodeIgniter 时代的页面控制器（`/` 的 302 落地）；两者注册在不同的 map，互不影响 |
| `repo` | 数据访问层；事务封装（`WithTx`）、批量查询、保留期清理；`repo/home.go` 的 `HomeRepo` 提供首页聚合的三条只读查询 + 平台概览计数（2026-10-27 新增；`RecentActivitiesBy` 按人过滤变体 2026-11-16 新增，个人主页用） |
| `domain` | 领域类型与纯逻辑（状态常量、取值映射、分页口径 `ClampPaging`、事件类型） |
| `db` | 连接池（`MaxOpenConns=25`）、`//go:embed` 版本化迁移执行器（`GET_LOCK` 串行化） |
| `events` | 事件总线（与业务写同事务入队）、worker（`FOR UPDATE SKIP LOCKED` 领取）、各类事件处理器 |
| `webhook` | webhook 投递器（独立队列与重试） |
| `gitsvc` | git 命令封装：argv 直传（不经 shell）、路径穿越校验、超时、hooks 安装 |
| `githttp` / `gitssh` | Git over HTTP / SSH 协议接入 |
| `gateway` | 内部网关 HTTP 客户端（显式连接池） |
| `session` | 服务端会话存储（滑动续期，最多 5 分钟写库一次） |
| `auth` / `authkeys` | 口令校验、Token 比较、密钥处理 |
| `storage` | 磁盘存储抽象（上传文件、附件） |
| `importer` | **旧版 CodeFever 数据导入引擎**（2026-12 新增）：纯 Go 解析旧版 MariaDB 10.5+ `PHYS` redo 日志（`ib_logfile0`）、InnoDB 独立表空间（`cc_*.ibd`）及 `.sql` 导出文件，承担分片上传暂存会话、冲突扫描预览与异步幂等迁移（用户/仓库组/仓库/成员/MR/分支保护/Webhook/动态/SSH 公钥/裸仓库/头像） |
| `mailer` | 邮件发送 |
| `config` / `appdir` | 配置装载（`config.yaml` / `env.yaml`）、路径解析 |

---

## 4. HTTP 请求链路

### 4.1 API 请求

```
nginx (vhost-go.conf-template)
  └─ location ~* ^/(user|file|api…)?/…   → proxy_pass 127.0.0.1:9001
       └─ httpapi.Server.Handler()
            ├─ recoverMiddleware
            ├─ logMiddleware            （每个 request_id 只应出现一条访问日志）
            ├─ limitRequestBody         （http.MaxBytesReader）
            ├─ normalizeAPIPath
            └─ mux
                 ├─ 字面量 page route（/user/login、/user/logout、/api/web-vitals）
                 └─ /api/{ctrl}/{action} → handleAPI
                      ├─ contract.Parse            （读 body 并**复位请求流**，multipart 才能解析）
                      ├─ authenticateWithUser      （一次解析：cc_sessions + cc_users 各 1 次）
                      ├─ 动作查找（未移植动作 → JSON 0x0105）
                      └─ handler → repo → MySQL
```

### 4.1.1 公开 API `/api/v1`（2026-10-25 新增，与 4.1 并行且**互不影响**）

```
请求 /api/v1/**
  └─ httpapi.Server.Handler()
       └─ publicapi.Router.Wrap(handler)      ← **在主 mux 之前**分流
            ├─ 路径不是 /api/v1/**  → 透传给内部主 mux（4.1 的链路，逐字不变）
            └─ 路径是 /api/v1/**   → 公开 API 自建 mux
                 ├─ authenticate / optionalUser   （Authorization: token <明文> | Bearer | ?access_token=）
                 │    └─ repo.AccessTokenRepo.BySHA256（**只存 SHA-256**）→ 令牌 ≡ 用户
                 ├─ canReadRepo / resolveRepo    （私有资源越权 → **404**，不是 403）
                 └─ 裸 JSON 响应 / 错误体 {"message","url"}   （**不复用 contract.Envelope**）
```

> **为什么分流在主 mux 之前**：主 mux 已有 `/api/{ctrl}/{action}` 通配路由，
> 再注册 `/api/v1/` 会构成 Go `ServeMux` 的**歧义模式**（两者都能匹配
> `/api/v1/action` 且谁都不比谁更具体）→ **进程启动即 panic**。
> 内部 `/api/*` 是 PHP 兼容契约载体、不可移除，故公开 API 只能自建 mux。
>
> `normalizeAPIPath` 另有 `publicapi.IsPublicAPIPath(path)` 豁免，
> 属**纵深防御**（分流在截断之外，公开路径本就不会被截断）。

### 4.1.2 首页聚合 `/api/home/overview`（已废弃 2026-11-22：随前端 `/home` 下线移除，后端 `/` 与登录/注册落地归位 `/repositories`）

```
请求 /api/home/overview（AuthWebUser，会话 Cookie）
  └─ httpapi 主 mux → /api/{ctrl}/{action} → handleAPI
       └─ handlers.HomeAPIHandler.overview
            ├─ repo.HomeRepo.PendingReviews          （cc_merge_request_reviewers ⋈ cc_merge_requests）
            ├─ repo.HomeRepo.MyOpenMergeRequests      （cc_merge_requests.u_key = 我）
            ├─ repo.HomeRepo.TodoCounts               （KPI 用的两个总数，不是列表长度）
            ├─ repo.HomeRepo.RecentActivities         （我参与的仓库 + 我所在的组）
            ├─ RepositoryRepo.RolesFor → 越权行丢弃   （角色 ≤ guest 不返回，不是前端过滤）
            └─ repo.HomeRepo.PlatformSnapshot         （全站 4 个 COUNT 合成一条 SQL）
```

> 为什么单独建一个控制器而不是塞进 `user`：它跨 user / repository / group 三个域，
> 塞进 `user` 会让"user 控制器 = 用户自身"的边界失真。新增控制器不影响 123 条
> PHP 契约基线（基线只比对已记录的端点）。
>
> **刻意不填 `commit` / `reviewers`**：填 `commit` 需要逐条 `git log`
> （5 条待办 = 5 次子进程），填 `reviewers` 要多一次批量查询。首页是导航层，
> 前端用 `MergeRequestRow` 的 `compact` 变体渲染。

### 4.1.3 全局搜索 `/api/search/all`（已废弃 2026-11-22：随前端 `/search` 下线移除）

```
请求 /api/search/all?keyword=…（AuthWebUser）
  └─ httpapi 主 mux → /api/{ctrl}/{action} → handleAPI
       └─ handlers.SearchAPIHandler.all
            ├─ repo.TrimSearchKeyword      （去空白、压连续空白；不截断）
            ├─ SearchRepo.SearchRepositories / SearchGroups / SearchMergeRequests
            │    └─ **SQL 里 JOIN 成员表**（cc_repository_members / cc_group_members），
            │       让 LIMIT 作用在"我可见的对象"上
            └─ clipSearchBucket            （多取一条判断"还有更多"，裁回 10 条）
```

> 与首页同一条原则：**不填 `reviewers` / `commit`**（要逐条 `git log`）。
> 搜索是导航层，结果与 `MergeRequestListItem` 同形，前端复用 `MergeRequestRow compact`。
>
> **阶段一不搜代码内容**：需要 `git grep`（要超时、限流、按仓库并发）或独立索引，
> 是阶段二的范围。`LIKE '%x%'` 用不上索引，当前数据量级可接受；
> 升级路径（FULLTEXT / trigram / 外部引擎）记在 `backend/internal/domain/search.go` 顶部。

### 4.2 Git over HTTP

```
nginx  location ~* ^/[0-9a-z_.-]+/[0-9a-z_.-]+\.git → 127.0.0.1:27555
  └─ codefever-http-gateway → githttp → gitsvc（exec git-http-backend）
```

> 注意：不要开 `proxy_request_buffering off`。Go 的 `net/http/cgi` 拒绝
> `Transfer-Encoding: chunked`，关闭缓冲后大 pack 会被 chunked 转发而直接 400。

### 4.3 事件链路

```
handler（业务写）
  └─ events.Bus.Emit(ctx, raw *sql.Tx, …)      ← 与业务写**同一事务**入队 cc_events
       └─ codefever-worker（每 2 秒轮询，FOR UPDATE SKIP LOCKED 领取）
            ├─ notification  → cc_notification_content/users（每批 100 人多行 INSERT）
            ├─ activity      → cc_activities
            └─ webhook       → cc_repository_webhook_events → webhook 投递器
```

---

## 5. 前端结构

> **`www/view/src`（旧 React 17 + Redux + MUI v4 + webpack 4）已于 2026-10-24 随
> 前端重写整体删除**，其结构说明保留在 `docs/FRONTEND_REWRITE_PLAN.md` 与历史提交里。
> 当前前端见 §5.1。

### 5.1 新前端 `web/`（重写进行中，2026-10-24 起）

替代关系见 `docs/FRONTEND_REWRITE_PLAN.md`（删除清单、令牌口径、分批顺序的唯一事实源）。

| 路径 | 职责 |
|---|---|
| `vite.config.ts` | 构建配置：产物 `web/build`、`assetsDir=static/js`（对齐 nginx 一年 immutable）、现代目标 es2022、`/api` 等路径 dev 代理到 Go 9001 |
| `src/theme/theme.css` | **全仓库唯一的视觉字面值来源**。2026-10-28 重写为 v3 三层令牌：原始层 `--p-*`（唯一色值处）→ 语义层（`--bg-*` / `--fg-*` / `--bd-*` / `--ac-*` / `--st-*` / `--code-*` / `--diff-*` / `--tok-*` / `--chart-*` / `--shadow-*` / `--scrim` / `--chrome-*`，浅深两套共 95 键一一对应）→ 尺寸层（`--sp-*` / `--r-*` / `--fs-*` / `--ctl-*` / `--row-*` / `--layout-*` / `--dur-*` / `--z-*` / `--focus-*`）。基线见 `docs/design-v3/DESIGN_TOKENS_V3.md`。（已废弃 2026-10-28：旧版是逐项抄自 `@pgyer/mui-theme-preset` 与 `theme1.js` 的单层 `--cf-*` 令牌，历史见 `docs/design-v2/`） |
| `src/theme/tokens.ts` | （**已删除 2026-11-22**：开源仓库精简，零引用）原令牌类型化引用与 `space(n)` |
| `src/helpers/theme.ts` | **主题（浅色 / 深色）唯一入口**（2026-10-28 新增）：`initTheme()` 在 `createRoot` 之前把 `data-theme` 落到 `<html>`（首屏不闪白），优先级「用户选择（localStorage `cf-theme`）> 系统 `prefers-color-scheme`」；`applyTheme()` / `getTheme()` / `getStoredTheme()` 供切换入口使用 |
| `src/styles/markdown-body.dark.css` | `markdown-body.css`（GitHub README 样式 vendored 副本）的**深色覆盖层**（2026-10-28 新增）：30 余条映射到 `--fg-*` / `--tok-*` / `--diff-*`，不动 vendored 文件本身；其中 3 条工具类因 vendored 文件自带 `!important` 必须同用 `!important`（偏离理由见文件头） |
| `scripts/check-ui.mjs` | **设计体系静态检查**（2026-10-28 新增，`npm run check:ui`，已并入 `npm run verify`）：硬编码色值 / 原始层外泄 / 浅深主题键一致 / 同规则内文字与背景对比度 ≥ 4.5:1 |
| `scripts/check-ui-live.mjs` | **设计体系真机审计**（2026-10-28 新增，`npm run check:ui:live`，可选、需跑着的实例）：自起 headless Chrome，登录后逐页对**每个可见文本节点**向上找真实背景算对比度，并查横向溢出；覆盖静态扫描看不见的跨规则配色组合 |
| `src/theme/global.css` | 全局基础样式与工具类（对应旧 `App.styl`） |
| `src/components/unit/` | 自研组件库（磁盘上 **30** 个目录，2026-10-27 新增 `Stat` / `SectionCard`）：Button（2026-12 新增 `ref` 透传）/ IconButton / SquareIconButton / Icon / TextField（2026-11-23：移除旧版 `underline` 变体，新增 `size="lg"`、`labelEnd` 与复用件 `PasswordField` 显隐切换）/ SelectField / Choices / Form / Table(+DataTable/Pagination) / Dialog / Confirm / Dropdown / Tabs / Tooltip / Toast / Avatar / Tag / Marker / Card / Loading / EmptyState / CopyButton / AppLink / FormattedTime / CloneBox（2026-12 接入 HTTPS/SSH 协议偏好记忆）/ CodeViewer / **CodeBlock（2026-10-26 新增：文档片段代码块，等宽 + 语言标签 + 一键复制，无行号）** / DiffViewer（文件级 diff：汇总条 + inline·side-by-side 布局切换 + 逐文件折叠 + 复制路径 / 查看 @hash / 展开完整文件）/ FilterBar（页签+搜索+排序的工具条，分支·标签·活动·仓库·仓库组共用；2026-12 新增 `alignStart` / `searchShortcut` / `sortIconOnly` / `sortTitle`）。**2026-12 接口变化**：`SelectOption` 新增 `count`（下拉选项与触发器计数展示）；`FormattedTime` 新增 `relativeWithinHours`（指定小时内展示相对时间、超时自动展示精确秒）；`TextField` 新增 `inputRef`。**2026-10-26 接口变化**：`Button` 新增 `endIcon`（尾部图标，展开态旋转由 `.cf-dropdown__trigger[aria-expanded='true'] .cf-btn__end-icon` 负责）；`Dropdown` 新增 `title`（面板分类标题）、`emptyLabel`（空列表占位，避免空面板与"没打开"无法区分）、`openOnHover` + `onTriggerClick`（悬停展开 / 点击跳转，供页头「仓库 / 仓库组」按官方原版交互使用），`MenuItemSpec` 新增 `trailing`（行尾勾选等）。同批新增**手写图标** `assets/icons/plCaretDownLine.ts`（线框三角，不由 `extract-icons.mjs` 生成，原因见文件头）。⚠️ `TextareaField` / `Checkbox` / `Switch` **尚未实现**（此前清单误列，2026-10-25 校正），Release / Issue 表单落地前须先补齐 |
| `src/components/layout/` | 外壳布局：NotificationDrawer（通知弹出卡片，2026-11-23 由右侧抽屉改为 Portal 挂载于 `document.body` 的锚定弹出卡片，支持 `anchorRef` 定位、自适应高度与视口内滚动，四个分类 + 已读/清空）、AppShell（v5 外壳：雾面顶栏 + **平台侧栏 + 雾白内容区**，2026-11-24 新增移动端抽屉开合状态管理与 Esc/切路由收起）、**PlatformSidebar（2026-11-08 新增，v5 §4.1：悬浮玻璃平台侧栏，代码/协作/管理分组，管理按 `user.admin` 门控；2026-11-24 补齐响应式三态：`≥1200px` 可折叠持久化、`820–1199px` 自动 72px 紧凑图标栏、`≤819px` 侧滑抽屉 + 遮罩，品牌标归位 `/repositories`）**、Header（v5 改造后定形：**雾面顶栏 = 左侧多级可点击面包屑（`≤767px` 折叠为返回上级） + 右侧上下文感知新建/通知/一键主题切换/帮助/头像分组菜单**；**2026-11-22 减负**：⌘K 命令面板与中部按钮随 CommandPalette 组件删除）、RepositoryLayout（仓库上下文外壳，2026-11-25 补齐成员/动态 Tabs 与设置权限门控）、**RepoSettingsLayout（2026-11-25 新增，对齐 G11 左 200px 粘性锚点导航面板，串联基本信息/分支保护/Webhook/高级设置）**、GroupLayout（仓库组双栏空间外壳）、SettingsLayout（个人设置外壳）、AdminLayout（管理后台外壳） |
| `src/components/view/` | 页面级组件（按业务域，逐批落地）：`auth/` = AuthLayout 持久化认证外壳（2026-11-23 重构为 v5 Cell Code 居中无边框阴影主角卡 + 顶栏语言/主题切换 + 底部登录/注册无刷新切换入口；原 1184×644 左右分栏营销大图已废弃 2026-11-23）；`unit/` = RepositoryRow / GroupCard / list.css（批 2） |
| `src/components/view/unit/` | 业务域共用件：`RepositoryRow`、`RepositoryCard`、`RepositoryForm`、`GroupCard`、`GroupRow`、`GroupAvatar`、`CommitRow`、`MembersManager`（仓库成员与组成员共用）、`AdvancedSettings`（仓库/组高级页共用）、`ActivityFeed`（41 个活动码的表驱动渲染）、`MergeRequestRow`（MR 行：标题/状态徽标/目标仓库名/分支链接/最后提交人/编辑于/评审人组/更新时间）、`MergeRequestToolbar`（MR 页签+搜索+排序+主操作）、`MergeRequestListBody`（MR 行列表+空态+查看更多）、`MergeRequestReviewers`（评审人头像组+已/未评审角标）、`AdminMembersDialog`（后台组/仓库成员弹窗）、`SettingsNotificationMatrix`（通知矩阵：组+仓库+角色徽标）、`RepositoryHeader`（仓库头：统一 Star/Fork 计数按钮与页内 Tabs，2026-12 移除内联克隆盒与重复描述）、**`ClonePopover`（2026-12 新增：GitHub 风格工具栏克隆/当前引用归档下载弹出面板，记忆 HTTPS/SSH 偏好）**、**`RepoAboutSidebar`（2026-12 新增：根目录右侧吸顶「关于」纸页，展示简介/体积/默认分支/开放 MR/标签快切/成员叠放）**、**`RevisionSelect`（2026-11-25 新增：分支·标签可搜索分段选择器，文件树与提交列表共用；2026-12 新增 `enableShortcut` 支持 `b` 键唤起与 ↑↓↵ 键盘选择）**、`RefListView`（分支·标签列表共用：默认分支置顶/快捷建 MR/标签归档下载）、`ObjectViewer`（文件内容富视图：粘性实色头 + `#L12` 行锚点 + `readmeMode` + `repositoryId` 透传）、`MarkdownView`（2026-12 增强：支持 `context` 相对链接/图片解析、`rehype-raw` + `rehype-sanitize` 安全 HTML、`rehype-slug` 标题锚点、GitHub Alerts、Emoji 短码、Prism 代码块高亮与复制、以及通过 `katexPlugin.ts` 按需动态加载 KaTeX 数学公式；仓库 README/单文件与文档中心共用）、`RepositoryEmpty`（空仓库引导：集成 `CloneBox` + 双块对比指引）、`CommitRefs`（父提交+包含该提交的分支/标签）；样式集中在 `pages-list.css` / `pages-commit-row.css` / `pages-merge-request.css` / `pages-repository.css` |
| `src/api/client.ts` | 统一请求层：multipart 编码（`key[sub]` / `key[]`、剥 `_SAFE`/`_BINARY`）、`requestTime`、信封与错误码表、`0x0101` 跳登录；另有 `postForm()`（表单页的 urlencoded 信封 `{code,message,extra}`） |
| `src/api/types.ts` | 后端归一化结构的类型（字段名与 Go 侧逐字一致，勿改名） |
| `src/api/{user,group,repository,admin}.ts` | 端点封装：`user`（info / updateBasicInfo / updatePassword / uploadAvatar / MFA / SSH / 邮箱 / 通知）、`group`（list / config / create / update / updateName / 成员 / deleteGroup / activities / mergeRequests）、`repository`（list / config / object / commitList / commitDetail / fileChanges / branch·tag 增删 / create·fork / mergeRequest 全套 / activities / blameInfo / refListContainSHA / webhook 全套 / protectedBranch）、`admin`（users 分类与排序 / groups / repositories / 成员增删 / addUser / checkPassword / config）；`adminImport.ts`（2026-12 新增：旧版备份目录分类、MariaDB `ib_logfile0` 尾部全零裁剪、分片/合批上传与 `/api/admin/import*` 端点封装） |
| `src/api/doc.ts` | `/api/doc/tree`、`/api/doc/content`（Go 侧新增的文档 JSON 端点） |
| `src/api/auth.ts` | 认证端点：`/user/login`、`/user/register`、`/user/verify`、`/user/resetPassword`、`/user/getResetPasswordCode` |
| `src/features/app-data/` | `AppDataProvider`：页头与列表共享的用户/仓库/组三份数据（对应旧 Redux `DataStore`） |
| `src/features/repository/` | `RepositoryProvider`：按「组名 + 仓库名」解析仓库主键 → 加载 `repository/config`，找不到即 404 |
| `src/features/group/` | `GroupProvider`：按组名解析组主键 → 加载 `group/config`，找不到即 404 |
| `src/config/` | `uac.ts`（角色与权限矩阵）、`icons.ts`（按需图标出口）、`constants.ts`（头像 URL 前缀）、`languages.ts`（扩展名→Prism 语言）、`drawer.ts`（仓库上下文 / 个人设置导航项与 active 判定）、**`platformNav.ts`（2026-11-08 新增：平台侧栏分组与 active 判定，v5 §4.2；2026-11-22 减负后只余 代码/协作/管理 三组，工作台与搜索入口移除）**、`webhookEvents.ts`（25 个 Webhook 事件与文案键）、**`helpLinks.ts`（页头帮助菜单的站外地址，2026-10-26 新增）**、**`publicApi.ts`（公开 API 端点清单 + 文档页地址拼装，2026-10-26 新增）** |
| `src/helpers/prism.ts` | Prism 语言注册（顺序敏感）+ 按「语言+全文」的 8 条 LRU 高亮缓存；2026-12 新增 Markdown 代码块语言别名映射与 `highlightCodeBlock` |
| `src/helpers/markdown.ts` | Markdown 渲染纯逻辑（2026-12 新增）：扩展 GitHub `rehype-sanitize` 安全白名单、GitHub Alerts rehype 插件、相对路径链接与资源解析（含 `srcSet`）、锚点滚动与后缀判定 |
| `src/helpers/members.ts` | 提交邮箱 → 仓库成员解析（未命中标记临时用户，对应旧 `getUserInfo`） |
| `src/helpers/slug.ts` | 标识名规范化 `makeSlug`（逐字对齐旧 `NetworkHelper.makeSlug`：非 `\w` 一律换下划线） |
| `src/helpers/useDebouncedValue.ts` | 通用防抖值（管理后台三个列表页的 200ms 搜索防抖共用） |
| `src/helpers/format.ts` | 数值/体积/日期分组格式化（`formatNumber` / `formatBytes` / `dayKey`） |
| `src/helpers/breadcrumbs.ts` | 路由上下文与多级可点击面包屑解析（`resolveRouteContext` / `resolveBreadcrumbs`，2026-11-24 新增，供顶栏面包屑与上下文感知 `+ 新建` 菜单共用） |
| `src/pages/repository/` | 仓库页：`FileTree`（2026-12 优化：根目录双栏配 `RepoAboutSidebar` + 子目录/单文件自动通栏、工具栏集成 `RevisionSelect` (`b`)/分支标签计数或路径面包屑+复制/`/` 目录筛选/`ClonePopover`、最新提交条含真实头像/正文展开/哈希复制/相对时间/提交总数、子目录 `..` 行/实心目录图标/自然排序/README 多格式匹配/blame 模式）、`CommitList`（服务端搜索 + 每页 20 条 + 日期分组 + 子目录路径）、`CommitDetail`（详情 + diff + 父提交展开 + 浏览文件）、`BranchList`/`TagList`（默认/已合并/保护标记、更新者、增删、筛选排序分页）、`CreateBranch`/`CreateTag`、`SettingsGeneral`（显示名/描述/头像 + 30·200 字校验）、`SettingsMembers`（仓库成员/组成员分表 + 增删改与所有权转移）、`SettingsBranch`（默认分支 + 保护分支规则，角色集合语义）、`SettingsWebhook`（列表/新建/编辑/删除/投递日志，含 secret）、`SettingsAdvanced`（改 slug/改创建者/删除仓库，两级确认）、`MergeRequestList`（全部/待合并/已合并/已关闭页签+角标、搜索、排序、每页 10 条+查看更多）、`MergeRequestCreate`（源/目标仓库与分支+评审人，全局态用 `global`）、`MergeRequestDetail`（详情+三 Tab+diff+评审/合并/关闭+评审人管理+右侧活动栏）、`ActivityList`（仓库动态：分类页签/搜索/翻页） |
| `src/pages/MergeRequestBoard.tsx` | 全局 `/mergerequests` 与组内 `/groups/{名}/mergerequests` 看板：页签+角标（全局按 `relatedRepository` 命中仓库累加、组内按同组仓库累加）、搜索、排序、每页 10 条+查看更多、创建合并请求入口 |
| `src/pages/admin/` | 管理后台：`Dashboard`（用量卡可点击/资源阈值配色/服务状态）、`Users`（四个分类页签+排序+添加用户与初始口令回显+设管理员口令校验+重置口令）、`Groups`（图标列/创建时间/成员管理）、`Repositories`（同构+组继承成员标记）、**`DataImport`（`/admin/import`，2026-12 新增：三步向导，支持本地文件夹分片上传与服务端路径直扫、预览勾选、冲突跳过与实时进度日志）**。`Settings`（config 结构化表单 + 7 条校验）与 `Announcements`（公告/更新日志）**已废弃 2026-11-22（前端减负）**：站点名 / SMTP 直接编辑 `config.yaml`，公告消费方展示首页已下线 |
| `src/pages/Home.tsx` | **（已废弃 2026-11-22：前端减负，展示首页整链下线，`/home` 收口为重定向存根 → `/repositories`；后端 `/` 的 302 目标待后端侧同步）** 原为展示首页（2026-10-27 新增时为员工个人工作台，2026-11-16 定版为 gitee.com 式纯展示页）：PlatformHero → PlatformSection → 公告/更新日志双栏。方案见 `docs/HOME_PAGE_PLAN_2026-10-27.md` |
| `src/pages/Profile.tsx` | **（已废弃 2026-11-22：前端减负，`/:username` 路由下线；「待我评审 / 我发起的」回归 `/mergerequests` 看板，「我的仓库」回归 `/repositories`）** 原为个人主页（2026-11-16 新增，GitHub 口径）：左栏公开资料卡 + 本人工作台 / 他人视图 |
| `src/components/view/home/` | **（已废弃 2026-11-22：前端减负，11 个区块组件随 /home 与 /:username 一并删除）** 原为首页/个人主页区块组件：PlatformHero、HomeHero、StatStrip、MergeRequestPanel、MyRepositoriesTable、RecentRepositories、AnnouncementCard、ChangelogPanel、TeamActivity、PlatformSection |
| `src/api/home.ts` | **（已废弃 2026-11-22：前端减负）** 原 `fetchHomeOverview()`（`GET /api/home/overview`）；`api/site.ts` / `api/search.ts` 同批废弃删除 |
| `src/helpers/cloneUrl.ts` | 克隆地址拼装（HTTPS/SSH，三种 `ssh` 写法都正确）及克隆协议偏好记忆（`getPreferredCloneProtocol` / `setPreferredCloneProtocol`，2026-12 新增）；仓库页头与仓库列表共用 |
| `src/helpers/docUrl.ts` | 文档中心 URL（`zh-cn`/`en-us` → URL 段 `cn`/`en`）；页头帮助菜单、公开 API 文档、首页规范链接共用 |
| `src/helpers/recentRepos.ts` | （**已删除 2026-11-22**：开源仓库精简，首页下线后只写不读）原最近访问仓库 localStorage 工具 |
| `src/config/homeLinks.ts` | **（已废弃 2026-11-22：前端减负）** 原首页「平台能力」8 项 + 「快捷入口」6 项（含未就绪标记）的唯一数据源 |
| `src/config/homeOnboarding.ts` | **（已废弃 2026-11-22：前端减负）** 原首页「四步上手」4 步 + 「团队规范」3 条（全部指向文档中心真实存在的文件） |
| `src/styles/pages-home.css` | **（已废弃 2026-11-22：前端减负）** 原首页布局样式；`pages-profile.css` / `pages-help.css` / `pages-search.css` 同批删除 |
| `src/styles/markdown.css` | GitHub Primer 风格 Markdown / README 排版样式表（2026-12 新增，100% 走 `theme.css` 语义令牌，完整取代旧版 `markdown-body.css` 与 `markdown-body.dark.css`） |
| `src/pages/Doc.tsx` | 文档中心（`/doc/{lang}/{path}`）：菜单树 + 实色纸页懒加载复用 `MarkdownView`（传入 `doc` 上下文解析相对文档链接与资源） |
| `src/pages/Search.tsx` | **（已废弃 2026-11-22：前端减负，阶段一元数据搜索下线；阶段二的代码内容搜索将来一并考虑）** 原为全局搜索页（2026-10-27 新增，仓库/仓库组/MR 标题三类 ≤10 条） |
| `src/api/search.ts` | **（已废弃 2026-11-22：前端减负）** 原 `fetchSearchResults()`（`GET /api/search/all`）+ 三类结果类型 |
| `src/styles/pages-search.css` | 搜索页样式（零字面值） |
| `src/pages/Help.tsx` | **（已废弃 2026-11-22：前端减负；页头帮助菜单改为直链文档中心 / 公开 API 文档，站外支持/反馈/贡献入口保留）** 原为帮助中心（2026-10-26 新增）：入口卡片 + 公开 API 端点总览 + 关于信息 |
| `src/pages/RepositoryList.tsx` | 仓库列表（`/repositories`、`/groups/{组}/repositories`）：2026-12 优化为精简页头 + 纸页一体化单行工具头（`.list-sheet__head`：左置 `/` 快捷搜索 + 含计数的范围下拉 + 组筛选 + 排序/图标方向切换 + 列表/卡片视图切换），原 4 格 Scope Deck **已移除 2026-12**；fork 列表上下文（`/repositories/forklist/{仓库主键}`）**已废弃 2026-11-22（前端减负）** |
| `src/pages/GroupList.tsx` | 仓库组列表（`/groups`） |
| `src/pages/NewRepository.tsx` | 新建仓库（`/repositories/new`、`/groups/{组}/repositories/new`） |
| `src/pages/NewRepositoryFork.tsx` | Fork 仓库（`/repositories/fork/{源仓库主键}`） |
| `src/pages/NewGroup.tsx` | 新建仓库组（`/groups/new`） |
| `src/pages/NewMergeRequest.tsx` | 全局新建 MR（`/mergerequests/new`、`/groups/{组}/mergerequests/new`）：复用 `MergeRequestCreate` 的 `global` 态 |
| `src/pages/group/` | 仓库组：`ActivityList`（组动态）、`SettingsGeneral`（组名 5–30 字校验/描述 200 字/头像）、`SettingsMembers`（成员管理）、`SettingsAdvanced`（改 slug/删除） |
| `src/pages/settings/` | 个人设置：`Profile`（基本信息含可编辑 role/头像/口令/MFA 二维码+更换设备）、`SSHKey`（列表/新增/删除 + 指纹列 + 整行公钥容忍）、`Notification`（位掩码开关 + 组/仓库级通知矩阵 + 拒收列表恢复）、`Tokens`（访问令牌，2026-10-27 新增：列表 / 创建后明文一次性弹窗 / 吊销 + curl 用法示例）、**`Appearance`（2026-11 v4 新增：主题浅/深/跟随系统 + 语言，即时生效无保存按钮）**。`Email`（主邮箱更换 + 提交邮箱管理 + 120 秒重发倒计时）**已废弃 2026-11-22（前端减负）** |
| `src/i18n/supplement.ts` | 旧词表缺失的补充键（运行时覆盖自动生成的表，避免手改生成文件）；2026-11-22 减负清理 ~200 个随下线页面孤儿化的键（自动生成词表源自 Go 词表，键数不减） |
| `src/assets/icons/` | （已删除 2026-11：v4 切换 Phosphor 图标库，原 154 个 `@pgyer/icons` 本地化数据随 `extract-icons.mjs` 一并移除；旧导出名别名保留在 `config/icons.ts`） |
| `src/i18n/` | `zh-cn.ts` / `en-us.ts` 由 `scripts/extract-lang.mjs` 自动生成（961 键 × 2：Go SSR 词表 + 旧 SPA 词表）；`I18nProvider` + `useT()`（支持 `{s}`/`{n}`） |
| `src/pages/auth/` | 认证四页与统一入口：`AuthEntry`（2026-11-23 新增，将四个认证路由合入同一懒加载分包并持续挂载 `AuthLayout`，切换登录/注册零闪烁）+ Login / Register / Verify / ResetPassword 业务表单（独立全屏，不套 AppShell） |
| `src/pages/` | 路由页面：`DesignSystem`（`/__design` 预览页）、`NotFound` |
| `src/router.tsx` | 路由表；全部页面 `lazy`；react-router 8 不支持路径正则，业务校验下沉到页面 |
| `src/assets/images/` | 复用素材（16 张，来自 `www/static/images`，图名保持原样） |
| `scripts/extract-lang.mjs` | （**已删除 2026-11-22**：开源仓库精简，原依赖已删除的旧前端与 `pages.go`） |
| `scripts/extract-icons.mjs` | （已删除 2026-11：随 `src/assets/icons/` 退役） |
| `scripts/serve-preview.mjs` | 视觉验证用静态服务器 + 最小 mock API（`vite preview` 会把 `/api`、`/user` 代理到后端导致 502） |

前端门禁（AGENTS §8.3 待批 7 同步）：`npm run typecheck && npm run lint && npm run build`，产物 `web/build` 入库。

---

## 6. 数据层

- **MySQL 8.0**；连接池 `MaxOpenConns=25`。
- **两套建表来源**（重要）：
  - 17 张遗留表 + 初始数据：`backend/deploy/sql/db_structure.sql`、
    `db_data.sql`，由 `create_db.sh` 在**全新安装**时导入；
  - 版本化迁移：`backend/internal/db/migrations/*.sql`，由 `internal/db` 用
    `//go:embed` 加载并在 `GET_LOCK` 下串行执行，记录于 `cc_schema_migrations`。
  - ⇒ **对已部署实例生效的变更必须写成 migrations**，写进 `db_structure.sql` 无效。
- 当前迁移：`001_sessions`、`002_events`、`003_events_lease`、
  `004_perf_index_users`、`005_perf_index_events`、`006_perf_index_members`、
  `007_perf_index_repositories`、`008_perf_index_notification`、
  `009_perf_index_activity_rule`、`010_access_tokens`、**`011_perf_index_home`**
  （2026-10-27：首页"待我评审 / 我发起的 / 团队动态"三条查询的索引）。
- 关键表：`cc_users`、`cc_sessions`、`cc_repositories`、`cc_groups`、
  `cc_group_members`、`cc_repository_members`、`cc_merge_requests`、
  `cc_activities`、`cc_events`、`cc_notification_content`、
  `cc_notification_users`、`cc_notification_refuse`、
  `cc_repository_webhook_{s,events,logs}`、`cc_proteced_branch_rules`
  （表名拼写为历史遗留，勿改）、`cc_access_tokens`
  （**公开 API 访问令牌**，2026-10-25 新增；**只存 SHA-256 摘要，不存明文**，
  `at_scope` 列预留但第一版不实现 —— 令牌 ≡ 用户。**2026-10-27 起有 Web 管理入口**：
  `/settings/tokens` ↔ `/api/user/{list,create,delete}Token`，列表与创建响应都**不回传摘要**）。
- 保留期：`internal/repo/retention.go` + `codefever-api` 的每日任务；
  事件（已处理 30 天 / 死信 60 天，**待处理与处理中永不删**）、已读站内信
  90 天 + 孤儿内容行、webhook 日志 90 天；`cc_activities` 默认不清理。

---

## 7. 部署

```
Dockerfile（两阶段）
  ├─ gobuilder: golang:* → 编译 5 个二进制（-trimpath -ldflags="-s -w"）
  └─ runtime:  webdevops/php-nginx:7.4（PHP 已移除，仅复用 nginx + supervisor）
        ├─ COPY www/（含预构建的 view/build）
        ├─ ln -s view/build www/app        ← SPA 回退目录
        └─ supervisor 拉起 5 个进程
```

- 站点配置：`backend/deploy/docker/vhost-go.conf-template`
  （gzip + 分级 `Cache-Control`；`/static/js|css` 一年 immutable，
  其余 `/static/` 7 天 + swr，SPA 壳 `no-cache`）。
- 编排：`docker-compose.yml`（`db` + `codefever`），数据落在 `codefever-data/`。
- MySQL 参数：`slow_query_log=1`、`long_query_time=0.2`、`max_connections=3000`
  （真实连接瓶颈在 Go 侧的 25，不要靠调大此项"解决"连接问题）。

---

## 8. 人工备注

> 本节由人维护。代理只可追加，不得重写或删改既有内容。

- 2026-11（代理追加）：设计体系 v4（DESIGN.md）全面重构 —— **令牌**：语义层改名
  `--text-*` / `--brand` / `--line` / `--success|--warning|--purple`（v3 `--fg-*` /
  `--ac-*` / `--st-*` 全量迁移，585 处引用；映射表 `docs/design-v4/DESIGN_NOTES.md`），
  浅深语义键 70 个；**图标**：`@pgyer/icons`（154 个本地数据）→ `@phosphor-icons/react`，
  白名单 `config/icons.ts`（canonical 语义名 + 旧名别名）；**组件**：新增 CloneBox /
  Timeline / CommandPalette（⌘K） / Skeleton / `Button--link` / Tabs 计数徽标 /
  EmptyState duotone 图标；**页面**：新增 `/settings/appearance`、`/admin/announcements`，
  MR 详情新增「讨论」Tab，页头中部搜索框换成 ⌘K 按钮、外观/语言/管理收进头像菜单；
  **后端**（迁移 012–016）：site 三匿名端点（stats/changelog/announcement）、
  repository star/unstar、MR 评论、合并设置（allowMergeCommit/allowSquash/minReviewers）、
  mergeBranch 的 deleteSourceBranch、archive 归档下载、redeliverWebhookLog、u_bio、
  admin/changelog|announcement 四端点、config 白名单加 siteName 与 smtp.*；
  设计基线 `docs/design-v3/DESIGN_TOKENS_V3.md` 已标注被 v4 取代。
  本轮明确延后：AI 助手、/explore（需可见性模型）、web 端文件编辑、rebase 合并、
  未登录宣传页（site/stats 已就绪）。

- 2026-10-24：本文件首次创建，内容基于性能整改期间的实地核对。
  若发现与实际不符，请在下方追加更正条目，不要直接改写上文。

- 2026-10-24：前端重写收口 —— 旧前端（`www/view` 195 文件、`www/static` 52 文件）与
  Go 的 SSR 页面层（`pages.go`、`templates/`、`pages_test.go`、`testdata/pages`、
  `cmd/page-compare`、`cmd/pagediff`、`web_captcha.go`）已删除；`/user/*`、`/doc/*` 的 GET
  改为下发 SPA 壳（`internal/httpapi/spa.go`）。API 契约基线（`internal/contract` +
  `testdata/contract*`）未受影响，仍是当前的功能回归网。

- 2026-10-25：校正 `src/components/unit/` 清单 —— `TextareaField` / `Checkbox` / `Switch`
  此前被误列为已存在，磁盘上**并不存在**；实际存在的 `Choices` 此前漏列。
  按本节约定以追加方式更正，未删改原始描述之外的内容。

- 2026-10-25：输入框表面色统一 —— 新增设计令牌 `--cf-field-surface`
  （`src/theme/theme.css`），并在组件层（`src/styles/components.css`）全局中和
  Chrome / Edge 自动填充的 UA 强制蓝底（此前多邮箱页邮件+密码框会出现
  「文字底部一条蓝带、输入区被割裂成三段」）。影响**全站所有输入框**，
  修复落在组件层而非单个页面。

- 2026-10-25：新增**公开 REST API `/api/v1`** 与**访问令牌体系**（见 §3 `httpapi/publicapi`
  行、§4.1.1 链路图、§6 `cc_access_tokens`）。内部 `/api/*`（PHP 兼容契约，123 条基线）
  **一行未改**。公开 API 与内部 API **不共用响应包络**：前者裸 JSON + `{"message","url"}`，
  后者仍是 `{request-id,code,message,data}`。令牌**只存 SHA-256**，明文仅创建时返回一次。
  令牌管理 UI 与内部端点、Release 功能**尚未实现**。

- 2026-10-26：帮助界面补完 —— 新增站内**帮助中心 `/help`**（页头帮助菜单的落点由"全跳站外"
  改为"站内优先"），并把公开 API 的接口说明补进文档中心（`doc/{zh-cn,en-us}/api/`，5 篇/语言）。
  同批修掉两处与此相关的缺陷：①`/help` 若走兜底路由会以 **404 状态码**下发 SPA 壳，现改为
  `httpapi.ServeSPA` 精确页面路由（200）；②公开 API 错误体的 `url` 原先指向 `/api/v1` 前缀本身
  （只服务 JSON、浏览器访问 404 的死链），现指向 `/doc/cn/api/overview.md`。
  站外地址口径由上游 `PGYER/codefever` 改为本仓库 `AidenX0704/codefever-next`（见 `web/src/config/helpLinks.ts`）。
  未做（建议下一批）：公开 API 的端点仍未限制 HTTP 方法（`POST /api/v1/user` 也会返回 200），
  文档按 `GET` 描述与实现存在偏差，最省事的修法是把路由改为 Go 1.22 的 `"GET /api/v1/user"` 模式。

- 2026-10-27：**新增员工首页 `/home`**（方案与取舍：`docs/HOME_PAGE_PLAN_2026-10-27.md`，
  调研原文：`docs/RESEARCH_HOME_DASHBOARD_2026-10-27.md`）。要点：
  ① `/` 的落地目标由 `/repositories` 改为 `/home`，**后端 302 与前端 index 重定向必须同步改**；
  ② 新增 `home` **API** 控制器（`/api/home/overview`），它与 `handlers/web.go` 的 web
  控制器 `home`（`/` 的 302）同名但分属不同 map，勿合并；
  ③ 新增迁移 `011_perf_index_home.sql`（三个索引），**只在 migrations 里有效**；
  ④ 克隆地址拼装从 `RepositoryHeader` 抽到 `helpers/cloneUrl.ts`，顺带修掉
  "`ssh` 配置不带结尾分隔符时拼出 `ssh://git@hostgroup/repo.git`"的缺陷；
  ⑤ `docUrl` 收口 `cn`/`en` 段映射（原先在 `config/publicApi.ts` 与页头各写一份）。
  未做（下一步）：公告改由管理后台配置（现为内置三条须知）、访问令牌管理页
  （后端已具备，前端缺页面，首页快捷入口已置灰标注）、收藏置顶。

- 2026-10-27（同日补）：**访问令牌管理页已落地**，上面那条"未做"里的第一项已消项。
  新增 `/settings/tokens`（个人设置第五项）+ 三个内部端点
  `GET /api/user/listToken`、`POST /api/user/createToken`、`POST /api/user/deleteToken`
  （`handlers/user_token.go`）；令牌名 ≤64 字且同用户内唯一、每人上限 20 个、
  响应**永不回传 `at_sha256`**。`/api/v1` 鉴权链路未改动。
  注意：`handler` 层没有为它写单测 —— 三个动作的语义都落在已有且已被
  `access_token_integration_test.go` 覆盖的仓储方法上，HTTP 层只做了参数校验与
  错误码映射；未注入 `AccessTokenRepo` 时动作不注册（落到 0x0105），便于排查。

- 2026-10-27（同日再补）：**全局搜索阶段一落地** —— `/search` 页面 + 页头中部搜索框 +
  `GET /api/search/all`（`handlers/search.go`、`repo/search.go`、`domain/search.go`）。
  范围只到元数据（仓库 / 仓库组 / 合并请求标题）；**代码内容搜索是阶段二**，
  因为需要 `git grep` 的超时限流或独立索引，代价高一个数量级。
  关键设计：权限判定写在 SQL（JOIN 成员表）而不是查完再过滤 —— 否则 LIMIT 作用在
  过滤前，结果条数会缩水且"还有更多"的判断失真。

- 2026-10-27（同日修正）：**可见性口径统一**。搜索与首页"团队动态"原先只看
  `cc_repository_members`（直接成员行），会漏掉"仓库所有者但无成员行"的对象 ——
  真实实例上就是这种数据（成员表为空、仓库靠 `u_key` 归属），表现是"搜不到自己的仓库、
  动态里没有自己的仓库"。现在两处都改用与 `RepositoryRepo.ListJoined` 一致的三源并集
  （所有者 ∪ 直接成员 ∪ 可见组下的仓库；仓库组为 我拥有的 ∪ 我是成员的）。
  `repo/search.go` 的判定收在 `visibleRepositoryPredicate` 一处，并有占位符/参数
  数量一致性的单测守护。

- 2026-11-22（代理追加）：**前端减负第一批**（用户批准的减负方案全量执行，后端不动）——
  下线 8 组非核心页面/入口：`/home` 展示首页、`/:username` 个人主页、`/help`、`/search`、
  `/__design`、admin 公告与系统设置页、settings 多邮箱页、forklist 上下文；⌘K 命令面板
  与顶栏中部入口一并移除。`/home` 保留为重定向存根（后端 `/` 仍 302 到 `/home`，
  前端收口到 `/repositories`；后端 302 目标待后端侧改动时同步）。级联清理：
  `view/home` 11 组件、`Timeline` 组件（从未被引用）、`api/{site,home,search}.ts`、
  `config/{homeLinks,homeOnboarding}.ts`、7 个图标白名单条目、`supplement.ts` ~200 孤儿键、
  4 个页面 CSS、serve-preview 对应 mock。源码净变化 -5,395 行。门禁四项全绿。
  存量死条目未动（icons 白名单另有 ~50 个 v4 时代无消费者图标、supplement 存量孤儿键），
  留待后续批次。

- 2026-11-22（代理追加）：**开源仓库全量精简与清理** ——
  ① 废弃脚本与残留：移除 `web/public/sitemap.xml`（2018 年上游遗留）、
  `web/scripts/extract-{icons,lang}.mjs`、`scripts/shot.{mjs}` / `scripts/shotcmp.py`、
  根目录 `package.json` 与 `yarn.lock`；
  ② 历史文档与契约快照：`docs/` 仅保留现行设计规范 `docs/design-v5/DESIGN.md`，
  移除其余 15 个过程文档与旧设计稿（design-v2/v3/v4、重写计划、审计报告等）；
  移除 `backend/testdata/`（615 个历史快照）、`backend/contract/`、
  `backend/cmd/contract-{collect,compare}` 与 `repository_contract_test.go`；
  ③ 前端死代码与资源：移除 `components/unit/Stat`、`theme/tokens.ts`、
  `helpers/recentRepos.ts`（含 `RepositoryLayout` 写入调用）、`/home` 路由存根、
  5 张无用图片、51 个无消费者图标导出、约 19 个无调用 API 导出、`publicApi.ts`
  端点表、`components.css` 中的 `.cf-stat*`/`.cf-skeleton*`、`supplement.ts` 25 个孤儿键，
  并重建 `web/build`；
  ④ 后端已下线功能清理：移除 `home` / `search` / `site` / `site_admin` / `webvitals`
  及相关 repo/domain/test、`GET /api/user/profile`（保留 `user_profile.go` 内 SSH/资料/密码/MFA）、
  `AuthPublic` 与 `/home` `/help` 页面路由；`bodyParamBool` 迁入 `repository_write.go`；
  后端 `/`、登录与注册落地统一归位 `/repositories`；迁移文件 `011`–`016` 与
  `backend/deploy/sql/db_update_20220215.sql`（新建库 webhook 建表必需）保持不动；
  ⑤ 同步修正 `README.md`、`README_EN.md`、`CONTRIBUTING.md`、`SECURITY.md`、
  `AGENTS.md`、`scripts/verify.ps1` 中的历史引用。

- 2026-11-23（代理追加）：**仓库列表 · 新建仓库 · 仓库组 UI 与 API 全链路优化及界面重设计** ——
  ① **实锤缺陷修复**：修复 `repository/star|unstar` 前后端参数名不匹配（`repository` vs `repositoryId`）并同步 `AppDataProvider` 星标状态；修复 `GET /api/group/activities` 缺少权限校验与缺分页参数 500；修复 `NewGroup` 首次预填在清空后反复回填 `root`；修复 `GroupLayout`「仓库」Tab 永久高亮与组高级设置无入口问题；修复组常规设置校验阻止中文显示名、仓库/组改 slug 后未跳新 URL、组内新建仓库直刷 `groupKey` 锁死为空与 `description` 缺省 500；补齐 `api/client.ts` `0x0401–0x040C` 错误码表；
  ② **后端 API 与性能**：新增 `GET /api/repository/page`（服务端分页+多维筛选+页签计数）、`GET /api/repository/checkName`、`GET /api/group/checkName`；`POST /api/repository/create` 移出事务内 Git IO 并支持 `initReadme`/`defaultBranch`/`gitignore`（`gitsvc/init.go`）；`GET /api/group/list` 消除 O(N×M) N+1（批量角色/成员/用户/邮箱/仓库数/开放 MR 数）并补齐 `group/config` 统计；Slug 规则统一放宽支持中划线 `-`（`domain.RepoSlugValid`/`GroupSlugValid`）；
  ③ **公开 API `/api/v1`**：新增 `GET /api/v1/groups`、`GET /api/v1/groups/{group}`、`GET /api/v1/groups/{group}/repos`，`GET /api/v1/user/repos` 消除 N+1 并支持 `?q=&sort=&page=&per_page=` 及真实 `empty`/统计字段，同步更新 `doc/{zh-cn,en-us}/api/`；
  ④ **前端组件与界面重设计**：`SelectField` 升级为 Portal 定制下拉组件（键盘导航/翻转/搜索/描述/图标）；移除 `.cf-filter-bar` 底部边框并扩展筛选/排序/视图工具；新增 `unit/Skeleton`、`AvatarStack`、`Confirm.requireInput`、`view/unit/RepositoryCard`、`view/unit/GroupAvatar`、`view/unit/GroupRow`、`view/unit/RepositoryForm`；重设计 `RepositoryList`（4 格 Scope Deck + 列表/卡片双视图）、`GroupList`（默认空间门户卡网格 + 近期仓库芯片 + 胶囊切换）、`GroupLayout`（左 280px 粘性空间侧栏直出设置入口 + 右主舞台）、`NewGroup`/`NewRepository`/`NewRepositoryFork`（双栏实时预览创作台），同步升级 `group/{SettingsGeneral,SettingsAdvanced,SettingsMembers,ActivityList}`、`repository/SettingsAdvanced` 并重建 `web/build`。
