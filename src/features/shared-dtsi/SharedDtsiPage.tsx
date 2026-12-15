import { createGovernanceIdempotencyKey as createUuid } from "@/features/parameter-catalog-governance/governanceState";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { flushSync } from "react-dom";
import { ArrowLeft } from "lucide-react";
import type { SharedDtsiDraft, SharedDtsiDraftInput, SharedDtsiPlatformInclude, SharedDtsiResourceSummary, SharedDtsiResourceDetail,
  SharedDtsiVersion, SharedDtsiVersionSummary, SharedDtsiPublicationPreview, SharedDtsiUsages } from "@wiseeff/dto-schemas";
import { AdminListPage } from "@/components/layout/AdminListPage";
import { groupProjects, useProjectPlatforms } from "@/components/common/ProjectTree";
import { DataTable } from "@/components/admin/DataTable";
import { SettingsLeaveGuard } from "@/components/layout/SettingsFormPage";
import { SectionEmpty, SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { SearchField } from "@/components/common/SearchField";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { FilePicker } from "@/components/common/FileDropZone";
import { Button, Checkbox, Input, Tooltip, type InputRef } from "antd";
import { ViewSwitch } from "@/components/ui/view-switch";
import { TabPanel } from "@/components/ui/tab-panel";
import { WorkbenchDtsEditor, type WorkbenchDtsEditorHandle, type WorkbenchDtsEditorSessions } from "@/components/project-configuration-workbench/WorkbenchDtsEditor";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import { WiseEffApiError, type ApiClient } from "@/infrastructure/http/apiClient";
import { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";
import { formatAbsolute } from "@/domain/format/formatDateTime";
import { dtsByteSizeProblem, dtsFileCountProblem } from "@/domain/dts/sourceCapacity";
import { buildTexts, buildInputsFromText } from "@/application/project-configuration/dtsBuildSettings";
import { sharedDtsiDraftInputSchema, sharedDtsiImportLimits, sharedDtsiPlatformIncludeKey } from "@wiseeff/dto-schemas";
import "./shared-dtsi.css";
import { readSharedDtsiDiagnostics, SharedDtsiDiagnostics, type SharedDtsiDiagnostic } from "./SharedDtsiDiagnostics";
import { SharedDtsiDependencies } from "./SharedDtsiDependencies";
import { SharedDtsiPartialSemantics, SharedDtsiPlatformIncludes } from "./SharedDtsiPlatformIncludes";
import { SharedDtsiRecognition } from "./SharedDtsiRecognition";
import { SharedDtsiComparison, SharedDtsiComparisonContent } from "./SharedDtsiComparison";
import { SharedDtsiLifecycle } from "./SharedDtsiLifecycle";
import { SharedDtsiProjectUsages } from "./SharedDtsiProjectUsages";
import { pendingRead } from "./sharedDtsiRead";
import { conflictingMembers, hasDuplicateMemberPaths, hasMemberPath, mergeSourceMembers, sameMembers, selectedMemberPath, sourceMembers, withContent } from "./sharedDtsiMembers";

type Props = { apiClient?: ApiClient; canWrite: boolean; canCreateSubject?:boolean;canProposeSource?:boolean;canReviewSource?:boolean;search: string; organizationId?: string; currentUserId?:string; onNavigate: (path: string) => void };
type Client = ReturnType<typeof createSharedDtsiClient> | null;
function createScope(key: string, client: Client, canWrite: boolean) {
  // A synchronous click guard is separate from the React pending indicator.
  let pending = false;
  return { key, client, canWrite, isPending: () => pending, setPending(value: boolean) { pending = value; } };
}
type Scope = ReturnType<typeof createScope>;
type RevealTarget = { index: number; path?: boolean; line?: number; column?: number };
const empty: SharedDtsiDraftInput = { name: "", sourceName: "common.dtsi", content: "", changeDescription: "",dependencies:[] };
const draftInput = (draft: SharedDtsiDraft): SharedDtsiDraftInput => ({ name: draft.name,
  sourceName: draft.members[0]!.sourceName, content: draft.members[0]!.content, changeDescription: draft.changeDescription,
  ...(draft.buildInputs ? { buildInputs: draft.buildInputs } : {}),
  ...(draft.platformIncludes?.length ? { platformIncludes: draft.platformIncludes } : {}),
  dependencies:draft.dependencies??[],members:draft.members });
const comparableSettings = (input: SharedDtsiDraftInput) => JSON.stringify({
  name: input.name, changeDescription: input.changeDescription, archive: input.archive,
  dependencies: input.dependencies ?? [], platformIncludes: input.platformIncludes ?? [], buildInputs: input.buildInputs
});
const message = (error: unknown) => error instanceof WiseEffApiError ? error.message : "请求失败，请重试。";
const staleDraft = (error: unknown) => error instanceof WiseEffApiError && error.code === "CONFLICT" && !["preprocess-busy", "shared-resource-retired"].includes(String(error.details.reason));
const fixedBuildInputs = (input: SharedDtsiVersion["manifest"]["buildInputs"]) => input.includeSearchPaths.length || Object.keys(input.defines ?? {}).length
  ? <details className="shared-dtsi-build-inputs"><summary>构建设置</summary><dl className="shared-dtsi-metadata">
    {input.includeSearchPaths.length ? <div><dt>头文件搜索目录</dt><dd>{input.includeSearchPaths.join("\n")}</dd></div> : null}
    {Object.keys(input.defines ?? {}).length ? <div><dt>预处理宏</dt><dd>{buildTexts({ includeSearchPaths: [], defines: input.defines ?? {} }).defines}</dd></div> : null}
  </dl></details> : null;

function ExternalBinaryFiles({ files }: { files?: string[] }) {
  if (!files?.length) return null;
  return <details open className="shared-dtsi-binary-files">
    <summary id="shared-dtsi-binary-files-title">外部二进制文件（/incbin/）</summary>
    <ul aria-labelledby="shared-dtsi-binary-files-title">{files.map(file => <li key={file}><code>{file}</code></li>)}</ul>
  </details>;
}

const memberPageSize = 50;
const normalizedPath = (value: string) => value.normalize("NFC").toLowerCase();

function MemberNavigation({ items, active, pending, errors, onSelect, reveal }: {
  items: readonly { sourceName: string }[];
  active: number;
  pending: boolean;
  errors?: readonly string[];
  onSelect: (index: number) => void;
  reveal?: RevealTarget | null;
}) {
  const [query, setQuery] = useState("");
  const [requestedPage, setRequestedPage] = useState<number | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const activeName = items[active]?.sourceName;
  const [cursor, setCursor] = useState({ active, activeName, reveal });
  if (cursor.active !== active || cursor.activeName !== activeName || cursor.reveal !== reveal) {
    setCursor({ active, activeName, reveal });
    if (cursor.reveal !== reveal || !activeName || !normalizedPath(activeName).includes(normalizedPath(query.trim()))) setQuery("");
    setRequestedPage(null);
  }
  const needle = normalizedPath(query.trim());
  const matches = useMemo(() => {
    const indices: number[] = [];
    items.forEach((item, index) => {
      if (!needle || normalizedPath(item.sourceName).includes(needle)) indices.push(index);
    });
    return indices;
  }, [items, needle]);
  const pages = Math.max(1, Math.ceil(matches.length / memberPageSize));
  const currentPage = Math.floor(matches.indexOf(active) / memberPageSize);
  const page = Math.min(pages - 1, requestedPage ?? Math.max(0, currentPage));
  const shown = matches.slice(page * memberPageSize, (page + 1) * memberPageSize);
  const firstError = errors?.findIndex(Boolean) ?? -1;

  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [page, query]);
  useEffect(() => {
    const container = list.current;
    const row = container?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!container || !row) return;
    const bounds = container.getBoundingClientRect();
    const target = row.getBoundingClientRect();
    if (target.top < bounds.top) container.scrollTop += target.top - bounds.top;
    else if (target.bottom > bounds.bottom) container.scrollTop += target.bottom - bounds.bottom;
  }, [active, page, query, reveal]);

  if (!items.length) return null;
  return <nav aria-label="资源文件" className="shared-dtsi-members">
    {items.length > memberPageSize && <>
      <SearchField ariaLabel="搜索资源文件路径" placeholder="搜索文件路径" value={query} onValueChange={value => {
        setQuery(value);
        setRequestedPage(value ? 0 : null);
      }} />
      {firstError !== -1 && !shown.includes(firstError) && <Button {...actionStyle("link", "sm")} htmlType="button"
        disabled={pending} onClick={() => { setQuery(""); setRequestedPage(null); onSelect(firstError); }}>定位路径错误</Button>}
      {pages > 1 && <div className="shared-dtsi-member-pager">
        <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={!page} onClick={() => setRequestedPage(page - 1)}>上一页</Button>
        <span aria-live="polite">{page + 1} / {pages}</span>
        <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={page + 1 >= pages} onClick={() => setRequestedPage(page + 1)}>下一页</Button>
      </div>}
      {!matches.length && <p role="status">未找到匹配的资源文件。</p>}
    </>}
    <ul ref={list}>{shown.map(index => {
      const error = index !== active && errors?.[index];
      return <li key={index}>
        <Button {...actionStyle("outline")} htmlType="button" aria-current={index === active ? "true" : undefined}
          aria-describedby={error ? `shared-member-error-${index}` : undefined}
          disabled={pending} onClick={() => onSelect(index)}>{items[index]!.sourceName || "未命名文件"}</Button>
        {error && <span className="shared-dtsi-member-error" id={`shared-member-error-${index}`}>{error}</span>}
      </li>;
    })}</ul>
  </nav>;
}

function SharedDtsiTitle({name,draft=false}:{name:string;draft?:boolean}) {
  const ref=useRef<HTMLSpanElement>(null),[truncated,setTruncated]=useState(false);
  useEffect(()=>{
    const element=ref.current;if(!element)return;
    const update=()=>setTruncated(element.scrollWidth>element.clientWidth);
    if(typeof ResizeObserver==="undefined") {const frame=requestAnimationFrame(update);window.addEventListener("resize",update);return()=>{cancelAnimationFrame(frame);window.removeEventListener("resize",update);};}
    const observer=new ResizeObserver(update);observer.observe(element);return()=>observer.disconnect();
  },[name]);
  return <h1><Tooltip title={truncated ? name : null} placement="bottomLeft" trigger={["focus", "hover"]}
    classNames={{ root: "shared-dtsi-title-tooltip" }} mouseEnterDelay={0.2}>
    <span ref={ref} className="shared-dtsi-title" tabIndex={truncated?0:undefined /* eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- A truncated title must expose its tooltip to keyboard users. */}>{name}</span>
  </Tooltip>{draft?<span className="shared-dtsi-draft-label">草稿</span>:null}</h1>;
}

export function SharedDtsiPage({ apiClient, canWrite, canCreateSubject=false,canProposeSource=false,canReviewSource=false,search, organizationId, currentUserId, onNavigate }: Props) {
  const client = useMemo(() => apiClient ? createSharedDtsiClient(apiClient) : null, [apiClient]);
  const selected = new URLSearchParams(search).get("resource") ?? "";
  const projectUsageView = new URLSearchParams(search).get("view") === "projects";
  const selectedVersion = new URLSearchParams(search).get("version") ?? "";
  const selectedMember = new URLSearchParams(search).get("member");
  const requestedLine = new URLSearchParams(search).get("line") ?? "";
  const requestedColumn = new URLSearchParams(search).get("column") ?? "";
  const requestedSpan = useMemo(() => /^[1-9]\d*$/.test(requestedLine) && /^[1-9]\d*$/.test(requestedColumn)
    ? {startLine:Number(requestedLine),endLine:Number(requestedLine),startColumn:Number(requestedColumn)} : null, [requestedLine, requestedColumn]);
  const projectContext = new URLSearchParams(search).get("projectContext") ?? "";
  const projectReturnPath = /^\/parameter-admin\/projects\/[^/?#]+\/configuration\?/.test(projectContext) ? projectContext : null;
  const requestedTab = new URLSearchParams(search).get("tab");
  const tab = requestedTab === "versions" || requestedTab === "recognition" || requestedTab === "usages" ? requestedTab : "source";
  const contextKey = JSON.stringify([organizationId, currentUserId, search]);
  const scopeKey = JSON.stringify([contextKey, canWrite]);
  const scope = useMemo(() => createScope(contextKey, client, canWrite), [contextKey, client, canWrite]);
  const active = useRef<Scope | null>(null);
  // Only a committed view can accept replies. Abandoned concurrent renders
  // must not invalidate the previous view or leak a draft to a different user.
  useLayoutEffect(() => {
    active.current = scope;
    return () => { active.current = null; };
  }, [scope]);
  const isCurrent = useCallback((operation: Scope) => active.current === operation, []);
  const [rows, setRows] = useState<SharedDtsiResourceSummary[]>([]);
  const [total, setTotal] = useState(0);
  const listParams=new URLSearchParams(search),query=listParams.get("resourceQuery")??"",requestedPage=Number(listParams.get("resourcePage")??"1");
  const includeRetired = listParams.get("includeRetired") === "1";
  const page=Number.isSafeInteger(requestedPage)&&requestedPage>0&&requestedPage<=5001?requestedPage:1;
  const updateList=(changes:Record<string,string>)=>{const params=new URLSearchParams(search);for(const [key,value] of Object.entries(changes)){if(value)params.set(key,value);else params.delete(key);}onNavigate(`/parameter-admin/sources${params.size?`?${params}`:""}`);};
  const loadListPage = useEffectEvent((result: {items: SharedDtsiResourceSummary[]; total: number}) => {
    const lastPage = Math.max(1, Math.ceil(result.total / 20));
    if (page > lastPage) updateList({resourcePage:lastPage === 1 ? "" : String(lastPage)});
    else { setRows(result.items); setTotal(result.total); }
  });
  const [draft, setDraft] = useState<SharedDtsiDraft | null>(null);
  const [detail, setDetail] = useState<SharedDtsiResourceDetail | null>(null);
  const [published, setPublished] = useState<SharedDtsiVersion | null>(null);
  const [versions, setVersions] = useState<SharedDtsiVersionSummary[]>([]);
  const [versionsTotal, setVersionsTotal] = useState(0);
  const [historyPage, setHistoryPage] = useState(1);
  const [chosenVersions,setChosenVersions]=useState<SharedDtsiVersionSummary[]>([]);
  const [comparing,setComparing]=useState(false);
  const platforms = useProjectPlatforms();
  const [usages,setUsages]=useState<SharedDtsiUsages|null>(null),[usagePage,setUsagePage]=useState(1);
  const resourceKey = JSON.stringify([selected, organizationId, currentUserId, canWrite]);
  const [paging, setPaging] = useState({ resourceKey, client });
  if (paging.resourceKey !== resourceKey || paging.client !== client) {
    setPaging({ resourceKey, client });
    setHistoryPage(1);
    setUsagePage(1);
    setChosenVersions([]);
    setComparing(false);
  }
  const [preview, setPreview] = useState<{ scope: Scope; data: SharedDtsiPublicationPreview; key: string } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [descriptionMissing, setDescriptionMissing] = useState(false);
  const [uncertainCreate, setUncertainCreate] = useState(false);
  const [form, setForm] = useState(empty);
  const [buildText, setBuildText] = useState(buildTexts(undefined));
  const [memberIndex,setMemberIndex]=useState(0);
  const [sourceReady,setSourceReady]=useState(selected !== "new");
  const [editorVersion,setEditorVersion]=useState(0);
  const [importing,setImporting]=useState(false);
  const [ignoredFiles,setIgnoredFiles]=useState<string[]>([]);
  const [replacement,setReplacement]=useState<{members: NonNullable<SharedDtsiDraftInput["members"]>;name:string;ignored:string[];edit:number}|null>(null);
  const [addition,setAddition]=useState<NonNullable<typeof replacement>|null>(null);
  const [removeOpen,setRemoveOpen]=useState(false);
  const [newFileOpen,setNewFileOpen]=useState(false),[newFilePath,setNewFilePath]=useState("");
  const [revealTarget, setRevealTarget] = useState<RevealTarget | null>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const needsRead = Boolean(client && selected !== "new" && (selected || !projectUsageView));
  const [loading, setLoading] = useState(needsRead);
  const [pending, setPending] = useState(false);
  const [operation, setOperation] = useState<"saving" | "checking" | "publishing" | null>(null);
  const [creating, setCreating] = useState<{ client: Client; key: string } | null>(null);
  const creationRef=useRef<typeof creating>(null);
  const [error, setError] = useState("");
  const [previewFailure, setPreviewFailure] = useState<WiseEffApiError | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [postSaveChanged,setPostSaveChanged]=useState(false);
  const [leaving, setLeaving] = useState(false);
  const [discard, setDiscard] = useState<{scope: Scope; resource: SharedDtsiResourceDetail; revision: number; draftId?: string; error?: string; stale?: boolean} | null>(null);
  const [reloadOpen, setReloadOpen] = useState(false);
  const [reload, setReload] = useState(0);
  const editor = useRef<WorkbenchDtsEditorHandle>(null);
  const [editorSessions] = useState<WorkbenchDtsEditorSessions>(() => new Map());
  const [memberKeys, setMemberKeys] = useState(() => [createUuid()]);
  const committedKeys = useRef(memberKeys);
  useLayoutEffect(() => { committedKeys.current = memberKeys; }, [memberKeys]);
  const resume=useRef<{resourceId:string;draftId:string;revision:number;savedDraft:SharedDtsiDraft;members:{id:string;content:string;key:string}[];activeId:string;client:typeof client;organizationId:typeof organizationId;currentUserId:typeof currentUserId;canWrite:boolean;preparing:boolean;preview?:boolean}|null>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const descriptionInput = useRef<ComponentRef<typeof Input.TextArea>>(null);
  const restorePreviewFocus = useRef(false);
  const upload = useRef<HTMLInputElement>(null);
  const directoryUpload = useRef<HTMLInputElement>(null);
  const additionalUpload = useRef<HTMLInputElement>(null);
  const additionalDirectory = useRef<HTMLInputElement>(null);
  const sourcePath = useRef<InputRef>(null);
  const edits = useRef(0);
  const importSequence = useRef(0);
  const nameTouched = useRef(false);
  const editorEpoch = useRef(0);
  const base = useMemo(() => draft ? draftInput(draft) : empty, [draft]);
  const members = useMemo(() => sourceMembers(form), [form]);
  const pathErrors = useMemo(() => {
    const names = members.map(member => member.sourceName.normalize("NFC"));
    const counts = new Map<string, number>();
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    return members.map(({ sourceName }, index) => {
      const parsed = sharedDtsiDraftInputSchema.shape.sourceName.safeParse(sourceName);
      if (!parsed.success) return parsed.error.issues[0]?.message ?? "文件路径无效。";
      return (counts.get(names[index]!) ?? 0) > 1 ? "文件路径已存在。" : "";
    });
  }, [members]);
  const invalidMembers = pathErrors.some(Boolean);
  const missingSource=members.length>0 && !members.some(member=>/\.dtsi?$/u.test(member.sourceName));
  const atMemberLimit=members.length>=sharedDtsiImportLimits.maxFiles;
  const newFileError=!sharedDtsiDraftInputSchema.shape.sourceName.safeParse(newFilePath).success?"请输入有效的资源内源码路径。":hasMemberPath(members,newFilePath)?"文件路径已存在。":"";
  const localDirty = Boolean(selected) && !published && tab === "source" && (editorDirty
    || !sameMembers(members, sourceMembers(base)) || comparableSettings(form) !== comparableSettings(base)
    || JSON.stringify(buildText) !== JSON.stringify(buildTexts(base.buildInputs)));
  const dirty = canWrite && localDirty;
  const creatingHere = creating?.client === client && creating.key === contextKey;
  // Reset paging and transient state before rendering the next resource, so
  // a previous page cannot issue a speculative request in the new context.
  const [load, setLoad] = useState({ scope, historyPage, usagePage, reload, preserve: false });
  if (load.scope !== scope || historyPage !== load.historyPage || usagePage !== load.usagePage || reload !== load.reload) {
    const preserve = !loading && load.scope.client === client && load.scope.key === contextKey && load.scope.canWrite !== canWrite;
    setLoad({ scope, historyPage, usagePage, reload, preserve });
    setPreview(null); setPending(false); setOperation(null); setImporting(false);
    if (!preserve) {
      setCreating(null); setPreparing(false); setDescriptionMissing(false); setUncertainCreate(false);
      setError(""); setPreviewFailure(null); setConflict(false); setPostSaveChanged(false);
      setEditorDirty(false); setDraft(null); setPublished(null); setDetail(null); setLeaving(false);
      setMemberIndex(0); setSourceReady(selected !== "new"); setIgnoredFiles([]); setReplacement(null);
      setAddition(null); setRemoveOpen(false); setNewFileOpen(false); setRevealTarget(null);
      setForm(empty); setBuildText(buildTexts(undefined)); setLoading(needsRead);
      setRows([]); setTotal(0); setUsages(null); setVersions([]); setVersionsTotal(0);
    }
  }
  const busyLoading = loading;
  const activeLoad = useRef(load);
  useLayoutEffect(() => { activeLoad.current = load; }, [load]);
  const reads = useMemo(() => {
    const api = load.scope.client;
    if (!api) return null;
    return {
      detail: pendingRead(() => api.detail(selected)),
      list: pendingRead(() => api.list({ q: query, offset: (page - 1) * 20, limit: 20, state: includeRetired ? undefined : "active" }))
    };
  }, [load, selected, query, page, includeRetired]);
  useEffect(()=>{
    if(busyLoading||!currentUserId)return;
    const key=`wiseeff.shared-reference-focus:${currentUserId}:${organizationId??""}`;
    let resource:string|null;try{resource=sessionStorage.getItem(key);}catch{return;}
    if(!resource)return;
    const frame=requestAnimationFrame(()=>{
      const element=Array.from(document.querySelectorAll<HTMLButtonElement>("[data-reference-resource]"))
        .find(button=>button.dataset.referenceResource===resource);
      if(element){try{sessionStorage.removeItem(key);}catch{/* Focus restoration is optional. */}element.focus();}
    });
    return()=>cancelAnimationFrame(frame);
  },[busyLoading,currentUserId,organizationId,rows,published]);
  const currentPreview = preview?.scope === scope ? preview : null;
  useEffect(() => {
    if (!currentPreview && restorePreviewFocus.current) {
      restorePreviewFocus.current = false;
      previewButton.current?.focus();
    }
  }, [currentPreview]);
  useEffect(()=>{if(preparing)descriptionInput.current?.focus();},[preparing]);
  const sessionKey = memberKeys[memberIndex] ?? "shared-dtsi-empty";
  const path = useCallback((resourceId: string, options?: { version?: string; tab?: string; occurrence?: SharedDtsiPlatformInclude }) => {
    const params = new URLSearchParams(search);
    if (resourceId !== selected || options?.version!==undefined && options.version!==selectedVersion) { params.delete("member");params.delete("line");params.delete("column"); }
    if (resourceId !== selected) { params.delete("version"); params.delete("tab");params.delete("projectContext"); }
    if (resourceId) params.set("resource", resourceId); else params.delete("resource");
    if (options?.version !== undefined) { if (options.version) params.set("version", options.version); else params.delete("version"); }
    if (options?.tab !== undefined) { if (options.tab === "source") params.delete("tab"); else params.set("tab", options.tab); }
    if (options?.occurrence) {
      params.set("member", options.occurrence.memberId);
      params.set("line", String(options.occurrence.line));
      params.set("column", String(options.occurrence.column));
    }
    return `/parameter-admin/sources${params.size ? `?${params}` : ""}`;
  }, [search, selected,selectedVersion]);
  const leave = (resourceId: string, options?: { version?: string; tab?: string }) => { flushSync(() => setLeaving(true)); onNavigate(path(resourceId, options)); };
  const navigate = async (resourceId: string, options?: { version?: string; tab?: string }) => { if (!scope.isPending() && !creatingHere && await requestSettingsLeave() && isCurrent(scope)) leave(resourceId, options); };
  const referenceToProject = async (resourceId:string,versionId:string) => {
    if(scope.isPending() || creatingHere || !await requestSettingsLeave() || !isCurrent(scope))return;
    const params=new URLSearchParams(search);
    params.set("referenceReturn",`/parameter-admin/sources${search}`);
    params.set("view","projects");params.set("referenceResource",resourceId);params.set("referenceVersion",versionId);
    for(const key of ["resource","version","tab","member","line","column","projectContext","referenceTargetProject","referenceTargetConfig"])params.delete(key);
    onNavigate(`/parameter-admin/sources?${params}`);
  };

  const flushPermissionChange = useEffectEvent(() => {
    const snapshot = editor.current?.flush();
    if (snapshot?.sessionKey === sessionKey) setForm(current => withContent(current, memberIndex, snapshot.text));
  });
  useEffect(() => {
    let cancelled = false;
    let carryLoaded = false;
    if (load.preserve) {
      if (resume.current) resume.current.preview = false;
      flushPermissionChange();
      return;
    }
    creationRef.current = null;
    const carry=resume.current?.resourceId===selected && resume.current.client===client && resume.current.organizationId===organizationId && resume.current.currentUserId===currentUserId && tab==="source" && (!selectedVersion || selectedVersion==="draft")?resume.current:null;
    if (!carry) {
      resume.current = null;
      editorSessions.clear();
    }
    nameTouched.current = false;
    if (!client || !needsRead || !reads) return;
    const current = () => !cancelled && activeLoad.current === load && isCurrent(scope);
    void (selected ? reads.detail().then(async metadata => {
      if (!current()) return;
      setDetail(metadata);
      if (tab === "versions") {
        const result = await client.versions(selected,(historyPage-1)*20);
        if (current()) {setVersions(result.items);setVersionsTotal(result.total);}
      } else if(tab === "usages") {
        const result=await client.usages(selected,(usagePage-1)*20);
        if(current())setUsages(result);
      } else if (metadata.draftRevision && (selectedVersion === "draft" || !metadata.currentVersion)) {
        const result = await client.get(selected);
        if (current()) {
          const index=carry?Math.max(0,result.members.findIndex(member=>member.id===carry.activeId)):0;
          const prior = new Map(carry?.members.map(member => [member.id, member]));
          const keys = result.members.map(member => {
            const old = prior.get(member.id);
            return old?.content === member.content ? old.key : createUuid();
          });
          setMemberKeys(keys);
          if (carry) {
            setPreparing(carry.preparing);
            const retained = new Set(keys);
            for (const old of carry.members) if (!retained.has(old.key)) editorSessions.delete(old.key);
            if(carry.draftId!==result.id || carry.revision!==result.revision || metadata.draftRevision!==result.revision){setSaved(null);setPostSaveChanged(true);}
          }
          setDraft(result);setForm({...draftInput(result),sourceName:result.members[index]!.sourceName,content:result.members[index]!.content});setMemberIndex(index);setBuildText(buildTexts(result.buildInputs));
          if(carry?.preview && metadata.state==="retired")setError("资源已停用，请恢复后重新检查。");
          if(carry?.preview && canWrite && carry.canWrite===canWrite && metadata.state!=="retired" && carry.resourceId===result.resourceId && carry.draftId===result.id && carry.revision===result.revision && metadata.draftRevision===result.revision){
            scope.setPending(true);setPending(true);setOperation("checking");
            try {
              const checked=await client.preview(result.resourceId,result.revision);
              if(current()){
                if(checked.resourceId!==result.resourceId || checked.draftRevision!==result.revision)throw new Error("检查结果已失效，请重新检查。");
                setPreview({scope,data:checked,key:createUuid()});
              }
            } catch(cause){if(current()){setError(message(cause));setPreviewFailure(cause instanceof WiseEffApiError?cause:null);setConflict(staleDraft(cause));}}
            finally{scope.setPending(false);if(current()){setPending(false);setOperation(null);}}
          }
        }
      } else if (metadata.currentVersion) {
        const result = await client.version(selected, selectedVersion && selectedVersion !== "draft" ? selectedVersion : metadata.currentVersion.id);
        if (current()) {
          setMemberIndex(Math.max(0, result.members.findIndex(member => member.id === selectedMember)));
          setPublished(result);
        }
      } else throw new Error("资源没有可读取的源码。");
      carryLoaded=true;
    }) : reads.list().then(result => {
      if (current()) loadListPage(result);
    })).catch(cause => { if (current()) {setError(message(cause));if(carry){
      resume.current={...carry,preview:false};const index=Math.max(0,carry.savedDraft.members.findIndex(member=>member.id===carry.activeId));
      setPreparing(carry.preparing);
      const prior = new Map(carry.members.map(member => [member.id, member.key]));
      setMemberKeys(carry.savedDraft.members.map(member => prior.get(member.id)!));
      setDraft(carry.savedDraft);setForm({...draftInput(carry.savedDraft),sourceName:carry.savedDraft.members[index]!.sourceName,content:carry.savedDraft.members[index]!.content});setMemberIndex(index);setBuildText(buildTexts(carry.savedDraft.buildInputs));setConflict(true);
    }} })
      .finally(() => { if (current()) {if(carryLoaded && resume.current===carry)resume.current=null; setLoading(false); } });
    return () => { cancelled = true; };
  }, [load, client, selected, selectedVersion, selectedMember, tab, reads, historyPage, usagePage,
    scope, isCurrent, needsRead, canWrite, currentUserId, organizationId, editorSessions]);

  const persist = async (operation: Scope) => {
    if (!client) throw new Error("API 不可用。");
    const input = { ...withContent(form,memberIndex,editor.current?.flush()?.text ?? form.content), buildInputs: buildInputsFromText(buildText.paths, buildText.defines) };
    const submitted = sourceMembers(input), keys = memberKeys, activeKey = keys[memberIndex];
    const byId = new Map<string, string>(), byPath = new Map<string, string>();
    submitted.forEach((member, index) => {
      if (member.id) byId.set(member.id, keys[index]!);
      else byPath.set(member.sourceName, keys[index]!);
    });
    const findKey = (member: SharedDtsiDraft["members"][number]) => byId.get(member.id) ?? byPath.get(member.sourceName);
    setForm(input);
    let result:SharedDtsiDraft,creation:typeof creating=null;
    if(draft)result=await client.save(draft.resourceId, { ...input, expectedRevision: draft.revision });
    else {
      creation={client,key:contextKey};creationRef.current=creation;setCreating(creation);
      try{result=await client.create(input);}catch(error){
        if(creationRef.current===creation){
          creationRef.current=null;
          if(active.current){setCreating(null);if(active.current.client===client && active.current.key===contextKey){
            setUncertainCreate(!(error instanceof WiseEffApiError && error.status!==undefined && error.status>=400 && error.status<500 && ["VALIDATION_FAILED","FORBIDDEN","UNAUTHENTICATED","CONFLICT"].includes(error.code)));
            if(!isCurrent(operation)){setError(message(error));setPreviewFailure(error instanceof WiseEffApiError?error:null);}}}
        }
        throw error;
      }
    }
    if (isCurrent(operation)) {
      const nextKeys=result.members.map(member=>findKey(member)??createUuid());
      const index=Math.max(0,nextKeys.indexOf(activeKey!));setMemberKeys(nextKeys);
      if(selected==="new")resume.current={resourceId:result.resourceId,draftId:result.id,revision:result.revision,savedDraft:result,members:result.members.map((member,at)=>({id:member.id,content:member.content,key:nextKeys[at]!})),activeId:result.members[index]!.id,client,organizationId,currentUserId,canWrite,preparing};
      setDraft(result);setForm({...draftInput(result),sourceName:result.members[index]!.sourceName,content:result.members[index]!.content});setBuildText(buildTexts(result.buildInputs));setMemberIndex(index);setEditorDirty(false);setSaved(result.resourceId);
    } else if(creation && creationRef.current===creation && selected==="new" && active.current && active.current.client===client && active.current.key===contextKey){
      const ids = new Map(result.members.map(member => [findKey(member), member.id]));
      const latest = committedKeys.current;
      setDraft(result);
      setForm(current => ({ ...current, members: sourceMembers(current).map((member, index) => {
        const id = ids.get(latest[index]);
        return id ? { ...member, id } : member;
      }) }));
      setPostSaveChanged(true);
    }
    if(creation && creationRef.current===creation){creationRef.current=null;if(active.current)setCreating(null);}
    return result;
  };
  const save = async () => {
    if (!client || scope.isPending() || creatingHere || uncertainCreate || busyLoading || !canWrite || !dirty || conflict || published || !members.length || invalidMembers || missingSource || (!draft && selected!=="new")) return;
    importSequence.current+=1;setImporting(false);scope.setPending(true); setPending(true);setOperation("saving"); setError(""); setPreviewFailure(null); setSaved(null);setPostSaveChanged(false); setPreview(null);
    try {
      const result = await persist(scope);
      if (isCurrent(scope) && selected === "new") leave(result.resourceId);
    } catch (cause) {
      if (isCurrent(scope)) { setError(message(cause)); setPreviewFailure(cause instanceof WiseEffApiError ? cause : null); setConflict(staleDraft(cause)); }
    } finally { scope.setPending(false); if (isCurrent(scope)){setPending(false);setOperation(null);} }
  };
  const preparePublication = async () => {
    if (!client || (!draft && selected!=="new") || scope.isPending() || creatingHere || uncertainCreate || busyLoading || !canWrite || conflict || !form.changeDescription.trim() || !members.length || invalidMembers || missingSource) return;
    importSequence.current+=1;setImporting(false);scope.setPending(true); setPending(true);setOperation(dirty || !draft?"saving":"checking"); setError(""); setPreviewFailure(null); setPreview(null);
    try {
      const current = dirty || !draft ? await persist(scope) : draft;
      if (!isCurrent(scope)) return;
      if(selected==="new") {
        if(!resume.current){
          const keys = new Map(members.map((member, index) => [member.id, memberKeys[index]]));
          const active=members[memberIndex]?.id;
          resume.current={resourceId:current.resourceId,draftId:current.id,revision:current.revision,savedDraft:current,
            members:current.members.map(member=>({id:member.id,content:member.content,key:keys.get(member.id)??createUuid()})),
            activeId:active??current.members[0]!.id,client,organizationId,currentUserId,canWrite,preparing};
        }
        resume.current.preview=true;leave(current.resourceId);return;
      }
      setOperation("checking");
      const result = await client.preview(current.resourceId, current.revision);
      if (isCurrent(scope)) {if(result.resourceId!==current.resourceId || result.draftRevision!==current.revision)throw new Error("检查结果已失效，请重新检查。");setPreview({ scope, data: result, key: createUuid() });}
    } catch (cause) {
      if (isCurrent(scope)) { setError(message(cause)); setPreviewFailure(cause instanceof WiseEffApiError ? cause : null);
        setConflict(staleDraft(cause)); }
    } finally { scope.setPending(false); if (isCurrent(scope)){setPending(false);setOperation(null);} }
  };
  const publish = async () => {
    if (!client || !currentPreview || !canWrite || scope.isPending() || busyLoading) return;
    scope.setPending(true); setPending(true);setOperation("publishing"); setError("");
    try {
      const result = await client.publish(selected, currentPreview.data.id, currentPreview.key);
      if (isCurrent(scope)) { setPreview(null); leave(selected, { version: result.id, tab: "source" }); }
    } catch (cause) {
      if (isCurrent(scope)) {
        setError(message(cause));
        if (cause instanceof WiseEffApiError && cause.code === "CONFLICT") { setPreview(null); setConflict(staleDraft(cause)); }
      }
    } finally { scope.setPending(false); if (isCurrent(scope)){setPending(false);setOperation(null);} }
  };
  const createVersionDraft = async () => {
    if (!client || !detail?.currentVersion || !canWrite || scope.isPending() || busyLoading) return;
    scope.setPending(true); setPending(true); setError("");
    try {
      await client.newVersionDraft(selected, detail.currentVersion.id);
      if (isCurrent(scope)) {setReload(value=>value+1);leave(selected, { version: "draft", tab: "source" });}
    } catch (cause) { if (isCurrent(scope)) setError(message(cause)); }
    finally { scope.setPending(false); if (isCurrent(scope)) setPending(false); }
  };
  const applyImport = (choice:NonNullable<typeof replacement>) => {
    if (!isCurrent(scope) || choice.edit !== edits.current || scope.isPending()) return;
    setEditorVersion(++editorEpoch.current); edits.current += 1;setMemberKeys(choice.members.map(()=>createUuid()));
    setForm(current => {
      const idsByPath = new Map(current.members?.map(member => [member.sourceName.normalize("NFC"), member.id]));
      return {...current,name:nameTouched.current||draft||sourceReady&&current.name?current.name:choice.name,
        sourceName:choice.members[0]!.sourceName,content:choice.members[0]!.content,archive:undefined,
        members:choice.members.map(member => {
          const id = idsByPath.get(member.sourceName.normalize("NFC"));
          return id ? {...member, id} : member;
        })};
    });
    setMemberIndex(0);setSourceReady(true);setIgnoredFiles(choice.ignored);setReplacement(null);
    setEditorDirty(true);setSaved(null);setError("");setReloadEditor(value=>value+1);
  };
  const applyAddition = (choice:NonNullable<typeof addition>) => {
    if (!isCurrent(scope) || choice.edit !== edits.current || scope.isPending()) return;
    const current=withContent(form,memberIndex,editor.current?.flush()?.text??form.content);
    const previous=sourceMembers(current);
    const merged=mergeSourceMembers(previous,choice.members);
    const checked=sharedDtsiDraftInputSchema.safeParse({name:"导入预览",sourceName:merged[memberIndex]?.sourceName??merged[0]?.sourceName,content:merged[memberIndex]?.content??merged[0]?.content,members:merged});
    const mergedBytes = merged.reduce((size,member)=>size+new TextEncoder().encode(member.content).length,0);
    if(!checked.success || mergedBytes>sharedDtsiImportLimits.maxTotalBytes){
      setError(checked.success ? dtsByteSizeProblem("共享 DTSI 包的原始源码", mergedBytes, sharedDtsiImportLimits.maxTotalBytes) : checked.error.issues[0]!.message);
      setAddition(null);return;
    }
    const activeChanged=previous[memberIndex]?.content!==merged[memberIndex]?.content;
    setMemberKeys(merged.map((member,index)=>index>=previous.length||member.content!==previous[index]?.content?createUuid():memberKeys[index]!));
    if(activeChanged)setEditorVersion(++editorEpoch.current);
    edits.current+=1;setForm({...current,sourceName:merged[memberIndex]!.sourceName,content:merged[memberIndex]!.content,members:merged});setEditorDirty(true);setSaved(null);setIgnoredFiles(choice.ignored);setAddition(null);setError("");
  };
  const importFiles = async (selectedFiles?: FileList | null, directory=false, adding=false) => {
    const files=Array.from(selectedFiles??[]);
    if (!files.length || scope.isPending() || published || busyLoading || !canWrite) return;
    setPreviewFailure(null);
    const request = ++importSequence.current, edit = edits.current;
    setImporting(true);setError("");
    try {
      const file=files[0]!;
      const directoryName = directory ? file.webkitRelativePath?.split("/")[0] ?? "" : undefined;
      const isArchive=!directory && files.length===1 && file.name.endsWith(".zip");
      if (files.length > sharedDtsiImportLimits.maxScannedFiles) {
        setError(dtsFileCountProblem("所选文件（含非源码文件）", files.length, sharedDtsiImportLimits.maxScannedFiles));return;
      }
      let members:NonNullable<SharedDtsiDraftInput["members"]>,ignored:string[]=[];
      if(isArchive) {
        if (file.size > sharedDtsiImportLimits.maxArchiveBytes) {
          setError(dtsByteSizeProblem("共享 DTSI 包的 ZIP", file.size, sharedDtsiImportLimits.maxArchiveBytes));return;
        }
        const bytes=new Uint8Array(await file.arrayBuffer());let binary="";
        for(let start=0;start<bytes.length;start+=8192)binary+=String.fromCharCode(...bytes.subarray(start,start+8192));
        const result=await client!.inspectArchive({name:file.name,contentBase64:btoa(binary)});
        members=result.members;ignored=result.ignored;
      } else {
        if(files.some(value=>/\.zip$/iu.test(value.name))) throw new WiseEffApiError("VALIDATION_FAILED","请单独选择 ZIP 归档。",{},"");
        const entries = files.map(file => {
          const sourceName = selectedMemberPath(file, directoryName);
          if (sourceName === null) throw new WiseEffApiError("VALIDATION_FAILED", `${file.webkitRelativePath || file.name}：文件路径无效，请重新选择。`, {}, "");
          const supported = /\.(dts|dtsi|h|hpp)$/u.test(sourceName);
          const checked = sharedDtsiDraftInputSchema.shape.sourceName.safeParse(supported ? sourceName : `${sourceName}.dtsi`);
          if (!checked.success) throw new WiseEffApiError("VALIDATION_FAILED", `${sourceName}：${checked.error.issues[0]?.message}`, {}, "");
          return { file, sourceName, supported };
        });
        if(new Set(entries.map(entry => entry.sourceName.normalize("NFC"))).size !== entries.length)
          throw new WiseEffApiError("VALIDATION_FAILED","选择的文件包含重复路径，请调整后重试。",{},"");
        const sources = entries.filter(entry => entry.supported);
        ignored = entries.filter(entry => !entry.supported).map(entry => entry.sourceName);
        if(!sources.length) throw new WiseEffApiError("VALIDATION_FAILED","未找到支持的源码文件，请选择 .dts、.dtsi、.h 或 .hpp 文件。",{},"");
        if (sources.length > sharedDtsiImportLimits.maxFiles) {
          setError(dtsFileCountProblem("共享 DTSI 包的源码", sources.length, sharedDtsiImportLimits.maxFiles));return;
        }
        const oversized = sources.find(entry => entry.file.size > sharedDtsiImportLimits.maxFileBytes);
        if (oversized) {
          setError(dtsByteSizeProblem(oversized.sourceName, oversized.file.size, sharedDtsiImportLimits.maxFileBytes));return;
        }
        const bytes = sources.reduce((total, entry) => total + entry.file.size, 0);
        if (bytes > sharedDtsiImportLimits.maxTotalBytes) {
          setError(dtsByteSizeProblem("共享 DTSI 包的原始源码", bytes, sharedDtsiImportLimits.maxTotalBytes));return;
        }
        members=await Promise.all(sources.map(async ({file, sourceName})=>{
          try {return {sourceName,content:new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer())};}
          catch {throw new WiseEffApiError("VALIDATION_FAILED",`${sourceName}：源码必须采用 UTF-8 编码。`,{},"");}
        }));
      }
      const parsed=sharedDtsiDraftInputSchema.safeParse({name:"导入预览",members});
      if(!parsed.success) {
        const issue=parsed.error.issues[0]!;const index=issue.path[1];
        throw new WiseEffApiError("VALIDATION_FAILED",`${typeof index==="number"?members[index]?.sourceName+"：":""}${issue.message}`,{},"");
      }
      if(hasDuplicateMemberPaths(members))
        throw new WiseEffApiError("VALIDATION_FAILED","选择的文件包含重复路径，请调整后重试。",{},"");
      if(!adding && !members.some(member=>/\.dtsi?$/u.test(member.sourceName)))
        throw new WiseEffApiError("VALIDATION_FAILED","资源至少需要一个 .dts 或 .dtsi 源码文件。",{},"");
      if (!isCurrent(scope) || request !== importSequence.current || edit !== edits.current || scope.isPending()) return;
      const name=directoryName || file.name.replace(/\.(dts|dtsi|h|hpp|zip)$/u,"");
      const choice={members,name,ignored,edit};
      if(adding) {
        if(conflictingMembers(sourceMembers(form),members).length) setAddition(choice);
        else applyAddition(choice);
        return;
      }
      if(sourceReady && (draft || editorDirty || form.members?.length || form.content)) setReplacement(choice); else applyImport(choice);
    } catch (cause) { if (isCurrent(scope) && request === importSequence.current && edit === edits.current && !scope.isPending()) setError(cause instanceof WiseEffApiError?cause.message:"无法读取文件，请重试。"); }
    finally {if(isCurrent(scope)&&request===importSequence.current)setImporting(false);}
  };
  const [reloadEditor, setReloadEditor] = useState(0);
  const selectMember=(index:number)=>{
    if(scope.isPending())return;
    const current=withContent(form,memberIndex,editor.current?.flush()?.text??form.content),member=sourceMembers(current)[index]!;
    edits.current+=1;setForm({...current,sourceName:member.sourceName,content:member.content});setMemberIndex(index);setEditorDirty(false);
  };
  const removeMember=()=>{
    const current=withContent(form,memberIndex,editor.current?.flush()?.text??form.content);
    const members=sourceMembers(current).filter((_,index)=>index!==memberIndex);
    setMemberKeys(memberKeys.filter((_,index)=>index!==memberIndex));
    const next=Math.min(memberIndex,Math.max(0,members.length-1));
    setEditorVersion(++editorEpoch.current);edits.current+=1;
    setForm({...current,sourceName:members[next]?.sourceName??"",content:members[next]?.content??"",members});
    setMemberIndex(next);setEditorDirty(true);setSaved(null);setRemoveOpen(false);
  };
  const createMember=()=>{
    if(newFileError || scope.isPending() || atMemberLimit)return;
    const current=withContent(form,memberIndex,editor.current?.flush()?.text??form.content);
    const previous=sourceMembers(current);setMemberKeys([...memberKeys,createUuid()]);
    edits.current+=1;setForm({...current,sourceName:newFilePath,content:"",members:[...previous,{sourceName:newFilePath,content:""}]});
    setMemberIndex(previous.length);setEditorDirty(true);setSaved(null);setNewFileOpen(false);
  };
  useEffect(() => {
    if (!revealTarget) return;
    if (revealTarget.path) sourcePath.current?.focus();
    else {
      if (revealTarget.line) editor.current?.revealLine(revealTarget.line, revealTarget.column, {moveCursor:true});
      editor.current?.focus();
    }
  }, [revealTarget]);
  const failure = previewFailure?.message === error ? previewFailure : null;
  const updatePlatformInclude = (include: SharedDtsiPlatformInclude, add: boolean) => {
    if (!canWrite || scope.isPending() || conflict || !draft) return;
    const current = withContent(form, memberIndex, editor.current?.flush()?.text ?? form.content);
    if (add) {
      const member = sourceMembers(current).find(member => member.id === include.memberId);
      const checked = draft.members.find(member => member.id === include.memberId);
      if (!member || member.sourceName !== include.sourceName || member.content !== checked?.content) {
        setError("该引用所在的源码已修改，请重新检查后再声明。");
        return;
      }
    }
    const key = sharedDtsiPlatformIncludeKey(include);
    const remaining = (current.platformIncludes ?? []).filter(value => sharedDtsiPlatformIncludeKey(value) !== key);
    const platformIncludes = add ? [...remaining, include] : remaining;
    edits.current += 1;
    setForm({...current, platformIncludes});
    setSaved(null);
    setPreview(null);
  };
  const sourceDiagnostics = useMemo(() => readSharedDtsiDiagnostics(failure?.details.diagnostics), [failure]);
  const diagnostics: SharedDtsiDiagnostic[] = [...sourceDiagnostics];
  const fields = new Map<string, string[]>();
  const issues = Array.isArray(failure?.details.issues) ? failure.details.issues : [];
  const inlineFields = ["name", "sourceName", "defines", "includeSearchPaths", ...(preparing ? ["changeDescription"] : [])];
  for (const issue of issues) {
    if (!issue || !Array.isArray(issue.path) || typeof issue.message !== "string") continue;
    const [root, index, property] = issue.path;
    const member = root === "members" && typeof index === "number" ? members[index] : undefined;
    const memberPath = Boolean(member && property === "sourceName");
    const field = root === "buildInputs" ? index : memberPath && index === memberIndex ? "sourceName" : root;
    if (inlineFields.includes(field)) {
      const messages = fields.get(field) ?? [];
      messages.push(issue.message);
      fields.set(field, messages);
    } else diagnostics.push({ message: issue.message, sourceName: member?.sourceName, memberPath });
  }
  if (!issues.length && typeof failure?.details.field === "string" && inlineFields.includes(failure.details.field)) {
    fields.set(failure.details.field, [failure.message]);
  }
  const fieldError = (field: string) => fields.get(field)?.join("；");
  const importControls=<>
    <FilePicker ref={upload} accept=".dts,.dtsi,.h,.hpp,.zip" multiple onChange={event=>{void importFiles(event.target.files);event.target.value="";}} />
    <FilePicker ref={directoryUpload} multiple directory onChange={event=>{void importFiles(event.target.files,true);event.target.value="";}} />
    <FilePicker ref={additionalUpload} aria-label="添加源码文件" accept=".dts,.dtsi,.h,.hpp,.zip" multiple onChange={event=>{void importFiles(event.target.files,false,true);event.target.value="";}} />
    <FilePicker ref={additionalDirectory} aria-label="添加源码目录" multiple directory onChange={event=>{void importFiles(event.target.files,true,true);event.target.value="";}} />
    {sourceReady?<Button {...actionStyle("outline")} htmlType="button" disabled={pending} onClick={()=>additionalUpload.current?.click()}>添加文件</Button>:null}
    {sourceReady?<Button {...actionStyle("outline")} htmlType="button" disabled={pending} onClick={()=>additionalDirectory.current?.click()}>添加目录</Button>:null}
    <Button {...actionStyle(sourceReady ? "outline" : "primary")} htmlType="button" disabled={pending} onClick={()=>upload.current?.click()}>{sourceReady?"替换源码":"选择文件"}</Button>
    <Button {...actionStyle("outline")} htmlType="button" disabled={pending} onClick={()=>directoryUpload.current?.click()}>{sourceReady?"替换为目录":"选择目录"}</Button>
  </>;

  if (!client) return <section className="shared-dtsi-page"><h1>共享 DTSI</h1><p role="status">共享 DTSI 需要 API 模式和有效登录。</p></section>;
  const discardTarget = discard?.scope === scope && canWrite ? discard : null;
  const discardDialog = discardTarget && <ConfirmDialog open
    title={discardTarget.resource.currentVersion ? "丢弃共享 DTSI 草稿？" : "删除资源包？"}
    description={discardTarget.resource.currentVersion ? "仅丢弃尚未发布的修改，已发布版本和历史会保留。" : `将永久删除未发布的资源包「${discardTarget.resource.name}」及其全部源码草稿。此操作无法撤销。`}
    confirmLabel={discardTarget.resource.currentVersion ? "丢弃草稿" : "删除资源包"}
    tone="danger" pending={pending} confirmDisabled={discardTarget.stale || conflict} error={discardTarget.error}
    onCancel={() => {
      if (scope.isPending()) return;
      setDiscard(null);
      if (!selected && discardTarget.stale) setReload(value => value + 1);
    }}
    onConfirm={async () => {
      if (scope.isPending() || !isCurrent(scope)) return;
      const {resource, revision} = discardTarget;
      scope.setPending(true);
      setPending(true);
      try {
        await client.discard(resource.resourceId, revision, {unpublishedOnly:resource.currentVersion ? undefined : true, expectedDraftId:discardTarget.draftId});
        if (!isCurrent(scope)) return;
        setDiscard(null);
        if (selected) {
          setEditorDirty(false);
          if (resource.currentVersion) leave(selected, {version:resource.currentVersion.id,tab:"source"});
          else leave("");
        } else setReload(value => value + 1);
      } catch (cause) {
        if (!isCurrent(scope)) return;
        const stale = cause instanceof WiseEffApiError && (cause.code === "CONFLICT" || cause.code === "NOT_FOUND");
        setDiscard({...discardTarget, error:message(cause), stale});
        if (selected && stale) { setConflict(true); setError(message(cause)); }
      } finally {
        scope.setPending(false);
        if (isCurrent(scope)) setPending(false);
      }
    }} />;
  const listHeader = <div className="shared-dtsi-list-heading"><h1>共享 DTSI</h1><ViewSwitch variant="toggle-outline" ariaLabel="共享 DTSI 视图" value={projectUsageView?"projects":"resources"}
    onValueChange={value=>{const params=new URLSearchParams(search);if(value==="projects")params.set("view","projects");else for(const key of ["view","referenceResource","referenceVersion","referenceReturn","referenceTargetProject","referenceTargetConfig"])params.delete(key);onNavigate(`/parameter-admin/sources${params.size?`?${params}`:""}`);}}
    items={[{value:"resources",label:"资源包"},{value:"projects",label:"项目使用"}]} /></div>;
  if (!selected && projectUsageView && apiClient) return <SharedDtsiProjectUsages apiClient={apiClient} organizationId={organizationId} currentUserId={currentUserId} canWrite={canWrite} search={search} onNavigate={onNavigate} header={listHeader} />;
  if (!selected) return <DesignProvider><div className="shared-dtsi-page"><AdminListPage label="共享 DTSI" headerContent={listHeader}
    headerActions={canWrite ? <Button {...actionStyle("primary")} htmlType="button" onClick={() => void navigate("new")}>导入资源</Button> : null}
    filterBar={<><SearchField className="shared-dtsi-list-search" ariaLabel="搜索共享 DTSI" maxLength={160} value={query} onValueChange={value => updateList({resourceQuery:value,resourcePage:""})} placeholder="搜索名称、路径或已验证 compatible 标识" />
      <Checkbox checked={includeRetired} onChange={event => updateList({includeRetired:event.target.checked ? "1" : "",resourcePage:""})}>包含已停用资源</Checkbox></>}
    emptyState={{ title: query ? "没有匹配的资源" : includeRetired ? "尚无共享 DTSI" : "暂无可用资源包", message: includeRetired ? (query ? "请调整搜索条件。" : "导入公共源码后，可在这里保存草稿并发布共享版本。") : "可勾选「包含已停用资源」查看已停用的资源包。" }}
    tableState={busyLoading ? <SectionSkeleton label="正在加载共享 DTSI" /> : error ? <SectionError message={error} onRetry={() => setReload(value => value + 1)} /> : undefined}
    table={{ rows, rowKey: row => row.resourceId, pageSize: 20, page: 1, fluid: true,
      columns: [
        { key: "name", header: "资源名称", render: row => <Button {...actionStyle("link")} htmlType="button" onClick={() => void navigate(row.resourceId)}>{row.name}</Button> },
        { key: "sourceName", header: "资源文件", render: row => row.memberCountScope===null && row.memberCount===0 ? "暂无文件"
          : row.memberCountScope && row.memberCount ? <span className="shared-dtsi-list-file" title={row.memberCount===1?row.sourceName:undefined}>{row.memberCountScope==="published"?"已发布":"草稿"} · {row.memberCount===1?row.sourceName:`${row.memberCount} 个文件`}</span>
          : "文件信息不可用" },
        { key: "state", header: "最新发布版本", render: row => `${row.state==="retired"?"已停用 · ":""}${row.currentVersion ? `v${row.currentVersion.version}${row.draftRevision ? " · 有草稿" : ""}` : "草稿"}` },
        { key: "updatedAt", header: "最后修改", render: row => formatAbsolute(row.updatedAt) },
        { key: "action", header: "操作", render: row => {
          if (!canWrite) return null;
          if (!row.currentVersion && row.draftRevision !== null) {
            const revision = row.draftRevision;
            return <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => setDiscard({scope, resource:row, revision})}>删除资源包</Button>;
          }
          const version = row.currentVersion;
          return version && <div className="shared-dtsi-actions">
            {row.state !== "retired" && <Button {...actionStyle("outline", "sm")} htmlType="button" data-reference-resource={row.resourceId} onClick={() => void referenceToProject(row.resourceId, version.id)}>引用到项目</Button>}
            <SharedDtsiLifecycle key={scopeKey} inList client={client} resource={row} canWrite={canWrite} pending={pending}
              onPending={value => { scope.setPending(value); if (isCurrent(scope)) setPending(value); }}
              onChanged={() => { if (isCurrent(scope)) setReload(value => value + 1); }} />
          </div>;
        } }
      ] }} />
    {discardDialog}
    {!loading && total > 20 ? <nav className="shared-dtsi-pagination" aria-label="共享 DTSI 分页"><Button {...actionStyle("outline")} htmlType="button" disabled={page === 1} onClick={() => updateList({resourcePage:page===2?"":String(page-1)})}>上一页</Button>
      <span>{page} / {Math.ceil(total / 20)}</span><Button {...actionStyle("outline")} htmlType="button" disabled={page * 20 >= total} onClick={() => updateList({resourcePage:String(page+1)})}>下一页</Button></nav> : null}
  </div></DesignProvider>;

  const lifecycleControls=client&&detail?<SharedDtsiLifecycle key={scopeKey} client={client} resource={detail} canWrite={canWrite} pending={pending}
    onPending={value=>{scope.setPending(value);if(isCurrent(scope))setPending(value);}} onChanged={value=>{if(isCurrent(scope))setDetail(value);}}
    onDiscard={draft?()=>setDiscard({scope, resource:detail, revision:draft.revision, draftId:draft.id}):undefined} discardDisabled={conflict} />:null;
  if (busyLoading) return <section className="shared-dtsi-page"><SectionSkeleton label={operation==="checking"?"正在检查源码与依赖":"正在加载共享 DTSI"} /></section>;

  if (selected === "new" && !sourceReady) return <DesignProvider><section className="shared-dtsi-page shared-dtsi-page--editor" aria-label="导入共享 DTSI">
    <header className="shared-dtsi-header shared-dtsi-header--resource"><div className="shared-dtsi-heading"><Button {...actionStyle("outline", "sm")} htmlType="button" aria-label="返回资源列表" title="返回资源列表" onClick={()=>void navigate("")}><ArrowLeft size={16} aria-hidden="true" />返回</Button><h1>导入共享 DTSI</h1></div></header>
    <p className="shared-dtsi-hint">导入可供项目复用的源码，发布后可在项目配置中引用。</p>
    <div className="shared-dtsi-actions">{importControls}<Button {...actionStyle("outline")} htmlType="button" onClick={()=>setSourceReady(true)}>新建源码</Button></div>
    <p className="shared-dtsi-hint">支持 .dts、.dtsi、.h、.hpp 和 ZIP。单包最多 {sharedDtsiImportLimits.maxFiles} 个源码文件，单文件 2 MiB，源码合计 16 MiB，ZIP 最大 8 MiB。</p>
    {importing?<div role="status">正在检查文件… <Button {...actionStyle("ghost")} htmlType="button" onClick={()=>{importSequence.current++;setImporting(false);}}>取消</Button></div>:null}
    {error?<p className="shared-dtsi-error" role="alert">{error}</p>:null}
  </section></DesignProvider>;

  if (currentPreview) return <DesignProvider><section className="shared-dtsi-page shared-dtsi-page--editor" aria-label="共享 DTSI 发布预览" aria-busy={pending}>
    <header className="shared-dtsi-header shared-dtsi-preview-header"><div className="shared-dtsi-preview-heading"><Button {...actionStyle("outline", "sm")} htmlType="button" disabled={pending} onClick={() => { restorePreviewFocus.current = true; setPreview(null); }}><ArrowLeft size={16} aria-hidden="true" />返回编辑</Button>
      <h1>发布预览</h1></div><Button {...actionStyle("primary")} htmlType="button" disabled={pending} onClick={() => void publish()}>{pending ? "正在发布…" : "发布版本"}</Button></header>
    {error ? <p role="alert" className="shared-dtsi-error">{error}</p> : null}
    <section className="shared-dtsi-preview-overview" aria-labelledby="shared-dtsi-preview-summary">
      <h2 id="shared-dtsi-preview-summary">发布摘要</h2>
      <div className="shared-dtsi-preview-summary">
        <dl className="shared-dtsi-preview-facts"><dt>资源名称</dt><dd>{currentPreview.data.name}</dd>
          <dt>版本说明</dt><dd>{currentPreview.data.changeDescription}</dd>
          {currentPreview.data.manifest.externalReferences.length ? <><dt>项目需提供的引用</dt><dd>{currentPreview.data.manifest.externalReferences.join("、")}</dd></> : null}</dl>
        <dl className="shared-dtsi-preview-facts"><dt>检查范围</dt><dd>{currentPreview.data.manifest.partialSemantics
          ? "已检查可独立解析的源码。其余入口须在平台补齐依赖后检查。"
          : "已检查源码及共享资源依赖；未验证项目编译、设备树 Schema 或硬件。"}</dd>
          <dt>发布影响</dt><dd>本组织有查看权限的用户可读取完整源码；发布不会自动更新项目配置。</dd></dl>
      </div>
      <ExternalBinaryFiles files={currentPreview.data.manifest.externalBinaryReferences} />
      <SharedDtsiPlatformIncludes includes={currentPreview.data.manifest.platformIncludes} />
      <SharedDtsiPartialSemantics entries={currentPreview.data.manifest.partialSemantics?.skippedEntries} />
  </section>
    {fixedBuildInputs(currentPreview.data.manifest.buildInputs)}
    {currentPreview.data.manifest.dependencyClosure?.length?<details><summary>完整固定依赖（{currentPreview.data.manifest.dependencyClosure.length}）</summary>
      <ul>{currentPreview.data.manifest.dependencyClosure.map(pin=><li key={pin.resourceId}>{pin.name} · 版本 {pin.version} · {pin.mountPath||"资源根目录"} <a
        href={path(pin.resourceId,{version:pin.versionId,tab:"source"})} target="_blank" rel="noreferrer">查看源码</a></li>)}</ul></details>:null}
    <SharedDtsiComparisonContent key={currentPreview.data.id} result={currentPreview.data.comparison} resourceId={selected}
      beforeLabel={currentPreview.data.comparison.before?`v${currentPreview.data.comparison.before.version}`:"首次发布"} afterLabel="待发布版本" initialPublication={!currentPreview.data.comparison.before} currentExternalReferences={currentPreview.data.manifest.externalReferences} />
  </section></DesignProvider>;

  if (published || tab === "versions" || tab === "usages") return <DesignProvider><section className="shared-dtsi-page shared-dtsi-page--editor shared-dtsi-page--resource" aria-label="共享 DTSI 版本" aria-busy={pending}>
    <header className="shared-dtsi-header shared-dtsi-header--resource"><div className="shared-dtsi-heading"><Button {...actionStyle("outline", "sm")} htmlType="button" aria-label="返回资源列表" title="返回资源列表" onClick={() => void navigate("")} disabled={pending || creatingHere}><ArrowLeft size={16} aria-hidden="true" />返回</Button>
      <SharedDtsiTitle name={published?.name ?? detail?.name ?? "共享 DTSI"} />
      {projectReturnPath ? <a href={projectReturnPath} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); onNavigate(projectReturnPath); } }}>返回项目节点</a> : null}</div>
      {lifecycleControls}{canWrite && detail?.state!=="retired" && published ? <Button {...actionStyle("outline")} htmlType="button" data-reference-resource={selected} disabled={pending} onClick={()=>void referenceToProject(selected,published.id)}>引用到项目</Button>:null}{canWrite && detail?.state!=="retired" && detail?.currentVersion ? <Button {...actionStyle("primary")} htmlType="button" disabled={pending} onClick={() => detail.draftRevision ? void navigate(selected,{version:"draft",tab:"source"})
        : published && published.id!==detail.currentVersion!.id ? void navigate(selected,{version:detail.currentVersion!.id,tab:"source"}) : void createVersionDraft()}>
        {detail.draftRevision ? "继续编辑草稿" : published && published.id!==detail.currentVersion.id ? "查看最新版本" : "创建新版本"}</Button> : null}</header>
    <div className="shared-dtsi-resource-body">
    {error ? <SectionError message={error} onRetry={() => setReload(value => value + 1)} /> : null}
    <ViewSwitch variant="tabs" ariaLabel="共享资源详情" value={tab} onValueChange={value => void navigate(selected,{tab:value})}
      items={[{value:"source",label:"源码",id:"shared-source-tab",panelId:"shared-source-panel"},
        {value:"recognition",label:"来源识别",id:"shared-recognition-tab",panelId:"shared-recognition-panel"},
        {value:"versions",label:"版本",id:"shared-versions-tab",panelId:"shared-versions-panel"},
        {value:"usages",label:"使用情况",id:"shared-usages-tab",panelId:"shared-usages-panel"}]} />
    <TabPanel id="shared-recognition-panel" aria-labelledby="shared-recognition-tab" hidden={tab!=="recognition"}>
      {tab==="recognition" && published ? <SharedDtsiRecognition client={client} resourceId={selected} versionId={published.id}
        canWrite={canWrite} canCreateSubject={canCreateSubject} canProposeSource={canProposeSource} canReviewSource={canReviewSource} returnPath={path(selected,{version:published.id,tab:"recognition"})} organizationId={organizationId} onNavigate={onNavigate} /> : null}
    </TabPanel>
    <TabPanel id="shared-source-panel" aria-labelledby="shared-source-tab" hidden={tab!=="source"} className="shared-dtsi-published-panel">
      {tab==="source" && published ? <><p role="status">v{published.version} · {published.id===detail?.currentVersion?.id?"已发布":"历史版本"}，只读</p>
        <dl className="shared-dtsi-metadata"><div><dt>文件路径</dt><dd>{published.members[memberIndex]?.sourceName}</dd></div>
          <div><dt>发布时间</dt><dd>{formatAbsolute(published.createdAt)}</dd></div>
          <div><dt>发布者</dt><dd>{published.createdByName??published.createdByUserId}</dd></div>
          <div><dt>变更说明</dt><dd>{published.changeDescription}</dd></div></dl>
        <ExternalBinaryFiles files={published.manifest.externalBinaryReferences} />
        <SharedDtsiPlatformIncludes includes={published.manifest.platformIncludes}
          sourceHref={occurrence => path(selected, {version: published.id, tab: "source", occurrence})} />
        <SharedDtsiPartialSemantics entries={published.manifest.partialSemantics?.skippedEntries} />
        {fixedBuildInputs(published.manifest.buildInputs)}
        {published.manifest.dependencyClosure?.length?<details><summary>完整固定依赖（{published.manifest.dependencyClosure.length}）</summary>
          <ul>{published.manifest.dependencyClosure.map(pin=><li key={pin.resourceId}>{pin.name} · 版本 {pin.version} · {pin.mountPath||"资源根目录"} <a
            href={path(pin.resourceId,{version:pin.versionId,tab:"source"})} target="_blank" rel="noreferrer">查看源码</a></li>)}</ul></details>:null}
        <div className="shared-dtsi-workspace"><MemberNavigation key={published.id} items={published.members}
          active={memberIndex} pending={pending} onSelect={setMemberIndex} />
          <div className="shared-dtsi-source"><WorkbenchDtsEditor sessionKey={`shared-dtsi-version/${published.id}/${memberIndex}`} text={published.members[memberIndex]?.content ?? ""}
          readOnly focusLine={published.members[memberIndex]?.id === selectedMember && /^[1-9]\d*$/.test(requestedLine) ? Number(requestedLine) : null}
          focusSpan={published.members[memberIndex]?.id === selectedMember ? requestedSpan : null}
          ariaLabel="已发布 DTSI 源码" /></div></div></> : null}
    </TabPanel>
    <TabPanel id="shared-versions-panel" aria-labelledby="shared-versions-tab" hidden={tab!=="versions"}>
      {tab==="versions" && !error ? <><div className="shared-dtsi-version-actions">
        {chosenVersions.length?<p>{chosenVersions.map(version=>`v${version.version}`).join(" → ")}</p>:null}
        {versionsTotal>1?<><Button {...actionStyle("outline")} htmlType="button" aria-describedby={chosenVersions.length!==2?"shared-comparison-hint":undefined} disabled={chosenVersions.length!==2} onClick={()=>setComparing(value=>!value)}>{comparing?"返回版本记录":"比较所选版本"}</Button>
          {chosenVersions.length!==2?<p id="shared-comparison-hint">选择两个已发布版本进行比较。</p>:null}</>:null}
      </div>
      {comparing&&chosenVersions.length===2?<SharedDtsiComparison key={chosenVersions.map(version=>version.id).join("/")} client={client} resourceId={selected}
        before={chosenVersions[0]!.id} after={chosenVersions[1]!.id} showVersionLabel={false} />:<DataTable rows={versions} rowKey={row=>row.id} fluid pageSize={20} columns={[
        ...(versionsTotal>1?[{key:"select",header:"比较",render:(row:SharedDtsiVersionSummary)=><Checkbox aria-label={`选择版本 v${row.version}`} checked={chosenVersions.some(item=>item.id===row.id)}
          disabled={chosenVersions.length===2&&!chosenVersions.some(item=>item.id===row.id)} onChange={event=>{setComparing(false);setChosenVersions(current=>event.target.checked?[...current,row].sort((a,b)=>a.version-b.version):current.filter(item=>item.id!==row.id));}} />}]:[]),
        {key:"version",header:"版本",render:row=><Button {...actionStyle("link")} htmlType="button" onClick={()=>void navigate(selected,{version:row.id,tab:"source"})}>v{row.version}</Button>},
        {key:"createdAt",header:"发布时间",render:row=>formatAbsolute(row.createdAt)},
        {key:"actor",header:"发布者",render:row=>row.createdByName??row.createdByUserId},
        {key:"changeDescription",header:"变更说明",render:row=><span className="shared-dtsi-description">{row.changeDescription}</span>}
      ]} emptyState={<SectionEmpty title="尚无已发布版本" message="发布草稿后，可在这里追溯版本。" />} />}</>:null}
      {tab==="versions" && !comparing && versionsTotal>20 ? <nav className="shared-dtsi-pagination" aria-label="共享版本分页">
        <Button {...actionStyle("outline")} htmlType="button" disabled={historyPage===1} onClick={()=>setHistoryPage(value=>value-1)}>上一页</Button>
        <span>{historyPage} / {Math.ceil(versionsTotal/20)}</span><Button {...actionStyle("outline")} htmlType="button" disabled={historyPage*20>=versionsTotal} onClick={()=>setHistoryPage(value=>value+1)}>下一页</Button></nav> : null}
    </TabPanel>
    <TabPanel id="shared-usages-panel" aria-labelledby="shared-usages-tab" hidden={tab!=="usages"}>
      {tab==="usages" && !error && usages ? <>
        <p>{usages.visibility==="authorized-projects"?"仅显示当前有权访问的项目配置。":"当前可查看范围内的项目配置。"} 共 {usages.total} 个授权使用。</p>
        <DataTable rows={usages.items} groupRows={rows=>groupProjects(rows, row=>platforms(row.projectId))}
          groupResetKey={JSON.stringify([selected,usagePage])} rowKey={row=>`${row.projectId}/${row.configSetId}`} fluid pageSize={20} columns={[
          {key:"project",header:"项目 / 配置",render:row=>{const params=new URLSearchParams({...(organizationId?{organization:organizationId}:{}),configSet:row.configSetId,tab:"effective"});
            const target=`/parameter-admin/projects/${encodeURIComponent(row.projectId)}/configuration?${params}`;
            return <a href={target} onClick={event=>{if(!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey){event.preventDefault();onNavigate(target);}}}>{row.projectName} / {row.configSetName}</a>;}},
          {key:"pin",header:"固定版本",render:row=><Button {...actionStyle("link")} htmlType="button" onClick={()=>void navigate(selected,{version:row.versionId,tab:"source"})}>v{row.version}</Button>},
          {key:"origin",header:"引用来源",render:row=>row.direct?"直接引用":"传递依赖"},
          {key:"upgrade",header:"版本状态",render:row=>row.upgradeAvailable?"有新版本 · 未评估":"已固定最新版本 · 未评估"}
        ]} emptyState={<SectionEmpty title="没有可显示的项目使用" message="项目引用已发布版本后，可在这里查看有权访问的固定引用。" />} />
        {usages.total>20?<nav className="shared-dtsi-pagination" aria-label="共享使用分页"><Button {...actionStyle("outline")} htmlType="button" disabled={usagePage===1} onClick={()=>setUsagePage(value=>value-1)}>上一页</Button>
          <span>{usagePage} / {Math.ceil(usages.total/20)}</span><Button {...actionStyle("outline")} htmlType="button" disabled={usagePage*20>=usages.total} onClick={()=>setUsagePage(value=>value+1)}>下一页</Button></nav>:null}
      </>:null}
    </TabPanel>
    </div>
  </section></DesignProvider>;

  return <DesignProvider><section className="shared-dtsi-page shared-dtsi-page--editor shared-dtsi-page--resource" aria-label="共享 DTSI 草稿" aria-busy={pending || creatingHere}>
    <header className="shared-dtsi-header shared-dtsi-header--resource"><div className="shared-dtsi-heading"><Button {...actionStyle("outline", "sm")} htmlType="button" aria-label="返回资源列表" title="返回资源列表" onClick={() => void navigate("")} disabled={pending || creatingHere}><ArrowLeft size={16} aria-hidden="true" />返回</Button>
      <SharedDtsiTitle name={draft?.name ?? (selected === "new" ? "导入共享 DTSI" : "共享 DTSI")} draft={Boolean(draft)} />
      {detail?.currentVersion ? <Button {...actionStyle("ghost")} htmlType="button" disabled={pending} onClick={()=>void navigate(selected,{version:detail.currentVersion!.id,tab:"source"})}>查看已发布版本</Button> : null}</div>
      <div className="shared-dtsi-actions">{saved === selected ? <span role="status">草稿已保存</span> : null}{!canWrite && creatingHere?<span role="status">正在保存草稿，请稍候。</span>:null}{lifecycleControls}
        {canWrite && (draft || selected==="new") ? <Button {...actionStyle("outline")} htmlType="button" disabled={pending || creatingHere || uncertainCreate || !dirty || conflict || !form.name.trim() || !members.length || invalidMembers || missingSource} onClick={() => void save()}>{operation==="saving" || creatingHere ? "保存中…" : "保存草稿"}</Button> : null}
        {canWrite && (draft || selected==="new") && detail?.state!=="retired" ? <Button {...actionStyle("primary")} htmlType="button" ref={previewButton} disabled={pending || creatingHere || uncertainCreate || conflict || !members.length || invalidMembers || missingSource} onClick={()=>{if(!preparing){setPreparing(true);return;}if(!form.changeDescription.trim()){setDescriptionMissing(true);descriptionInput.current?.focus();return;}void preparePublication();}}>{operation==="saving" || creatingHere?"正在保存…":operation==="checking"?"正在检查…":preparing ? previewFailure?.details.reason === "preprocess-busy" ? "重试检查" : "检查并预览" : "准备发布"}</Button> : null}</div>
    </header>
    <div className="shared-dtsi-resource-body">
    {loading ? <SectionSkeleton label="正在加载共享 DTSI 草稿" /> : error && !draft && selected !== "new" ? <SectionError message={error} onRetry={() => setReload(value => value + 1)} /> : <>
      <div className="shared-dtsi-status-line">{uncertainCreate?<div className="shared-dtsi-error" role="alert"><p>保存结果未确认。请先核对资源列表；本页输入会保留。</p><a href={path("")} target="_blank" rel="noreferrer">在新窗口核对资源列表</a>{canWrite?<Button {...actionStyle("outline", "sm")} htmlType="button" onClick={()=>{setUncertainCreate(false);setError("");}}>已核对，可重试</Button>:null}</div>:error && (diagnostics.length > 0 || !fields.size) ? <div className="shared-dtsi-error" role="alert">
        {diagnostics.length ? <SharedDtsiDiagnostics diagnostics={diagnostics} members={members}
          platformIncludes={form.platformIncludes} onProvide={canWrite && !pending && !conflict ? include => updatePlatformInclude(include, true) : undefined}
          sourceHref={(resourceId, versionId) => path(resourceId, {version:versionId, tab:"source"})}
          onLocate={(index, diagnostic) => {
            if (index !== memberIndex) selectMember(index);
            setRevealTarget({index, path: Boolean(diagnostic.memberPath), line:diagnostic.line, column:diagnostic.column});
          }} /> : <p>{error}</p>}{conflict ? <Button {...actionStyle("outline")} htmlType="button" onClick={() => setReloadOpen(true)}>重新载入</Button> : null}</div> : null}</div>
      {postSaveChanged?<p role="status">{selected==="new"?"草稿已创建，请核对后继续。":"草稿在保存后已更新，已载入最新版本。"}</p>:null}
      {draft?.sourceEvidence ? <p className="shared-dtsi-hint">已复制所选私有源码及依赖。本组织有查看权限的用户可读取草稿与发布版本；来源项目配置保持不变。</p> : null}
      <div className="shared-dtsi-fields">
        <label>资源名称<Input data-slot="input" aria-label="资源名称" aria-invalid={Boolean(fieldError("name"))} aria-describedby={fieldError("name") ? "shared-name-error" : undefined} value={form.name} maxLength={160} readOnly={!canWrite} disabled={pending} onChange={event => { nameTouched.current=true; edits.current+=1; setForm({ ...form, name: event.target.value }); setSaved(null); }} />{fieldError("name") ? <span id="shared-name-error" role="alert">{fieldError("name")}</span> : null}</label>
        {canWrite ? importControls : null}
      </div>
      {importing?<div role="status">正在检查文件… <Button {...actionStyle("ghost")} htmlType="button" onClick={()=>{importSequence.current++;setImporting(false);}}>取消</Button></div>:null}
      <p className="shared-dtsi-hint">源码文件 {members.length} / {sharedDtsiImportLimits.maxFiles}</p>
      {ignoredFiles.length?<details className="shared-dtsi-ignored"><summary>已忽略 {ignoredFiles.length} 个非源码文件</summary><ul>{ignoredFiles.map(name=><li key={name}>{name}：不支持的文件类型</li>)}</ul></details>:null}
      <div className="shared-dtsi-editing-panels"><div className="shared-dtsi-settings">
      {preparing ? <section className="shared-dtsi-preparation" aria-labelledby="shared-dtsi-preparation-title"><div className="shared-dtsi-preparation-heading"><h2 id="shared-dtsi-preparation-title">发布准备</h2><Button {...actionStyle("outline", "sm")} htmlType="button" disabled={pending} onClick={()=>{setPreparing(false);setDescriptionMissing(false);previewButton.current?.focus();}}>返回编辑</Button></div><label className="shared-dtsi-change-description">版本说明<Input.TextArea data-slot="textarea" ref={descriptionInput} aria-label="版本说明" aria-invalid={Boolean(descriptionMissing || fieldError("changeDescription"))} aria-describedby={descriptionMissing || fieldError("changeDescription") ? "shared-description-error" : undefined} value={form.changeDescription} maxLength={1000} rows={2}
        placeholder="说明此共享版本的变更" readOnly={!canWrite} disabled={pending} onChange={event=>{edits.current+=1;setForm({...form,changeDescription:event.target.value});setDescriptionMissing(false);setSaved(null);}} />{descriptionMissing || fieldError("changeDescription") ? <span id="shared-description-error" role="alert">{descriptionMissing ? "请填写版本说明。" : fieldError("changeDescription")}</span> : null}</label></section> : null}
      {canWrite?<SharedDtsiDependencies key={JSON.stringify([organizationId,currentUserId,selected])} client={client} value={form.dependencies??[]} resourceId={draft?.resourceId} disabled={pending}
        sourceHref={(resourceId,versionId)=>path(resourceId,{version:versionId,tab:"source"})}
        onChange={dependencies=>{edits.current+=1;setForm(current=>({...current,dependencies}));setPreview(null);setSaved(null);}} />:null}
      <SharedDtsiPlatformIncludes includes={form.platformIncludes}
        onRemove={canWrite && draft ? include => updatePlatformInclude(include, false) : undefined} disabled={pending || conflict} />
      <details className="shared-dtsi-build-inputs" open={fieldError("defines") || fieldError("includeSearchPaths") ? true : undefined}><summary>构建设置</summary><div className="shared-dtsi-fields">
        <label>头文件搜索目录<Input.TextArea data-slot="textarea" aria-label="头文件搜索目录" aria-invalid={Boolean(fieldError("includeSearchPaths"))} aria-describedby={fieldError("includeSearchPaths") ? "shared-search-path-error" : undefined} rows={2} value={buildText.paths} placeholder="每行一个资源内目录，例如 include" readOnly={!canWrite} disabled={pending}
          onChange={event => { edits.current += 1; setBuildText({ ...buildText, paths: event.target.value }); setSaved(null); setPreview(null); }} />{fieldError("includeSearchPaths") ? <span id="shared-search-path-error" role="alert">{fieldError("includeSearchPaths")}</span> : null}</label>
        <label>预处理宏<Input.TextArea data-slot="textarea" aria-label="预处理宏" aria-invalid={Boolean(fieldError("defines"))} aria-describedby={fieldError("defines") ? "shared-macro-error" : undefined} rows={2} value={buildText.defines} placeholder="每行 NAME=value，例如 ENABLED=1" readOnly={!canWrite} disabled={pending}
          onChange={event => { edits.current += 1; setBuildText({ ...buildText, defines: event.target.value }); setSaved(null); setPreview(null); }} />{fieldError("defines") ? <span id="shared-macro-error" role="alert">{fieldError("defines")}</span> : null}</label>
      </div></details></div>
      <div className="shared-dtsi-editor-column">
      {missingSource?<p className="shared-dtsi-error" role="status">请至少保留一个 .dts 或 .dtsi 文件。</p>:null}
      {members.length?<div className="shared-dtsi-fields"><label>文件路径<Input data-slot="input" ref={sourcePath} aria-label="文件路径" aria-invalid={Boolean(pathErrors[memberIndex] || fieldError("sourceName"))} aria-describedby={pathErrors[memberIndex] || fieldError("sourceName")?"shared-member-path-error":undefined} value={form.sourceName} maxLength={240} readOnly={!canWrite} disabled={pending} onChange={event => { edits.current+=1;
          setForm({ ...form, sourceName: event.target.value,...(form.members?{members:form.members.map((member,index)=>index===memberIndex?{...member,sourceName:event.target.value}:member)}:{}) }); setSaved(null); }} />{pathErrors[memberIndex] || fieldError("sourceName")?<span id="shared-member-path-error" role="alert">{pathErrors[memberIndex] || fieldError("sourceName")}</span>:null}</label>
        {canWrite?<><Button {...actionStyle("outline")} htmlType="button" disabled={pending || atMemberLimit} aria-describedby={atMemberLimit?"shared-member-limit":undefined} onClick={()=>{setNewFilePath("");setNewFileOpen(true);}}>新建源码</Button><Button {...actionStyle("outline")} htmlType="button" onClick={()=>setRemoveOpen(true)} disabled={pending}>移除当前文件</Button></>:null}</div>:null}
      {canWrite && atMemberLimit?<p id="shared-member-limit" className="shared-dtsi-hint">已达到单包 {sharedDtsiImportLimits.maxFiles} 个源码文件的上限。请先移除文件。</p>:null}
      {!members.length?<div><p role="status">暂无源码文件，请添加文件或新建源码。</p>{canWrite?<Button {...actionStyle("outline")} htmlType="button" onClick={()=>{setMemberKeys([createUuid()]);edits.current+=1;setForm(current=>({...current,sourceName:"common.dtsi",content:"",members:[{sourceName:"common.dtsi",content:""}]}));setEditorDirty(true);setSaved(null);}}>新建源码</Button>:null}</div>:form.archive?<p role="status">{form.archive.name} · 保存草稿后展开文件并检查路径。</p>:<div className="shared-dtsi-workspace"><MemberNavigation key={editorVersion}
        items={members} active={memberIndex} pending={pending} errors={pathErrors} onSelect={selectMember}
        reveal={revealTarget} />
      <div className="shared-dtsi-source"><WorkbenchDtsEditor ref={editor} sessions={editorSessions} sessionKey={sessionKey} text={form.content} baseText={draft?.members.find(member=>member.id===members[memberIndex]?.id)?.content??""} baselineRevision={draft?.revision} resetKey={reloadEditor}
        ariaLabel="DTSI 源码" readOnly={!canWrite || pending} onDirtyChange={meta => { if (editorVersion===editorEpoch.current && meta.sessionKey === sessionKey && isCurrent(scope)) { if(meta.generation>0) edits.current+=1; setEditorDirty(meta.dirty); if (meta.dirty) setSaved(null); } }}
        onChange={snapshot => { if (editorVersion===editorEpoch.current && snapshot.sessionKey === sessionKey && isCurrent(scope)) setForm(current => {
          const previous = form.members?.[memberIndex], next = current.members?.[memberIndex];
          if (current.archive || current.sourceName !== form.sourceName || (previous?.id ? previous.id !== next?.id : previous?.sourceName !== next?.sourceName)) return current;
          return withContent(current,memberIndex,snapshot.text);
        }); }} onSave={() => void save()} /></div></div>}</div></div>
    </>}
    </div>
    <SettingsLeaveGuard dirty={(localDirty || creatingHere) && !leaving} saving={pending || creatingHere} description={uncertainCreate?"保存结果未确认，资源可能已创建。离开后请先核对资源列表；本页未保存的输入将丢失。":"离开将放弃本页未保存的修改，已保存的草稿不会受到影响。"} />
    <ConfirmDialog open={newFileOpen} title="新建源码" description="输入资源内相对路径。" extra={<label>文件路径<Input data-slot="input" aria-label="文件路径" value={newFilePath} onChange={event=>setNewFilePath(event.target.value)} aria-invalid={Boolean(newFilePath && newFileError)} />{newFilePath && newFileError?<span role="alert">{newFileError}</span>:null}</label>} confirmLabel="创建文件" confirmDisabled={Boolean(newFileError) || atMemberLimit} onCancel={()=>setNewFileOpen(false)} onConfirm={createMember} />
    <ConfirmDialog open={removeOpen} title="移除文件？" description={`将从当前草稿中移除 ${form.sourceName}。`} confirmLabel="移除文件" onCancel={()=>setRemoveOpen(false)} onConfirm={removeMember} />
    <ConfirmDialog open={Boolean(addition)} title="替换重名文件？" description={`以下文件路径已存在，将替换其源码：${addition?conflictingMembers(sourceMembers(form),addition.members).map(member=>member.sourceName).join("、"):""}。其他文件会保留。`}
      confirmLabel="替换重名文件" onCancel={()=>setAddition(null)} onConfirm={()=>{if(addition)applyAddition(addition);}} />
    <ConfirmDialog open={Boolean(replacement)} title="替换全部源码？" description={`将替换当前 ${sourceMembers(form).length} 个文件及未保存的源码修改，资源名称和设置会保留。`}
      confirmLabel="替换源码" onCancel={()=>setReplacement(null)} onConfirm={()=>{if(replacement)applyImport(replacement);}} />
    <ConfirmDialog open={reloadOpen} title="重新载入草稿？" description="本地未保存的修改将被当前服务端草稿替换。"
      confirmLabel="重新载入" cancelLabel="继续编辑" onCancel={() => setReloadOpen(false)}
      onConfirm={() => { setReloadOpen(false); setReload(value => value + 1); }} />
    {discardDialog}
  </section></DesignProvider>;
}
