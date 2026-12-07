# API 错误模型

> English: [English](../../api/errors.md)

这是 API 文档，说明认证、错误模型、调用示例和合同维护方式。

## 使用方式

- 本页和英文版是相互链接的独立文档；不要在同一篇文档里混写中文和英文正文。
- 命令、路径、环境变量、API 路径、角色名、状态名和脚本名称保持英文原样，避免复制时出错。
- 修改相关功能时，请同时更新英文版和中文版；如果只更新一侧，`npm run docs:check` 应阻止完成。
- 若中文页与源码、测试或英文页冲突，以源码、测试和当前英文页为准，并在同一变更中修正中文页。

## 关键阅读点

- 先确认该文档属于哪个决策面：api。
- 阅读英文版中的完整细节、表格和命令，再用本页确认中文语境下的执行边界。
- 任何 target-environment readiness、pilot-ready、release-ready 结论都必须有真实目标环境证据，不能由本地 skip 代替。
- 新增错误码 `RATE_LIMITED` 对应 HTTP 429，用于本地账号登录/注册滑动窗口限流。完整码表见英文版。
- 规范参数目录冻结 `SERVICE_UNAVAILABLE` / 503（`details.reason = catalog-not-ready`）以及 PCAT 稳定 `details.reason` 集合，并增加 CP-00 发布 reason（403/409/422；job GET 保持 200，`effective` 仅来自核验 Receipt，`active-superseded` 不是失败）。客户端必须按 reason 分支，不得解析 `message`。完整码表与 reason 列表见英文版。
- 查询发布任务时，HTTP 200 响应中的 `item.failure.reason = activation-timeout` 表示激活尝试超时。`failed-retryable` 表示发布管理器可以再次领取任务，客户端继续查询同一任务，无需再次提交候选。`failed-terminal` 表示自动处理已结束，客户端显示 `attemptCount` 并保留输入，管理员排除超时原因后可重新预览。
- 如果生成的目录发布包超过存储写入上限，创建候选返回 HTTP 500（`INTERNAL_ERROR`，`details.reason = artifact-too-large`，`retryable = false`）。事务回滚，编辑器保留草稿，管理员可检查发布包大小。

## 同名定义预览冲突

创建发布候选时，如果同一主体下已有相同属性键，或同一 ChangeSet 中重复创建该属性键，返回 HTTP 409（`CONFLICT`，`details.reason = definition-already-exists`，`retryable = false`）。保留草稿输入，找到已有定义进行修改，或修正属性键后重新预览。此情况属于定义冲突；被拒绝的预览不会持久化候选或发布产物。

## 同类中文文档

- [docs/zh-CN/api/README.md](README.md)
- [docs/zh-CN/api/authentication.md](authentication.md)
- [docs/zh-CN/api/errors.md](errors.md)
- [docs/zh-CN/api/examples.md](examples.md)
