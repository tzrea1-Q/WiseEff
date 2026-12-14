import { Button, Checkbox, Input } from "antd";
import { actionStyle } from "@/components/design-system/actionStyle";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { useId, useMemo, useRef, useState } from "react";
import { generateSourceZip } from "@/domain/dts/sourceZip";
import { configSetPackageLimits, configSetPackageManifestName, type ConfigSetImportBody, type ConfigSetImportPreview, type ConfigSetImportResult } from "@wiseeff/dto-schemas";
import { FilePicker } from "@/components/common/FileDropZone";
import { ModalDialog } from "@/components/common/ModalDialog";
import { SelectControl } from "@/components/common/SelectControl";
import { createConfigSetPackageClient } from "@/infrastructure/http/configSetPackageClient";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { presentError } from "@/infrastructure/http/presentError";
import { dtsByteSizeProblem, dtsFileCountProblem } from "@/domain/dts/sourceCapacity";

export function WorkbenchPackageImportDialog({ projectId, onDismiss, onApplied, onRebind, client: supplied }: {
  projectId: string; onDismiss: () => void; onApplied: (result: ConfigSetImportResult) => void | Promise<void>;
  client?: ReturnType<typeof createConfigSetPackageClient>;
  onRebind?: (file: File) => void;
}) {
  const client = useMemo(() => supplied ?? createConfigSetPackageClient(), [supplied]);
  const [archive, setArchive] = useState<ConfigSetImportBody["archive"] | null>(null), [name, setName] = useState("");
  const originalArchive = useRef<File | undefined>(undefined);
  const [rebind, setRebind] = useState(false);
  const [ownership, setOwnership] = useState<ConfigSetImportBody["ownership"]>("reuse"), [reason, setReason] = useState("");
  const [preview, setPreview] = useState<ConfigSetImportPreview | null>(null), [error, setError] = useState("");
  const [sourceFiles,setSourceFiles]=useState<Array<{sourceName:string;format:"dts"|"json"}>|null>(null);
  const [entryFile,setEntryFile]=useState(""),[overlays,setOverlays]=useState<string[]>([]),[includePaths,setIncludePaths]=useState(""),[defines,setDefines]=useState("");
  const [diagnostics, setDiagnostics] = useState<string[]>([]), [pending, setPending] = useState<"file" | "preview" | "apply" | null>(null);
  const nameId = useId(), includePathsId = useId(), definesId = useId(), reasonId = useId();
  const first = useRef<HTMLButtonElement>(null);
  const archiveInput = useRef<HTMLInputElement>(null);
  const directoryInput = useRef<HTMLInputElement>(null);
  const generation = useRef(0), fileGeneration = useRef(0);
  const [fileLabel, setFileLabel] = useState("");
  const mutation = useRef<{ proofToken: string; reason: string; clientMutationId: string } | null>(null);
  function invalidate() { generation.current += 1; setPending(current=>current==="file"?current:null); setPreview(null); setError(""); setDiagnostics([]); setRebind(false); mutation.current = null; }
  function showError(cause: unknown, unknownResult = false) {
    setRebind(cause instanceof WiseEffApiError && cause.details.reason === "platform-package-rebind");
    const message = presentError(cause, unknownResult ? "文件和输入已保留。" : "配置预览失败，文件和输入已保留。");
    setError(unknownResult ? `未能确认导入结果，请重试同一操作。${message}` : message);
    const rows = cause instanceof WiseEffApiError ? cause.details.diagnostics : null;
    setDiagnostics(Array.isArray(rows) ? rows.flatMap(row => row && typeof row === "object" && "message" in row && typeof row.message === "string" ? [row.message] : []) : []);
  }
  async function chooseFiles(files: FileList | null) {
    invalidate(); const selected=++fileGeneration.current; setPending(null);setArchive(null);setSourceFiles(null);setEntryFile("");setOverlays([]);setIncludePaths("");setDefines("");
    if (!files?.length) return;
    const selectedFiles=Array.from(files),zipInput=selectedFiles.length===1&&selectedFiles[0]!.name.toLowerCase().endsWith(".zip");
    const folder = selectedFiles[0]?.webkitRelativePath?.split("/")[0];
    setFileLabel(folder ? `${folder} · ${selectedFiles.length} 个文件` :
      selectedFiles.length === 1 ? selectedFiles[0]!.name : `已选择 ${selectedFiles.length} 个文件`);
    originalArchive.current = zipInput ? selectedFiles[0] : undefined;
    // A selected unpacked export carries an extra directory segment outside its frozen paths.
    const directoryManifest = selectedFiles.find(file => file.name === configSetPackageManifestName
      && file.webkitRelativePath?.split("/").length === 2);
    const exportRoot = directoryManifest?.webkitRelativePath.slice(0, -configSetPackageManifestName.length);
    const relativePath = (file: File) => exportRoot && file.webkitRelativePath?.startsWith(exportRoot)
      ? file.webkitRelativePath.slice(exportRoot.length) : file.webkitRelativePath || file.name;
    if (zipInput && selectedFiles[0]!.size > configSetPackageLimits.maxArchiveBytes) {
      setError(dtsByteSizeProblem("完整配置 ZIP", selectedFiles[0]!.size, configSetPackageLimits.maxArchiveBytes));return;
    }
    if (!zipInput) {
      const manifest = selectedFiles.find(file => relativePath(file) === configSetPackageManifestName);
      const originals = selectedFiles.filter(file => file !== manifest);
      if (originals.length > configSetPackageLimits.maxFiles) {
        setError(dtsFileCountProblem("完整配置包的源码", originals.length, configSetPackageLimits.maxFiles));return;
      }
      if (manifest && manifest.size > configSetPackageLimits.maxManifestBytes) {
        setError(dtsByteSizeProblem("完整配置清单", manifest.size, configSetPackageLimits.maxManifestBytes));return;
      }
      const unsupported = selectedFiles.find(file => !/\.(dts|dtsi|dtso|h|hpp|json)$/u.test(file.name));
      if (unsupported) {setError(`${unsupported.name}：请选择 DTS、DTSI、DTSO、头文件或 JSON 源码。`);return;}
      const oversized = originals.find(file => file.size > configSetPackageLimits.maxFileBytes);
      if (oversized) {setError(dtsByteSizeProblem(oversized.name, oversized.size, configSetPackageLimits.maxFileBytes));return;}
      const totalBytes = originals.reduce((sum, file) => sum + file.size, 0);
      if (totalBytes > configSetPackageLimits.maxTotalBytes) {
        setError(dtsByteSizeProblem("完整配置包的原始源码", totalBytes, configSetPackageLimits.maxTotalBytes));return;
      }
    }
    setPending("file");
    try {
      let bytes:Uint8Array;
      if(zipInput)bytes=new Uint8Array(await selectedFiles[0]!.arrayBuffer());
      else {
        const originals = [];
        for (const file of selectedFiles) originals.push({name:relativePath(file), content:await file.arrayBuffer()});
        bytes = await generateSourceZip(originals, configSetPackageManifestName);
        if (originals.some(member => member.name === configSetPackageManifestName) && selected === fileGeneration.current) {
          originalArchive.current = new File([new Uint8Array(bytes)], "project-sources.zip", {type:"application/zip"});
        }
      }
      if (selected !== fileGeneration.current) return;
      if (bytes.length > configSetPackageLimits.maxArchiveBytes) {
        setError(dtsByteSizeProblem("完整配置 ZIP", bytes.length, configSetPackageLimits.maxArchiveBytes));return;
      }
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      if (selected !== fileGeneration.current) return;
      const sourceName=zipInput?selectedFiles[0]!.name:"project-sources.zip";
      setArchive({ name: sourceName, contentBase64: btoa(binary) });
      setName(current => current || (zipInput?sourceName.replace(/(?:-export)?\.zip$/iu, ""):selectedFiles[0]!.webkitRelativePath.split("/")[0]||"项目配置"));
    } catch (cause) { if (selected === fileGeneration.current) showError(cause); }
    finally { if (selected === fileGeneration.current) setPending(null); }
  }
  async function inspect() {
    if (!archive || !name.trim() || pending) return;
    invalidate(); setPending("preview"); const selected = generation.current;
    try { const result = await client.preview(projectId, body()); if (selected === generation.current) {
      if("kind" in result){setSourceFiles(result.members);setOwnership("private");}else setPreview(result);
    } }
    catch (cause) { if (selected === generation.current) showError(cause); }
    finally { if (selected === generation.current) setPending(null); }
  }
  function body():ConfigSetImportBody {
    const buildDefines:Record<string,string>=Object.create(null);
    for(const line of defines.split("\n").map(value=>value.trim()).filter(Boolean)){const index=line.indexOf("=");if(index<1)throw new Error("构建宏请每行填写 NAME=VALUE。");const key=line.slice(0,index).trim();if(Object.hasOwn(buildDefines,key))throw new Error(`构建宏 ${key} 重复。`);buildDefines[key]=line.slice(index+1).trim();}
    return {name:name.trim(),ownership,archive:archive!,...(sourceFiles?{sourceConfiguration:{entryFile:entryFile||null,overlayOrder:overlays,buildInputs:{includeSearchPaths:includePaths.split("\n").map(value=>value.trim()).filter(Boolean),defines:buildDefines}}}:{})};
  }
  async function apply() {
    if (!archive || !preview || !reason.trim() || pending) return;
    setPending("apply"); setError("");
    mutation.current ??= { proofToken: preview.proofToken, reason: reason.trim(), clientMutationId: crypto.randomUUID() };
    try { await onApplied(await client.apply(projectId, { ...body(), ...mutation.current })); }
    catch (cause) {
      if (cause instanceof WiseEffApiError && ["CONFLICT", "VALIDATION_FAILED", "FORBIDDEN", "NOT_FOUND"].includes(cause.code)) { mutation.current = null; setPreview(null); }
      showError(cause, Boolean(mutation.current));
    } finally { setPending(null); }
  }
  const locked = pending === "apply" || Boolean(mutation.current);
  function selectFiles(input: HTMLInputElement) {
    if (input.files?.length && !locked && !pending) void chooseFiles(input.files);
    input.value = "";
  }
  return <DesignProvider><ModalDialog open onDismiss={pending ? undefined : onDismiss} initialFocusRef={first} describedBy
    className="review-dialog submission-dialog configuration-workbench__package-import" backdropClassName="param-admin-modal-backdrop">
    {({ titleId, descriptionId }) => <>
      <header><h2 id={titleId}>导入完整配置</h2><p id={descriptionId}>导入项目原始文件、目录或 ZIP；也可重现 WiseEff 导出包。项目文件与参数身份将重新生成。</p></header>
      <div className="review-dialog__body" aria-busy={Boolean(pending)}>
        <div className="configuration-workbench__package-pickers">
          <Button {...actionStyle("outline")} htmlType="button" ref={first} disabled={Boolean(pending) || locked}
            onClick={() => archiveInput.current?.click()}>选择配置包</Button>
          <FilePicker ref={archiveInput} aria-label="配置包" multiple accept=".zip,.dts,.dtsi,.dtso,.h,.hpp,.json"
            disabled={Boolean(pending) || locked} onChange={event => selectFiles(event.currentTarget)} />
          <Button {...actionStyle("outline")} htmlType="button" disabled={Boolean(pending) || locked}
            onClick={() => directoryInput.current?.click()}>选择源码目录</Button>
          <FilePicker ref={directoryInput} aria-label="源码目录" multiple directory
            disabled={Boolean(pending) || locked} onChange={event => selectFiles(event.currentTarget)} />
          <span aria-live="polite" className="configuration-workbench__package-path">{fileLabel}</span>
        </div>
        <label htmlFor={nameId}>配置名称<Input id={nameId} value={name} maxLength={120} disabled={locked} onChange={event => { invalidate(); setName(event.target.value); }} /></label>
        {!sourceFiles?<label>源码归属<SelectControl ariaLabel="源码归属" value={ownership} disabled={locked} onValueChange={value => { invalidate(); setOwnership(value); }}
          options={[{value:"reuse",label:"复用精确共享版本"},{value:"private",label:"全部作为项目私有源码"}]} /></label>
        :<section aria-label="原始源码构建选择">
          <label>入口 DTS<SelectControl ariaLabel="入口 DTS" value={entryFile} disabled={locked} onValueChange={value=>{invalidate();setEntryFile(value);setOverlays(current=>current.filter(path=>path!==value));}} options={[{value:"",label:sourceFiles.some(file=>file.format==="dts")?"选择项目入口":"JSON 配置（无需 DTS 入口）"},...sourceFiles.filter(file=>/\.(dts|dtsi)$/u.test(file.sourceName)).map(file=>({value:file.sourceName,label:file.sourceName}))]} /></label>
          {sourceFiles.some(file=>/\.(dts|dtsi|dtso)$/u.test(file.sourceName)&&file.sourceName!==entryFile)?<fieldset disabled={locked}><legend>覆盖文件（可选，按顺序应用）</legend>
            {[...overlays,...sourceFiles.filter(file=>/\.(dts|dtsi|dtso)$/u.test(file.sourceName)&&file.sourceName!==entryFile&&!overlays.includes(file.sourceName)).map(file=>file.sourceName)].map((path,index)=><div className="configuration-workbench__package-overlay" key={path}>
              <Checkbox disabled={locked} aria-label={`覆盖文件 ${path}`} checked={overlays.includes(path)} onChange={event=>{invalidate();setOverlays(current=>event.target.checked?[...current,path]:current.filter(value=>value!==path));}}>{index<overlays.length?`${index+1}. `:null}<span>{path}</span></Checkbox>
              {overlays.length>1&&index<overlays.length?<Button {...actionStyle("ghost")} htmlType="button" aria-label={`上移 ${path}`} disabled={locked || index===0} onClick={()=>{invalidate();setOverlays(current=>{const next=[...current];[next[index-1],next[index]]=[next[index]!,next[index-1]!];return next;});}}>上移</Button>:null}
            </div>)}</fieldset>:null}
          <details>
            <summary>构建设置</summary>
            <label htmlFor={includePathsId}>include 搜索目录（每行一个）
              <Input.TextArea id={includePathsId} value={includePaths} disabled={locked}
                onChange={event => { invalidate(); setIncludePaths(event.target.value); }} />
            </label>
            <label htmlFor={definesId}>构建宏（每行 NAME=VALUE）
              <Input.TextArea id={definesId} value={defines} disabled={locked}
                onChange={event => { invalidate(); setDefines(event.target.value); }} />
            </label>
          </details>
        </section>}
        <p>{ownership === "reuse" ? "只引用当前可用的相同发布版本，后续发布不会自动更新本项目。" : "保留全部原始源码及构建输入，不创建共享资源或共享引用。"}</p>
        {pending ? <p role="status">{pending === "file" ? "正在读取配置包…" : pending === "preview" ? "正在验证原始源码、版本与构建…" : "正在导入配置…"}</p> : null}
        {preview ? <section aria-label="配置导入预览">
          <p className="configuration-workbench__package-path">入口：{preview.entryFile ?? "JSON 配置"} · {preview.nodeCount} 个节点</p>
          {preview.sharedVersions.length ? <ul aria-label="固定共享版本">{preview.sharedVersions.map((row, index) => <li key={index}>{row.name} · 版本 {row.version}<span className="configuration-workbench__package-path"> · 目录：{row.mountPath || "根目录"}</span></li>)}</ul> : null}
          <ul aria-label="配置包文件">{preview.members.map(row => <li key={row.sourceName}><span className="configuration-workbench__package-path">{row.sourceName}</span> · {row.ownership === "shared" ? "共享只读" : "项目私有"}</li>)}</ul>
          {preview.diagnostics.map((row, index) => <p key={index}>{row.message}</p>)}
          <label htmlFor={reasonId}>导入原因<Input id={reasonId} value={reason} maxLength={2000} disabled={locked} onChange={event => setReason(event.target.value)} /></label>
        </section> : null}
        {error ? <p role="alert">{error}</p> : null}
        {rebind && originalArchive.current && onRebind && <Button {...actionStyle("outline")} htmlType="button"
          onClick={() => onRebind(originalArchive.current!)}>在当前配置中恢复项目源码</Button>}
        {diagnostics.length ? <ul aria-label="来源校验诊断">{diagnostics.map((message, index) => <li key={index}>{message}</li>)}</ul> : null}
      </div>
      <footer className="review-dialog__footer"><Button {...actionStyle("outline")} htmlType="button" disabled={Boolean(pending)} onClick={onDismiss}>取消</Button>
        {preview ? <Button {...actionStyle("primary")} htmlType="button" disabled={Boolean(pending) || !reason.trim()} onClick={() => void apply()}>{pending === "apply" ? "正在导入…" : mutation.current ? "重试同一操作" : "确认导入"}</Button>
          : <Button {...actionStyle("primary")} htmlType="button" disabled={Boolean(pending) || !archive || !name.trim()||Boolean(sourceFiles?.some(file=>file.format==="dts")&&!entryFile)} onClick={() => void inspect()}>{pending === "preview" ? "正在验证…" : "预览导入"}</Button>}</footer>
    </>}
  </ModalDialog></DesignProvider>;
}
