import { Button, Input, Pagination } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Download, FilePlus2, FileUp, FolderOpen, PackageOpen, Trash2 } from "lucide-react";
import { configSetPackageLimits } from "@wiseeff/dto-schemas";
import { fileToContentBase64 } from "@/application/project-configuration/candidateVersionFlow";
import { FilePicker } from "@/components/common/FileDropZone";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ModalDialog } from "@/components/common/ModalDialog";
import { SearchField } from "@/components/common/SearchField";
import { SelectControl } from "@/components/common/SelectControl";
import { SettingsLeaveGuard } from "@/components/layout/SettingsFormPage";
import { projectOverlayExtension } from "@/domain/dts/projectSourcePath";
import { createGovernanceIdempotencyKey } from "@/features/parameter-catalog-governance/governanceState";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { presentError } from "@/infrastructure/http/presentError";
import type { createProjectSourceDraftClient, ProjectSourceDraft } from "@/infrastructure/http/projectSourceDraftClient";
import {
  draftInputError, editableSources, mergeProjectSources, readProjectSourceSelection,
  type EditableProjectSource, type ImportedProjectSource,
} from "./projectSourceFiles";
import "./workbench-project-sources.css";
import { ProjectSourcePathsDialog, type DirectorySelection } from "./ProjectSourcePathsDialog";
import { downloadProjectSourceArchive } from "./workbenchShellHelpers";

const pageSize = 30;
type Props = {
  projectId: string; configSetId: string; configName: string; client: ReturnType<typeof createProjectSourceDraftClient>;
  initialArchive?: File; currentPlatformVersionId?: string | null;
  onDismiss: () => void; onReview: (draft: ProjectSourceDraft, suggestedPlatformId?: string) => void;
};

export function WorkbenchProjectSourcesDialog({projectId, configSetId, configName, client, initialArchive, currentPlatformVersionId, onDismiss, onReview}: Props) {
  const [base, setBase] = useState<ProjectSourceDraft | null>(null);
  const [files, setFiles] = useState<EditableProjectSource[]>([]);
  const [requiredText, setRequiredText] = useState("");
  const [selectedKey, setSelectedKey] = useState("");
  const [paths, setPaths] = useState<DirectorySelection | "prefix" | null>(null);
  const [filter, setFilter] = useState(""), [page, setPage] = useState(0);
  const [dirty, setDirty] = useState(false), [stale, setStale] = useState(false);
  const [pending, setPending] = useState<"load" | "read" | "save" | "discard" | "download" | null>("load");
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [suggestedPlatform, setSuggestedPlatform] = useState<string>();
  const [confirmation, setConfirmation] = useState<"close" | "reload" | "discard" | null>(null);
  const [reload, setReload] = useState(0);
  const individual = useRef<HTMLInputElement>(null), directory = useRef<HTMLInputElement>(null), zip = useRef<HTMLInputElement>(null);
  const active = useRef(true), working = useRef(false);
  const openedArchive = useRef<File | null>(null);
  useEffect(() => {active.current = true; return () => {active.current = false;};}, []);

  function adopt(result: ProjectSourceDraft, path?: string) {
    const members = editableSources(result);
    setBase(result); setFiles(members); setRequiredText(result.requiredPrivatePaths.join("\n"));
    setSelectedKey((members.find(file => file.sourceName === path) ?? members.find(file => file.role === "overlay") ?? members[0])?.key ?? "");
    setStale(Boolean(result.stale)); setDirty(false);
  }
  useEffect(() => {
    let current = true;
    void client.get(projectId, configSetId).then(result => {
      if (current) adopt(result);
    }).catch(cause => {if (current) setError(presentError(cause, "无法读取本配置的项目源码。"));})
      .finally(() => {if (current) setPending(null);});
    return () => {current = false;};
  }, [client, projectId, configSetId, reload]);

  const selected = files.find(file => file.key === selectedKey);
  const entry = files.find(file => file.role === "overlay");
  const required = requiredText.split(/\r?\n/u).map(path => path.trim()).filter(Boolean);
  const inputError = draftInputError(files, required);
  const visible = files.filter(file => file.sourceName.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  const pages = Math.max(1, Math.ceil(visible.length / pageSize));
  const currentPage = Math.min(page, pages - 1);
  const locked = Boolean(pending);
  const requestClose = () => {if (dirty) setConfirmation("close"); else onDismiss();};
  function change() {setDirty(true); setNotice(""); setError("");}
  function reloadSources() {
    setPending("load"); setError(""); setNotice(""); setSuggestedPlatform(undefined); setReload(value => value + 1);
  }
  function editSelected(update: Partial<Pick<EditableProjectSource, "sourceName" | "content">>) {
    change(); setFiles(items => items.map(file => file.key === selectedKey ? {...file, ...update} : file));
  }

  function addSources(incoming: ImportedProjectSource[], ignored: number) {
    const merged = mergeProjectSources(files, incoming);
    const firstIndex = merged.members.findIndex(file => file.key === merged.firstKey);
    setFiles(merged.members); setSelectedKey(merged.firstKey);
    setPage(Math.floor(Math.max(0, firstIndex) / pageSize)); setFilter(""); setDirty(true);
    setNotice("已读取 " + incoming.length + " 个源码文件，其中替换 " + merged.replaced + " 个同路径文件。" + (ignored ? " 已忽略 " + ignored + " 项。" : ""));
  }

  async function importFiles(picked: File[], kind: "files" | "directory" | "zip") {
    if (!picked.length || working.current) return;
    working.current = true; setPending("read"); setError(""); setNotice("");
    try {
      let incoming: ImportedProjectSource[], ignored: number;
      let archiveRequired: string[] | undefined, platform: string | undefined;
      if (kind === "zip") {
        const archive = picked[0]!;
        if (archive.size > configSetPackageLimits.maxArchiveBytes) throw new Error("ZIP 为 " + archive.size + " 字节，压缩包上限为 " + configSetPackageLimits.maxArchiveBytes + " 字节。");
        const result = await client.inspectArchive(projectId, configSetId, {name: archive.name, contentBase64: await fileToContentBase64(archive)});
        incoming = result.members; ignored = result.ignored.length;
        archiveRequired = result.requiredPrivatePaths; platform = result.platformVersionId;
      } else {
        const result = await readProjectSourceSelection(picked, kind === "directory");
        if (result.directoryName && result.members.length) {
          if (active.current) setPaths({name:result.directoryName, members:result.members, ignored:result.ignored});
          return;
        }
        incoming = result.members; ignored = result.ignored;
        archiveRequired = result.requiredPrivatePaths; platform = result.platformVersionId;
      }
      if (!active.current) return;
      if (!incoming.length) {setNotice("所选内容中没有可导入的项目源码，已忽略 " + ignored + " 项。"); return;}
      addSources(incoming, ignored);
      if (archiveRequired) setRequiredText([...new Set([...required, ...archiveRequired])].join("\n"));
      if (platform) setSuggestedPlatform(platform);
    } catch (cause) {
      if (active.current) setError(presentError(cause, "读取项目源码失败。"));
    } finally {working.current = false; if (active.current) setPending(null);}
  }
  const importInitialArchive = useEffectEvent((archive: File) => {void importFiles([archive], "zip");});
  useEffect(() => {
    if (base && !base.stale && initialArchive && !pending && openedArchive.current !== initialArchive) {
      openedArchive.current = initialArchive;
      importInitialArchive(initialArchive);
    }
  }, [base, initialArchive, pending]);
  async function save() {
    if (!base || !dirty || stale || inputError || working.current) return;
    working.current = true; setPending("save"); setError(""); setNotice("");
    try {
      const members = files.map(({id, sourceName, content, role}) => ({...(id ? {id} : {}), sourceName, content, role}));
      const result = await client.save(projectId, configSetId, {baseDigest: base.digest, members, requiredPrivatePaths: required});
      if (active.current) {adopt(result, selected?.sourceName); setNotice("项目源码草稿已保存。");}
    } catch (cause) {
      if (active.current) {
        if (cause instanceof WiseEffApiError && cause.code === "CONFLICT") setStale(true);
        setError(presentError(cause, "保存项目源码草稿失败。"));
      }
    } finally {working.current = false; if (active.current) setPending(null);}
  }
  async function download() {
    if (working.current || inputError || !files.length) return;
    working.current = true; setPending("download"); setError("");
    try {
      await downloadProjectSourceArchive({name:configName, members:files, requiredPrivatePaths:required, platformVersionId:suggestedPlatform ?? currentPlatformVersionId ?? undefined});
      if (active.current) setNotice("项目源码 ZIP 已开始下载。");
    } catch (cause) {
      if (active.current) setError(presentError(cause, "生成项目源码 ZIP 失败。"));
    } finally {working.current = false; if (active.current) setPending(null);}
  }
  async function discard() {
    if (!base || working.current) return;
    working.current = true; setPending("discard"); setError("");
    try {
      await client.discard(projectId, configSetId, base.digest);
      if (active.current) reloadSources();
    } catch (cause) {
      if (active.current) {setError(presentError(cause, "丢弃草稿失败，请重新读取项目源码。")); setPending(null);}
    } finally {working.current = false; if (active.current) setConfirmation(null);}
  }
  function fileInput(ref: typeof individual, kind: "files" | "directory" | "zip", label: string) {
    return <FilePicker ref={ref} directory={kind === "directory"} aria-label={label} disabled={locked} multiple={kind !== "zip"}
      accept={kind === "directory" ? undefined : kind === "zip" ? ".zip" : ".dts,.dtso,.dtsi,.h,.hpp"}
      onChange={event => {const picked = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; void importFiles(picked, kind);}} />;
  }
  return <DesignProvider>
    <ModalDialog open describedBy onDismiss={locked ? undefined : requestClose}
      className="workbench-source-save-dialog workbench-source-save-dialog--save workbench-project-sources" backdropClassName="param-admin-modal-backdrop">
      {({titleId, descriptionId}) => <>
        <header className="workbench-source-save-dialog__header">
          <h2 id={titleId}>项目源码</h2><p id={descriptionId}>{configName === "default" ? "默认配置" : configName} · 产品 overlay、项目私有 DTSI 和头文件。缺少依赖时也可先保存草稿。</p>
        </header>
        <div className="workbench-project-sources__body" aria-busy={locked}>
          {pending === "load" && <p role="status">正在读取项目源码…</p>}
          {error && <p role="alert">{error}</p>}
          {!base && !locked && <Button {...actionStyle("outline")} htmlType="button" onClick={reloadSources}>重新读取项目源码</Button>}
          {base && <>
            {stale && <div role="alert">项目文件、草稿或当前修订已变化，请重新核对。
              <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={locked} onClick={() => dirty ? setConfirmation("reload") : reloadSources()}>重新读取</Button></div>}
            <div className="workbench-project-sources__tools" aria-label="导入项目源码">
              <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={locked} onClick={() => directory.current?.click()}><FolderOpen size={16} aria-hidden="true" />选择目录</Button>
              <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={locked} onClick={() => individual.current?.click()}><FileUp size={16} aria-hidden="true" />选择文件</Button>
              <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={locked} onClick={() => zip.current?.click()}><PackageOpen size={16} aria-hidden="true" />导入 ZIP</Button>
              <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={locked} onClick={() => {
                change(); const key = createGovernanceIdempotencyKey(); setSelectedKey(key); setFilter("");
                setFiles(items => [...items, {key, sourceName: "", content: "", role: "include"}]);
                setPage(Math.floor(files.length / pageSize));
              }}><FilePlus2 size={16} aria-hidden="true" />新建文件</Button>
              <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={locked || !files.length} onClick={() => setPaths("prefix")}>批量添加前缀</Button>
              <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={locked || !files.length || Boolean(inputError)} onClick={() => void download()}>
                <Download size={16} aria-hidden="true" />{pending === "download" ? "正在打包…" : "下载项目源码"}
              </Button>
              {fileInput(individual, "files", "选择项目源码文件")}
              {fileInput(directory, "directory", "选择项目源码目录")}
              {fileInput(zip, "zip", "选择项目源码 ZIP")}
            </div>
            {notice && <p role="status">{notice}</p>}
            {pending === "read" && <p role="status">正在读取所选文件…</p>}
            {files.length > 0 ? <div className="workbench-project-sources__workspace">
              <section className="workbench-project-sources__files" aria-label="项目文件清单">
                <h3>项目文件（{files.length}）</h3>
                <SearchField ariaLabel="筛选项目文件" placeholder="搜索相对路径" value={filter} onValueChange={value => {setFilter(value); setPage(0);}} />
                <ul key={currentPage}>{visible.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map(file =>
                  <li key={file.key}><Button {...actionStyle("ghost")} htmlType="button" disabled={locked} aria-current={file.key === selectedKey ? "true" : undefined}
                    onClick={() => setSelectedKey(file.key)}><span>{file.sourceName || "未命名文件"}</span>{file.role === "overlay" && <small>产品入口</small>}</Button></li>)}</ul>
                {!visible.length && <p>未找到匹配的路径。</p>}
                {pages > 1 && <nav aria-label="项目文件分页">
                  <Pagination simple={{readOnly: true}} size="small" current={currentPage + 1} total={visible.length}
                    pageSize={pageSize} showSizeChanger={false} onChange={next => setPage(next - 1)} />
                </nav>}
              </section>
              {selected && <section className="workbench-project-sources__editor" aria-label="所选项目文件">
                <div className="workbench-project-sources__heading"><h3>文件内容</h3>
                  <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={locked} onClick={() => {
                    change(); const updated = files.filter(file => file.key !== selected.key);
                    setFiles(updated); setSelectedKey(updated[0]?.key ?? "");
                  }}><Trash2 size={16} aria-hidden="true" />从草稿移除</Button></div>
                <label>相对路径<Input value={selected.sourceName} disabled={locked} maxLength={240} onChange={event => editSelected({sourceName: event.target.value})} /></label>
                <label htmlFor={`${titleId}-source`}>源码<Input.TextArea id={`${titleId}-source`} value={selected.content} disabled={locked} rows={9} spellCheck={false} onChange={event => editSelected({content: event.target.value})} /></label>
              </section>}
            </div> : <p className="workbench-project-sources__empty">尚无项目源码。可选择包含产品 overlay 和板级文件的目录。</p>}
            <label>产品入口<SelectControl ariaLabel="产品入口" value={entry?.key ?? ""} disabled={locked}
              options={[{value: "", label: "暂不指定"}, ...files.filter(file => projectOverlayExtension.test(file.sourceName) || file.role === "overlay").map(file => ({value: file.key, label: file.sourceName}))]}
              onValueChange={key => {change(); setFiles(items => items.map(file => ({...file, role: file.key === key ? "overlay" : "include"})));}} /></label>
            <details><summary>由本项目提供的必备文件（{required.length}）</summary>
              <label htmlFor={`${titleId}-required`}>必备相对路径（每行一个）<Input.TextArea id={`${titleId}-required`} rows={3} value={requiredText} disabled={locked} onChange={event => {change(); setRequiredText(event.target.value);}} /></label>
              <p>引用这些路径时必须命中本项目的文件。未列出的路径仍可从平台继承。</p>
            </details>
            {suggestedPlatform && <p>配置包记录了平台版本。进入平台预览后可核对并确认关联。</p>}
            {inputError && <p role="alert">{inputError}</p>}
            {base.hasChanges && <p>已保存的项目草稿将在确认配置修订后生效。</p>}
          </>}
        </div>
        <footer className="workbench-source-save-dialog__footer">
          {base?.hasChanges && <Button {...actionStyle("ghost")} htmlType="button" disabled={locked} onClick={() => setConfirmation("discard")}>丢弃已存草稿</Button>}
          <div className="workbench-project-sources__actions">
            <Button {...actionStyle("outline")} htmlType="button" disabled={locked} onClick={requestClose}>关闭</Button>
            <Button {...actionStyle("outline")} htmlType="button" disabled={!dirty || locked || stale || Boolean(inputError)} onClick={() => void save()}>{pending === "save" ? "正在保存…" : "保存草稿"}</Button>
            <Button {...actionStyle("primary")} htmlType="button" disabled={!base || locked || stale || dirty || !entry || Boolean(inputError)} onClick={() => {if (base) onReview(base, suggestedPlatform);}}>前往平台预览</Button>
          </div>
        </footer>
      </>}
    </ModalDialog>
    {paths && <ProjectSourcePathsDialog selection={paths} files={files} required={required}
      onCancel={() => setPaths(null)}
      onImport={(members, ignored) => {addSources(members, ignored); setPaths(null);}}
      onRename={(members, nextRequired, first, count) => {
        change(); setFiles(members); setRequiredText(nextRequired.join("\n")); setSelectedKey(first.key);
        setFilter(""); setPage(Math.floor(members.indexOf(first) / pageSize)); setPaths(null);
        setNotice("已为 " + count + " 个文件添加目录前缀。请核对源码中的 include 路径。");
      }} />}
    <SettingsLeaveGuard dirty={dirty} saving={pending === "save"} description="离开将放弃尚未保存的项目源码修改。" />
    <ConfirmDialog open={confirmation !== null} title={confirmation === "discard" ? "丢弃已保存的项目源码草稿？" : "放弃未保存的修改？"}
      description={confirmation === "discard" ? "将移除此配置的源码草稿。已生效的配置和历史修订保持原样。" : "当前窗口中尚未保存的源码和路径修改将丢失。"}
      confirmLabel={confirmation === "discard" ? "丢弃草稿" : "放弃修改"} cancelLabel="继续编辑" tone="danger" pending={pending === "discard"}
      onCancel={() => setConfirmation(null)} onConfirm={() => {
        if (confirmation === "discard") void discard();
        else if (confirmation === "reload") {setConfirmation(null); reloadSources();}
        else onDismiss();
      }} />
  </DesignProvider>;
}
