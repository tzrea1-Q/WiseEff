import { useScopeChanged } from "@/hooks/useScopeKey";
import { WorkbenchRootSourceChange } from "./WorkbenchRootSourceChange";
import { useEffect, useMemo, useRef, useState } from "react";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button, Input } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { createCanonicalMemberAdditionClient, type MemberAdditionPreview } from "@/infrastructure/http/canonicalMemberAdditionClient";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { presentError } from "@/infrastructure/http/presentError";
import { createGovernanceIdempotencyKey } from "@/features/parameter-catalog-governance/governanceState";

export function WorkbenchSetRootDialog({ projectId, configSetId, fileId, fileName, initialize = false, editingPins = false, onDismiss, onApplied, onEditInitialSource, onManageInitialPins, onPlatformBaseline, client: supplied }: {
  projectId: string; configSetId: string; fileId: string; fileName: string;
  initialize?: boolean; editingPins?: boolean; onEditInitialSource?: () => void; onManageInitialPins?: () => void;
  onPlatformBaseline?: () => void;
  onDismiss: () => void; onApplied: () => void; client?: ReturnType<typeof createCanonicalMemberAdditionClient>;
}) {
  const client = useMemo(() => supplied ?? createCanonicalMemberAdditionClient(), [supplied]);
  const body = useMemo(() => ({ fileId, role: "base" as const, sortOrder: 0, setAsRoot: true as const,
    ...(initialize ? { initializeRoot: true as const } : {}) }), [fileId, initialize]);
  const [preview, setPreview] = useState<MemberAdditionPreview | null>(null);
  const [reason, setReason] = useState(""), [error, setError] = useState("");
  const [diagnostics, setDiagnostics] = useState<string[]>([]);
  const [platformRequired, setPlatformRequired] = useState(false);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [refresh, setRefresh] = useState(0);
  const cancel = useRef<HTMLButtonElement>(null);
  const mutation = useRef<{ proofToken: string; reason: string; clientMutationId: string } | null>(null);
  function showError(cause: unknown) {
    setError(presentError(cause, "无法切换根文件，当前配置已保留。"));
    setPlatformRequired(cause instanceof WiseEffApiError && cause.details.reason === "platform-baseline-required");
    const items = cause instanceof WiseEffApiError ? cause.details.diagnostics : null;
    setDiagnostics(Array.isArray(items) ? items.flatMap((item: unknown) =>
      item && typeof item === "object" && "message" in item && typeof item.message === "string" ? [item.message] : []) : []);
  }
  if (useScopeChanged(client, projectId, configSetId, body, refresh, editingPins) && !editingPins) {
    setLoading(true); setPreview(null); setError(""); setDiagnostics([]); setPlatformRequired(false);
  }
  useEffect(() => {
    if (editingPins) return;
    let active = true;
    mutation.current = null;
    void client.preview(projectId, configSetId, body).then((value) => { if (active) setPreview(value); })
      .catch((cause) => { if (active) showError(cause); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [client, projectId, configSetId, body, refresh, editingPins]);
  async function apply() {
    if (busy || !preview || !reason.trim()) return;
    setBusy(true); setError(""); setDiagnostics([]);
    try {
      mutation.current ??= { proofToken: preview.proofToken, reason: reason.trim(), clientMutationId: createGovernanceIdempotencyKey() };
      await client.apply(projectId, configSetId, { ...body, ...mutation.current }); onApplied();
    }
    catch (cause) {
      if (cause instanceof WiseEffApiError && ["CONFLICT", "VALIDATION_FAILED", "FORBIDDEN", "NOT_FOUND"].includes(cause.code)) {
        mutation.current = null; setPreview(null);
      }
      showError(cause);
    } finally { setBusy(false); }
  }
  return <DesignProvider><ModalDialog open={!editingPins} onDismiss={busy ? undefined : onDismiss} initialFocusRef={cancel} describedBy
    className="review-dialog submission-dialog" backdropClassName="param-admin-modal-backdrop">
    {({ titleId, descriptionId }) => <>
      <header><div><h2 id={titleId}>{initialize ? "建立首条配置修订" : "设为根文件"}</h2>
        <p id={descriptionId}>{initialize ? `使用 ${fileName} 的当前版本作为入口，解析本配置集。` : `${fileName} 将作为根文件；原根文件改为第一个覆盖层。`}</p>
      </div></header>
      <div className="review-dialog__body" aria-busy={busy || loading}>
        {loading ? <p role="status">正在验证配置与参数影响…</p> : null}
        {preview ? <>
          <p>入口：{preview.entryFile}；覆盖顺序：{preview.overlayOrder.join(" → ") || "无"}。</p>
          <p>参数变化：{preview.impact.parameterChanges}；新增节点：{preview.impact.nodeAdditions}；移除节点：{preview.impact.nodeRemovals}。</p>
          {preview.impact.restoredParameters ? <p>恢复 {preview.impact.restoredParameters} 个已删除参数，保留原身份及历史。</p> : null}
          <p>保留 {preview.impact.retainedBindings} 个参数关联；{preview.impact.sourceReplacements} 个参数切换来源，身份及历史保留。</p>
          {initialize && preview.sharedComposition?.length ? <section aria-label="本次修订的共享依赖"><h3>共享 DTSI 依赖</h3>
            <ul>{preview.sharedComposition.map(item => <li key={item.resourceId}>{item.name} · v{item.version} · {item.direct ? "直接引用" : "间接依赖"} · {item.mountPath || "资源原路径"}
              <ul>{item.sources.map(source => <li key={source.fileId}>{source.sourceName}</li>)}</ul></li>)}</ul></section> : null}
          {initialize && preview.rootEdit ? <WorkbenchRootSourceChange edit={preview.rootEdit} /> : null}
          {preview.diagnostics.map((item, index) => <p key={index}>{item.message}</p>)}
          <p>确认后由当前管理员直接提交，并记录实际操作人。</p>
        </> : null}
        <label>{initialize ? "初始化原因" : "切换原因"}<Input value={reason} maxLength={2000} disabled={busy || Boolean(mutation.current)} onChange={(event) => setReason(event.target.value)} /></label>
        {error ? <div role="alert"><p>{error}</p>{!mutation.current ? <Button {...actionStyle("outline")} htmlType="button" disabled={busy || loading} onClick={() => setRefresh((value) => value + 1)}>重新预览</Button> : null}</div> : null}
        {initialize && !busy && !loading && !mutation.current ? <div className="workbench-source-save-dialog__actions">
          {error && !preview && onEditInitialSource ? <Button {...actionStyle("outline")} htmlType="button" onClick={onEditInitialSource}>编辑初始化源码</Button> : null}
          {onManageInitialPins && !platformRequired ? <Button {...actionStyle("outline")} htmlType="button" onClick={() => {
            setPreview(null); setLoading(true); onManageInitialPins();
          }}>共享 DTSI 依赖</Button> : null}
        </div> : null}
        {diagnostics.length ? <ul className="workbench-root-diagnostics" aria-label="来源校验诊断">{diagnostics.map((message, index) => <li key={index}>{message}</li>)}</ul> : null}
        {platformRequired && onPlatformBaseline && <Button {...actionStyle("outline")} htmlType="button" disabled={busy || Boolean(mutation.current)} onClick={onPlatformBaseline}>关联平台基线</Button>}
      </div>
      <footer className="review-dialog__footer"><Button {...actionStyle("outline")} htmlType="button" ref={cancel} disabled={busy} onClick={onDismiss}>取消</Button>
        <Button {...actionStyle("primary")} htmlType="button" disabled={busy || loading || !preview || !reason.trim()} onClick={() => void apply()}>{busy ? "正在提交…" : mutation.current ? "重试同一操作" : initialize ? "确认建立首条修订" : "确认设为根文件"}</Button></footer>
    </>}
  </ModalDialog></DesignProvider>;
}
