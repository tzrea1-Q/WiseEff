import { useCallback, useEffect, useEffectEvent, useMemo, useState, type MouseEvent } from "react";
import { ArrowLeft } from "lucide-react";
import type { DtsPlatformDraft, DtsPlatformVersion, DtsPlatformVersionSummary } from "@wiseeff/dto-schemas";
import { buildParameterAdminOrganizationPath } from "@/application/parameters/parameterAdminOrganizationPath";
import { DataTable } from "@/components/admin/DataTable";
import { SearchField } from "@/components/common/SearchField";
import { SectionEmpty, SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { AdminListPage } from "@/components/layout/AdminListPage";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { Button, type ButtonProps } from "antd";
import { formatAbsolute } from "@/domain/format/formatDateTime";
import type { ApiClient } from "@/infrastructure/http/apiClient";
import { createDtsPlatformVersionClient } from "@/infrastructure/http/dtsPlatformVersionClient";
import { presentError } from "@/infrastructure/http/presentError";
import { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";
import { handleSpaLinkClick } from "@/linear-template/spaLinkNavigation";
import { PlatformConfigContents } from "./PlatformConfigContents";
import { PlatformConfigEditor } from "./PlatformConfigEditor";
import "./shared-dtsi.css";

type Navigation = { search: string; onNavigate: (path: string) => void };
type Props = Navigation & { apiClient?: ApiClient; canWrite: boolean };
type Clients = { registry: ReturnType<typeof createDtsPlatformVersionClient>; shared: ReturnType<typeof createSharedDtsiClient> };
type Workspace = Navigation & Clients & { canWrite: boolean };
const pageSize = 20;

function resourcePath(search: string, entries: Record<string, string>, shared = false) {
  const current = new URLSearchParams(search);
  const next = new URLSearchParams();
  const keep = ["organizationId", "organization", "project", "projectId", "review"];
  if (!shared) {
    next.set("kind", "platform");
    keep.push("platformQuery", "platformPage");
  }
  for (const key of keep) {
    const value = current.get(key);
    if (value) next.set(key, value);
  }
  for (const [key, value] of Object.entries(entries)) {
    if (value) next.set(key, value);
    else next.delete(key);
  }
  return buildParameterAdminOrganizationPath("sources", next.toString());
}

function RouteLink({ href, onNavigate, children, ...props }: ButtonProps & { href: string; onNavigate: Navigation["onNavigate"] }) {
  return <Button {...props} href={href} onClick={(event: MouseEvent<HTMLAnchorElement>) => handleSpaLinkClick(event, href, onNavigate)}>{children}</Button>;
}

function BackToList({ search, onNavigate }: Navigation) {
  return <RouteLink {...actionStyle("outline", "sm")} href={resourcePath(search, {})} onNavigate={onNavigate}
    aria-label="返回平台列表"><ArrowLeft size={16} aria-hidden="true" />返回</RouteLink>;
}

// Key results by the read that produced them, including its client, before rendering or acting on them.
function usePlatformRead<T>(read: () => Promise<T>, fallback: string) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ read: typeof read; attempt: number; data?: T; error?: string }>();
  useEffect(() => {
    let active = true;
    void read().then(data => { if (active) setResult({ read, attempt, data }); })
      .catch(cause => { if (active) setResult({ read, attempt, error: presentError(cause, fallback) }); });
    return () => { active = false; };
  }, [read, attempt, fallback]);
  const current = result?.read === read && result.attempt === attempt ? result : undefined;
  return { data: current?.data, error: current?.error, loading: !current, retry: () => setAttempt(value => value + 1) };
}

function pageFrom(search: string, key: string) {
  const page = Number(new URLSearchParams(search).get(key));
  return Number.isSafeInteger(page) && page >= 1 && (page - 1) * pageSize <= 100_000 ? page : 1;
}

function Pager({ page, total, label, onPage }: { page: number; total?: number; label: string; onPage: (page: number) => void }) {
  const last = total === undefined ? undefined : Math.max(1, Math.ceil(total / pageSize));
  const change = useEffectEvent(onPage);
  useEffect(() => { if (last !== undefined && page > last) change(last); }, [page, last]);
  if (!last || last === 1 || page > last) return null;
  return <nav className="shared-dtsi-pagination" aria-label={label}>
    <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={page === 1} onClick={() => onPage(page - 1)}>上一页</Button>
    <span>{page} / {last}</span>
    <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={page === last || page * pageSize > 100_000} onClick={() => onPage(page + 1)}>下一页</Button>
  </nav>;
}

function PlatformList({ search, registry, canWrite, onNavigate }: Omit<Workspace, "shared">) {
  const query = new URLSearchParams(search).get("platformQuery") ?? "";
  const page = pageFrom(search, "platformPage");
  const read = useCallback(() => registry.listPlatforms(query, (page - 1) * pageSize, pageSize), [registry, query, page]);
  const { data, error, loading, retry } = usePlatformRead(read, "无法读取平台列表。");
  return <div className="shared-dtsi-page"><AdminListPage label="平台 config.dts" headerContent={<h1>平台 config.dts</h1>}
    headerActions={canWrite && <RouteLink {...actionStyle("primary")} href={resourcePath(search, { new: "1" })} onNavigate={onNavigate}>新建平台</RouteLink>}
    filterBar={<SearchField className="shared-dtsi-list-search" ariaLabel="搜索平台" placeholder="搜索平台名称" maxLength={160}
      value={query} onValueChange={platformQuery => onNavigate(resourcePath(search, { platformQuery, platformPage: "" }))} />}
    tableState={loading ? <SectionSkeleton label="正在加载平台列表" /> : error ? <SectionError message={error} onRetry={retry} /> : undefined}
    table={{ rows: data?.items ?? [], rowKey: row => row.name, pageSize, fluid: true, ariaLabel: "平台列表", columns: [
      { key: "name", header: "平台名称", render: row => <RouteLink {...actionStyle("link")} href={resourcePath(search, { platform: row.name })}
        onNavigate={onNavigate} title={row.name}>{row.name}</RouteLink> },
      { key: "version", header: "最新发布版本", render: row => row.currentVersion ? `v${row.currentVersion.version}` : "尚未发布" },
      { key: "draft", header: "草稿", render: row => row.draftRevision === null ? "—" : <RouteLink {...actionStyle("link")} href={resourcePath(search, { platform: row.name, ...(canWrite ? { edit: "1" } : { draft: "1" }) })}
          onNavigate={onNavigate}>{canWrite ? "继续编辑草稿" : "查看草稿"}</RouteLink> },
      { key: "updatedAt", header: "最后修改", render: row => formatAbsolute(row.updatedAt) }
    ] }}
    emptyState={{ title: query ? "没有匹配的平台" : "暂无平台配置",
      message: query ? "请调整平台名称后再试。" : canWrite ? "新建平台，导入 config.dts 并选择平台所用的 DTSI 资源包。" : "平台配置发布或保存为草稿后会显示在这里。" }} />
    <Pager page={page} total={data?.total} label="平台列表分页" onPage={next => onNavigate(resourcePath(search, { platformPage: String(next) }))} />
  </div>;
}

function PlatformHistory({ platform, registry, search, onNavigate }: Omit<Workspace, "canWrite" | "shared"> & { platform: string }) {
  const page = pageFrom(search, "historyPage");
  const read = useCallback(() => registry.history(platform, (page - 1) * pageSize, pageSize), [registry, platform, page]);
  const { data, error, loading, retry } = usePlatformRead(read, "无法读取平台版本历史。");
  return <section className="shared-dtsi-page platform-config-page" aria-label="平台版本历史">
    <header className="shared-dtsi-header"><div className="shared-dtsi-heading"><RouteLink {...actionStyle("outline", "sm")} href={resourcePath(search, { platform })} onNavigate={onNavigate}><ArrowLeft size={16} aria-hidden="true" />返回平台详情</RouteLink><h1>{platform} · 版本历史</h1></div></header>
    {loading ? <SectionSkeleton label="正在加载版本历史" /> : error ? <SectionError message={error} onRetry={retry} /> :
      <DataTable rows={data?.items ?? []} rowKey={row => row.id} fluid pageSize={pageSize} ariaLabel="平台已发布版本"
        emptyState={<SectionEmpty title="尚无已发布版本" message="发布平台草稿后，可在这里打开配置的历史版本。" />}
        columns={[
          { key: "version", header: "版本", render: row => <RouteLink {...actionStyle("link")} href={resourcePath(search, { platform, version: row.id })} onNavigate={onNavigate}>v{row.version}</RouteLink> },
          { key: "pins", header: "固定 DTSI 资源包", render: row => `${row.pins.length} 个` },
          { key: "createdAt", header: "发布时间", render: row => formatAbsolute(row.createdAt) }
        ]} />}
    <Pager page={page} total={data?.total} label="版本历史分页" onPage={next =>
      onNavigate(resourcePath(search, { platform, tab: "versions", historyPage: String(next) }))} />
  </section>;
}

function PlatformDetail({ platform, search, onNavigate, registry, shared, canWrite }: Workspace & { platform: string }) {
  const params = new URLSearchParams(search);
  const versionId = params.get("version") ?? "";
  const showDraft = !versionId && params.get("draft") === "1";
  const editorLink = !versionId && params.get("edit") === "1";
  const read = useCallback(async () => {
    const { items: [head] } = await registry.history(platform, 0, 1);
    if (showDraft || editorLink || (!versionId && !head)) {
      const draft = await registry.draft(platform);
      if (draft) {
        if (draft.name !== platform) throw new Error("所选草稿不属于此平台。");
        return { value: draft, label: `草稿 · 修订 ${draft.revision}`, draft: true, historical: false };
      }
      if (showDraft || !head) throw new Error(showDraft ? "该平台草稿已发布或被丢弃。" : "找不到该平台配置。");
    }
    if (!head || head.name !== platform) throw new Error("所选版本不属于此平台。");
    const selectedId = versionId || head.id;
    const version = await registry.get(selectedId);
    if (version.name !== platform || version.id !== selectedId) throw new Error("所选版本不属于此平台。");
    return { value: version, label: `v${version.version} · ${version.id === head.id ? "最新发布版本" : "历史版本"}`,
      draft: false, historical: version.id !== head.id };
  }, [registry, platform, versionId, showDraft, editorLink]);
  const { data, error, loading, retry } = usePlatformRead(read, "无法读取平台配置。");
  return <section className="shared-dtsi-page platform-config-page" aria-label="平台配置详情">
    <header className="shared-dtsi-header"><div className="shared-dtsi-heading"><BackToList search={search} onNavigate={onNavigate} />
      <h1>{platform}</h1></div>
      <div className="shared-dtsi-config-actions">
        <RouteLink {...actionStyle("outline", "sm")} href={resourcePath(search, { platform, tab: "versions" })}
          onNavigate={onNavigate}>版本历史</RouteLink>
        {data?.historical || error && (versionId || showDraft) ? <RouteLink {...actionStyle("outline", "sm")} href={resourcePath(search, { platform })} onNavigate={onNavigate}>查看最新版本</RouteLink>
          : canWrite && data ? <RouteLink {...actionStyle("primary", "sm")} href={resourcePath(search, { platform, edit: "1" })}
            onNavigate={onNavigate}>{data.draft ? "继续编辑草稿" : "编辑平台配置"}</RouteLink> : null}
      </div>
    </header>
    {loading ? <SectionSkeleton label="正在加载平台配置" /> : error ? <SectionError message={error} onRetry={retry} /> : data &&
      <><p className="shared-dtsi-hint">{data.label} · {formatAbsolute("createdAt" in data.value ? data.value.createdAt : data.value.updatedAt)}</p>
        <PlatformConfigContents value={data.value} shared={shared} sourceExpanded
          sourceHref={(resourceId, version) => resourcePath(search, { resource: resourceId, version }, true)} /></>}
  </section>;
}

type EditorInputs = { head: DtsPlatformVersionSummary | null; version: DtsPlatformVersion | null; draft: DtsPlatformDraft | null };

function PlatformEdit({ platform, search, onNavigate, registry, shared }: Omit<Workspace, "canWrite"> & { platform?: string }) {
  const read = useCallback(async (): Promise<EditorInputs> => {
    if (!platform) return { head: null, version: null, draft: null };
    const [history, draft] = await Promise.all([registry.history(platform, 0, 1), registry.draft(platform)]);
    const head = history.items[0] ?? null;
    if (!head && !draft) throw new Error("找不到该平台配置。");
    if ((head && head.name !== platform) || (draft && draft.name !== platform)) throw new Error("所选配置不属于此平台。");
    const version = head ? await registry.get(head.id) : null;
    if (version && (version.name !== platform || version.id !== head?.id)) throw new Error("所选版本不属于此平台。");
    return { head, version, draft };
  }, [registry, platform]);
  const { data, error, retry } = usePlatformRead(read, "无法读取平台草稿。");
  const back = () => onNavigate(resourcePath(search, platform ? { platform } : {}));
  if (!data) return <section className="shared-dtsi-page platform-config-page"><div><BackToList search={search} onNavigate={onNavigate} /></div>
    {error ? <SectionError message={error} onRetry={retry} /> : <SectionSkeleton label="正在准备平台草稿" />}</section>;
  return <PlatformConfigEditor platformName={platform} registry={registry} shared={shared} initialDraft={data.draft}
    headVersion={data.head} sourceVersion={data.version} onBack={back}
    onSaved={draft => { if (!platform) onNavigate(resourcePath(search, { platform: draft.name, edit: "1" })); }}
    onPublished={version => onNavigate(resourcePath(search, { platform: version.name, version: version.id }))}
    onDiscarded={() => onNavigate(resourcePath(search, platform && data.head ? { platform } : {}))} />;
}

export function PlatformConfigPage(props: Props) {
  return <DesignProvider><PlatformConfigWorkspace {...props} /></DesignProvider>;
}

function PlatformConfigWorkspace({ apiClient, canWrite, search, onNavigate }: Props) {
  const clients = useMemo(() => apiClient ? { registry: createDtsPlatformVersionClient(apiClient), shared: createSharedDtsiClient(apiClient) } : null, [apiClient]);
  if (!clients) return <section className="shared-dtsi-page"><h1>平台 config.dts</h1><p role="status">平台配置需要 API 模式和有效登录。</p></section>;
  const params = new URLSearchParams(search);
  const platform = params.get("platform") ?? "";
  const props = { ...clients, canWrite, search, onNavigate };
  if (params.get("new") === "1") {
    if (!canWrite) return <section className="shared-dtsi-page platform-config-page"><div><BackToList search={search} onNavigate={onNavigate} /></div>
      <p role="status">当前账号仅可查看平台配置。</p></section>;
    return <PlatformEdit key="new" {...props} />;
  }
  if (!platform) return <PlatformList {...props} />;
  if (canWrite && params.get("edit") === "1") return <PlatformEdit key={`edit:${platform}`} platform={platform} {...props} />;
  if (params.get("tab") === "versions") return <PlatformHistory platform={platform} {...props} />;
  return <PlatformDetail platform={platform} {...props} />;
}
