import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowLeft, Upload } from "lucide-react";
import {
  dtsPlatformVersionInputSchema, sharedDtsiImportLimits, type DtsPlatformCheck, type DtsPlatformDraft,
  type DtsPlatformVersion, type DtsPlatformVersionInput, type DtsPlatformVersionSummary,
} from "@wiseeff/dto-schemas";
import { buildInputsFromText, buildTexts } from "@/application/project-configuration/dtsBuildSettings";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ModalDialog } from "@/components/common/ModalDialog";
import { SettingsLeaveGuard } from "@/components/layout/SettingsFormPage";
import { WorkbenchDtsEditor, type WorkbenchDtsEditorHandle } from "@/components/project-configuration-workbench/WorkbenchDtsEditor";
import { PinLabel, WorkbenchInitialPinsDialog } from "@/components/project-configuration-workbench/WorkbenchInitialPinsDialog";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { FilePicker } from "@/components/common/FileDropZone";
import { Button, Input } from "antd";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import type { createDtsPlatformVersionClient } from "@/infrastructure/http/dtsPlatformVersionClient";
import { presentError } from "@/infrastructure/http/presentError";
import type { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";
import { PlatformConfigContents } from "./PlatformConfigContents";
import "./platform-config-editor.css";

type Props = {
  registry: ReturnType<typeof createDtsPlatformVersionClient>;
  shared: ReturnType<typeof createSharedDtsiClient>;
  platformName?: string;
  initialDraft: DtsPlatformDraft | null;
  sourceVersion: DtsPlatformVersion | null;
  headVersion: DtsPlatformVersionSummary | null;
  onSaved: (item: DtsPlatformDraft) => void;
  onPublished: (item: DtsPlatformVersion) => void;
  onDiscarded: () => void;
  onBack: () => void;
};
type Current = {draft: DtsPlatformDraft | null; head: DtsPlatformVersion | null};
type Operation = "import" | "save" | "publish" | "discard" | "check";

function fields(input: DtsPlatformVersionInput | null, name = "") {
  return {name: input?.name ?? name, source: input?.configSource ?? "", pins: input?.pins ?? [],
    projectPaths: (input?.projectProvidedPaths ?? []).join("\n"), ...buildTexts(input?.buildInputs)};
}
const token = ({id, revision}: DtsPlatformDraft) => ({id, revision});

export function PlatformConfigEditor({registry, shared, platformName, initialDraft, sourceVersion, headVersion,
  onSaved, onPublished, onDiscarded, onBack}: Props) {
  const [draft, setDraft] = useState(initialDraft), [head, setHead] = useState(headVersion);
  const [base, setBase] = useState(() => fields(initialDraft ?? sourceVersion, platformName));
  const [form, setForm] = useState(base);
  const [baseId, setBaseId] = useState(initialDraft ? initialDraft.baseVersionId : headVersion?.id ?? null);
  const [sourceDirty, setSourceDirty] = useState(false), [reset, setReset] = useState(0);
  const [dialog, setDialog] = useState<"pins" | "publish" | "discard" | null>(null);
  const [replacement, setReplacement] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false), [latest, setLatest] = useState<Current | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null), [leaving, setLeaving] = useState(false);
  const [error, setError] = useState("");
  const [checked, setChecked] = useState<DtsPlatformCheck | null>(null);
  const [shown, setShown] = useState(30);
  const editor = useRef<WorkbenchDtsEditorHandle>(null), upload = useRef<HTMLInputElement>(null);
  const sectionId = useId();
  const scope = useMemo(() => ({registry, shared, platformName}), [registry, shared, platformName]);
  const activeScope = useRef<typeof scope | null>(null), pending = useRef(false);
  useLayoutEffect(() => {
    activeScope.current = scope; pending.current = false;
    return () => { activeScope.current = null; };
  }, [scope]);

  const busy = operation !== null, headId = head?.id ?? null;
  const stale = conflict || baseId !== headId;
  const dirty = sourceDirty || form.source !== base.source || form.name !== base.name
    || form.paths !== base.paths || form.defines !== base.defines || form.projectPaths !== base.projectPaths || JSON.stringify(form.pins) !== JSON.stringify(base.pins)
    || Boolean(draft && baseId !== draft.baseVersionId);
  const identity = platformName ?? draft?.name ?? head?.name;
  const pinDraft = useMemo(() => ({
    pins: form.pins, onUpdate: (pins: DtsPlatformVersionInput["pins"]) => { setForm(current => ({...current, pins})); setDialog(null); },
  }), [form.pins]);

  function navigate(action: () => void) {
    flushSync(() => setLeaving(true));
    action();
    if (activeScope.current === scope) setLeaving(false);
  }
  async function back() {
    if (!pending.current && await requestSettingsLeave() && activeScope.current === scope) navigate(onBack);
  }
  async function run<T>(kind: Operation, work: () => Promise<T>, finished: (value: T) => void, fallback: string) {
    if (pending.current || activeScope.current !== scope) return;
    pending.current = true;
    setOperation(kind); setError("");
    try {
      const result = await work();
      if (activeScope.current === scope) finished(result);
    } catch (cause) {
      if (activeScope.current !== scope) return;
      if (cause instanceof WiseEffApiError && ["platform-draft-changed", "platform-base-changed"].includes(String(cause.details.reason))) {
        setConflict(true); setLatest(null); setDialog(null);
      } else setError(presentError(cause, fallback));
    } finally {
      if (activeScope.current === scope) {
        pending.current = false; setOperation(null);
      }
    }
  }
  const updateSource = (source: string) => {
    setForm(current => ({...current, source})); setReset(value => value + 1); setReplacement(null);
  };
  function importFile(file?: File) {
    if (!file) return;
    void run("import", async () => {
      if (file.size > sharedDtsiImportLimits.maxFileBytes) throw new Error("config.dts 源码不能超过 2 MiB。");
      const bytes = await file.arrayBuffer();
      let source: string;
      try { source = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(bytes); }
      catch { throw new Error("请使用 UTF-8 编码的 DTS 源文件。"); }
      if (!dtsPlatformVersionInputSchema.shape.configSource.safeParse(source).success) throw new Error("请导入非空且不含空字符的 config.dts 源码。");
      return source;
    }, source => {
      if ((editor.current?.getSnapshot()?.text ?? form.source) !== base.source) setReplacement(source);
      else updateSource(source);
    }, "无法读取 config.dts 文件，请重新选择。");
  }
  function save() {
    if (stale || (draft && !dirty)) return;
    void run("save", async () => {
      const configSource = editor.current?.getSnapshot()?.text ?? form.source;
      if (!dtsPlatformVersionInputSchema.shape.name.safeParse(form.name).success) throw new Error("请输入 1–160 个字符的平台名称，名称不能包含控制字符。");
      if (!dtsPlatformVersionInputSchema.shape.configSource.safeParse(configSource).success) throw new Error("请填写非空、不含空字符且不超过 2 MiB 的 config.dts 源码。");
      const paths = form.projectPaths.split(/\r?\n/u).map(path => path.trim()).filter(Boolean);
      const parsed = dtsPlatformVersionInputSchema.shape.projectProvidedPaths.safeParse(paths);
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "请核对项目源码的相对路径。");
      return registry.saveDraft({name: form.name, configSource, pins: form.pins, projectProvidedPaths:paths,
        buildInputs: buildInputsFromText(form.paths, form.defines), expectedDraft: draft && token(draft), expectedBaseVersionId: baseId});
    }, saved => {
      const values = fields(saved);
      flushSync(() => {
        setDraft(saved); setBaseId(saved.baseVersionId); setBase(values); setForm(values); setSourceDirty(false); setOperation(null);
      });
      onSaved(saved);
    }, "无法保存平台草稿，请重试。");
  }
  function checkLatest() {
    void run("check", async () => {
      const name = form.name.trim();
      const [currentDraft, history] = await Promise.all([registry.draft(name), registry.history(name, 0, 1)]);
      const version = history.items[0];
      return {draft: currentDraft, head: version ? await registry.get(version.id) : null};
    }, setLatest, "无法读取最新配置，请重试。");
  }
  function loadLatest(current: Current) {
    const values = fields(current.draft ?? current.head, form.name);
    setDraft(current.draft); setHead(current.head);
    setBaseId(current.draft ? current.draft.baseVersionId : current.head?.id ?? null);
    setBase(values); setForm(values); setSourceDirty(false); setReset(value => value + 1); setConflict(false); setLatest(null);
  }
  const canRebase = latest && (draft?.id === latest.draft?.id && draft?.revision === latest.draft?.revision)
    && latest.head && baseId !== latest.head.id && Boolean(identity);
  const saveAllowed = !busy && !stale && (!draft || dirty);
  const reviewAllowed = draft && !dirty && !busy && !stale;
  const currentStatus = stale ? "平台版本或草稿已更新。本地输入已保留，请核对最新内容。"
    : dirty ? "有未保存的更改" : draft ? `草稿修订 ${draft.revision} 已保存` : head ? `基于已发布版本 v${head.version}` : "";

  return <DesignProvider><section className="platform-config-editor" aria-label="平台配置编辑器" aria-busy={busy}>
    <header className="platform-config-editor__header">
      <div className="platform-config-editor__heading">
        <Button {...actionStyle("ghost")} htmlType="button" shape="circle" aria-label="返回平台配置" disabled={busy} onClick={() => void back()}><ArrowLeft size={16} aria-hidden="true" /></Button>
        <h1>{identity ? `编辑 ${identity}` : "新建平台配置"}</h1>
      </div>
      <div className="platform-config-editor__actions">
        {draft && <Button {...actionStyle("ghost")} htmlType="button" disabled={busy} onClick={() => {setError(""); setDialog("discard");}}>丢弃草稿</Button>}
        <Button {...actionStyle(reviewAllowed ? "outline" : "primary")} htmlType="button" disabled={!saveAllowed} onClick={save}>{operation === "save" ? "保存中…" : "保存草稿"}</Button>
        <Button {...actionStyle(reviewAllowed ? "primary" : "outline")} htmlType="button" disabled={!reviewAllowed} onClick={() => {
          if (!draft) return;
          setDialog("publish"); setChecked(null); setShown(30);
          void run("check", () => registry.check({name:draft.name,configSource:draft.configSource,pins:draft.pins,
            buildInputs:draft.buildInputs,projectProvidedPaths:draft.projectProvidedPaths}),setChecked,"平台引用检查失败，请重试。");
        }}>复核并发布</Button>
      </div>
    </header>
    {!identity && <label className="platform-config-editor__name">平台名称<Input data-slot="input" maxLength={160} placeholder="例如 nanchang" value={form.name} disabled={busy}
      onChange={event => {setForm({...form, name: event.target.value}); setConflict(false); setError("");}} /></label>}
    {(currentStatus || error) && <div className="platform-config-editor__feedback">
      {currentStatus && <p role="status">{currentStatus}</p>}
      {stale && <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={busy} onClick={checkLatest}>核对最新内容</Button>}
      {error && !dialog && <p role="alert">{error}</p>}
    </div>}
    <div className="platform-config-editor__columns">
      <section className="platform-config-editor__panel" aria-labelledby={`${sectionId}-source`}>
        <div className="platform-config-editor__panel-heading"><h2 id={`${sectionId}-source`}>config.dts 源码</h2>
          <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={busy} onClick={() => upload.current?.click()}><Upload size={16} aria-hidden="true" />导入文件</Button>
          <FilePicker ref={upload} accept=".dts" aria-label="导入 config.dts 文件" disabled={busy}
            onChange={event => {const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; importFile(file);}} />
        </div>
        <div className="platform-config-editor__source"><WorkbenchDtsEditor ref={editor} sessionKey="platform-config" resetKey={reset} text={form.source}
          baseText={base.source} baselineRevision={draft ? `${draft.id}:${draft.revision}` : "initial"} readOnly={busy}
          ariaLabel="config.dts 源码" onDirtyChange={meta => setSourceDirty(meta.dirty)} onChange={snapshot => {
            setForm(current => current.source === snapshot.text ? current : {...current, source: snapshot.text});
          }} onSave={save} /></div>
      </section>
      <div className="platform-config-editor__settings">
        <section className="platform-config-editor__panel" aria-labelledby={`${sectionId}-packages`}>
          <div className="platform-config-editor__panel-heading"><h2 id={`${sectionId}-packages`}>DTSI 资源包</h2>
            <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={busy} onClick={() => setDialog("pins")}>配置共享包</Button></div>
          {form.pins.length ? <><p>优先级从低到高</p><ol className="platform-config-editor__pins">{form.pins.map(pin =>
            <li key={pin.resourceId}><PinLabel key={pin.versionId} pin={pin} client={shared} /> · {pin.mountPath || "资源原路径"}</li>)}</ol></>
            : <p>尚未选择共享包。</p>}
        </section>
        <section className="platform-config-editor__panel" aria-labelledby={`${sectionId}-inputs`}>
          <h2 id={`${sectionId}-inputs`}>预处理设置</h2>
          <label htmlFor={`${sectionId}-paths`}>包含文件搜索目录<Input.TextArea id={`${sectionId}-paths`} data-slot="textarea" value={form.paths} disabled={busy} rows={2} placeholder="每行一个相对目录"
            onChange={event => setForm({...form, paths: event.target.value})} /></label>
          <label htmlFor={`${sectionId}-defines`}>预处理宏<Input.TextArea id={`${sectionId}-defines`} data-slot="textarea" value={form.defines} disabled={busy} rows={2} placeholder="每行一个 NAME=value"
            onChange={event => setForm({...form, defines: event.target.value})} /></label>
          <label htmlFor={`${sectionId}-project-paths`}>由项目提供的源码<Input.TextArea id={`${sectionId}-project-paths`} data-slot="textarea" value={form.projectPaths} disabled={busy} rows={2} placeholder="每行一个相对路径，例如 pin.dtsi"
            onChange={event => setForm({...form, projectPaths: event.target.value})} /></label>
        </section>
      </div>
    </div>
    {dialog === "pins" && <WorkbenchInitialPinsDialog configName={form.name || "新建平台配置"} platformDraft={pinDraft} sharedClient={shared}
      backgroundSourceDirty={dirty} onDismiss={() => setDialog(null)} onSaved={() => setDialog(null)} />}
    <SettingsLeaveGuard dirty={!leaving && dialog !== "pins" && (dirty || busy)} saving={busy} description="离开后将丢失本页未保存的编辑。已保存的草稿可在平台配置中继续编辑。" />
    <ConfirmDialog open={replacement !== null} title="替换当前 config.dts？" description="导入的文件将覆盖当前未保存的源码。"
      cancelLabel="保留当前源码" confirmLabel="使用导入文件" onCancel={() => setReplacement(null)} onConfirm={() => {if (replacement !== null) updateSource(replacement);}} />
    {draft && <><ConfirmDialog open={dialog === "discard"} title="丢弃平台草稿？" tone="danger" cancelLabel="保留草稿" confirmLabel="确认丢弃"
      description={`将删除 ${draft.name} 的草稿修订 ${draft.revision} 和本页未保存的更改。`} pending={busy} error={error}
      onCancel={() => {setDialog(null); setError("");}} onConfirm={() => void run("discard", () => registry.discardDraft(token(draft)), () => navigate(onDiscarded), "丢弃草稿失败，请重试。")} />
      {dialog === "publish" && <ConfirmDialog open title="发布平台版本？" cancelLabel="返回编辑" confirmLabel="发布版本" pendingLabel="发布中…" pending={busy}
        description={`将 ${draft.name} 的草稿修订 ${draft.revision} 发布为可供项目关联的固定版本。`} confirmDisabled={!checked || !!checked.diagnostics.length} extra={<>
          <PlatformConfigContents value={draft} shared={shared} />
          {operation === "check" && <p role="status">正在从 config.dts 检查引用…</p>}
          {checked && <section aria-label="平台引用检查">
            {checked.diagnostics.length > 0 && <ul role="alert">{checked.diagnostics.map((d,i) =>
              <li key={i}>{d.sourceName}{d.line ? ":" + d.line : ""} · {d.message}</li>)}</ul>}
            {checked.sources.some(row => row.byProject) && <p>基础树包含项目提供的源码，关联项目时会用实际文件重新检查。</p>}
            {checked.sources.length > 0 && <details><summary>查看 {checked.sources.length} 处源码引用</summary>
              <ul>{checked.sources.slice(0,shown).map((row,i) => <li key={i}><code>{row.sourceName}:{row.line}</code> · {row.requestedPath} → {row.byProject ? "由项目提供"
                : row.provider ? `${row.provider.name} · v${row.provider.version} / ${row.provider.sourceName}` : "未找到"}</li>)}</ul>
              {shown < checked.sources.length && <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => setShown(n => n + 30)}>显示更多引用</Button>}
            </details>}
          </section>}
        </>}
        error={error} onCancel={() => {setDialog(null); setError("");}} onConfirm={() => void run("publish", () => registry.publishDraft(token(draft)),
          version => navigate(() => onPublished(version)), "发布失败，请重试。")} />}</>}
    {latest && <ModalDialog open describedBy className="submission-dialog" backdropClassName="param-admin-modal-backdrop" onDismiss={() => setLatest(null)}>
      {({titleId, descriptionId}) => <><h2 id={titleId}>核对最新平台配置</h2>
        <p id={descriptionId}>核对服务器上的源码、共享包和预处理设置后，选择如何继续编辑。</p>
        <div className="platform-config-reconciliation__contents">
          {latest.head && <details open><summary>已发布版本 v{latest.head.version}</summary><PlatformConfigContents value={latest.head} shared={shared} /></details>}
          {latest.draft && <details open><summary>服务器草稿修订 {latest.draft.revision}</summary><PlatformConfigContents value={latest.draft} shared={shared} /></details>}
          {!latest.draft && !latest.head && <p>此平台目前没有已保存的配置。</p>}
        </div>
        <div className="platform-config-editor__actions"><Button {...actionStyle("ghost")} htmlType="button" onClick={() => setLatest(null)}>返回本地编辑</Button>
          <Button {...actionStyle("outline")} htmlType="button" onClick={() => loadLatest(latest)}>放弃本地编辑并载入最新内容</Button>
          {canRebase && <Button {...actionStyle("primary")} htmlType="button" onClick={() => {setHead(latest.head); setBaseId(latest.head!.id); setConflict(false); setLatest(null);}}>
            保留本地编辑，以 v{latest.head!.version} 为基线</Button>}
        </div></>}
    </ModalDialog>}
  </section></DesignProvider>;
}
