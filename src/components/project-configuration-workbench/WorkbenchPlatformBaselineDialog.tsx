import { useEffect, useId, useRef, useState } from "react";
import type { DtsPlatformVersionSummary } from "@wiseeff/dto-schemas";
import { sharedDtsiImportLimits } from "@wiseeff/dto-schemas";
import { z } from "zod";
import { buildInputsFromText, buildTexts } from "@/application/project-configuration/dtsBuildSettings";
import { Textarea } from "@/components/ui/textarea";
import type { DtsConfigSetMemberFile } from "@/application/ports/DtsStructuredRepository";
import { ModalDialog } from "@/components/common/ModalDialog";
import { SelectControl } from "@/components/common/SelectControl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createGovernanceIdempotencyKey } from "@/features/parameter-catalog-governance/governanceState";
import type { createCanonicalMemberAdditionClient, MemberAdditionPreview } from "@/infrastructure/http/canonicalMemberAdditionClient";
import type { createDtsPlatformVersionClient } from "@/infrastructure/http/dtsPlatformVersionClient";
import type { createInitialConfigurationClient, InitialSharedPin } from "@/infrastructure/http/initialConfigurationClient";
import type { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { presentError } from "@/infrastructure/http/presentError";
import { PinLabel, WorkbenchInitialPinsDialog } from "./WorkbenchInitialPinsDialog";

const diagnosticSchema = z.object({
  message: z.string().min(1), rawMessage: z.string().optional(), sourceName: z.string().optional(),
  line: z.number().int().positive().optional(), column: z.number().int().positive().optional(),
});
type Diagnostic = z.infer<typeof diagnosticSchema>;
function Diagnostics({items}: {items: Diagnostic[]}) {
  return items.length ? <ul aria-label="平台关联检查结果">{items.map((item,index) => <li key={index}>
    {item.sourceName && <code>{[item.sourceName,item.line,item.line && item.column].filter(Boolean).join(":")}</code>}
    <p>{item.message}</p>
    {item.rawMessage && item.rawMessage !== item.message && <details><summary>查看原始诊断</summary><pre>{item.rawMessage}</pre></details>}
  </li>)}</ul> : null;
}
function collectDiagnostics(cause: unknown): Diagnostic[] {
  if (!(cause instanceof WiseEffApiError)) return [];
  for (const input of [cause.details.diagnostics,cause.details.switchConflicts,cause.details.issues]) {
    if (Array.isArray(input)) {
      const diagnostics = input.flatMap(item => {
        const result = diagnosticSchema.safeParse(item);
        return result.success ? [result.data] : [];
      });
      if (diagnostics.length) return diagnostics;
    }
  }
  return [];
}

type Props = {
  projectId: string; configSetId: string; configName: string;
  files: DtsConfigSetMemberFile[]; selectedFileId?: string; currentVersionId?: string | null;
  registry: ReturnType<typeof createDtsPlatformVersionClient>; initial: ReturnType<typeof createInitialConfigurationClient>;
  addition: ReturnType<typeof createCanonicalMemberAdditionClient>; shared: ReturnType<typeof createSharedDtsiClient>;
  canEditPins: boolean; onDismiss: () => void; onApplied: () => void;
};

export function WorkbenchPlatformBaselineDialog({ projectId, configSetId, configName, files, selectedFileId, currentVersionId,
  registry, initial, addition, shared, canEditPins, onDismiss, onApplied }: Props) {
  const formId = useId();
  const [versions, setVersions] = useState<DtsPlatformVersionSummary[]>([]), [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0), [reload, setReload] = useState(0), [loading, setLoading] = useState(true);
  const [selection, setSelection] = useState<DtsPlatformVersionSummary | null>(null);
  const [fileId, setFileId] = useState(selectedFileId ?? (files.length === 1 ? files[0]!.fileId : ""));
  const [importing, setImporting] = useState(false), [pins, setPins] = useState<InitialSharedPin[] | null>(null);
  const [editingPins, setEditingPins] = useState(false);
  const [name, setName] = useState(""), [upload, setUpload] = useState<File | null>(null);
  const [settings, setSettings] = useState(buildTexts(undefined));
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [listFailed, setListFailed] = useState(false);
  const [preview, setPreview] = useState<MemberAdditionPreview | null>(null), [reason, setReason] = useState("");
  const [error, setError] = useState(""), [status, setStatus] = useState(""), [busy, setBusy] = useState(false);
  const mutation = useRef<{ proofToken: string; reason: string; clientMutationId: string } | null>(null);
  const pending = useRef(false), mounted = useRef(false);
  const [uncertainApply, setUncertainApply] = useState(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    setLoading(true); setError(""); setListFailed(false);
    void registry.list(offset).then(page => {
      if (active) { setVersions(page.items); setTotal(page.total); }
    }).catch(cause => { if (active) {setListFailed(true); setError(presentError(cause, "无法读取平台基线。"));} })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [registry, offset, reload]);
  useEffect(() => {
    if (!importing) return;
    let active = true;
    setPins(null); setError("");
    const source = currentVersionId ? registry.get(currentVersionId) : initial.getPins(projectId, configSetId);
    void source.then(result => { if (active) {
      setPins(result.pins);
      if ("buildInputs" in result) {setSettings(buildTexts(result.buildInputs)); setName(result.name);}
    } })
      .catch(cause => { if (active) setError(presentError(cause, "无法读取平台所需的固定共享包版本。")); });
    return () => { active = false; };
  }, [importing, currentVersionId, registry, initial, projectId, configSetId, reload]);
  const file = files.find(item => item.fileId === fileId);
  const body = selection && file ? {fileId, role:"overlay" as const, sortOrder:0, platformBaselineVersionId:selection.id} : null;
  const blocked = busy || uncertainApply;
  function invalidate() {
    setPreview(null); setError(""); setDiagnostics([]); setStatus(""); mutation.current = null;
  }
  function fail(cause: unknown, fallback: string) {
    const items = collectDiagnostics(cause);
    const title = presentError(cause, fallback);
    setDiagnostics(items);
    setError(items.some(item=>item.message===title) ? `本次检查发现 ${items.length} 项问题。` : title);
  }
  async function publish() {
    if (!upload || !name.trim() || !pins || pending.current) return;
    pending.current = true; setBusy(true); setError(""); setDiagnostics([]); setStatus("");
    try {
      if (upload.size > sharedDtsiImportLimits.maxFileBytes) throw new Error("config.dts 超过 2 MiB。");
      let configSource: string;
      try { configSource = new TextDecoder("utf-8", {fatal:true, ignoreBOM:true}).decode(await upload.arrayBuffer()); }
      catch { throw new Error("无法读取 config.dts，请选择 UTF-8 编码的文件。"); }
      if (!configSource.trim()) throw new Error("config.dts 不能为空。");
      const buildInputs = buildInputsFromText(settings.paths, settings.defines);
      const version = await registry.publish({name:name.trim(), configSource, pins, ...(buildInputs ? {buildInputs} : {})});
      if (!mounted.current) return;
      invalidate(); setSelection(version); setImporting(false); setName(""); setUpload(null); setSettings(buildTexts(undefined)); setOffset(0); setReload(value => value + 1);
      setStatus(`已发布 ${version.name} · v${version.version}，可用于项目关联。`);
    } catch (cause) {
      if (mounted.current) fail(cause, "发布平台基线失败，请核对版本列表。");
    } finally { pending.current = false; if (mounted.current) setBusy(false); }
  }
  async function check() {
    if (!body || pending.current) return;
    pending.current = true; setBusy(true); invalidate();
    try {
      const result = await addition.preview(projectId, configSetId, body);
      if (result.platformBaseline?.versionId !== body.platformBaselineVersionId || result.platformBaseline.overlayFileId !== body.fileId) {
        throw new Error("预览返回的平台或产品文件已变化，请重新选择。");
      }
      if (mounted.current) setPreview(result);
    } catch (cause) { if (mounted.current) fail(cause, "无法预览平台与产品 overlay。"); }
    finally { pending.current = false; if (mounted.current) setBusy(false); }
  }
  async function apply() {
    if (!body || !preview || !reason.trim() || pending.current) return;
    pending.current = true; setBusy(true); setError("");
    mutation.current ??= {proofToken:preview.proofToken,reason:reason.trim(),clientMutationId:createGovernanceIdempotencyKey()};
    try {
      await addition.apply(projectId, configSetId, {...body,...mutation.current});
      if (mounted.current) onApplied();
    } catch (cause) {
      if (!mounted.current) return;
      if (cause instanceof WiseEffApiError && ["CONFLICT","VALIDATION_FAILED","FORBIDDEN","NOT_FOUND"].includes(cause.code)) {
        setUncertainApply(false); setPreview(null); mutation.current = null;
      } else setUncertainApply(true);
      fail(cause, "配置修订的提交结果未确认，可以重试同一操作。");
    } finally { pending.current = false; if (mounted.current) setBusy(false); }
  }
  const options = selection && !versions.some(version => version.id === selection.id) ? [selection, ...versions] : versions;
  return <><ModalDialog open={!editingPins} describedBy onDismiss={busy ? undefined : onDismiss} className="workbench-source-save-dialog workbench-source-save-dialog--save workbench-platform-dialog" backdropClassName="param-admin-modal-backdrop">
    {({titleId,descriptionId}) => <><header className="workbench-source-save-dialog__header">
      <h2 id={titleId}>{importing ? "发布平台基线" : currentVersionId ? "切换平台基线" : "关联平台基线"}</h2>
      <p id={descriptionId}>{importing ? "发布的版本固定 config.dts 和以下共享包，可供本组织的多个项目复用。" : "选择一个已发布平台版本和项目产品 overlay，核对预览后建立配置修订。"}</p>
    </header><div className="workbench-source-save-dialog__body">
      {error && <div role="alert"><p>{error}</p><Diagnostics items={diagnostics}/></div>}{status && <p role="status">{status}</p>}
      {importing ? <>
        <label>平台名称<Input value={name} maxLength={160} disabled={busy} onChange={event=>setName(event.target.value)} /></label>
        <label>平台入口 config.dts<Input type="file" accept=".dts" disabled={busy} onChange={event=>setUpload(event.target.files?.[0] ?? null)} /></label>
        {upload && !upload.name.toLowerCase().endsWith(".dts") && <p>将使用 {upload.name} 作为平台入口 config.dts。</p>}
        <details><summary>构建设置</summary>
          <label>头文件搜索目录<Textarea rows={2} disabled={busy} value={settings.paths} placeholder="每行一个目录，例如 include"
            onChange={event=>setSettings({...settings,paths:event.target.value})}/></label>
          <label>预处理宏<Textarea rows={2} disabled={busy} value={settings.defines} placeholder="每行 NAME=value，例如 FEATURE=1"
            onChange={event=>setSettings({...settings,defines:event.target.value})}/></label>
        </details>
        <section><h3>固定共享包（优先级从低到高）</h3>
        {pins === null ? error ? <Button variant="outline" onClick={()=>setReload(value=>value+1)}>重试读取共享包</Button> : <p role="status">正在读取固定版本…</p>
          : pins.length ? <ol>{pins.map(pin=><li key={pin.resourceId}><PinLabel pin={pin} client={shared} /> · {pin.mountPath || "资源原路径"}</li>)}</ol> : <p>此平台未选共享包。</p>}
        {(canEditPins || currentVersionId) && pins && <div><p>例如先选 common，再选 nanchang，后者优先。</p>
          <Button variant="outline" disabled={busy} onClick={()=>setEditingPins(true)}>修改共享包和顺序</Button></div>}
        </section>
      </> : <>
        {loading ? <p role="status">正在读取平台基线…</p> : <>
          {options.length ? <div><label htmlFor={formId+"-platform"}>已发布平台版本</label><SelectControl id={formId+"-platform"} ariaLabel="已发布平台版本" placeholder="选择平台版本" value={selection?.id ?? ""} disabled={blocked}
            options={options.map(item=>({value:item.id,label:`${item.name} · v${item.version}`}))}
            onValueChange={value=>{invalidate();setSelection(options.find(item=>item.id===value)??null);}} /></div> : <p>暂无已发布的平台基线。</p>}
          {total > 20 && <div className="workbench-source-save-dialog__actions" aria-label="平台版本分页">
            <Button variant="outline" disabled={blocked || offset===0} onClick={()=>setOffset(value=>value-20)}>上一页</Button>
            <Button variant="outline" disabled={blocked || offset+20>=total} onClick={()=>setOffset(value=>value+20)}>下一页</Button></div>}
          {listFailed && <Button variant="outline" disabled={blocked} onClick={()=>setReload(value=>value+1)}>重新读取平台版本</Button>}
        </>}
        <div className="workbench-source-save-dialog__actions">
          <Button variant="outline" disabled={blocked} onClick={()=>{invalidate();setImporting(true);}}>导入并发布平台基线</Button>
        </div>
        {selection && selection.pins.length > 0 && <details>
          <summary>平台固定共享包（优先级从低到高）</summary>
          <ol>{selection.pins.map(pin=><li key={pin.resourceId}><PinLabel pin={pin} client={shared} /> · {pin.mountPath || "资源原路径"}</li>)}</ol>
        </details>}
        {files.length ? <div><label htmlFor={formId+"-overlay"}>项目产品 overlay</label><SelectControl id={formId+"-overlay"} ariaLabel="项目产品 overlay" placeholder="选择项目文件" value={file?.fileId ?? ""} disabled={blocked}
          options={files.map(item=>({value:item.fileId,label:item.fileName}))} onValueChange={value=>{invalidate();setFileId(value);}} /></div> : <p>请先在「配置组成」中添加产品 overlay 文件。</p>}
        {preview?.platformBaseline && <section aria-label="平台关联预览"><h3>关联预览</h3>
          <p>平台：{preview.platformBaseline.name} · v{preview.platformBaseline.version}</p>
          <p>入口：{preview.entryFile} · 产品覆盖顺序：{preview.overlayOrder.join(" → ")}</p>
          <p>参数变化 {preview.impact.parameterChanges}，新增节点 {preview.impact.nodeAdditions}，移除节点 {preview.impact.nodeRemovals}。</p>
          <details><summary>固定源码版本</summary>
            <p>{preview.entryFile} · {preview.platformBaseline.configFileVersionId}</p>
            <p>{file?.fileName} · {preview.platformBaseline.overlayFileVersionId}</p>
          </details>
          {preview.sharedSwitch && <details><summary>平台切换差异</summary>
            <p>原平台版本 {preview.sharedSwitch.beforeVersion} → 目标版本 {preview.sharedSwitch.afterVersion}</p>
            {preview.sharedSwitch.effective.map(item=><p key={JSON.stringify([item.node,item.property])}>{item.node} · {item.property}：{item.before ?? "无"} → {item.after ?? "无"}</p>)}
            {preview.sharedSwitch.sources.map(item=><p key={item.sourceName}>{item.sourceName} · {item.before===item.after ? "保留原文" : "源码变化"}</p>)}
          </details>}
          <Diagnostics items={preview.diagnostics}/>
          <label>变更原因<Input maxLength={2000} value={reason} disabled={blocked} onChange={event=>setReason(event.target.value)} /></label>
        </section>}
      </>}
    </div><footer className="workbench-source-save-dialog__footer">
      <Button variant="outline" disabled={busy} onClick={importing?()=>{setImporting(false);setError("");}:onDismiss}>{importing?"返回选择":"关闭"}</Button>
      {importing ? <Button disabled={busy || !name.trim() || !upload || pins===null} onClick={()=>void publish()}>发布平台版本</Button>
        : preview ? <Button disabled={busy || !reason.trim()} onClick={()=>void apply()}>{uncertainApply?"重试同一操作":currentVersionId?"确认切换平台":"确认建立首条修订"}</Button>
        : <Button disabled={busy || !body || selection?.id===currentVersionId} onClick={()=>void check()}>预览平台关联</Button>}
    </footer></>}
  </ModalDialog>
    {editingPins && <WorkbenchInitialPinsDialog projectId={projectId} configSetId={configSetId} configName={configName}
      client={initial} sharedClient={shared} backgroundSourceDirty={false}
      platformDraft={currentVersionId && pins ? {pins, onUpdate:updated=>{setPins(updated); setEditingPins(false);}} : undefined} onDismiss={()=>setEditingPins(false)}
      onSaved={()=>{setEditingPins(false);setReload(value=>value+1);}} />}
  </>;
}
