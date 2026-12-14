# 自托管入口

> English: [English](README.md)

这是自托管运维文档，说明 Linux 自托管部署、存储、发布和模板使用方式。

初始化、日常启停、状态、日志、升级恢复、备份、监控和常见故障的统一入口见[自托管运维操作手册](operations.zh-CN.md)。

## 使用方式

- 本页和英文版是相互链接的独立文档；不要在同一篇文档里混写中文和英文正文。
- 命令、路径、环境变量、API 路径、角色名、状态名和脚本名称保持英文原样，避免复制时出错。
- 修改相关功能时，请同时更新英文版和中文版；如果只更新一侧，`npm run docs:check` 应阻止完成。
- 若中文页与源码、测试或英文页冲突，以源码、测试和当前英文页为准，并在同一变更中修正中文页。

## 关键阅读点

- 先确认该文档属于哪个决策面：self-hosted。
- 阅读英文版中的完整细节、表格和命令，再用本页确认中文语境下的执行边界。
- 任何 target-environment readiness、pilot-ready、release-ready 结论都必须有真实目标环境证据，不能由本地 skip 代替。
- 自托管入口是 [配置向导](setup.zh-CN.md)：`./scripts/setup.sh`。只有 IP、没有域名时走 [IP 实验室 profile](ip-lab.zh-CN.md)。不要手工复制 `.env.example` 去填 Let's Encrypt 域名。该路径是实验室/演示，不是试点或发布就绪证据。
- 已运行的 checkout 使用 [升级入口](upgrade.zh-CN.md)：先一次性执行 `sudo ./scripts/upgrade.sh prepare-host --yes` 规范化部署用户的 Docker、journal 与备份目录权限；之后由部署用户无 `sudo` 执行 `./scripts/upgrade.sh plan` 和 `./scripts/upgrade.sh apply`。不传 `--ref` 时默认解析最新 `origin/main`，受控发布可传 `refs/tags/<release>` 或 SHA。遇到操作锁时使用 `lock-status` 和可重复执行的 `unlock`，不要手删锁文件。`setup.sh` 仍只负责首次配置、启动和 provision，不是升级入口。
- 页脚版权所有者、版本和联系方式属于构建期公开配置。可复制示例、重新构建要求和页面核对步骤见[配置应用页脚](../../docs/zh-CN/developer/environment-variables.md#配置应用页脚)。
- 企业受限网络先用 `./scripts/build-network.sh init` 创建 `.build-network.env`，由部署用户编辑，再用 `./scripts/build-network.sh status` 查看无凭据摘要。setup 与 upgrade 共用这份代理、内部 npm 源、组织批准 CA 和构建 TLS 契约；无法安装 CA 的主机可使用文档化的仅构建期 `insecure` 策略，但每次构建都要单独授权，运行时 TLS 和包完整性/签名仍保持开启。详见[受限网络构建配置](upgrade.zh-CN.md#受限网络构建配置)。自托管 runtime 要求 Docker Compose v2。
- stock 自托管拓扑只支持一个 API 副本。`./scripts/compose` 对 `up --scale api=...`、`up --scale=api=...` 和独立的 `scale api=...` 只允许精确的 `api=1`；其他所有 `api=*` 值都会在调用 Docker 前被拒绝，其他服务的 scale 值原样透传。wrapper 只在顶层命令为 `up` 或 `scale` 时检查 scale 语法；`exec`、`run` 和其他命令的参数无需补字面 `--`，都会原样透传。对于 `up`，`--` 结束选项检查；对于 `scale`，它只结束选项，之后的 API operand 仍会校验。直接调用 Compose 只能绕过 guard，不能形成受支持的多 API 拓扑。
- 已收编、仍有旧示例参数且规范绑定为零的实例，使用经过审核的[示例参数重建指引](seed-rebuild.zh-CN.md)。该流程创建新恢复点并归档 Atlas/Aurora/Nebula 后再重建；不要在该实例上运行旧 M1 种子。
- 自托管运行镜像在构建时编译固定版本的 `dtc` 和 `fdtoverlay` 并检查版本。旧版内部演示初始化脚本 `./scripts/seed-demo-data.sh` 的 M1 阶段会在容器内真实编译三项目 overlay，不依赖宿主机安装。
- 修改镜像或 DTS seed 后运行 `npm run selfhost:check`、`npm run dtc:check -- --required` 和 `npm run dtc:seed:compile`。

## DTS 校验超时设置

平台预览、应用和修订校验分别限制每个工具进程的运行时间。已有部署自动使用下表默认值。可在 API 服务的 `.env` 中修改对应变量，重建服务容器后生效。取值为 1,000 至 900,000 之间的整数毫秒，无效值会回退至该阶段的默认值。

| 环境变量 | 默认值（毫秒） | 阶段 |
| --- | ---: | --- |
| `WISEEFF_DTS_BASE_TIMEOUT_MS` | 120000 | 编译基础设备树 |
| `WISEEFF_DTS_OVERLAY_TIMEOUT_MS` | 120000 | 分别编译每个 Overlay |
| `WISEEFF_DTS_MERGE_TIMEOUT_MS` | 300000 | 使用 fdtoverlay 合并全部 Overlay |
| `WISEEFF_DTS_STRUCTURE_TIMEOUT_MS` | 120000 | 校验合并后的设备树结构 |

项目校验包含一个 Overlay 时，默认允许原生工具累计运行 660 秒，每新增一个 Overlay 增加 120 秒。参数调试预检也使用上表的分阶段时限，另需为两次设备树回读（结构校验时限）、调试 Overlay 编译和试合并预留时间。若自定义了代理响应超时或 PostgreSQL 的 `idle_in_transaction_session_timeout`、`transaction_timeout`，请核对这些限制能否覆盖相关阶段，并为预处理和业务逻辑预留时间。离线绑定校验仍默认限制为 30 秒。

调试预检在每个 API 进程内单独缓存通过校验的项目 DTB，最多 64 项、合计 16 MiB，有效期 30 分钟。只有组织、项目、配置集、固化修订、平台版本、编译输入、工具链和时限均匹配时才可复用。重启或缓存淘汰后会重新构建。每次仍验证源码与预处理证明，重新编译调试 Overlay、试合并并核对参数值。项目设备树构建失败时，运行结果优先展示阻断错误，可展开查看编译告警。

生产 API（`WISEEFF_API_PROCESS=1`、生产认证和 PostgreSQL）首次收到相关请求时，会在同一容器启动一个 DTS 子进程。它使用独立的数据库连接池（最多 6 个连接，应用名 `wiseeff-dts`）。预览、确认、完整的定版检查、创建快照及定版共用 2 个执行名额和 6 个排队名额。队列满时返回 429。进度和只读缓存查询有独立名额。若进程中断，刷新核对修订后再决定是否重试。

按 `requestId` 汇总 API 日志中的 `dts-operation-stage`，可区分预览、确认和定版检查各阶段耗时（`stageElapsedMs`）与累计耗时（`elapsedMs`）。`cache` 阶段的 `hit` 表示命中缓存，`joined` 表示等待相同输入的编译，`pinned` 表示提交时复核同一次操作的编译结果。仅成功的严格编译结果进入进程内缓存，最多 64 条、16 MiB、30 分钟。重启后首次校验可能需要重新合并。

在 API 日志中筛选 `dts-toolchain-stage`，按 `runId` 汇总同一轮的记录。可查看实际耗时 `elapsedMs`、时限 `timeoutMs`、状态 `status`、退出码 `exitCode` 和工具版本。基础编译、Overlay 编译和合并成功时，`outputBytes` 分别记录对应二进制产物的字节数。Overlay 序号从 0 开始。没有 Overlay 时直接使用基础 DTB，跳过合并及合并后结构校验。

## 图形化监控

`publication-manager` 与 api/worker/web 使用同一应用镜像，命令为 `npm run publication:manager`，凭据只来自 `.env.publication-manager`。详见 [catalog-publication.zh-CN.md](catalog-publication.zh-CN.md)。

WiseEff 主服务启动后，在服务器的 `ops/self-hosted/` 目录执行：

```bash
./scripts/observability up
./scripts/observability status
```

该入口会启动 Prometheus、Grafana、Alertmanager、blackbox exporter、Node exporter、PostgreSQL exporter 和 Redis exporter，并自动配置 Prometheus 数据源和四套 WiseEff Dashboard，无需手工导入。

Grafana 默认只绑定服务器的 `127.0.0.1:3000`。从操作员电脑建立 SSH 隧道后，在本机访问 `http://127.0.0.1:3000`：

```bash
ssh -L 3000:127.0.0.1:3000 <user>@<server>
```

使用 `./scripts/observability logs -f`、`restart` 和 `down` 管理监控服务。`down` 不会停止 WiseEff 主服务，也不会删除任何 named volume。完整安全边界、端口覆盖、告警路由和目标证据要求见[可观测性运维](../../docs/zh-CN/runbooks/observability-operations.md)。

## Device Bridge（macOS portable）

portable 版 `wiseeff-bridge`（`.tar.gz`）不会自动注册 `wiseeff-bridge://` URL scheme。要通过浏览器完成配对，必须先注册 URL 处理器。

解压 portable 包并启动 standby 模式后：

```bash
./wiseeff-bridge start
./wiseeff-bridge register
```

`register` 会在 `~/.wiseeff/WiseEffBridgeLauncher.app` 创建轻量 `.app` wrapper，向 Launch Services 注册 `wiseeff-bridge://`，并将 handler 指向当前 portable 的 `cli.js`。运行 `wiseeff-bridge unregister` 可移除注册。

macOS `.pkg` 安装包会通过 `/Applications/WiseEff Bridge.app` 注册 URL scheme，无需执行 `register`。安装包构建说明见 [bridge-installer/README.zh-CN.md](./bridge-installer/README.zh-CN.md)。

## 同类中文文档

- [ops/self-hosted/README.zh-CN.md](README.zh-CN.md)
- [ops/self-hosted/ip-lab.zh-CN.md](ip-lab.zh-CN.md)
- [ops/self-hosted/storage/README.zh-CN.md](storage/README.zh-CN.md)
- [ops/self-hosted/storage/provider-decision.zh-CN.md](storage/provider-decision.zh-CN.md)
- [ops/self-hosted/releases/README.zh-CN.md](releases/README.zh-CN.md)
- [ops/self-hosted/releases/release-template.zh-CN.md](releases/release-template.zh-CN.md)
