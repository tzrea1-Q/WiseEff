import { useId, useState } from "react";
import { Button, Checkbox, Input, Radio } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { SelectControl } from "@/components/common/SelectControl";
import { CircleX } from "lucide-react";

import { ModalDialog } from "@/components/common/ModalDialog";
import type { EnablementEditTarget } from "@/domain/parameter-topology/enablementEdit";
import type { TopologyNodeEnablement } from "@/domain/parameter-topology/types";
import { formatDtsRawValueForUi } from "@/domain/parameter-topology/formatDtsRawValueForUi";

export type NodeEnablementView = TopologyNodeEnablement;

export type DtsNodeEnablementDialogProps = {
  open: boolean;
  nodeLabel: string;
  enablement: NodeEnablementView;
  measuredSpelling: "ok" | "okay";
  busy?: boolean;
  error?: string | null;
  onClose: () => void;
  onConfirm: (input: {
    target: EnablementEditTarget;
    reason: string;
    acknowledgeNonstandard?: boolean;
    spellingOverride?: "ok" | "okay";
  }) => Promise<void>;
};

function enablementPositionLabel(enablement: NodeEnablementView): string {
  if (enablement.override === "nonstandard") {
    return `非标准（${enablement.rawToken ?? enablement.rawStatus ?? "?"}）`;
  }
  if (enablement.override === "force-disabled") return "已禁用";
  if (enablement.override === "force-enabled") return "已启用";
  return "未声明（缺省启用）";
}

function formatStatusDisplay(raw: string | null): string {
  if (raw == null || !raw.trim()) return "未声明";
  return formatDtsRawValueForUi(raw) || raw;
}

export function DtsNodeEnablementDialog({
  open,
  nodeLabel,
  enablement,
  measuredSpelling,
  busy = false,
  error = null,
  onClose,
  onConfirm
}: DtsNodeEnablementDialogProps) {
  const reasonId = useId();
  const spellingId = useId();
  const isNonstandard = enablement.override === "nonstandard";
  const [nonstandardRevealed, setNonstandardRevealed] = useState(false);
  const [target, setTarget] = useState<"force-enabled" | "force-disabled">(
    enablement.selfEnabled ? "force-enabled" : "force-disabled"
  );
  const [reason, setReason] = useState("");
  const [disableConfirmed, setDisableConfirmed] = useState(false);
  const [acknowledgeNonstandard, setAcknowledgeNonstandard] = useState(false);
  const [spellingOverride, setSpellingOverride] = useState<"ok" | "okay">(measuredSpelling);

  const scope = JSON.stringify([open, nodeLabel, enablement.selfEnabled, measuredSpelling, isNonstandard]);
  const [formScope, setFormScope] = useState(scope);
  if (formScope !== scope) {
    setFormScope(scope);
    setNonstandardRevealed(false);
    setTarget(enablement.selfEnabled ? "force-enabled" : "force-disabled");
    setReason("");
    setDisableConfirmed(false);
    setAcknowledgeNonstandard(false);
    setSpellingOverride(measuredSpelling);
  }

  const showEditForm = !isNonstandard || nonstandardRevealed;
  const reasonReady = reason.trim().length > 0;
  const disableReady = target !== "force-disabled" || (reasonReady && disableConfirmed);
  const nonstandardReady = !isNonstandard || !nonstandardRevealed || (acknowledgeNonstandard && reasonReady);
  const canConfirm = showEditForm && disableReady && nonstandardReady && !busy;

  const submitTarget = (nextTarget: EnablementEditTarget) => {
    if (!canConfirm && nextTarget !== "unstated") return;
    void onConfirm({
      target: nextTarget,
      reason: reason.trim(),
      acknowledgeNonstandard: isNonstandard && nonstandardRevealed ? acknowledgeNonstandard : undefined,
      spellingOverride: nextTarget === "force-enabled" ? spellingOverride : undefined
    });
  };

  return (
    <DesignProvider><ModalDialog
      open={open}
      onDismiss={busy ? undefined : onClose}
      className="dts-node-enablement-dialog"
      backdropClassName="dts-node-enablement-dialog__overlay"
      describedBy
    >
      {({ titleId, descriptionId }) => (
        <>
        <header className="dts-node-enablement-dialog__header">
          <div>
            <h2 id={titleId}>节点启用状态</h2>
            <p id={descriptionId} className="dts-node-enablement-dialog__description">
              修改 <code>{nodeLabel}</code> 的 <code>status</code> 属性；变更将加入本轮草稿。
            </p>
          </div>
          <Button
            {...actionStyle("ghost", "sm")}
            htmlType="button"
            aria-label="关闭"
            disabled={busy}
            onClick={onClose}
            icon={<CircleX size={22} strokeWidth={1.75} aria-hidden="true" />}
          />
        </header>

        <div className="dts-node-enablement-dialog__content grid gap-3">
          <section className="dts-node-enablement-dialog__summary" aria-label="当前状态">
            <div>
              <strong>当前状态</strong>
              <p>
                {enablementPositionLabel(enablement)}
                {enablement.rawStatus ? (
                  <span>
                    {" "}
                    · <code>{formatStatusDisplay(enablement.rawStatus)}</code>
                  </span>
                ) : null}
              </p>
              {!enablement.reachable && enablement.blockingAncestorLabel ? (
                <p className="dts-node-enablement-dialog__blocked" role="status">
                  不可达：阻断于 {enablement.blockingAncestorLabel}
                </p>
              ) : null}
            </div>
          </section>

          {isNonstandard && !nonstandardRevealed ? (
            <section
              className="dts-node-enablement-dialog__panel"
              aria-label="非标准 status"
            >
              <strong>非标准取值</strong>
              <p>
                该节点使用非标准取值，不能直接切换启停。原文保留为只读；如需覆盖须明确确认并说明理由。
              </p>
              <p className="dts-node-enablement-dialog__raw">
                <code>{formatStatusDisplay(enablement.rawStatus)}</code>
              </p>
              <div className="dts-node-enablement-dialog__panel-actions">
                <Button
                  {...actionStyle("outline")}
                  htmlType="button"
                  disabled={busy}
                  onClick={() => setNonstandardRevealed(true)}
                >
                  仍要修改
                </Button>
              </div>
            </section>
          ) : null}

          {showEditForm ? (
            <section className="dts-node-enablement-dialog__panel" aria-label="启用状态编辑">
              <fieldset className="dts-node-enablement-dialog__positions" disabled={busy}>
                <legend>目标状态</legend>
                <Radio.Group className="dts-node-enablement-dialog__choice-row" name="enablement-target"
                  aria-label="目标状态" value={target} disabled={busy} onChange={(event) => setTarget(event.target.value)}>
                  <Radio value="force-enabled" className={`dts-node-enablement-dialog__choice${target === "force-enabled" ? " is-selected" : ""}`}>启用</Radio>
                  <Radio value="force-disabled" className={`dts-node-enablement-dialog__choice${target === "force-disabled" ? " is-selected" : ""}`}>禁用</Radio>
                </Radio.Group>
              </fieldset>

              {target === "force-enabled" ? (
                <div className="dts-node-enablement-dialog__field">
                  <label htmlFor={spellingId}>写入拼写</label>
                  <p className="dts-node-enablement-dialog__hint">
                    项目实测习惯为 <code>{measuredSpelling}</code>
                  </p>
                  <SelectControl
                    id={spellingId}
                    ariaLabel="status 拼写"
                    value={spellingOverride}
                    disabled={busy}
                    onValueChange={setSpellingOverride}
                    options={[{ value: "ok", label: "ok" }, { value: "okay", label: "okay" }]}
                  />
                </div>
              ) : null}

              <div className="dts-node-enablement-dialog__field">
                <label htmlFor={reasonId}>修改原因</label>
                <Input.TextArea
                  data-slot="textarea"
                  id={reasonId}
                  aria-label="修改原因"
                  value={reason}
                  disabled={busy}
                  rows={3}
                  placeholder={
                    target === "force-disabled" ? "说明为何禁用此节点" : "说明为何修改节点启用状态"
                  }
                  onChange={(event) => setReason(event.target.value)}
                />
              </div>

              {target === "force-disabled" ? (
                <Checkbox className="dts-node-enablement-dialog__confirm" checked={disableConfirmed}
                  disabled={busy} onChange={(event) => setDisableConfirmed(event.target.checked)}>
                  我确认要禁用此节点
                </Checkbox>
              ) : null}

              {isNonstandard && nonstandardRevealed ? (
                <Checkbox className="dts-node-enablement-dialog__confirm" checked={acknowledgeNonstandard}
                  disabled={busy} onChange={(event) => setAcknowledgeNonstandard(event.target.checked)}>
                  我了解将覆盖非标准 status 原文
                </Checkbox>
              ) : null}
            </section>
          ) : null}

          {error ? (
            <p className="dts-node-enablement-dialog__error form-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        <footer className="dts-node-enablement-dialog__footer">
          {showEditForm ? (
            <Button
              {...actionStyle("outline")}
              htmlType="button"
              className="dts-node-enablement-dialog__unstated"
              disabled={busy || !reasonReady}
              onClick={() => void submitTarget("unstated")}
            >
              恢复未声明
            </Button>
          ) : null}
          <Button {...actionStyle("outline")} htmlType="button" disabled={busy} onClick={onClose}>
            取消
          </Button>
          {showEditForm ? (
            <Button {...actionStyle("primary")} htmlType="button" disabled={!canConfirm} onClick={() => void submitTarget(target)}>
              {busy ? "校验中…" : "校验并加入本轮"}
            </Button>
          ) : null}
        </footer>
        </>
      )}
    </ModalDialog></DesignProvider>
  );
}
