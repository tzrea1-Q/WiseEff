# 前端开发

> English: [English](../FRONTEND.md)

WiseEff 前端是 Vite、React、TypeScript 单页应用。它同时支持 mock runtime 和 API runtime：mock 用于演示和组件测试，API runtime 用于产品化路径和全链路验收。

Mock 参数模式仅保留现有 canonical 等价功能（#1087，#1080 Q3）。旧 Spec 治理、模块映射/注册身份、组织 overlay 编写、身份/Spec 审核任务处理和旧参数详情已撤下，旧深链接也不能恢复这些控件。Catalog 演示、业务模块分类、项目参数值编辑和结构节点启用保留。英文文档中的历史 legacy UI 说明不代表当前可用的 mock 功能。

**工作流发现面（ADR-0036）。** 侧栏分组和首页寻路（卡片、流程 Tab、顶栏/页脚工作流链接，以及点名某工作流的推销文案）读取 `src/domain/workflowDiscovery.ts` 的 `VISIBLE_WORKFLOWS`。当前名单包括参数管理、调试、日志分析和知识库，首页展示四种场景。日志分析侧栏分组仅含「智能分析」（`/logs`）和「日志后台」（`/log-admin`），各入口与对应路由使用相同权限检查。知识库分组包含「知识库」（`/knowledge`）和「知识后台」（`/knowledge-admin`），按对应路由权限过滤；知识后台仅管理员可见。首页卡片、流程 Tab 和顶栏／页脚链接展示知识库，文案说明可上传并整理组织自己的调参经验、故障案例、硬件手册与流程规范。小泽引用、日志报告和参数定义的知识深链接保持有效。这不是权限变更，也不是 `NoEntryPage` 退役。

英文详细文档见 [FRONTEND.md](../FRONTEND.md)。

## 关键目录

Catalog 定义修订对 `unit`、`examples`、`description` 区分字段省略（保留旧值）与显式 `null`（移除）。定义编辑器会预告清空单位、示例的结果，并通过发布生成新修订。新增和编辑均可输入多行 DTS 属性语句（属性键须与当前定义一致）或 DTS 取值，由既有 DTS 解析器转换为一条示例。字符串列表保留数字外观的字符串、空字符串、逗号、转义及竖线字符。已有 JSON 示例数组仍保留类型和嵌套结构；留空移除示例，格式错误保留输入并阻止发布。解析结果仍须通过服务端的已发布取值规范校验。新增和编辑使用同一套表单，分别填写简述与说明。数组最多嵌套四层，每层可独立限制项数。数值元素支持上下限，混合元素需填写类型说明。两个主体选择框均可跨页搜索规范标识、类型、展示别名、生效的正式别名和识别规则。新增表单尚未填写时，有保存权限的用户可从组织最近 50 条修订中恢复当前目录版本的个人草稿。恢复草稿或修改约束后需重新预览。

- `src/app/`：路由、导航、权限、页面装配，以及组合根 `appRuntime.ts`——`createAppRuntime` 按运行时模式一次性选好全部适配器，页面经 `PageProps.runtime` 接收。
- `src/domain/`：角色、参数、日志、调试、审计、Agent 的类型和纯规则。
- `src/application/state/`：全局原型状态机——`AppAction`、`reducer`/`appReducer` 与仅供 reducer 使用的迁移助手。API 启动态是这里的 `createApiInitialState()`（#486）；状态类型一律从这里导入，禁止从 `@/App` 导入（ADR-0023）。
- `src/application/bridge/`：`/node-debugging` 与 `/dts-reload` 共用的 C5 protocol/bridge/target 类型与 helper（`bridgeTargetSession`，#488）。两套 session 仍分开；没有空的 `BridgeGateway` HTTP 端口。
- `src/application/debugging/`：`/node-debugging` session（`nodeDebuggingSession`，#485），形态与 dts-reload 相同。
- `src/application/ports/`：前端调用业务能力的接口。
- `src/infrastructure/mock/` 提供模拟数据与仓库。失败经 `mockApiError` 抛出 `WiseEffApiError`。测试直接从 `@/infrastructure/mock/prototypeState` 引入所需数据。API 初始化和状态归约器不依赖模拟数据。
- `src/infrastructure/http/`：HTTP API client、DTO、auth client、runtime mode。
- `src/components/`：复用 UI、表格、弹窗、过滤器、图表。搜索输入使用 `SearchField`（`src/components/common/SearchField.tsx`）。本地结构化过滤使用 `src/lib/search/` 以及 `src/lib/search/profiles.ts` 中的 Search Profile。Catalog、知识库、审计 API、工作台统一搜索，以及日志正文 / DTS 源码查找继续使用原有检索引擎，只复用 SearchField 外观。
- `src/features/agent/`：Xiaoze（小泽）CopilotKit 表面（`XiaozeProvider`、`useXiaozePageContext`、`XiaozeApprovalCard`、前端工具）。
- `src/features/log-analysis/`：`LogsPage`（上传、结论卡、证据链、原始日志查看器）与 `LogDashboardPage`。样式在同目录 `log-analysis.css`（由页面 import；#476）。
- `src/features/parameter-review/`：`ParameterReviewPage`、`ParameterSubmissionsPage`、提交历史 diff 与评审专用 UI 原子。样式在同目录 `parameter-review.css`（#479）。
- `src/features/parameter-catalog/`：挂在 `/parameter-admin/specs` 的规范 Parameter definitions 页面模块（`CatalogPage`）。项目运营仍由 `ParameterAdminNextPage` 负责。
- `src/features/parameter-catalog-governance/`：挂在同一 `CatalogPage` 上的 Registration、Review Queue、Proposal，以及 M1/M2 发布闭环（新增定义、新增主体及首批定义、文档/受支持语义修订）。
- `src/components/project-configuration-workbench/`：配置工作台。样式在同目录 `configuration-workbench.css`（#484）；共享 `.workbench-page` / `.workbench-sheet` 由 `src/styles.css` 分别从 `src/styles/account-home.css` 和 `src/styles/workbench-layout.css` 加载。
- `src/features/product-feedback/`：应用壳层共享的 `FeedbackDialog` 与 `/feedback-admin` 反馈处理 UI。
- `src/features/knowledge/`：知识库页面（`/knowledge` 与 `/knowledge-admin`:列表、分栏编辑器、文件上传、修订历史）。
- `src/test/setup.ts`：Vitest DOM 初始化。

M1/M2 发布走同一四条冻结路由与会话权限 `catalog:author` / `catalog:publish` / `catalog:review-high-risk`。组织管理员（`admin`）和平台超级管理员（`platform-admin`）默认拥有这些能力。候选作者的会话具备相应权限即可确认发布。Agent 只读。ChangeSet 白名单为 `create-definition`、`create-subject-with-definitions`、`revise-definition`。嵌套定义不带已发布 `subjectId`。`class: documentation|semantic` 由后端比较持久内容确认，客户端标签只是意图；假文档请求改单位/schema 不能走低风险。新主体、选择器/别名、fallback 与语义修订均为高风险，需要 `catalog:review-high-risk` 权限。M2 草稿仅组织管理员加 catalog 叠加可写；平台管理员不能创建草稿。新主体发布成功后的组织登记是既有独立命令：目录成功而登记失败保留 Catalog/Receipt，并显示 `registration-followup-failed`。运营路径是填写 → 保存草稿（既有 Proposal）→ 预览（`POST /api/v2/catalog/publication-candidates`，带 `X-WiseEff-Catalog-Release`）→ 发布（请求体 `idempotencyKey`）。运营人员不手填内部编号、发布版本、摘要或 Git 地址，也不手工创建 Artifact / Authorization / Job。`publication_enabled` 默认关闭。隔离本地/测试进程可用 `WISEEFF_CATALOG_TEST_CAPABILITIES` 给指定 principal 叠加能力；`AUTH_MODE=production` 或 `NODE_ENV=production` 时叠加为空，不能挂到生产 AuthContext。`publication_enabled` 通过 catalog-publication-ops 策略入口打开：ephemeral 确认仍仅限实验室；正式实例使用观测到的身份引脚（先 `policy check` 再 `policy enable`）。旧版单人发布标志仅为兼容保留。这不是自动生产启用。`GET /api/v2/catalog/publication-surface` 解释策略、冻结、接管和会话能力，不暴露 DSN。

## Runtime 模式

「组织管理 → 项目权限」使用 `/organization/projects?projectId=…`。在同一张名单中选择成员即可配置编辑角色和审核与合入职责。点击人数可筛选已启用的负责人，缺少负责人时可直接指定成员。两类权限分别校验和保存，失败后重试只提交尚未保存的更改。项目管理入口和旧审核链接（`tab=review`、`/parameter-admin/projects/:projectId/review-roles`）均打开这张名单。目标项目不可用时需要重新选择。返回项目列表时保留操作组织和允许的筛选条件。

组织管理以概览、成员与权限、邀请、团队、项目权限、业务交接、资源、组织资料作为对等目的地。只有具备 `users:manage` 的组织级管理员可以进入；项目审阅职责或项目级角色不会授予该能力。普通成员在业务页不看到管理入口和组织身份，旧管理地址会返回工作台。带显式范围的业务链接仍由服务端验证，无权访问时关闭访问；管理员继续看到已确认目标及目录、返回入口，停用的业务工作区仍说明只读原因。资源子页明确显示当前位置。紧凑的操作范围栏仅展示一次目标组织名称；组织编号和创建时间放在资料页。概览统计占满一行，零待办合并为一个空状态。邀请和身份同步入口在 URL 中携带待处理筛选；项目及成员选择支持保留组织范围的深链。

成员资料按基本资料、访问权限、项目职责分区，切换时保留草稿；单人成员职责仅展示该成员的角色。创建弹窗使用明确且固定的操作文案，提交期间冻结输入和选择，意外关闭沿用统一未保存保护。可搜索多选使用现有 Radix 浮层、设计令牌和共享搜索。已停用组织保留凭据读取并禁用写入；各交接领域与目录登录配置独立加载，可选请求失败不清空已成功列表。密码重置在既有用户锁内保护平台管理员；重置本人密码成功后退出会话。

平台组织目录的组织资料提供“进入组织”，跳转到 `/organization?organizationId=…`。工作区持续展示服务端授权后的操作组织与所属组织，并可返回目录或所属组织。成员及组织设置客户端固定目标 ID，服务端逐请求解析目标并保留真实操作者；成员创建、资料、角色、启停、删除、密码重置、OIDC 绑定和项目评审职责均复用现有领域服务及管理员连续性保护。

成员目录与项目候选保存在当前工作区，不写入维护所属组织身份的全局状态。更换目标会重建视图并忽略迟到响应，未保存的设置、账号和密码草稿沿用统一离开/卸载保护；密码不持久化。其他领域客户端可复用 `withOrganizationScope` 固定请求目标。成员与设置入口支持跨组织，不代表其他业务控制台已同时开放跨组织操作。

`/organization/bridges` 设备治理和 `/organization/integrations` 集成凭据总览沿用同一固定目标。组织总览与技能集成页复用 `IntegrationCredentials` 及其客户端：总览可按技能绑定筛选、签发未绑定的组织凭据、轮换和撤销；技能页可签发绑定当前技能的凭据。密钥仅在签发或轮换后显示一次。治理不会转移成员的配对或设备执行权限，个人配对和所有者执行仍属于真实账号的所属组织；机器凭据独立于创建人，组织范围保持固定。

API 模式下，平台组织目录（`/platform/organizations`）仅向组织级平台超级管理员开放。目录支持按组织名称或编号搜索、查看状态与管理员，并在一个事务中创建组织及其初始组织管理员。本地模式建立用户名和密码；OIDC 模式绑定当前部署的身份提供方及明确的 Subject，创建后展示新组织编号，供外部身份系统配置组织声明。创建和查看基础资料不改变真实操作者的所属组织；进入组织工作区是单独的能力。

组织资料提供管理员恢复：可指定现有成员接任（必要时重新启用），也可为已无成员的组织新建本地或 OIDC 管理员。显式紧急停用要求填写原因，并记录真实平台操作者和目标组织。正常撤销角色、停用和删除（包括自我离任）保留一位可登录的有效组织管理员；独立的全平台规则始终保留一位可登录的平台超级管理员。有效人数按组织级角色及当前登录方式计算，兼容既有 HMAC/开发模式及 OIDC 身份。目录区分已停用管理员和未配置登录身份的账号。成功停用或删除自己后退出会话；修改自身角色后刷新权限，失去管理权限时离开管理页。

默认是 **API mode**。`npm run dev` 与 `npm run dev:all` 会注入 API runtime；`.env.example` 与之一致。

```text
VITE_WISEEFF_RUNTIME_MODE=api
VITE_WISEEFF_API_BASE_URL=http://127.0.0.1:8787
```

项目配置工作台是**规范**项目运营体验（`/parameter-admin/projects/:projectId/configuration`）。原开发开关 `VITE_PROJECT_CONFIGURATION_WORKBENCH_ENABLED` 已退役并被忽略（#240）。详见 `.env.example` 与 `docs/zh-CN/developer/environment-variables.md`。

仅在纯前端演示或组件测试、且不需要调用后端时显式使用 mock：

```text
VITE_WISEEFF_RUNTIME_MODE=mock
```

生产构建不能把 mock data 当业务数据源。组件测试默认仍通过 `npm test` 覆盖为 mock，避免本地 `.env` 的 API 设置污染单测。

API 模式不再回退到 mock 数据：应用从 `createApiInitialState()`（保留结构性字段、业务数据切片全部为空，含 `auditEvents`；无用的 `developers` / `logAdminUsers` 已在 #474 退役）启动，首次同步完成前内容区顶部显示「正在连接雷泽服务…」提示条；任一域（参数/日志/调试）刷新失败时，经 `CLEAR_API_RUNTIME_DOMAIN` 清空该域业务切片，并在内容区顶部显示持久的「无法连接雷泽… API，当前无数据」错误横幅与重试按钮，绝不把演示数据当真实数据展示。参数域成功水合后，若演示项目 ID 不在服务端项目列表中，`activeProjectId` 会指向真实项目。#480 禁止参数页和 reducer 在 `configDraft.projects` 为空时回落到 `mockData.projects`；API boot 使用 `createEmptyPowerManagementConfig()`。#486 把 `createApiInitialState()` 建成显式空壳（不再调用 `createPrototypeState()`）。其中身份字段也以无用户、访客权限启动（`users: []`、`currentUserId: ""`、`activeRoleId: "guest"`）：`/api/v1/me` 只插入已认证当前用户，`/api/v1/users` 只在 `/organization/members` 水合治理名录。9 个演示用户及其它 mock 播种都归 `src/infrastructure/mock/prototypeState.ts` 所有。mock 模式行为不变。

API mode 启动时会先调用 `/api/v1/me`。如果当前 token 缺失或被拒绝，前端显示 WiseEff 认证页，支持本地账号登录和（在开放时）注册。认证 client 提供 `getLocalAuthConfig` 时，页面会先读取未认证的 `GET /api/v1/auth/local-config`。本地登录使用用户名和密码；注册收集姓名、允许自助选择的平台角色、用户名、密码和确认密码，没有组织下拉，新账号加入评估组织（有种子时是 ChargeLab，否则是唯一的 bootstrap Organization）。认证页说明加入规则、用户名规则（3–64 个字符，仅限字母、数字、点、下划线和连字符）以及一行角色提示。注册角色下拉不包含 Admin。`selfRegisterEnabled` 为 false 时隐藏「注册」页签；`hasLocalAdmin` 为 false 时显示 `npm run admin:bootstrap` 提示。申请 Hardware/Software Committer 时，后端会创建 inactive 账号、对应基础 User 角色和待审批申请，`/api/v1/auth/register` 返回 `202 pending_approval` 且不返回 session token，前端继续停留在认证页，展示待审批结果态且不再保留可编辑注册表单。只有登录或非 Committer 注册成功后，前端才把不透明的 `we_local_*` session token 存到 `localStorage` 的 `wiseeff.localAuthToken`；默认 API client 会优先使用 OIDC runtime token，若没有 OIDC token 再回退到本地 token。

顶部用户菜单提供“个人资料”和“退出登录”。个人资料保存调用 `PATCH /api/v1/me/profile`；认证 client 提供 `changePassword` 时，资料弹窗还会提交 `POST /api/v1/me/password`，并提示其它会话已退出。退出登录调用 `POST /api/v1/auth/logout` 并清除本地 token。注册按评估组织和允许自助选择的平台角色创建本地账号；当前暂不支持邮箱验证。

启动探测会区分“认证被拒绝”和“后端不可达”，避免后端重启或网络抖动把所有人登出。只有 `WiseEffApiError` 且 code 为 `UNAUTHENTICATED` / `FORBIDDEN` 才清除本地 token 并回到登录页；其他失败（fetch `TypeError`、超时、5xx）保留 token 并进入 `unreachable` 状态，渲染品牌化的「无法连接服务器」屏，其中「重试」按钮重跑探测（`authProbeAttempt`）并就地恢复会话——无需重新登录。探测进行中的 `checking` 状态渲染轻量的会话恢复屏（「正在恢复会话…」）而非可交互登录表单，刷新时不再闪现登录页。两个状态复用 `.auth-panel` 外观（`.auth-status-panel`）。

通知反馈（`state.notifications`，由 `ADD_NOTIFICATION` 推入）经由唯一渲染器上屏：`AppToastLayer`（`src/components/common/AppToastLayer.tsx`）是挂在 AppShell 的无 DOM 桥（**两种运行时都挂载**），把队列每一条倾倒进设计系统 `ToastProvider`（`useToast`），按词法推断 tone（失败词汇 → `danger`/`role="alert"`，完成词汇 → `success`，其余 `info`），并立即经 `DISMISS_NOTIFICATION` 消费队列。展示由 `ToastCard` 负责：约 4 秒自动消退、悬停暂停、在 `.toast-viewport`（`--z-toast` 层，位于弹窗与小泽聊天之上）栈叠，以及带 aria-label 的手动关闭按钮（关闭提示）。命令式 `useToast()` 与 reducer 通知从此共用一条视觉管线。这取代了此前 `LogsPage` 内仅 mock 模式渲染的 toast——那种写法让 API 模式所有成功/失败提示都不可见。详情选中支持深链：`/parameter-review?request=<id>` 恢复选中的审阅行并经 `history.replaceState` 保持地址栏同步；`/logs?logId=<id>`（「复制链接」的目标）在 API 数据水合后恢复选中日志，且不会被最新上传自动选中覆盖。变更审阅（`/parameter-review` 待审阅视图）支持检视阶段的批量通过：存在可操作行时出现复选框列（初始化审阅与合入阶段除外——合入需逐条填写合入链接），工具栏出现「批量通过」按钮，聚合确认对话框说明影响范围，执行按请求串行（`reviewChange` 传 `notifyOnFailure: false`），成功与失败各汇总为一条 toast；失败行保持勾选便于重试。同一页经 `formatWorkflowDisplayText` 把流程状态（含列表头筛选标签）显示为产品中文（如 `硬件Committer检视` → `硬件MDE检视`），并提供下方记录的无修饰键队列快捷键。经运行时通知透出的服务端失败统一走 `toUserErrorMessage`（`src/infrastructure/http/userErrorMessage.ts`）：按 `WiseEffApiError.code`（及已知 `details.reason`）映射中文话术并附短请求编号后缀；未知错误码保留服务端原文但仍可报障，fetch 层网络失败给连接话术。

审计中心（`/audit`）的筛选下推到 `GET /api/v1/audit-events`：文本搜索（`q`，服务端匹配操作/类型/对象/操作人）、时间窗（今天 / 近 7 天 / 近 30 天，经 `from`），加上既有的模块分组/项目/严重度/trace 筛选与游标分页。「导出 CSV」按当前筛选分页拉取全量（上限 2000 行）导出 UTF-8-BOM、中文表头的 CSV，模块/类型/操作/严重度均为中文标签，并分别保留原始类型、操作标识列供机器筛选。事件行和关联 Trace 事件通过共享格式器显示中文标签，下方以等宽字体显示技术标识；未知标识保留原文。mock 模式下相同筛选在客户端执行。

Catalog 定义行在等宽属性键旁保留已发布的显示名；中文名称属于 Catalog 发布内容，由 #1114 跟踪，前端不自行翻译。目录尚未完成接管时，`/parameter-admin` 显示普通用户可理解的状态与「了解详情」折叠区，不暗示后台正在自动接管；只有平台管理员和操作员能在其中看到操作员手册的 inspect/adopt 指引。参数详情根据服务端实际状态，区分未接管、策略关闭、冻结、权限不足或状态读取失败，不再将所有限制都归因于账号缺少权限。服务端编写与发布权限门禁保持不变。

参数定义操作同时检查每行所属主体与登记状态。退役主体、已停用登记以及已弃用／退役定义显示完整只读详情，保留主体名称与历史；有效主体下的退役定义仍可通过受治理的生命周期命令恢复。页面不常驻发布版本与就绪状态行；加载、冲突和失败等有效提示仍保留，主体退役提示明确指出对应主体。详情读取与编写校验按定义的实际所属主体判断，与列表的主体／模块筛选相互独立。打开或关闭详情保留列表筛选、分页以及导航的选择和展开状态；刷新数据不重新挂载工作区。过期的详情或历史请求不能覆盖当前选择。

定义模块导航默认收起分支，自动展开已选模块／主体的路径。文件夹、驱动和节点类型图标区分层级，主体状态放在名称下方，长名称保留完整悬停提示，数量在独立徽标列对齐。导航不常驻「全部定义」入口，再次点击已选模块或主体即可取消该项选择并保留搜索条件，导航标题不随选择变化；仅展开分支不会改变列表筛选。模块管理也移除「全部模块」入口及重复的树标题／说明，两页均保留导航搜索，模块管理不再提供高级筛选区；定义导航可搜索模块／主体名称，保留父级路径并展开匹配项，输入搜索词不改变参数列表，清空后恢复展开状态。旧模块筛选 URL 条件不再隐藏内容；两页模块名称使用相同字号与字重。

模块管理的顶部操作栏提供「新建模块」。业务模块行菜单提供新增子模块和「调整上级模块」，也可移至顶层；目标列表排除自身和后代。API 模式下，这些业务分类操作按会话的 `admin:access` 权限显示，并排除 Agent；Catalog 主体登记与归属继续使用独立的组织治理权限。

切回模块管理时，页面保留当前视图。「刷新规范数据」在原位重新校验模块和主体列表。编辑或结构导入成功后更新受影响的数据，主体列表保留筛选条件以及当前发布中已展开的参数定义。

定义搜索在停止输入 300 毫秒后自动应用，中文输入法组词完成后才搜索，回车可立即应用。搜索更新替换当前 URL 历史项，保留范围和筛选并重置分页；仅保留搜索框及其内置清空控件，不再提供独立搜索／清空按钮。组织审核入口统一命名「待审核事项」，弹窗和来源识别中的跳转链接同步使用该名称。

待审核事项的列表、依据和处理表单在一个有界窗口内切换，仅最终确认或放弃草稿增加一层弹窗。列表搜索授权范围内的来源信息，按原因／项目筛选，表格底部加载后续记录，并提供审计回查。详情区分观察、属性、证据与目录主体身份，分组审核展示全部来源范围。处理方式说明实际影响，登记和恢复使用真实主体／模块／登记目标；未知来源提供记录修订意向或标为范围外，不再进入无法完成的登记表单。原因必填，刷新证据保留输入，退出已修改表单前确认放弃；加载、无权限、证据过期和已处理分别呈现。成功后刷新队列及数量，以业务回执提供后续动作或审计入口。打开审核不重载定义全集，列表与详情切换同步移动焦点。

参数定义工作区默认排除退役主体的定义；勾选「包含退役主体」后可查看历史，筛选写入 URL。切换时重置游标，保留搜索、模块范围和每页条数；旧的退役主体链接自动包含历史。服务端在分页和计数前按主体状态筛选，与定义生命周期分别处理。打开历史定义不会改变工作区提示或主体工具栏的操作目标：详情状态控制编辑器，显式导航主体控制工作区。只读详情用单个紧凑状态标记区分主体退役、登记停用与定义弃用／退役，避免重复长段提示。

审核表单打开、窗口重新激活和进入最终确认前自动核对依据，不常驻刷新按钮，也不定时轮询。正常校验不弹提示；依据或目标变化时撤销旧确认并要求重新核对。读取失败保留草稿并显示重试。旧组织或目录上下文的响应不能覆盖当前页面。

定义弹窗顶部只保留操作标题和关闭按钮，主体与修订信息仍可在正文和历史中查看。新增窗口仅提供新增定义或新增主体，已有定义通过列表行编辑入口或修订导入修订；批量退役、恢复和修订导出位于目录列表。新增窗口不读取已有定义全集，也不常驻「刷新证据」按钮。主体加载失败时提供局部重试，发布冲突或条件受阻时提供对应的状态更新操作。重试和更新目录版本保留已填写内容，旧预览失效后必须重新预览。历史修订发布任务仍可跟踪，但不再恢复第二套修订表单。

参数工作台优先显示当前已发布 Catalog head 的可选字段 `currentDisplayName`；`displayName` 仍保留 Binding 钉住的修订名称。因此，仅文档名称变更无需切换 Binding 或 Project value。「展示描述」列仅在当前筛选结果至少有一条非空白描述时显示。属性键保持单行，溢出使用省略号，并在提示中保留完整键。重新播种按稳定来源键定位默认驱动分组，仅将旧播种默认名「Seed placement capacity」原位重命名为「默认驱动分组」，管理员自定义名称保持不变。

本地账号注册没有组织下拉；新账号加入评估组织（有种子时是 ChargeLab）。自助注册角色下拉使用：`guest`、`hardware-user`、`software-user`、`hardware-committer`、`software-committer`。`admin` 与 `platform-admin` 只能通过组织管理分配，且后者仅已持有 `platform-admin` 的调用方可以授予或撤销；不能在注册页自助选择。

## 成员批量导入

`UserPermissionsPage` 只在选定组织的本地账号管理中打开 `features/organization/UserImportDialog.tsx`。`application/userImportWorkbook.ts` 负责模板生成和有界工作簿解析，`userGovernanceClient` 调用权威预检、确认和结果接口。弹窗只在临时内存中保留含凭据的行，对外展示明确排除密码的投影。恢复最多在标签页会话存储中保留最近的操作者、组织与批次定位信息。

复用现有弹窗、按钮、徽标、表格和状态样式。目标组织、逐行问题、管理员授予及已确认或未知结果必须清楚可见并支持键盘。真实 API 流程检查 1440×900，密集弹窗额外检查一个较小 PC 窗口；组件测试不能单独证明布局或服务端权限。

## 参数库

只读参数库 `/parameters/definitions` 与项目参数并列，复用规范 Catalog 读取；默认筛选有效主体和有效定义，不隐式筛选组织登记状态。组织登记和模块筛选需要明确选择，列表与修订历史状态保存在 URL。完整定义页复用安全 Markdown 子集，明确标记示例，将 schema 和身份放在次级区域。

参数库导航沿用维护中的业务模块层级，模块下展示驱动，节点类型挂在所属驱动下。已登记主体使用当前组织的归属关系，阅读历史 Catalog 发布时也如此；未登记主体使用 Catalog 归属。选择模块在分页前筛选整个模块子树，包含已停用登记及其驱动下尚未登记的节点类型；选择驱动或节点类型只筛选该主体。搜索保留匹配项的祖先路径。未登记或所属驱动缺失的主体仍可访问，不按名称推断归属。治理导航继续保留模块内主体平铺及仅有效登记的模块筛选口径。

参数库所有页面对管理员也保持阅读用途，不显示治理跳转、编写、删除、导入、登记、审核或发布操作。这些操作统一从参数后台进入；项目配置跳转和只读定义历史仍可使用。

阅读页沿用 shell 的边距，高度随当前页签的内容自然伸展，由页面统一纵向滚动；参数身份区、共享页签与正文不再受视口高度卡片限制。省略页内应用页脚，保留助手所需留白。定义说明和示例与类型／约束并列，技术身份和历史保持次级展示。当前配置使用共享筛选控件与表格；对比使用独立的左右项目和实例选择器，下面并排展示代码差异。完整原值区域支持键盘访问。非当前页签保留可访问性关联 ID，不加载非当前内容。

对比先读取一页真实配置，必要时排除首个项目再查询一行以定位第二个项目。更多项目和实例按需加载，后续页失败会保留已显示的对比。

当前配置计数和实例来自规范当前实例查询，与旧使用量字段保持区分。项目／配置集范围先于文本筛选和分页生效。对比初始选中前两个不同的已配置项目各自第一个可用实例，包括后续页中的实例；左右分别选择确切 Binding。只有一个已配置项目时，右侧保持空白，直到用户选择。即使实例在当前页之外，双方也来自同一次当前读取快照。值固定修订的完整语义决定可比性；语义不同或不支持时展示来源原值，不计算数值差。阅读历史定义不改变当前配置的比较口径；选择失效时需要明确重新选择。

项目跳转先通过受保护读取确认确切 Binding，再加载其配置集并打开 DTS 或 JSON 详情。规范化的参数库返回路径保留阅读上下文，并复用未保存输入保护。值复制保留完整来源表示。链接不授予权限，项目写入沿用服务端检查。

## 端口和实现

API 模式的 shell 参数行通过 `ParameterCatalogRepository.listProtectedProjectBindings` 读取（`GET /api/v2/projects/:projectId/parameter-bindings`，不带候选修订过滤），因此仅有规范 Binding 的项目也能填充参数库与模块投影。`ParameterRepository` 继续加载项目与项目范围草稿；旧语义 v1 参数列表不再是 shell 数据源。可选历史归档只在对应页面读取，失败不会清空 shell 的项目、草稿、参数库或模块。

旧 `?parameter=` 链接通过历史 Catalog 适配器按 `project-parameter-binding` 类型精确查找；只有可操作且具有可读规范参数行的 `parameter-binding` 映射才跳转到该 Binding 所属项目的 `?binding=` 链接。归档、歧义、未知、越权或仅历史证据的结果显示历史提示，不按名称猜测。审阅归档的项目筛选使用保留的请求/提交轮次项目 ID 与显示快照；缺少精确元数据时明确标记为历史记录。

API 导入向导的匹配、模块选项与逐行核对仅使用项目规范 Binding；即使项目没有配置，也不合并或回退到 shell/旧参数行。mock 模式保留内存输入。

前端页面不要直接拼业务写入逻辑，而是调用 application ports：

- 参数管理：`ParameterRepository`
- 参数看板：`ParameterDashboardRepository`
- DTS 结构化产品面：`DtsStructuredRepository`（`resolveDtsStructuredRepository` → mock / `dtsStructuredClient`）
- 日志分析：`LogAnalysisRepository`
- 产品反馈：`ProductFeedbackRepository`
- 知识库：`KnowledgeRepository`
- 设备调试：`DebuggingGateway`
每个 port 通常有两类实现：

- `src/infrastructure/mock/*`：本地演示和单测。失败经 `mockApiError` 抛 `WiseEffApiError`，而不是裸 `Error`。
- `src/infrastructure/http/*`：API runtime，负责 `/api/v1` 请求和 DTO 映射。

P3 / P3.1 新表面（均走 `DtsStructuredRepository`，勿在新面板里直接 new HTTP client）：

- 配置工作台的 DTS 源码采用延迟加载的 CodeMirror 6，支持「预览 / 编辑」，两种模式共用文档、搜索、选区、折叠和撤销历史。右侧仅显示固定定义说明。整文件草稿按用户、组织、项目、配置和文件隔离，存于 IndexedDB，并用事务代数校验防止多标签页覆盖；旧属性草稿仍独立保留。保存固定精确源码及文件/配置基线，经 `ParameterFileRepository` 预览并提交 `source_revision` 审核。「待审核」不代表工作配置已更新，批准回执也不会清除之后继续输入的内容。大差异复用虚拟视口编辑器。左侧仍只显示已登记模块及其 DTS 实际父节点，定位范围随编辑映射，正式结构在批准后刷新。
- `submitStructuredEdits`：经 `POST /api/v1/projects/:projectId/dts-structured-edits/submit` 提交结构化编辑；CR 与 CST 回写载荷用 `rawText`（非 `normalizedValue`）保真。共享验收/CI 库为 post-cutover（语义身份）。`PROJ-CONFIG-EDIT-001` / `PARAM-DTS-EDIT-002` 在可丢弃 post-cutover 运行时上证明 live submit。
- `StructuredValueEditor` 根据 DTS AST 选择紧凑的有序字符串/数值/字节编辑、可搜索的有序引用、布尔属性存在性及完整混合原文。侧栏预览六项，展开窗口每页五十项，共用同一份本地草稿。普通字符串批量输入每行一项，保留空项、重复项和内容中的逗号，预览后选择替换或追加；DTS 原文模式保留语法。未完成数值和未确认批量文本以严格读取的 `StructuredEditorState` 持久保留，不能作为有效目标保存。语法校验消费全部字符并保持 64 位精度。Binding 固定定义修订的 `valueShape.schema` 为编辑器提供范围及项数约束，迟到元数据只重新校验、不覆盖输入。输入只更新底部计数，不自动展开任务；原值折叠展示，存储失败明确提示仅当前页面保留，保存回执仅清除仍匹配发送快照的草稿。生效值仍来自人工审核及 CST 回写。
- `DtsStructureBrowserPanel`：结构浏览、属性编辑、本地变更集聚合与「提交变更请求」；需 `parameter:edit`（`canEdit`），安全关键节点另需 `parameter:edit-critical`（`canEditCritical`）。
- 配置工作台统一检索：路径 / `@地址` / 标签 / compatible / 值检索，挂在规范路由 `/parameter-admin/projects/:projectId/configuration` 的源结构区（旧 `DtsSearchPanel` 页面式挂载已随 cutover 移除）。
- `ConfigSetBaselinePanel`：配置 / 基线 / 对比 / 发布 / 导出，同对话框「配置 / 基线」标签；对比变更集行映射真实参数并可走同一提交端口。
- `StructuredDiffView`：基线结构化差异与变更集行。

旧的 `ProjectParameterFilesPanel` / 冲突面板通过 `resolveParameterFileRepository(runtimeMode)` 注入 `ParameterFileRepository`（mock：`createMockParameterFileRepository`；API：`createParameterFileClient`），组件内禁止 `createParameterFileClient()`。mock 模式下可演示文件列表与冲突面板，不直连 `:8787`。

`AuditQuery` 是审计事件的只读端口（Activity 时间线等投影）；前端的审计写入走后端路由，不经前端端口。经 `resolveAuditQuery(runtimeMode)`（`src/application/parameters/auditQueryRuntime.ts`）解析：mock 返回空列表适配器（不打 HTTP）；API 包装 `createAuditClient`。项目配置工作台必须注入 `listAuditEvents`，页面模块内禁止 `createAuditClient()`。

完整 DTS 保存向具有当前文件管理和项目编辑权限的管理员提供「直接应用修改」，先预览差异并填写原因。该操作经 `ParameterFileRepository.applyCandidateSourceRevision` 确认精确应用的文本代次，保留之后的本地输入；失败或响应中断时保留原确认内容，重试同一操作。「提交审核」仍要求另一名合格审核人。来源历史明确标记 `administrator_direct` 及实际操作者，不展示虚构审核人；发布和设备操作继续独立授权。

配置工作台的领域动作以 Workbench session 形式落在 `src/application/project-configuration/`（见 `CONTEXT.md`）：`StructuredEditSession`（结构化草稿）、`CandidateVersionFlow`（候选版本）、`ReleaseBaselineSession`（发布就绪/基线）、`ConfigRevisionGateSession`（经拓扑接缝列出/选择配置修订并校验，把 `requiresConfirmation` 交给发布 ConfirmDialog）、`ConflictLocateFacade`（冲突加载与定位投影）、`ConfigSetOpsSession`（配置创建/增删成员/导出/手动同步）、`WorkbenchNavigationSession`（URL/选区与统一搜索）、`WorkbenchWorkspaceLoadSession`（配置/文件/成员/活跃源码/结构加载与重试）、`WorkbenchCanvasHistorySession`（历史/统一差异源码与工作画布快照；底层兼容旧 side-by-side 数据，界面统一使用统一差异）、`WorkbenchActivitySession`（活动时间线加载；事件定位仍经壳层 + Navigation）。对应 `use*` hook 仅为 `useSyncExternalStore` 适配；优先测会话命令接口。壳层（`ProjectConfigurationWorkbench`）保留 ConfirmDialog 所有权、跨会话桥接与展示适配器接线（`WorkbenchCommandBar`、`WorkbenchInspectorPanel`、`WorkbenchSourceTree`、`WorkbenchSourceCanvas`、`WorkbenchTaskDock`）；导航/加载/画布/活动生命周期状态机在上述 session（wave-3 / #258）。

`useWorkbenchSourceDrafts` 按工作台使用者与项目隔离源码编辑会话和编辑器缓存。工作台外层组件负责确定返回路径和显示确认对话框。切换文件、版本或使用者后，先前发起的退出操作不得再丢弃结构化草稿或执行跳转。本地恢复数据清除失败时保留对话框，允许重试。

`useWorkbenchStructuredDrafts` 通过共享的结构化编辑会话恢复文件草稿并管理任务勾选。v1 恢复记录用 `selectionEmpty: true` 表示已取消全部勾选，旧记录中没有标记的空数组仍按原约定恢复为全选。`useWorkbenchPropertyEditor` 只对发起校验时的草稿应用迟到结果，保持勾选状态。当前用户没有关键节点编辑权限时，任务面板和提交逻辑都应阻止保存包含关键节点的选中项。取消勾选关键项后可以单独保存普通项。

正式参数管理后台在侧栏只有一个入口「参数后台」（`/parameter-admin`）。组织治理与项目运营通过范围切换；`/parameter-admin` 会重定向到 `/parameter-admin/specs`（保留查询串）。组织配置对等入口为 `/parameter-admin/specs`（参数定义管理：定义库 + 内嵌匹配审核；有未决历史节点对应证据时嵌套 `/parameter-admin/specs/identity-mapping`）与 `/parameter-admin/modules`（模块管理）。旧路径 `/parameter-admin/spec-review`、`/parameter-admin/identity-mapping` 永久重定向到新位置并保留 query（ADR-0015）。`/parameter-admin/projects`（规范深链 `/parameter-admin/projects/:projectId/configuration`；旧 `files`/`config-sets`/`structure`/`conflicts` 兼容重定向）仍可深链访问，并保持同一侧栏项高亮。面板只依赖 `createParameterAdminApplication` 门面（底层 `ParameterTopologyRepository`、`ParameterModuleRegistryRepository` 与导入 actions，mock/api 同源），跨面板状态在 `ParameterAdminProvider`，不读全局 `PrototypeState`。筛选/排序/选中以 URL 查询参数为唯一真相源。批量导入为组织子路由的 TopBar 操作；规格审核走 cursor 分页；参数库客户端分页（50/页）并默认隐藏 `#…` 结构属性。项目域以配置工作台为规范入口（清单 CTA「配置工作台」）；旧四视图页面式面板已移除。操作 ID `PARAM-IDENTITY-MAP-ADMIN-001` 跟踪后台侧身份映射覆盖（浏览器验收改挂见 #198）。`pageUsesProjectScope` 不含管理后台路由（ADR-0001：组织域与项目运营各自自有选择器，不挂 TopBar 项目选择器）。

项目清单入口打开 `/parameter-admin/projects/:projectId/configuration`（文案「配置工作台」）。该路由是全屏、源码主导的工作台：配置/文件 query 选择 Working configuration；配置文件归属与 active source 在 mock/API 两种 runtime 中均经既有 `DtsStructuredRepository`、`ParameterFileRepository` 读取。源码定位导航（#229）在选中成员下嵌套结构节点树，经 `ProjectPrimaryDtsViewer` 滚动/高亮 CST span，提供按文件分组的统一搜索（省略 `by`=全维度）并可跨成员跳转，恢复 `configSet`/`file`/`node`/`property`/`sourceMode` 深链；树元数据与源码独立加载/重试。键盘辅助使用 Alt+F / Alt+N / Alt+G / Alt+1 / Alt+2（非输入时 `/`），不覆盖浏览器/系统快捷键。上下文检查（#230）区分节点/属性详情、版本（包含文件详情）、来源更新、发布与活动任务，并保留源码选择。「版本」任务列出不可变版本（来源标签、操作者显示名或「未记录」、时间）并经 `ParameterFileRepository` 下载；已注册来源的回滚需要人工审核，未绑定的旧文件保留 Admin 经 ConfirmDialog → `rollbackVersion` 恢复为当前的流程（插入 `origin=rollback`，不倒带）；画布模式 `working` / `history` / `unified-diff` / `candidate` 保持只读，退出后恢复先前工作配置目标与滚动（旧 `side-by-side` URL 统一解释为 `unified-diff`；`structured`/`raw` 仍为 Working 别名）。来源更新（#231）统一从「文件管理 → 更新文件」进入，只读用户通过「更新记录」查看，空配置也从文件管理首次上传；面板按当前文件提供「上传新文件」，未选中文件时提供「添加来源文件」，经 `ParameterFileRepository.createCandidate` 创建暂存候选且不改变活跃版本或配置文件，在来源更新画布中展示相对该更新已核对来源基线的统一差异，在检查器中展示影响证据（结构 diff、诊断、覆盖/映射、冲突、阻断），支持 blocked/stale 重算以及对 ready/blocked/failed/stale 的放弃，并保持工作配置/文件版本/候选/发布基线身份各自独立标注。候选激活（#232）增加影响确认对话框与 `ParameterFileRepository.activateCandidate`（expected-current-version CAS）；新文件激活需显式配置文件角色；过期基保留工作配置并要求重算；blocked/failed/abandoned/stale 不可激活；成功后刷新文件/成员/源码且不做整页重置。结构化编辑会话（#233）在属性检查器中打开 `StructuredValueEditor`（`canEdit` / `canEditCritical`），把会话草稿收入任务坞，经 `submitStructuredEdits` / `aggregateLocalStructuredEdits` 校验并提交所选子集，树与源码装订线共享属性身份，源码画布保持只读（整文件替换仍走候选路径）；可恢复会话草稿（#234）在本地持久化补丁与变更原因（从不存整份 DTS 源码），按用户/组织/项目/配置/文件/基线作用域：导航或刷新在基线匹配时还原，基线变更后草稿仍可检查/复制但阻断校验/提交直至重新确认，脏草稿离开经 ConfirmDialog，退出登录经 `clearSessionDraftsForLogout` 清空；缺少编辑能力时用产品语言锁定写入并保留只读上下文。文件与配置操作（#236）支持 Admin 创建配置（含校验与重名处理）、以用途与顺序增删配置文件并经 ConfirmDialog 确认影响范围、待分配项目文件在明确加入前保持在工作配置/发布就绪度之外、经 `ParameterFileRepository.syncFile` 手动同步并提供可关闭的操作反馈、从命令栏经 `DtsStructuredRepository.exportConfigSet` 导出选中配置；空配置给出聚焦的来源更新上传/加入路径且不自动激活；`canAdmin=false` 拒绝变更但保留只读上下文。冲突裁决（#235）从任务条打开源码定位的三方冲突坞：基值 / 文件或候选值 / 待处理界面草稿带出处与可读版本标签，两侧等权「使用文件值」「保留界面值」经 ConfirmDialog 确认并可写审计原因，队列在源码上下文中前进，合格批量裁决须先看影响预览，空队列保持坞折叠而不单独空页；开放冲突继续阻断候选激活。发布就绪（#237）经 `getReleaseReadiness` 把唯一服务端权威结果写入命令栏摘要与发布面板（有序阻断/警告、定位与 remediation）；创建/发布要求匹配的 `gateToken`，在阻断、不可用、过期或本机会话脏时失败关闭；前端不得用无关客户端计数重建发布权限。发布基线（#238）在检查器坞（`WorkbenchBaselineDock`）展示草稿/已发布/历史身份与钉住成员，可相对 Working 查看统一源码差异（退出恢复先前 Working 位置），发布需警告确认与影响 ConfirmDialog（旧 tip → historical，刷新 drift/就绪），恢复经 blast-radius 预览与原子回滚且不改当前已发布 tip。桌面宽度（769px 起）的详情区与任务区并列，不覆盖源码；可手动收起文件导航，为正文留出空间。默认工具栏为单行，在 1280px 下保持明确顺序。只有源码时不显示页签；存在冲突内容或主动打开冲突处理时，才显示源码与冲突切换。768px 及以下保留既有叠层行为。活动时间线（#239 / PCW-D11）在命令栏提供「活动」入口，打开基于 `listAuditEvents` 的项目范围审计投影检查器（参数治理相关 app）；事件以产品用语呈现操作者/动作/目标/结果/时间，可定位时恢复配置/文件/候选/节点/属性上下文，缺失目标仍可读。旧 `/files` `/config-sets` `/structure` `/conflicts` 深链在兼容期内重定向到等价工作台上下文；`/structure` 和 `?tab=structure` 显示源码，保留文件、节点和属性身份。中央结构页及标签已移除。`ProjectOperationsDialog` 与四视图页面式面板已移除（#240）。
只读工作台通过 `DtsStructuredRepository.listConfigSetFiles` 调用 `GET /api/v1/projects/:projectId/config-sets/:configSetId/files`，返回项目/组织范围内的成员角色、排序、格式与 active version 身份；页面不直接创建 HTTP client。

**项目 tab 视觉约定：** 深链视图共用 `.param-admin-panel` 外框与 `.param-admin-panel__section` 分组（配置/基线）；空队列用 `ParamAdminEmptyState`（`.param-admin-empty`）承载短状态、可选说明与下一步动作。作用域导航（`.parameter-admin-scope-nav`）视觉权重大于组织子导航（`.parameter-admin-subnav`），以表达包含关系：作用域用更大、实心主色选中 pill 并带轻阴影；子导航为更小的描边 pill，且每个对等项（含未选中）都有边框，避免被读成静态文案。项目列表页只保留权威标题「项目清单」；TopBar 副标题对应清单或深链视图名，不再重复「项目运营」。清单行展示治理信号（「冲突」开放数、「基线」已发布/无已发布），数据来自 `GET /api/v1/parameters/admin/projects`。参数文件页先文件列表、后结构化检索，检索文案指向「结构浏览」做树形编辑。

**项目运营是盖在清单上的深链弹窗（ADR-0001）：** `ProjectOperationsDialog` 在项目清单之上呈现四个视图，URL 仍为 `/parameter-admin/projects/:projectId/:view`。它接入共享的 `ModalDialog` 契约（portal、焦点陷阱、背景 `inert`、仅最顶层 Escape、遮罩关闭成对判定）。外壳是一个权威 `<h2>`（项目名）、共享视图导航（`.project-operations-nav`，`aria-current="page"`，支持左右/Home/End 移动焦点）、来自审计中心的最近事件投影（`recentAuditEvents` ← `listAuditEvents`，治理变更后刷新，不再使用本地 `PUSH_AUDIT_HINT`），以及可滚动的正文区。卡片固定高度（`min(88vh, 920px)`），只让正文滚动；≤768px 时变为全视口 sheet。四个面板统一使用 `<h3>`。访问过的视图保持挂载，因此筛选、选中节点与结构浏览的未提交草稿在视图间切换时不丢；关闭弹窗（或 Escape）且有未提交草稿时会先弹确认。未知项目 ID 在清单页渲染 not-found，不再把原始 ID 当弹窗标题。结构化检索命中会跳到结构浏览并选中该节点；若节点在别的文件，会明确说明。

**共享弹窗契约：** 弹窗统一使用 `ModalDialog`（`src/components/common/ModalDialog.tsx`），它 portal 到 `document.body`，并负责卡片上的 `role="dialog"` + `aria-modal`、自动生成的 `aria-labelledby` / `aria-describedby`、初始焦点、Tab 焦点陷阱、关闭后焦点归还触发元素、应用根节点 `inert`、只有最上层响应 Escape，以及 pointerdown/pointerup 成对判定的遮罩关闭（在卡片内按下、卡片外松开的文本选择不会关闭弹窗）。`ConfirmDialog` 在其之上承载不可撤销的治理操作（发布/回滚基线、把文件历史版本恢复为当前、移除配置文件、冲突裁决），支持门禁返回 `requiresConfirmation` 时的确认勾选，以及可选的裁决原因并写入审计提示。由于 portal 把卡片移出了 `.param-admin-shell`，参数后台弹窗样式同时按遮罩类名生效（`.param-admin-modal-backdrop .button`、`… .dialog-actions`），由 `ModalDialog.styles.test.ts` 守住这对选择器。层级只用 `:root` 里声明的一套刻度（`--z-xiaoze-fab: 1100`、`--z-xiaoze-popup: 1140`、`--z-modal-backdrop: 1150`、`--z-modal-backdrop-nested: 1160`、`--z-xiaoze-approval: 1250`、`--z-toast: 1350`），不要再加临时 z-index 数字。业务弹窗因此会盖住无模态的小泽窗口，小泽审批卡和 toast 仍在其上。小泽审批卡通过共享 `ModalDialog` 的 `.xiaoze-approval-backdrop` 建立统一审批层，卡片和遮罩共同位于业务弹窗上方。

**项目运营面板要点：** `DtsStructureBrowserPanel` 需要显式传入 `fileId` / `versionId` / `fileName`，都没有时显示指向真实下一步的空态，不再加载教学样例；权限受限时只用产品语言说明一次并锁定编辑器（不暴露权限 slug），安全关键节点的警示权重与写入风险匹配；`onDirtyChange` 上报未提交草稿供页面拦截导航，`focusRequest` 用于选中检索命中的节点。`ConfigSetBaselinePanel` 已随四视图面板在 #240 从产品面移除。规范发布表面是配置工作台检查器：经 `ParameterTopologyRepository.listConfigRevisions` 列出所选配置的真实修订、选择列表中的 id（不发明 `revision-teaching-1`），再对该 id 运行 `validateRevision`；软通过且 `requiresConfirmation` 时，发布基线 ConfirmDialog 须勾选确认。`ParameterFileConflictPanel` 两侧动作等权重，展示出现时间与来源文件版本，标题带开放冲突计数，裁决经确认框并可填原因。`ProjectParameterFilesPanel` 已随四视图面板移除（#240）。配置工作台文件检查器列出版本号、当前版本标记、来源标签（含「版本回滚」）、时间、操作者**显示名**（`createdByDisplayName`，缺省「未记录」）与逐版本下载；Admin 经 ConfirmDialog（「恢复为当前」）把历史版本恢复为当前，API 插入 `origin=rollback` 指针版本且不倒带历史。验收 `PARAM-FILE-ROLLBACK-001` 为 planned（playwright-cli 证据 `work/ui-checks/param-file-rollback/`；共享 Playwright 等 TD-079）。

**定义库治理（历史 Effective/Governance 外壳）：** 现行 `/parameter-admin/specs` 目的地是 `CatalogPage`（见下文规范 Parameter definitions）。下列遗留/模拟外壳说明仅作历史记录，不是第二条 Catalog 产品面；API 结构写入返回 `410 GONE`（`legacy-surface-retired`）并提供规范后继链接。`OrganizationSpecGovernancePanel` 承载 `ParameterSpecLibrary` 与内嵌 `SpecReviewQueue`。**新建定义**打开 `SpecCreateDialog`（归属主体来自 `GET /api/v2/parameter-modules` 中带 `attributionSubjectId` 的驱动组/节点类型；创建体覆盖必填 `propertyKey` + `reason`，以及可选 `displayName` / `description` / `documentation` / `valueShape` / `constraints` / `units` / `exampleValue` / `overridePlatform`；可选 compatible 以便创建后带 `overlay-property` 类型 `coverageClaim` 激活），调用 `POST /api/v2/parameter-specs`。**软废弃/恢复**经 `ParameterSpecDetailDialog` 原因门禁（`POST .../deprecate`、`POST .../restore`）；创建/激活/废弃/恢复/完成版本切换/身份纠错成功路径以固定位置短 toast（`logs-feedback-toast`）反馈。定义库**默认隐藏 `deprecated`**（生命周期筛选可显式包含）；审核绑定选用仅允许 `active` 与本组织可激活 `draft`。库表**参数定义**列仅显示 `property_key`；**所属模块**列优先显示实测归属树路径，否则显示归属主体 displayName（API 字段 `driverModule` 仅在线上保留为展示字段）并标「未实测」，或「未归类」。`driverModule` 不再作为定义身份或 `?driverModule=` 筛选键；筛选走 `attributionSubjectId` / 所属模块列。定义库没有业务分类列（`?category=` 不往返）。弹窗内把实测所属模块路径与声明的归属主体分成两行：所属模块只报绑定观测；声明主体带「声明」标记。「修正归属」在任意生命周期纠正声明主体，不改模块树；「修正属性键」仅零引用时可用，有引用时禁用并给出引用数原因。有引用改名走编辑器内单独的**属性键源改写**面板（预检 → 启动 → 暂存文件草稿 → 人在配置工作台合入现行源 → 完成切换），不启用行内改键。暂存后，每个文件候选用文件名作为可操作入口，SPA 深链到该项目配置工作台的现有候选审阅（`/parameter-admin/projects/:projectId/configuration?configSet=…&sourceMode=candidate&candidate=…&inspector=file`）。面板用产品中文展示候选实况（已暂存 / 已合入现行源 / 已放弃），不会自动激活或合入现行源。再预检全部为「源已是新键」后才可完成切换。三元组冲突（含默认库隐藏的已废弃阻挡方）用产品中文展示占用方定义 id 与生命周期。引用数只在弹窗头部出现一次，没有「使用与历史」分组。值形状是封闭 kind 下拉，打开时不补历史缺失键。约束是带即时校验的 JSON 对象编辑器；示例值接受 DTS 或 JSON。保存/激活原因在确认步标为必填。废弃定义即使接了保存回调也使用只读眉标。弹窗外壳走 `ModalDialog`，遮罩类 `.param-admin-modal-backdrop`（`--z-modal-backdrop`，高于小泽 FAB 与无模态小泽聊天浮窗）。保存/生命周期/版本切换/身份确认叠层再加 `--nested`（`--z-modal-backdrop-nested`）。编辑区是滚动区域，与动作条用 `--border` 分隔；版本切换面板间距用 class，不用内联样式。**驱动登记/模块治理**在驱动组行只读展示 `driverNature` 与 `instanceCardinality`（来自 `GET .../driver-registry`）。独立 `ParameterAdminAuditBanner` 已移除——各面板经 `ParameterAdminProvider` 推送紧凑审计提示（`PUSH_AUDIT_HINT`）；项目运营面板仍可内联展示最近一条。**节点对应**（`/parameter-admin/specs/identity-mapping`）现由 `IdentityMappingReview` 只读展示保留的历史任务证据。遗留 resolve/reopen 与规格审核 resolve 返回 `410 GONE`（`legacy-surface-retired`），链接到 `/parameter-admin/specs?review=open`。任务读取将精确适配的规范 `items` 与 `historicalItems` 分开；不等价的 open 或 dismissed 连续性选择带有 `needsCanonicalDecision: true`，绝不按名称自动决议。没有未决历史任务时入口重定向到规范审核队列；仍有未决任务时保留证据及审核队列链接。校验、ingest、就绪评估与治理流程不再生产遗留身份映射任务。

定义库 API 默认返回服务端生效投影：产品浏览调用 `listSpecs` 时不传 `view`，语义等同 `view=effective`，每个驱动/属性身份只渲染一个同时具备 active、规范主体和组织放置的胜出定义。治理面板显式传 `view=governance`，以查看 draft、deprecated、被遮蔽或未解决行。DTO 中的 `effectiveScope`、`overrideOfSpecId`、`declaredPlacement` 与 `observationState` 由服务端负责，UI 不得再按实测模块名或生命周期计数自行重建优先级。

**规范 Parameter definitions（`/parameter-admin/specs`，#668 / S9 / #809）：** 产品目的地只有一个 Parameter definitions 页面。没有第二条 catalog 路由，也没有 Effective definitions 或 Governance history 对等入口。`src/app/routes.tsx` 把既有 `CatalogPage` 与同页治理挂到 `/parameter-admin/specs`（不透明 Subject/Definition/`catalogReleaseId` 深链、详情、timeline、Review Queue、Registration/Placement 和 Proposal）。`/parameter-admin/projects` 与 `/parameter-admin/specs/identity-mapping` 仍由 `ParameterAdminNextPage` 负责。适配器经 `createAppRuntime` 选择：API 模式用 `createApiCatalogPorts` / `createApiParameterCatalogRepository`，mock 模式用同语义的 `createMockCatalogPorts`。领域状态为 `ready`、`unregistered`、`empty`（`no-registrations` / `no-definitions` / `no-review-work` / `no-filter-match`）、`loading`、`error`、`retired` 与 `conflict`。负向与响应式浏览器用例为 `PCAT-UI-01` 到 `PCAT-UI-15`：冲突保留输入并要求重确认（`PCAT-UI-10`）；遗留书签给出精确 mapped/410/409/404，不做 Archive 推断（`PCAT-UI-11`）；Agent 只读（`PCAT-UI-12`）；API 与显式 mock 适配器重放相同状态且 mock 无额外权限（`PCAT-UI-13`）；`1440x900`、`768x1024`、`390x844` 布局与诊断成立（`PCAT-UI-14`）。页面已挂载。PCAT-UI-01 到 PCAT-UI-15 是可执行的浏览器断言，不是 planned skip。 不要为了让这些用例变绿再发明第二个 catalog 产品面。

**恢复后的定义工作区（#847）：** 定义表占据主工作区，旁边是 240–320px 的组织模块导航。模块导航、可搜索的所属模块与生命周期列筛选、20/50/100 页大小选择、上一页/下一页与真实结果计数都在分页**之前**筛选完整结果集：服务端把模块子树解析为受信主体选择（`placementModuleId`），并支持显式多主体范围（`subjectIds`），在所有列表信封上返回 `totalCount`/`hasMore`。定义历史与带计数的待处理治理工作按需展开，不再默认占用工作区；通过不透明深链选中的定义仍能在刷新、后退与前进后恢复。恢复后的布局建立在正式 Catalog（`CatalogPage` + `CatalogOrganizationSurface`）之上；历史 `OrganizationSpecGovernancePanel` / `ParameterSpecLibrary` 界面在 `/parameter-admin/specs` 仍不可达，其直连 parameter-spec 写入方不会被重新启用。

已解决的节点对应历史会显示当前候选。歧义任务保存了上一节点/原选择连续性且还有另一候选时，同一候选选择器提供**受保护 re-resolve**；若相关节点已有下游草稿、提交或设备操作，服务端拒绝更正。对已应用映射，UI 不提供反向 undo 或 reopen（ADR-0033）。

语义身份 UI 在 `src/components/parameter-topology/`：参数库与审核队列、源树/生效树浏览、**节点启用状态**（拓扑树启用/禁用徽标与不可达标记、工作台参数行不生效提示、`DtsNodeEnablementDialog` 三态编辑并与 binding 草稿共享工作 tip）、类型化绑定编辑与正式提交、历史身份映射证据只读查看与规范审核队列交接（不提供遗留 resolve/reopen 控件）、配置修订列表/选择与失败关闭的配置 revision 校验（配置工作台检查器在发布基线表面恢复该门禁）。`DtsNodeEnablementDialog` 使用共享 `ModalDialog` 契约；校验进行中不提供 dismiss handler，Escape 和遮罩都不会中断待完成的草稿。`/parameter-admin/specs` 默认打开唯一生效目录；URL 驱动的「有效定义 / 治理历史」切换是进入 draft、deprecated、被遮蔽或不完整原始行的唯一 UI 路径，治理态显式写入 `catalogView=governance`，返回有效定义时清除。列表和详情使用同一视图，旧原始 id 不能绕过生效优先级。API 模式走 `/api/v2`；DTO 分字段暴露 `exampleValue` / `schemaDefault` / `policyTarget` / `effectiveValue`，无业务 `recommendedValue`。Cutover 后遗留扁平参数 ID 不做兼容投影。本地 `npm run dev` / `dev:all` 默认处于 **post-cutover** 语义种子，类型化 binding 草稿可直接提交审核。

API 模式 `/parameters` 保留成熟的 `ParametersPage`/`WorkbenchLayout` 层级，在 `ApiProjectTopologyWorkspace` 内嵌 `DtsParameterWorkbench`。协调器继续负责真实 API 加载；工作台以**业务模块优先导航**（默认模块 → 参数；**`groupByDevice` 器件实例层已在生产启用**——无需每实例注册表行即可浏览 `hl7603@77` 等实例；默认只展开到第 2 层；若仅有一个业务包装根如 Power 则提升其子节点为导览根，精确名为「未分类」的并列根保留）为主，**技术视图**在保留左侧模块导览的同时将右侧结果区切换为项目主 DTS 源码（可预览或编辑送审），并在**工具栏下方**保留本轮修改区、统一的**参数详情弹窗**（`DtsBindingDetailDialog`，查看与编辑共用入口）与 binding 提交面板；详情弹窗负责编辑和保存反馈；托盘汇总已保存修改，主表同行显示「草稿」徽章。托盘值变更同样用 `ParameterValueDiff`，条目旁展示所属模块名（不再显示设置/删除属性动作标签），且不展示技术身份。模块归属来自注册表（`GET /api/v2/parameter-modules`：v1 模块 + DTS 映射）；模块 CRUD 仍走 `/api/v1/parameter-modules`，DTS 驱动/compatible/实例映射走 `/api/v2/parameter-modules/mappings`。未映射绑定按驱动兜底分组。默认应用**可管参数面**过滤（`isParameterSurfaceRow`），结构性 DTS 属性（`#address-cells`、`compatible`、总线脚手架 locator）不出现在主列表；仅技术诊断时传 `includeNonSurface: true`。拓扑 locator 缺失时 fail-closed（排除）。DTS 根级 `board_id` 作为可管面行落在 `Board Identity` / `board`——ingest 与种子不会在「未分类」下物化名为 `/` 的产品模块。脚手架驱动（`amba` / `gic` / `gpio` / `spmi` 及其「未分类 · …」临时桶）也不进入默认可管账本，WiseEff 不将其作为业务参数处理。主表显示可读参数名、辅助技术键、所属模块、器件/定位、当前值、重要性和统一详情操作。重要性为主信号并可排序；健康 `valid` 绑定不渲染治理徽章（存储层 `matched`/`reviewed` 归一为 `valid`），仅在异常时显示「待处理」/`attention` 或「阻断」/`blocked`。`attention` 仅对应开放身份映射任务；provisional-surface 的 `schemaState=unreviewed`（纯 overlay / 无 `compatible` 时常见）**不**抬升为「待处理」——该积压归属 Admin 规格审核队列。`attention` 仍可标记与开放身份映射任务相关的 binding，但决议 UI 仅在 `/parameter-admin`；工作台通过发布阻断项提示，不再内嵌底部映射审核区。工具栏**不提供**独立的修订「校验」按钮（L2 仍仅作 Admin/导出辅助）。**项目主 DTS 写回：** 每个项目一份自洽主 DTS（seed 为 `{projectId}-board.dts`）；仅含单个 `base` 成员的 config revision 将参数编辑写回该文件文本（CST span 合并），产品路径不再依赖共享平台 base DTS。见 [`../design-docs/2026-07-21-project-primary-dts-contract-rfc.md`](../design-docs/2026-07-21-project-primary-dts-contract-rfc.md)。**工具链分层：** L0（解析 + occurrence 写回）在编辑**与合入/写回**热路径；L2（`dtc`/`dtschema`）仅在 Admin 校验/导出/发布辅助。工作台默认**不展示** `dtc` / `ranges_format` 编译诊断。已提交 seed 板级 DTS 为产品真相源；`npm run dtc:seed:compile` 为 CI/工具链佐证，不是日常参数维护正确性的前提。见 [`../design-docs/2026-07-21-dts-parameter-surface-boundary-rfc.md`](../design-docs/2026-07-21-dts-parameter-surface-boundary-rfc.md)。工具栏仅保留语义搜索（参数名、模块、compatible/驱动、地址、拓扑路径、源文件/节点路径与 raw 值）；左侧导航选中仍可缩小列表范围。表格勾选草稿驱动本轮修改区的**所见即所提**提交：草稿默认全部勾选，提交范围就是勾选集合（全部取消勾选则不可提交），提交按钮动态显示 `提交审核（N 项）`，与勾选 binding 同一工作版本而「搭车」提交的节点启用草稿会在条目上显式标注。托盘「移除」会删除服务端草稿（`DELETE /api/v2/projects/:projectId/parameter-value-drafts/:draftId`）并刷新草稿列表——被移除的草稿不会在刷新后复活，也不会被下次提交连带提交；删除失败在托盘内联报错。提交成功后清空已消费草稿、选择集与 preferred candidate revision，重新加载草稿与拓扑，并保留一条可关闭的成功提示（含「查看变更审阅」入口），已消费 draftId 不可能再次提交。支持语义 CSV 导出；API 模式仍禁止扁平 Excel 与 `recommendedValue`。

项目参数页打开当前修订唯一的主 DTS。项目编辑者可批量改值、补充属性、修改启停状态和增删驱动节点。源码草稿与文件管理入口隔离，须先处理已有列表草稿。`projectSourceEdit` 将候选绑定到作者、项目、主文件与修订。预览校验合成树和各驱动自身定义，提示未匹配属性并展示源码差异。仅其他具备文件管理权限的软件审核人可审批，禁止直接应用。共享来源只读。

### 项目参数统一详情

已配置的 DTS 行通过一个详情入口查看和编辑。`DtsBindingDetailDialog` 提供**配置 / 变更历史 / 跨项目对比 / 配置来源**四个标签，固定头尾并在内容区滚动。配置页并列呈现只读当前值、参数含义、单位和约束，以及当前项目目标值和必填修改原因。简单数值/字符串使用类型化控件，布尔属性明确表示存在；复杂 DTS 值保留原始语法和解析反馈。删除动作生成带原因的删除草稿。保存后保持窗口打开并提示**已保存，待提交**；正式提交审核仍在托盘完成。只读用户保留上下文并锁定编辑。

API 模式下，已启用的驱动实例也会列出尚无源码声明和参数关联的有效定义，当前值显示为**驱动默认值**。继承值（含零值）保留原有来源，明确删除的属性不再列出。首次配置需先处理已有草稿，再预览项目 overlay 或独立 DTS 的新增内容，选择软件审核人单独提交。审核通过后建立参数关联。参数调试只列出支持热重载且能确定编码的定义。预检会验证合入调试 overlay 前该属性确实不存在，重启设备可恢复驱动默认行为。

打开参数不创建草稿。真实修改存于工作台本地草稿袋，关闭再打开、切换标签、保存其他参数、后台刷新及 DTS/JSON 格式切换均保留输入。继续编辑依次恢复本地修改、含原因/action 的服务端草稿和生效值；回到基准后清除本地未保存标记。离开项目/页面沿用共享未保存保护，保存失败保留输入。该保证覆盖已挂载的工作台会话及服务端已保存草稿，不承诺浏览器硬刷新后恢复未保存输入。

提交托盘中已持久化到服务端的草稿在导航后仍会保留，不计为未保存输入。因此可以保留这些草稿，前往项目审核角色配置解除提交阻塞；真正的 DTS/JSON 本地编辑仍须经过既有离开确认。

范围摘要显示当前模块路径、结果数量、筛选条件及统一清除入口。同名参数通过器件/定位区分，没有匹配规则不再标作没有业务归属。托盘显示当前值到目标值的差异、原因及继续编辑/移除。源码区域标明文件、版本和只读状态，并支持定位所选参数。节点启用保持独立的节点级操作，显示影响范围并沿用既有审核归属。

`JsonBindingPanel` 共用单详情交互，提供**配置 / 变更历史 / 配置来源**三个标签，保留 JSON 语法校验、带原因的设置/删除、服务端草稿恢复、关闭后本地输入、固定保存反馈及只读/待审状态。异步 DTS/JSON 数据的到达顺序不得改变已显示面板的父节点/key，搜索、打开的详情和输入均须保留；格式标签尚未出现时，提前显示的面板也须有可访问名称。来源标签读取真实文件；跨项目对比目前属于 DTS 能力。

API 模式语义列表与 mock-only 的旧 `ParametersTable` 分离。推荐值漂移、recommended value 草稿初始化、扁平详情／导出、遗留身份和教学拓扑回退均禁止出现在 API 模式。类型化编辑必须填写原因并保留 API 返回的 draft／binding／spec／candidate 身份及 `set|delete` action。普通 topology 提交保留既有角色链和身份字段。Canonical 草稿使用仅软件角色的提交面板和 `/parameter-review` 队列：用户可选择合格软件审核员、撤回自己的提交，或凭当前项目审核角色处理其他人的请求。Pending 请求从可编辑托盘隐藏；撤回或驳回后恢复可编辑。

Canonical DTS 和 JSON 编辑器提供属性删除，要求填写原因且没有目标值。托盘和审核历史明确标注删除动作，刷新后仍保留 JSON 来源格式，并说明批准后才生效。批准写入真实源码并保留删除前的不可变历史；当前列表不显示已删除属性。聚焦 canonical 浏览器操作与原 topology／identity／compiler／publish 验收分别计算。TopBar 切换项目时，工作区清除上一项目的 preferred candidate revision、pending draft、候选人状态、发布消息和映射消息；新项目从自身 `current` 开始加载。草稿请求捕获所属项目，切换项目后的迟到响应被忽略。

**共享工作 tip（类型化草稿轮次）：**

- 同一用户×项目下的开放草稿轮次共享一个工作 tip。
- 后续每次类型化编辑必须以该 tip 作为 `baseRevisionId` 提交；服务端将兄弟草稿 rebase 到新 tip。
- 本轮修改区健康态文案为 **「本轮 N 项」**（N 为草稿数）。轮次内混用多个 revision tip 属于异常态，托盘会以中文给出可操作的修复指引。

- **审核归属：** 未知或歧义证据进入 `/parameter-admin/specs?review=open` 的规范审核队列。遗留规格审核 GET 仅可适配精确等价的未决项，其余任务保留为历史证据。遗留创建规格/resolve 动作不是可用的 API 工作流。
- **定义变更：** 使用 Definition Proposals 与 Catalog 发布流程。遗留规格激活及结构编辑已退役（`410 GONE`），不是处置规范审核项的前置步骤。
- **Dashboard hotspot：** 租户项目的热榜须展示全局厂商规格（API 聚合 `organization_id IS NULL` 的规格）。

Provenance、绑定详情与映射/审核队列必须来自 API 响应（`sourceChain`、occurrence span、任务载荷）。API 模式下后端为空或出错时**不得**回退到教学/mock 拓扑数据。校验/发布文案须与门禁结果一致（`validated` vs fail-closed 撤销）；不得把 `schema-failed` 当作成功路径。

### 绑定模块身份、历史与跨项目对比（阶段二）

阶段二把模块身份物化到 `project_parameter_bindings`，并移除“读时派生”的兜底（干净切换，无兼容层）：

- **物化 `module_id`（唯一真相源）。** 导入与种子按 **compatible → node-type → 未分类根** 解析模块。删除叶子模块后，绑定保留并将 `module_id` 清为 `null`（迁移 `0209`）；已有归属的浏览键继续保持唯一，解除归属的实例仍保留身份。工作台将这些保留参数醒目标为 `unset`。器件实例身份仅为 `logical_node_id`（ADR-0010）。
- **工作台以 `binding.moduleId` 为准。** `/api/v2/projects/:projectId/parameter-bindings` DTO 暴露 `moduleId: string`；`buildDtsWorkbenchRows` 直接读取 `binding.moduleId`，再从注册表（`GET /api/v2/parameter-modules`）取名称/重要性/排序。当 binding 已带 `moduleId` 时**不再**重新派生模块；`deriveModuleAssignment` 仅保留给重算工具与测试。
- **公开重算已退役。** `POST /api/v2/parameter-modules/recompute-bindings` 返回 `410 GONE`（`legacy-surface-retired`），包括 `dryRun` 请求；不再是管理员回填入口。项目候选/reload 重算仍由所属项目内部流程负责。
- **真实详情历史与跨项目对比。** `ApiProjectTopologyWorkspace` 为所选 binding 加载历史和对比端口。Canonical 历史沿精确来源/值修订及已记录历史事件读取，界面优先显示可读时间、值差异和修改原因；响应提供操作者时一并显示，缺失原因/操作者明确保留为未记录。修订/值 ID 及审计溯源归入技术详情。历史和对比组件嵌入统一详情标签。对比精确区分项目/配置/binding 实例，显示选定来源值和 raw 差异，可引用为当前目标；替换未保存输入先确认，引用值仍需保存并提交审核。加载、错误、重试和空态限定在所属标签内。
- **查看弹窗规格含义。** 定义编辑器会加载 `GET /api/v2/parameter-specs/:specId`，展示显示名、documentation/description、示意性 `exampleValue`（绝不作为推荐值）、单位、约束，以及可选的 `schemaDefault`。定义弹窗不再编辑 `policyTarget`（SE-D1 / TD-055）；GET 仍可能从 `parameter_policy_targets` 返回产品作用域行。

### 模块归属管理（`/parameter-admin/modules`，页签 **模块归属**）

`OrganizationModuleGovernancePanel` 组装 `ParameterModuleMappingPanel`。规范模式的树与 Subject 登记/放置面板从规范数据加载，不请求或等待遗留组织 overlay 或发现提示。可选的历史驱动登记读取独立加载，失败仅显示局部提示，不把规范树清空。保留的分类树仅用于导航，不代表 Catalog 主体身份：适配器标记 `navigationOnly: true`，清空 `sourceKey`/`attributionSubjectId` 并返回空 `mappings`。

- **放置辅助：** `src/domain/parameter-topology/modulePlacement.ts`（服务端镜像在 `server/modules/parameter-modules/`）。
- **历史绑定放置：** 阶段二的 `ensureAttributionModuleForBinding` / `resolveModuleForBinding` 辅助函数解释保留的遗留 `module_id` 来源，不授权公开映射写入，也不替代规范 Subject 登记与放置。
- **发现与登记：** 规范上下文隐藏遗留未登记驱动队列及归类/认领回调。未知证据交由规范审核队列处置；登记与放置使用各自规范入口。遗留模块映射、驱动登记写入与 compatible 驳回均返回 `410 GONE` 并提供规范后继链接。旧登记书签重定向到树。
- **当前识别与历史来源：** `ModuleEditDialog` 允许管理员在修改模块信息时，直接编辑当前组织的 compatible 规则、驱动性质、实例基数和节点类型名。compatible 每行一条，逗号属于完整标识的一部分；保存后替换该模块在当前组织内的规则。当前来源发现、来源匹配和绑定写入采用这些设置；单实例规则会拒绝已有或新增的项目实例冲突。已发布 Catalog 版本和历史证据保持原值。有界的 `GET /api/v2/parameter-modules/driver-registry` 继续只读展示历史来源。覆盖/定义变更使用 Definition Proposals 与 Catalog 发布；已退役的组织 overlay 仅保留历史，不参与运行时覆盖。
- **平台控制台清除：** 已删除 `/platform-console` 页面、导航入口及历史晋升查询的客户端、API 和 DTO。旧页面地址使用通用首页回退；`GET /api/v2/platform/driver-schema-promotion-history` 返回 404。数据库历史晋升记录保留，旧晋升/撤销接口继续按 410 合同拒绝。
- **模块动作：** 管理员可直接修改自动生成或手动登记的驱动组、节点类型的名称、描述、适用范围、重要性、排序和上级归属，也可删除含参数的叶子模块并保留 unset 参数。人工修改将模块标为人工维护；未调整的重要性继续继承，明确选择的重要性覆盖继承值。模块修改在审计事务中同步刷新归属版本。组织范围、父级类型、循环及系统根约束保留。主体创建和身份变更使用规范治理；不支持改变模块的身份类型。
- **树展示：** `ModuleAttributionTree` 保留 kind 徽标、规范子树定义/绑定计数、生效的重要性及只读历史 compatible/覆盖来源。组织 overlay 不参与规范覆盖与 ingest 合并。
- **定义库列：** `OrganizationSpecGovernancePanel` 与 `ParameterSpecLibrary` 从 `GET /api/v2/parameter-specs` 的 `attributionModules` 渲染 **归属模块**（binding 陈述的事实，无 `（预测）` 后缀）。已登记但未实测的驱动组显示 **未实测**；真正未归属的规格显示 **未归类**。
- **上传驱动摘要：** DTS 文件上传响应可带 `driverSummary`（`matchedRegistered` / `newUnregistered`），对照文件内 compatible 与已登记映射；`ProjectParameterFilesPanel` 上传成功后弹出 `DriverUploadSummaryDialog`。
- **重算归属：** 公开模块重算/回放已退役，不再是运维或 `dryRun` 回填工具。项目候选/reload 内部流程保留自身重算；种子辅助函数不会重新开放公开结构写入。

## 主要页面流

参数管理：

- `/parameters`：API 模式只保留真实源树/生效树、binding 详情、类型化草稿与 binding 提交面板；mock 模式才保留旧扁平参数表。提交面板通过 `GET /api/v1/projects/:projectId/parameter-workflow-assignees` 加载三类候选人；任一角色无 eligible candidate 时失败关闭，提交时服务端再次校验所选 ID。
- `/parameter-review`：查看待审请求、推进或拒绝流程。
- `/parameter-admin`：mock mode 下保留直接管理体验；API mode 下写入应走 import/review 流程。批量导入向导（`ParameterImportWizard`）对完整 `.dts` / `.dtsi` 通过 `ParameterRepository.parseDtsImport` → `POST /api/v1/parameter-import/parse-dts`（或 mock CST 派生）解析，**不再**对 `dts-full` 静默回退 `parseDtsFragment`；含 `/include/` 时展示可读错误。跳过行汇总为 `reviewMetadata` 挂到 create preview / apply。大于 2MB 的 DTS 提示「将使用服务端解析」。

### 项目参数初始化

管理员确认后直接创建项目，空项目默认在研。复制时在同一事务中校验来源并创建项目。项目清单只展示生命周期状态。迁移关闭待审请求并保留历史，不应用旧快照。

向导收集项目信息和来源项目，空项目跳过选参，最后确认创建。参数范围支持搜索可读名称、技术键、模块、值及精确来源实例，显示结果/已选数量并可统一清除筛选。API 名称来自来源 Binding 固定的有效 Definition 修订（`displayName`，缺失时显示属性键），技术键作为辅助信息。未知风险显示**未评估**，不视为低风险。类型明确的 DTS 布尔存在/空属性没有字面值也有效，未知空值仍显示需确认。参数详情在表格旁打开并获得焦点，关闭返回行按钮；提交前逐项核对所选参数的来源实例和复制值。处理中、错误、取消及未保存保护覆盖最终确认步骤。

- `ParameterInitializationRepository` 负责预览。创建时向管理接口提交可选的 `seed`。普通参数修改仍按编辑权限和审核角色执行。

## 多层级模块树

**共享弹层契约。** `ModalDialog`、`DialogContent` 和 `SheetContent` 自动提供弹层归属。其下的 `SelectControl` / 直接使用的 `SelectContent`、`RowActionMenu`，以及 portal 模式的 `ModuleTreeSelect` 自动使用已声明的模态层级，调用方无需配置弹层层级。树选择器需要避开祖先容器裁剪时保留 `portalMenu`。行内选择器按内容取宽；表单字段显式传入 `className="w-full"` 或使用已有字段宽度规则。标签、校验关联、空值和禁用语义保持不变。

两批调用方迁移现已完成（#1190／#1191），手动模态层级兼容接口已删除（#1192）。新增调用方直接使用共享弹窗与控件的祖先关系。弹层关闭后焦点回到触发器；Escape 先关闭弹层，再关闭所属弹窗。焦点约束、背景 inert、滚动锁和 pending 操作的关闭行为仍由既有弹窗原语负责。

若选值后因加载关联数据暂时禁用 `SelectControl`，共享控件在重新启用时恢复尚未移向其他元素的焦点；用户已转向其他输入框或弹窗时保留其焦点。调用方继续使用自己的 pending／禁用规则，无需增加延迟聚焦回调。

参数域与调试域各自维护独立的组织级模块树。共享选择器：`src/components/common/ModuleTreeSelect.tsx`（展开/折叠、搜索、路径标签、单选与多选）；共享树筛选由 `TreeFilterOptions` 和稳定 ID 选择工具提供，各业务域仍传入自己的注册表和范围。

- `/parameters`：模块筛选与分组使用 `moduleId` 子树包含；深链 `?module=<moduleId>`。
- `/parameter-admin/modules`：`ModuleAttributionTree` 提供导航及管理员直接修改、排序、移动和删除叶子模块的操作；规范面板负责 Subject 登记与身份。`ModuleEditDialog` 中的历史匹配证据保持只读。
- `/debugging-admin`：与参数后台同类的范围导航——**参数调试**（`/debugging-admin`）承载重载配置；**节点调试**（`/debugging-admin/nodes`）承载可调节点目录。`DebugModuleManagementDialog` 管理调试节点模块树；节点目录与编辑弹窗通过 `ModuleTreeSelect` 选模块。

API mode 从 `/api/v1/parameter-modules` 与 `/api/v1/debugging/admin/modules` 加载；mock mode 由 `src/config/power-management.json` 的 `parent`/`path` 经 `buildPowerManagementModuleTree()` 派生。

mock mode 保留 12 个兼容参数。API mode 使用已提交的 Aurora/Nebula/Atlas 主 DTS，每项目包含 120 个业务属性 occurrence、113 个不同的 board definition；加上 4 个当前范围兼容输入，对账计划为每项目 124 个绑定，当前运行时种子实际生成每项目 120 个 canonical 绑定。演示主 DTS 在文件内完整定义节点和标签引用；seed 完整性检查拒绝未定义引用，`npm run dtc:seed:compile` 直接编译真实源码，不添加合成辅助节点。`npm run dts:seed:generate` 从手工维护的 `aurora-board.dts` 派生项目版本，会覆盖项目特有编辑，因此有独立差异时应直接修改各项目文件。修改后运行 `npm run seed:reconcile`、`npm run seed:reconcile:check` 和种子编译检查。GPIO 与中断提供者属于演示结构，不代表已验证的设备固件。普通用户上传的不完整 overlay 仍保留诊断和临时编译辅助机制。
主导航的 `/parameter-changes` 根据 `scope=mine|review` 挂载既有个人提交或审阅页面。默认汇总当前组织内有权访问的全部项目。页面内的项目筛选使用 `project`，兼容 `projectId`，不改变其他页面的项目选择。有审阅权限时可切换视图，每条记录按所属项目判断操作权限；其他获准用户只看到个人提交。API 项目成员仍享有个人提交访问例外，但不会因此获得审阅权限。旧 `/parameter-review` 与 `/parameter-submissions` 路由继续可用。三个入口共用 `ReviewInbox`：待处理/已处理 `ViewSwitch`、紧凑变更类型筛选，以及待处理按提交时间升序排列的统一列表。软件配置、JSON 成员删除和仍可处理的旧流程合并展示；API 旧 binding 归档保持只读历史。详情先展示人员、状态和可读时间，依次展示变更摘要、完整冻结前后对比和影响范围；吸附操作区保留原有确认与证明门槛。ID、来源 pin、摘要和 ISO 时间归入默认折叠、可复制的溯源信息。`view`、`type` 与 `request` 或 `legacyRequest` 选中项保存在 URL（兼容 `memberRequest`），支持后退/前进。待处理空队列只显示一个空态及历史入口；筛选空态指明筛选条件并可清除。

没有选中详情时，列表使用完整工作区宽度；选中请求后才显示详情分栏。个人追踪使用**我的提交**、**审核中 / 已结束**状态标签、进度导向的空态/加载文案和可选的项目筛选，省略重复的项目/提交人列；审核队列保留审核者措辞，并采用共享的紧凑摘要/时间/状态布局。个人历史与审核操作权限仍分别授权。

API 模式的 `/parameter-submissions` 与 `/parameter-review` 复用 canonical 请求 owner 及 pending、approved、rejected、withdrawn 状态。个人追踪的 `mine=true` 由服务端绑定认证提交人 ID，审核可见性与固定来源差异读取保持项目和租户授权。面板展示固定来源、审核决定和应用结果，不生成旧提交轮次；撤回只使用现有 pending 请求 owner。

`?project=…&request=…` 在刷新后恢复 canonical 选择；无效或不可见 ID 明确提示不可用。选择只更新 URL，保留行按钮焦点；终态动作同步或清除所选 ID，项目切换后丢弃旧响应。保留的旧请求使用 `legacyRequest`（仍识别已知旧 `request` 链接）；API 模式下，旧个人归档信任服务端按本人、组织及项目范围过滤后的 `mine=true` 结果。旧归档 DTO 不包含提交人 ID，因此客户端不再重复按身份过滤，也不显示缺失的 ID；mock/旧流程本地数据仍可使用已有身份字段。旧记录只读，不进入 canonical 待办；旧批量审核仅属于 mock/旧流程。`e2e/acceptance/canonical-value-workflow.acceptance.spec.ts` 在隔离本地真实 API 中以 1440×900 验证 canonical-only 生命周期、本人/审核人追踪、权限拒绝、失效链接、键盘焦点、刷新和重启。

- `/parameter-home`：参数看板首页。UI 位于 `src/features/parameter-home/`，通过 `ParameterDashboardRepository` 读取 `/api/v1/parameters/dashboard/summary` 与 `/api/v1/parameters/dashboard/hotspots`。页面内 `AnalysisContextControls` 负责时间窗口与热榜维度切换；`dashboardState` 为 `summary` 与 `hotspots` 维护独立异步分区（`idle | loading | ready | empty | error`）。`derivePersonalWorkbench.ts` 基于 `WorkbenchSignals` 与角色生成待办与场景入口。

API 模式的参数指标读取 canonical Binding、值、草稿、请求和历史事件，不叠加旧 semantic 数量。活跃 Binding 必须具有 present 当前值及归属正确的固定来源；已替代 Binding、已删除值和仅表示身份的来源占位均不计入。“已绑定 Definition”是这些活跃 Binding 所引用 Definition 的去重数量，不是整个 Catalog 总数；`totalParameters` 仅保留为 Binding 数量的兼容别名。删除后历史事件保留，但不恢复活跃数量。

趋势和热榜窗口为过去 7、30 或 180 个完整 UTC 日，起点包含、今日 UTC 零点不包含。草稿和待审数独立反映当前状态：只有 pending canonical 请求进入审核待办。用户最新请求为 rejected 且草稿仍存在时，计为退回待办并从可编辑草稿数中排除；withdrawn 会让现存草稿回到可编辑草稿数；重新提交后清除退回待办，批准后草稿移除。热榜修改数要求已提交历史事件的前值不是身份占位值，因此排除首次物化，同时包含后续来源修订传播；该指标不等同于人员手动编辑数。canonical 风险分类尚不可用，显示“不可用”，不伪装为零或低风险；行为热度也不等于风险等级。项目和账号治理指标保留原义。汇总失败、字段不可用和查询成功的真零分别展示，各异步分区丢弃被新请求替代的响应。

展示视角可选择当前范围内实际持有的较低角色，不授予权限。全部项目聚合卡片进入单项目工作台或审核队列前，先明确选择项目。canonical 热点链接保留目标支持的项目上下文，不虚构旧 parameter/module 筛选，也不承诺目标页面尚不支持的 Binding 定位。

`e2e/acceptance/canonical-dashboard.acceptance.spec.ts` 在隔离的真实 API、PostgreSQL 和对象存储上，以 1440×900 验证 canonical-only 项目的创建草稿、提交、拒绝、批准、删除及项目跳转。既有首页路径验收仍位于 `e2e/acceptance/parameter-home.acceptance.spec.ts`（`PARAM-HOME-001`）。

日志分析：

点击技能名称进入 `/log-admin/skills/:skillId` 的 `NavigatorWorkbench`，返回 `/log-admin?tab=skills`。分区注册表启用「概览」「诊断流程」「样例与解析」「解码」「信号」「知识」「源码」「测试」「集成」「版本」，对应 `?section=overview|procedure|parsing|decoding|signals|knowledge|source|tests|integration|versions`。概览编辑描述；集成编辑随版本发布的模型与预算。固定草稿栏提供保存、确认丢弃和大尺寸发布摘要对话框。版本历史支持按分区并排比较，回滚须确认并发布为新版本。草稿冲突可确认后重新加载；复用应用导航保护事件和 `beforeunload` 保护未保存更改。只读用户无法编辑；mock 保留只读种子并说明编辑需要 API 模式。HTTP 端口通过 `/api/v1/log-skills` 读写工作区。

「解码」通过寄存器列表、固定位宽编辑器、高位到低位的位条、字段表、粘贴表格对话框及地址/消息 id 映射编辑器，修改 `spec.parsing.registers` 和 `registerMaps`。位条除可访问的颜色外，还标注名称、位范围和样例解码值。字段表支持枚举、比例、偏移、单位、有符号和说明。粘贴预览支持制表符、逗号、多个空格与竖线分列，跳过表头，解释被拒行并导入有效行。选择常驻 `SkillSamplePane` 中的行，经既有端点预览未保存解析规范；过期响应不能覆盖更新的编辑或选择。表单和 YAML 代码视图往返同一规范。`DecodedFields` 在引用行下以嵌套树显示寄存器子字段、枚举含义和单位；工具输出沿用既有字节上限。

「样例与解析」默认用表单编辑适用文件通配与角色、基础格式和抽取器。选择样例行打开 `ExtractorBuilder`，选取片段、命名并设置类型，检查命中数和覆盖率；「高级」可编辑生成的 RE2 模式。`FormatProfileForm` 编辑时间戳、级别、多行合并并实时预览，可选代码视图编辑同一 JSON 画像。解析 YAML 视图与表单等价，保留非法文本、行号错误和离开保护，并阻止保存／发布。预览经日志仓储端口向 `/api/v1/log-skills/:skillId/parse-preview` 提交未保存规则和样例，显示 schema 路径、行号／抽取规则／字段、计数、错误和未匹配行。达到 100 ms 执行预算、5000 个处理行或 500 个返回事件时，明确提示结果不完整。预览复用常驻样例面板的内容和文件名；替换／删除样例会清除旧结果。无样例时保留文本／文件名输入。大于 1 MiB 的样例仅发送限额内完整行并提示；过期响应不覆盖新编辑。发布／版本差异按 id 分组显示抽取器变更。报告和记录抽屉在证据锚点下显示嵌套解码字段，包括类型值、枚举含义和单位，契约见[解析参考](design-docs/log-parsing-v1.md)。

「解码」中的 `FrameEditor` 支持有序字段、字节序、switch／repeat／TLV 和固定校验和选项。响应式十六进制视图关联所选字段与字节范围，也可选中重复项；寄存器位条可选择嵌套解码位置。这些组件仍归日志技能功能所有。「信号」以句式表单编辑消息、抽取或解码字段、时间窗计数条件，并显示命中数和行跳转。「知识」链接已发布条目，或按知识权限创建并链接 Markdown 草稿。「源码」上传带版本标签的快照，显示索引和跳过文件状态，并通过粘贴的日志行定位源码输出语句；分析只能选择就绪快照。「诊断流程」提供 Markdown 编辑／预览。

「测试」内的「解析测试」「分析用例」页签保留状态（`?section=tests&tab=parse|cases`）。草稿保存运行确定性的解析测试；分析用例通过配置的分析器和质量评分，对比已保存草稿与上一发布版本。发布对话框显示当前结果和警告，不把测试失败设为发布门槛。「试运行」保存未保存更改，在抽屉中展示样例的进度、结果和轨迹，不创建正式记录或回调。「集成」提供可复制的技能标识、上传地址、JSON/Base64 或 multipart `curl` 示例、仅显示一次的集成凭据、带测试投递／历史的结果回调编辑器，以及受服务端上限约束的模型／预算字段。标识、回调和凭据变更独立于版本发布。「版本」将已发布版本或已保存草稿导出为技能包；列表工具栏导入技能包，导入知识仍为草稿。源码快照和工作区样例不包含在包中。

日志导航组仅含「智能分析」和「日志后台」。`/log-admin` 默认「概览」，旧 `/log-dashboard` 重定向到这里；`?tab=records|skills|quality` 深链接继续有效。「概览」与「记录」「质量」共享时间窗口，每个主要数字只展示一次。规则降级占比、通用分析占比、各技能分析量及有用率、失败原因及数量在适用时链接到筛选后的记录。已完成分析中规则降级占比达到一半时显示警示，无上一窗口基线时显示破折号。文件名缺失时回退到报告编号，来源显示可读名称，文件大小自适应使用 B/KB/MB。窗口内无日志时仅显示一个空态。「概览」使用共享概览布局，列表标签页保持共享管理列表布局。日志分析已在工作流发现面展示，侧栏入口仍受对应路由权限约束。

分析技能使用 `/log-admin?tab=skills`，旧 `?tab=domains` 别名仍打开技能，未知标签回退到「概览」。列表从 `/api/v1/log-skills` 展示「当前版本」（`v{n}`）和「近 7 天有用率」。旧编辑表单保留兼容域写入接口，配置修改立即发布新版本。上传默认自动推荐，无匹配时通用分析。有界的本地文件开头预览请求技能推荐，可展开匹配理由；迟到的推荐不覆盖手动选择，明确选择通用分析时发送 `skillSelection: "generic"`。未明确指定技能时，服务端重新路由。结论卡与记录抽屉展示所钉技能／版本徽标。mock 保留技能种子与版本徽标。rerun 客户端可指定 `revisionPolicy: current | pinned`，默认 current。

页头「新建技能」打开共享中尺寸 `ModalDialog`：必填名称、可选描述、四种服务端模板或「复制已有技能」来源选择，以及可选的不超过 2 MiB 的文本样例。空列表显示「还没有分析技能」，只有「新建第一个分析技能」一个下一步。提交经 `/api/v1/log-skills` 创建、上传样例后进入新工作区；同名等错误在对话框内显示。创建成功而上传失败时重试复用技能 id，避免重复创建。mock 模式禁用创建并显示原因。

`SkillSamplePane` 位于 `NavigatorWorkbench` 的 inspector 槽，放在带分区 key 的组件之外，切换分区保留滚动位置。「诊断流程」「源码」「版本」隐藏面板而不丢弃样例状态。面板显示文件名、字节数、行数和带行号的等宽文本，提供替换与需确认的删除动作。无样例时提供上传；截断时提示前 5000 行。加载、读取失败重试、写入失败与权限禁用状态均明确呈现。样例按组织隔离且不版本化，mock 显示只读样例。

帧字节区和样例行列表各占一个 Tab 停靠点。方向键移动焦点，回车或空格选中。样例每页最多显示 100 行，输入行号后按回车可定位，保留当前用于解码的选中行。点击信号命中会跳到对应页。替换成功后即清除旧样例预览，即使新内容读取失败也不会沿用旧数据。重试只读取已上传的样例。

版本页默认比较上一发布版和当前版。只有一个发布版与一份草稿时，默认比较该发布版与已保存的草稿。交换版本只改变比较方向。版本页和发布前摘要按标识列出帧、寄存器、寄存器映射的差异，并显示提取器顺序变化。点击分组链接会将焦点移到相应标题，保留当前工作区。

`/logs` 的任务页签为「报告」「文件」「信号」「分析轨迹」「元数据」「相关」。「文件」显示包内相对路径、大小、行数、角色和跳过原因；「信号」将通用和技能命中关联到原始行。证据打开感知文件的日志抽屉并显示解码字段；源码证据使用有界快照片段。「元数据」记录技能选择和运行来源。「分析轨迹」仅向 `logs:admin-domains` 展示，内容为有界的步骤摘要、工具／行引用和令牌计数。报告动作可将已完成且绑定技能的记录存为分析用例，并允许修改预期。

- `/logs`：上传日志、轮询任务、展示报告和证据。上传弹窗经兼容的 `logActions.listLogDomains()` 端口拉取活跃技能；自动推荐、手动指定和明确通用分析均不改变服务端权限检查；mock 保留技能种子和默认项。结论卡按 additive 的 `analysisSource` / `degradedReason` 渲染来源徽标：`rules-fallback` 显示醒目的琥珀色「降级分析 · 规则回退」徽标与原因说明；P2 提前收敛的 agent 结论（`analysisSource: "agent"` 且带 `degradedReason`）显示「降级分析 · 提前收敛」徽标与说明，绝不冒充完整分析；完整 `agent` 结果显示轻量「Agent 分析」徽标，绑定技能时显示技能标签；无来源的历史规则报告不渲染徽标。置信度**数字始终展示**（`/logs` 结论卡 `ConfidenceBar`、`/log-admin` 表格与 `LogRecordDrawer`）；文案由 `src/domain/logs/confidenceProvenance.ts` 的 `confidenceCaption` 按 `analysisSource` 映射：`agent` →「模型自估」（未校准的模型自估）、`rules-fallback` →「规则评分」（确定性规则引擎分数），无来源的历史报告保留原有文案（`/logs` 为「AI置信度」，`/log-admin` 为「置信度」）。管理表失败行仍显示 `-`。不隐藏数字，也不改成分档-only 展示；来源徽标与该文案相互独立。任务轮询改为自适应退避（1s×30 → 2s×45 → 5s，计划轮询总时长上限约 5 分钟，对齐 p95 ≤ 3min SLO 加余量），并保留按日志的 generation 守卫。「反馈分析质量」对话框在 API 模式下经 `submitFeedback`（`POST /api/v1/logs/:id/feedback`）真实落库：评级映射高→`helpful`、其余→`not_helpful`，问题描述作为 `note`；对话框带提交中/内联错误态，服务端接受后才关闭（mock 模式保留本地通知）。
- `/log-admin`：反馈、归档、重跑、治理操作；「分析技能」区（列表 + 新建/编辑表单 + 画像 JSON 校验 + 归档），前端按 `logs.admin-domains`（Admin）门控，后端路由强制真实 `logs:admin-domains` 权限。业务域列表走 `admin/DataTable`（排序 + `aria-sort`、空态、行操作、状态下 `ColumnFilter`）；`/logs` 的 rawlog 表是行查看器，不是列表外壳，不要迁到 DataTable。`LogRecordDrawer` 同样展示来源/降级徽标，表格与抽屉的置信度数字文案按 `analysisSource` 区分（见上）。P2 起每个活跃域行提供「知识条目」编辑器（`DomainKnowledgeLinksEditor`）：从知识仓储列出**已发布**条目（带标题筛选）供勾选关联；条目不再是已发布的失效关联被标注并在整组替换保存时移除。关联集合限定分析 agent 的 `read_domain_knowledge` 检索（为空时退化为组织内通用检索）。与其余域治理一样仅 API mode 可用。新增「已归档」视图（经 `refresh({ includeArchived: true })` 加载）并提供行内「恢复」，归档随时可逆；归档后的撤销窗口延长为 10 秒。
- P3 分析质量与标注入口：`/log-admin` 新增只读「分析质量」区（`FeedbackQualityInsightsSection`）——`GET /api/v1/logs/feedback-insights` 的 DataTable（按业务域 × 分析来源 × Prompt 版本聚合有帮助率），跟随页面共享时间窗口，抽屉反馈提交后自动刷新；无数据时诚实显示「暂无反馈」，mock mode 显示 API 模式提示。`LogRecordDrawer` 对已完成记录提供「导出评测案例草稿」：`buildEvalCaseDraft`（`src/domain/logs/evalCaseDraft.ts`）组装金标准集 `case.yaml` 草稿（realLog: true、**deIdentified: false**、rootCauseCategory TODO、预填证据行号/根因要点/建议动作）与 `log.txt`，纯前端双文件下载；弹层展示 README 脱敏清单并声明必须人工脱敏、把 `deIdentified` 改为 true 后才可进入 `eval-cases/logs`——刻意不做自动入库/自动提交。上传文本格式为 `.log` / `.txt` / `.csv` / `.json`（与 `supportedLogExtensions` 一致）；API 模式接受多个文本文件，或一个 `.gz`、`.zip`、`.tar`、`.tar.gz`、`.tgz` 压缩包，生成一条日志包记录；服务端负责解压、限制与格式错误。mock 不假装解压压缩包。
- 结果回调和模型设置：「集成」分区中的 `SkillWebhookEditor` 编辑仅 https 的 URL、只写签名密钥（已配置状态与末四位；留空保留）、启用开关，提供带审计的测试投递及逐次状态／HTTP 错误历史。保存走 `PUT /api/v1/log-domains/:domainId/webhook`；SSRF 拒绝显示内联错误。集成分区的模型覆盖、步骤／令牌预算随版本发布；留空使用平台默认值，预算受服务端上限约束。旧业务域表单保留兼容的模型字段。提供商端点和 API key 仍由服务端持有；列表显示模型和结果回调状态，编辑需要 API 模式。

产品反馈：
 
- 应用壳层持有共享的快捷反馈 `FeedbackDialog`；侧边栏和页面末尾的 `AppFooter` 都触发这一实例并保留当前页面来源。反馈中心另持有草稿编辑窗口，关闭编辑窗口后刷新记录。窗口提供双 Tab 体验（当前页面反馈提交/草稿箱，与「我的反馈」历史进度时间轴），通过 `ProductFeedbackRepository` 提交或暂存草稿。
- 提交反馈、编辑草稿、查看个人记录与详情统一在「问题反馈」窗口内完成，不额外设置「我的反馈」侧栏按钮或反馈中心跳转入口；`/feedback?id=…` 保留供记录链接与通知直达使用。
- 普通认证页面在主滚动容器内渲染语义化页脚；全高项目配置工作台不渲染。营销首页在原有丰富页脚内嵌非 landmark 变体，避免嵌套 footer。
- `src/config/appFooterConfig.ts` 在构建时解析公开的版权所有者、版本和可选联系方式；联系方式不是绝对 `https:` 或 `mailto:` 时失败关闭并隐藏。
- `/feedback-admin`：Admin-only 反馈处理页，展示 `/stats` 统计指标、支持按页面/描述/提交人（姓名与 `@username`）搜索，支持在 `FeedbackAdminDrawer` 中查看附件与时间轴，并按完整状态机 `open -> in_progress -> resolved -> closed`（支持重新打开与公开/内部进展备注）推进。
- mock mode 使用 `src/infrastructure/mock/mockProductFeedbackRepository.ts`；API mode 使用 `src/infrastructure/http/productFeedbackClient.ts`，对接 `/api/v1/product-feedback`、草稿接口、`/mine` 用户端路由、`/progress` 进展接口及附件内容路由。
- 反馈工作区以问题摘要为主要标识，使用紧凑状态筛选和明确的处理记录操作。认证用户可通过 `/feedback?id=…` 回访个人反馈，管理员可通过 `/feedback-admin?id=…` 直接打开并独立刷新详情。两端均继续读取服务端分页游标，个人搜索与状态筛选在服务端执行。
- 管理端详情使用完整页面，主栏展示问题与沟通记录，侧栏展示只读的处理安排和来源；返回列表时保留筛选与分页。回复、内部备注、处理安排按需编辑，公开与内部草稿分别保留。开始处理一键完成，解决、关闭、重新打开各使用一个独立操作窗口。用户端详情默认阅读，点击补充后才展开编辑区。两端优先展示最新四条记录，可在下方展开早期记录；刷新后状态与原操作不再匹配时，用户可明确切换操作并保留文字和附件。
- 草稿保留最初的问题页面，以最近保存快照判断未保存改动；提交前保存完整附件选择，包括移除全部附件的情况。截图选择、粘贴与拖入共用限制校验（最多五张、单张 5 MiB、合计 15 MiB），并支持放大、失败重试与对象 URL 清理。
- 移除附件时解除其授权引用；内容寻址存储中的共享文件需要经过引用检查的垃圾回收后才能物理删除。
- 管理端状态和备注统一写入进展记录。解决或关闭需要结论与公开说明，重新打开需要公开原因；历史备注保留只读。管理员可明确保存优先级和本组织有效管理员负责人。提交人通过 `POST /mine/:id/replies` 补充说明与证据，也可说明原因后重新打开已解决或已关闭反馈；服务端校验归属和组织边界。公开处理进展与状态变更通过现有通知发件箱提醒提交人，并链接到个人详情；内部备注不发送通知，也不返回用户端。

知识库：

- `/knowledge`（侧栏分组「知识库」）：条目列表用共享 `ColumnFilter` 做状态/标签列筛选;检索框只命中 `published` 条目,结果如实标注检索模式（语义 + 全文 vs 仅全文）;分栏编辑/预览的 Markdown 编辑器（`src/domain/knowledge/markdown.ts` 先转义再渲染）;文件条目上传后展示提取状态徽章;修订历史支持「恢复为新修订」。API 模式额外提供「问知识库(小泽)」入口,派发小泽打开 handoff——mock 模式无 Agent UI,入口隐藏。`?entryId=…` 深链直接打开条目详情，可选 `revisionId` 和正整数物理页码 `page` 由 `parseKnowledgeEntryQuery` 解析；所有调用方使用 `src/domain/knowledge/citations.ts` 的 `knowledgeEntryHref` 构建链接。PDF 引用展示「引用位置：第 N 页」和「打开第 N 页」；操作获取对应修订的文件，以带 `#page=N` 的指定 MIME 类型 blob URL 在新标签页打开。历史修订展示「引用的是历史修订」。无 PDF 页码的检索结果保留仅含条目 ID 的链接，不加载修订。单页、页码范围和已记录页码列表共用 `formatKnowledgePageLabel`。
- `/knowledge-admin`：Agent 草稿发布队列（Phase 3）——`list({ status: "draft", sourceType: "agent" })` 行含创建人、会话来源、来源深链（日志来源为 `/logs?logId=…`,重载来源为 `/dts-reload?runId=…`）与创建时间;逐行审阅（`/knowledge?entryId=…`）、发布、以及 `ConfirmDialog` 确认后的拒绝归档（`rejectAgentDraft`）;另有已归档条目恢复、manage 门控的彻底删除（带确认勾选的 `ConfirmDialog`）,以及检索索引健康区——诚实的检索模式横幅（pgvector/嵌入可用性）、逐条目索引状态与失败原因、单条重试与全量重建。条目详情对话框展示同样的来源链接。
- 沉淀为知识（Phase 3）:日志分析结果页（`src/features/log-analysis/LogsPage.tsx`）在分析完成且用户持有 `knowledge:edit` 时显示「沉淀为知识」;点击调用 `KnowledgeRepository.distillFromLog(logId)`,随后经 `/knowledge?entryId=…` 深链交接到草稿详情审阅并发布。mock 模式用 `src/domain/knowledge/distill.ts` 从原型日志记录构建同样的预填草稿（端口形状一致）;服务端预填只耦合已存储的分析记录 DTO。
- 参数调试保留已发布知识的引用和运行证据。运行结果和历史均不提供「沉淀为知识」「晋升为草稿」操作，对应接口仍可独立使用。
- 日志结果页相关知识:已完成的分析对持有 `knowledge:view` 的用户渲染「相关知识」区块（`src/features/log-analysis/RelatedKnowledgeSection.tsx`）。调用 `KnowledgeRepository.relatedToLog(logId)`（API 模式:`GET /api/v1/knowledge/related-to-log`;mock 模式:对已发布 fixtures 做字符 bigram 重叠打分——同样的仅已发布 + 相关度截断语义）,以 `/knowledge?entryId=…` 深链列出相关已发布条目,如实标注检索模式,并提供加载/错误态与诚实的「暂无相关知识」空态。
- 参数定义引用：条目编辑器通过受保护的 Catalog `listDefinitions` 分页检索，后续页带发布 pin；`parameter.view` 仅控制界面显示，服务端仍独立鉴权。添加/移除即时调用 `KnowledgeRepository.addDefinitionReference` / `removeDefinitionReference`，独立于正文保存并写审计。条目 chip 区分 canonical `definitionId` 与历史 `legacy-spec`；仅可见的 canonical 定义深链到 `/parameter-admin/specs?definitionId=…`，不可用定义和未映射旧引用明确标示且不伪造跳转。canonical 定义编辑器在具备 `knowledge:view` 时调用 `relatedToDefinition(definitionId)` 显示已发布知识；历史 Spec 详情继续使用独立的 `relatedToSpec` 读取。
- 建议关联：持有 `knowledge:edit` 的作者和知识管理员在引用编辑器中看到「建议关联」，按属性 key 分组，展示模块、提及次数、片段、PDF 页码及弃用状态。接受和忽略即时生效；「全部接受」调用 `batch({ action: "accept_suggestions", entryIds: [entry.id] })`，以一个条目事务原子接受。文件条目通过「关联参数定义」打开编辑器，无须保存 Markdown。列表「待处理建议」筛选及计数徽章使用服务端筛选的、当前用户可治理的未归档待处理建议；徽章可见性复用 `canGovernEntry`。批量栏「接受建议关联」返回逐条结果。`/knowledge-admin` 的「重新检测建议关联」仅限知识管理员，在后台仅检测本组织条目，保留既有决定，不重建分块或嵌入。Mock 模式预置建议并在内存中实现同样的决定和计数；待处理建议永不充当引用。
- 端口 `KnowledgeRepository`：mock 用 `src/infrastructure/mock/mockKnowledgeRepository.ts`；API 用 `src/infrastructure/http/knowledgeClient.ts` 对接 `/api/v1/knowledge/*`，包括 canonical 的 `related-to-definition` 和 `entries/:id/definition-references/:definitionId`。旧 `related-to-spec` 与 `parameter-references/:specId` 仅服务历史读取、删除及已存在键回放。过期正文保存仍映射为 `KnowledgeRevisionConflictError`，绝不静默覆盖。
- 能力接线:`App.tsx` 由 `/api/v1/me` 权限（API mode 的 `knowledge:view` / `knowledge:edit` / `knowledge:manage`）或角色检查（mock mode,`canView` 在 mock 下为成员默认）构造 `KnowledgeCapability`（`userId`、`canView`、`canEdit`、`canManage`）;UI 门控仅是 UX,后端路由才是安全边界。纯生命周期/可见性规则在 `src/domain/knowledge/rules.ts`。
- 小泽回答在助手 markdown 下渲染引用来源（`src/features/agent/XiaozeCitationSources.tsx`）：turn-reply 自定义事件与持久化线程消息携带 `citations`,知识引用深链到 `/knowledge?entryId=…`，PDF 分块增加 `revisionId` 和 `page`，在已记录修订的物理页打开。新日志报告同样将已记录 PDF 页码链接到对应修订；旧报告的来源记录保持原样。

设备调试：

- `/node-debugging`：所有节点操作（检测/会话、读、写、快照回滚）都经 `DebuggingGateway` 端口，由 `resolveDebuggingGateway(runtimeMode)`（`src/application/debugging/debuggingGatewayRuntime.ts`）按运行时模式选择适配器：API mode 走共享 `apiClient` 的 HTTP gateway（读写节点、生成快照和审计，当前主入口）；mock mode 通过 `src/infrastructure/mock/mockDebuggingGateway.ts` 以同一端口提供种子化设备故事（2026-08-13 恢复 ADR-0002：Mock Bridge + 多协议 Aurora 设备、设备侧漂移值、诚实读写回读、`confirm-high-risk-write` / `confirm-rollback` 同款令牌门禁），路由同时注入 `createMockDebuggingBridgeSeams()` 使 Bridge 面板无 HTTP 探测。普通写入分别展示 `writeOutcome` 与 `readbackOutcome`：回读成功直接展示实际观测值，不判断字符串相等；回读失败保留旧值并标记陈旧，提供携带 `relatedOperationId` 的只读重试。写命令已执行的行即使回读失败也从批量勾选中移除；WO 行因无法取得写前快照而显示不可用。页面原有的裸 `/api/hdc/*` 回退（`src/hdcClient.ts`）已删除。
- `/dts-reload`：参数调试（产品名；技术能力仍为 DTS overlay 重载，与已退役的「参数重载」无关）。壳层与 `/node-debugging` 共用 `NavigatorWorkbench`：共享 `LocalDeviceBridgePanel` 就绪条进入上下文槽、多目标时同款 `bridge-target-picker`（`targetRef`/`deviceId` 由 Bridge 检测与所选代理推导，不再单独放部署目标卡）、候选区 **左模块导航 + 右表**（`DtsReloadCandidateTable` 走 `admin/DataTable`：排序 + `aria-sort`、分页、键盘行；复用参数修改页的 `DtsTopologyNavigator` 与 `buildModuleTree`：模块注册表嵌套 + `groupByDevice` 器件层，可展开树状；选中节点按子树 binding 过滤表格；表头 **模块** 列另接共享 `ColumnFilter` 多选筛选；末列 **操作**：候选表、模块树和筛选项均来自项目有效定义声明支持 DTS 热重载且符合调试条件的绑定。每行显示当前目录中的参数名和属性键。缺少当前名称时回退到项目固定名称，仍无名称时只显示属性键。点击铅笔打开与项目参数共用的 `ParameterInspectorDialog` 弹窗。左侧展示项目固定的参数含义、基线和约束，右侧编辑调试值并预览差异。「技术信息」展示节点路径，有历史记录时可切换到「上次重载」。确认后加入本轮重载，无需填写修改原因）。右侧每次只显示一个页签。「参数目录」支持连续勾选，切换页签保留筛选与选择。确认编辑后进入「本轮变更」，对比库基线与调试值。预检、部署完成、打开运行链接或在「运行历史」中选择记录后进入「运行结果」。查看同项目的历史记录会保留本轮编辑。工具栏保留启动预检和关键参数确认要求。`node-debugging` 与 `dts-reload` 分别记忆模块导航折叠，不改变协议、项目或模块 URL 状态；标题依赖 shell（`appConfig`），页内不再重复 `h2`。Bridge 就绪 UI 与节点调试复用同一组件（`src/components/LocalDeviceBridgePanel.tsx`）。API mode 下列出项目候选参数、下发参数、预检 overlay、以 `confirm-dts-reload`（critical 敏感命中另需 `confirm-sensitive-reload`）部署，并展示重载快照与运行历史。调试后仅提示重启可恢复开机配置。有操作权限且连接到对应 HDC 目标时，点击「一键重启」立即发出指令。页面只提示指令发送状态，失败时不自动重试。补偿性恢复接口仍可独立使用。Mock mode 通过 `src/infrastructure/mock/mockDtsReloadRepository.ts` 以同一端口提供同一语义模型（2026-08-13 恢复 ADR-0002）：候选覆盖全部已支持值形态、可完整走通的运行生命周期（含重载快照证据）、分页运行历史、残留与恢复基线，并镜像同样的确认令牌闸门；端口用 `resolveDtsReloadRepository(runtimeMode)`（`src/application/dts-reload/dtsReloadRuntime.ts`）选择，路由在 mock 下注入稳定的 Bridge/目标/配对码座席，部署流程无需真机即可走通。配置 CRUD 在 `/debugging-admin`（参数调试范围）。客户端：`src/infrastructure/http/dtsReloadClient.ts`。编排状态机：**DtsReloadRunSession**（`src/application/dts-reload/dtsReloadRunSession.ts` + `useDtsReloadRunSession`，Workbench session 同款：snapshot + subscribe + 命令动词，逐方法窄 `Pick<DtsReloadRepository, …>` 依赖；候选加载、URL run 参数再水化、本轮编辑校验、启动、部署确认——`confirm-dts-reload` 只在显式确认命令中附加——恢复基线、部署目标与运行/历史/残留加载分页都在 session 内；优先对 session 命令接口做单元测试）。重叠的 protocol/bridge/target 类型与 helper 在 `src/application/bridge/bridgeTargetSession.ts`（#488）；reload 侧保留 `DtsReloadDeployProtocol` / bridge 摘要别名。实现：`src/features/dts-reload/DtsReloadPage.tsx` 已是 session hook 之上的渲染层，候选网格是 `DtsReloadCandidateTable`（`admin/DataTable`），展示辅助在同目录 `dtsReloadPresentation.tsx`，纯调试值预检在 `src/domain/dtsReload/debugValue.ts`（TD-069 拆分，计划 `2026-08-13-dts-reload-run-session.md`）。工作台交接（TD-064）：`/parameters` **带到参数调试** 生成 `/dts-reload?project=<id>&bindingIds=<id1,id2>`——优先草稿勾选，否则当前搜索/模块收窄结果，绝不整表倾倒。`/dts-reload` 按这些 id 过滤候选、显示横幅，且**不**自动填入本轮变更（基线值会使下发变成空操作）。`?runId=` / `?run=` 仍独立；写回 run id 的 `replaceState` 会保留 `project` 与 `bindingIds`。已支持重载值形态（TD-065）：u32/u8/u16 cell（含 `/bits/ 8`）、单字符串、字符串列表、GPIO 风格 `phandle-cells`、裸 phandle 列表（`<&gic>`）、布尔、空属性、mixed 字符串+cell，以及显式 `/delete-property/`。禁止从属性名猜编码。当前 `dtc`/`fdtoverlay` 把 plugin 里的 `/delete-property/` 编成空 fragment；预检拒绝该空操作，不把它当作已删除发出。
- `/debugging` 已下线（TD-032），两种运行模式均通过 RetiredNotice 引导至节点调试。迁移 `0037` 已删除 `parameter_reload_bindings`，遗留 HTTP 仍返回 `410`。旧参数界面仅作为 `src/test/retired-debugging` 中的测试夹具保留。生产构建拒绝夹具引用，包括间接按需依赖。现行参数调试入口是 `/dts-reload`。
- 节点目录导入预览支持键盘滚动字段差异。预览失败时用当前已解析文档重试，无效文件需重新选择。更换文件或关闭后忽略过时结果。导入成功后若列表加载失败，只重试读取。
- `/debugging-admin`：范围导航拆为参数调试（重载配置）与节点调试（`/debugging-admin/nodes`）。API mode 下节点范围通过 `src/infrastructure/http/debuggingAdminClient.ts` 管理调试 catalog，可查询、新增、更新、归档、恢复并维护 HDC/ADB bindings。mock mode 保留本地 `configDraft` 和 JSON 编辑路径，用于演示和组件测试。

### 本地 Device Bridge（Phase A）

`/node-debugging` 与 `/dts-reload` 共用 `LocalDeviceBridgePanel`（`src/components/LocalDeviceBridgePanel.tsx`），其中三步向导（**安装 Bridge → 连接本机 → 插入 USB 设备**）位于 `src/components/LocalDeviceBridgeWizard.tsx`。面板通过 `deviceBridgeClient` 读取 `/api/v1/device-bridges/releases`，经 `pickBridgeReleaseForHost()` 优先选择 `artifactKind: "installer"` 的安装包；配对码来自 `/api/v1/device-bridges/pairing-codes`；设备代理列表来自 `/api/v1/device-bridges/mine`。

主连接流程：点击 **连接本地设备** → 首次可选确认（`wiseeff.bridgeSchemeConfirm`）→ `launchBridgeConnect()` 打开 `wiseeff-bridge://connect?...` → `pollLocalBridgeHealth()` 最多 30 秒轮询 `http://127.0.0.1:18787/health` → `connected: true` 后自动 detect。工具函数在 `src/infrastructure/http/bridgeConnectLauncher.ts`。

本机 Bridge 的 `bridgeId` 不在当前用户 `/device-bridges/mine` 中，表示**其他账号的本机绑定**，不是令牌过期。向导要求当前账号用新签发的配对码重新绑定，等待新的 `bridgeId`，刷新 `/mine`，再自动 detect。最终成败必须根据最新 health 和最新当前用户代理列表判定，不能沿用连接开始前的 stale 标记去显示“配对已失效”。

本机 Bridge 的 `clientVersion` 低于发布清单 `recommendedVersion`（或像 0.1.0 那样不报告版本）时，面板会常驻升级提示。提示会进入与首次安装相同的步骤（优先图形安装包，便携压缩包为备选），而不是直接下载 zip。若最新版本只有 zip，清单仍保留上一版图形安装包。安装完成后，步骤 1 提供主按钮「我已安装，去连接本机」。

Phase B（Step ③ 工具）：health 含 `tools.adb` / `tools.hdc`；所选协议工具缺失时显示 `tools_missing` 与 **安装调试工具**（`bridgeToolInstallLauncher.ts`，`wiseeff-bridge://install-tools`，120 秒轮询）。detect 报错若指向 adb/hdc 缺失，提示安装工具而非「Bridge 未安装」。

`pair` / `start` / `connect` 命令行说明折叠在 **高级 · 命令行方式**；便携包下载在 **其他平台**。

浏览器 health 探测仅作 UI 引导；Bridge 设备执行仍由后端 session 与审计控制。Phase 2 的重命名/撤销与多 Bridge 目标选择行为不变。

### 调试管理后台 UI

页面壳在 `src/DebuggingAdminPage.tsx`；主区域为全宽**节点目录**表，模块树由 `DebugModuleManagementDialog` 管理，表头模块筛选使用共享 `ColumnFilter`。

- `DebugNodeLibraryTable` — `admin/DataTable` 外壳（排序 + `aria-sort`、分页、键盘行）；工具栏搜索、共享列模块筛选、协议筛选与每节点唯一编辑入口。禁用/删除保留在更多菜单并确认。导入/导出仍在标题区。
- `DebugNodeEditorDialog` — 一份草稿维护节点元数据、HDC/ADB 路径、访问模式、启用状态和备注。基本信息与协议保持可见；详细描述、精确项目 Binding 关联及写入提示折叠并展示摘要。关闭未保存内容需要确认，保存失败保留全部字段。

编辑器通过一次创建/更新请求提交。节点更新只发送变化的 `bindings` 与明确的 `archiveProtocols`，未提供的协议保持原值。协议归档确认后暂存至保存，可撤销，并保留原路径和备注。元数据、绑定修改、归档和审计在同一事务提交。未配置的空协议不提交；已有路径不可清空。既有单协议管理接口保持兼容，停用一个协议不影响另一个协议。

（API mode 的管理面只暴露逻辑节点目录；遗留参数 Admin HTTP/client 接口已退役，历史表与证据仍在服务端保留。Mock mode 继续从本地参数 fixture 派生精简节点目录用于 demo/组件测试。）

旧参数调试的定义弹窗、参数表、筛选深链、草稿和统计逻辑只在 `src/test/retired-debugging/` 中供历史回归使用。节点调试和参数热重载沿用各自的目录、权限、风险确认和操作历史。新功能从现行页面接入。

Xiaoze（小泽，唯一 Agent）：

- API mode（`VITE_WISEEFF_RUNTIME_MODE=api`）始终挂载 `XiaozeProvider`（CopilotKit V2 + `HttpAgent`），SSE 对接 `POST /api/v1/agent/xiaoze`；`XiaozePageContextRegistrar` 声明 `wiseeff.page` 上下文。
- mock mode 不挂载任何 Agent UI，前端也不发起 Agent HTTP 请求。
- 视口宽度不少于 `768px` 时，小泽悬浮球只可沿底部预留留白水平拖动；跨过移动阈值的拖动不会误触打开或关闭。独立位置只属于当前页面生命周期：正常松手，以及发生有效移动后由触控取消或 pointer capture 丢失结束的松手，都会保留最后坐标；展开或收起小泽及 SPA 路由切换后也保持不变，浏览器刷新后才恢复右下角默认位置。展开后拖动悬浮球时，弹窗会根据可用空间智能附着到球的上、下、左或右侧，因此两者持续可见，悬浮球也不会再被弹窗尺寸限制。中部品牌区仍支持指针拖动和方向键移动（默认 `8px`，Shift 加速到 `32px`）。页面保持可操作，点击外部和 SPA 路由切换都不会关闭；Home 或复位按钮恢复右下角默认布局，右下角手柄在固定弹窗左上角的前提下调整大小。弹窗矩形继续写入 `wiseeff.xiaoze.popup.layout.v2`，仅在手势提交时落盘。小于 `768px` 时保持全屏模态，停用悬浮球/弹窗拖动和缩放且不覆盖桌面布局。桌面 Escape 优先收起审批卡，焦点位于小泽时才关闭对话；普通页面焦点由页面处理自身的 Escape 行为。
- 入口与提示不得遮挡可见表格滚动区或吸附操作区；入口位于左侧时提示朝内翻转，关闭提示后导航及刷新均保持关闭。
- P0：`perception.*` 只读工具。
- P1：`XiaozeApprovalCard`（AG-UI 待审批记录）处理 mutating `action.submitParameterChange` 提案；低风险前端工具仅保留 `navigateTo`（`useFrontendTool`，不写库）——原 `prefillParameterValue` 因注册表无任何页面消费、会让小泽虚报「已预填」而被移除。审批卡已全中文化（批准 / 拒绝 / 目标值），payload 携带理由时渲染「变更理由」区块；拒绝提供可选理由输入（默认「在小泽对话中被拒绝」），随 interrupt resolve 的 `reason` 字段回传。`on_interrupt` emitter、审批卡与服务端 Zod schema 都编译依赖零依赖协议包中唯一的 `XiaozeInterruptPayload` shape。
- P2：后端 LangGraph 规划循环（intent → perceive → plan → act → observe）与 checkpoint resume；`VITE_XIAOZE_PROACTIVE_ENABLED=true`（且 API `XIAOZE_PROACTIVE_ENABLED=true`）时，`src/infrastructure/http/xiaozeSuggestionsClient.ts` 负责带认证的 `POST /api/v1/agent/xiaoze/suggest` 请求与响应合同解析；`useXiaozeSuggestions` 只消费类型化建议，并在失败时关闭为空 insight 列表。点击建议可预填打开小泽聊天。
- live LLM 使用 atomic `XIAOZE_LLM_API_BASE_URL`、`XIAOZE_LLM_MODEL`、`XIAOZE_LLM_API_KEY` 组三键（OpenAI-compatible）；验收可用 `XIAOZE_DETERMINISTIC=true`。

用户和身份：

- `/api/v1/me` 在 OIDC、HMAC smoke 和本地账号下返回同一类 `AuthContext`。
- 组织管理使用一个侧栏入口及上文列出的对等目的地：`/organization` 为概览，`/organization/settings` 维护资料（`GET`/`PATCH /api/v1/organization`），`/organization/members` 管理人员。页面 key 仍是 `user-permissions`。`/user-permissions` 永久重定向到 `/organization/members` 并保留查询串。人员页在 API mode 下通过 `/api/v1/users` 读写用户治理，并通过 `/api/v1/users/registration-role-requests` 处理待审批的 Committer 注册申请。“添加成员”按认证方式提供邀请或直接创建账号。本地部署的直接创建表单：表单使用姓名、用户名、可选职务、初始密码和初始角色，不再把邮箱作为账号标识。该账号会加入当前管理员所在组织并立即启用；密码只提交给后端创建凭据，前端用户状态不会保存明文密码。若目录响应不含当前调用者，状态只保留 `/api/v1/me` 返回的真实当前用户以稳定外壳身份，不会恢复演示用户。治理 action 提供 `resetUserPassword` 时，成员行可打开重置密码弹窗，提交 `POST /api/v1/users/:userId/password`，并提示该用户全部会话已退出。符合条件的非当前用户行还提供不可逆的“注销”：确认后调用 `DELETE /api/v1/users/:userId`，仅在收到 `204` 后移除列表行；后端拒绝时保留弹窗并显示错误。弹窗明确说明账号自有数据会清除，业务与审计历史保留且用户引用变为 `null`。
- 前端权限检查只是 UX，后端仍必须执行 authz、self-lockout 防护和 audit。

组织范围导航使用“组织信息”和“成员与权限”。组织信息使用有宽度上限的表单、字段内校验、保存成功反馈和共享未保存导航保护。成员表只展示角色、项目职责摘要；“查看”打开成员资料、组织角色及该成员的项目职责配置。主角色取组织级绑定中最高角色，筛选匹配任一已授予的组织角色，项目绑定不会变成组织授权。搜索、角色与状态筛选、排序、分页和申请工作区通过 URL 恢复。创建账号期间阻止重复提交和关闭，取消会清空草稿。注册申请提供加载、重试、待处理和历史状态；`GET /api/v1/users/registration-role-requests?status=decided` 返回已通过或拒绝记录，默认仍只返回待处理申请。申请显示组织名称及时间，决定前需确认，批准后刷新成员名录及启用状态。资料编辑调用 `PATCH /api/v1/users/:userId`，允许清空选填职务。服务端鉴权、组织边界、审计和自保护规则保持权威。

## 快捷键与地标

应用壳和 `/parameter-review` 遵循 macOS 感知的快捷键约定（TD-097 切片；其它页保持既有辅助键）：

- 平台主键在 Apple 上是 ⌘，其它系统是 Ctrl（`src/app/keyboardShortcuts.ts` 的 `formatPrimaryShortcut` / `isPrimaryModifier`）。
- 新的产品快捷键不要绑定 ⌘/Ctrl+字母，那些留给浏览器和系统。页面辅助使用 Alt+字母，或在非输入时使用无修饰键（与配置工作台 Alt+F/N/G/1/2 同一原则）。
- 应用壳提供「跳到主内容」skip-link（指向 `#main-content`）、带标签的 `header` banner、带标签的 `nav`，以及 `main` 地标。`/parameter-review` 的 main 名称来自 TopBar 页标题。
- `/parameter-review` 补齐队列/详情的 landmark 与 heading，队列行可用键盘激活，J/K 或方向键移动选中行（Enter 打开提交详情）。状态筛选与徽章使用同一套中文标签（`硬件MDE检视`），不再露出 `Committer`/`User`。

## UI 设计系统与质量门禁

所有产品界面遵循 [UI 设计系统](design-docs/ui-design-system.md) 的可执行视觉标准:设计令牌是视觉取值的唯一来源、单一 accent、强制交互状态、共享原语(`.button` 基础层 + `ui/button`、所有弹窗走 `ModalDialog`/`ConfirmDialog`、唯一 toast 管线 `src/components/common/toast` 的 `useToast()`、标准列表外壳 `admin/DataTable`、`ColumnFilter`、加载/空/错误与认证启动走 `SectionState` + `AppShellSkeleton`)、令牌化动效与中文优先的产品语言。所有前端可见变更在宣称完成前必须通过 [UI 质量检查清单](developer/ui-quality-checklist.md) 的完成门禁。把存量界面收敛到该标准的迁移纲领已归档于 `docs/zh-CN/exec-plans/completed/2026-08-12-frontend-aesthetics-uplift.md`;剩余字面量/表格/文案存量由技术债追踪器的 TD-111–TD-115 清偿。

## 按钮和操作样式

按钮必须看起来就是按钮。不要依赖裸 `.button` class、浏览器默认 `<button>` 样式，或把会写入状态、提交表单、关闭弹窗、推进流程、打开菜单的操作做成纯文字。优先复用已有 Button 组件或本地已有变体；如果某个区域需要局部按钮变体，必须在该作用域内补齐完整视觉契约：

- 布局：使用居中对齐的 `inline-flex`，并设置稳定的 `min-height`，以及稳定的 `min-width` 或 icon-only 方形尺寸。
- 表面：显式定义 `background`、`border`、`border-radius`、文字颜色、禁用态透明度和 cursor。
- 层级：区分 primary、secondary/subtle、destructive、ghost 等层级，不能让两个关键操作看起来只是两段等权重文字。
- 交互：提供 hover 和 focus-visible 状态；在浅色页面和带遮罩的弹窗上，焦点环都必须可见。
- 响应式：桌面、平板、手机下按钮不能退化成裸文字，不能互相重叠，不能溢出容器，也不能因为文字或状态变化导致布局跳动。

弹窗底部、表格行操作、顶部栏操作、卡片操作和 toast 操作是高频回归点。修改这些区域时，单测应加入目标按钮变体或 class 的 DOM 断言；浏览器验收应截取对应状态，并明确检查主/次按钮有可见表面样式、尺寸稳定且页面无水平溢出。低强调的内联跳转或辅助操作可以使用文本式样式，但应使用 link/text-action class，不要伪装成普通按钮。

## 表格列多选筛选 UX

支持选 0 / 1 / 多个分类值的列表头筛选，必须使用共享的 `ColumnFilter`（安静的漏斗触发器 + 勾选菜单），不要用常驻 `<select>` 或用排序箭头冒充筛选。层级模块列使用 `ColumnFilter` 树模式，底层复用数据无关的 `src/domain/tree-filter/treeFilter.ts` 与 `src/components/common/TreeFilterOptions.tsx`；`ModuleTreeSelect` 也复用同一套树构造和选择语义。规格：[表格列多选筛选 UX](design-docs/ux-table-column-filter.md)。规范实现：`src/components/ColumnFilter.tsx`。参考接入：`ParametersTable`、工作台 `DtsParameterWorkbenchTable` 的「所属模块」、参数后台 `ParameterSpecLibrary` / `ProjectAdminTable`，以及 `/log-admin` 业务域列表的「状态」列。

### 共享选择控件

`SelectControl` 在选项达到 20 项时启用搜索弹层，短列表保留键入定位。`SearchableSelectControl` 始终在触发器外显示搜索框。长列表和项目选择器在全部授权选项中搜索，每页最多渲染 100 条匹配结果，支持 Page Up 和 Page Down。隐藏选项保留已选标签。搜索框回车不会选中禁用项或独立的范围操作。输入法组字期间由输入法处理 Esc。

`MultiSelectDropdown` 普通列表每页显示 50 项。仅成员和团队选择可显式启用 `allowBulk`。全选与清除作用于所有匹配页，保留未匹配项的选择。角色及分组的预设项目逐项勾选。移除失效团队后，全选不可再将其加入。

在 `RowActionMenu` 中显式声明危险操作，由一处负责确认。预览证据变化时向 `ConfirmDialog` 传入新的 `acknowledgementKey`，尤其是风险提示使用富文本时。让 `SectionError.onRetry` 返回异步请求，即可在等待期间防止重复重试并保留键盘焦点。

项目单选使用 `ProjectSelectControl`，项目集合使用 `ProjectTree` 或 `DataTable.groupRows` 配合 `groupProjects`。先按权限筛选项目，当前组织的项目目录只提供展示信息。平台行用于展开和收起，选择项目才会改变项目 ID。平台名称取自每个配置集的最新有效 DTS 修订。同平台的各版本共用一个分组，跨平台项目只在组合分组中出现一次。`platformNames` 为空数组表示未绑定平台，字段缺失表示平台信息不可用。排行榜和按时间排序的记录保留原顺序，同时显示平台和项目。

单选使用 `SelectControl`，列表头多值筛选使用 `ColumnFilter`，模块树选择使用 `ModuleTreeSelect`。`npm run ui:check` 会拒绝 `src/**/*.tsx` 中的原生 JSX `<select>`，给出 `native-select` 诊断、源码位置和共享控件指引。检查使用 TypeScript 语法树，能够区分真实元素与注释、字符串、JSX 属性及组件名；仍然允许原生按钮。

零基线必须保持为零。必要的原生平台例外需要证明共享控件无法满足的约束，在检查器的 `nativeSelectExceptions` 中增加一个带审查理由的精确路径，并提供有针对性的回归验证；不支持目录、通配符或行内绕过。目前唯一例外是 `src/test/compactControls.test.tsx` 中验证旧原生控件兼容性的夹具，其他规则仍然适用。此规则复用已有静态任务与 scripts 测试；层级、焦点、鼠标交互和布局继续由现有浏览器检查负责。

管理端**列表**表格使用 `src/components/admin/DataTable`（排序 + `aria-sort`、分页、键盘行、空态、可选 `ColumnFilter`）。列宽超出卡片时，内层 `.data-table-scroll` 保持 `overflow-x: auto`（指针拖动 + 触控板/触摸滑动）；表头 `ColumnFilter` 菜单是 `position: fixed`，不得再把滚动层改成 `overflow-visible`。其他会溢出的表滚动层复用同一套 `HorizontalDragScroll` / `useHorizontalDragScroll`（`ParametersTable`、审阅 `Table`、参数后台库表、调试表、初始化/导入预览）；列表需要常显横向滚动条时，也由这个公共接缝按需提供。页面外壳仍不得造成整页横向滚动。已接入：`/organization/members` 成员表、`/log-admin` 业务域列表、`/log-admin` 分析质量、`/debugging-admin/nodes` 节点目录、`/dts-reload` 候选网格，以及 `/parameter-admin/projects` 管理端项目清单。项目清单在 390px 使用卡片，在 768px 使用 1080px 宽表格加 16px 常显横向滚动条，在 1440px 完整显示且页面不横向溢出。`/logs` 的 `rawlog-table` 是行查看器，不是列表外壳。TD-112 在管理端列表边界闭环：规范项目配置工作台本身没有表格；日常工作的 `DtsParameterWorkbenchTable` 与仅 mock 使用的旧 `ParametersTable` 产品语义不同，不属于这条列表合同。

管理列表迁移使用 `src/components/layout/` 中的 `AdminListPage`，提供页头操作、紧凑筛选、DataTable 与可选详情弹窗槽。项目试点将筛选、排序、分页保存在 URL，通过 RowActionMenu 提供配置、审核角色、编辑和确认删除。布局由模板令牌负责，页面删除局部表格 CSS。参见[管理列表模板契约](design-docs/ui-design-system.md#管理列表页面)。

## 共享模块导航

`/parameters` 的 DTS/JSON 界面及 Catalog 参数定义页面（`/parameter-admin`、`/parameter-admin/specs` 及其参数定义别名、`/parameters/definitions`）遵循共享[导航工作台契约](design-docs/ui-design-system.md#导航工作台)。模板负责槽顺序、有上限的面板宽度、折叠偏好与滚动容器；模块树原语继续负责标签锚点和选择。其他路由在各自迁移前保留现有的内容自适应导航。

`NavigatorWorkbench` 默认支持拖动调整导航宽度，覆盖模块树、项目配置、日志记录和技能分区。宽度按页面保存，范围为 240–520 px，上限同时受视口宽度的 42% 和可用空间限制。计算上限时为任务区预留 320 px，扣除列间距及并排检查器的实际宽度。三栏空间不足时，检查器移至任务区下方。隐藏或浮层检查器不占列。窗口缩小或打开检查器不会覆盖已保存的宽度。左右方向键每次调整 8 px（按住 Shift 为 32 px），End 调至上限，Home 或双击恢复 288 px。折叠后或在 820 px 及以下的单栏布局中隐藏分隔条。模块治理直接显示删除按钮：管理员可删除含参数的叶子模块；有子模块的模块及系统未分类根仍受保护。参数、规范主体登记与历史记录保留，仅清空模块归属；参数表和 Catalog 导航醒目标示 `unset`。

填充 `NavigatorWorkbench` 槽，不添加页面局部网格、面板宽度或第二层带留白的外壳。`/parameter-admin/modules` 的模块治理现已使用模板：现有分类控件位于导航区，规范归属、发现和历史注册表通过 URL 内容标签切换。旧队列和注册表路由将当前历史记录替换为对应标签 URL。契约除几何外还定义地标、键盘顺序和状态位置。日志将历史记录放在导航区，报告、元数据与相关内容标签共用任务区；上传操作位于工具栏主动作槽。节点调试与 DTS 重载现已使用模板：Bridge 就绪条进入上下文槽，模块树进入导航槽，参数表及操作／运行历史进入任务槽。项目配置同样使用 `NavigatorWorkbench`：左侧导航文件，任务区提供「源码／冲突」标签。

项目配置工作台以「配置版本」管理整套配置的版本快照与正式版本。宽弹窗采用左侧版本列表、右侧所选快照详情，集中查看固定的文件版本、对比工作配置和受门禁保护的恢复操作。「保存版本快照」记录当前整套文件及版本组合；「设为正式版本」只在平台内定版，不向设备下发。快照状态区分「未定版」「正式版本」「历史版本」，原「已同步」改为「与正式版本一致」。「配置」菜单集中提供配置选择、新建、文件管理和导出；内置 `default` 显示为「默认配置」，已保存名称、ID 和 `ConfigSet` 接口模型不变。切换配置保持当前详情面板状态，新建后打开配置文件管理。「更多」提供旧文件的手动同步和项目活动，独立的「冲突处理」菜单入口已删除；已登记来源的文件不再提供独立一致性校验入口，来源更新与审核中的服务端校验继续保留；版本历史与单文件下载统一从「文件管理」中各文件的菜单进入。文件详情并入版本历史，空的可选字段不展示。点击版本记录查看源码；文件版本与配置快照只提供相对当前工作配置的统一差异，不再单独对比已发布基线。下载和回滚在各版本菜单中操作。中央「结构」页及标签已删除；旧 `?tab=structure` 链接显示源码，保留文件、节点和属性身份。左侧配置导航树和右侧参数编辑器继续保留。顶部「更新来源」入口已删除，统一从「文件管理 → 更新文件」进入，上传、记录、差异和审核仍在同一面板内完成；只读用户通过「更新记录」查看，空配置从文件管理首次上传。差异使用服务端核对证据；缺少证据时只预览更新源码，不推测基线。当前文件的更新优先，已完成与已放弃记录折叠。只读用户可查看记录，不显示上传或变更操作。单目标与批量审核均内嵌填写修改原因并指定软件审核人。其他目标阻止整批提交时，仍可单项裁决有有效证明的来源冲突，再返回整批更新；两份表单分别保留填写与选择，关闭重开保留当前模式。上传仅创建暂存候选，经既有确认或审核后才改变工作配置；旧候选深链恢复原记录，不重复创建。同步冲突标签仅在存在冲突、加载失败或访问兼容旧链接时显示；来源冲突在「来源更新」中处理。保存版本快照与高级配置修订校验集中在「配置版本」；仅一项修订时静态显示，多项修订时才提供选择器。每个项目文件最多归属一个配置，配置记录文件用途与顺序，版本快照冻结文件版本。「文件管理」使用宽弹窗，逐行提供打开文件、更新文件、版本与下载，以及符合条件的 JSON 受审移除。受审核保护的配置不能添加或移除 DTS 文件；旧文件配置可添加待分配项目文件。从配置移除文件不会删除源文件。导出生成一个包含清单和原始源码的 ZIP，归档生成且下载启动后才显示成功。技术证据统一采用单层展开和一次完整复制。操作结果可关闭，关闭不会丢弃本地修改。本地修改在输入和保存时校验，规范化继续用于校验与取值输出，不再单独预览。多项修改才显示全部撤销；恢复原值会删除真实草稿及持久化补丁。候选审核与激活、安全关键节点编辑、受保护成员变更、回滚和发布继续沿用服务端授权及人工审批门禁。

`DtsTopologyNavigator` 是 `/parameters`、`/node-debugging` 和 `/dts-reload` 共用的模块优先树。`/parameter-admin/specs` 的 `CatalogModuleNavigator` 保留模块与主体的区别及主体元信息，同时复用共享的行、展开控件和子树布局。展开列使用固定宽度令牌，标签长度和选中状态不会移动同层级标签的左侧锚点；四个页面使用相同的箭头与缩进。

选中模块会筛选完整子树，再次点击当前模块清除范围。三个工作台将选择写入 `?moduleNode=`，刷新或浏览器历史导航后恢复选择。Catalog 保留已有的 `moduleNodeId` 发布锚点查询契约及去重主体汇总数。

工作台在参数行或模块登记加载期间保留 URL 中的节点 ID。恢复的节点出现之前，不筛选参数行，也不显示为已选中。DTS/JSON 参数修改与 DTS 重载保留原有的失效选择行为：已确认存在的选中节点被移除时，清除其子树范围与 URL 选择；节点重新出现后不会自动再次选中。

模块名保持单行。桌面端未迁移工作台的导航宽度随内容增长至布局令牌上限，超出后只在导航内部横向滚动；`/parameters` 使用模板的可调整、有上限宽度。低于各自双栏断点时占满可用宽度，页面本身不得产生横向溢出。Catalog 保留有上限的导航宽度与溢出规则。

层级列表头筛选统一使用共享 `ColumnFilter mode="tree"`：`/parameter-review` 的变更审阅、`/parameter-admin/specs` 的参数定义库与内嵌审阅队列、`/node-debugging` 的节点调试参数表、`/dts-reload` 的参数调试候选表，以及 `/debugging-admin/nodes` 的节点目录都使用受页面作用域约束的模块树。若审阅任务接口只提供模块名称而没有归属路径，筛选器只展示可证实的模块层级，不推测不存在的祖先关系。

## 测试建议

开发时优先跑目标测试：

```bash
npm test -- src/path/to/test.tsx
```

前端影响较大时跑：

```bash
npm test
npm run build
```

API-mode E2E 依赖 PostgreSQL 和 seed data：

```bash
npm run db:migrate
npm run db:seed:m0
npm run db:seed:m1
npm run db:seed:m2
npm run db:seed:m3
npm run test:e2e
```

如果本地 `.env` 设置了 `VITE_WISEEFF_RUNTIME_MODE=api`，运行前端单测时建议显式覆盖为 mock，避免组件测试被真实 API 环境污染：

```bash
VITE_WISEEFF_RUNTIME_MODE=mock npm test
```

## 新需求的设计体系

按照 [P2–P4 计划](exec-plans/completed/2026-12-13-design-system.md)延续[首轮试点](exec-plans/completed/2026-12-13-antd-pilot.md)。新增按需加载的业务界面默认采用 Ant Design 6 通用控件。启动外壳保持独立。存量界面按功能完整迁移，覆盖禁用、等待、错误和恢复。专业编辑器、数据归属、路由和权限保持原样。

| 任务 | 复用入口 | 参考与约束 |
| --- | --- | --- |
| 浏览和筛选 | AdminListPage、ListFilters 和 DataTable | FeedbackAdminPage 持有 URL 和查询状态，重置后焦点回到搜索框。 |
| 修改设置 | SettingsFormPage | ProjectPermissionDialog 在切换成员时保留待保存的修改，统一确认是否放弃。 |
| 弹窗编辑 | FormDialog 和 ModalDialog | ExperienceRegistrationSettings 持有草稿并处理写入错误。只读时省略 submit，保存中禁止关闭。 |
| 对照和编辑 | NavigatorWorkbench | DtsParameterWorkbench 保留远端分页和可调导航。DefinitionEditorBody 只保留一份修订草稿。 |
| 概览 | OverviewPage | 依次提供摘要、内容和快捷操作，区分无样本和零值。 |

### 小泽助手

在会话结束一次运行后，用当前线程的 AG-UI 待审批记录确定显示哪张卡。审批编辑器独立于浮窗的挂载周期，暂缓、关闭和重新打开保留同一份输入。待处理时以审阅入口代替发送框。仅批准和拒绝可以恢复该提案。核对知识草稿全文、来源和人工发布边界，参数请求仍需项目审核。加载或请求失败不能视为成功。

### 账号入口与公共表格

登录、注册和接受邀请共用 AccountAccessPage。会话探测与连接失败提示保留在外壳中，账号控件和个人资料弹窗按需加载。提交时输入框转为只读，键盘焦点保留在表单内。提交失败保留输入，切换登录和注册时清空密码字段。

DataTable 和 ColumnFilter 已引入 DesignProvider，仅在按需加载的功能中使用。普通表格复用排序、分组和翻页操作。审核队列通过一张语义表格与 HorizontalDragScroll 支持方向键连续遍历筛选结果，操作进行中禁止按 Enter 进入详情。

### 组织与成员管理

成员资料和批量项目授权使用 DetailDrawer。任务打开时挂载，传入标题和可选的底部操作，对照多列数据时采用宽版。ModalDialog 负责焦点管理和 Esc。写入时传递 pending 并禁用自定义操作，关闭请求统一交给业务方检查未保存的改动。项目编辑授权与审核职责独立。批量操作逐人预览，写入时校验原角色，重试前重新核对失败项。

Ant 按钮通过 actionStyle 指定用途、尺寸和操作标记，表单操作显式设置 htmlType。设置页使用 SettingsFormPage，单个表单任务使用 FormDialog，成员名册和授权预览复用 DataTable。成员导入只在可访问的选择按钮后保留一个隐藏的原生文件输入。启动外壳的组织切换器保持独立。

### 参数管理

目录筛选沿用 URL 状态，导入只保留一份草稿。重置时一并取消待执行的搜索、清空项目筛选，并将焦点送回搜索框。模块历史详情复用 DetailDrawer。保留项目树、分组表格和专业选择器的语义。ModuleAttributionTree 和 DebugModuleManagementDialog 都在按需加载 Ant 的功能内打开 ModuleCreateDialog 和 ModuleEditDialog。复用 ModuleDefinitionForm，保留单一受控草稿、可访问的校验提示和放弃保护。

首页从汇总草稿跳转项目时按需加载 ProjectDestinationDialog。授权项目少于 20 个时直接列出，达到 20 个时使用 ProjectSelectControl。项目范围与接口分页保持独立。知识关联弹窗的 SearchField 仅触发查询，失败时清除过期结果、保留关键词。写入状态按定义和授权范围隔离。

分页只影响显示。BatchRegistrationTable 每页渲染 20 行，勾选用于跨页批量编辑，登记请求以明确加入本批的主体为准，最多 128 项。参数导入向导默认每页 50 行。切页保留所有修改，按稳定标识提交。校验失败时先显示首个错误所在页，再将焦点移到出错位置。回归至少覆盖一项位于其他页的错误。

### 项目参数、配置与审核

项目初始化向导在打开时加载。工作台保留配置树、源码编辑器和横向拖动。用 DesignProvider 接入主题，复用 ModalDialog 的焦点和关闭逻辑。系统文件和目录选择使用 FilePicker，触发按钮负责可访问名称和键盘操作。保留浏览器返回的相对路径。

初始化候选默认每页 100 项。配置文件与会话草稿每页 50 项。以稳定标识保存跨页选择，校验和提交始终使用完整的业务数据。翻页只重置滚动位置，筛选时保留焦点。测试至少覆盖末页错误、失败后重试和只读状态。保存期间锁定重复操作，已提交但结果未知时遵循原有核对流程。

### 调试与源码管理

顶部工具栏的操作在路由之外渲染，需单独包裹 DesignProvider，让设备状态和检测入口跟随主题。绑定标识保留在可聚焦的复选框输入上。预检通过后仍需单独确认部署到设备。

用 FilePicker 选择目录，相对路径保留所选顶层目录。项目源码目录导入和批量前缀预览每页显示 30 行。勾选状态、路径校验与保存覆盖完整草稿，包含当前页以外的文件。

节点调试默认每页 100 行，全选覆盖筛选范围内所有可写项。配置源码树和共享 DTSI 文件列表每页 50 项。翻页保留当前编辑文件，选择文件或搜索结果时显示目标所在页。

### 日志分析与知识库

日志文件、记录和技能试运行使用 DetailDrawer。引用行加载完成后，焦点移到第一条引用。日志历史每页 50 条，按报告打开时展示目标所在页。批量知识预览、修订和建议每页 20 条，翻页不改变操作范围。

文件拖放区的浏览按钮接收键盘焦点，隐藏的 FilePicker 只负责与系统交互。独立文件字段用 `<FilePicker visible />` 并提供标签。编辑文件条目时保持替换框为空，单独保存元数据不会更换文件。

应用外壳保留通知铃铛和问题反馈入口。面板通过 `LazyDialogBoundary` 按需加载，加载中或失败时均可关闭。截图预览和放弃确认沿用统一弹窗栈。审计证据使用 `DetailDrawer`，交接页内嵌反馈详情。通知重试或全部已读按钮消失时，焦点留在面板内。写入期间重开面板，等待写入结束后刷新列表。

jsdom 行为测试中，DesignProvider 启用 Ant Design 的 zeroRuntime，避免重复解析动态样式表。测试仍挂载真实组件，检查主题变量、焦点、可访问名称和事件。样式、布局、对比度与浅深色显示由启用运行时样式的浏览器质量检查验证。

### 新页面交付步骤

1. 从 components/layout 选取页面模板。保留 SearchField、SelectControl、ColumnFilter、树选择器、ViewSwitch、ConfirmDialog 和既有消息通道。新增受控字段组可使用 Ant Form，避免嵌套表单和重复草稿。超出共享单选契约的新增选择需求可用 Ant Select。禁止业务代码直接使用原始 Modal、Drawer、静态消息、深层导入或全局重置。
2. 将直接使用方登记到 scripts/design-system.ts 的 surfaces，通过具名导入在 DesignProvider 内使用控件。模板按文件直接引用，避免启动外壳加载 Ant。主题入口负责根变量、中文和弹层位置。主操作标注 data-primary-action="true"。只有现有能力确实不足时才扩展控件，并说明维护归属、键盘行为及测试。
3. 运行 npm run ui:check 和 npm run build。scripts/ui-legacy-usage.json 按生产 TS 和 TSX 文件和类型限制旧组件直接导入和 JSX 用量，同时限制新增旧基础组件文件和 Page.tsx 布局例外。迁移时同步下调，禁止在不同控件或文件间挪用额度。文件命名和静态检查无法证明运行时主题覆盖或交互质量。浏览器需覆盖浅深主题、键盘、等待、空态与重试。
4. 生产构建对入口的同步 JS 依赖去重，禁止包含 antd 与 Ant 图标。入口上限为 600 KiB，按 gzip 9 级计算。业务范围就绪后，小泽运行时独立加载，样式保留在首屏层叠顺序中。测量登录后首访时还需单独统计聊天异步分块的传输量。使用 vite build --manifest 单独统计各路由扣除入口后的同步依赖，共享分块不能累加。推广前另测真实首访速度。

### 基础组件的保留边界（#1688）

下列例外沿用现有调用方。用量检查覆盖静态别名、相对路径、再导出、字面量动态导入和 require。退役前还需手工核对计算路径和 CSS，从 `src/main.tsx` 追踪至路由入口，对照生产构建清单、测试和脚本。验证焦点、关闭和键盘行为后再删除。

| 保留组件 | 调用方与约束 |
| --- | --- |
| button | 外壳启动、路由加载失败和共享布局在业务分包就绪前需要操作入口。空状态由 SectionEmpty 直接渲染。 |
| scroll-area、tooltip | App 导航在启动时需要滚动定位、折叠标签和聚焦提示。 |
| select | SelectControl 管理受控值、禁用项、键盘操作和可搜索长列表。业务页调用统一入口。 |
| view-switch、tab-panel | 路由链接、单选切换与标签页有不同的键盘和历史语义。标签与面板 ID 配对，按需保留挂载状态。 |

弹层用 ModalDialog 管理焦点与关闭顺序，危险确认用 ConfirmDialog，侧向任务用 DetailDrawer，字段编辑用 FormDialog。业务层负责等待、未保存和权限保护。按需页面在 DesignProvider 内优先使用 Ant 控件，高密度对照可保留语义表格。请勿重新生成已移除的 shadcn 文件。Radix 的状态和方向由 Tailwind 直接选择。保留 tw-animate-css 实现过渡，clsx 与 tailwind-merge 组合样式，lucide-react 提供图标。外壳菜单、导航、键盘选择及工作台菜单仍使用 Radix。class-variance-authority 仅由 CopilotKit 间接引入。

### P5 清理后的维护规则

从 `src/main.tsx` 检查本地 TypeScript 模块。静态导入、类型引用、再导出、字面量按需加载和 Worker 的模块 URL 均参与可达性判断。此检查可以发现无入口引用的文件和孤立循环，无法识别文件内部所有未使用的导出。独立入口变化时更新检查和测试。测试专用逻辑归入 `src/test/`，生产构建还会检查各输出分块。历史图表、旧参数流程和调试回归分别由 retired-dashboard、retired-parameters 和 retired-debugging 隔离。

项目参数、变更审阅、我的提交复用 WorkbenchLayout。参数后台与调试后台复用 AdminWorkspace。审计中心、设备树资源、参数首页和变更中心将布局交给子组件，因此保留四个间接布局标记。审查时检查子页面的实际渲染、滚动和焦点。旧用量上限按文件和控件类型分别收紧。

删除样式前同时检查动态拼接的类名、第三方运行时生成的节点、条件分支和测试夹具。合并相邻规则时保留媒体条件、选择器顺序和声明优先级。历史专用样式只由测试显式加载。修改后运行 `npm run ui:check`、路由样式检查、生产构建及受影响的桌面浅深主题回归。

### 如何评价迁移效果

[收尾复盘](exec-plans/completed/2026-12-13-design-system.md)列出原始清单、各调用方保留理由、CI 证据和回退顺序。比较两个版本时使用相同的路由和数据。入口减小可能把耗时推迟到第一次点击，同时测量入口、弹窗首次可用和再次打开。清单数量用于描述维护范围。评估效率时还需采集同类任务的评审轮次、重开记录和有效工时。

## 运行时边界与变更中心

参数相关页面仅在同一 HTTP 客户端和授权范围内合并白名单中的并发 JSON 读取。每个调用方独立取消、独立解析结果。写操作和权限刷新会使后续读取与旧请求隔离。组件在提交异步结果前仍需核对当前归属，包括从 A 切换到 B 再切回 A 的情形。

工作区归属或客户端变化时，可以用 `useScopeKey` 重新挂载整块界面。传入稳定的身份标识，切换时会丢弃原来的本地草稿、确认框和回执。需要保留其他编辑内容时，用 `useScopeChanged` 在渲染时局部重置。两种机制都无法取消服务端已接受的写入。异步回调在跳转、更新共享存储或启动轮询之前仍需检查当前归属。

变更中心的搜索和全选覆盖全部筛选结果。首次输入非空关键词时，在当前数据快照内对去重后的字段值建索引。多个关键词可以分别命中不同字段，单个词不能跨值拼接命中。无评分过滤必须与默认搜索的命中项和顺序一致。每页最多挂载 50 条数据行，深链接和键盘导航会随选中项翻页。此限制仅控制渲染行数，网络传输量和内存中的集合仍取决于完整结果规模。

支持 IntersectionObserver 的浏览器先挂载前 12 行，滚动接近末尾时将剩余行数均分为每批最多 10 行。满页依次补到 22、32、41、50 行，也可以按按钮手动展开。键盘导航和深链接会立即挂载目标行。浏览器不支持该接口时直接显示整页。验收时分别测量单次补行、滚动到末行的总耗时和清空搜索的开销，并核对跨页焦点。

当展开按钮距滚动视口下沿不足 600 个 CSS 像素时，开始追加下一批。快速反向滚动时以最后一次相交状态为准。按钮获得焦点期间暂停自动追加，焦点离开后重新观察按钮当前位置。

批量操作应覆盖当前筛选结果的所有分页，仅允许选择符合条件的旧版请求。追加行时复用本页已有的行元素，项目路径在对应行挂载时再计算。

勾选时按行更新复选框，复用未变更的摘要。打开确认框时一起记录有序请求、涉及项目和当前操作范围，取消、完成或切换操作范围时丢弃该快照。

搜索时只将命中的旧版请求 ID 与当前授权候选索引求交。同一请求在队列中重复出现不会重复计数，每个候选仍单独计数。打开确认框时才按原始候选顺序生成请求列表。无评分搜索按需处理去重后的字段值，后续关键词只检查已命中前面关键词的行。

历史审阅请求仅对实际引用的参数 ID 建索引。已指定项目时必须在该项目内匹配，只有缺失项目的请求才允许按参数 ID 取跨项目的首条记录。队列详情和模块索引按需构建。收起筛选面板时卸载控件，保留已生效的筛选条件。

队列在表格内部逐批挂载。收件箱测试要求从 12 行补到 50 行时仅渲染新增的 38 个行标题，不能重新渲染已选详情。键盘导航复用当前行在完整筛选结果中的位置。页签面板测试要求跳过不可交互的子树，找到第一个可用控件即停止查找。这些检查按实际执行次数判断，避免受 CI 机器速度影响。比较延迟时使用生产构建进行配对测试。

原先的 React Hooks 告警现已在业务代码和测试中提升为 ESLint 错误。`scripts/react-hooks-baseline.json` 保持为空，检查脚本还会阻止新增的警告级 Hooks 诊断。涉及异步交互的改动应覆盖 StrictMode、归属切换、组件卸载和响应延迟。
