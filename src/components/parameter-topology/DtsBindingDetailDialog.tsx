import { useEffect, useId, useRef, useState } from "react";
import { Button, Input } from "antd";
import { FlaskConical } from "lucide-react";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { ParameterInspectorDialog } from "@/components/parameters/ParameterInspectorDialog";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ParameterValueDiff } from "@/components/ParameterValueDiff";
import { DefinitionDocumentation } from "@/components/parameters/DefinitionDocumentation";
import { ViewSwitch } from "@/components/ui/view-switch";
import { TabPanel } from "@/components/ui/tab-panel";
import { formatModulePathLabel } from "@/domain/modules/moduleTree";
import { DRIVER_DEFAULT_LABEL, formatDtsRawValueForUi, formatDtsValueForUi, isDtsEmptyValueAllowed } from "@/domain/parameter-topology/formatDtsRawValueForUi";
import { parseDtsValue } from "@/domain/parameter-topology/parseDtsValue";
import type { BindingCompareEntry, BindingHistoryEntry, CanonicalDtsDefinitionDetail, EffectiveTopologyEffect, ParameterSpecDetail } from "@/domain/parameter-topology/types";
import type { DtsParameterWorkbenchRow } from "@/domain/parameter-topology/workbenchTypes";
import { presentError } from "@/infrastructure/http/presentError";
import { withOrganizationScope } from "@/infrastructure/http/organizationScope";
import { complexEditorRows } from "@/parameterValueKind";
import type { BindingEditValidation } from "./BindingDetailPanel";
import { DtsBindingCompareDialog } from "./DtsBindingCompareDialog";
import { DtsBindingHistoryDiffDialog } from "./DtsBindingHistoryDiffDialog";
import { DefinitionExamples } from "./DefinitionExamples";
import { DriverDefaultReview, type DriverDefaultReviewScope } from "./DriverDefaultReview";

export type { BindingCompareEntry, BindingHistoryEntry } from "@/domain/parameter-topology/types";
export type BindingComparePeerEntry = BindingCompareEntry;
export type DtsParameterEdit = { rawValue: string; reason: string; action?: "set" | "delete" };
export type DtsBindingDetailDialogProps = {
  row: DtsParameterWorkbenchRow;
  organizationId?: string;
  canEdit: boolean;
  onClose: () => void;
  draft?: DtsParameterEdit;
  hasLocalChanges?: boolean;
  hasSavedDraft?: boolean;
  onDraftChange?: (draft: DtsParameterEdit) => void;
  onResetDraft?: () => void;
  onSaveDraft?: (input: DtsParameterEdit & { bindingId: string }) => Promise<BindingEditValidation>;
  defaultReview?: DriverDefaultReviewScope;
  onStartDtsReload?: () => void;
  onOpenSource?: () => void;
  loadNodeEffects?: (logicalNodeId: string) => Promise<EffectiveTopologyEffect[]>;
  onUseCompareAsDraft?: (input: { rawValue: string; reason: string }) => void;
  historyEntries?: BindingHistoryEntry[];
  compareEntries?: BindingCompareEntry[];
  loadBindingHistory?: (bindingId: string) => Promise<BindingHistoryEntry[]>;
  loadBindingCompare?: (bindingId: string) => Promise<BindingCompareEntry[]>;
  baseProjectId?: string;
  baseProjectName?: string;
  specDetail?: ParameterSpecDetail | CanonicalDtsDefinitionDetail | null;
  latestDefinition?: CanonicalDtsDefinitionDetail | null;
  latestStatus?: "idle" | "loading" | "ready" | "error";
  specDetailStatus?: "idle" | "loading" | "ready" | "error";
  specDetailErrorMessage?: string | null;
  historyStatus?: "idle" | "loading" | "ready" | "error";
  historyErrorMessage?: string | null;
  compareStatus?: "idle" | "loading" | "ready" | "error";
  compareErrorMessage?: string | null;
  onRetrySpecDetail?: () => void;
  onRetryHistory?: () => void;
  onRetryCompare?: () => void;
};


// One fetch per visited tab in this dialog. A changed loader (e.g. a revision
// change) invalidates the result even if the binding identity is unchanged.
function useDetailEntries<T>(bindingId: string, loader: ((id: string) => Promise<T[]>) | undefined,
  fallback: string) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    bindingId: string;
    loader: typeof loader;
    attempt: number;
    entries?: T[];
    error?: string;
  }>();
  useEffect(() => {
    if (!loader) return;
    let cancelled = false;
    const identity = { bindingId, loader, attempt };
    void loader(bindingId).then(entries => {
      if (!cancelled) setResult({ ...identity, entries });
    }, error => {
      if (!cancelled) setResult({ ...identity, error: presentError(error, fallback) });
    });
    return () => { cancelled = true; };
  }, [bindingId, loader, fallback, attempt]);
  const current = result?.bindingId === bindingId && result.loader === loader && result.attempt === attempt ? result : undefined;
  return {
    entries: current?.entries ?? [],
    status: !loader ? "idle" : !current ? "loading" : current.error ? "error" : "ready",
    error: current?.error,
    retry: () => setAttempt(value => value + 1)
  };
}

function Field({ label, value }: { label: string; value: string | null | undefined }) {
  return value ? <div><dt>{label}</dt><dd>{value}</dd></div> : null;
}

export function DtsBindingDetailDialog({
  row, organizationId, canEdit, onClose, draft, hasLocalChanges = false, hasSavedDraft = false,
  onDraftChange, onResetDraft, onSaveDraft, defaultReview, onStartDtsReload, onOpenSource, loadNodeEffects,
  onUseCompareAsDraft, loadBindingHistory, loadBindingCompare, baseProjectId = "current",
  baseProjectName = "当前项目", specDetail = null, latestDefinition = null, latestStatus = "idle", specDetailStatus = "idle", specDetailErrorMessage,
  onRetrySpecDetail, ...provided
}: DtsBindingDetailDialogProps) {
  const [tab, setTab] = useState("configuration");
  const [visited, setVisited] = useState<ReadonlySet<string>>(new Set());
  function selectTab(next: string) {
    setTab(next);
    setVisited(previous => previous.has(next) ? previous : new Set(previous).add(next));
  }
  const history = useDetailEntries(row.bindingId, visited.has("history") ? loadBindingHistory : undefined, "历史加载失败，请稍后重试。");
  const compare = useDetailEntries(row.bindingId, visited.has("compare") ? loadBindingCompare : undefined, "对比加载失败，请稍后重试。");
  const { historyEntries = history.entries, historyStatus = history.status, historyErrorMessage = history.error,
    onRetryHistory = history.retry, compareEntries = compare.entries, compareStatus = compare.status,
    compareErrorMessage = compare.error, onRetryCompare = compare.retry } = provided;
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null);
  const [compareReplacement, setCompareReplacement] = useState<{ rawValue: string; reason: string } | null>(null);
  const mounted = useRef(true);
  const id = useId();
  const [provenanceRetry, setProvenanceRetry] = useState(0);
  const [provenance, setProvenance] = useState<{
    loader: typeof loadNodeEffects;
    logicalNodeId: string;
    attempt: number;
    effects?: EffectiveTopologyEffect[];
    error?: string;
  }>();
  const logicalNodeId = row.logicalNodeId;
  const sourceRequested = !row.usesDriverDefault && visited.has("source");
  useEffect(() => {
    if (!sourceRequested || !loadNodeEffects || !logicalNodeId) return;
    let cancelled = false;
    const identity = { loader: loadNodeEffects, logicalNodeId, attempt: provenanceRetry };
    void loadNodeEffects(logicalNodeId).then((effects) => {
      if (!cancelled) setProvenance({ ...identity, effects });
    }, (error: unknown) => {
      if (!cancelled) setProvenance({ ...identity, error: presentError(error, "配置来源加载失败，请重试。") });
    });
    return () => { cancelled = true; };
  }, [loadNodeEffects, logicalNodeId, provenanceRetry, sourceRequested]);
  const proof = provenance?.loader === loadNodeEffects && provenance?.logicalNodeId === logicalNodeId &&
    provenance?.attempt === provenanceRetry ? provenance : undefined;
  const loadingProof = Boolean(loadNodeEffects && logicalNodeId && !proof?.error && !proof?.effects);
  const effects = (loadNodeEffects ? proof?.effects ?? [] : row.effects)
    .filter(effect => effect.propertyName === row.propertyKey)
    .sort((left, right) => left.sourceOrder - right.sourceOrder);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const value = draft ?? { rawValue: formatDtsRawValueForUi(row.rawValue), reason: "", action: "set" as const };
  const isDelete = value.action === "delete";
  const emptyProperty = row.usesDriverDefault
    ? ["boolean", "null"].includes(row.driverDefaultShape ?? "")
    : isDtsEmptyValueAllowed(row.effectiveValue);
  let syntaxError: string | null = null;
  if (!isDelete) {
    if (!value.rawValue.trim() && !emptyProperty) syntaxError = "请填写目标值。";
    else {
      try { parseDtsValue(row.propertyKey, value.rawValue); }
      catch { syntaxError = "目标值不符合 DTS 格式，请检查引号、括号和数值。"; }
    }
  }
  const writable = Boolean(onDraftChange && (row.usesDriverDefault ? defaultReview : onSaveDraft));
  const submitted = Boolean(row.usesDriverDefault && feedback && !feedback.error);
  const locked = pending || !canEdit || submitted;
  const showSyntaxError = Boolean(syntaxError && (!row.usesDriverDefault || value.rawValue.trim()));
  const targetField = {
    id: `${id}-target`,
    "aria-label": "目标值",
    "aria-invalid": showSyntaxError,
    "aria-describedby": showSyntaxError ? `${id}-syntax` : undefined,
    status: showSyntaxError ? "error" : undefined,
    disabled: locked
  } as const;
  const canonical = specDetail && "revisionId" in specDetail ? specDetail : null;
  const legacy = specDetail && !("revisionId" in specDetail) ? specDetail : null;
  const currentDefinition = latestStatus === "ready" && latestDefinition?.definitionId === (row.definitionId ?? row.parameterSpecId)
    && latestDefinition?.propertyKey === row.propertyKey ? latestDefinition : null;
  const pinnedRevisionId = row.effectiveRevisionId ?? row.parameterSpecVersionId;
  const differsFromPinned = Boolean(currentDefinition && currentDefinition.revisionId !== pinnedRevisionId);
  const name = currentDefinition?.displayName?.trim() || row.currentDisplayName?.trim() || row.displayName?.trim() || specDetail?.displayName?.trim() || row.propertyKey;
  const documentation = currentDefinition ? currentDefinition.documentation?.trim() : row.documentation?.trim() || specDetail?.documentation?.trim();
  const description = row.description?.trim() || legacy?.description?.trim();
  const unit = canonical?.unit || legacy?.units;
  const constraints = formatParameterConstraints(specDetail?.constraints);
  const currentDisplay = row.usesDriverDefault ? DRIVER_DEFAULT_LABEL : formatDtsValueForUi(row.rawValue, row.effectiveValue);
  const targetDisplay = row.usesDriverDefault
    ? emptyProperty ? `${row.propertyKey};` : formatDtsRawValueForUi(value.rawValue) || currentDisplay
    : formatDtsValueForUi(value.rawValue, row.effectiveValue, isDelete ? "deleted" : "present");
  const scalar = row.usesDriverDefault ? ["integer", "number"].includes(row.driverDefaultShape ?? "")
    : row.effectiveValue.kind === "cells" && row.effectiveValue.groups.length === 1
    && row.effectiveValue.groups[0].length === 1 && row.effectiveValue.groups[0][0].kind === "integer";
  let scalarText = value.rawValue;
  if (scalar) scalarText = value.rawValue.match(/<\s*([^<>]*)\s*>/)?.[1]?.trim() ?? value.rawValue;
  const update = (patch: Partial<DtsParameterEdit>) => { setFeedback(null); onDraftChange?.({ ...value, ...patch }); };
  const save = async () => {
    if (locked || !onSaveDraft || syntaxError || !value.reason.trim() || !hasLocalChanges) return;
    setPending(true);
    try {
      const result = await onSaveDraft({ bindingId: row.bindingId, ...value, reason: value.reason.trim() });
      if (mounted.current) setFeedback({ error: !result.valid, message: result.valid ? "草稿已保存，待提交审核。" : result.diagnostics.map(d => d.message).join("；") || "校验未通过，请检查后重试。" });
    } catch (error) {
      if (mounted.current) setFeedback({ error: true, message: presentError(error, "保存失败，已保留输入，请重试。") });
    } finally { if (mounted.current) setPending(false); }
  };
  const useComparison = (input: { rawValue: string; reason: string }) => {
    if (locked) return;
    if (hasLocalChanges) { setCompareReplacement(input); return; }
    onUseCompareAsDraft?.(input); setFeedback(null); setTab("configuration");
  };
  const tabs = [["configuration", "配置"], ...(row.usesDriverDefault ? [] : [["history", "变更历史"], ["compare", "跨项目对比"]]), ["source", "配置来源"]];
  return <DesignProvider>
    <ParameterInspectorDialog
      title={`${name} · 参数详情`} propertyKey={row.propertyKey}
      subtitle={`${baseProjectName} · ${row.instanceName || row.driverModule || "项目配置"}`}
      closeLabel="关闭参数详情" pending={pending} onClose={onClose}
      context={formatModulePathLabel(row.modulePath, row.moduleName)}
      status={submitted ? "已提交审核" : hasLocalChanges ? "有未保存修改" : row.usesDriverDefault ? "项目未配置" : hasSavedDraft || feedback && !feedback.error ? "已保存草稿 · 待提交" : "当前生效配置"}
      notice={row.nodeEnablementNotice}
      tabs={<ViewSwitch variant="tabs" ariaLabel="参数详情内容" value={tab} onValueChange={selectTab} items={tabs.map(([key, label]) => ({ value: key, label, id: `${id}-${key}-tab`, panelId: `${id}-${key}-panel` }))} />}
      feedback={feedback ? <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "parameter-inspector__error" : "parameter-inspector__success"}>{feedback.message}</p>
        : writable && row.usesDriverDefault ? <p>{defaultReview?.hasDrafts ? "请先处理已有参数草稿，再提交首次配置。" : "首次配置单独提交审核，审核通过后写入项目 DTS。"}</p>
        : writable ? <p>关闭会保留本次输入，草稿不会直接改变生效配置。</p> : null}
      actions={<>
        <Button {...actionStyle("outline")} htmlType="button" onClick={onClose} disabled={pending}>关闭</Button>
        {writable ? <>
          <Button {...actionStyle("ghost")} htmlType="button" onClick={() => { onResetDraft?.(); setFeedback(null); }} disabled={locked || !hasLocalChanges}>放弃本地修改</Button>
          {row.usesDriverDefault && defaultReview ? <DriverDefaultReview scope={defaultReview} row={row}
            rawText={value.rawValue} reason={value.reason.trim()} disabled={locked || Boolean(syntaxError)}
            onSubmitted={() => { onResetDraft?.(); setFeedback({ error: false, message: "首次配置已提交软件审核，可在变更中心查看进度。" }); }} />
            : <Button {...actionStyle("primary")} htmlType="button" disabled={locked || !hasLocalChanges || Boolean(syntaxError) || !value.reason.trim()} onClick={() => void save()}>{pending ? "保存中…" : "保存草稿"}</Button>}
        </> : null}
      </>}
    >
          <TabPanel id={`${id}-configuration-panel`} aria-labelledby={`${id}-configuration-tab`} hidden={tab !== "configuration"}>
            <div className="parameter-inspector__configuration">
              <section className="parameter-inspector__definition"><h3>参数定义</h3>
                {currentDefinition && differsFromPinned ? <p role="status">当前目录定义 v{currentDefinition.revisionNumber} · 项目合同仍固定于 {pinnedRevisionId}。下方说明来自最新目录；单位、约束与实际值仍遵循项目固定修订。</p> : null}
                {currentDefinition?.recommendedDefinition ? <p>此定义已弃用。推荐使用 <a
                  href={withOrganizationScope(`/parameters/definitions?${new URLSearchParams({ definitionId: currentDefinition.recommendedDefinition.id })}`, organizationId)}>
                  {currentDefinition.recommendedDefinition.displayName}</a>。</p> : null}
                {latestStatus === "loading" ? <p role="status">正在读取最新目录说明…</p> : null}
                {latestStatus === "error" ? <p role="status">最新目录说明暂不可用，当前展示项目固定修订。</p> : null}
                {description ? <p>{description}</p> : null}<DefinitionDocumentation documentation={documentation} />
                <DefinitionExamples {...(currentDefinition ?? canonical)} jsonLabel={currentDefinition ? "最新目录示例（仅供参考）" : "示例（仅供参考）"} />
                {specDetailStatus === "loading" ? <p role="status">正在加载规格详情…</p> : null}
                {specDetailStatus === "error" ? <div role="alert" aria-label="规格详情加载失败"><p>{specDetailErrorMessage || "参数说明加载失败，当前配置仍可查看。"}</p><Button {...actionStyle("outline")} htmlType="button" onClick={onRetrySpecDetail}>重试规格详情</Button></div> : null}
                <dl>{currentDisplay ? <div><dt>当前值</dt><dd><pre className="parameter-value-content" role="region" aria-label="当前生效值" tabIndex={0 /* eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- Full parameter values must support keyboard scrolling. */}>{currentDisplay}</pre></dd></div> : null}<Field label="单位" value={unit} /><Field label="约束" value={constraints} /><Field label="所属模块" value={formatModulePathLabel(row.modulePath, row.moduleName)} /><Field label="重要性" value={{ high: "高", medium: "中", low: "低" }[row.importance]} />
                  {legacy?.exampleValue != null ? <Field label="示例值（示意，非推荐）" value={typeof legacy.exampleValue === "string" ? legacy.exampleValue : JSON.stringify(legacy.exampleValue)} /> : null}
                  {legacy?.schemaDefault != null ? <Field label="规格默认" value={JSON.stringify(legacy.schemaDefault)} /> : null}
                  {legacy?.policyTarget != null ? <Field label="策略目标" value={JSON.stringify(legacy.policyTarget)} /> : null}
                </dl>
                {!writable ? <p className="parameter-inspector__hint">你没有当前项目的参数编辑权限。请联系管理员在「组织管理 → 项目权限」中分配编辑角色。</p> : !row.usesDriverDefault ? <p className="parameter-inspector__hint">修改仅作用于当前项目；保存草稿后仍需提交审核。</p> : null}
              </section>
              {writable ? <section className="parameter-inspector__editor" aria-label="项目配置修改"><h3>项目配置</h3>
                {!canEdit ? <p role="status">当前状态暂不可编辑。{hasLocalChanges ? "已有输入已保留。" : ""}</p> : null}
                {row.usesDriverDefault && emptyProperty ? <p>将添加属性 <code>{row.propertyKey};</code>，无需填写字面值。</p> : emptyProperty ? <fieldset disabled={locked}>
                  <legend>目标属性状态</legend>
                  <div className="parameter-inspector__value-actions">
                    <Button {...actionStyle("outline")} htmlType="button" disabled={locked} aria-pressed={!isDelete}
                      onClick={() => update({ action: "set", rawValue: "" })}>{row.effectiveValue.kind === "boolean" ? "属性存在（启用）" : "保留空属性"}</Button>
                    <Button {...actionStyle("outline")} htmlType="button" disabled={locked} aria-pressed={isDelete}
                      onClick={() => update({ action: "delete", rawValue: "" })}>移除属性</Button>
                  </div>
                  <p className="parameter-inspector__hint">属性存在时无需填写字面值，移除仍须审核。</p>
                </fieldset> : <>
                  <label htmlFor={`${id}-target`}>目标值{unit ? <span> · {unit}</span> : null}</label>
                  {isDelete ? <p role="status">已选择移除属性，提交审核通过后生效。</p> : scalar ? (
                    <Input {...targetField} data-slot="input" value={scalarText} onChange={event => {
                      const text = event.target.value;
                      const prefix = row.effectiveValue.kind === "cells" && row.effectiveValue.bits !== 32 ? `/bits/ ${row.effectiveValue.bits} ` : "";
                      update({ rawValue: text.trim() ? `${prefix}<${text}>` : "", action: "set" });
                    }} />
                  ) : (
                    <Input.TextArea {...targetField} data-slot="textarea" value={value.rawValue} rows={complexEditorRows(value.rawValue)}
                      placeholder={row.usesDriverDefault ? '输入 DTS 值，例如 <1 2> 或 "text"' : undefined}
                      spellCheck={false} onChange={event => update({ rawValue: event.target.value, action: "set" })} />
                  )}
                  {!row.usesDriverDefault ? <details className="parameter-inspector__technical"><summary>更多修改操作</summary><Button {...actionStyle("outline")} htmlType="button" disabled={locked} onClick={() => update({ action: isDelete ? "set" : "delete", rawValue: isDelete ? row.rawValue : "" })}>{isDelete ? "保留属性" : "移除属性"}</Button></details> : null}
                </>}
                {showSyntaxError ? <p id={`${id}-syntax`} className="parameter-inspector__error">{syntaxError}</p> : null}
                <label htmlFor={`${id}-reason`}>修改原因</label>
                <Input.TextArea data-slot="textarea" id={`${id}-reason`} value={value.reason} disabled={locked}
                  placeholder="说明修改目的及依据" rows={3} onChange={event => update({ reason: event.target.value })} />
                <div className="parameter-inspector__preview"><h4>变更预览</h4><ParameterValueDiff baseValue={currentDisplay} targetValue={targetDisplay} /></div>
              </section> : null}
            </div>
          </TabPanel>
          <TabPanel id={`${id}-history-panel`} aria-labelledby={`${id}-history-tab`} hidden={tab !== "history"}>
            {historyStatus === "loading" ? <p role="status">正在加载历史…</p> : historyStatus === "error" ? <div role="alert" aria-label="历史加载失败"><p>{historyErrorMessage || "历史加载失败。"}</p><Button {...actionStyle("outline")} htmlType="button" onClick={onRetryHistory}>重试历史</Button></div> : historyEntries.length ? <DtsBindingHistoryDiffDialog embedded propertyKey={row.propertyKey} effectiveValue={row.effectiveValue} historyEntries={historyEntries} onClose={onClose} /> : <p>暂无历史记录。</p>}
          </TabPanel>
          <TabPanel id={`${id}-compare-panel`} aria-labelledby={`${id}-compare-tab`} hidden={tab !== "compare"}>
            {compareStatus === "loading" ? <p role="status">正在加载对比…</p> : compareStatus === "error" ? <div role="alert" aria-label="对比加载失败"><p>{compareErrorMessage || "对比加载失败。"}</p><Button {...actionStyle("outline")} htmlType="button" onClick={onRetryCompare}>重试对比</Button></div> : compareEntries.length ? <DtsBindingCompareDialog embedded propertyKey={row.propertyKey} baseBindingId={row.bindingId} baseProjectId={baseProjectId} baseProjectName={baseProjectName} baseRawValue={row.rawValue} baseEffectiveValue={row.effectiveValue} peers={compareEntries} canEdit={canEdit && !pending} onClose={onClose} onUseCompareAsDraft={onUseCompareAsDraft ? useComparison : undefined} /> : <p>暂无其他项目的对比数据。</p>}
          </TabPanel>
          <TabPanel id={`${id}-source-panel`} aria-labelledby={`${id}-source-tab`} hidden={tab !== "source"}>
            <h3>配置来源</h3><dl><Field label="来源文件" value={row.sourceFileName || "未提供"} /><Field label="节点路径" value={row.sourceNodePath || row.topologyPath || "未提供"} /><Field label="源码行" value={row.sourceLine ? String(row.sourceLine) : null} /><Field label="器件 / 驱动" value={[row.instanceName, row.driverModule, row.compatible].filter(Boolean).join(" · ")} /></dl>
            {row.usesDriverDefault ? <p>当前项目未声明该属性，使用驱动默认值。</p> : <>
            <h4>当前参数配置片段</h4><pre><code>{`${row.propertyKey}${row.rawValue.trim() ? ` = ${formatDtsRawValueForUi(row.rawValue)}` : ""};`}</code></pre>
            <h4>配置生效顺序</h4>
            {loadingProof ? <p role="status">正在加载配置来源…</p> : proof?.error ? <div role="alert"><p>{proof.error}</p><Button {...actionStyle("outline")} htmlType="button" onClick={() => setProvenanceRetry(token => token + 1)}>重试配置来源</Button></div>
              : effects.length ? <ol aria-label="配置生效顺序">{effects.map(effect => <li key={effect.id}>
                <span>{{ set: "设置", override: "覆盖", delete: "删除" }[effect.effectKind]}</span>{" "}
                {effect.source ? <span>{effect.source.sourceName}{effect.source.startLine != null ? `:${effect.source.startLine}` : ""}</span> : null}{" "}
                {effect.effectKind !== "delete" && (effect.rawText ?? effect.valueText) != null ? <code>{formatDtsRawValueForUi((effect.rawText ?? effect.valueText)!)}</code> : null}
              </li>)}</ol> : <p>当前修订未记录此属性的配置来源。</p>}
            </>}
            <div className="parameter-inspector__value-actions">{onOpenSource ? <Button {...actionStyle("outline")} htmlType="button" disabled={pending} onClick={onOpenSource}>在源码中定位</Button> : null}{onStartDtsReload ? <Button {...actionStyle("outline")} htmlType="button" disabled={pending} onClick={onStartDtsReload}><FlaskConical size={16} aria-hidden="true" />带入 DTS 调试</Button> : null}</div>
            <details className="parameter-inspector__technical"><summary>技术详情</summary><dl><Field label="绑定标识" value={row.bindingId} /><Field label="定义标识" value={row.definitionId || row.parameterSpecId} /><Field label="固定修订" value={row.effectiveRevisionId || row.parameterSpecVersionId} /><Field label="来源实例" value={row.sourceOccurrenceId} /></dl></details>
          </TabPanel>
    </ParameterInspectorDialog>
    <ConfirmDialog open={Boolean(compareReplacement)} title="替换未保存的修改？" description="引用的项目配置将替换当前目标值和修改原因，其他参数的输入不受影响。" confirmLabel="引用并替换" cancelLabel="继续编辑" onCancel={() => setCompareReplacement(null)} onConfirm={() => { if (compareReplacement) onUseCompareAsDraft?.(compareReplacement); setCompareReplacement(null); setTab("configuration"); setFeedback(null); }} />
  </DesignProvider>;
}
import { formatParameterConstraints } from "@/domain/parameter-topology/formatParameterConstraints";
