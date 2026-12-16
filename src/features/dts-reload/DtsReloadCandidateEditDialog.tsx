import { useScopeChanged } from "@/hooks/useScopeKey";
import { Button, Input } from "antd";
import { actionStyle } from "@/components/design-system/actionStyle";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { useEffect, useId, useState } from "react";

import { ParameterValueDiff } from "@/components/ParameterValueDiff";
import { ParameterInspectorDialog } from "@/components/parameters/ParameterInspectorDialog";
import { TabPanel } from "@/components/ui/tab-panel";
import { ViewSwitch } from "@/components/ui/view-switch";
import { complexEditorRows } from "@/parameterValueKind";
import { dtsValuesEquivalent } from "@/domain/parameter-topology/dtsValueEquality";
import { DRIVER_DEFAULT_LABEL, formatDtsRawValueForUi } from "@/domain/parameter-topology/formatDtsRawValueForUi";
import { hasMeaningfulDebugChange, validateDebugValue } from "@/domain/dtsReload/debugValue";
import {
  dtsReloadBlockReasonLabels,
  dtsReloadPurposeLabels,
  dtsReloadStatusLabels,
  type DtsReloadCandidate
} from "@/domain/dtsReload/types";
import { describeReloadValueShapeAuthoring } from "@/domain/dtsReload/valueShape";
import { DtsReloadCandidateMeaning } from "@/features/dts-reload/DtsReloadCandidateMeaning";
import { formatAttemptedAt } from "@/features/dts-reload/dtsReloadPresentation";

export type DtsReloadCandidateEditDialogProps = {
  candidate: DtsReloadCandidate;
  projectName?: string;
  /** Current draft debug value (from the reload batch when already selected). */
  initialDebugValue: string;
  alreadyInBatch: boolean;
  canEdit?: boolean;
  onClose: () => void;
  onDirtyChange: (dirty: boolean) => void;
  /** Persist debug value into the reload batch; return an error message to keep the dialog open. */
  onConfirm: (debugValue: string) => string | null;
  /** Open a past reload run from the candidate's last-reload projection. */
  onOpenHistoryRun?: (runId: string) => void;
};

export { hasMeaningfulDebugChange };

function constraintSummary(constraints: Record<string, unknown>): string {
  const parts: string[] = [];
  if (constraints.min != null || constraints.max != null) {
    parts.push(`范围 ${String(constraints.min ?? "…")} – ${String(constraints.max ?? "…")}`);
  }
  if (constraints.cells != null) parts.push(`元素数量 ${String(constraints.cells)}`);
  Object.keys(constraints).filter((key) => !["min", "max", "cells"].includes(key)).forEach((key) => parts.push(`${key}：${JSON.stringify(constraints[key])}`));
  return parts.join(" · ") || "未声明额外约束，请结合参数含义核对";
}

export function DtsReloadCandidateEditDialog({
  candidate,
  projectName,
  initialDebugValue,
  alreadyInBatch,
  canEdit = true,
  onClose,
  onDirtyChange,
  onConfirm,
  onOpenHistoryRun
}: DtsReloadCandidateEditDialogProps) {
  const fieldId = useId();
  const [tab, setTab] = useState("debug");
  const [debugValue, setDebugValue] = useState(initialDebugValue);
  const [errorMessage, setErrorMessage] = useState("");

  if (useScopeChanged(candidate.bindingId, initialDebugValue)) {
    setTab("debug");
    setDebugValue(initialDebugValue);
    setErrorMessage("");
  }
  const dirty = !dtsValuesEquivalent(debugValue, initialDebugValue);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  const title = candidate.displayName.trim() || candidate.propertyKey;
  const { lastReload } = candidate;
  const tabs = [["debug", "参数调试"], ["technical", "技术信息"]];
  if (lastReload) tabs.push(["history", `上次重载 · ${dtsReloadStatusLabels[lastReload.outcome]}`]);
  const sensitive =
    candidate.sensitiveMatch?.riskTier === "critical"
      ? "敏感 · 关键风险"
      : candidate.sensitiveMatch
        ? "敏感 · 高风险"
        : null;
  const editable = canEdit && candidate.debuggable;
  const validationError = editable && debugValue !== initialDebugValue ? validateDebugValue(debugValue, candidate) : null;
  const baseline = candidate.usesDriverDefault ? DRIVER_DEFAULT_LABEL : candidate.baselineValue ?? "";
  const changed = hasMeaningfulDebugChange(debugValue, candidate.baselineValue, candidate.resolvedValueShape);
  const canSubmit = editable && changed;
  const previewValue = !changed && debugValue.trim() && !validationError ? baseline : formatDtsRawValueForUi(debugValue);
  const submitLabel = alreadyInBatch ? "更新本轮" : "加入本轮重载";
  const addPresence = candidate.usesDriverDefault && (candidate.resolvedValueShape?.kind === "boolean" || candidate.resolvedValueShape?.kind === "empty");
  const example = addPresence ? "true" : candidate.baselineValue?.trim() || describeReloadValueShapeAuthoring(candidate.resolvedValueShape).placeholder;

  const submit = () => {
    if (!canSubmit) return;
    const validation = validateDebugValue(debugValue, candidate);
    if (validation) {
      setErrorMessage(validation);
      return;
    }
    const error = onConfirm(debugValue);
    if (error) {
      setTab("debug");
      setErrorMessage(error);
      return;
    }
    onClose();
  };

  const error = errorMessage || validationError;
  const status = !editable ? "仅查看"
    : debugValue !== initialDebugValue && dtsValuesEquivalent(debugValue, initialDebugValue) ? "取值未变"
    : debugValue !== initialDebugValue ? "尚未加入本轮" : alreadyInBatch ? "已加入本轮" : "库基线";
  return (
    <DesignProvider><ParameterInspectorDialog
      title={title}
      propertyKey={candidate.propertyKey}
      subtitle={projectName ?? candidate.projectId}
      context={candidate.module.trim() || "未分类"}
      status={status}
      onClose={onClose}
      closeLabel={editable ? "关闭参数编辑" : "关闭参数详情"}
      notice={sensitive ? `${sensitive} · 部署前请核对设备与节点` : null}
      tabs={<ViewSwitch variant="tabs" ariaLabel="参数调试内容" value={tab} onValueChange={setTab}
        items={tabs.map(([key, label]) => ({
          value: key, label, id: `${fieldId}-${key}-tab`, panelId: `${fieldId}-${key}-panel`
        }))} />}
      feedback={<p>{editable ? "调试值仅用于本轮重载。预检通过后，仍需确认部署到设备。" : "参数详情仅供查看。"}</p>}
      actions={<>
        <Button {...actionStyle("outline")} htmlType="button" onClick={onClose}>{editable ? "取消" : "关闭"}</Button>
        {editable ? <Button {...actionStyle("primary")} htmlType="button" onClick={submit} disabled={!canSubmit || Boolean(validationError)}
          title={!debugValue.trim() ? "请先输入调试值" : !canSubmit ? "调试值与库基线相同，无需加入本轮" : undefined}>
          {submitLabel}
        </Button> : null}
      </>}
    >
      <TabPanel id={`${fieldId}-debug-panel`} aria-labelledby={`${fieldId}-debug-tab`} hidden={tab !== "debug"}>
        <div className="parameter-inspector__configuration">
          <section className="parameter-inspector__definition">
            <DtsReloadCandidateMeaning meaning={candidate.description} headingId={`${fieldId}-meaning`} />
            <dl>
              <div><dt>库基线</dt><dd><pre className="parameter-value-content" role="region" aria-label="库基线" tabIndex={0 /* eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- Long DTS values scroll by keyboard. */}>{baseline || "（空属性）"}</pre></dd></div>
              <div><dt>单位</dt><dd>{candidate.unit || "未声明"}</dd></div>
              <div><dt>约束</dt><dd>{constraintSummary(candidate.constraints)}</dd></div>
            </dl>
          </section>
          <section className="parameter-inspector__editor" aria-label="本轮参数调试">
            <h3>本轮调试</h3>
            {!editable ? <p role="status" className="parameter-inspector__hint">
              {candidate.debuggable ? "当前状态下仅可查看参数详情。" : dtsReloadBlockReasonLabels[candidate.blockReason ?? "unsupported-value-shape"]}
            </p> : null}
            <label htmlFor={fieldId}>调试值{candidate.unit ? ` · ${candidate.unit}` : ""}</label>
            <Input.TextArea data-slot="textarea"
              id={fieldId}
              aria-label={`${title} 调试值`}
              aria-describedby={`${fieldId}-format${error ? ` ${fieldId}-error` : ""}`}
              rows={complexEditorRows(debugValue, 2)}
              spellCheck={false}
              value={debugValue}
              readOnly={!editable}
              aria-invalid={Boolean(error)}
              placeholder={example}
              onChange={(event) => {
                setDebugValue(event.target.value);
                setErrorMessage("");
              }}
            />
            {error ? <p id={`${fieldId}-error`} role="alert" className="parameter-inspector__error">{error}</p> : null}
            <div className="parameter-inspector__preview">
              <h4>库基线 → 调试值</h4>
              <ParameterValueDiff baseValue={baseline} targetValue={previewValue} />
            </div>
            <div id={`${fieldId}-format`} className="parameter-inspector__hint">
              {addPresence ? "输入 true 在本轮调试中添加该属性。" : example ? <>
                <p>语法参照（仅供格式参考，不是业务取值建议）</p>
                <pre className="parameter-value-content" role="region" aria-label="语法参照" tabIndex={0 /* eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- Long DTS values scroll by keyboard. */}>{example}</pre>
              </> : "空属性不需要赋值，可输入 /delete-property/ 删除该属性。"}
            </div>
          </section>
        </div>
      </TabPanel>
      <TabPanel id={`${fieldId}-technical-panel`} aria-labelledby={`${fieldId}-technical-tab`} hidden={tab !== "technical"}>
        <h3>配置来源</h3>
        <dl>
          <div><dt>属性</dt><dd><code>{candidate.propertyKey}</code></dd></div>
          <div><dt>模块</dt><dd>{candidate.module.trim() || "未分类"}</dd></div>
          <div><dt>节点路径</dt><dd><code>{candidate.nodePath ?? "无路径"}</code></dd></div>
          <div><dt>值形态</dt><dd>{candidate.valueShapeKind ?? "—"}</dd></div>
        </dl>
      </TabPanel>
      {lastReload ? <TabPanel id={`${fieldId}-history-panel`} aria-labelledby={`${fieldId}-history-tab`} hidden={tab !== "history"}>
        <section aria-labelledby={`${fieldId}-history`}>
          <h3 id={`${fieldId}-history`}>上次重载</h3>
          <dl>
            <div><dt>调试值</dt><dd><pre className="parameter-value-content" role="region" aria-label="上次重载调试值" tabIndex={0 /* eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- Long DTS values scroll by keyboard. */}>{formatDtsRawValueForUi(lastReload.debugValue)}</pre></dd></div>
            <div><dt>结果</dt><dd>{dtsReloadStatusLabels[lastReload.outcome]}
              {lastReload.purpose === "restore-baseline" ? ` · ${dtsReloadPurposeLabels["restore-baseline"]}` : ""}
            </dd></div>
            <div><dt>时间</dt><dd>{formatAttemptedAt(lastReload.attemptedAt)}</dd></div>
          </dl>
          {onOpenHistoryRun ? <Button {...actionStyle("outline")} htmlType="button" onClick={() => onOpenHistoryRun(lastReload.runId)}>查看该次运行详情</Button> : null}
        </section>
      </TabPanel> : null}
    </ParameterInspectorDialog></DesignProvider>
  );
}
