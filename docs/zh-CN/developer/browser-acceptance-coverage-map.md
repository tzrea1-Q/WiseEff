# 浏览器验收覆盖图

参数库 #1513 新增以下需求／操作。具体测试归属见各项；尚未完成的操作仍待实施及原生浏览器证据：

- `PARLIB-READ-001`：浏览全局定义、搜索三类主体并阅读确切修订历史。

- `PARLIB-SCOPE-001`：读取组织配置并验证项目写入权限没有扩大；测试归属 `e2e/acceptance/parameter-library-scope.acceptance.spec.ts`。

- `PARLIB-INSTANCES-001`：查看全部当前实例及准确的已配置项目／值数量。

- `PARLIB-FILTER-001`：筛选项目使用情况并查看无当前配置的项目；真实 API 浏览器验收归属 `e2e/acceptance/parameter-library-instances.acceptance.spec.ts`。

- `PARLIB-COMPARE-001`：查看初始确切基准，独立选择项目和实例，并查看保守的类型化对比；真实 API 浏览器验收归属 `e2e/acceptance/parameter-library-instances.acceptance.spec.ts`。

- `PARLIB-RETURN-001`：打开确切项目／配置集／Binding 并返回参数库上下文；真实 API 浏览器验收归属 `e2e/acceptance/parameter-library-instances.acceptance.spec.ts`。

- `PARLIB-SHARE-001`：复制选定的完整原始值；真实 API 浏览器验收归属 `e2e/acceptance/parameter-library-instances.acceptance.spec.ts`。

`MODULE-STRUCTURE-MIXED-001`：在 1440×900 下，管理员一次确认混合结构更新。测试文件为 `e2e/acceptance/module-structure-transfer.acceptance.spec.ts`。

`MODULE-STRUCTURE-LIFECYCLE-001`：在 1440×900 下，管理员审阅批量根主体登记、退役和恢复及受影响的项目绑定。测试文件为 `e2e/acceptance/module-structure-transfer.acceptance.spec.ts`。

`MODULE-STRUCTURE-DELETE-001`：在 1440×900 下，管理员审阅删除模块及子节点移动，并在提交失败后重试。测试文件为 `e2e/acceptance/module-structure-transfer.acceptance.spec.ts`。

`MODULE-STRUCTURE-COPY-001`：在 1440×900 下，管理员向非空目标组织复制模块时确认复用与新建。测试文件为 `e2e/acceptance/module-structure-transfer.acceptance.spec.ts`。

`MODULE-STRUCTURE-RECOGNITION-001`：在 1440×900 下，管理员通过真实 API 验证、审阅并恢复识别继承。测试文件为 `e2e/acceptance/module-structure-transfer.acceptance.spec.ts`。

> English: [English](../../developer/browser-acceptance-coverage-map.md)

这是日常开发文档，帮助开发者完成本地启动、环境配置、验证选择和验收覆盖判断。

## 使用方式

`MODULE-STRUCTURE-EXPORT-001`：在 1440×900 下，管理员在筛选生效时通过键盘下载完整结构和填写说明；数量与 PostgreSQL 一致，失败后可重试，普通查看者不能导出。测试文件为 `e2e/acceptance/module-structure-transfer.acceptance.spec.ts`。

`MODULE-STRUCTURE-IMPORT-001`：在 1440×900 下，管理员解决资料冲突、刷新过期预览，新增和移动模块、交换名称并重复导入，通过真实 API 确认回执。测试文件为 `e2e/acceptance/module-structure-transfer.acceptance.spec.ts`。

`ORG-OPERATING-LIFECYCLE-001`：在隔离的真实本地密码 API 模式、1440×900 下，以平台管理员、组织管理员、受邀编辑者、非参与者、离职和调动账号连续完成创建、邀请预设、明确项目授权、交接、调动、停用恢复及混合删除。实际文件故障后刷新页面仍能重试并收敛为最小回执；其他认证模式明确跳过本地密码流程，受控签名 OIDC 连续性另有独立证据。真实 API/worker SQL LOGIN、PostgreSQL、文件和本机 HTTP 回调另验停用期间暂停、恢复继续及新连接重试。文件为 `e2e/acceptance/organization-operational-lifecycle.acceptance.spec.ts` 和 `server/modules/users/organizationOperationalLifecycle.integration.test.ts`。

`ORG-MIXED-ERASURE-RECOVERY-001`：1440×900 API 浏览器确认四域混合组织删除，显示真实对象故障、继续清理并检查最小回执。真实 API/PostgreSQL、文件与独立检查点专项另行恢复已删除、失败两种旧备份，验证先落实删除状态、再开放访问；实际存储身份不符或归属未知时拒绝开放。现有升级包装测试核对队列、代理的开放顺序；整栈 MinIO/Redis 及目标主机恢复属于单独证据。文件为 `e2e/acceptance/organization-mixed-erasure.acceptance.spec.ts`、`server/modules/users/organizationMixedErasure.integration.test.ts` 和 `ops/self-hosted/scripts/upgrade-organization-erasure-recovery.test.ts`。

`ORG-PARAMETER-ERASURE-001`、`ORG-KNOWLEDGE-ERASURE-001`、`ORG-LOG-ERASURE-001`、`ORG-RUNTIME-ERASURE-001`：在 1440×900 的真实 API 模式组织目录中，分别确认项目参数文件、知识附件/索引、日志/排队分析、反馈文件/跨组织通知清理。每个专属浏览器文件覆盖真实故障和持久进度重试；真实 PostgreSQL 与实际存储专项另外覆盖共享引用、响应丢失、晚到生产者、检查点存储、设备连接和真实 HTTP 回调，不用单个浏览器操作代替这些后台证明。对应文件为 `e2e/acceptance/organization-{parameter,knowledge,log,runtime}-erasure.acceptance.spec.ts`。

`ORG-EMPTY-ERASURE-001`：通过影响预览和组织编号确认删除仅含管理数据的组织，立即撤销访问，在成员与组织消失后仍可读取独立进度并重试。未知归属仍阻止准入；最小回执不保留业务内容。`ORG-DELETION-PREVIEW-001`：只读查看与刷新明确组织的数量盘点、共享资源和备份边界，不把预览当作删除授权；普通管理员被拒绝。专属文件分别为 `e2e/acceptance/organization-empty-erasure.acceptance.spec.ts` 和 `e2e/acceptance/organization-deletion-preview.acceptance.spec.ts`。

`ORG-LIFECYCLE-001`：平台管理员在 1440×900 的真实 API 模式组织目录中确认停用与恢复，支持键盘操作和服务失败后重试；成员仍可查看资料，显示一条准确的只读提示，后台拒绝业务写入，恢复不启用单独停用的成员。专属浏览器文件为 `e2e/acceptance/organization-lifecycle.acceptance.spec.ts`；真实 PostgreSQL 文件为 `server/modules/users/organizationLifecycle.integration.test.ts`，另覆盖 SQL LOGIN、并发、任务收尾、机器访问、通知领取、Webhook、设备及已有数据升级。

`ORG-ACCOUNT-TRANSFER-001`：平台管理员在真实本地密码 API 模式、1440×900 的成员页预览源组织权限、凭据和待交接事项，明确配置目标组织角色，处理调动失败并重试。调动后旧会话和个人配对失效，原密码重新登录目标组织；源组织草稿、审核待办、历史署名及机器凭据保留。专属浏览器文件为 `e2e/acceptance/organization-account-transfer.acceptance.spec.ts`，真实 PostgreSQL 文件为 `server/modules/users/accountTransfer.integration.test.ts`。HMAC/OIDC 模式跳过本地密码交互，不作为本项本地登录验收。

`ORG-MEMBER-BRIDGE-CORRECTION-001`：在隔离的本地认证 API 通道，以 1440×900 检查邮箱输入错误、登录名大小写冲突，以及更正后成员与设备两端的重读。浏览器文件为 `e2e/acceptance/organization-resources.acceptance.spec.ts`，PostgreSQL 集成用例覆盖授权、历史归属和凭据连续性。

`ORG-OIDC-TRANSFER-001`：在隔离的受控 OIDC API 通道、1440×900 成员页预览所需组织声明，处理真实目标身份冲突，查看同步等待状态并重试失败的状态刷新；只有通过签名、组织声明和显式绑定校验的新登录才会完成同步。浏览器文件为 `e2e/acceptance/organization-oidc-transfer.acceptance.spec.ts`，真实签名认证及 PostgreSQL 文件为 `server/modules/users/oidcAccountTransfer.integration.test.ts`。其他认证通道跳过本条件用例；受控本地身份系统不代表部署身份系统验收。

`LOG-REGISTER-001`：Admin 在 1440x900 的技能工作区编辑寄存器位段与映射，预览粘贴表格的有效行及逐行拒绝原因后导入，往返 YAML，并选择常驻样例面板中的日志行查看位条数值与枚举含义。组件和 PostgreSQL 集成测试已覆盖；协调者执行浏览器走查，专属浏览器自动化尚待补充，不记为已完成的自动化浏览器覆盖。

`LOG-SKILL-CORRECTIONS-001`：平台管理员在 1440×900 的 API 模式下选择组织和技能，预览并更正源码版本标签和集成凭据名称，同时检查无权角色的页面行为。见 `e2e/acceptance/log-skill-corrections.acceptance.spec.ts`。

`PCAT-REGISTRATION-INITIALIZE-001`：组织管理员明确选择业务父分类和目标名称，在同一事务创建对应类型目标并登记主体。组件及真实 PostgreSQL 并发、租户隔离、失败回滚已有专项覆盖；专属浏览器写入与审计回执仍待补，不记为已完成的自动化浏览器覆盖。

`PROJ-ARCHIVE-001`：Admin 通过现有带鉴权、租户隔离和审计的项目状态接口确认归档或恢复为在研。默认清单收起已归档项目，通过状态筛选仍可访问；规范历史和现有读写权限保持不变。focused 组件/客户端覆盖见 `src/components/admin/ProjectAdminTable.test.tsx`、`src/components/parameter-admin-next/ProjectsOperationsPanel.test.tsx`、`src/infrastructure/http/parameterAdminClient.test.ts`；原有服务端状态/鉴权/审计契约见 `server/modules/parameters/projectAdminMutations.test.ts`。归档专属浏览器、数据库与审计验收仍待执行，未记为自动化浏览器覆盖。

- 本页和英文版是相互链接的独立文档；不要在同一篇文档里混写中文和英文正文。
- 命令、路径、环境变量、API 路径、角色名、状态名和脚本名称保持英文原样，避免复制时出错。
- 修改相关功能时，请同时更新英文版和中文版；如果只更新一侧，`npm run docs:check` 应阻止完成。
- 若中文页与源码、测试或英文页冲突，以源码、测试和当前英文页为准，并在同一变更中修正中文页。

## 关键阅读点

- 先确认该文档属于哪个决策面：developer。
- 阅读英文版中的完整细节、表格和命令，再用本页确认中文语境下的执行边界。
- 任何 target-environment readiness、pilot-ready、release-ready 结论都必须有真实目标环境证据，不能由本地 skip 代替。

## 当前覆盖重点

- `SHELL-FOOTER-001`：纳入范围的路由、两个有意保留的 `NoEntryPage` 与权限拒绝结果显示一个页面末尾版权/版本页脚及当前页反馈入口；首页仍只有一个 footer landmark；空白或非法联系方式隐藏，已配置 `https:`/`mailto:` 保持安全属性；认证、启动骨架、服务故障、下载交接与全高配置工作台保持原有排除边界（`e2e/acceptance/shell-navigation.acceptance.spec.ts`、`src/config/appFooterConfig.test.ts`、`src/components/common/AppFooter.test.tsx`、`src/App.test.tsx`）。
- `SHELL-DISCOVERY-001`：侧栏和首页发现面只提供 allowlist 上的工作流（第一次是参数管理和调试）；日志分析和知识库不在发现面，直达仍可用（单元测试 + `work/ui-checks/workflow-discovery/`）。
- `AUTH-RUNTIME-001`：API mode 浏览器运行时与本地 dev auth 契约一致。
- `AUTH-LOCAL-PASSWORD-001`：已登录本地用户在个人资料改密；当前会话保持，其它会话退出（单元测试；浏览器 e2e 为 planned）。
- `AUTH-LOCAL-ADMIN-RESET-001`：Admin 在 `/organization/members` 重置成员密码并吊销该用户全部会话（单元测试；浏览器 e2e 为 planned）。
- `AUTH-LOCAL-SELF-REGISTER-001`：关闭自助注册后认证页隐藏「注册」，API 拒绝 `POST /api/v1/auth/register`（单元测试；浏览器 e2e 为 planned）。
- `AUTH-LOCAL-BOOTSTRAP-HINT-001`：没有本地 Admin 时认证页显示 `npm run admin:bootstrap` 提示（单元测试；浏览器 e2e 为 planned）。
- `NOTIF-INBOX-001`：TopBar 通知铃铛可打开收件箱面板，且 `/api/v1/notifications` 与未读数 API 对当前用户可用（`e2e/acceptance/notifications.acceptance.spec.ts`）。
- `NOTIF-READ-001`：通知可通过后端 mark-all-read API 标记已读（`e2e/acceptance/notifications.acceptance.spec.ts`）。
- `PFB-SUBMIT-001`：活跃用户从侧边栏提交产品反馈，包含描述和可选截图；API 持久化，UI 展示成功提示（`e2e/acceptance/product-feedback.acceptance.spec.ts`）。
- `PFB-ADMIN-001`：Admin 在 `/feedback-admin` 列表打开详情，将反馈从 `open` 推进到 `in_progress` 再到 `closed`，并写入处理备注（`e2e/acceptance/product-feedback.acceptance.spec.ts`）。
- `PFB-CATEGORY-CORRECTION-001`：平台超级管理员在 1440×900 下更正所选组织的反馈处理分类，验证有效分类筛选和统计、原提交记录、拒绝越权写入及重复请求审计（`e2e/acceptance/business-record-corrections.acceptance.spec.ts`）。
- `PFB-AUTHZ-001`：非 Admin 无法访问产品反馈管理 API 或 `/feedback-admin` 页面（`e2e/acceptance/product-feedback.acceptance.spec.ts`）。
- `LOG-DOMAIN-001`：Admin 在 `/log-admin` 业务域治理区注册业务域（名称、描述、格式画像 JSON），上传时绑定该域，结论卡展示业务域标签（`e2e/acceptance/log-analysis.acceptance.spec.ts`）。
- `LOG-DEGRADED-001`：模拟 provider 故障后分析降级到规则引擎，结果显著标注「降级分析 · 规则回退」与 provider-unavailable 原因，绝不静默冒充完整分析（`e2e/acceptance/log-analysis.acceptance.spec.ts`）。
- `LOG-DOMAIN-KNOWLEDGE-001`：Admin 在 `/log-admin` 业务域治理区打开「知识条目」编辑器，仅能选择已发布的知识条目，保存关联集合（整组替换语义），变更落到 API、版本化链接与审计事件（`e2e/acceptance/log-analysis.acceptance.spec.ts`）。
- `LOG-SKILL-KNOWLEDGE-001`：**必需，浏览器证据待完成**。在 1440×900 API 模式下查看和取消草稿知识链接、搜索已发布条目、上传多份 Markdown 并创建知识草稿、保存链接，并检查无权限时的禁用原因。专用 `e2e/acceptance/log-skill-knowledge.acceptance.spec.ts` 已编写，但原生 Chromium 启动因 MachPortRendezvous PermissionDenied 失败，CUA 来源授权被用户明确拒绝，未取得浏览器交互或截图证据。组件测试为 `src/features/log-skills/KnowledgeSection.test.tsx`；实际检索修订来源由 PostgreSQL 集成测试断言，不是确定性浏览器模型证据。
- `LOG-FEEDBACK-INSIGHTS-001`：提交日志反馈后，`/log-admin`「分析质量」区按业务域 × 分析来源 × Prompt 版本聚合展示所选时间窗口内的有帮助率，数据来自 `GET /api/v1/logs/feedback-insights`（`e2e/acceptance/log-analysis.acceptance.spec.ts`）。
- `LOG-EVAL-DRAFT-001`：Admin 在已完成记录的抽屉中导出评测案例草稿：弹层展示脱敏清单，下载物为 schema 对齐的 `case.yaml`（realLog: true、deIdentified: false、rootCauseCategory TODO、预填证据行号/建议动作）与 `log.txt`（`e2e/acceptance/log-analysis.acceptance.spec.ts`）。
- `LOG-ARCHIVE-UPLOAD-001`：经上传对话框上传的 `.gz` 压缩日志由服务端解压并端到端完成分析，证据行号锚定解压后的文本行（`e2e/acceptance/log-analysis.acceptance.spec.ts`）。
- `LOG-DOMAIN-WEBHOOK-001`：Admin 在 `/log-admin` 业务域治理区配置结果 Webhook（https 或本地联调 URL、只写密钥仅显示末四位、启用开关，写 `log-domain-webhook-config` 审计）；域绑定分析完成后向接收端投递 HMAC 签名载荷（签名可验、不含原始日志内容），最近投递列表显示已送达尝试（`e2e/acceptance/log-analysis.acceptance.spec.ts`）。
- `LOG-DOMAIN-MODEL-001`：Admin 通过 `/log-admin` 域表单设置按域模型覆盖（placeholder 注明留空使用全局模型）；覆盖在域 API/DB 持久化、域列表可见，域绑定分析的报告 `model` 溯源记录该覆盖名（`e2e/acceptance/log-analysis.acceptance.spec.ts`）。
- `KB-READ-001`：组织成员在 `/knowledge` 浏览知识条目列表，搜索只命中 `published` 条目（draft 和 archived 不进检索结果），并打开已发布条目详情（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-EDIT-001`：编辑者创建 markdown 知识条目、发布、就地修订产生新的不可变修订，并把历史修订恢复为新修订（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-FILE-001`：编辑者经对象存储上传文件型知识条目，并在条目上看到文本提取状态（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-IMPORT-001`：批量导入组织的 Markdown、PDF 和 TXT 文档，查看报告、批量发布并检索；从定义页关联已有知识，再从相关知识返回已发布条目（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-ASK-001`：组织成员在 `/knowledge`（仅 API 模式）使用问知识库入口打开小泽；确定性小泽运行经 `knowledge.search` 落地回答并携带指向已发布条目的引用深链。浏览器部分覆盖入口与引用深链；确定性落地循环在 SSE API 层断言（与 `XIAOZE-PERCEPTION-001` 同模式），并由 `knowledge-grounding` eval 场景兜底——当前小泽完整浏览器循环尚无确定性浏览器验收（`e2e/acceptance/knowledge.acceptance.spec.ts`；`server/modules/agent/xiaoze/eval/scenarios.ts`）。
- `KB-INDEX-001`：知识管理员在 `/knowledge-admin` 查看逐条目检索索引健康（状态、失败原因、已索引修订）与诚实的检索模式横幅（语义 vs 仅全文），可单条重试或全量重建（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-DISTILL-001`：编辑者在日志分析结果页把已完成的分析结论一键沉淀为预填知识草稿（标题取自结论；正文由结论、影响、严重度、证据行引用与建议处置组装；条目上保存来源关联），经条目深链交接到 `/knowledge` 草稿编辑器审阅后发布（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-DISTILL-002`：编辑者确认 `/dts-reload` 运行结果没有草稿操作后，通过 API 把终态 DTS 重载运行（行为已验证 / 不可验证 / 行为矛盾 / 部署失败）沉淀为预填知识草稿（标题取运行目的 + 设备上下文；正文组装参数集基线 → 调试值、每参数验证结局、诚实陈述的运行终态、产物摘要与以运行为证据主体的内核日志摘录引用；条目上保存 `source_reload_run_id` 来源关联），经条目深链交接到 `/knowledge` 草稿编辑器审阅后发布（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-ADMIN-001`：经审批门控工具 `action.createKnowledgeDraft` 创建的 Agent 知识草稿（确定性小泽先中断、后批准——同 `XIAOZE-ACTION-APPROVE-001` 在 SSE API 层断言，另有 `knowledge-agent-draft` eval 场景兜底）进入 `/knowledge-admin` 的 Agent 草稿发布队列（含创建人、会话来源、来源分析链接）；审阅者发布其一、归档拒绝其一，Agent 草稿在发布前不进入检索（`e2e/acceptance/knowledge.acceptance.spec.ts`；`server/modules/agent/xiaoze/eval/scenarios.ts`）。
- `KB-REC-001`：已完成的日志分析记录展示由存储的结论/影响文本推导的「相关知识」区块：相关已发布条目带 `/knowledge?entryId=…` 引用深链出现，草稿与归档条目永不出现，区块诚实标注实际运行的检索模式，无相关条目时展示诚实空态（`e2e/acceptance/knowledge.acceptance.spec.ts`）。
- `KB-XREF-001`：通过分页搜索关联精确 Catalog Definition；添加/移除幂等且有审计，草稿与已归档条目对任何调用者都不进入相关知识，双向导航保留精确身份；同一 Definition 合法转为 deprecated 后引用与「已废弃」徽章存续。保留独立的旧 Spec 历史及授权移除，拒绝新建旧引用。Software User 在 1440x900 通过 Knowledge 引用打开只读 Definition 页面，管理员导航仍有效，并保留截图证据。非超级用户 API LOGIN 承载真实 Hardware User 编辑与 Admin 参数页面读取；生命周期 producer 使用专用 pre-regime 测试安装，不代表线上激活或已部署的 deprecated 作者入口（`e2e/acceptance/knowledge-canonical-definition.acceptance.spec.ts`）。
- `KB-ARCHIVED-REFERENCE-CORRECTION-001`：平台超级管理员在 1440×900 下更正所选组织的归档条目关联，验证拒绝越权写入、幂等、原修订、检索排除和操作审计（`e2e/acceptance/business-record-corrections.acceptance.spec.ts`）。
- `DEBUG-SIM-001`：模拟器用户先通过模块导航浏览节点子树，再完成读、写、回读不一致、回滚与审计路径，包含复杂 JSON 值元数据。
- `DEBUG-ADMIN-001`：API mode 下，Admin 新增、编辑、禁用/恢复、维护 HDC/ADB binding，并永久删除无历史引用的逻辑调试节点；同时验证有历史引用时的 `409` 保护路径，下载完整 v2 节点目录文件，回传该文件、在弹窗中预览合并分类并确认，再经 API 重新读取持久化节点并重新导出，证明该文件往返后为「不变」。这是确定性目录治理证据，不是 HDC 真机证据。
- `DEBUG-ADMIN-846-CAPACITY`：直接向 PostgreSQL 写入 501 个模块与 2,001 个节点（启用、禁用、归档、无绑定、仅 HDC、仅 ADB 与禁用 binding），经真实 API 导出、预览、原子导入与再导出保持一致：声明计数与对象集合相符，同一文件再次预览为「不变」，清空目标后一次事务导入全部 2,001 个节点，再导出的语义完全一致。该用例证明导出与导入容量对称，已越过原 500 模块 / 2,000 节点导入上限；不声明任何设备访问。
- `DEBUG-ADMIN-846-VIEWPORTS`：在 1440×900、768×1024、390×844 三档宽度下打开真实导入预览弹窗（连接真实 PostgreSQL 数据）：弹窗始终落在视口内，确认操作可见且可点击，分类计数与协议路径/访问模式/启用状态差异正常渲染，页面无横向溢出，取消可关闭弹窗，浏览器诊断记录无控制台或页面错误；每档宽度均附截图。
- `DEBUG-ADMIN-846-GUARD`：目录传输接口在已审阅目标被改动后拒绝过期预览摘要（409），拒绝缺少预览摘要的原始文档（400），拒绝只读用户的三类接口（403），对超过 20 MiB 约定的文档返回 413 且不写节点库，并在注入的导入中途 binding 失败时回滚全部模块、节点、binding 与导入审计，随后重试成功。
- `DTS-RELOAD-DEPLOY-001`：经假本地设备桥部署已校验的重载 overlay（mount / pushFile / trigger）至 `unverifiable`；浏览器证据 `work/ui-checks/285-*`。
- `DTS-RELOAD-KERNEL-001`：触发后内核日志采集保持为未判定证据；浏览器证据 `work/ui-checks/286-*`。
- `DTS-RELOAD-VERIFY-001`：触发成功后经 `debug.readNode` 核对绑定参数，升级为 verified/contradicted 或保持 unverifiable。验收 spec 仅断言无绑定路径（不调用 `debug.readNode`、保持 unverifiable）；升级判定由服务端测试断言。人工浏览器证据 `work/ui-checks/287-*`。
- `DTS-RELOAD-RESIDUE-001`：设备写后终端记录残留。验收 spec 断言残留已记录且可读；补偿性恢复运行与"仅成功时清除"规则由服务端测试断言。`e2e/acceptance/canonical-dts-reload.acceptance.spec.ts` 验证一键重启仅作用于匹配的 HDC 目标，并拦截目标不符及重复请求。
- `DTS-RELOAD-DEPLOY-HW-001`：真实 HDC 目标经已配对本地桥部署重载 overlay（条件覆盖，非阻塞）。
- `DTS-RELOAD-HANDOFF-001`：参数工作台把已选 binding 集带到 `/dts-reload?project=&bindingIds=`，工程师不必重搜；重载页过滤候选且不自动填入本轮托盘。自动化见 `e2e/acceptance/dts-reload-handoff.acceptance.spec.ts`。
- `DTS-RELOAD-PROMOTE-001`：对已验证或经确认的不可验证普通重载运行，通过 API 把所选已存调试值写成 `parameter_drafts` 后停止；不创建变更请求。自动化见 `e2e/acceptance/dts-reload-promote.acceptance.spec.ts`。
- `BRIDGE-WIN-001`：`/node-debugging` 的 Windows 优先本地 Bridge 面板可覆盖缺失安装、未配对、未启动、在线无设备与在线目标状态，并展示同源 Windows 下载入口。
- `BRIDGE-TOOLS-001`：Bridge 已连接但 `tools.adb.available: false` 时，Step ③ 显示缺少 ADB 与 **安装调试工具** CTA（非「Bridge 未安装」）。覆盖：`src/NodeDebuggingPage.test.tsx`。
- `PARAM-HOME-001`：PC 1440×900 下，`/parameter-home` 通过 `ParameterDashboardRepository` 加载 summary/hotspots API 数据，支持页面内时间窗口与热榜维度切换，并保持现有 Xiaoze 悬浮球不遮挡 dashboard 内容（`e2e/acceptance/parameter-home.acceptance.spec.ts`）。
- `PARAM-ADMIN-003`：PC 1440×900 下，Admin 项目 DataTable 在 URL 的 `q`/`status`/`sort` 经刷新、`popstate`、后退与前进后保持，支持搜索/筛选/排序、分页、键盘进入行及隔离的编辑/删除操作，页面不横向溢出。自动化见 `e2e/acceptance/parameter-admin-projects.acceptance.spec.ts`。
- `PROJ-REVIEW-ROLES-001`：管理员通过 `/parameter-admin/projects/:projectId/review-roles` 深链进入项目权限，搜索成员并确认变更硬件审核权限和软件权限。单元测试覆盖冲突处理和仅重试未保存的修改。自动化见 `e2e/acceptance/project-review-roles.acceptance.spec.ts`、`src/features/organization/ProjectPermissionDialog.test.tsx`、`server/modules/users/projectWorkflowRoles.integration.test.ts`。
- `PROJ-REVIEW-READINESS-001`：参数工作台检测三个角色池完备性；角色缺失时精准阻止提交并保留草稿，为 Admin 显示配置入口，非 Admin 提示联系管理员。自动化见 `e2e/acceptance/project-review-roles.acceptance.spec.ts`。
- `PARAM-INIT-WIZARD-001` 选择来源和参数，确认后在同一事务中完成创建与复制。见 `e2e/acceptance/issue902-canonical-initialization.acceptance.spec.ts`。
- `PARAM-INIT-EMPTY-001` 创建空项目，验证项目直接在研、没有绑定和初始化审批。见 `e2e/acceptance/organization-project-scope.acceptance.spec.ts`。
- `PARAM-INIT-REVIEW-001` 创建独立配置副本并确认可立即使用。见 `e2e/acceptance/shared-dtsi-project-copy.acceptance.spec.ts`。
- `PARAM-INIT-REJECT-001` 来源过期时创建回滚，重新预览后可重试。见 `e2e/acceptance/shared-dtsi-project-copy.acceptance.spec.ts`。
- `PARAM-INIT-LOCK-001` 普通参数变更直接进入业务校验，旧审批接口已退役。见 `e2e/acceptance/parameter-initialization-lock.acceptance.spec.ts`。
- `PROJ-OPS-001`：已被 `PROJ-CONFIG-CUTOVER-001` 取代——PC 1440×900 下旧深链重定向到等价配置工作台上下文；未知项目 ID 仍显示 not-found（`e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`；页面/cutover 单测）。
- `PROJ-CONFIG-PRIVATE-SHARED-001`：Admin 独立发布私有源码，再显式预览、取消、确认精确共享引用转换；当前资源停用会拒绝应用并保留输入，转换保留文件版本及 Binding 身份，并在 1440×900、1280×800 检查只读共享来源。见 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts` 与 `sharedConversionHttp.integration.test.ts`。
- `PROJ-OPS-002`：已被 `PROJ-CONFIG-READ-001` / `PROJ-CONFIG-CUTOVER-001` 取代——PC 1440×900 工作台布局无截断、无页面级横向溢出。
- `PROJ-OPS-003`：已被 `PROJ-CONFIG-BASELINE-001` / `PROJ-CONFIG-OPS-001` / `PROJ-CONFIG-CONFLICT-001` 取代——PC 1440×900 下基线、成员与冲突确认均在工作台源码上下文中完成。
- `PROJ-CONFIG-READ-001`：PC 1440×900 下，Admin 从项目清单进入规范项目配置路由，优先恢复有效 URL 配置集、否则确定性选择默认配置集；树区分成员/未编组文件并展示角色与活跃版本身份，经 API ports 读取选中活跃 DTS 源码；源码主导的树、检查器与任务 sheet 以及空/加载/失败恢复状态均可用（`e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`；组件/端口/服务端测试；证据见 `work/ui-checks/project-configuration-workbench-readonly/`）。
- `PROJ-CONFIG-SOURCE-001`：在开关后的配置工作台中，Admin 选择节点/属性以滚动并高亮源码 span，执行按文件分组的统一搜索并可跨文件跳转且保留配置集上下文，恢复 `node`/`property`/`sourceMode` 深链，树与源码独立加载/重试，并使用不覆盖浏览器快捷键的键盘搜索/下一结果/行跳转/焦点（`e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`；组件/port/服务端测试；`work/ui-checks/project-configuration-workbench-source-nav/`）。
- `PROJ-CONFIG-INSPECT-001`：在开关后的配置工作台中，Admin 检查配置集/文件/节点/属性上下文，沿检查器回退并保留源码选择，浏览不可变文件历史并按版本下载，进入历史/unified/side-by-side 源码模式且退出后恢复，区分工作配置/文件版本/候选占位/发布基线身份，并在源码画布仍 ≥640px 时使用叠层或常驻检查器（`e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`；组件测试；`work/ui-checks/project-configuration-workbench-inspector-history/`）。
- `PROJ-CONFIG-CANDIDATE-001`：在开关后的配置工作台中，Admin 上传候选、在候选源码/检查器中审查文本与结构影响、覆盖/冲突/阻断，放弃 ready/blocked/failed 候选，并证明工作配置与配置集成员不变（`e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`；组件测试；`work/ui-checks/project-configuration-workbench-candidate-upload/`）。
- `PROJ-CONFIG-EDIT-001`：在开关后的配置工作台中，Admin 选中可编辑属性打开类型化检查器，会话变更与树/装订线共享属性身份，在共享预 cutover 验收库上经 `submitStructuredEdits` 校验并部分提交，源码画布保持只读；权限不足或提交失败时草稿保留由组件/端口测试覆盖（`e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`；组件/端口测试；`work/ui-checks/project-configuration-workbench-structured-edit/`）。
- `PROJ-CONFIG-DRAFT-001`：在开关后的配置工作台中，Admin 的会话草稿按用户/组织/项目/配置集/文件/基线作用域可恢复；基线匹配时刷新后还原，基线过期时仍可检查但阻断校验/提交（e2e 以 localStorage 改写 base 证明），退出登录清空；脏草稿离开经 ConfirmDialog；跨用户隔离由组件/存储测试覆盖（`e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`；组件/存储测试；`work/ui-checks/project-configuration-workbench-session-drafts/`）。
- `PROJ-CONFIG-ACTIVITY-001`：在开关后的配置工作台中，Admin 从命令栏打开活动检查器（无常驻审计横幅），以产品用语阅读项目范围服务器审计投影，可定位事件恢复工作台上下文或优雅失败，变更 toast + 时间线刷新，并保持叠层/常驻检查器行为（`e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`；组件测试；`work/ui-checks/project-configuration-workbench-activity-timeline/`）。
- `PROJ-CONFIG-ACTIVATE-001`：在开关后的配置工作台中，Admin 对既有/新文件 ready 候选做影响确认后以 expected-current-version CAS 激活；过期基保留工作配置并要求重算；blocked/failed/abandoned/stale 不可激活（`e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`；组件/集成测试；`work/ui-checks/project-configuration-workbench-candidate-activation/`）。
- `PROJ-CONFIG-OPS-001`：在开关后的配置工作台中，Admin 创建/配置配置集（含校验与重名处理）、以角色与顺序增删成员并经 ConfirmDialog 确认影响范围、未编组文件保持在工作配置/发布就绪度之外直至编入、手动同步写入任务证据、从命令栏导出配置集；空配置集给出聚焦的上传/编入路径且不自动激活；非管理员拒绝变更但保留只读上下文（`e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`；组件测试；`work/ui-checks/project-configuration-workbench-file-config-ops/`）。
- `PROJ-CONFIG-CONFLICT-001`：Admin 在规范候选页裁决 file/UI 草稿来源冲突，两侧等权结果冻结进被审核的请求（`e2e/acceptance/b906-canonical-conflict-decision.acceptance.spec.ts`；组件/集成测试；`work/ui-checks/project-configuration-workbench-conflict-arbitration/`）。
- `PROJ-CONFIG-READINESS-001`：PC 1440×900 下，在开关后的配置工作台中，Admin 看到服务端发布就绪摘要；Issues 坞列出有序阻断/警告与 remediation；选中打开源码证据；阻断/不可用/过期或本机会话脏时创建/发布失败关闭；前端不用客户端计数发明权限（`e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`；组件/集成测试；`work/ui-checks/project-configuration-workbench-release-readiness/`）。
- `PROJ-CONFIG-BASELINE-001`：PC 1440×900 下，在开关后的配置工作台中，Admin 创建不改源文件的草稿基线快照，在统一/并排源码模式对比，确认警告后带影响确认发布并刷新 tip，恢复时预览 blast radius 且不改已发布 tip，并刷新就绪（`e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`；组件/集成测试；`work/ui-checks/project-configuration-workbench-release-baselines/`）。
- `PROJ-CONFIG-REVISION-GATE-001`：Admin 经拓扑接缝列出所选配置集的真实配置修订、选择列表中的 id（不发明教学兜底 id）、运行修订校验；当校验返回 `requiresConfirmation` 时，发布基线 ConfirmDialog 须勾选确认才能继续（工作台/session/mock/HTTP/服务端单测；playwright-cli 证据 `work/ui-checks/td-057-config-set-revision-gate/`；阻断 Playwright 等 TD-079）。
- `PROJ-CONFIG-CUTOVER-001`：PC 1440×900 下旧 `/files` `/config-sets` `/structure` `/conflicts` 深链重定向到等价工作台上下文并保留焦点；新链接只使用 `/configuration`；集成切换不丢失能力；自动化归属 `e2e/acceptance/project-configuration-workbench.acceptance.spec.ts`；证据见 `work/ui-checks/project-configuration-workbench-cutover/`。
- `PARAM-ADMIN-DIALOG-001`：参数后台弹窗（项目编辑、项目删除、治理确认框）打开时焦点进入弹窗、Tab 不会离开、Escape 只关闭最上层、关闭后焦点回到触发元素、按下在内松开在外不关闭，并且 portal 渲染后仍保留参数后台的按钮与动作条样式（`src/components/common/ModalDialog.test.tsx`、`src/components/common/ModalDialog.styles.test.ts`；证据 `desktop-project-edit.png`、`desktop-project-delete.png`）。
- `PARAM-ASSIGNEE-001/002`：binding-centric 提交面板的三类可见处理人下拉框默认选择项目作用域内的活跃合格用户，并精确排除 inactive、guest、仅 Admin 与角色不匹配用户（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-HAPPY-001`：在融合后的成熟 `/parameters` 工作台中检索语义 binding、查看本轮修改区、创建 typed draft、选择可见处理人并 submit，按真实角色 review 后执行 semantic merge/writeback、reload、持久化和审计闭环（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `XIAOZE-PERCEPTION-001`：小泽 P0 感知验收——基于页面上下文与只读感知工具回答有权限范围内的项目问题。
- `XIAOZE-PERCEPTION-AUTHZ-001`：越权项目问题返回安全、不泄露数据的回答。
- `XIAOZE-POPUP-MOVE-001`：桌面/平板用户可在关闭态拖动悬浮球，并在展开态让悬浮球和非模态弹窗整体移动；继续覆盖缩放、复位、刷新、业务页面操作和切换，手机保持全屏（`e2e/acceptance/xiaoze-popup-layout.acceptance.spec.ts`）。
- `XIAOZE-ACTION-APPROVE-001`：共享 CI 验收库由 `e2e/acceptance/xiaoze-action.acceptance.spec.ts` 覆盖（canonical Catalog Binding id + DTS cell；观察 `project_parameter_value_change_requests`，无已退役 semantic-identity 回退）。
- `XIAOZE-APPROVAL-EXEC-FAIL-001`：批准后工具执行失败时，聊天应出现中文 assistant 失败回合（`操作未能完成` + 原因），线程仍可用，「新对话」不被 pending interrupt 卡住。本切片以图与 AG-UI 装配测试为阻断门禁；浏览器路径需要陈旧工作版本 / overlay 夹具，登记为诚实的 `@acceptance-planned` 桩（`e2e/acceptance/xiaoze-action.acceptance.spec.ts`）。
- `XIAOZE-PLAN-MULTISTEP-001`：多步计划在批准后 checkpoint resume，并报告观察到的执行结果（`e2e/acceptance/xiaoze-planning.acceptance.spec.ts`）。
- `XIAOZE-PROACTIVE-001`：opt-in 主动建议为只读、受 authz 限制；关闭时不展示（`e2e/acceptance/xiaoze-planning.acceptance.spec.ts`）。
- `PERM-GOV-001` / `PERM-USER-MGMT-001`：`/organization/members` 的 Admin 成员治理与非 Admin 拒绝（`e2e/acceptance/permissions.acceptance.spec.ts`）。
- `PERM-USER-IMPORT-001`：隔离的本地认证 API 环境以 1440×900 预检并创建成员，在响应丢失和刷新后恢复原批次结果，导出无密码清单；其他认证模式跳过本地密码流程。测试位于 `e2e/acceptance/user-bulk-import.acceptance.spec.ts`、`e2e/acceptance/user-import-reports.acceptance.spec.ts` 和 `server/modules/users/userImport.integration.test.ts`。
- `ORG-ADMIN-RENAME-001`：Admin 在 `/organization` 改名 + 审计 + 非 Admin `PATCH` 403（`e2e/acceptance/permissions.acceptance.spec.ts`）。
- `MOD-TREE-PARAM-001`：Admin 创建嵌套参数模块、将参数挂到子模块，并按父模块筛选时包含子树（`e2e/acceptance/hierarchical-modules.acceptance.spec.ts`）。
- `MOD-TREE-PARAM-002`：Admin 移动参数模块到新父节点，循环移动被拒绝（`e2e/acceptance/hierarchical-modules.acceptance.spec.ts`）。
- `MOD-TREE-DEBUG-001`：Admin 创建嵌套调试节点模块，父模块筛选包含子模块下的节点（`e2e/acceptance/hierarchical-modules.acceptance.spec.ts`）。
- `MOD-TREE-AUTHZ-001`：非 Admin 不能变更模块树；删除含子模块或规范目录放置的模块返回 409（`e2e/acceptance/hierarchical-modules.acceptance.spec.ts`）。
- `MOD-ATTR-QUEUE-001`：未分类 compatible 队列只列非 scaffolding、未忽略项，并显示参数/项目数；忽略与恢复均写审计（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `MOD-ATTR-CLASSIFY-001`：归类时展示影响预览，确认后按范围应用并回收空未分类桶（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `MOD-ATTR-BULK-001`：勾选多个 compatible，一次确认归入同一业务分类（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `MOD-ATTR-TREE-001`：树操作按 kind 分级；实例不可删；重命名自动模块即纳入（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `MOD-ATTR-IMPORTANCE-001`：业务分类重要性被驱动组/实例继承并驱动工作台筛选（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `MOD-ATTR-CREATE-KIND-001`：归属树按类型新建空业务/驱动组/实例/逻辑节点（父级规则、驱动组必填 compatible、空 curated 未实测）（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PLAT-ROLE-001`～`003`：已清除的平台控制台入口、平台超级管理员授予和跨租户访问边界（`e2e/acceptance/permissions-matrix.acceptance.spec.ts` 自动化）。
- `DRV-PROMOTE-001`～`004`：旧 overlay 晋升/遮蔽历史要求（历史补充证据，见 `2026-08-01-governance-platform-closeout`）。
- `DRV-PROMOTE-005`：控制台清除后不发起历史晋升查询，已删除接口返回 404（`issue897-canonical-modules.acceptance.spec.ts` 自动化）。
- `SPEC-DEPRECATE-001` / `SPEC-RESTORE-001` / `SPEC-EDIT-DIFF-001`：定义软废弃/恢复/活性编辑 diff（已登记；Playwright 待跟进）。
- `IDMAP-NEWID-001` / `IDMAP-HISTORY-001` / `IDMAP-REOPEN-001`：身份映射新身份/历史/重开（已登记）。
- `MOD-QUEUE-RESTORE-001` / `OVERLAY-RETIRE-001` / `MOD-ATTR-SORT-001`：未归类恢复、overlay 停用影响、模块排序（已登记）。
- `DRV-REG-001`：上传前登记驱动；树上出现带解析覆盖徽标的未实测 curated 驱动组（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `DRV-REG-002`：从队列或模块树认领已观测未登记驱动，origin 变为 curated（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `DRV-REG-003`：DTS 上传后一次性摘要报告已登记匹配与新观测未登记 compatible（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `DRV-REG-004`：编辑 driverNature / instanceCardinality；组织 Admin 不能改平台主体；platform-admin 组织侧编辑进入组织审计；改为 singleton 仅刷新发布阻断任务（`e2e/acceptance/parameter-topology.acceptance.spec.ts`；单元/服务端已覆盖；playwright-cli 证据 `work/ui-checks/attribution-deferred/`；阻断 Playwright 等 TD-079）。
- `DRV-REG-005`：Admin 设置注册默认业务分类并执行「从注册回放放置」；auto 驱动组重挂，curated 冻结（`e2e/acceptance/parameter-topology.acceptance.spec.ts`；`ModuleEditDialog.test.tsx`；mock 仓储；playwright-cli 证据 `work/ui-checks/attribution-deferred/`）。
- `DRV-SCHEMA-001`：Admin 对解析未覆盖的驱动组配置并激活组织级解析，覆盖徽标变为「组织级解析覆盖」（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `DRV-SCHEMA-002`：仅组织叠加层声明的 compatible 上传后绑定类型化属性，且不进入未匹配审核（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `DRV-SCHEMA-003`：钉扎 schema 已覆盖时激活叠加层被拒绝并说明原因（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `DRV-SCHEMA-004`：激活叠加层时就地升级已有 provisional spec，无需重传（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-FILE-ADMIN-001`：Admin 上传项目参数文件、列出版本、手动来源同步生成待审核的证明绑定候选，并在 `/parameter-admin/projects` 打开参数文件面板（`e2e/acceptance/parameter-files.acceptance.spec.ts`）。
- `PARAM-FILE-CONFLICT-001`：Admin 在候选页裁决 file/UI 草稿来源冲突，可选择保留文件值或 UI 值（`e2e/acceptance/b906-canonical-conflict-decision.acceptance.spec.ts`）。
- `PARAM-FILE-ROLLBACK-001`：Admin 把历史文件版本恢复为当前（插入 `origin=rollback` 指针版本，不倒带历史），版本列表展示操作者显示名（工作台/mock/服务端单测；playwright-cli 证据 `work/ui-checks/param-file-rollback/`；阻断 Playwright 等 TD-079）。
- `PARAM-IMPORT-DTS-FULL-001`：完整 `.dts` 经 `parse-dts` 产出带 `@address` 的 module 路径；`/include/` 被拒绝；向导显示服务端解析提示（`e2e/acceptance/parameter-import-dts-td035.acceptance.spec.ts`）。
- `PARAM-IMPORT-REVIEW-META-001`：带 `reviewMetadata.skippedRows` 的导入预览写入 `batch-import` 审计 metadata（`e2e/acceptance/parameter-import-dts-td035.acceptance.spec.ts`）。
- `PARAM-ADMIN-IA-001`：组织子导航仅「参数定义管理」「模块管理」；定义管理内嵌匹配审核；节点对应嵌套于 specs 且在有任务时出现；旧 `/spec-review`、`/identity-mapping` 重定向并保留 query（单测 `parameterAdminOrganizationPath.test.ts`、`ParameterAdminNextPage.test.tsx`）。
- `PARAM-ADMIN-AUDIT-RECENT-001`：服务端已审计的 Admin 变更后，项目运营最近条带来自 `listAuditEvents` 的投影，不依赖本地 `PUSH_AUDIT_HINT`（单测 `parameterAdminRecentAudits.test.tsx`、`refreshParameterAdminRecentAudits.test.ts`；playwright-cli 证据见 `work/ui-checks/param-admin-audit-recent/`）。
- `PARAM-SPEC-GOVERN-001`：Admin 在 `/parameter-admin` 检索 ingest 后的规格（sc8562/mt5788 两个不同 `gpio_int`），打开详情并决议审核任务（含治理审计）（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-SPEC-VIEW-001`：依 #1080 Q7 退役旧 Effective/Governance 双视图正向需求；当前目录导航与 URL 身份由 `PCAT-UI-01/02/03/05` 独立覆盖（`src/features/parameter-catalog/CatalogPage.test.tsx`、`src/application/parameter-catalog/urlAnchor.test.ts`、`e2e/acceptance/parameter-catalog.acceptance.spec.ts`）。
- `PARAM-SPEC-EDIT-001`：依 #1080 Q7 退役旧 Spec 编辑往返需求；规范 Definition 修订/发布不是旧约束或示例值断言的等价替代（`src/features/parameter-catalog-governance/DefinitionEditorBody.test.tsx`、`src/features/parameter-catalog-governance/PublicationDialog.test.tsx`、`server/modules/parameter-catalog-api/legacy/specGovernanceRetirement.integration.test.ts`）。
- `PARAM-SPEC-EDIT-002`：依 #1080 Q7 退役旧 Spec 编辑器可达性需求；保留的 `src/components/common/ModalDialog.test.tsx` 和 `e2e/acceptance/parameter-catalog-definitions.acceptance.spec.ts` 中的 `PCAT-UI-17` 不证明已删除编辑器的三视口/FAB 契约。
- `PARAM-SPEC-IDENTITY-001`：依 #1080 Q7 退役旧 Spec 原地归属纠正需求；规范纠错要求身份变化、明确项目清单和原因（`src/features/parameter-catalog-governance/DefinitionEditorBody.test.tsx`、`server/modules/parameter-catalog-migration/guards.integration.test.ts`、`server/modules/parameter-catalog-api/legacy/specGovernanceRetirement.integration.test.ts`）。
- `PARAM-SPEC-IDENTITY-002`：依 #1080 Q7 退役旧零引用改键/碰撞需求；规范迁移的身份与源出处防护是独立义务（`server/modules/parameter-catalog-migration/guards.integration.test.ts`、`server/modules/parameter-catalog-migration/provenance.integration.test.ts`、`server/modules/parameter-catalog-api/legacy/specGovernanceRetirement.integration.test.ts`）。
- `PARAM-TOPOLOGY-BROWSE-001`：在融合 DTS 工作台中切换真实源树/生效树，选择嵌套上下文（`amba` → `i2c@FDF5E000` → `sc8562@6E`），搜索两个 `gpio_int` 语义行，并在成熟详情弹窗查看完整路径、raw 值、shape 和 provenance；topology API 必须 200 且含预期节点（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-TOPOLOGY-EDIT-001`：类型化 drafts 返回 Schema cell-count 诊断、过期 revision 返回 409，并对临时 Config Set 走 fail-closed 编译/工具链校验（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-CANONICAL-VALUE-WORKFLOW-001`：canonical 属性编辑／删除草稿经独立软件审核单阶段批准后生效，覆盖撤回／驳回／重提、源与历史持久化及 API 重启身份稳定（`e2e/acceptance/canonical-value-workflow.acceptance.spec.ts`）。这是 2026-09-21 owner 接受的 canonical 工作流回归，不替代旧 topology、编译、身份映射和发布门禁。
- `PARAM-IDENTITY-MAP-001`：未解决身份映射阻断 validate（`open-mapping`）；决议后清除阻断并写治理审计（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-IDENTITY-MAP-ADMIN-001`：PC 1440×900 下，Admin 在 `/parameter-admin` 决议身份映射任务，并通过受保护 re-resolve 安全更正已应用的选择（含候选证据与治理审计）（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-CONFIG-PUBLISH-GATE-001`：真实工具链 validate 在黄金/候选 Config Set 上成功（status=okay + vendor linux-bindings；不以 schema-failed 冒充成功）；刷新后 bindingId 与 provenance 从 DB 持久（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-ENABLE-GATE-001`：已自动化。结构属性（含 `status`）不产生规格审核任务、不阻塞候选晋级与迁移 finalize；存量结构任务以系统性原因驳回。证据为 disposable 拓扑运行时的 API+DB（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-ENABLE-VISIBLE-001`：已自动化。`/parameters` 工作台（`DtsParameterWorkbench`）在禁用父节点下的参数行显示「所属节点不可达」、在自身禁用节点行显示「所属节点已禁用」。本页不挂载 `TopologyTree`（`aria-label="生效拓扑树"`）；树模型证据为 `GET .../topology?view=effective` 的 `enablement.selfEnabled === false` / `reachable === false`。模块导航无启停徽标；选中带 enablement 的节点时可断言「节点启用」对话框（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-ENABLE-TOGGLE-001`：已自动化。禁用需理由与二次确认；结构草稿持久化后不改变当前 Binding，且独立于 canonical 参数值轮次。节点提交出现在活跃提交和实际指派审阅者的队列；指派的硬件／软件审阅者推进、拒绝并保留可信审计。拒绝后仍可跟踪节点提交；截图使用 1440x900 PC 视口。最终源码应用不在本操作范围内（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PARAM-ENABLE-GUARD-001`：已自动化。非标准 `status = "reserved"` 只读；二级覆盖入口「仍要修改」须显式确认后方可写入（`e2e/acceptance/parameter-topology.acceptance.spec.ts`）。
- `PCAT-UI-01`～`PCAT-UI-15`：CatalogPage 已挂载到 `/parameter-admin/specs`；本地 Catalog lane #810 上 15 个 ID 均有可观察断言（`e2e/acceptance/parameter-catalog.acceptance.spec.ts`、`parameter-catalog-governance.acceptance.spec.ts`、`parameter-catalog-negative.acceptance.spec.ts`）。这是本地证据，不是 Hosted/target 证据。

## Canonical Parameter definitions 替换登记（#668）

`PCAT-UI-01` 到 `PCAT-UI-17` 已在 `e2e/acceptance/requirements.ts` 以 `required=true` 登记。CatalogPage 已挂载到 `/parameter-admin/specs`。OP-08（#810）已把无条件 `test.skip` 和仅 `page.goto` 的用例换成可观察断言，并在本地 Catalog lane（`wiseeff_lane_810`）执行。下表状态是本地 automated 覆盖，不是 Hosted 或目标机证据。PCAT ID 未重新编号。

本 PCAT 登记表中的视口值描述复用参数 UI 在当前 #849/#853 验收中的单一 PC 执行配置；历史 #668/#847 收据以及无关的 publication/debugging 验收保持不变。

| Requirement ID | 状态 | 角色 | 路由/交互 | 视口 | 必需 API / DB / audit / screenshot 证据 | Acceptance owner |
| --- | --- | --- | --- | --- | --- | --- |
| `PCAT-UI-01` | automated | User、Org Admin、Platform Admin、Agent | `/parameter-admin/specs` 进入唯一 Parameter definitions；无 Effective/Governance peer | 单 PC 1440×900 | catalog/list 200；current-release DB projection；零读 mutation；PC 入口/列表截图 | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-UI-02` | automated | User、Org Admin | opaque Subject/Definition/release deep link 在 reload/Back/Forward 后恢复 | 单 PC 1440×900 | pinned cursor/detail API；selected-ID DB agreement；无 audit；恢复截图 | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-UI-03` | automated | User、Org Admin | 搜索/选择 Subject/Definition，查看 owner、current/pinned revision、usage、Registration/Placement | 单 PC 1440×900 | detail/revision API；owner/head DB；无 audit；PC pane 截图 | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-UI-04` | automated | Org Admin | 同页 Review Queue 选择合法 resolution 和显式 Placement，并提交一次 | 单 PC 1440×900 | ETag/release/idempotency API；Resolution+exact Registration/Placement/Proposal DB；成功/拒绝审计；前/确认/后截图 | `e2e/acceptance/parameter-catalog-governance.acceptance.spec.ts` |
| `PCAT-UI-05` | automated | authorized reader | Definition timeline 稳定分页 Catalog fact 与授权 History/Audit | 单 PC 1440×900 | composite cursor API；pinned DB facts；无读审计；timeline 截图 | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-UI-06` | automated | 全部表示角色 | ready 只展示授权动作并保留 release anchor | 单 PC 1440×900 | role API matrix；denied DB unchanged；必要 refusal audit；逐角色截图 | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-UI-07` | automated | Org Admin；其他角色 negative | unregistered Subject 仍可读，显式 `use-default`/`choose-parent` 注册并保留 ID | 单 PC 1440×900 | release/idempotency API；exactly-one Registration/Placement DB；成功/拒绝审计；选择/结果截图 | `e2e/acceptance/parameter-catalog-governance.acceptance.spec.ts` |
| `PCAT-UI-08` | automated | authorized reader | 区分 loading/error 和四个 emptyReason；stale-visible loading 禁写 | 单 PC 1440×900 | state API；fixture DB predicate；零 mutation/audit；PC 各状态截图 | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-UI-09` | automated | authorized reader；Org Admin negative | retired/deprecated 历史可读，禁止新动作 | 单 PC 1440×900 | lifecycle read + 409；retained DB history；refusal audit；badge/disabled 截图 | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-UI-10`（#847 停用：浏览器用例依赖已移除的「定义修订」面板） | automated | Org Admin、Platform Admin | release/ETag/parent/idempotency conflict 保留输入、刷新证据、要求重确认 | 单 PC 1440×900 | exact 409 reason；无 partial DB；durable refusal/no success audit；conflict 截图 | `e2e/acceptance/parameter-catalog-negative.acceptance.spec.ts` |
| `PCAT-UI-11` | automated | authorized + scope-hidden callers | `/parameters?parameter=:legacyId` 对所属组织显示可关闭且不可编辑的已归档提示；其他组织得到不可区分且不含迁移证据的 404；同时覆盖 legacy mapped redirect、410 gone、409 conflict、404 unknown/scope-hidden | 单 PC 1440×900 | Catalog resolution + 所属组织 workbench 410 + 其他组织 404；mapping-head/Archive/按租户隔离的 legacy migration evidence DB；必要 operator audit；已归档提示在 PC 1440×900 截图，且不进入编辑草稿并可关闭 | `e2e/acceptance/parameter-catalog-negative.acceptance.spec.ts` |
| `PCAT-UI-12` | automated | Agent | 按 invoking principal 只读，所有治理 mutation/spoof 被拒 | 单 PC 1440×900 | scoped reads + 403；零 DB mutation；trusted refusal audit；只读截图 | `e2e/acceptance/parameter-catalog-negative.acceptance.spec.ts` |
| `PCAT-UI-13` | automated | 全部表示角色 | API/mock 重放相同状态与权限，不得有 mock-only governance | 单 PC 1440×900 | real API digest；API-half DB；real-half audit/mock no-extra-authority；配对截图 | `e2e/acceptance/parameter-catalog-negative.acceptance.spec.ts` |
| `PCAT-UI-14` | automated | authorized reader | 单页/list/detail/timeline/queue/dialog 无重叠、溢出、隐藏动作或焦点问题 | 单 PC 1440×900 | critical API success；DB/audit 明确 N/A；snapshot+screenshot；console/page/request failure=0 | `e2e/acceptance/parameter-catalog.acceptance.spec.ts` |
| `PCAT-UI-15`（#847 停用其 Proposal 段：依赖已移除的「定义修订」面板） | automated | Org Admin、Platform Admin、ordinary/Agent negatives | 真实导航、搜索、详情、timeline、queue、registration、proposal、conflict、deep link、keyboard/focus | 单 PC 1440×900 | operation request ledger；final DB predicates；每个 mutation/refusal audit；checkpoint screenshots + runtime/trace/report pins | `e2e/acceptance/parameter-catalog-governance.acceptance.spec.ts` |

职责文件固定为：`e2e/acceptance/parameter-catalog.acceptance.spec.ts`（read/detail/timeline/state/responsive）、`e2e/acceptance/parameter-catalog-governance.acceptance.spec.ts`（Registration/Placement、Review、Proposal）、`e2e/acceptance/parameter-catalog-negative.acceptance.spec.ts`（concurrency、role spoof、legacy、mock parity、fail closed）。15 个 operation 已在 `e2e/acceptance/operationMatrix.ts` 以 `coverage=automated`、完整 assertions、exact owner `specFiles` 登记；`npm run acceptance:operations` 从该 source 生成英文矩阵。OP-08 本地 Catalog lane 证据不是 Hosted、目标机或 OP-09 切流证据。Hosted/target 声明仍须通过 `npm run acceptance:evidence` 的同一 full run/source/runtime 校验。

### 旧 operation disposition

#### #1080 Q7 正向需求退役

`PARAM-SPEC-VIEW-001`、`PARAM-SPEC-EDIT-001/002`、`PARAM-SPEC-IDENTITY-001/002` 已从当前操作矩阵移除，不再作为未来旧功能暂缓。`requirements.ts` 中既有的 `required=false` 条目及本页对应记录仅保留历史 ID 和处置状态；这些 ID 没有自动化或计划浏览器标记。上述保留/规范测试只负责各自的真实契约，不等价覆盖已删除的旧成功路径。现有规范操作 ID、测试归属、断言种类和检查器策略不变。

Q7 仍要求身份、关键属性、源出处和跨租户负向测试归入规范负责方。已填充的跨租户 Review 证据拒绝矩阵现归入 `server/modules/parameter-catalog-api/governance/reviewClosure.integration.test.ts`：获授权调用者提交跨组织、悬空、不一致或错误关联的证据时，经组装 API 拒绝，审核项保持开放，领域写入不变，并保留可信拒绝审计。保留的 410、拒绝审计和无 DML 套件与规范浏览器正向覆盖相互独立；历史截图不是当前验收证据。

| 旧 ID/表面 | launch disposition |
| --- | --- |
| `PARAM-SPEC-VIEW-001`、Effective/Governance peer、`PARAM-ADMIN-IA-001` | 被 `PCAT-UI-01/02/03/05` supersede；eligible exact Effective read 仅迁移期兼容，Governance/raw 立即 410 |
| `PARAM-SPEC-GOVERN-001`、`PARAM-IDENTITY-MAP-*`、`IDMAP-*` | active work 被 `PCAT-UI-04` typed Review Queue supersede；exact GET 可迁移期兼容，legacy resolve/reopen 410；旧自动化仅是 pre-cutover evidence |
| `PARAM-SPEC-EDIT-*`、`SPEC-EDIT-DIFF-001`、`SPEC-DEPRECATE-001`、`SPEC-RESTORE-001` | direct Catalog edit/lifecycle retired；改为 repository publication 或 Proposal intent |
| `PARAM-SPEC-IDENTITY-*` | in-place identity correction retired/410；迁移走 typed mapping，未来走 publication/proposal |
| `DRV-SCHEMA-*`、`OVERLAY-RETIRE-001`、`DRV-PROMOTE-*` | Organization overlay/promotion 立即 retired，无兼容 authoring |
| `DRV-REG-*`、`MOD-ATTR-*`、`MOD-QUEUE-RESTORE-001`、`MOD-ATTR-SORT-001` | registration/placement 被 `PCAT-UI-07/15` supersede；exact Placement 可 bounded read，module/schema structural writes retired |

## 同类中文文档


## #847 新增覆盖（PCAT-UI-16 / PCAT-UI-17）

`PCAT-UI-16`（定义集合工作区分页与真实计数，单 PC 1440×900）与 `PCAT-UI-17`（每行一个弃用/恢复动作 + 一个身份纠错动作）已在 `e2e/acceptance/parameter-catalog-definitions.acceptance.spec.ts` 覆盖。`PCAT-UI-17` 另要求纠错对话框在预览时携带 release pin 与幂等键、在 create/continue 上携带 `If-Match`，并完整走通成功路径：真实浏览器 + 真实 API + 真实发布管理器下，影响预览为 可迁移 1 / 被阻止 0，执行结果为 `completed`、项目"已完成"，迁移后的取值保留 `.dts` 源位置；当前 PC 要求为 1440×900，历史 `work/ui-checks/847/correction-{form,preview,result}-{desktop,tablet,mobile}.png` 仍保留但不作为当前 PC 要求（`work/` 不入库）。单元/集成证据：`src/features/parameter-catalog-governance/DefinitionCorrectionDialog.test.tsx`、`server/modules/parameter-catalog-migration/provenance.integration.test.ts`。

- [docs/zh-CN/developer/README.md](README.md)
- [docs/zh-CN/developer/local-development.md](local-development.md)
- [docs/zh-CN/developer/environment-variables.md](environment-variables.md)
- [docs/zh-CN/developer/verification-matrix.md](verification-matrix.md)
- [docs/zh-CN/developer/user-operation-coverage-matrix.md](user-operation-coverage-matrix.md)
- [docs/zh-CN/developer/browser-acceptance-coverage-map.md](browser-acceptance-coverage-map.md)
