import { useScopeChanged } from "@/hooks/useScopeKey";
import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import type { ParameterFileRepository } from "@/application/ports/ParameterFileRepository";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { SettingsLeaveGuard } from "@/components/layout/SettingsFormPage";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button, Input } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { createGovernanceIdempotencyKey } from "@/features/parameter-catalog-governance/governanceState";
import type { createInitialConfigurationClient } from "@/infrastructure/http/initialConfigurationClient";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { presentError } from "@/infrastructure/http/presentError";
import { isPluginOverlay } from "@/domain/dts/isPluginOverlay";
import type { WorkbenchDtsEditorHandle } from "./WorkbenchDtsEditor";

const DtsEditor = lazy(() => import("./WorkbenchDtsEditor").then(module => ({ default: module.WorkbenchDtsEditor })));

export type InitialSourceTarget = { fileId: string; versionId: string; fileName: string; loadedText?: string };

export function WorkbenchInitialSourceDialog({ target, client, projectId, configSetId, repository, onDismiss, onSaved, onManagePins, covered, onDirtyChange, onStale }: {
  target: InitialSourceTarget; client: ReturnType<typeof createInitialConfigurationClient>;
  projectId: string; configSetId: string; repository: ParameterFileRepository;
  onDismiss: () => void; onSaved: (plugin: boolean) => void; onStale: () => void; onManagePins?: () => void; covered: boolean; onDirtyChange: (dirty: boolean) => void;
}) {
  const editor = useRef<WorkbenchDtsEditorHandle>(null);
  const reasonId = useId();
  const [source, setSource] = useState<string | null>(null);
  const [error, setError] = useState(""), [retry, setRetry] = useState(0);
  const [dirty, setDirty] = useState(false), [reason, setReason] = useState("");
  const [confirmClose, setConfirmClose] = useState(false), [saving, setSaving] = useState(false);
  const attempt = useRef<{ sourceText: string; reason: string; clientMutationId: string } | null>(null);
  const savingRef = useRef(false), mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);


  if (useScopeChanged(projectId, configSetId, target, repository, client, retry)) {
    setError(""); setSource(null);
  }
  useEffect(() => {
    let active = true;
    // The ordinary revision list omits resolving revisions. Check the initial-configuration endpoint before opening the editor.
    void Promise.all([client.getPins(projectId, configSetId), target.loadedText !== undefined ? target.loadedText :
      repository.downloadVersion(projectId, target.fileId, target.versionId).then(result => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.bytes))])
      .then(([, text]) => { if (active) setSource(text); })
      .catch(cause => { if (active) setError(presentError(cause, "无法读取初始化源码，请重试。")); });
    return () => { active = false; };
  }, [projectId, configSetId, target, repository, client, retry]);

  const close = () => { if (editor.current?.getSnapshot()?.dirty) setConfirmClose(true); else onDismiss(); };
  async function save() {
    const snapshot = editor.current?.flush();
    if (!snapshot?.dirty || savingRef.current || !reason.trim()) return;
    savingRef.current = true; setSaving(true); setError("");
    try {
      const explanation = reason.trim();
      if (attempt.current?.sourceText !== snapshot.text || attempt.current.reason !== explanation) {
        attempt.current = { sourceText: snapshot.text, reason: explanation, clientMutationId: createGovernanceIdempotencyKey() };
      }
      await client.saveSource(projectId, configSetId, { fileId: target.fileId, expectedVersionId: target.versionId, ...attempt.current });
      if (mounted.current) onSaved(isPluginOverlay(snapshot.text));
    } catch (cause) {
      if (mounted.current) {
        setError(presentError(cause, "保存源码失败，请重试。"));
        if (cause instanceof WiseEffApiError && cause.code === "CONFLICT") onStale();
      }
    } finally {
      savingRef.current = false;
      if (mounted.current) setSaving(false);
    }
  }
  return <DesignProvider>
    <ModalDialog open className="workbench-source-save-dialog workbench-initial-source" backdropClassName="param-admin-modal-backdrop" describedBy onDismiss={saving ? undefined : close}>
      {({ titleId, descriptionId }) => <>
        <header><h2 id={titleId}>编辑初始化源码</h2><p id={descriptionId}>{target.fileName} · 保存到项目文件的新版本。建立首条配置修订时将校验完整来源。</p></header>
        {error ? <div role="alert">{error} {source === null ? <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => setRetry(value => value + 1)}>重新读取</Button> : <p>本次编辑仍保留，可以复制源码后重新核对当前文件版本。</p>}</div> : null}
        {source === null ? !error && <p role="status">正在读取初始化源码…</p> : <>
          <div className="workbench-initial-source__editor"><Suspense fallback={<p role="status">正在加载 DTS 编辑器…</p>}>
            <DtsEditor ref={editor} sessionKey={target.fileId + "/" + target.versionId} text={source} baseText={source}
              ariaLabel="初始化 DTS 源码" readOnly={saving} onDirtyChange={meta => { setDirty(meta.dirty); onDirtyChange(meta.dirty); }} onSave={() => void save()} />
          </Suspense></div>
          <label htmlFor={reasonId}>修改原因
            <Input.TextArea id={reasonId} value={reason} maxLength={2000} rows={2} disabled={saving} onChange={event => setReason(event.target.value)} />
          </label>
        </>}
        <footer className="workbench-source-save-dialog__actions">
          {onManagePins && source !== null && !isPluginOverlay(source) && <Button {...actionStyle("outline")} htmlType="button" disabled={saving} onClick={onManagePins}>共享 DTSI 依赖</Button>}
          <Button {...actionStyle("outline")} htmlType="button" disabled={saving} onClick={close}>关闭</Button>
          <Button {...actionStyle("primary")} htmlType="button" disabled={saving || !dirty || !reason.trim()} onClick={() => void save()}>{saving ? "正在保存…" : "保存源码版本"}</Button></footer>
      </>}
    </ModalDialog>
    <SettingsLeaveGuard dirty={dirty && !covered} saving={saving} description="离开将放弃未保存的初始化源码。" />
    <ConfirmDialog open={confirmClose} title="放弃未保存的源码？" description="关闭后将丢失本次编辑。"
      cancelLabel="继续编辑" confirmLabel="放弃编辑" onCancel={() => setConfirmClose(false)} onConfirm={onDismiss} />
  </DesignProvider>;
}
