# 执行计划治理

> English: [English](../PLANS.md)

2026-09-16 执行修订：[#849/#853 完整 todolist](exec-plans/active/2026-09-16-849-853-closure-todolist.md) 记录当前顺序及逐项用户确认规则。用户明确将本项目后续浏览器验收改为单 PC `1440x900`，替代下文旧三视口要求；其他操作与 S1/S2 门禁保留。历史视口结果仍是历史证据，旧轮次状态由 T0.6 对账。

跨会话、多团队、架构调整、高风险发布或明确契约要求的工作使用持久执行计划；其他有界任务可使用任务或 PR 摘要。文件数量本身不触发计划要求。既有活动计划继续保留原有门禁。

普通开发遵循[开发工作流](agents/development-workflow.md)。[智能体交付执行协议](agents/agent-delivery-protocol.md)的状态机和预算仅适用于明确采用该协议的程序及既有封存项目；其开头的目标型交付描述不是全仓强制要求。普通安全、迁移工作仍需风险用例和独立评审，但不自动继承封存编排。

WiseEff 主要用于 PC。[界面质量检查清单](developer/ui-quality-checklist.md)以受影响页面的桌面检查取代通用三视口强制走查；显式功能或发布验收另行保留。以下活动登记、冻结节点和历史证据不因此重写。

## 使用方式

- [项目设备树按参数库纳管](exec-plans/active/2026-12-09-project-managed-dts.md)涵盖项目纳管范围查询、跨修订源码复用和管理员主动发现驱动。

参数库实施已完成：[归档计划](exec-plans/completed/2026-11-05-parameter-library.md)，规格 #1513、任务 #1514–#1520。[PR #1521](https://github.com/tzrea1-Q/WiseEff/pull/1521) 跟踪最终候选 CI 和用户审阅；未包含主线合并或部署。

已完成模块结构传输：[方案](exec-plans/completed/2026-11-03-module-structure-transfer.md)、规格 [#1493](https://github.com/tzrea1-Q/WiseEff/issues/1493)、实现与验收 [PR #1505](https://github.com/tzrea1-Q/WiseEff/pull/1505)。

- [用户模板批量创建](exec-plans/active/2026-11-07-user-bulk-import.md)：2026-11-07 经 Q17 确认完整方案；[规格 #1530](https://github.com/tzrea1-Q/WiseEff/issues/1530) 及获批准子任务 #1531–#1534 已发布并标记 `ready-for-agent`，原生依赖为 #1531 → #1532 →（#1533、#1534）。单组织 XLSX 至多创建 500 个本地账号，逐行密码、多角色、预检、整批确认及安全重试。用户随后通过 `implement-spec` 授权在 `codex/user-bulk-import` 完整实施，取代规划阶段的暂缓要求；实现与验证进行中。
- [组织管理整改](exec-plans/active/2026-10-24-organization-management-remediation.md)：修复 40 项界面、流程与授权审查问题；实施及当前候选验证进行中。
- [共享 UI 契约与开发验证闭环](exec-plans/active/2026-10-15-ui-contract-verification.md)：#1187/#1188 冻结剩余消费者、当前 main 失败、暂定 CI 分组及统一累计时间/计算预算；实施与效果指标仍待验收。
- [统一 SearchField 与模糊搜索](exec-plans/active/2026-09-16-unified-fuzzy-search.md)：单一 SearchField 原语、仓库自研多字段模糊内核、明确的 Search Profile，并迁移全部搜索输入；不得替换服务端检索或原文查找引擎。
- [本地 Device Bridge 多账号重新绑定](exec-plans/active/2026-09-16-bridge-multi-account-repair.md)：保持 `/device-bridges/mine` 的用户 + 组织隔离，用新配对码把同一台机器重新绑定到当前账号，重建 Bridge 0.1.1 制品，并停止把“本机属于其他账号”写成令牌过期。
- [项目审核角色治理正式方案](exec-plans/active/2026-09-15-project-review-role-governance.md)：按项目配置审核角色、安全修改组织角色及完整参数审核流程；P1–P3 已完成，P4 验收与交付进行中。
- [参数流程统一与种子数据对齐](exec-plans/active/2026-09-14-parameter-unification-and-seed-parity.md)：[规格 #849](https://github.com/tzrea1-Q/WiseEff/issues/849) 已发布并标记 `ready-for-agent`；D01–D10、S1／S2 已确认，并按 2026-09-15 修正缩小到 DTS／JSON。PU-00 至 PU-08 覆盖完整示例 DTS 基底、两格式完整流程／消费者、配置模型、113 个厂商输入与 4 项兼容种子，以及受控离线归档。YAML／TOML／ENV 项目源和 8 项兼容种子延期到 [TD-124](exec-plans/tech-debt-tracker.md)，厂商 YAML 定义元数据继续支持；实现尚未开始。
- [智能体开发与验证效率优化](exec-plans/active/2026-09-13-agent-delivery-efficiency.md)：#828；先完成 EFF-00 基线与 W0 诊断，再交付等价 L1、影子工具和实测优化。模块启用在证据门槛满足前保持 `observation-pending`。
- [Catalog 第二轮交付](exec-plans/active/2026-09-05-catalog-r2-delivery.md)：#814–#820 的 Policy、批量查询、Proposal、Agent 与浏览器证据修复；OP-09 不在本轮执行范围。

- 本页和英文版是相互链接的独立文档；不要在同一篇文档里混写中文和英文正文。
- 命令、路径、环境变量、API 路径、角色名、状态名和脚本名称保持英文原样，避免复制时出错。
- 修改相关功能时，请同时更新英文版和中文版；如果只更新一侧，`npm run docs:check` 应阻止完成。
- 同一计划文件名不得同时出现在 `active/` 和 `completed/`（中英目录均适用）；`docs:check` 会拦截。
- 若中文页与源码、测试或英文页冲突，以源码、测试和当前英文页为准，并在同一变更中修正中文页。

## 关键阅读点

- [技术与测试文档融合已完成](exec-plans/completed/2026-09-06-technical-test-documentation.md)：既有体系内的研发接手材料与 20 个中英文测试设计用例；仅文档检查，schema 校验因缺少 pgvector 跳过。

- 先确认该文档属于哪个决策面：core。
- 阅读英文版中的完整细节、表格和命令，再用本页确认中文语境下的执行边界。
- 已完成实现见 `docs/exec-plans/completed/`（含工作流发现面可见性 `2026-08-18-workflow-discovery-visibility.md`，#556；2026-08-18 属性键源文件 cutover 与余量方案 `2026-08-18-property-key-source-cutover.md`、`2026-08-19-property-key-cutover-remainder.md`，#544/#549/#553/#555/#558；TD-117 已按接受残留关闭；2026-08-18 CI 反馈环 `2026-08-18-ci-feedback-loop-optimization.md`，#523–#525；2026-08-17 归档的路径可达 C1–C4、产品反馈、拓扑 review 第 3–6 轮、通知中心、配置工作台缺陷修复、以及小泽审批失败恢复 TD-102 / TD-094；2026-08-17 第二轮归档的已落地 DTS 工作台/种子、归属/驱动注册/overlay、参数后台 UX/IA、批导/Excel、日志组织解耦、个人总览、ADB/HDC、调试后台、Device Bridge 阶段 1/2、小泽回合 UX、CORS bootstrap；定义身份纠错 `2026-08-04-parameter-definition-identity-correction.md`，#504；以及 2026-08-17 归档的归属 deferred D-AG-01–04 证据收口 `2026-08-01-attribution-deferred-implementation.md`）。不要把那些计划重新当成活跃工作。
- `exec-plans/completed/2026-08-27-issue-640-debug-node-delete.md`：Issue #640 增加带历史保护的调试节点永久删除、binding 级联、脱敏审计、API/UI 并发收敛和 mock runtime 状态同步。
- `exec-plans/completed/2026-08-25-dts-bridge-target-detection.md`：Issue #630 让 DTS 目标检测使用 health 确认且已注册的 Device Bridge，使旧协议/Bridge 响应失效，保留结构化错误，并把本地浏览器证据与真实 Windows/HDC 验收分开记录。
- `exec-plans/completed/2026-08-24-compact-application-footer.md`：已为普通登录后路由增加随内容滚动的紧凑页脚，并在现有首页大型页脚增加信息行；版权所有者、版本和联系方式使用构建期配置；复用带当前页上下文的产品反馈入口；明确排除认证/故障/全高工作台；应用壳、响应式、无障碍和中英文文档门禁均已验证。
- `exec-plans/completed/2026-08-22-deterministic-tech-debt-parallel-closeout.md`：确定性并行收口经 #575 / #576 / #577 关闭 TD-071 / TD-073 / TD-059。
- `exec-plans/completed/2026-08-22-deterministic-tech-debt-parallel-closeout-wave-2.md`：第二批确定性并行收口经 #580 / #582 / #583 / #585 关闭 TD-109 / TD-018 / TD-077 / TD-114。
- `exec-plans/completed/2026-08-22-deterministic-tech-debt-parallel-closeout-wave-3.md`：第三批经 #588 / #589 / #591 / #592 关闭 TD-072 / TD-110 / TD-031 / TD-112；TD-003/012/075/076 与其它无关前端余量继续 Open。
- `exec-plans/completed/2026-08-22-deterministic-tech-debt-parallel-closeout-wave-4.md`：#598–#607 完成后归档；TD-067、TD-105、TD-014、TD-122 按 merged evidence 关闭，TD-005 有界治理切片完成但 TD-005 诚实保持 Open，陈旧 hotspot 计划归档且不虚构 tracker 关闭项。
- `exec-plans/completed/2026-08-22-acceptance-baseline-integrity.md`：TD-122 在最终 clean `main@493a257a1` 上完成 owned/fresh Gate0：visual 20/20、browser 127 expected / 29 planned skipped / 0 unexpected、operation evidence 完整、nested 11/11 清理、root 精确清理、artifact 0 violation，并发布合法 `latest-full.json`。
- `exec-plans/completed/2026-08-22-xiaoze-run-timeline-streaming-metadata-closeout.md`：已补 assistant message 的 `runSteps` / `runId` metadata 中英设计说明，并归档误用 TD-031 编号的旧 timeline 计划。
- 2026-08-23 的有界计划治理清单已归档 organization administration（#560）、local evaluation auth hardening（#563）、node-only debugging 与 DTS parameter workbench，并逐项补充实施/取代元数据。它不是 repo-wide inventory，因此 TD-005 继续 Open。
- `exec-plans/completed/2026-07-08-project-hotspot-scoring-redesign.md`：精确四维 API 合同、中英 successor 文档与 API-mode Parameter Home 浏览器门禁完成后，热点计划已归档。
- 当前仍有剩余工作的计划：

### 路线图

- [目录导入与激活性能](exec-plans/active/2026-11-25-catalog-publication-cost.md)跟踪大目录下的小批量导入、编译检查点及目标机验收。

- `docs/exec-plans/active/development-roadmap.md`：长期交付路线图；不受 feature plan 归档元数据约束，也不属于本轮 TD-005 有界清单。

### 等待外部输入或目标环境

- `exec-plans/active/2026-08-12-agent-log-analysis-system.md`：P1–P3b 已在 `main`。剩下的是专家标注金标准案例、第二个试点域、以及人工 judge 校准记录——不是开放 PR。残留 TD-090 / TD-103 / TD-116；TD-105 retention 已由 Wave 4 #599 独立关闭。
- `exec-plans/active/2026-10-18-log-analysis-skill-platform.md`：提议中的后续计划（ADR-0047）——按业务模块构建分析技能（诊断流程、声明式解析与解码、知识、源码快照、产品内测试），共享接收、文件管理、信号和有界 Agent。仅设计；阶段 S1–S5，沙箱化解析脚本后续提供（S6）。
- `exec-plans/active/2026-07-16-parameter-topology-schema-management.md`：语义身份实现已落地；**TD-042** 在干净快照演练完成前仍阻断“生产 cutover 就绪”声明。各轮 review 计划已在 `completed/`。
- `exec-plans/active/2026-05-29-wiseeff-m5-2-staging-pilot-evidence-execution.md` 与 `2026-05-29-wiseeff-m5-2-non-hdc-target-evidence-closure.md`：M5.2 目标环境证据。
- `exec-plans/active/2026-06-02-wiseeff-m6-2-identity-user-governance.md` 至 `2026-06-02-wiseeff-m6-6-release-rollback-capacity-gate.md`：自托管身份、备份、队列、可观测、发布/回滚/容量证据（TD-019–025）。

### 自托管操作体验

- `exec-plans/active/2026-08-20-self-hosted-one-command-upgrade.md`：成熟的源码 checkout 升级入口——锁定唯一目标、停机前构建、停止队列/写入、验证 PostgreSQL/对象存储/Redis 恢复点、保留数据地完整重建服务、健康门禁、继续与显式恢复。实现已包含部署用户权限、历史镜像恢复、持久构建诊断、Node 基础镜像离线准备，以及受限网络代理/npm 源/组织批准 CA 契约；无法安装 CA 的主机另有两把钥匙控制的仅构建期 insecure TLS fallback。干净的非客户前向/恢复和无 CA 目标机证据仍待完成。
- `exec-plans/active/2026-08-18-self-hosted-setup-wizard.md`：OpenClaw/Hermes 风格的终端配置向导——只问人必须决定的项、自动生成密钥、分段重配、doctor。实现分支 `cursor/selfhost-setup-wizard-24de`。
- `exec-plans/active/2026-08-18-self-hosted-ip-lab-profile.md`：无域名 IP 实验室 profile——自动生成密钥、HTTP 或 Caddy 自签证书、一键 bootstrap，以及管理员可见的 ChargeLab 演示数据。配置向导的前置条件。

### 仍待做的产品与 UX

- `exec-plans/active/2026-09-13-catalog-publication-runtime-acceptance.md`：RA-01–RA-04 把已合入的 PR #827（`1059acb57`）接到隔离实际服务器验收：标准 Compose 管理进程、可执行预检/接管/授权/启用、升级冻结接线、诚实 M1 终态。不是生产启用。不重做 CP-02–CP-10，不重开 #824。
- `exec-plans/active/2026-09-12-catalog-authoring-publication.md`：产品内 Catalog 定义编写与在线发布（ADR-0043）。CP-00–CP-10 已由 #827 合入。剩余 CP-12 / 生产启用需单独授权。本程序不重开冻结的 Wayfinder #668 节点图，也不捆绑 #824。
- `exec-plans/active/2026-09-05-parameter-catalog-review-remediation.md`：F1–F7 与 INT-01 已由 #812（`35cbfb18e`）合入 `main`。剩余工作是 OP-09 / #811 / INT-02 在 #735 合同下的目标机证据。程序 #802 保持打开。OP-09 需人工授权，不是智能体 cutover。本计划不重开冻结的 Wayfinder #668 nodes。
- `exec-plans/active/2026-09-01-wayfinder-canonical-parameter-catalog-replacement.md`：Wayfinder #668 的完整实现规格。G0 与 G0.1 已合入；Phase A 已发布 #683–#735，Phase B/Phase C 已完成；S0-ID、S0-FIX 与 S1-BND 已分别通过 PR #739、#743、#741 关闭。G0.2 引入仓库交付协议。G0.3 提高开发并发、要求专用 lane PostgreSQL 与角色忠实的本地验收，并禁止把 Hosted 当调试器，但不改变任何冻结 node 或 dependency edge。launch graph 保持 53 nodes 与 `CD=90`、`CF=54`、`ID=27`、`RE=18`；S13-PROGRAM/S14-PROGRAM 继续作为 Temporal 工作延后。G0.2/G0.3 不声称新的实现、Hosted、target、release 或 production evidence。剩余 launch Issues 遵守 `docs/agents/catalog-launch-operating-rules.md`。

#### Wayfinder #668 Phase A launch 映射

numeric database ID 与 GraphQL node ID 使映射不依赖 Issue 标题展示。本表是 Phase A snapshot 的 publisher-owned 精确映射；Phase B 必须先复审并合入这些文档，Phase C 才可启用 S0-ID。

| Node | Issue | Database ID | GraphQL node ID |
| --- | --- | --- | --- |
| `S0-ID` | #683 | `5311617399` | `I_kwDOSVLD3c8AAAABPJjZdw` |
| `S0-RAT` | #684 | `5311620341` | `I_kwDOSVLD3c8AAAABPJjk9Q` |
| `S0-FIX` | #685 | `5311629076` | `I_kwDOSVLD3c8AAAABPJkHFA` |
| `S1-BND` | #686 | `5311629415` | `I_kwDOSVLD3c8AAAABPJkIZw` |
| `S1-CMP` | #687 | `5311629764` | `I_kwDOSVLD3c8AAAABPJkJxA` |
| `S2-SCH` | #688 | `5311630186` | `I_kwDOSVLD3c8AAAABPJkLag` |
| `S2-RBAC` | #689 | `5311630643` | `I_kwDOSVLD3c8AAAABPJkNMw` |
| `S2-PGH` | #690 | `5311630952` | `I_kwDOSVLD3c8AAAABPJkOaA` |
| `S3-RUN` | #691 | `5311631317` | `I_kwDOSVLD3c8AAAABPJkP1Q` |
| `S3-INS` | #692 | `5311631684` | `I_kwDOSVLD3c8AAAABPJkRRA` |
| `S3-VFY` | #693 | `5311632218` | `I_kwDOSVLD3c8AAAABPJkTWg` |
| `S4-REG` | #694 | `5311632561` | `I_kwDOSVLD3c8AAAABPJkUsQ` |
| `S4-EVD` | #695 | `5311632931` | `I_kwDOSVLD3c8AAAABPJkWIw` |
| `S4-REV` | #696 | `5311633318` | `I_kwDOSVLD3c8AAAABPJkXpg` |
| `S5-RSL` | #697 | `5311633687` | `I_kwDOSVLD3c8AAAABPJkZFw` |
| `S5-PRP` | #698 | `5311634056` | `I_kwDOSVLD3c8AAAABPJkaiA` |
| `S6-BND` | #699 | `5311634422` | `I_kwDOSVLD3c8AAAABPJkb9g` |
| `S6-VAL` | #700 | `5311634925` | `I_kwDOSVLD3c8AAAABPJkd7Q` |
| `S6-WFA` | #701 | `5311635272` | `I_kwDOSVLD3c8AAAABPJkfSA` |
| `S7-CLS` | #702 | `5311635603` | `I_kwDOSVLD3c8AAAABPJkgkw` |
| `S7-MAP` | #703 | `5311635944` | `I_kwDOSVLD3c8AAAABPJkh6A` |
| `S7-ARC` | #704 | `5311636452` | `I_kwDOSVLD3c8AAAABPJkj5A` |
| `S7-ORC` | #705 | `5311636772` | `I_kwDOSVLD3c8AAAABPJklJA` |
| `S8-CON` | #706 | `5311637153` | `I_kwDOSVLD3c8AAAABPJkmoQ` |
| `S8-READ` | #707 | `5311637559` | `I_kwDOSVLD3c8AAAABPJkoNw` |
| `S8-GOV` | #708 | `5311638057` | `I_kwDOSVLD3c8AAAABPJkqKQ` |
| `S8-LEG` | #709 | `5311638395` | `I_kwDOSVLD3c8AAAABPJkrew` |
| `S9-PRT` | #710 | `5311638746` | `I_kwDOSVLD3c8AAAABPJks2g` |
| `S9-CAT` | #711 | `5311639049` | `I_kwDOSVLD3c8AAAABPJkuCQ` |
| `S9-GOV` | #712 | `5311639584` | `I_kwDOSVLD3c8AAAABPJkwIA` |
| `S9-BRW` | #713 | `5311639914` | `I_kwDOSVLD3c8AAAABPJkxag` |
| `S10-PER` | #714 | `5311640256` | `I_kwDOSVLD3c8AAAABPJkywA` |
| `S10-VMP` | #715 | `5311640597` | `I_kwDOSVLD3c8AAAABPJk0FQ` |
| `S10-DCP` | #716 | `5311641082` | `I_kwDOSVLD3c8AAAABPJk1-g` |
| `S10-API` | #717 | `5311641367` | `I_kwDOSVLD3c8AAAABPJk3Fw` |
| `S10-UI` | #718 | `5311641721` | `I_kwDOSVLD3c8AAAABPJk4eQ` |
| `S10-RPT` | #719 | `5311642129` | `I_kwDOSVLD3c8AAAABPJk6EQ` |
| `S11-UPG` | #720 | `5311642664` | `I_kwDOSVLD3c8AAAABPJk8KA` |
| `S11-RP` | #721 | `5311643014` | `I_kwDOSVLD3c8AAAABPJk9hg` |
| `S11-APL` | #722 | `5311643358` | `I_kwDOSVLD3c8AAAABPJk-3g` |
| `S11-REC` | #723 | `5311643750` | `I_kwDOSVLD3c8AAAABPJlAZg` |
| `S12-CGH` | #724 | `5311644127` | `I_kwDOSVLD3c8AAAABPJlB3w` |
| `S12-TOP` | #725 | `5311644630` | `I_kwDOSVLD3c8AAAABPJlD1g` |
| `S12-PRJ` | #726 | `5311645008` | `I_kwDOSVLD3c8AAAABPJlFUA` |
| `S12-FIL` | #727 | `5311645321` | `I_kwDOSVLD3c8AAAABPJlGiQ` |
| `S12-AGT` | #728 | `5311645856` | `I_kwDOSVLD3c8AAAABPJlIoA` |
| `S12-LOG` | #729 | `5311646318` | `I_kwDOSVLD3c8AAAABPJlKbg` |
| `S12-DBG` | #730 | `5311646689` | `I_kwDOSVLD3c8AAAABPJlL4Q` |
| `S12-DTS` | #731 | `5311647176` | `I_kwDOSVLD3c8AAAABPJlNyA` |
| `S12-KNW` | #732 | `5311647549` | `I_kwDOSVLD3c8AAAABPJlPPQ` |
| `S12-MOD` | #733 | `5311648036` | `I_kwDOSVLD3c8AAAABPJlRJA` |
| `S12-OPS` | #734 | `5311648532` | `I_kwDOSVLD3c8AAAABPJlTFA` |
| `RI-01` | #735 | `5311648867` | `I_kwDOSVLD3c8AAAABPJlUYw` |

`S13-PROGRAM` 延后到两个真实 release、90 天真实时间、按类别 30 天零使用窗口以及可问责的 `legacy-read-sunset` approval 全部存在之后。`S14-PROGRAM` 延后到 S13 完成，并且一个单独批准的 cleanup release 具备真实 retention、recovery point、restore 与 zero-dependency 证据之后。两者都不是 launch Issue，也不得交给 agent。
- `exec-plans/completed/2026-08-29-effective-driver-populated-upgrade-repair.md`：通过追加式修复迁移、默认 effective catalog projection 与升级 catalog readiness 门禁，补齐 Issue #649 的自托管存量数据库升级缺口。

- `exec-plans/active/2026-08-28-node-write-observation-outcomes.md`：在服务、Bridge、API、mock 与 UI 中把普通节点写命令执行和写后观测拆开；保留快照/回滚，同时停止对新写入做基于相等性的 mismatch 判定。真实 HDC/ADB readiness 继续属于条件目标环境证据。
- `exec-plans/active/2026-08-17-launch-actionable-tech-debt-closeout.md`：上线窗口可关闭、且不需要 HDC / 专家日志 / 目标环境的技术债收口。批次 1 已归档归属证据并把 `2026-08-01-attribution-deferred-implementation.md` 移到 `completed/`；批次 2 已关闭 TD-056（参数文件回滚 / 操作者显示名）；批次 3 已合入 `main`——TD-057 经 #513，TD-079 hierarchical-modules 经 #511，import-wizard 经 #512。批次 4 已于 2026-08-18 合入：工作台夹具 #516、语义 file-sync #519、dts-reload 交接/形态 #517、DTO 校验 #515、render harness #518、治理 ADR #520。**TD-079 已关闭**（`fix/td-079-flip-ci-acceptance`，共享 CI 验收为 post-cutover）。TD-082 已由 #507 合入 `main`。第二波 H–N（2026-08-18）：TD-013 经 #529 关闭，TD-066 经 #531 关闭；TD-075 / TD-097 仍为**部分**开放，TD-014 后续已在第四波经 #600 关闭。第一批确定性收口经 #575 / #576 / #577 关闭 TD-071 / TD-073 / TD-059，reload workflow sheet 不属于 TD-059；第二批经 #580 / #582 / #583 / #585 关闭 TD-109 / TD-018 / TD-077 / TD-114，TD-003/012 与 TD-075/076 仍 Open。第三批随后经 #588 / #589 / #591 / #592 关闭 TD-072 / TD-110 / TD-031，以及限定为 `/parameter-admin/projects` Admin list 的 TD-112。
- **TD-068 交付图：** ADR-0038 与父规格 #609 已定义安全模型。#610 建立共享可信上下文、策略和审计 seam；#611–#615 依次重建 Xiaoze 持久溯源、迁移 DTS 重载、贯通参数提交/治理/回写溯源，并收紧 legacy actor label 与验收证据。上述迁移票据落地前，TD-068 继续 Open。相邻的 debugging device-write 审计缺陷仍由 TD-123 单列，避免本工作膨胀为平台级审计重构。
- **分支与 PR：** 普通任务在适当功能分支完成定向验证，由获准的协调者建立一个可评审 PR，并在同一 PR 修复反馈；不默认关闭重开。实现子智能体不得修改 `main` 或开/合 PR。采用封存协议的既有程序保留 Scratch、`INTEGRATION-READY`、独立审查与精确证据门禁。只有另外获得合并授权且门禁通过后才可合入；不重置其他工作树。持久计划仍需 `## Git & PR Workflow`，记录分支、停止边界和必要证据。
- **Agent 技能：** 按需使用描述匹配的 `.agents/skills/` 仓库技能。外部技能包是可选能力，缺失不阻塞普通开发；不重建已退役的 `docs/superpowers/**` 工作流。持久实现计划继续放在 `docs/exec-plans/active/`。
- 任何 target-environment readiness、pilot-ready、release-ready 结论都必须有真实目标环境证据，不能由本地 skip 代替。

### 最近完成

- `exec-plans/completed/2026-08-27-debug-node-cascade-delete-module-consistency.md`：已用带审计的事务清理取代调试节点历史保护，删除节点 operation、event、snapshot、binding 和节点本身；同时阻止仅按旧模块名称引用的模块被误判为空后删除或再次以筛选幽灵项出现。
- `exec-plans/completed/2026-08-27-xiaoze-draggable-modeless-popup.md`：已完成桌面/平板小泽可拖动、可缩放非模态陪伴浮窗，包含浏览器本地布局持久化、键盘拖动/缩放/复位、跨路由连续性、业务 modal 层级、手机焦点陷阱全屏保留及本地 API-mode 验收/质量证据。

## 文档与界面覆盖

所有持久活动实施计划（`development-roadmap.md` 除外）继续包含文档影响矩阵和文档更新门，维护相应中英文页面，并在完成前运行 `npm run docs:check`。未写独立计划的有界界面交互变更，仍须在任务或 PR 摘要中记录受影响的验收需求、操作 ID、自动化覆盖和证据生成影响；缩短记录不等于取消行为覆盖。

## 同类中文文档

- [docs/zh-CN/root/AGENTS.md](root/AGENTS.md)
- [docs/zh-CN/root/README.md](root/README.md)
- [docs/zh-CN/root/CONTRIBUTING.md](root/CONTRIBUTING.md)
- [docs/zh-CN/root/ARCHITECTURE.md](root/ARCHITECTURE.md)
- [docs/zh-CN/README.md](README.md)
- [docs/zh-CN/frontend.md](frontend.md)
- [docs/zh-CN/PLANS.md](PLANS.md)
- [docs/zh-CN/QUALITY_SCORE.md](QUALITY_SCORE.md)
