# 用户操作覆盖矩阵

参数库 #1513 新增以下需求／操作。具体测试归属见各项；尚未完成的操作仍待实施及原生浏览器证据：

- `PARLIB-READ-001`：浏览全局定义、搜索三类主体并阅读确切修订历史。

- `PARLIB-SCOPE-001`：软件用户读取组织配置并验证项目写入权限没有扩大；自动化覆盖 UI、真实 API 和截图，测试归属 `e2e/acceptance/parameter-library-scope.acceptance.spec.ts`。

- `PARLIB-INSTANCES-001`：查看全部当前实例及准确的已配置项目／值数量。

- `PARLIB-FILTER-001`：筛选项目使用情况并查看无当前配置的项目；自动化覆盖 UI、真实 API 和截图，测试归属 `e2e/acceptance/parameter-library-instances.acceptance.spec.ts`。

- `PARLIB-COMPARE-001`：查看初始确切基准，独立选择项目和实例，并查看保守的类型化对比；自动化覆盖 UI、真实 API 和截图，测试归属 `e2e/acceptance/parameter-library-instances.acceptance.spec.ts`。

- `PARLIB-RETURN-001`：打开确切项目／配置集／Binding 并返回参数库上下文；自动化覆盖 UI、真实 API 和截图，测试归属 `e2e/acceptance/parameter-library-instances.acceptance.spec.ts`。

- `PARLIB-SHARE-001`：复制选定的完整原始值；自动化覆盖 UI、真实 API 和截图，测试归属 `e2e/acceptance/parameter-library-instances.acceptance.spec.ts`。

`MODULE-STRUCTURE-MIXED-001`：组织管理员一次确认混合结构更新；覆盖 UI、真实 API 和截图。自动化文件：`e2e/acceptance/module-structure-transfer.acceptance.spec.ts`。

`MODULE-STRUCTURE-COPY-001`：组织管理员向非空目标组织复制模块并确认复用与新建；覆盖 UI、真实 API、数据库和截图。自动化文件：`e2e/acceptance/module-structure-transfer.acceptance.spec.ts`。

`MODULE-STRUCTURE-RECOGNITION-001`：组织管理员验证、审阅并恢复识别继承；覆盖 UI、真实 API、数据库和截图。自动化文件：`e2e/acceptance/module-structure-transfer.acceptance.spec.ts`。

`MODULE-STRUCTURE-EXPORT-001`：组织管理员在模块管理页面以键盘导出完整结构和填写说明，核对真实 API、PostgreSQL 数量、基准和审计，重试受控失败，并验证访客权限；覆盖 UI、API、数据库、审计与截图。自动化文件：`e2e/acceptance/module-structure-transfer.acceptance.spec.ts`。

`MODULE-STRUCTURE-IMPORT-001`：组织管理员上传模块资料，解决冲突、刷新过期预览并确认回执；覆盖 UI、真实 API、数据库和截图。自动化文件：`e2e/acceptance/module-structure-transfer.acceptance.spec.ts`。

> English: [English](../../developer/user-operation-coverage-matrix.md)

这是日常开发文档，帮助开发者完成本地启动、环境配置、验证选择和验收覆盖判断。

## 使用方式

`ORG-OPERATING-LIFECYCLE-001`（P1，`coverage: conditional`）：实际本地密码身份在 `/platform/organizations` 连续完成组织创建、邀请、团队及项目授权、离职交接、调动、停用恢复与故障可重试的混合删除。证据包括界面、API、数据库、真实操作者审计及 1440×900 截图；后台专项另覆盖 API/worker SQL LOGIN、真实文件、本机回调及新连接继续。该流程需要隔离的 local 认证环境，HMAC/OIDC 模式跳过；`ORG-OIDC-TRANSFER-001` 单独以受控签名/JWKS 验证调动后的声明、同步和停用恢复，不把默认 HMAC CI 或本机身份提供方声明为部署验收。

`ORG-MIXED-ERASURE-RECOVERY-001`（P1，`coverage: automated`）：平台管理员确认实际四域混合组织，观察日志对象故障并重试，完成后仅显示编号、操作者、时间、数量和结果。恢复专项使用真实旧 PostgreSQL、文件及独立 Agent 检查点备份，验证已删除和失败状态重放、身份/未知归属拒绝及既有队列/代理开放边界；不把本地验证宣称为整栈 MinIO/Redis 或目标主机恢复验收。

`ORG-PARAMETER-ERASURE-001`、`ORG-KNOWLEDGE-ERASURE-001`、`ORG-LOG-ERASURE-001`、`ORG-RUNTIME-ERASURE-001`（均为 P1，`coverage: automated`）：平台管理员通过 `/platform/organizations` 的编号确认，分别清理实际项目参数文件、知识附件和索引、日志与排队分析、运行状态与反馈文件。1440×900 API 浏览器检查真实故障显示、独立记录重试和物理文件消失；各领域真实 PostgreSQL/API/存储专项覆盖并发生产者、丢失响应、共享对象和他组织引用保留。运行状态专项另验证实际检查点存储、设备连接及跨组织通知投影；浏览器覆盖实际反馈文件和通知，不把浏览器结果当作全部后台协议的证明。跨领域最终回执和备份恢复由后续组合验收单独覆盖。

`ORG-EMPTY-ERASURE-001`（P1，`coverage: automated`）：平台管理员先预览再输入组织编号，彻底删除只含成员、角色、团队、邀请和管理审计的组织。确认后账号立即停用且访问被撤销；清理失败不能恢复为正常组织。独立“清理记录”入口在组织、成员消失后仍可读取进度和重试，只保留发起人、目标编号、时间、数量和结果。真实 PostgreSQL 验证停用组织、受限 API LOGIN、未知和非空业务归属事前拒绝、并发授权变化、晚到写入和重启后的继续；1440×900 API 浏览器验证编号确认、故障重试、实际删除和键盘操作。业务领域适配器尚未接入的非空组织会明确拒绝，在线删除不宣称同步擦除备份。

`ORG-DELETION-PREVIEW-001`（P1，`coverage: automated`）：平台管理员在 `/platform/organizations` 查看明确组织的删除影响，失败可重试，展示账号、业务数据、文件共享引用、在途工作及备份边界。预览只读，不提供删除授权；真实多组织 API/数据库与 1440×900 浏览器检查保留原数据，组织管理员无权读取平台预览。后台 PostgreSQL 另验实际 API LOGIN 的受限查询、OIDC 待同步账号、未知归属阻断、陈旧预览和管理员并发变化；不宣称已执行清理或擦除备份。

`ORG-LIFECYCLE-001`（P1，`coverage: automated`）：平台管理员从组织目录停用、重试并恢复明确的组织；组织管理员只读查看，业务写入返回拒绝，恢复保留成员单独停用状态。自动化记录界面、API、数据库、真实操作者审计和 1440×900 截图；后台专项覆盖在途工作收尾及各入口暂停。

`ORG-ACCOUNT-TRANSFER-001`（P1，`coverage: conditional`）：平台管理员在 `/organization/members` 预览源组织影响，选择目标组织及新组织角色，确认调动。真实本地认证浏览器覆盖失败保留与重试、旧会话/配对失效、原密码登录新组织、源组织草稿及审核待交接、历史保全和机器凭据保留。HMAC/OIDC 通道跳过本地密码交互；后台 PostgreSQL 用例另外验证权限、身份冲突、管理员并发连续性和事务回滚。

`ORG-MEMBER-BRIDGE-CORRECTION-001`（P1，`coverage: conditional`）：在隔离的本地认证 API 通道，平台超级管理员更正选定组织的本地登录名、资料邮箱与 Bridge 显示名称，并在成员、组织设备与所有者设备页面重读结果。浏览器输出界面、API 和截图证据，PostgreSQL 集成用例补充账号及设备身份连续性和审计验证。

`ORG-OIDC-TRANSFER-001`（P1，`coverage: conditional`）：平台管理员在成员页预览 OIDC 调动所需声明，处理目标外部身份冲突，查看等待外部同步，并刷新经过真实目标组织登录验证的结果。覆盖 UI、API、数据库、审计及截图；真实签名认证/数据库另外验证旧声明、同秒令牌、无绑定身份拒绝、并发管理员连续性和审计失败回滚。浏览器要求隔离受控 OIDC issuer/JWKS 与临时测试签名密钥；本地密码和 HMAC 通道的跳过不能充当本项验收，受控本地身份系统不代表部署身份系统验收。

`LOG-REGISTER-001`（P1，`coverage: future`）：Admin 在 `/log-admin/skills/:skillId?section=decoding` 编辑寄存器字段与映射，预览并导入数据手册表格，往返 YAML，并选择样例行检查位条。组件与真实 PostgreSQL 集成覆盖已提供；协调者浏览器走查与专属自动化覆盖分别记录，后者尚待补充。

`LOG-SKILL-CORRECTIONS-001`（P1，`coverage: automated`）：管理员在选定组织的技能工作区预览新旧标签的匹配结果并更正源码标签或凭据名称，验证无权写入、原报告身份和组织审计。见 `e2e/acceptance/log-skill-corrections.acceptance.spec.ts` 以及日志 PostgreSQL 集成测试。

`PCAT-REGISTRATION-INITIALIZE-001`（P1，`coverage: future`）：组织管理员在 `/parameter-admin/modules` 明确选择业务父分类和目标名称，确认原子创建目标并登记主体。组件测试及原生 PostgreSQL 覆盖租户、发布、重试并发和失败回滚；专属浏览器写入与审计回执仍待补。

`PROJ-ARCHIVE-001`（P1，`coverage: future`）：Admin 在 `/parameter-admin/projects` 确认归档或恢复为在研。默认隐藏已归档项目，状态筛选可查；保留规范历史，不改变现有读写权限。focused 组件/客户端用例：`src/components/admin/ProjectAdminTable.test.tsx`、`src/components/parameter-admin-next/ProjectsOperationsPanel.test.tsx`、`src/infrastructure/http/parameterAdminClient.test.ts`；原有服务端状态/鉴权/审计契约：`server/modules/parameters/projectAdminMutations.test.ts`。归档专属浏览器、数据库与审计验收尚未完成。

- 本页和英文版是相互链接的独立文档；不要在同一篇文档里混写中文和英文正文。
- 命令、路径、环境变量、API 路径、角色名、状态名和脚本名称保持英文原样，避免复制时出错。
- 修改相关功能时，请同时更新英文版和中文版；如果只更新一侧，`npm run docs:check` 应阻止完成。
- 若中文页与源码、测试或英文页冲突，以源码、测试和当前英文页为准，并在同一变更中修正中文页。

## 关键阅读点

- 先确认该文档属于哪个决策面：developer。
- 阅读英文版中的完整细节、表格和命令，再用本页确认中文语境下的执行边界。
- 任何 target-environment readiness、pilot-ready、release-ready 结论都必须有真实目标环境证据，不能由本地 skip 代替。

## 当前覆盖重点

- `DEBUG-SIM-001`：模拟器调试验收先覆盖模块子树导航，再执行读写，并记录复杂 JSON 的 `valueKind`、digest 与 preview 元数据。
- `DEBUG-ADMIN-001`：调试管理后台验收覆盖复杂值类型与格式元数据的创建和编辑。
- `DTS-RELOAD-DEPLOY-001` / `KERNEL-001` / `VERIFY-001` / `RESIDUE-001`：假桥自动化验收（见英文操作矩阵）；浏览器证据 `work/ui-checks/285-*`–`288-*`。
- `DTS-RELOAD-DEPLOY-HW-001`：真实 HDC 条件覆盖（非阻塞）。
- `DTS-RELOAD-HANDOFF-001`：工作台 → `/dts-reload` 深链交接（automated；`required: false`）。
- `DTS-RELOAD-PROMOTE-001`：通过 API 将成功的普通运行晋升为参数草稿（automated；`required: false`；不建 CR）。

## 当前操作重点

- `SHELL-FOOTER-001`：Admin 在纳入范围的路由到达页面末尾版权/版本信息并打开当前页反馈；首页不重复 footer landmark，全高配置工作台不减少工作高度。`coverage: automated`，见 `e2e/acceptance/shell-navigation.acceptance.spec.ts`。
- `AUTH-LOCAL-PASSWORD-001`：已登录用户在个人资料改密并吊销其它会话。`coverage: future`（单元测试；共享验收仍注入 HMAC smoke，不走本地登录表单）。
- `AUTH-LOCAL-ADMIN-RESET-001`：Admin 在 `/organization/members` 重置成员密码并吊销该用户全部会话。`coverage: future`。
- `AUTH-LOCAL-SELF-REGISTER-001`：关闭自助注册后隐藏「注册」且 API 拒绝注册。`coverage: future`。
- `AUTH-LOCAL-BOOTSTRAP-HINT-001`：无本地 Admin 时显示 bootstrap 提示。`coverage: future`。
- `SHELL-DISCOVERY-001`：侧栏和首页发现面只提供 allowlist 工作流；隐藏工作流可直达。`coverage: future`（单元测试 + playwright-cli）。
- `DTS-RELOAD-DEPLOY-001`：经假本地设备桥部署已校验 overlay（mount / pushFile / trigger）至 `unverifiable`；`coverage: automated`。
- `DTS-RELOAD-KERNEL-001`：触发后内核日志为未判定证据；`coverage: automated`。
- `DTS-RELOAD-VERIFY-001`：经 `debug.readNode` 行为核对；`coverage: automated`。验收 spec 只覆盖无绑定路径，升级判定由 `server/modules/dts-reload/deploy.test.ts` 断言。
- `DTS-RELOAD-RESIDUE-001`：残留记账与恢复基线；`coverage: automated`。验收 spec 只覆盖残留已记录可读，补偿运行与清除规则由 `residue.test.ts` / `restoreBaseline.test.ts` 断言。
- `DTS-RELOAD-DEPLOY-HW-001`：真实 HDC 目标条件部署；`coverage: conditional`。
- `DTS-RELOAD-HANDOFF-001`：深链 `/dts-reload?project=` 与 `?bindingIds=` 过滤候选且不填入本轮托盘；`coverage: automated`。
- `DTS-RELOAD-PROMOTE-001`：通过 API 从成功普通重载运行把已存调试值写成参数草稿后停止（不建 CR、不自动提交）；`coverage: automated`。
- `PARAM-ADMIN-003`：PC 1440×900 下，Admin 在 `/parameter-admin/projects` 的 DataTable 经 URL `q`/`status`/`sort` 搜索、筛选、排序与分页；刷新、`popstate`、后退与前进都恢复状态；键盘进入行且编辑/删除隔离不冒泡，页面不横向溢出。`coverage: automated`，见 `e2e/acceptance/parameter-admin-projects.acceptance.spec.ts`。
- `PARAM-INIT-WIZARD-001`：创建者完成项目参数初始化（选源 + 勾选）并进入待审阅；单测/服务端已覆盖；playwright-cli 证据见 `work/ui-checks/param-init/`；完整浏览器 e2e 待语义 binding 选择器落地后补。
- `PARAM-INIT-EMPTY-001`：显式空库初始化可批准为 `initialized` 且零 binding（mock Port + 服务端）；专用 e2e 待补。
- `PARAM-INIT-REVIEW-001`：Admin 在 `/parameter-review` 批准初始化后解锁并物化 binding；服务端 + App Port；playwright-cli 审阅页证据见 `work/ui-checks/param-init/review-*`。
- `PARAM-INIT-REJECT-001`：Admin 带原因驳回后创建者可修订再提交（reducer + 服务端）；专用浏览器 e2e 待补。
- `PARAM-INIT-LOCK-001`：未 `initialized` 项目不能提交常规 typed binding 变更轮次；`coverage: automated`，见 `e2e/acceptance/parameter-initialization-lock.acceptance.spec.ts`。
- `PROJ-OPS-001`：已被 `PROJ-CONFIG-CUTOVER-001` 取代：PC 1440×900 下旧深链重定向到配置工作台等价上下文；未知项目 ID 仍显示 not-found；自动化归属 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`。
- `PROJ-CONFIG-PRIVATE-SHARED-001`：Admin 在项目配置工作台独立发布私有源码，显式预览、取消、确认精确共享闭包转换；当前资源停用失败后保留输入并可重试，文件版本和参数关联保持身份，转换来源只读。`coverage: automated`；断言 `ui, api, screenshot`；见 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`。
- `PROJ-OPS-002`：已被 `PROJ-CONFIG-READ-001` / `PROJ-CONFIG-CUTOVER-001` 取代：PC 1440×900 工作台布局证据，无截断或页面级横向溢出。
- `PROJ-OPS-003`：已被 `PROJ-CONFIG-BASELINE-001` / `PROJ-CONFIG-OPS-001` / `PROJ-CONFIG-CONFLICT-001` 取代：PC 1440×900 下基线/成员/冲突确认在工作台源码上下文。
- `PROJ-CONFIG-READ-001`：PC 1440×900 下，Admin 在 API mode 从项目清单进入 `/parameter-admin/projects/:projectId/configuration`，验证配置集解析、成员/未编组树、活跃 DTS 源码、发布身份、恢复状态和树/检查器/任务 sheet 布局；自动化归属 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`。
- `PROJ-CONFIG-SOURCE-001`：Admin 在同一规范路由验证结构 span 聚焦、按文件分组统一搜索、跨文件跳转保留配置集、`node`/`property`/`sourceMode` 深链恢复、树/源码独立重试与键盘导航；自动化归属 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`。
- `PROJ-CONFIG-INSPECT-001`：Admin 在同一规范路由验证检查器层级与回退、不可变版本历史与下载、历史/对比源码模式恢复、身份标注与源码 ≥640px 常驻规则；自动化归属 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`。
- `PROJ-CONFIG-CANDIDATE-001`：Admin 在同一规范路由验证候选上传、影响审查、解析失败诊断与放弃，且不改变活跃版本与配置集成员；自动化归属 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`。
- `PROJ-CONFIG-EDIT-001`：Admin 在同一规范路由验证类型化属性编辑、会话变更坞与预 cutover 验收库上的部分提交；权限/失败保留草稿由组件测试覆盖；自动化归属 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`。
- `PROJ-CONFIG-DRAFT-001`：Admin 在同一规范路由验证可恢复会话草稿（按用户/组织/项目/配置集/文件/基线作用域）：刷新后还原、过期基阻断校验/提交仍可检查、离开确认、退出登录清空；跨用户隔离由组件测试覆盖；自动化归属 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`。
- `PROJ-CONFIG-ACTIVITY-001`：Admin 在同一规范路由打开活动检查器、阅读项目范围审计投影、恢复可定位目标或优雅失败，并验证 toast + 刷新且无常驻审计横幅；自动化归属 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`。
- `PROJ-CONFIG-ACTIVATE-001`：Admin 在同一规范路由验证既有/新文件候选激活、影响确认、过期基 CAS 与不可激活状态；自动化归属 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`。
- `PROJ-CONFIG-OPS-001`：Admin 在同一规范路由验证配置集创建/配置、成员增删（角色/顺序/确认框）、未编组可见性与编入、手动同步任务证据、命令栏导出、空集上传/编入路径（不自动激活）以及非管理员只读保留；自动化归属 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`。
- `PROJ-CONFIG-CONFLICT-001`：Admin 在规范候选页裁决 file/UI 草稿来源冲突（两侧等权，决定冻结进被审核的请求）；自动化归属 `e2e/acceptance/b906-canonical-conflict-decision.acceptance.spec.ts`。
- `PROJ-CONFIG-READINESS-001`：PC 1440×900 下，Admin 在同一规范路由验证服务端发布就绪摘要、Issues 坞 remediation、阻断/不可用/过期或本机会话脏时创建/发布失败关闭，以及前端不用客户端计数发明权限；自动化归属 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`。
- `PROJ-CONFIG-BASELINE-001`：PC 1440×900 下，Admin 在同一规范路由验证基线创建/对比/警告确认/发布/恢复预览与原子恢复、已发布 tip 不变与就绪刷新；自动化归属 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`。
- `PROJ-CONFIG-REVISION-GATE-001`：Admin 在配置工作台经拓扑接缝列出/选择真实配置修订并运行校验；`requiresConfirmation` 时发布确认框须勾选风险确认（单元/服务端 + playwright-cli `work/ui-checks/td-057-config-set-revision-gate/`；阻断 Playwright 等 TD-079）。
- `PROJ-CONFIG-CUTOVER-001`：PC 1440×900 下旧 `/files` `/config-sets` `/structure` `/conflicts` 深链重定向到等价工作台上下文并保留焦点；新链接只使用 `/configuration`；集成切换证明能力不丢失；自动化归属 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`；证据见 `work/ui-checks/project-configuration-workbench-cutover/`。
- `PARAM-ADMIN-DIALOG-001`：Admin 打开项目编辑、项目删除与治理确认框，检查焦点进入、Tab 受限、叠层 Escape、焦点归还与按下在内松开在外；共享弹窗原语的单元测试加 playwright-cli 证据先行。
- `PARAM-ASSIGNEE-001/002`：Software User 在 `/parameters` 的 binding-centric 提交面板中看到三类项目作用域候选人；默认值非空，候选集合精确排除 inactive、guest、仅 Admin 与角色不匹配用户。自动化归属 `e2e/acceptance/parameter-topology.acceptance.spec.ts`。
- `PROJ-REVIEW-ROLES-001`：Admin 在 `/parameter-admin/projects/:projectId/review-roles` 为项目配置、新增、移除审核角色。自动化归属 `e2e/acceptance/project-review-roles.acceptance.spec.ts`。
- `PROJ-REVIEW-READINESS-001`：Software User 或 Admin 在 `/parameters` 工作台检测项目审核角色完备性，缺少角色时阻止提交。自动化归属 `e2e/acceptance/project-review-roles.acceptance.spec.ts`。
- `PFB-SUBMIT-001`：Admin 在 `/parameters` 通过侧边栏提交产品反馈，断言覆盖 UI、API、DB、audit 和截图证据（`e2e/acceptance/product-feedback.acceptance.spec.ts`）。
- `PFB-ADMIN-001`：Admin 在 `/feedback-admin` 查看反馈列表与详情，推进状态并保存备注，断言覆盖 UI、API、DB、audit 和截图证据。
- `PFB-CATEGORY-CORRECTION-001`：平台超级管理员在 `/feedback-admin` 更正处理分类，验证分类筛选、统计、原提交记录和重复请求后的唯一审计。记录 UI、API、审计和截图（`e2e/acceptance/business-record-corrections.acceptance.spec.ts`）。
- `PFB-AUTHZ-001`：Hardware User 访问产品反馈管理 API 和 `/feedback-admin` 时被拒绝，断言覆盖 UI、API、DB 和截图证据。
- `LOG-DOMAIN-001`：Admin 在 `/log-admin` 业务域治理区注册业务域并在 `/logs` 上传时绑定该域，断言覆盖 UI、API、DB 和 audit（`e2e/acceptance/log-analysis.acceptance.spec.ts`；`coverage: automated`）。
- `LOG-DOMAIN-KNOWLEDGE-001`：Admin 在 `/log-admin` 业务域治理区为业务域关联已发布知识条目（只列已发布条目、整组替换保存），断言覆盖 UI、API、DB 和 audit（`e2e/acceptance/log-analysis.acceptance.spec.ts`；`coverage: automated`）。
- `LOG-SKILL-KNOWLEDGE-001`：技能工作区查看/取消知识链接、搜索已发布条目、多文件 Markdown 创建知识草稿与链接，以及缺少知识编辑权限的禁用原因。必需的 1440×900 浏览器证据仍待完成：`e2e/acceptance/log-skill-knowledge.acceptance.spec.ts` 已编写，但原生 Chromium 启动因 MachPortRendezvous PermissionDenied 失败，CUA 来源授权被用户明确拒绝，未取得浏览器交互或截图证据。组件测试为 `src/features/log-skills/KnowledgeSection.test.tsx`；实际检索修订来源由 PostgreSQL 集成测试断言，不是确定性浏览器模型证据（`coverage: future`）。
- `LOG-DEGRADED-001`：上传含确定性故障标记的日志触发 provider 故障，分析降级为规则回退并在 UI 显著标注来源与原因，断言覆盖 UI、API 和 DB（`e2e/acceptance/log-analysis.acceptance.spec.ts`；`coverage: automated`）。
- `LOG-FEEDBACK-INSIGHTS-001`：Admin 提交日志反馈后在 `/log-admin`「分析质量」区看到按业务域 × 分析来源 × Prompt 版本聚合的有帮助率，断言覆盖 UI、API 和 DB（`e2e/acceptance/log-analysis.acceptance.spec.ts`；`coverage: automated`）。
- `LOG-EVAL-DRAFT-001`：Admin 在 `/log-admin` 已完成记录抽屉中导出评测案例草稿（脱敏清单弹层 + case.yaml/log.txt 下载内容校验），断言覆盖 UI（`e2e/acceptance/log-analysis.acceptance.spec.ts`；`coverage: automated`）。
- `LOG-ARCHIVE-UPLOAD-001`：在 `/logs` 上传 `.gz` 压缩日志，服务端解压后分析端到端完成，断言覆盖 UI、API 和 DB（`e2e/acceptance/log-analysis.acceptance.spec.ts`；`coverage: automated`）。
- `LOG-DOMAIN-WEBHOOK-001`：Admin 在 `/log-admin` 业务域治理区配置结果 Webhook 并触发域绑定分析，接收端收到签名载荷、最近投递列表展示尝试，断言覆盖 UI、API、DB 和 audit（`e2e/acceptance/log-analysis.acceptance.spec.ts`；`coverage: automated`）。
- `LOG-DOMAIN-MODEL-001`：Admin 在 `/log-admin` 域表单设置模型覆盖，覆盖持久化并成为域绑定分析报告的 `model` 溯源，断言覆盖 UI、API、DB 和 audit（`e2e/acceptance/log-analysis.acceptance.spec.ts`；`coverage: automated`）。
- `KB-READ-001`：Hardware User 在 `/knowledge` 浏览条目列表并搜索，检索只返回 `published` 条目，断言覆盖 UI、API、DB（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-EDIT-001`：Hardware User 在 `/knowledge` 创建 markdown 条目、发布、就地修订并恢复历史修订，断言覆盖 UI、API、DB、audit（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-FILE-001`：Hardware User 在 `/knowledge` 经对象存储上传文件条目并查看提取状态，断言覆盖 UI、API、DB、audit（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-IMPORT-001`：Hardware User 批量导入组织的 Markdown、PDF 和 TXT 文档，查看报告、批量发布并检索；Admin 从定义页关联已有知识，再经相关知识返回原文。断言覆盖 UI、API、DB、截图（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-ASK-001`：Hardware User 在 `/knowledge`（仅 API 模式）打开问知识库入口进入小泽，并以确定性 SSE 运行证明 `knowledge.search` 落地与引用深链，断言覆盖 UI、API（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-INDEX-001`：Admin 在 `/knowledge-admin` 查看逐条目索引健康与检索模式横幅，执行单条重试与全量重建，断言覆盖 UI、API、DB（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-DISTILL-001`：Hardware User 在 `/logs` 把已完成的日志分析结论沉淀为预填知识草稿，经深链交接到 `/knowledge` 草稿编辑器并发布，断言覆盖 UI、API、DB、审计（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-DISTILL-002`：Hardware Committer 确认 `/dts-reload` 运行结果没有草稿操作后，通过 API 把终态重载运行（已验证 / 不可验证 / 矛盾 / 失败）沉淀为带诚实结局措辞的预填知识草稿，经深链交接到 `/knowledge` 草稿编辑器并发布（条目保存 `source_reload_run_id`），断言覆盖 UI、API、DB、审计（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-ADMIN-001`：Admin 经确定性小泽审批流创建 Agent 知识草稿后，在 `/knowledge-admin` 的 Agent 草稿发布队列审阅（创建人、会话来源、来源分析链接）、发布其一并归档拒绝其一，断言覆盖 UI、API、DB、审计（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-REC-001`：Hardware User 在 `/logs` 查看已完成分析的「相关知识」区块（仅已发布条目、引用深链进入 `/knowledge`、草稿与归档永不出现），断言覆盖 UI、API、DB（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-XREF-001`：Hardware User 在 `/knowledge` 分页搜索并管理精确 Definition 引用，增删幂等且有审计；Software User 在 1440x900 通过 Knowledge 引用只读浏览 Definition，保留截图证据；Admin 在现有参数页面按精确身份反查并返回知识条目，草稿与已归档条目永不出现；同一 Definition 合法转为 deprecated 后引用与「已废弃」徽章存续。旧 Spec 历史保持独立、可读及可授权移除，新引用返回拒绝。断言覆盖 UI、API、DB、审计；使用Software User 在 1440x900 通过 Knowledge 引用打开只读 Definition 页面，管理员导航仍有效，并保留截图证据。非超级用户 API LOGIN，生命周期 producer 为专用 pre-regime 安装，未证明线上激活或已部署 deprecated 作者入口（`e2e/acceptance/knowledge-canonical-definition.acceptance.spec.ts`）。
- `KB-ARCHIVED-REFERENCE-CORRECTION-001`：平台超级管理员在 `/knowledge-admin` 增删精确的目录定义关联，验证越权拒绝、幂等、原修订、检索排除和操作审计。记录 UI、API、审计和截图（`e2e/acceptance/business-record-corrections.acceptance.spec.ts`）。
- `PARAM-HOME-001`：PC 1440×900 下，Admin 在 `/parameter-home` 加载 dashboard summary/hotspots API，并切换页面内时间窗口与热榜维度，同时保持现有 Xiaoze 悬浮球不遮挡 dashboard 内容（`e2e/acceptance/parameter-home.acceptance.spec.ts`）。
- `DEBUG-ADMIN-001`：Admin 在 `/debugging-admin/nodes` 通过 API mode 完成调试节点新增、编辑、禁用/恢复、HDC/ADB binding 维护，以及节点、binding、operation 历史的级联永久删除，并下载完整节点目录文件、上传该文件预览并确认合并、重新读取与重新导出，断言覆盖 UI、API、DB 和 audit。
- `DEBUG-ADMIN-846-CAPACITY`：Admin 导出全量节点目录，预览 2,001 节点 / 501 模块的文件，在一次事务内导入并在重新读取与再导出后核对语义一致，断言覆盖 API、DB 与 audit。
- `DEBUG-ADMIN-846-VIEWPORTS`：Admin 在三档视口下打开导入预览弹窗，核对布局、确认可达性与差异渲染，断言覆盖 UI 与 API。
- `DEBUG-ADMIN-846-GUARD`：Admin 与只读用户经公开 API 验证预览摘要校验、原始文档拒绝、跨角色权限、20 MiB 容量上限与导入中途失败回滚，断言覆盖 API 与 DB。
- `XIAOZE-PERCEPTION-001`：Admin 在 `/parameters` 向小泽提问，验收基于页面上下文与感知工具的只读 grounded 回答（`e2e/acceptance/xiaoze-perception.acceptance.spec.ts`）。
- `XIAOZE-PERCEPTION-AUTHZ-001`：Guest 用户询问无权限项目时，小泽返回安全非数据回答，不泄露越权内容。
- `XIAOZE-POPUP-MOVE-001`：Admin 在 `/parameters` 关闭态拖动悬浮球、展开态整体移动悬浮球和非模态弹窗，并继续覆盖缩放、复位、恢复、业务页面操作和切换；手机保持全屏，自动化归属 `e2e/acceptance/xiaoze-popup-layout.acceptance.spec.ts`。
- `XIAOZE-ACTION-APPROVE-001`：Admin 批准小泽参数变更。共享 CI 验收库走 `e2e/acceptance/xiaoze-action.acceptance.spec.ts`（canonical Catalog Binding id + DTS cell）。
- `XIAOZE-APPROVAL-EXEC-FAIL-001`：批准后工具执行失败时，用户应看到中文失败气泡、线程仍可继续，且「新对话」清掉 CopilotKit pending interrupt。浏览器自动化待补（`coverage: future`）；阻断证明是图与 AG-UI 装配测试。
- `XIAOZE-PLAN-MULTISTEP-001`：Admin 在 `/parameters` 完成多步计划并经批准 resume，验收 checkpoint 恢复与执行结果报告（`e2e/acceptance/xiaoze-planning.acceptance.spec.ts`）。
- `XIAOZE-PROACTIVE-001`：opt-in 主动建议在启用时出现、为只读且受 authz 限制；关闭时不出现（`e2e/acceptance/xiaoze-planning.acceptance.spec.ts`）。
- `MOD-TREE-PARAM-001`：Admin 在 `/parameter-admin` 创建嵌套参数模块、将参数挂到子模块，并按父模块筛选时包含子树（`e2e/acceptance/hierarchical-modules.acceptance.spec.ts`）。
- `MOD-TREE-PARAM-002`：Admin 移动参数模块到新父节点，循环移动返回 409（`e2e/acceptance/hierarchical-modules.acceptance.spec.ts`）。
- `MOD-TREE-DEBUG-001`：Admin 在 `/debugging-admin/nodes` 创建嵌套调试节点模块，父模块筛选包含子模块节点（`e2e/acceptance/hierarchical-modules.acceptance.spec.ts`）。
- `MOD-TREE-AUTHZ-001`：Hardware User 不能变更模块树；Admin 删除仍含子模块的模块时返回 409；删除已有参数的叶模块时返回 204，保留规范 Placement 并将模块归属设为 unset，同时保留参数 Binding 和值。覆盖 API 与数据库断言（`e2e/acceptance/hierarchical-modules.acceptance.spec.ts`）。
- `MOD-ATTR-QUEUE-001`：Admin 在 `/parameter-admin` 浏览未分类 compatible 队列，忽略/恢复并写审计（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `MOD-ATTR-CLASSIFY-001`：Admin 归类 compatible 时预览影响并按范围应用（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `MOD-ATTR-BULK-001`：Admin 批量勾选 compatible 归入同一业务分类（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `MOD-ATTR-TREE-001`：Admin 在模块归属树执行按 kind 分级的操作（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `MOD-ATTR-IMPORTANCE-001`：Admin 在业务分类设重要性并确认继承到工作台筛选（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `MOD-ATTR-CREATE-KIND-001`：Admin 在归属树按类型新建空模块并确认父级规则与未实测标记（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PLAT-ROLE-001`～`003`：已清除的平台控制台入口、平台超级管理员授予与跨租户边界（`permissions-matrix.acceptance.spec.ts` 自动化）。
- `DRV-PROMOTE-001`～`004`：旧晋升队列、遮蔽/晋升展示与平台覆盖拒绝编写的历史要求（历史补充证据）。
- `DRV-PROMOTE-005`：控制台清除后不发起历史晋升查询，已删除接口返回 404（`issue897-canonical-modules.acceptance.spec.ts` 自动化）。
- `SPEC-DEPRECATE-001` / `SPEC-RESTORE-001` / `SPEC-EDIT-DIFF-001`：定义软废弃/恢复/编辑 diff（future）。
- `IDMAP-NEWID-001` / `IDMAP-HISTORY-001` / `IDMAP-REOPEN-001`：身份映射三态与历史（future）。
- `MOD-QUEUE-RESTORE-001` / `OVERLAY-RETIRE-001` / `MOD-ATTR-SORT-001`：未归类恢复、停用解析影响、模块排序（future）。
- `DRV-REG-001`：Admin 上传前登记驱动并在树上看见未实测与解析覆盖徽标（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `DRV-REG-002`：Admin 从队列或模块树认领未登记驱动并使 origin 变为 curated（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `DRV-REG-003`：Admin 上传 DTS 后确认摘要报告已登记与新未登记 compatible（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `DRV-REG-004`：编辑驱动性质/基数；组织 Admin 不能改平台主体；platform-admin 编辑进入组织审计；singleton 仅刷新发布阻断（`e2e/acceptance/parameter-topology.acceptance.spec.ts`；服务端单测已覆盖；playwright-cli 证据 `work/ui-checks/attribution-deferred/`；阻断 Playwright 等 TD-079）。
- `DRV-REG-005`：设置注册默认业务分类并「从注册回放放置」；auto 重挂、curated 冻结（单元/mock + playwright-cli 证据 `work/ui-checks/attribution-deferred/`；阻断 Playwright 等 TD-079）。
- `DRV-SCHEMA-001`：Admin 配置并激活组织级解析，覆盖徽标变为「组织级解析覆盖」（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `DRV-SCHEMA-002`：仅叠加层声明的 compatible 上传后类型化绑定（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `DRV-SCHEMA-003`：钉扎已覆盖时拒绝激活叠加层（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `DRV-SCHEMA-004`：激活时就地升级 provisional，无需重传（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-FILE-UPLOAD-001`：Admin 在 `/parameter-admin/projects` 上传参数文件并列出文件与版本（`e2e/acceptance/parameter-files.acceptance.spec.ts`）。
- `PARAM-FILE-SYNC-001`：Admin 手动来源同步参数文件，生成有序且绑定证明的候选，审核人批准前不改变任何 Catalog 值（`e2e/acceptance/b906-manual-sync-ui.acceptance.spec.ts`）。
- `PARAM-FILE-RESOLVE-001`：Admin 在候选页裁决 file/UI 草稿来源冲突，保留文件值或 UI 草稿值（`e2e/acceptance/b906-canonical-conflict-decision.acceptance.spec.ts`）。
- `PARAM-FILE-ROLLBACK-001`：Admin 在配置工作台版本历史经确认框把某版本恢复为当前；插入新回滚指针版本且不倒带历史；操作者显示名而非原始用户 ID（单元/服务端 + playwright-cli `work/ui-checks/param-file-rollback/`；阻断 Playwright 等 TD-079）。
- `PARAM-SPEC-GOVERN-001`：Admin 检索 ingest 后的规格并决议审核任务（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- #1080 Q7 已退役 `PARAM-SPEC-VIEW-001`、`PARAM-SPEC-EDIT-001/002`、`PARAM-SPEC-IDENTITY-001/002` 的旧正向操作并从矩阵移除；它们不是暂缓的未来功能。`requirements.ts` 中既有的 `required=false` 条目仅保留历史 ID。保留测试、规范负责方及负向覆盖边界见[覆盖映射的 Q7 处置说明](browser-acceptance-coverage-map.md#1080-q7-正向需求退役)。规范操作及其断言不变，历史截图不作为当前证据。
- `PARAM-ADMIN-IA-001`：组织子导航两入口、定义管理内嵌审核、节点对应嵌套与旧路由重定向（单测覆盖；Playwright 标记暂缓）。
- `PARAM-TOPOLOGY-BROWSE-001`：融合工作台中的真实源/生效嵌套树、语义行、详情 shape/provenance 与 topology API 200（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-TOPOLOGY-EDIT-001`：drafts Schema 诊断、409 与编译失败关闭（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-CANONICAL-VALUE-WORKFLOW-001`：软件用户创建编辑／删除草稿、选择合格软件审核员，撤回／驳回／重提后由软件审核员单阶段批准；API、数据库和审计证明源文件原子生效，刷新及重启后绑定与历史保持一致（`e2e/acceptance/canonical-value-workflow.acceptance.spec.ts`）。旧 topology 操作 ID 及其断言保持独立。
- `PARAM-IDENTITY-MAP-001`：`open-mapping` 阻断 validate 与决议审计（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-IDENTITY-MAP-ADMIN-001`：PC 1440×900 下，Admin 在 `/parameter-admin` 决议身份映射任务，并通过受保护 re-resolve 更正已应用的选择，覆盖 UI、API、DB 与治理审计（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-CONFIG-PUBLISH-GATE-001`：真实工具链 validate 与 DB reload 持久化（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-ENABLE-GATE-001`：已自动化。结构属性闸门与迁移 finalize 驳回（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-ENABLE-VISIBLE-001`：已自动化。工作台不生效提示 + 拓扑 API enablement；`TopologyTree` 不在 `/parameters` 默认面上（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-ENABLE-TOGGLE-001`：已自动化。软件用户禁用节点时提供理由与确认，跟踪独立结构提交；实际指派的硬件／软件审阅者推进、拒绝并保留可信审计。保留 UI、API、数据库、审计和截图证据；覆盖 `/parameters`、`/parameter-submissions`、`/parameter-review`。最终源码应用不在范围内（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-ENABLE-GUARD-001`：已自动化。非标准 status 只读与二级确认（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PERM-GOV-001` / `PERM-USER-MGMT-001`：Admin 在 `/organization/members` 创建、更新或永久注销非本人账号；注销会级联清理账号自有数据并将历史用户引用置空，随后在 `/knowledge-admin` 与 `/parameter-review` 验证“已注销用户”归属；非 Admin 拒绝；`coverage: automated`。
- `PERM-USER-IMPORT-001`：组织管理员或平台管理员在 `/organization/members` 预检并原子导入本地用户、恢复结果和导出无密码报告；`coverage: conditional`。隔离的 local 认证环境验证界面、API、数据库、审计及截图；HMAC/OIDC 模式跳过本地密码流程。
- `ORG-ADMIN-RENAME-001`：Admin 在 `/organization` 改本组织显示名称，写 `organization-update` 审计；非 Admin `PATCH` 返回 403；`coverage: automated`。
- `PLAT-ROLE-002`：普通 Admin 在 `/organization/members` 看不到平台超级管理员授予控件，API 拒绝自授。

## Canonical Parameter definitions operations（#668 / OP-08）

本附录同步 `e2e/acceptance/operationMatrix.ts` 中已正式登记的 17 个 `coverage=automated` operation。每行都有完整 assertions，以及指向已存在 owner 文件的 `specFiles`。CatalogPage 已挂载；OP-08（#810）在本地 Catalog lane 上以可观察断言执行这些 ID。英文 companion 由 `npm run acceptance:operations` 生成。这是本地证据，不是 Hosted 或目标机证据。

| Operation ID | Priority | 状态 | Requirement | 路由/角色/交互 | 视口 | 必需 API / DB / audit / screenshot 证据 | Spec |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `PCAT-CATALOG-DISCOVER-001` | P0 | automated | PCAT-UI-01 | `/parameter-admin/specs`；全角色进入唯一目录 | 单 PC 1440×900 | catalog/list 200；current-release DB fingerprint；zero read mutation；PC entry/list screenshots | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-CATALOG-DEEP-LINK-001` | P0 | automated | PCAT-UI-02 | User/Org Admin；reload/Back/Forward opaque selection | 单 PC 1440×900 | pinned API/cursor；selected-ID DB；无 audit；restored-selection screenshots | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-DEFINITION-DETAIL-001` | P0 | automated | PCAT-UI-03 | User/Org Admin；选择 Subject/Definition/current+pinned revision | 单 PC 1440×900 | detail/revision API；owner/head DB；无 audit；PC pane/sheet screenshots | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-DEFINITION-COLLECTION-001` | P0 | automated | PCAT-UI-16 | Org Admin；完整集合分页、模块子树过滤、清除过滤、按需打开历史 | 单 PC 1440×900 | release-bound list API；filtered count DB；无 read mutation audit；collection/history screenshots | `e2e/acceptance/parameter-catalog-definitions.acceptance.spec.ts` |
| `PCAT-DEFINITION-LIFECYCLE-001` | P0 | automated | PCAT-UI-17 | Org Admin；仅显示 publication-authorized 弃用/恢复动作；统一编辑器要求变更 key、明确项目清单与原因后才可预演身份纠错 | 单 PC 1440×900 | publication-surface API；定义与迁移 fixture DB；无未授权 mutation audit；lifecycle/editor screenshots | `e2e/acceptance/parameter-catalog-definitions.acceptance.spec.ts` |
| `PCAT-REVIEW-RESOLVE-001` | P0 | automated | PCAT-UI-04 | Org Admin；ETag/release/idempotency 下 resolve 四种 variant | 单 PC 1440×900 | atomic API；Resolution/Registration/Placement/Proposal DB；success/refusal audit；前/确认/后截图 | `e2e/acceptance/parameter-catalog-governance.acceptance.spec.ts` |
| `PCAT-TIMELINE-001` | P1 | automated | PCAT-UI-05 | authorized reader；稳定分页 timeline | 单 PC 1440×900 | composite cursor API；pinned DB facts；无 read audit；timeline screenshots | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-READY-ACTIONS-001` | P0 | automated | PCAT-UI-06 | 全角色；对比 ready affordance 与 server denial | 单 PC 1440×900 | role API；denied DB unchanged；refusal audit；role screenshots | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-REGISTRATION-001` | P0 | automated | PCAT-UI-07 | Org Admin + negative roles；显式 default/parent 注册并 reload | 单 PC 1440×900 | release/idempotency API；one Registration/Placement DB；success/denial audit；choice/result screenshots | `e2e/acceptance/parameter-catalog-governance.acceptance.spec.ts` |
| `PCAT-CATALOG-STATES-001` | P0 | automated | PCAT-UI-08 | authorized reader；loading/error/四种 emptyReason | 单 PC 1440×900 | state APIs；fixture DB；零 mutation/audit；PC 各状态截图 | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-RETIRED-HISTORY-001` | P1 | automated | PCAT-UI-09 | reader/Admin negative；读 retired/deprecated 并尝试禁止 mutation | 单 PC 1440×900 | lifecycle API+409；retained DB；refusal audit；badge/disabled screenshots | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-CONFLICT-RECONFIRM-001` | P0 | automated | PCAT-UI-10 | Org/Platform Admin；触发四类 conflict 并保留输入重确认 | 单 PC 1440×900 | exact 409；no-partial DB；refusal/no-success audit；conflict screenshots | `e2e/acceptance/parameter-catalog-negative.acceptance.spec.ts` |
| `PCAT-LEGACY-LINK-001` | P0 | automated | PCAT-UI-11 | authorized/scope-hidden；mapped/410/409/404；`/parameters?parameter=:legacyId` 已归档提示 | 单 PC 1440×900 | status+headers；mapping-head/Archive/legacy migration evidence DB；所属组织可见提示且不进入编辑/提交，其他组织得到不可区分的 404；提示可关闭；PC screenshot | `e2e/acceptance/parameter-catalog-negative.acceptance.spec.ts` |
| `PCAT-AGENT-READONLY-001` | P0 | automated | PCAT-UI-12 | Agent；scoped read + 所有治理 mutation/spoof probe | 单 PC 1440×900 | guest 浏览器拒绝与真实认证 Agent→dispatcher→PG 分层记录；确定性 provider 不代表 live-model 质量；拒绝核对业务与审计 | `e2e/acceptance/parameter-catalog-negative.acceptance.spec.ts`；`server/modules/agent/xiaoze/catalogBoundary.integration.test.ts` |
| `PCAT-ADAPTER-PARITY-001` | P1 | automated | PCAT-UI-13 | 全角色；API/mock 重放相同 state/authority | 单 PC 1440×900 | real API digest；API-half DB/audit；mock no-extra-authority；paired screenshots | `e2e/acceptance/parameter-catalog-negative.acceptance.spec.ts` |
| `PCAT-RESPONSIVE-001` | P0 | automated | PCAT-UI-14 | reader/Admin；全 page/dialog/drawer layout+focus | 单 PC 1440×900 | critical API；DB/audit N/A；snapshot+screenshot；console/page/request failure=0 | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-GOVERNANCE-JOURNEY-001` | P0 | automated | PCAT-UI-15 | Org/Platform Admin + negative roles；完整 navigation/register/review/proposal/conflict/deep-link journey | 单 PC 1440×900 | request ledger；final DB；每个 mutation/refusal audit；checkpoint screenshots/trace/report/runtime pins | `e2e/acceptance/parameter-catalog-governance.acceptance.spec.ts` |

这些行现在是 registry 中的 automated 覆盖，并已在本地 Catalog lane 上以真实断言执行。planned/skip 不再满足这些 ID。`npm run acceptance:evidence` 要求每个 automated P0/P1 都有同一 full run/source/runtime 的 role、route、assertions、API、DB、audit、screenshots/artifacts、trace/report 和 reproduction steps。本地 OP-08 运行不是 Hosted 或目标机证据。

## 同类中文文档


## #847 新增操作（identity correction 成功路径）

`PCAT-DEFINITION-COLLECTION-001`、`PCAT-DEFINITION-LIFECYCLE-001`、`PCAT-IDENTITY-CORRECTION-001` 已在英文页登记。其中 `PCAT-IDENTITY-CORRECTION-001` 现在要求：在明确选择的授权项目清单与原因之外，还要在真实 API + 真实发布管理器上完整完成纠错（预览 → 执行 → 逐项目结果），并保证迁移后的取值保留 `.dts` 源位置、旧绑定/旧取值/旧定义不变。当前 #849/#853 验收只要求单一 PC 1440×900；以下 desktop/tablet/mobile 文件名是历史记录式证据，不再构成当前视口要求。自动化证据：`e2e/acceptance/parameter-catalog-definitions.acceptance.spec.ts`、`src/features/parameter-catalog-governance/DefinitionCorrectionDialog.test.tsx`、`server/modules/parameter-catalog-migration/provenance.integration.test.ts`；记录式真实浏览器证据：`work/ui-checks/847/correction-{form,preview,result}-{desktop,tablet,mobile}.png`。

- [docs/zh-CN/developer/README.md](README.md)
- [docs/zh-CN/developer/local-development.md](local-development.md)
- [docs/zh-CN/developer/environment-variables.md](environment-variables.md)
- [docs/zh-CN/developer/verification-matrix.md](verification-matrix.md)
- [docs/zh-CN/developer/user-operation-coverage-matrix.md](user-operation-coverage-matrix.md)
- [docs/zh-CN/developer/browser-acceptance-coverage-map.md](browser-acceptance-coverage-map.md)
