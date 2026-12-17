# 安全基线

## 日志集成凭据（ADR-0048）

`wie_` bearer 解析为组织范围的集成主体，绝不成为用户 `AuthContext`。仅日志上传及读取凭据自身记录、报告、文件的白名单接受它；其他路由在处理器或领域读取前拒绝，包括仅供用户访问的推荐预览端点。绑定凭据不传选择字段时，显式使用绑定技能；选择冲突时返回 `403`。未绑定凭据不传选择字段时，对本组织已发布技能进行推荐。仅未绑定凭据可发送 `skillSelection: "generic"`，要求通用分析。绑定凭据请求通用分析返回 `403`，即使同时传入匹配的技能选择字段；冲突选择也返回 `403`。用户 bearer 解析保持不变。大小、速率、分析限制与用户上传一致。

密钥至少含 256 位随机性，服务器仅存哈希并用常量时间比较。明文仅在签发、轮换时返回一次，绝不进入日志、审计或持久存储。轮换立即替换旧密钥；撤销在下一请求生效，归档技能撤销其绑定凭据。生命周期写入要求 `logs:admin-domains`，与审计同事务。记录保存创建凭据且上传用户为空，上传审计为 `actor_type = integration`。要求人工发起的策略拒绝 integration。最近使用时间写入至多每分钟一次。

> English: [English](../SECURITY.md)

WiseEff 安全边界围绕身份、授权、审计、Agent tool governance、设备安全和数据隔离展开。

## 不可谈判项

- 前端权限检查只是 UX；后端写入必须执行权限校验。
- 生产写入必须产生审计证据。
- Agent 模型输出不能直接修改生产状态。
- 设备写入必须经过权限、校验、确认、快照和审计。
- 生产不能把 mock runtime 当业务数据源。

## 本地账号批量导入

导入要求可信的人类用户、本地认证、当前 `users:manage` 权限及目标组织访问权。预检令牌仅表示内容一致性，不是授权凭证。确认时重新核查操作者、组织生命周期、角色授予权限和全局用户名唯一性。普通组织管理员不能授予 `platform-admin`；导入不授予团队、项目或审核职责。

初始密码仅存在于所选工作簿及浏览器、请求的临时内存中，最终只将 salted `scrypt` 凭据哈希写入凭据表。预览、安全错误、审计、回执、报表及浏览器恢复存储不包含明文密码或密码派生的快速指纹。浏览器不持久化工作簿或逐行载荷。回执指纹只覆盖非敏感创建意图，重放已提交批次不会重置用户密码。读取回执要求原操作者仍有目标组织访问权；回执随组织生命周期保留，并纳入组织彻底删除清单。

工作簿解析前限制压缩文件大小、实际 ZIP 展开字节、条目和行数。输入及导出报表单元格使用字面文本，拒绝公式及非文本输入。API 请求体限制和服务端校验独立于浏览器校验。

## 当前认证基线

- `AUTH_MODE=development` 只用于本地开发和测试，`x-wiseeff-user` 不是生产身份边界。
- `AUTH_PROVIDER=oidc` 是目标自托管生产身份推荐路径。API 通过 discovery/JWKS 校验 OIDC token，再从 WiseEff PostgreSQL 加载有效用户、角色和权限。
- `AUTH_PROVIDER=local` 是 WiseEff 自有本地账号路径。密码只保存 salted `scrypt` 哈希；`auth_sessions` 只保存不透明 session token 的 SHA-256 哈希；`/api/v1/me` 仍从 PostgreSQL 重新加载激活状态、角色和权限。
- `AUTH_PROVIDER=hmac` 只用于本地 smoke/test，不是目标环境身份验收证据。
- 工作流角色边界的浏览器验收以 production auth mode + test-only HMAC token 运行，并为每个 actor 切换真实浏览器凭据。development `x-wiseeff-user` 注入或同一个 Admin token 不能作为 Hardware/Software Committer、Software User 的 UI 证据。
- 生产路由不能回退到 development user，也不能把 token role claim 当作最终授权来源。

OIDC token 必须包含身份和组织声明。只有当 token 包含 `email_verified=true` 时，WiseEff 才允许用 email 作为迁移期 fallback 绑定；否则只按稳定 `sub` 匹配。错误 issuer、错误 audience、过期 token、not-yet-valid token、无签名 token、签名错误或不支持的角色 id 都应被拒绝。

本地公开注册默认关闭，平台超级管理员可在组织目录中明确指定一个体验组织并开启入口；正式组织通过邀请或管理员添加成员。平台保存的设置优先于旧部署的 `AUTH_LOCAL_SELF_REGISTER` / `AUTH_LOCAL_REGISTRATION_ORGANIZATION_ID` 默认值。旧部署显式开启但未指定目标时仅保留 `org-chargelab`，不推断其他组织；目标缺失或不可接纳时拒绝注册。关闭入口保留已有成员和待审批申请，API 拒绝新的 `POST /api/v1/auth/register`，认证页隐藏「注册」。OIDC/HMAC 不开放本地密码注册。登录与注册共用进程内滑动窗口限流（`AUTH_LOCAL_AUTH_MAX_ATTEMPTS` / `AUTH_LOCAL_AUTH_WINDOW_MS`），超出返回 `RATE_LIMITED`（HTTP 429）。失败登录写入 `auth-event` / `login-failed`（用户名未知时 actor 与 target 可为 null）。当前用户改密会校验当前密码、更新 salted `scrypt` 哈希、保留本次会话并吊销其它会话；Admin 重置密码需要 `users:manage`，并吊销该用户全部会话。修改组织显示名称需要 `users:manage`，并写入 `organization-update` 审计。服务端会拒绝 Admin 自助注册；Hardware/Software Committer 注册申请会创建 inactive 账号、对应基础 User 角色和待审批申请，但不会发放 session token，在 Admin 启用前也不能登录。用户治理后台批准后会授予申请的 Committer 角色；按普通成员启用则拒绝提升、保留对应 User 角色。当前暂不支持邮箱验证，因此注册不能被当作邮箱域名归属证明或邀请接受流程。在 `NODE_ENV=development` 下，`db:seed:m0` 可为 ChargeLab 演示 persona upsert 固定 username 与仅限开发者的共用演示密码，便于本地按角色测 UI；非 development 的 seed 不得写入这些演示凭据，演示密码也绝不能用于生产或客户库。浏览器本地账号 token 当前保存在 `localStorage` 的 `wiseeff.localAuthToken`；需要 SSO、MFA、refresh-token rotation 或更强浏览器会话隔离的部署应使用 OIDC 或经过加固的反向代理/session 集成。

成员停用（含平台紧急停用）和删号，会在与审计相同的事务内撤销本地会话、未使用的配对码、设备代理及代理令牌。提交后处理请求的 API 进程断开连接并拒绝待完成 RPC；其他 API 进程在后续消息和心跳时核实数据库撤销状态。配对事务持有成员锁直至提交，避免并发停用漏掉新配对。组织机器集成凭据具有独立生命周期，不因创建人离职而撤销。重新启用不会恢复旧访问，本地成员需重新登录和配对。HMAC/OIDC 令牌的 `iat` 必须晚于持久化的撤销秒；撤销后缺少 `iat` 的令牌也拒绝，需身份系统签发新令牌。从未撤销过访问的成员仍兼容无 `iat` 令牌。Issuer、Audience、身份绑定与组织校验保持不变。

**owned 验收子进程与证据边界：** Gate0 phase 与 nested disposable runtime 不得整体继承 `process.env`。child 完整环境只能由少量 OS 启动 allowlist 加本轮精确 owned 变量重建；PostgreSQL 密码、Docker/Git 凭据 helper、CI job JWT、provider key、authorization 以及通用 token/secret/password 变量，只有被 owned runtime 明确定义时才允许跨边界。本轮 root 与 nested 生成的凭据通过仅 loopback、带 token 认证的 sink 汇集，只有加密 exact-value 上下文持久发布后才 ACK。root owner、visual/browser phase 以及 root/nested API/frontend 都持久化不含凭据的 process-start identity。owner 崩溃后，fresh CI finalizer 先证明 owner 已退出，再只对 identity 匹配的 writer 逐次复核并发 TERM/KILL；数据库和对象根继续留作失败取证。随后它在私有 staging 中脱敏、扫描，并原子发布一个已扫描的只读 ZIP；CI 只上传该 ZIP。nested ownership manifest 始终不含秘密。owned operation evidence 只能指向 runRoot 下真实存在的普通 report/trace 后代，并哈希不可变 runtime snapshot，不能哈希 phase/cleanup 字段仍在变化的 descriptor。

注册申请的三种决定沿用现有 `users:manage` 授权与组织范围。批准申请角色、拒绝提升但按对应普通 User 启用、拒绝并保持停用，都会将账号变更、申请关闭、审计和结果通知放在同一事务。待审期间的启停或组织角色写入会使申请过时，批准和启用拒绝覆盖后续管理；关闭过时申请会保留最新设置。决定时的角色和能否登录永久保存，旧记录结果未知时不根据今日账号状态推断。资料、登录时间和项目角色调整不会使申请过时。

## 权限模型

当前前端权限包括：

- `parameter:view`
- `parameter:edit`
- `parameter:edit-critical` 用于关键参数与敏感节点写入。显式项目编辑者同时获得普通与关键参数编辑能力，写入时仍校验目标项目与账号状态，管理员权限和敏感节点保护规则继续生效。仅配置项目审核或合入职责不会附带参数编辑、设备操作、知识编辑或日志上传权限。
- `debugging:use`
- `logs:upload`
- `knowledge:view`（组织成员默认可读）
- `knowledge:edit`（创建条目;治理**自己的**条目）
- `knowledge:manage`（治理任意条目;彻底删除;Admin 档位）
- `parameter:review`
- `admin:access`
- `users:manage`
- `platform:access`（保留的平台超级管理员角色元数据；独立控制台已删除）
- `platform:schema-promote`（保留的旧角色元数据；晋升和历史查询能力均已退役）
- `catalog:author`（编写目录 ChangeSet 并预览候选；授予 `admin` 和 `platform-admin`）
- `catalog:publish`（批准低风险候选。授予 `admin` 和 `platform-admin`。）
- `catalog:review-high-risk`（批准高风险或低风险候选，包括本人编写的候选。授予 `admin` 和 `platform-admin`。）

`platform-admin` 是第一个跨组织角色。`AuthContext` 仍绑定主组织，**不会**扩大对其他租户参数、日志、用户或项目的访问。它解锁平台作用域行（`organization_id IS NULL`）以及一个有界聚合读（晋升候选）。只有已持有 `platform-admin` 的调用方才能授予或撤销该角色。平台级审计事件可将 `organization_id` 置空，并向每个受影响租户扇出一条组织作用域事件；普通列表接口仍按调用方组织过滤。

新增后端业务路由时，必须把前端 capability 映射到服务端授权检查，并补 forbidden 用户的负向测试。

**规范参数目录数据库角色（S2-RBAC）：** Catalog 关系位于 `parameter_catalog`，由 NOLOGIN 角色 `catalog_migration_owner` 拥有；该角色同时持有 Catalog 内部引用所需的 public 外键目标表 `SELECT`、Catalog `SECURITY DEFINER` 函数（含 `parameter_catalog.resolve_legacy_identity_owner`）读取的全部 public 源表 `SELECT`，以及对 `public.parameter_modules` 的 `UPDATE`，以便 SECURITY DEFINER placement 锁执行 `SELECT ... FOR SHARE`。`catalog_synchronizer_role`（NOLOGIN）只能插入不可变 Catalog 行，对当前 release / Definition head 做列级更新（`catalog_state.current_catalog_release_id`、`parameter_definitions.current_revision_id`），以及对 CHECK 身份谓词、`parameter_catalog.acquire_current_pointer_lock_exclusive()` 和 `parameter_catalog.adopt_project_dts_definition_revisions(text,text,integer)` 的 `EXECUTE`。最后一项按指定项目分批采用仅变更热重载开关的修订并记录审计。它不获得仅供触发器使用的函数的 `EXECUTE`。它可以 `INSERT` `parameter_catalog.catalog_activation_receipts`，并对核验 tuple 所需的 `catalog_publication` 关系 `SELECT`；不能插入 Artifact/Candidate/Job/Authorization，也不能 `EXECUTE` `catalog_publication.revise_publication_policy`。`parameter_governance_writer_role`（NOLOGIN）仅有必要的组织治理 DML、对 `public.audit_events` 的追加 `INSERT`，以及 `parameter_catalog.assert_catalog_subject_active(text,text,text,text)` 和项目定义修订预览、采用及回执查询三个函数的 `EXECUTE`。这三个函数核验操作者在目标组织的管理员权限。它没有 Catalog 表的 `SELECT` 或 DML，也没有 Binding、Cutover、Verification 或 publication schema 授权，不能写 Receipt，也不能 `EXECUTE` CHECK 谓词、排他锁或仅供触发器使用的函数。延迟约束 `assert_subject_placement_kind` 与 `assert_observation_match_binding_revision` 为 `SECURITY DEFINER`，因此 writer 插入无需 Catalog / Binding 表授权即可触发它们。`catalog_publication` 是由 `catalog_migration_owner` 拥有的独立 schema，`PUBLIC` 已撤销。`catalog_publication_coordinator_role`（NOLOGIN）可插入 Artifact、Candidate、Authorization 与 Job，对 Job 执行列做列级更新，`UPDATE` `publication_guard`，`SELECT` `publication_freeze`，并 `EXECUTE` `catalog_publication.set_publication_freeze` 与 publication 守卫锁；不能 `EXECUTE` `catalog_publication.revise_publication_policy`（CP-04 的 TypeScript 管理封装会记录可信 actor，仍不向 coordinator GRANT EXECUTE；隔离测试仅 `SET ROLE catalog_migration_owner`），不能写 Catalog 核心表或 Receipt，也不能 `SET ROLE` 到 synchronizer 或 migration owner。`catalog:author` / `catalog:publish` / `catalog:review-high-risk` 是封闭定义的权限，通过 `AuthContext.permissions` 检查。组织管理员和平台超级管理员默认拥有这三项权限。Agent 仍仅有只读访问权限。请求体中的 `role` / `organization` / `riskClass` / `approved` 不可信。默认 `publication_policies` 保持 `publication_enabled=false` 与 `low_risk_single_actor_publish=false`；这不是生产启用。隔离测试只能在临时库名上用 `EPHEMERAL_POLICY_REVISION_CONFIRMATION` 启用。正式实例走带观测数据库 OID、当前 Catalog id/digest、策略版本、freeze 与接管引脚的 check/execute 路径；启用时保留 freeze，首次在线发布前也可执行。旧版单人发布标志仅为兼容保留。封装仍不向 coordinator `GRANT EXECUTE` `revise_publication_policy`。`catalog_baseline_reader_role`（NOLOGIN）仅对 Catalog 与 publication 关系 `SELECT`。普通 Web/API LOGIN（`wiseeff_api`，或实验室按 run 作用域生成的等价 LOGIN）**自身没有 Catalog 核心或 publication 写授权**（本代码库没有 `application_role`）。公共读路径是对该 LOGIN 授予与 baseline reader 相同的 Catalog/publication `SELECT`（无 `INSERT`/`UPDATE`/`DELETE`、无序列 `UPDATE`、无 writer `EXECUTE`）。该 LOGIN 以 `NOINHERIT` 成为 `catalog_baseline_reader_role`、`parameter_governance_writer_role` 与 `catalog_publication_coordinator_role` 的成员，以便发布 persist/enqueue/freeze 组合入口 `SET LOCAL ROLE` coordinator，以及 Parameter Governance 组合入口 `SET LOCAL ROLE` writer。可信治理写入只授予 `GOVERNANCE_RELATIONS`（草稿、提案、观测、placement、审阅项、publication intent），不包括 Catalog 核心、head 或 Receipt。已发布项目 Binding/Value 写入（`parameter_catalog.project_parameter_bindings`、`project_parameter_values`、`binding_history_events`）是 API LOGIN 上的工作台正式值入口，不是 Catalog 核心不可变面，也不是 synchronizer 物化。它不是 `catalog_synchronizer_role` 或 `catalog_migration_owner` 的成员，也不能 `SET ROLE` 到它们。Worker LOGIN（`wiseeff_worker` 或实验室等价角色）不是任何 Catalog/publication 角色的成员，也没有这些 schema 授权。Publication manager LOGIN 仅以 `NOINHERIT` 成为 coordinator 与 synchronizer 的成员；没有直接表 DML，也不是 migration owner 的成员。Application、Agent 与 verifier 的 CONNECT-only 登录仍不是这些角色的成员，也不能 `SET ROLE`。`PUBLIC` 在 Catalog 与 publication 的 schema、表、序列和函数上保持撤销。API/worker LOGIN 对 Catalog 核心（Subject/Definition/Revision/Release/head/Receipt）做 `INSERT`/`UPDATE`/`DELETE` 会以 SQLSTATE `42501` 失败，归类为 `PCAT-DB-P01` / `PCAT-PRIV-CATALOG-IMMUTABILITY-BYPASS`。未 `SET ROLE` coordinator 的 publication 写入同样是 `42501`。这些角色对 public 参数表的遗留结构写入会以 SQLSTATE `42501` 失败，归类为 `PCAT-DB-P02` / `PCAT-PRIV-LEGACY-WRITER-BYPASS`。只有 Parameter Governance composition root 持有可 assume governance writer 的连接池。

**普通调试节点写入安全：** 运行时节点仅允许 RW 写入，因为 WiseEff 必须在触碰设备前取得旧值并创建回滚快照；真正 WO 节点一律拒绝，不能绕过恢复证据直接写。对于已接受写入，写命令执行与写后回读是两个独立事实；不同表示既不是授权/成功证据，也不判失败。回读技术失败产生 warning 并把当前值标记为陈旧。快照回滚仍是独立、严格的恢复校验操作。

**节点级敏感规则（P3）：** `dts_sensitive_node_rules` 按组织/可选项目匹配 `path` 或 `compatible` 模式，映射到 `high`/`critical` 与所需能力（默认 `parameter:edit-critical`）。命中规则但缺少能力的提交/合入/回写返回 `403`。Agent（`actorType=agent`，含小择 `action.submitParameterChange`）对 `critical` 一律拒绝，写审计 `parameter-sensitive-node-denied`（`requireHuman: true`），须由人工完成变更。

**DTS 重载敏感节点扩展（#284）：** 启动重载运行时，对每个选中参数按同样规则（path / compatible）匹配。命中后除 `debugging:dts-reload` 外还须 `parameter:edit-critical`。critical 层级另须请求体 `confirmationToken: "confirm-sensitive-reload"`，并以 severity `High` 写审计且点名命中规则——在能力与确认都具备时仍允许重载（非一律拒绝）。Agent 在 DTS 重载的全部 mutating 路径上一律拒绝——start、deploy、restore，以及 Admin 重载配置写入（`PUT` 组织配置）——且发生在敏感判定之前，审计 `dts-reload-agent-refused`（`requireHuman: true`），返回 `403` 且 `details.code: "dts-reload-agent-refused"`（#301 / #304）。#280 对重载调试的 Agent 一律拒绝包含配置面；#301 更窄的 start/deploy/restore AC 只是补特定缺口，并非为配置开豁免。更窄的敏感命中拒绝（`dts-reload-sensitive-node-denied`，同样 `requireHuman: true`）保留作纵深防御。拒绝响应为 `403`，`details.code: "sensitive-node-reload-denied"`（含 binding、规则、层级），可与普通缺权限区分。候选列表由服务端返回 `sensitiveMatch`，UI 在启动前即可标记抬升要求。设备部署确认（`confirm-dts-reload`）由 UI 在部署步骤收集（#285），在本闸门之后组合；runtime 不得静默注入任一令牌。

**可信调用溯源决策（ADR-0038 / TD-068）：** `AuthContext` 继续表示已认证、可问责的用户主体；普通 bearer credential 不证明背后有物理在场的人。#610 已实现共享的服务端内部 `user` / `agent` / `system` 判别联合上下文、严格的服务端构造器，以及必填的策略/审计 seam。Agent 上下文携带 session/tool-call 关联；需审批的写入执行时还必须带 approval id。审批只授权动作，不会把 initiator 改写成 `user`。system 须点名 service/job，绝不伪造用户。客户端 header/body 不能声明该上下文，缺失时不得默认 `user`；human-required 策略只接受 `user` initiator。在源码基线 `67d4a77325b6009b77c2373bd788298a6d022bcf`，`agent/orchestrator.ts` 已构造 Agent 调用上下文，`dts-reload/routes.ts` 已为重载变更路由构造用户调用上下文，领域服务会验证该上下文。修改生产写路径时仍须逐条检查传递链与聚焦测试。本源码说明不关闭整个 TD-068 计划，也不产生发布证据；legacy 调用方传入的 `actorType` 不是可信溯源边界。mock 不构成安全证明。

**DTS 重载快照（#285 / ADR-0021）：** 对本设备写路径，平台的 snapshot 不可协商项由**重载快照**满足：各目标参数的库基线值、已对设备侧副本校验的制品摘要（并记录实际达到的完整性强度——`sha256` / `md5` / `byte-length`），以及之后能拿到的内核侧信号。它不声称设备树生效值，也不写入 `debugging_snapshots`（该表语义假定可把旧值写回）。

**DTS 重载残留与恢复基线（#288）：** 普通重载运行到达设备写后终端（`unverifiable` / `verified` / `contradicted`）后，平台在 `dts_reload_device_residue` 按组织+设备记录**重载残留**（源运行 + 参数）。平台的运行记录在重启、重刷或外部变更后可能失效。界面只提示如何恢复开机配置，不断言设备当前取值。恢复基线启动新运行（`purpose: restore-baseline`），调试值为残留参数集的当前库基线；复用同一 start + deploy 路径（需要时 start 收 `confirm-sensitive-reload`，deploy 收 `confirm-dts-reload`），审计种类为独立的 `dts-reload-restore-*`。恢复运行成功到达设备写后终端则清除残留，失败则保留。

**HDC 重启。** 用户主动点击后，客户端携带 `confirm-hdc-reboot` 调用一次 `POST /api/v1/dts-reload/runs/:runId/reboot`。服务端核对用户调用、项目权限、组织生命周期、在线主机归属、来源运行和目标，并持有设备租约。Bridge 0.1.2 及以上版本核对实时目标列表，仅执行 `hdc -t <目标> shell reboot`。收到成功回执后只清除对应运行的提醒，失败或超时保留。审计记录指令发送结果，无法证明设备已经完成重启。

**DTS 重载运行历史（#289）：** 列表与详情（及候选参数的上次重载投影）走 `debugging:view`（或 `debugging:dts-reload`）。启动 / 部署 / 恢复 / 配置仍按既有权限。编译 overlay 对象按 `RELOAD_ARTIFACT_RETENTION_DAYS`（90）自运行 `completed_at`（否则 `created_at`）保留；过期后元数据与摘要仍可读，产物下载返回 `410` 且 `details.code: "reload-artifact-expired"`。

参数配置读取及 Catalog 配置用量要求启用的已认证用户具备 `parameter:view`，并使用服务端授权的组织范围，包括只有项目角色的读者。客户端组织提示不能授予访问权；写入仍受项目及操作权限约束。发布、共享 DTSI 治理、策略／引用明细及机器身份权限保持各自边界（[ADR-0055](design-docs/adr-0055-parameter-configuration-reads-share-organization-scope.md)）。

参数管理写入需要服务端权限和审计：草稿、提交、审阅、merge、import，以及**项目参数初始化**的提交/批准/驳回（审计 kind：`project-initialization-*`）不能只依赖前端禁用按钮。参数模块树 CRUD（`/api/v1/parameter-modules*`）要求 `admin:access`；非 Admin 在具备 `parameter:view` 时可列表。删除非空模块或循环移动返回 `409`。**按 kind 的写守卫（ADR-0010）：** `node-type` 可重命名/移动，仅在空（无 binding、无子模块）时可删；组织 `unclassified` 根只读（不可重命名/移动/删除）；`driver-group` 删除走**解散**（移除子树映射、重停放 binding、清理空 auto 后代）；重分类白名单为 `{business, node-type}`。v2 模块归属路由（registry/discovery-hints 的 GET 除外）同样要求 Admin。模块归属 v2 写入另产生审计：`parameter-module-mapping-created`、`parameter-module-mapping-deleted`、`parameter-module-compatible-dismissed`、`parameter-module-compatible-restored`、`parameter-module-driver-group-disbanded`、`parameter-module-bindings-recomputed`（范围应用与运维重算）。日志上传、重跑、归档、反馈也必须由后端校验权限并记录审计。产品级「问题反馈」提交要求 active 登录用户；Admin 列表、详情、状态更新、备注和附件读取要求 `admin:access`。`debugging:admin` 管理逻辑调试节点 metadata、HDC/ADB node bindings、调试节点模块树与带审计的节点目录导入/导出；已退役的 legacy 参数 Admin 路由不再构成授权面。调试节点写入仍必须走 runtime path，并具备调试写权限、项目访问、有效 session、可写 access mode、范围校验、设备 lease、写前快照和必要的高风险确认。

生效驱动定义身份由服务端掌握：规范 `AttributionSubject`、schema 关联、组织放置、生命周期优先级和 active 版本基数，绝不接受客户端展示名称、实测模块名或调用方指定的优先级。未知或歧义 DTS 证据只保留审核/出现证据，不能创建已识别 binding。迁移 `0118`/`0119` 拒绝新的不完整 active DTS 属性写入，`0121` 仅定义旧版未链接暂存写入的兼容边界，`0122` 修正 nodename-only 主体 taxonomy，`0124` 关闭跨租户主体/schema 与属性键身份写入，`0125` 对 DriverSchema 根施加对称 owner 边界；对账修正使用可信 system/job 溯源和带审计事务，`parameter-definitions:check` 独立在主体缺失、active 定义/版本重复、放置缺失或 binding tip 未审核时阻断发布。运维必须遵循[生效目录运行手册](runbooks/effective-driver-parameter-catalog-reconciliation.md)中的快照与恢复边界。

产品反馈以 `organization_id` 做隔离，`product_feedback` 与 `product_feedback_attachments` 的读写都必须按认证组织过滤。附件只允许 `image/png`、`image/jpeg`、`image/webp`，最多 5 张，单张 5 MB，总量 15 MB；数据库只保存 metadata 和对象存储 key，不在行内保存图片 bytes。该反馈属于 Internal Beta 产品反馈，不能混用日志分析的 `logs:feedback` 权限和数据模型。

知识库的每条 `/api/v1/knowledge/*` 路由都在服务端强制 `knowledge:view` / `knowledge:edit` / `knowledge:manage`;UI 门控仅是 UX。发布者问责（设计 D18）:`knowledge:edit` 只治理**自己的**条目（编辑/发布/归档）,绝不发布或修改他人作品;跨人治理与彻底删除集中在 `knowledge:manage`。草稿仅对拥有者与 `knowledge:manage` 可见;检索只覆盖 `published` 条目,草稿与已归档条目不可能经检索泄露。`knowledge_entries`、`knowledge_revisions`、`knowledge_files` 全部按认证组织过滤。文件上传接受 PDF、`.docx`、`.doc` 与纯文本/markdown,上限 20 MB;字节存对象存储,数据库只存元数据、校验和与诚实的提取状态。知识蒸馏（`POST /api/v1/knowledge/distill-from-log`）是"先读后建"的双重门控:调用者创建草稿需要 `knowledge:edit`,同时读取来源分析记录需要 `logs:view` 加组织隔离（由日志服务强制）;预填草稿只耦合已存储的分析记录 DTO,分析器规则 ID 绝不进入知识内容。Agent 写工具 `action.createKnowledgeDraft`（Phase 3）遵循标准变更工具契约:任何写入前都经 DB 落库的审批链等待人工明确批准,在调用用户的 AuthContext 下执行（执行时强制 `knowledge:edit`）,只创建**新**草稿（Agent 绝不修改既有条目）,并记录创建会话（`source_session_id`）与用户以支撑发布者问责;其审计事件携带 `actorType=agent`。Agent 草稿发布权:`knowledge:edit` 可发布或拒绝归档**本人会话**沉淀的草稿（草稿的 `created_by_user_id` 即会话用户）;`knowledge:manage` 可在 `/knowledge-admin` 队列中发布或拒绝任意 Agent 草稿。拒绝会将草稿归档,永不发布。

项目参数治理（`/parameter-admin/projects/:projectId/*`）的不可撤销动作必须先经过显式人工确认才发请求：发布基线、回滚基线、移除配置集成员，以及文件冲突的两侧裁决。每个确认框都要说明影响范围，裁决可填写操作原因并随审计提示一起记录。修订校验门禁返回 `requiresConfirmation` 时，发布在操作者勾选确认该风险之前保持拦截，门禁结论不得只当提示文案。修订校验只对调用方选定的真实配置修订开放，没有教学或兜底 revision id，避免合成 ID 进入审计记录。这些确认属于 UX 安全层而非授权边界：`/api/v1` 与 `/api/v2` 仍在服务端校验权限、项目范围与审计，并且必须拒绝客户端跳过确认的写入。

Bridge-backed 调试会话还要求 bridge 属于当前用户、未撤销且在线；后端会持久化 `execution_mode=bridge` 与 `bridge_id`，保证审计、回滚和冲突检查与服务端执行路径一致。

**规范来源 API 能力：** 正式 runtime provisioning 仅向 API LOGIN 授予 `parameter_catalog.project_parameter_source_occurrences` 与 `project_value_source_pins` 的 `INSERT`，以及这两个关系和 `current_project_parameter_bindings` 的 `UPDATE(id)`，供现有 `FOR UPDATE NOWAIT` / `FOR SHARE` 行锁使用。现有身份触发器拒绝 occurrence/Binding 身份变更；source-pin 触发器拒绝所有 UPDATE。occurrence/Binding 身份的无变化更新可以成功，但不能改变存储身份。API 还获得现有只读 SECURITY INVOKER 函数 `parameter_catalog.resolve_current_binding_by_source_occurrence(text,text,text)` 与 `is_replaced_current_binding(text)` 的 EXECUTE，供来源初始化和 writeback/current-tip CAS 使用。不授予整表 UPDATE、DELETE、Catalog 核心写入、owner 角色成员资格，也不新增 SECURITY DEFINER 函数。重复 provisioning 先撤销残留的表级与列级写权限，再恢复这一精确能力；worker 与 manager LOGIN 不获得该能力。租户/项目条件、可信调用、人工审核和审计仍由现有服务执行；共享 API LOGIN 不提供按用户隔离的 RLS。

## 审计要求

审计记录应包含 actor、target、action、severity、metadata、trace/request id、timestamp，以及项目或组织 scope。

审计完整性由缝（seam）而非约定承载（ADR-0027）：每条审计事件必须是三种形态之一——**审计写证据**（与领域写在同一数据库事务中提交，经 `withAuditedWrite` / `writeAuditEventInTx` 与 `AuditTx` 品牌类型）、**拒绝证据**（先拒绝后抛错；经 `writeRefusalAudit` 走连接池句柄写入，从而逃过它自己触发的回滚）、或**里程碑证据**（分步流程；经 `writeMilestoneAudit` 立即写入，从而在后续步骤失败时仍然存在）。`auditRatchet.test.ts` 钉住剩余的 `createAuditEvent` 直调——全部为有文档说明的永久常驻项。

必须覆盖的事件包括登录/安全事件、参数写入、审阅决策、日志上传/重跑/归档、产品反馈创建与处理、知识条目变更、设备读写、Agent tool、管理员变更和导出。知识库写入记录 `knowledge-entry-create/update/publish/archive/restore/delete`（delete 为 `High` 级）与 `knowledge-revision-restore`,Phase 3 另有 `knowledge-entry-distill`（从日志分析沉淀草稿,metadata 含来源 `logId`）、`knowledge-entry-agent-draft`（`actorType=agent`,metadata 含创建 `sessionId` 与可选 `sourceLogId`）与 `knowledge-entry-reject`（发布队列的 Agent 草稿拒绝归档）,metadata 含内容形式、标题、修订号与生命周期流转及请求 trace;提取正文不写入审计 metadata。参数定义身份纠错写入 `spec-reattributed` 与 `spec-property-key-changed`（前后身份与 `reasonHash`）；有引用的属性键 cutover（ADR-0034）另写 `spec-property-key-cutover-started` / `-prepared` / `-finalized`。prepare 经现有参数文件候选接缝暂存草稿，暂存前检查 `dts_sensitive_node_rules`，不激活现行源。组织 Admin 只能纠错本组织定义，平台全局定义仅 `platform-admin` 可纠错，与废弃/恢复同一归属划分（ADR-0017 ID-R5）。节点启用状态写入（共享拓扑草稿管线）产生 `parameter-topology-governance` / `enablement-changed` 审计，metadata 含原值、新值、理由与逻辑节点身份；鉴权复用 `canEditParameters` 与现有 `dts_sensitive_node_rules`（规则要求时须 `parameter:edit-critical`）。产品反馈写入会记录 `product-feedback-create` 和 `product-feedback-update`，metadata 包含反馈类型、状态、页面路径、附件数量，以及 Admin 处理时的前后状态；附件图片 bytes 不写入审计 metadata。调试 catalog metadata 与 binding 变更必须写审计；binding audit metadata 不应暴露 raw node path，除非部署策略明确允许。复杂调试写入还会在审计与操作记录中附加格式感知元数据：`valueKind`、`valueFormat`、`normalizationMode`、字节长度、digest，以及有大小上限的 `valuePreview`；大 payload 不得重复写入审计或验收 evidence，digest 与 preview 才是可比较的持久证据。`maxValueBytes` 与服务端默认值会在服务端限制写入 payload 大小；设备写入审批、lease、snapshot 与确认边界不变。本地账号路径会写 registration、login、失败登录（`login-failed`）、logout、当前用户改密、Admin 重置密码和当前用户 profile update 审计事件；用户治理后台还会记录本地 Committer 注册申请的 approve/reject 审计事件。退出登录必须服务端撤销当前 session token。改密保留当前会话并吊销其它会话；Admin 重置吊销该用户全部会话。当前用户资料更新不能修改 email、角色、激活状态或组织。

## Agent 安全

Agent tool 分为：

- Read-only：权限检查后可自动运行。
- Preparation：可创建草稿或预览，但不提交生产状态。
- Mutating：必须创建 approval record，等待人工批准后执行。

批准时必须重新检查权限和业务状态。Provider 故障不能静默执行工具；降级回答允许存在，但必须跳过 tool execution 并留下可审计证据。

Live Xiaoze LLM 只从 `XIAOZE_LLM_API_BASE_URL`、`XIAOZE_LLM_MODEL`、`XIAOZE_LLM_API_KEY` 读取当前配置；secret、Authorization、原始 prompt 与 provider payload 不得进入诊断或证据。

**Xiaoze P0 感知：** `perception.*` 工具为只读（`kind: read`，`requiresApproval: false`），必须通过与其他 Agent 工具相同的 `ToolRegistry.authorize` 边界。跨页面读取受调用方项目 scope 与权限限制；越权 tool call 返回 `FORBIDDEN`，Agent 必须给出安全的非数据回答。AG-UI 端点在流式事件前拒绝未认证请求。

**Xiaoze P1 行动：** `action.submitParameterChange` 为 mutating 且 approval-gated。AG-UI runtime 开启 orchestrator 自有的 Agent 审批链——`beginApproval` 持久化 tool-call + approval 记录并发出 interrupt——且仅通过 `resolveApproval` 恢复，在事务内重新鉴权、审计 `actorType=agent`。审批状态以数据库行（`agent_tool_calls` + `agent_approvals`）为唯一载体、绝不驻留进程内存，因此 begin 与 resolve 跨重启和多副本仍然正确（ADR-0024）。批准前由服务端将 canonical Binding、DefinitionRevision、ProjectValue、配置版本和来源 pin 固定到 durable tool payload。人工编辑替换提议参数，但保留原基线；范围变化或基线漂移必须拒绝。执行复用 `createCanonicalValueDraft` 与 `submitCanonicalValueChange`，registry 绑定批准事务；失败时用 savepoint 一并回滚来源准备、草稿、请求及其成功审计。这里只产生 pending 请求，当前 ProjectValue 须经独立产品审核后才改变。来源准备前仍执行敏感节点守卫：critical Agent 写入立即拒绝（`403`、`requireHuman: true`），不产生草稿或请求。设备写闸门在 P1 仍由调试界面与后端拥有，不在小泽内执行：独立高风险写入仍用 `confirm-high-risk-write`。当 Agent 驱动的设备工具启用时，必须先落 `agent_approvals`，再把该 `approvalId` 传入调试 write/rollback；调试服务会复核该行已批准且匹配本次 tool/write，任意字符串一律拒绝。

经批准的 Agent 参数操作仍保持 Agent 身份。durable approval 仅允许 canonical 来源准备、草稿创建和提交待审核请求；source commit 与产品审核仍只允许 User，Agent 批准不授权正式值写入。凭证必须绑定认证用户、session、tool call、人工决定、项目、Binding、批准目标值和精确 canonical 基线。设备写入保留独立批准边界。

**Xiaoze P2 规划：** 多步计划使用 LangGraph `StateGraph` 与按 `threadId` 的 checkpointer，使 mutating 步骤在批准后能从计划中途恢复而不丢失已感知上下文。当 `XIAOZE_CHECKPOINTER=postgres` 时，checkpoint 载荷（含 tool 参数与感知上下文）静态保存在 PostgreSQL 中，须与 Agent 业务表一样受数据库访问控制保护；与用户可见聊天历史（TD-030）分离。resume 命令仅携带审批决定（`approvalId`、`decision`、`editedArgs`、`reason`）；请求级认证上下文经每次调用的配置传递，绝不进入图状态、也不会被序列化进 checkpoint（ADR-0024）。主动建议为只读、受 authz 限制且 opt-in（`XIAOZE_PROACTIVE_ENABLED` / `VITE_XIAOZE_PROACTIVE_ENABLED`，默认关闭）。suggest 通道仅通过 `POST /api/v1/agent/xiaoze/suggest` 调用 `perception.*` 工具，不写库且不提出调用方权限外的数据。计划中的 mutating 写入仍须逐步经 orchestrator approval 链人工批准；拒绝某步则安全终止计划且不产生 mutation。

### 日志分析 LLM（P1/P2）

`LogAnalysisAdapter` 背后的日志分析内核运行在小泽栈之外（ADR-0022）：仅复用 `ChatOpenAI` 客户端模式并使用独立的 `LOG_ANALYSIS_*` 环境变量家族，不用 LangGraph、不进 `ToolRegistry`、不接 approval 链——因为它**没有任何写路径**。其全部输出是仅供参考、证据接地的报告；绝不触碰设备、参数或任何 mutating API。自 P2 起默认内核是驱动**只读**工具的有界 agent 循环；工具是 worker 内部普通函数，绝不进注册表，所有带数据库的工具在仓储层绑定 worker 快照中的组织 id——模型无法把查询引向别的租户。

- **不可信输入：** 诊断流程、上传日志、解码值、源码摘录、检索知识（`read_domain_knowledge`）及参数上下文（`get_related_parameter_context`）都是不可信模型输入。技能流程位于平台协议之下的独立分隔段，不能授予权限。每步输出必须是通过 schema 校验的严格 JSON（工具调用或最终报告），工具参数经 zod 校验且结果硬性截断。循环接地仅接受本次运行工具实际返回的日志行或源码位置；单发回退仅接受有界提示词摘录中的日志行。无法接地的输出直接弃用，改用确定性规则回退并显式标注降级。
- **published-only 检索：** `read_domain_knowledge` 在 SQL 层继承知识库的 published-only 不变量，草稿与已归档条目绝不进入分析提示词。技能上传和技能包导入可以关联新建的知识草稿；发布技能不会发布这些条目。知识发布仍是独立的治理步骤（设计 D13）。
- **诚实降级。** 模型服务故障沿用现有任务重试和退避。最后一次尝试回退到规则引擎，记录 `analysis_source = 'rules-fallback'` 和 `degraded_reason = 'provider-unavailable'`。循环内核提前收敛时标记 `step-budget-exhausted` 或 `token-budget-exhausted`，置信度上限为 0.5。UI 保持降级报告的来源徽标可见。
- **证据纪律：** 日志、审计与指标记录 model 标签、latency、token 数、降级原因与 trace/request id；绝不记录 API key、原始 prompt、原始 provider payload 或原始日志内容。`/health/ready` 暴露 `logAnalysisLlm` 配置状态（与 `xiaozeLlm` 同语义），不暴露凭据。
- **租户隔离：** worker 通过组织级仓储查询读取日志字节、业务域行、知识关联与参数上下文；业务域治理（含知识关联、Webhook 配置与按域模型覆盖）需要 `logs:admin-domains` 并写 `log-domain-*` 审计。

### 分析轨迹与试运行存储（#1230）

普通分析运行与技能草稿试运行仅持久化按序的步骤元数据：种类、工具名、结构化参数摘要、结果字节数、返回的文件/行引用、结果及简短原因，以及模型服务提供的 token 数。每次运行最多 200 步，每步最多 50 个返回引用。参数键使用白名单，保留有限数值、布尔值和 null。`file` 字符串只有与本次输入文件清单中已校验的包内相对路径匹配时才保留，并截断为最多 120 字符。其他字符串（包括查询和匹配模式）及复合值替换为 `[redacted]`；schema 另将字符串参数值、工具名和原因限制为最多 120 字符。轨迹绝不保存原始提示词、系统消息、诊断流程正文、知识正文或模型服务载荷，也不保存工具结果原文。摘要构造必须在持久化前排除这些内容；仅截断不能使禁止字段变得可存储。

每步返回的行引用共用 64 KiB 的序列化预算。源码引用另保存 `snapshotId`、路径和行号，绝不保存源码摘录；界面将源码标签与可点击的日志行引用区分显示。

读取轨迹及启动、查询试运行都需要 `logs:admin-domains`；只有 `logs:view` 时返回 `403`。组织范围查询和组织复合外键将轨迹绑定到普通运行或试运行父行；不可访问的记录或运行返回 `404`。非管理员看不到报告标签页，实际权限边界在服务端执行。

草稿试运行通过已配置的只读分析器，在技能已存样例上运行已保存草稿，沿用现有模型服务边界。执行在内存捕获接收时的草稿规范，运行保留版本 id，不将流程或知识正文复制到轨迹行。独立的 `log_skill_dry_runs` 表避免产生用户可见记录、作业或 Webhook 事件。PostgreSQL 事务 advisory lock 将跨 API 实例的总量接收操作串行化，每组织最多一个活动运行，各实例合计最多 `LOG_DRY_RUN_MAX_CONCURRENT` 个（默认 2，有效范围 1–4；无效值回退为 2）。各实例应使用相同配置。此保守的共享总量上限也限制单进程并发。容量已满时，在读取样例或调用分析器前返回 `429 RATE_LIMITED`，提示「试运行繁忙，请稍后重试」。现有分析上限和最多 120 秒的超时共同限制执行；若所配置最长作业时限更短，则取该时限。输入准备沿用流式读取、每行 64 KiB 上限及有界引用摘要，解析预览最多 400 行且不超过 128 KiB。信号提取和解码在共享预处理预算内保留既有时间、行及事件上限。接收运行时，每技能保留最近 10 次，清理更早的终态运行及其轨迹。

每个活动运行持有专用 PostgreSQL 会话 advisory lock 作为所属进程标记，不以闲置连接池连接推断存活。进程或连接退出后该标记消失。启动恢复及状态读取时的惰性恢复会将标记已消失或已过截止时间的运行标为失败，提示「服务重启，试运行已中断」，抽屉提供「重试」。直到底层执行实际结束才释放容量，包括界面已显示超时失败的运行，避免忽略取消信号的分析器释放容量后产生无界替代工作。恢复只保存此固定错误类别，不保存模型服务异常或载荷。

### 集成凭据与技能包

集成凭据是组织级机器主体（ADR-0048），不是用户、角色或人工审批。`Bearer wie_<credentialId>_<secret>` token 仅在签发或轮换时显示一次；服务端只保存 SHA-256 摘要并以常量时间比较验证。`logs:admin-domains` 控制签发、轮换和吊销，写入带审计。轮换立即使旧密钥失效，吊销从下一次请求生效；归档绑定技能会吊销其凭据。`last_used_at` 最多每分钟更新一次。集成方应将 token 放入密钥存储并通过 TLS 传输，不得复制到日志、审计或仓库证据。

路由白名单精确限定为 `POST /api/v1/log-files`、`POST /api/v1/logs`、`GET /api/v1/logs/:logId`（包含报告）和 `GET /api/v1/logs/:logId/lines`。读取还要求同组织且记录由同一凭据创建；不能访问其他凭据或用户创建的记录。绑定技能的凭据拒绝冲突选择器，也不能走通用路由。其余路由仍要求用户认证，包括记录列表、文件下载、源码摘录、轨迹、治理和凭据管理。集成来源由服务端构造，不能满足要求人工发起的策略。

技能包导入要求具有 `logs:admin-domains` 的人工主体；包内含知识时还要求 `knowledge:edit`。ZIP 在写入前校验，拒绝不安全或重复路径、链接、加密或不支持的条目、CRC/大小错误、过度解压及未知包文件。YAML 限制字节数、行数、条目和深度，禁止别名；配置与预算复用编写时的校验器。导入通过带审计的事务创建组织级新技能与知识草稿，不覆盖已有技能，也不发布知识。导出逐条检查关联知识的访问权限。包内含可移植配置、Markdown 和测试日志，应按敏感数据保护。凭据、Webhook 配置和源码快照不随包迁移，须在目标组织另行配置。导入的流程与解码值仍是不可信输入；不支持管理员脚本，后续解析沙箱须先有独立 ADR（ADR-0047）。

### 源码快照存储与模型边界（#1243/#1244）

源码压缩包按组织和技能隔离并上传对象存储。快照/文件/分块/语句使用组织复合外键；快照管理和语句匹配预览需要 `logs:admin-domains`，上传/默认设置/归档的数据库写入与审计同事务提交。`logs:view` 可列出元数据，包括进度和有界的跳过路径原因，并且只能获取同一组织中请求记录所属证据引用的源码摘录。此权限不允许浏览快照或下载压缩包。压缩包字节是不可信输入：流式索引器执行压缩/解包/单文件/数量/语句预算，拒绝不安全路径、链接、特殊条目和重叠 ZIP 区间，跳过第三方目录、二进制/非 UTF-8 内容及不支持或超大的文件。归档阻止后续默认选择，不改写历史版本 spec；快照不可用时运行继续并在报告明确说明。

依据产品负责人于 2026-10-18 作出的决定（ADR-0047），分析工具返回的有上限源码摘录和日志片段会作为分析上下文发送到已配置的 `LOG_ANALYSIS_*` 模型服务。源码语句结果包含快照及版本、路径、行号和有上限的周边摘录；日志结果包含文件及行号锚点和有上限的内容。不会发送完整源码压缩包、任意快照文件、对象存储凭据或服务密钥。这些片段仍是不可信输入，受现有只读协议和组织范围控制约束。报告只能引用在本次运行工具结果中出现过的日志行或源码位置；源码引用绑定快照、路径和行号。原始源码、原始日志内容、提示词和模型服务载荷不得复制到运维日志或仓库证据。

### 日志分析结果 Webhook（P3b）

域级结果 Webhook 会让服务端向管理员提供的 URL 发起出站 HTTP 请求，因此 URL 按不可信输入对待并施加硬性反 SSRF 约束：

- **协议与地址策略：** 仅允许 `https:`；拒绝内嵌凭据的 URL；IP 字面量主机若落在私网、环回、链路本地、CGNAT、基准测试、组播、保留或云元数据段（`0.0.0.0/8`、`10/8`、`100.64/10`、`127/8`、`169.254/16`、`172.16/12`、`192.0.0.0/24`、`192.168/16`、`198.18/15`、`224/4` 及以上、`::1`、`::`、`fc00::/7`、`fe80::/10`、`ff00::/8`、IPv4-mapped IPv6）一律拒绝。同一校验在配置保存时（返回明确的 `VALIDATION_FAILED` 原因码）与投递时都会执行。
- **DNS 重绑定闭环：** 投递连接通过套接字自带的校验型 DNS lookup 解析主机名——所有解析地址都会对照封禁段检查，任何一个被封禁即拒绝连接,主机名无法在“校验”与“连接”之间重新解析到私网地址。不跟随重定向；丢弃响应体（只记状态码）；短超时（`LOG_WEBHOOK_TIMEOUT_MS`，默认 5s）。`LOG_WEBHOOK_ALLOW_INSECURE_LOCAL=true` 是本地联调开关，额外放行环回（`http://127.0.0.1`）接收端；服务端环境校验在生产环境拒绝该开关。
- **载荷最小化：** 投递只携带精简结果摘要（记录/运行 id、文件名、状态、来源、严重级别、置信度、截断结论、产品链接路径）。绝不外发原始日志内容、证据全文或提示词；消费方经认证 API 获取细节。
- **真实性与防重放：** 每次投递用该域密钥签名——`X-WiseEff-Signature: sha256=<HMAC-SHA256(secret, "timestamp.rawBody")>`,并携带 `X-WiseEff-Timestamp`。时间戳参与签名输入（未签名的时间戳可被改写,防重放即失效）;接收端在有界重放窗口内用常量时间比较校验（docs/zh-CN/api/log-analysis-integration.md）。
- **密钥处理：** 签名密钥以带版本及密钥指纹的 AES-256-GCM 信封加密存储，AAD 绑定组织与业务域 ID；`LOG_WEBHOOK_SECRET_ENCRYPTION_KEY` 为 base64 编码的 32 字节密钥。生产环境已有回调配置但未配置加密密钥时拒绝启动；启动幂等回填旧明文行，签名时才解密（离线轮换除外）。API 只写不读，响应与审计仅含已配置状态和单独存储的末四位；密钥不进入投递记录、日志或指标。配置与管理员测试仍经审计。 是否加密由 `webhook_secret_encrypted` 明确记录，不根据密钥字符串前缀推断；回填仅处理未标记行。已加密域的密钥 ID/完整性错误在签名时记录为该域失败，不阻塞启动或其它域。
- **影响面诚实：** 终态事务持久化 outbox，租约 worker 异步发送并按有界退避重试。崩溃后恢复可能产生重复，接收方须按 `eventId` 去重；耗尽重试后标记失败。HTTP 故障不使分析失败或重试；数据库入队失败使终态事务回滚，避免确认后丢失事件。按次记录仍在 `log_webhook_deliveries`、`/log-admin` 和指标中可见；该通道仍不进入 `/health/ready`。

## 设备安全

Canonical 参数调试（#898）在已认证项目范围内解析真实 Binding、DefinitionRevision、ProjectValue 与来源 pin。非空旧 Binding ID 不足以证明 canonical 身份，仍返回明确阻断。DTS 重载只接受 DTS 来源，在运行历史保留操作时 pin，并在部署、晋升草稿前再次核对。晋升复用既有 canonical 草稿 owner，不提交请求、不改变正式值；提交与产品审核仍是独立操作。无关联设备节点保留独立读写能力。已关联节点的操作和回滚快照保留精确 canonical 关联，恢复设备快照不更新正式参数值。设备租约、敏感写批准、可信调用与审计继续生效。受控适配器测试只证明本地集成行为，不构成真机或部署证据。

Canonical 调试历史按操作记录中的项目权限过滤，不依赖 Binding 当前值。公开调试响应只暴露 canonical 身份与 pin 标识，内部来源证明保留在存储中。其他项目的角色不能将本项目的 guest 身份转成 canonical 访问权限。

设备访问必须经过 gateway boundary。写请求需要 request id、用户和权限上下文、设备和 node target、access mode、目标值、风险等级、确认或 approval id、写前快照，以及 readback 结果或失败原因。独立高风险写入仍收集 `confirm-high-risk-write`；`approvalId` 必须解析为已批准的 `agent_approvals` 行，且 tool call 为 `action.writeDebugNode`、payload 匹配本次写入（session、node/parameter、value）。回滚同样：独立路径用 `confirm-rollback`，Agent 路径用已批准且匹配该 snapshot 的 `action.rollbackDebugSnapshot` 审批。任意字符串不能代替确认令牌。

Simulator-backed path 只用于本地验证。ADB/HDC 都必须经过同一个后端 gateway、权限、lease、snapshot、rollback 和 audit 边界。真实 pilot readiness 需要 HDC/device-lab 目标证据；本机 ADB lab 证据只能作为补充：不能有前端直接设备写入，不能无 lease 和 snapshot 写入，不能无确认 rollback，也不能绕过审计。

本地 Device Bridge 连接采用短时配对码和带 scope 的 bridge token（`device-bridge:connect`、`device-bridge:execute`）。这些 token 仅在服务端校验通过后用于 WebSocket 注册与 RPC 执行；浏览器中的 bridge 健康探测或配对 UI 本身不授予设备写入权限。

本地桥监听回环地址（`127.0.0.1:18787`），其 HTTP 面按 CORS 策略刻意分层（决策 TD-108，以方案 B2 关闭）。`/tools/install` 限定于配对来源白名单（`[webOrigin, serverUrl]`）。`/connect` **有意**保持开放 CORS 加 Private Network Access：它是首次接触端点，让任意 WiseEff 来源请求一个已在运行的桥去连接，且其副作用无论来源都有门控——`runConnectCommand` 在没有合法的短时效、一次性配对码时拒绝配对，除非桥已配对到请求中指定的那个确切服务器,因此任意网页无法把桥配对到攻击者控制的服务器。`/health` 同样保持开放 CORS，让任意 WiseEff 来源能探测到桥在运行，但**对非白名单浏览器来源脱敏身份字段**：只有配对来源（白名单命中）或本机工具（无 `Origin` 头）能拿到 `bridgeId`、`serverUrl`、`launcherPath`、`tokenExpiresAt` 和工具状态；其余浏览器来源只拿到存活信号（`{ ok, paired, connected, updatedAt }`）。这样既保留零摩擦的存在性探测，又让操作者偶然访问的网页无法指纹识别桥 ID、配对服务器或操作者的启动器文件系统路径。残余且已接受的暴露面是跨来源存活信号加一个针对桥自身已配对服务器的 CSRF 式重连触发；它不暴露设备写入权限——写入始终经由已认证、有审计的服务端路由。

Bridge 重命名（`PATCH /api/v1/device-bridges/:bridgeId`）与撤销（`POST /api/v1/device-bridges/:bridgeId/revoke`）需要 `debugging:use`，且只能操作当前用户拥有的 Bridge；撤销会立即使 bridge token 失效，阻止新的 WebSocket 连接。重命名只更新展示用机器标签，不轮换凭据，也不扩展 scope。

具有 `users:manage` 的本组织管理员和平台超级管理员可通过 `/api/v1/device-bridges/organization` 盘点、撤销本组织成员的 Bridge，不改变设备执行所有权或人工批准要求。目录不含认证凭据与配对密钥。管理员撤销将操作人、所有者、目标和原因与 Bridge／token 撤销在同一事务提交，重复撤销保留原结果；提交后断开本地连接并拒绝待处理的 RPC。WebSocket 授权复核完成前不能接收设备 RPC，后续消息及每个心跳周期也会复核凭据，使其他 API 进程上的已撤销或过期连接关闭。

平台超级管理员可在 `/organization/bridges` 更正操作组织内的 Bridge 显示名称。`PATCH /api/v1/device-bridges/organization/:bridgeId` 接收 `machineLabel`，并在同一事务提交显示名称与 `device-bridge-admin-rename` 审计。审计标识实际操作人、Bridge 和所有者。原连接、凭据、所有权和撤销状态保持不变，设备所有者可在个人设备列表中查看新名称。

## 不可信子进程执行（DTS 校验门禁）

P2 配置集基线校验门禁用系统 `dtc` 二进制编译用户提供的 DTS 内容（`server/modules/parameter-files/dtcValidator.ts`）。DTS 内容属于不可信输入（项目成员上传/编辑），子进程边界必须保持受限：

- **独立临时目录**：每次校验都写入全新的 `mkdtemp` 目录，`finally` 块中统一清理——包括 spawn 出错、超时或异常场景；校验从不写入共享或可预测路径。
- **最小环境变量**：子进程拿到 `PATH` 以及已存在的用户身份变量（`HOME`、`USER`、`LOGNAME`）（`minimalEnv()`），API key、数据库 URL、SSH agent socket 等进程 secret 都不会传给 `dtc`。未设置的身份变量直接省略，不编造。
- **硬超时**：每次 `dtc` 调用都受超时控制（`DtcValidateOptions.timeoutMs`，默认 10 秒），超时会向子进程发送 `SIGKILL`，避免畸形或恶意 `.dts` 文件无限期挂住发布/导出路径。
- **不假设网络可用**：沙箱不为 `dtc` 提供也不预期出站网络访问；未来任何需要网络访问的校验器实现都应当作新的威胁模型评审，而不是增量改动。
- **固定 argv，无 shell 拼接**：文件名和路径作为 `spawn` 的 argv 元素传入，从不拼接进 shell 字符串，DTS 文件名无法注入 shell 元字符。
- **可审计的降级路径**：`dtc` 不在 `PATH` 上时，校验器按 `DTS_VALIDATION_MODE` 降级（`block` 失败关闭，`warn`/`off` 放行并记录诊断），而不是静默跳过校验；每次门禁运行——包括降级场景——都写 `validation.gate` 审计事件（见 `docs/zh-CN/developer/environment-variables.md`）。
- **生产失败关闭工具链（基线发布 / Admin 校验）**：release 模式的原生编译与合并树检查（`dtc` + `fdtoverlay`）用于**基线发布门禁与 Admin `validateConfigRevision` 辅助**，不用于日常语义合入/写回。生产环境不得绕过这些 L2 门禁。API 与 CLI 门禁共用项目/受管二进制解析器；无效显式路径失败关闭，runtime 不自动安装工具。绕过触发 critical 告警 `WiseEffConfigPublishValidationBypass`。语义身份切换仅限维护窗口且只能整快照恢复——见 `docs/runbooks/parameter-identity-cutover.md`。迁移证据保留遗留 ID/值，但不得把 `recommended_value` 自动提升为 schema default 或 policy。在干净非客户快照演练完成前，**TD-042 仍为 BLOCKER**。
- **容器化沙箱评估（TD-040 / B5）**：**本期不实现**。评估结论：维持受限 OS 子进程（`tmpdir` + 最小环境变量 + 硬超时 + 固定 argv）作为默认隔离边界。若后续威胁模型需要强于当前子进程的隔离，再单独立项评估容器/gVisor 方案。

**导出数据分级：** `exportFile`/`exportConfigSet` 返回的正是项目已存储的同一份 DTS/JSON 参数内容（不含凭据、token 或跨租户数据），因此导出响应的敏感级别与源参数文件相同，均要求 `admin:access`，与配置集/基线其他接口一致。导出 bundle 通过 HTTP 响应体返回，供调用方手动提交到 Git；后端不会把它写入共享或公开位置，持久化导出 bundle 的调用方需要自行套用与源仓库一致的访问控制。

## Secret 和备份安全

- S3-compatible 对象存储凭据、signed URL、带密码的数据库 URL、bearer token、Agent API key 都不能提交。
- 备份/恢复证据只能提交脱敏后的摘要、计数、对象 key/prefix 和命令状态，不能提交数据库 dump 或对象内容。
- Restore drill 必须使用隔离数据库和对象存储目标。恢复到 live production database、live bucket 或 live prefix 是安全违规。
- `/metrics` 是运维证据，不是公开 API；pilot/production 必须通过私有网络、VPN、allowlist、mTLS 或更强控制保护。

## 参考

- [docs/design-docs/security-governance.md](design-docs/security-governance.md)
- [docs/design-docs/domain-model.md](design-docs/domain-model.md)
- [docs/design-docs/api-contract.md](design-docs/api-contract.md)
- [docs/security/README.md](security/README.md)
- [docs/runbooks/identity-provider.md](runbooks/identity-provider.md)
