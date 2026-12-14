import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { Button, Checkbox, Tag } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { DataTable } from "@/components/admin/DataTable";
import { SearchField } from "@/components/common/SearchField";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { SectionEmpty, SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { presentError } from "@/infrastructure/http/presentError";
import type {
  createProjectRevisionAdoptionClient, ProjectRevisionApply, ProjectRevisionCandidate, ProjectRevisionPreview
} from "@/infrastructure/http/projectRevisionAdoptionClient";

type Client = ReturnType<typeof createProjectRevisionAdoptionClient>;
type Confirmation = { body: ProjectRevisionApply; rows: ProjectRevisionCandidate[] };
const MAX_SELECTION = 100;
const fieldLabels: Record<string, string> = {
  supportsDtsHotReload: "支持 DTS 热重载", valueShape: "值类型", valueSchema: "取值规则", constraints: "约束",
  unit: "单位", displayName: "显示名", description: "简述", documentation: "说明", examples: "示例",
  dtsExamples: "DTS 示例", lifecycle: "生命周期"
};

function canSelect(row: ProjectRevisionCandidate) {
  return row.blockReason === null && row.sourcePinId !== null;
}

function displayChangeValue(field: string, value: string | null) {
  if (field === "supportsDtsHotReload") return value === "true" ? "是" : "否";
  return value ?? "未设置";
}

function samePreview(a: ProjectRevisionCandidate, b: ProjectRevisionCandidate) {
  return a.definitionId === b.definitionId && a.fromRevisionId === b.fromRevisionId &&
    a.toRevisionId === b.toRevisionId && a.currentValueId === b.currentValueId && a.sourcePinId === b.sourcePinId;
}

export function ProjectDefinitionRevisionsPanel({ projectId, projectName, client, onBack }: {
  projectId: string; projectName: string; client: Client; onBack: () => void;
}) {
  const [page, setPage] = useState<ProjectRevisionPreview | null>(null);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const [selection, setSelection] = useState<ProjectRevisionCandidate[]>([]);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [applyError, setApplyError] = useState("");
  const [notice, setNotice] = useState("");
  const latestRelease = useRef<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const applyingRef = useRef(false);

  const fetchPreview = useCallback((query: string, after: string | null) => {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    return client.preview(projectId, query, after, request.signal).then(next => {
      if (request.signal.aborted) return;
      if (latestRelease.current && latestRelease.current !== next.catalogReleaseId) {
        setSelection([]);
        setNotice("目录版本已变化，请按最新差异重新勾选。");
      } else {
        setSelection(previous => previous.filter(item => {
          const current = next.items.find(row => row.bindingId === item.bindingId);
          return !current || (canSelect(current) && samePreview(current, item));
        }));
      }
      latestRelease.current = next.catalogReleaseId;
      setPage(next);
    }).catch((error: unknown) => {
      if (!request.signal.aborted) {
        setPage(null);
        setLoadError(presentError(error, "读取修订预览失败，请重试。"));
      }
    }).finally(() => {
      if (!request.signal.aborted) setLoading(false);
    });
  }, [client, projectId]);

  useEffect(() => {
    void fetchPreview("", null);
    return () => controller.current?.abort();
  }, [fetchPreview]);

  const load = (query: string, path: string[], clearSelection: boolean) => {
    setLoading(true);
    setLoadError("");
    if (clearSelection) setSelection([]);
    setCursors(path);
    setTerm(query);
    return fetchPreview(query, path.at(-1) ?? null);
  };

  const items = page?.items ?? [];
  const selectable = items.filter(canSelect);
  const selected = new Set(selection.map(row => row.bindingId));
  const allSelected = selectable.length > 0 && selectable.every(row => selected.has(row.bindingId));
  const addPage = selectable.filter(row => !selected.has(row.bindingId));
  const startConfirmation = () => {
    if (!page?.catalogReleaseId || !selection.length || loading) return;
    const targets = selection.map(row => ({
      bindingId: row.bindingId, definitionId: row.definitionId, fromRevisionId: row.fromRevisionId,
      toRevisionId: row.toRevisionId, currentValueId: row.currentValueId, sourcePinId: row.sourcePinId!
    }));
    setApplyError("");
    setConfirm({ body: { catalogReleaseId: page.catalogReleaseId, targets }, rows: [...selection] });
  };
  const apply = async () => {
    if (!confirm || applyingRef.current) return;
    applyingRef.current = true;
    setApplying(true);
    setApplyError("");
    try {
      const result = await client.apply(projectId, confirm.body);
      if (controller.current?.signal.aborted) return;
      setConfirm(null);
      setNotice(`已采用 ${result.adopted} 项定义修订。`);
      await load(term, [], true);
    } catch (error) {
      if (controller.current?.signal.aborted) return;
      if (error instanceof WiseEffApiError && error.status === 409) {
        setConfirm(null);
        await load(term, [], true);
        setNotice(`${presentError(error, "预览已失效。")} 请核对最新预览并重新勾选。`);
      } else setApplyError(presentError(error, "未能确认采用结果，可重试本次提交。"));
    } finally {
      applyingRef.current = false;
      setApplying(false);
    }
  };
  const unitChanges = confirm?.rows.filter(row => row.unitBefore !== row.unitAfter) ?? [];
  return <DesignProvider><section className="min-w-0 space-y-4" aria-label="项目定义修订">
    <Button {...actionStyle("ghost", "sm")} htmlType="button" onClick={onBack} disabled={applying}
      icon={<ArrowLeft size={16} aria-hidden="true" />}>返回项目列表</Button>
    <header className="space-y-1">
      <p className="m-0 text-sm text-muted-foreground">{projectName}</p>
      <h2 className="m-0 text-xl font-semibold">采用定义修订</h2>
      <p className="m-0 text-sm text-muted-foreground">仅变更热重载开关的修订由后台自动采用。请核对下方修订对项目现有值的影响。</p>
    </header>
    {notice ? <p role="status" className="text-sm">{notice}</p> : null}
    <div className="min-w-0 space-y-3 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
          event.preventDefault();
          if (applying) return;
          setNotice(""); void load(search.trim(), [], true);
        }}>
          <SearchField value={search} onValueChange={setSearch} maxLength={120} ariaLabel="搜索待采用参数" placeholder="搜索驱动或属性键" />
          <Button {...actionStyle("outline", "sm")} htmlType="submit" disabled={applying}>查询</Button>
        </form>
        <div className="flex flex-wrap items-center gap-2">
          <Button {...actionStyle("outline", "sm")} htmlType="button" icon={<RefreshCw size={16} aria-hidden="true" />}
            disabled={applying || loading} onClick={() => {
            setNotice(""); void load(term, [], true);
          }}>刷新预览</Button>
          <Button {...actionStyle("primary", "sm")} htmlType="button" disabled={!selection.length || !page?.catalogReleaseId || loading || applying}
            onClick={startConfirmation}>采用所选修订{selection.length ? `（${selection.length}）` : ""}</Button>
        </div>
      </div>
      {loading ? <SectionSkeleton label="正在校验项目现有值" /> : loadError ?
        <SectionError message={loadError} onRetry={() => void load(term, cursors, false)} /> : !items.length ?
          <SectionEmpty message={term ? "当前查询没有匹配的参数。" : "当前项目没有待人工采用的定义修订。"} /> :
          <DataTable ariaLabel="待人工采用的项目参数" fluid rows={items} pageSize={50} rowKey={row => row.bindingId}
            selectedRowKeys={[...selected]} columns={[
              { key: "select", widthClass: "w-10", header: <Checkbox aria-label="选择本页可采用项"
                indeterminate={!allSelected && addPage.length < selectable.length}
                checked={allSelected} disabled={applying || !selectable.length || (!allSelected && selection.length + addPage.length > MAX_SELECTION)}
                onChange={() => setSelection(allSelected ? selection.filter(row => !selectable.some(item => item.bindingId === row.bindingId)) : [...selection, ...addPage])} />,
                render: row => <Checkbox aria-label={`选择 ${row.propertyKey} ${row.nodePath ?? row.bindingId}`}
                  checked={selected.has(row.bindingId)} disabled={applying || !canSelect(row) || (!selected.has(row.bindingId) && selection.length >= MAX_SELECTION)}
                  onChange={() => setSelection(selected.has(row.bindingId) ? selection.filter(item => item.bindingId !== row.bindingId) : [...selection, row])} /> },
              { key: "parameter", header: "项目参数", render: row => <div className="min-w-0 space-y-1">
                <strong className="break-all">{row.propertyKey}</strong><div className="break-all text-xs text-muted-foreground">{row.subjectName}</div>
                <div className="break-all font-mono text-xs text-muted-foreground">{row.nodePath ?? row.bindingId}</div></div> },
              { key: "changes", header: "修订差异", render: row => <div className="min-w-0 space-y-1">
                <span className="font-medium">v{row.fromRevisionNumber} → v{row.toRevisionNumber}</span>
                {row.unitBefore !== row.unitAfter ? <div className="break-all text-xs">单位 {row.unitBefore ?? "未设置"} → {row.unitAfter ?? "未设置"}</div> : null}
                <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">{row.changedFields.map(field => fieldLabels[field] ?? field).join("、")}</summary>
                <dl className="mt-2 space-y-2">{row.changes.map(change => <div key={change.field}>
                  <dt className="font-medium">{fieldLabels[change.field] ?? change.field}</dt>
                  <dd className="m-0 whitespace-pre-wrap break-all text-xs">原：{displayChangeValue(change.field, change.before)}<br />新：{displayChangeValue(change.field, change.after)}</dd>
                </div>)}</dl></details></div> },
              { key: "value", header: "项目现有值", render: row => <code className="whitespace-pre-wrap break-all">{row.currentValue ?? "—"}</code> },
              { key: "validation", header: "校验结果", render: row => canSelect(row) ? <Tag color="success">校验通过</Tag> :
                <div className="space-y-1"><Tag color="warning">暂不可采用</Tag>
                  <p className="m-0 break-words text-xs">{row.blockReason || "缺少项目值的 DTS 来源。"}</p></div> }
            ]} />}
      {!loading && !loadError && (cursors.length || page?.nextCursor) ? <div className="flex items-center justify-end gap-2">
        <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={applying || !cursors.length} onClick={() => void load(term, cursors.slice(0, -1), false)}>上一页</Button>
        <span className="text-sm tabular-nums">第 {cursors.length + 1} 页</span>
        <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={applying || !page?.nextCursor} onClick={() => {
          if (page?.nextCursor) void load(term, [...cursors, page.nextCursor], false);
        }}>下一页</Button>
      </div> : null}
      {selection.length >= MAX_SELECTION ? <p role="status" className="m-0 text-sm">每批最多采用 {MAX_SELECTION} 项。</p> : null}
    </div>
    {confirm ? <ConfirmDialog open title="确认采用项目定义修订" tone="primary" pending={applying}
      description={<><p>将为「{projectName}」的 {confirm.rows.length} 个参数采用新修订。项目保留现有值，后续编辑和调试使用新定义。</p>
        <ul className="space-y-2">{confirm.rows.map(row => <li key={row.bindingId} className="break-all">
          <strong>{row.propertyKey}</strong> · {row.subjectName} · v{row.fromRevisionNumber} → v{row.toRevisionNumber}
          {row.nodePath ? <div className="text-xs text-muted-foreground">{row.nodePath}</div> : null}
          {row.unitBefore !== row.unitAfter ? <div>现有值 {row.currentValue ?? "—"} · 单位 {row.unitBefore ?? "未设置"} → {row.unitAfter ?? "未设置"}</div> : null}
        </li>)}</ul></>}
      acknowledgement={unitChanges.length ? "我已确认这些现有值在新单位下的含义。" : undefined}
      confirmLabel="确认采用" error={applyError} onConfirm={() => void apply()} onCancel={() => {
        setConfirm(null);
        if (applyError) void load(term, [], true);
      }} /> : null}
  </section></DesignProvider>;
}
