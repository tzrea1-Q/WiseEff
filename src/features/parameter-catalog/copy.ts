import type { CatalogAuthorizedAction } from "@/application/parameter-catalog/authority";
import type {
  CatalogConflictReason,
  CatalogEmptyReason,
  CatalogRetiredTarget
} from "@/application/parameter-catalog/states";
import type { CatalogApiFailureReason } from "@wiseeff/dto-schemas";

export const catalogPageLabel = "参数定义目录";
export const catalogListLabel = "目录列表";
export const catalogNavigatorLabel = "模块导航";
export const catalogPageSizeLabel = "每页条数";
export const catalogPaginationLabel = "分页";
export const catalogPreviousPageLabel = "上一页";
export const catalogNextPageLabel = "下一页";
export const catalogResultCountLabel = "结果计数";
export const catalogResultCountUnavailable = "结果计数不可用，请重试。";
export const catalogHistoryLabel = "历史修订";
export const catalogHistoryOpenLabel = "查看历史";
export const catalogHistoryCloseLabel = "收起历史";
export const catalogPendingWorkLabel = "待审核事项";
export const catalogDetailLabel = "定义详情";
export const catalogAuthoringAccessHint = "如需编辑参数定义，请联系管理员开通参数目录编写权限。";
export const catalogDetailCloseLabel = "关闭定义详情";
export const catalogTimelineLabel = "定义时间线";
export const catalogSearchLabel = "搜索参数定义";
export const catalogDefinitionsLabel = "参数定义列表";
export const catalogReviewWorkLabel = "待审核事项";
export const catalogSelectDefinitionHint = "选择一项参数定义以查看身份、修订与时间线。";
export const catalogLoadingLabel = "正在加载目录";
export const catalogStaleLoadingLabel = "正在刷新目录发布，写入已暂停";
export const catalogUnregisteredHint = "该主体尚未登记。可阅读目录内容，放置尚未建立。";
export const catalogWritesPausedHint = "当前状态禁止写入";

export const catalogEmptyMessages = {
  "no-registrations": "当前发布中没有主体登记。",
  "no-definitions": "当前没有参数定义。",
  "no-review-work": "当前没有待审核事项。",
  "no-filter-match": "没有符合筛选条件的结果。"
} as const satisfies Record<CatalogEmptyReason, string>;

export const catalogRetiredMessages = {
  subject: "该主体已退役，历史记录仍可阅读，禁止新增操作。",
  definition: "该定义已退役或已弃用，历史记录仍可阅读，禁止新增操作。",
  registration: "该登记已退役，历史记录仍可阅读，禁止新增操作。",
  "legacy-surface": "旧版入口已退役，仅保留历史阅读。"
} as const satisfies Record<CatalogRetiredTarget, string>;

export const catalogActionLabels = {
  read: "查看",
  "register-subject": "登记主体",
  "retire-registration": "退役登记",
  "restore-registration": "恢复登记",
  "update-placement": "调整放置",
  "resolve-review-item": "处理审核",
  "create-proposal": "提出定义修订",
  "submit-proposal": "提交修订",
  "withdraw-proposal": "撤回修订",
  "accept-proposal": "接受修订",
  "reject-proposal": "驳回修订",
  "preview-publication": "新增定义",
  "publish-publication": "发布到目录",
  "review-high-risk-publication": "复核高风险发布"
} as const satisfies Record<CatalogAuthorizedAction, string>;

export const catalogSubjectTypeLabels = {
  driver: "驱动",
  "node-type": "节点类型",
  "configuration-schema": "配置模型"
} as const;

export const catalogLifecycleLabels = {
  active: "现行",
  deprecated: "已弃用",
  retired: "已退役"
} as const;

export const catalogRegistrationLabels = {
  unregistered: "未登记",
  active: "已登记",
  retired: "已退役"
} as const;

export const catalogTimelineKindLabels = {
  "catalog-publication": "目录发布",
  history: "授权历史",
  audit: "授权审计"
} as const;

export const catalogTimelineChangeLabels = {
  introduced: "首次纳入",
  content: "内容",
  documentation: "文档",
  lifecycle: "生命周期"
} as const;

export const catalogSheetTabs = {
  detail: "详情",
  timeline: "时间线"
} as const;

export function catalogErrorCopy(reason: CatalogApiFailureReason | "unknown"): string {
  switch (reason) {
    case "catalog-not-ready":
      return "目录发布尚未就绪，请稍后重试。";
    case "subject-not-published":
      return "该主体未出现在当前目录发布中。";
    case "definition-not-found":
      return "未找到该参数定义。";
    case "definition-already-exists":
      return "该主体下已存在同名参数定义，请在目录中找到已有定义进行修改。输入已保留。";
    case "subject-selector-occupied":
      return "该标识在同一主体类型和所属驱动范围内已有规范名称或正式别名。请检查现有主体。";
    case "forbidden":
      return "当前范围不可见该目录项。";
    case "release-drift":
      return "目录发布已变化，请刷新后重新确认。";
    case "publication-not-authorized":
      return "当前身份不能发布目录候选。";
    case "publication-capability-missing":
      return "缺少目录编写或发布权限。";
    case "publication-self-approval-forbidden":
      return "这条发布记录依据旧策略被拒绝。请重新预览并确认发布。";
    case "catalog-not-adopted":
      return "参数目录正在接管中，暂不能在线发布。请等待接管完成。";
    case "activation-timeout":
      return "目录激活超时。";
    case "artifact-missing":
      return "未取得目录发布包。请管理员核对发布包记录和发布管理器版本，修复后重新预览并发布。";
    case "artifact-unreadable":
      return "目录发布包无法解析或校验。请管理员检查发布包及其前序版本，修复后重新预览并发布。";
    case "artifact-scalar-too-large":
      return "目录发布包中有单个字段超出运行时长度上限。请管理员检查该字段后重新预览。";
    case "artifact-too-large":
      return "生成的目录发布包超过存储写入上限，候选未保存。请管理员检查发布包大小。";
    case "artifact-read-failed":
      return "读取目录发布包时发生存储错误。请管理员检查数据库连接、读取权限和发布管理器日志。";
    case "predecessor-incomplete":
      return "目录发布包的前序版本不完整。请管理员检查版本历史，修复后重新预览。";
    case "publication-policy-disabled":
      return "目录发布策略已关闭，输入已保留。";
    case "publication-frozen":
      return "目录发布已冻结，请等待解冻后再试。输入已保留。";
    case "needs-rebase":
      return "基线已变化，请重新预览并确认新的候选，不能悄悄刷新后再次发布。输入已保留。";
    case "unsupported-catalog-capability":
      return "本次变更包含当前不支持的能力，请调整后重新预览。输入已保留。";
    case "unsupported-consumer-capability-revision":
      return "当前运行时不支持该目录能力修订，安装已拒绝，请升级消费者或调整发布内容。输入已保留。";
    case "publication-authorization-revoked":
      return "发布授权已撤销，请重新预览并确认。输入已保留。";
    case "candidate-stale":
    case "candidate-tampered":
      return "预览候选已失效，请重新预览。输入已保留。";
    case "registration-followup-failed":
      return "目录发布已成功，但组织登记失败。可重试登记，不会回滚目录。";
    default:
      return "目录加载失败，请稍后重试。";
  }
}

export function catalogConflictCopy(_reason: CatalogConflictReason): string {
  return "目录发布或放置发生冲突，请刷新证据后重新确认。";
}

export function catalogActionDisabledCopy(kind: string): string {
  switch (kind) {
    case "loading":
      return catalogStaleLoadingLabel;
    case "error":
      return "目录不可用，无法执行写入。";
    case "empty":
      return "当前没有可操作的目录项。";
    case "retired":
      return "已退役或已弃用，禁止新增操作。";
    case "conflict":
      return "目录发布冲突，请刷新证据后重新确认。";
    case "unregistered":
      return "主体尚未登记。";
    default:
      return catalogWritesPausedHint;
  }
}
