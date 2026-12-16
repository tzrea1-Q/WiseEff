import { useScopeChanged } from "@/hooks/useScopeKey";
import { useEffect, useId, useRef, useState } from "react";
import type { DtsPlatformVersionSummary } from "@wiseeff/dto-schemas";
import type { DtsConfigSetMemberFile } from "@/application/ports/DtsStructuredRepository";
import { ModalDialog } from "@/components/common/ModalDialog";
import { SelectControl } from "@/components/common/SelectControl";
import { Button, Input } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { createGovernanceIdempotencyKey } from "@/features/parameter-catalog-governance/governanceState";
import type { createCanonicalMemberAdditionClient, MemberAdditionPreview } from "@/infrastructure/http/canonicalMemberAdditionClient";
import type { createDtsPlatformVersionClient } from "@/infrastructure/http/dtsPlatformVersionClient";
import type { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";
import { WiseEffApiError, type ApiClient } from "@/infrastructure/http/apiClient";
import { WorkbenchDtsProgress } from "./WorkbenchDtsProgress";
import { presentError } from "@/infrastructure/http/presentError";
import { PinLabel } from "./WorkbenchInitialPinsDialog";
import type { createProjectSourceDraftClient, ProjectSourceDraft } from "@/infrastructure/http/projectSourceDraftClient";
import { WorkbenchIncludeResolutions } from "./WorkbenchIncludeResolutions";
import { collectPlatformDiagnostics, WorkbenchPlatformDiagnostics, type PlatformDiagnostic } from "./WorkbenchPlatformDiagnostics";

type Props = {
  projectId: string; configSetId: string; organizationId?: string;
  apiClient?: ApiClient;
  files: DtsConfigSetMemberFile[]; selectedFileId?: string; currentVersionId?: string | null;
  registry: ReturnType<typeof createDtsPlatformVersionClient>;
  addition: ReturnType<typeof createCanonicalMemberAdditionClient>; shared: ReturnType<typeof createSharedDtsiClient>;
  drafts: ReturnType<typeof createProjectSourceDraftClient>; savedDraft?: ProjectSourceDraft; suggestedPlatformId?: string;
  onProjectSources: () => void;
  onDismiss: () => void; onApplied: () => void;
};

export function WorkbenchPlatformBaselineDialog({ projectId, configSetId, organizationId, apiClient, files, selectedFileId, currentVersionId,
  registry, addition, shared, drafts, savedDraft, suggestedPlatformId, onProjectSources, onDismiss, onApplied }: Props) {
  const formId = useId();
  const [versions, setVersions] = useState<DtsPlatformVersionSummary[]>([]), [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0), [reload, setReload] = useState(0), [loading, setLoading] = useState(true);
  const [selection, setSelection] = useState<DtsPlatformVersionSummary | null>(null);
  const [fileId, setFileId] = useState(selectedFileId ?? "");
  const [draft, setDraft] = useState<ProjectSourceDraft | null>(savedDraft ?? null);
  const [sourceFailure, setSourceFailure] = useState(""), [sourceReload, setSourceReload] = useState(0);
  const [suggestionFailure, setSuggestionFailure] = useState("");
  const [diagnostics, setDiagnostics] = useState<PlatformDiagnostic[]>([]);
  const [listFailed, setListFailed] = useState(false);
  const [preview, setPreview] = useState<MemberAdditionPreview | null>(null), [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [progressId, setProgressId] = useState<string | null>(null);
  const busy = progressId !== null;
  const mutation = useRef<{ proofToken: string; reason: string; clientMutationId: string } | null>(null);
  const pending = useRef(false), mounted = useRef(false);
  const [uncertainApply, setUncertainApply] = useState(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (savedDraft && sourceReload === 0) return;
    let active = true;
    void drafts.get(projectId, configSetId).then(result => {if (active) setDraft(result);})
      .catch(cause => {if (active) setSourceFailure(presentError(cause, "无法核对本项目的源码草稿。"));});
    return () => {active = false;};
  }, [drafts, projectId, configSetId, savedDraft, sourceReload]);
  if (useScopeChanged(registry, offset, reload, currentVersionId, suggestedPlatformId)) {
    setLoading(true); setError(""); setListFailed(false);
  }
  useEffect(() => {
    let active = true;
    void registry.list(offset).then(async page => {
      if (!active) return;
      setVersions(page.items); setTotal(page.total);
      const preferred = suggestedPlatformId ?? currentVersionId;
      if (preferred && offset === 0) {
        try {
          const version = page.items.find(item => item.id === preferred) ?? await registry.get(preferred);
          if (active) setSelection(selected => selected ?? version);
        } catch (cause) {
          if (!suggestedPlatformId) throw cause;
          if (active) setSuggestionFailure("配置包原先关联的平台版本当前不可用，请选择可访问的已发布版本。");
        }
      }
    }).catch(cause => { if (active) {setListFailed(true); setError(presentError(cause, "无法读取平台基线。"));} })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [registry, offset, reload, currentVersionId, suggestedPlatformId]);
  const optionsFiles = draft?.hasChanges
    ? draft.members.filter(member => member.role === "overlay").map(member => ({fileId:member.id, fileName:member.sourceName}))
    : files;
  const file = optionsFiles.find(item => item.fileId === fileId) ?? (optionsFiles.length === 1 ? optionsFiles[0] : undefined);
  const body = selection && file && draft && !draft.stale ? {fileId:file.fileId, role:"overlay" as const, sortOrder:0,
    platformBaselineVersionId:selection.id, ...(draft.hasChanges ? {projectSourceDraftDigest:draft.digest} : {})} : null;
  const revisingSources = Boolean(draft?.hasChanges && selection?.id === currentVersionId);
  const blocked = busy || uncertainApply;
  function refreshSources() {setDraft(null); setSourceFailure(""); setSourceReload(value => value + 1);}
  function invalidate() {
    setPreview(null); setError(""); setDiagnostics([]); mutation.current = null;
  }
  function fail(cause: unknown, fallback: string) {
    const items = collectPlatformDiagnostics(cause);
    const title = presentError(cause, fallback);
    setDiagnostics(items);
    setError(items.some(item => item.message === title) ? "" : title);
  }
  async function check() {
    if (!body || pending.current) return;
    pending.current = true; invalidate();
    try {
      const id = createGovernanceIdempotencyKey();
      setProgressId(id);
      const result = await addition.preview(projectId, configSetId, body, id);
      if (result.platformBaseline?.versionId !== body.platformBaselineVersionId || result.platformBaseline.overlayFileId !== body.fileId) {
        throw new Error("预览返回的平台或产品文件已变化，请重新选择。");
      }
      if (mounted.current) setPreview(result);
    } catch (cause) { if (mounted.current) {
      if (cause instanceof WiseEffApiError && cause.code === "CONFLICT" && cause.details.reason === "project-source-draft-stale") refreshSources();
      fail(cause, "无法预览平台与产品 overlay。");
    } }
    finally { pending.current = false; if (mounted.current) setProgressId(null); }
  }
  async function apply() {
    if (!body || !preview || !reason.trim() || pending.current) return;
    pending.current = true; setError("");
    try {
      const id = createGovernanceIdempotencyKey();
      setProgressId(id);
      mutation.current ??= {proofToken:preview.proofToken,reason:reason.trim(),clientMutationId:createGovernanceIdempotencyKey()};
      await addition.apply(projectId, configSetId, {...body,...mutation.current}, id);
      if (mounted.current) onApplied();
    } catch (cause) {
      if (!mounted.current) return;
      if (cause instanceof WiseEffApiError && ["CONFLICT","VALIDATION_FAILED","FORBIDDEN","NOT_FOUND"].includes(cause.code)) {
        setUncertainApply(false); setPreview(null); mutation.current = null;
        if (cause.code === "CONFLICT") refreshSources();
      } else if (mutation.current) setUncertainApply(true);
      fail(cause, "配置修订的提交结果未确认，可以重试同一操作。");
    } finally { pending.current = false; if (mounted.current) setProgressId(null); }
  }
  const options = selection && !versions.some(version => version.id === selection.id) ? [selection, ...versions] : versions;
  return <DesignProvider><ModalDialog open describedBy onDismiss={busy ? undefined : onDismiss} className="workbench-source-save-dialog workbench-source-save-dialog--save workbench-platform-dialog" backdropClassName="param-admin-modal-backdrop">
    {({titleId,descriptionId}) => <><header className="workbench-source-save-dialog__header">
      <h2 id={titleId}>{currentVersionId ? "切换平台基线" : "关联平台基线"}</h2>
      <p id={descriptionId}>所选平台版本提供 config.dts 和固定的 DTSI 资源包。选择项目的产品 overlay 后预览生效配置。</p>
    </header><div className="workbench-source-save-dialog__body">
      {error && <p role="alert">{error}</p>}
      {diagnostics.length > 0 ? <WorkbenchPlatformDiagnostics items={diagnostics} />
        : preview && <WorkbenchPlatformDiagnostics items={preview.diagnostics} />}
        {suggestionFailure && <p role="status">{suggestionFailure}</p>}
        {loading ? <p role="status">正在读取平台基线…</p> : <>
          {options.length ? <div><label htmlFor={formId+"-platform"}>已发布平台版本</label><SelectControl id={formId+"-platform"} ariaLabel="已发布平台版本" placeholder="选择平台版本" value={selection?.id ?? ""} disabled={blocked}
            options={options.map(item=>({value:item.id,label:`${item.name} · v${item.version}`}))}
            onValueChange={value=>{invalidate();setSelection(options.find(item=>item.id===value)??null);}} /></div>
            : !listFailed && <p>暂无已发布的平台基线。请先在「设备树资源 → 平台 config.dts」发布版本。</p>}
          {total > 20 && <div className="workbench-source-save-dialog__actions" aria-label="平台版本分页">
            <Button {...actionStyle("outline")} htmlType="button" disabled={blocked || offset===0} onClick={()=>setOffset(value=>value-20)}>上一页</Button>
            <Button {...actionStyle("outline")} htmlType="button" disabled={blocked || offset+20>=total} onClick={()=>setOffset(value=>value+20)}>下一页</Button></div>}
          {(listFailed || !options.length) && <Button {...actionStyle("outline")} htmlType="button" disabled={blocked} onClick={()=>setReload(value=>value+1)}>重新读取平台版本</Button>}
        </>}
        {selection && <details>
          <summary>平台固定共享包（优先级从低到高）</summary>
          {selection.pins.length ? <ol>{selection.pins.map(pin=><li key={pin.versionId}><PinLabel pin={pin} client={shared} /> · {pin.mountPath || "资源原路径"}</li>)}</ol>
            : <p>此平台版本未引用 DTSI 资源包。</p>}
        </details>}
        {!draft && (sourceFailure ? <div role="alert">{sourceFailure} <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={refreshSources}>重新读取项目源码</Button></div>
          : <p role="status">正在核对项目源码…</p>)}
        {draft && <section aria-label="本次关联的项目源码">
          {draft.stale && <p role="alert">项目源码草稿基于旧版本，请先重新核对草稿。</p>}
          {optionsFiles.length ? <div><label htmlFor={formId+"-overlay"}>项目产品 overlay</label><SelectControl id={formId+"-overlay"} ariaLabel="项目产品 overlay" placeholder="选择项目文件" value={file?.fileId ?? ""} disabled={blocked || draft.hasChanges}
            options={optionsFiles.map(item=>({value:item.fileId,label:item.fileName}))} onValueChange={value=>{invalidate();setFileId(value);}} /></div>
            : <p>请在项目源码中保存声明 /plugin/; 的产品 overlay，并将其设为入口。</p>}
          {draft.hasChanges && <p>将使用已保存的项目草稿，共 {draft.members.length} 个源码文件。</p>}
          <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={blocked} onClick={onProjectSources}>管理项目源码</Button>
        </section>}
        {preview?.platformBaseline && <section aria-label="平台关联预览"><h3>关联预览</h3>
          <p>平台：{preview.platformBaseline.name} · v{preview.platformBaseline.version}</p>
          <p>入口：{preview.entryFile} · 产品覆盖顺序：{preview.overlayOrder.join(" → ")}</p>
          <p>参数变化 {preview.impact.parameterChanges}，新增节点 {preview.impact.nodeAdditions}，移除节点 {preview.impact.nodeRemovals}。</p>
          <details><summary>固定源码版本</summary>
            <p>{preview.entryFile} · {preview.platformBaseline.configFileVersionId}</p>
            <p>{file?.fileName} · {preview.platformBaseline.overlayFileVersionId}</p>
          </details>
          {preview.sharedSwitch && <details><summary>配置差异</summary>
            <p>{preview.platformBaseline.previousVersionId ? `原平台版本 v${preview.sharedSwitch.beforeVersion}` : "原配置使用项目根 DTS"} → {preview.platformBaseline.name} · v{preview.platformBaseline.version}</p>
            {preview.sharedSwitch.effective.map(item=><p key={JSON.stringify([item.node,item.property])}>{item.node} · {item.property}：{item.before ?? "无"} → {item.after ?? "无"}</p>)}
            {preview.sharedSwitch.sources.map(item=><p key={item.sourceName}>{item.sourceName} · {item.before===item.after ? "保留原文" : "源码变化"}</p>)}
          </details>}
          {preview.includeResolutions && <WorkbenchIncludeResolutions items={preview.includeResolutions} organizationId={organizationId} />}
          {preview.platformBaseline.replacedInitialPins && <details>
            <summary>查看将被替换的项目暂存依赖</summary>
            <ol>{preview.platformBaseline.replacedInitialPins.map(pin => <li key={pin.versionId}>
              <PinLabel pin={pin} client={shared} /> · {pin.mountPath || "资源原路径"}
            </li>)}</ol>
          </details>}
          <label>变更原因<Input maxLength={2000} value={reason} disabled={blocked} onChange={event=>setReason(event.target.value)} /></label>
        </section>}
    </div><footer className="workbench-source-save-dialog__footer">
      {apiClient && progressId && <WorkbenchDtsProgress key={progressId} client={apiClient}
        projectId={projectId} configSetId={configSetId} progressId={progressId} label={preview ? "提交配置修订" : "预览平台关联"} />}
      <Button {...actionStyle("outline")} htmlType="button" disabled={busy} onClick={onDismiss}>关闭</Button>
      {preview ? <Button {...actionStyle("primary")} htmlType="button" disabled={busy || !reason.trim()} onClick={()=>void apply()}>{uncertainApply?"重试同一操作":revisingSources?"确认项目源码修订":currentVersionId?"确认切换平台":preview.sharedSwitch?"确认关联平台":"确认建立首条修订"}</Button>
        : <Button {...actionStyle("primary")} htmlType="button" disabled={busy || !body || (selection?.id===currentVersionId && !revisingSources)} onClick={()=>void check()}>预览平台关联</Button>}
    </footer></>}
  </ModalDialog></DesignProvider>;
}
