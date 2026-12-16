import { useScopeKey } from "@/hooks/useScopeKey";
import { changeCenterHref } from "@/domain/parameters/changeCenterUrl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createDefaultApiClient } from "@/infrastructure/http/defaultApiClient";
import { presentError } from "@/infrastructure/http/presentError";
import { AdminListPage } from "@/components/layout/AdminListPage";
import { SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { FormDialog } from "@/components/design-system/FormDialog";
import { SelectControl } from "@/components/common/SelectControl";
import { useProjectPath } from "@/components/common/ProjectTree";
import { Tag } from "antd";
import { SettingsLeaveGuard } from "@/components/layout/SettingsFormPage";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import { withOrganizationScope } from "@/infrastructure/http/organizationScope";
import { historicalIdentityLabel, type HistoricalAttribution } from "@/domain/identity/historicalAttribution";

const labels = { "parameter-draft": "参数与节点草稿", "value-draft": "参数值草稿", "source-draft": "配置源码草稿", "hardware-review": "硬件审核职责", "software-review": "软件审核职责", "software-merge": "软件合入职责", "value-review": "配置审核待办" };
type Kind = keyof typeof labels;
type Work = { id: string; kind: Kind; projectId: string; projectName: string; platformNames?: string[]; title: string; responsibleUserId: string | null; responsibleUserName: string | null; pending: boolean; version: string; historicalAttribution: HistoricalAttribution; candidates: Array<{ id: string; name: string }> };
const originalAuthor = (item: Work) => historicalIdentityLabel(item.historicalAttribution.actors[item.kind === "source-draft" ? "created_by_user_id" : item.kind.endsWith("draft") ? "user_id" : "submitter_user_id"]);

type OrganizationProjectHandoverPanelProps = {
  organizationId?: string; currentUserId: string; pendingOnly: boolean; onNavigate: (path: string) => void; refreshSignal: number;
  hideEmpty?: boolean; onVisibleCountChange?: (count: number | null) => void; readOnly?: boolean; allowAssignment?: boolean;
};

export function OrganizationProjectHandoverPanel(props: OrganizationProjectHandoverPanelProps) {
  const key = useScopeKey(props.organizationId, props.currentUserId, props.readOnly ?? false, props.allowAssignment);
  return <OrganizationProjectHandoverPanelContent key={key} {...props} />;
}

function OrganizationProjectHandoverPanelContent({ organizationId, currentUserId, pendingOnly, onNavigate, refreshSignal, hideEmpty = false, onVisibleCountChange, readOnly = false, allowAssignment = !readOnly }: OrganizationProjectHandoverPanelProps) {
  const client = useMemo(() => createDefaultApiClient({ organizationId }), [organizationId]);
  const projectPath = useProjectPath();
  const projectLabel = (work: Work) => projectPath(work.projectId, work.projectName, work.platformNames);
  const [items, setItems] = useState<Work[] | null>(null), [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0), [assignment, setAssignment] = useState<Work | null>(null), [successor, setSuccessor] = useState("");
  const [continueAfter, setContinueAfter] = useState(false), [saving, setSaving] = useState(false), [assignmentError, setAssignmentError] = useState("");
  const continuation = useRef<Work | null>(null);
  const [previousRefresh, setPreviousRefresh] = useState(refreshSignal);
  if (previousRefresh !== refreshSignal) {
    setPreviousRefresh(refreshSignal);
    setError("");
    setLoading(true);
  }
  const reload = () => { setError(""); setLoading(true); setAttempt(value => value + 1); };
  useEffect(() => {
    let cancelled = false;
    void client.get<{ items: Work[] }>("/api/v1/organization/project-handovers").then(result => { if (!cancelled) setItems(result.items); })
      .catch((failure: unknown) => { if (!cancelled) setError(presentError(failure, "项目交接清单加载失败。")); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [client, attempt, refreshSignal]);
  const navigate = useCallback(async (item: Work) => {
    if (item.kind === "source-draft") {
      onNavigate(withOrganizationScope(`/parameter-admin/projects/${encodeURIComponent(item.projectId)}/configuration?sourceMode=candidate&candidate=${encodeURIComponent(item.id)}`, organizationId)); return;
    }
    const params = new URLSearchParams({ project: item.projectId });
    if (!item.kind.endsWith("draft")) params.set(item.kind === "value-review" ? "request" : "legacyRequest", item.id);
    onNavigate(withOrganizationScope(item.kind.endsWith("draft") ? `/parameters?${params}` : changeCenterHref("review", Object.fromEntries(params)), organizationId));
  }, [onNavigate, organizationId]);
  useEffect(() => {
    // Wait for the saving guard to close before navigating to the draft.
    if (continuation.current && !saving && !assignment) {
      const item = continuation.current;
      continuation.current = null;
      void navigate(item);
    }
  }, [saving, assignment, navigate]);
  const openAssignment = (item: Work, takeOver = false) => {
    setAssignment(item); setSuccessor(takeOver ? currentUserId : item.responsibleUserId ?? "");
    setContinueAfter(takeOver); setAssignmentError("");
  };
  const assignmentChanged = Boolean(assignment && (successor || null) !== assignment.responsibleUserId);
  const save = async () => {
    if (!allowAssignment || saving || !assignment || !assignmentChanged) return;
    setSaving(true); setAssignmentError("");
    try {
      await client.patch(`/api/v1/organization/project-handovers/${assignment.kind}/${encodeURIComponent(assignment.id)}`, { responsibleUserId: successor || null, expectedVersion: assignment.version });
      setAssignment(null); reload(); if (continueAfter) continuation.current = assignment;
    } catch (failure) { setAssignmentError(presentError(failure, "项目交接失败，请刷新后重试。")); }
    finally { setSaving(false); }
  };
  const visibleItems = items?.filter(item => !pendingOnly || item.pending);
  const visibleCount = !visibleItems || error || loading ? null : visibleItems.length;
  useEffect(() => { onVisibleCountChange?.(visibleCount); }, [visibleCount, onVisibleCountChange]);
  if (!items) return error ? <section aria-label="项目业务交接"><h3>项目业务交接</h3><SectionError message={error} onRetry={reload} /></section> : <SectionSkeleton label="正在加载项目交接" />;
  if (hideEmpty && !error && !visibleItems?.length) return null;
  return <DesignProvider><section aria-label="项目业务交接" className="flex flex-col gap-3">
    {error ? <SectionError message={error} onRetry={reload} /> : null}
    <AdminListPage label="项目业务交接" headerContent="项目业务交接" headerActions={null} filterBar={null}
      table={{ fluid: true, ariaLabel: "项目业务交接", rows: visibleItems ?? [], rowKey: item => `${item.kind}:${item.id}`, columns: [
        { key: "project", header: "项目", render: item => <span className="whitespace-normal [overflow-wrap:anywhere]">{projectLabel(item)}</span> },
        { key: "work", header: "待办与职责", render: item => <div className="whitespace-normal [overflow-wrap:anywhere]"><p className="font-medium">{item.title}</p><p className="text-xs text-muted-foreground">{labels[item.kind]} · 原作者：{originalAuthor(item)}</p></div> },
        { key: "responsible", header: "当前责任人", render: item => <span className="whitespace-normal [overflow-wrap:anywhere]">{item.responsibleUserName ?? "未指定"}</span> },
        { key: "pending", header: "交接状态", render: item => <Tag color={item.pending ? "warning" : "success"}>{item.pending ? "待交接" : "已分配"}</Tag> }
      ] }} rowActions={item => {
        const open = { id: "open", label: "打开项目业务", onSelect: () => navigate(item) };
        const assign = { id: "assign", label: "指派处理人", onSelect: () => openAssignment(item) };
        if (readOnly) return { label: item.title, primaryAction: open, items: allowAssignment ? [assign] : [] };
        const draft = item.kind.endsWith("draft");
        return { label: item.title, primaryAction: draft
          ? { id: "continue", label: item.responsibleUserId === currentUserId ? "继续处理" : "接管并继续", onSelect: () => item.responsibleUserId === currentUserId ? navigate(item) : openAssignment(item, true) }
          : assign, items: draft ? [{ ...assign, label: "指定接任者" }, open] : [open] };
      }}
      emptyState={{ title: "暂无待交接项目业务", message: pendingOnly ? "取消待交接筛选，可查看已分配的草稿及审核、合入职责。" : "当前没有未完成的项目业务。" }} />
    <SettingsLeaveGuard dirty={allowAssignment && assignmentChanged} saving={saving} />
    <FormDialog open={allowAssignment && Boolean(assignment)} size="sm" saving={saving}
      title={continueAfter ? "接管项目草稿" : "指定项目接任者"}
      description={<p className="text-sm text-muted-foreground">{assignment && projectLabel(assignment)} · {assignment?.title}。原始作者和历史署名保留；已有同一参数草稿时不会覆盖。</p>}
      onDismiss={async () => { if (await requestSettingsLeave()) setAssignment(null); }}
      submit={{ label: continueAfter ? "确认接管并继续" : "保存项目交接", pendingLabel: "正在保存…", disabled: !assignmentChanged, onSubmit: save }}>
      <SelectControl ariaLabel="项目接任者" value={successor} onValueChange={setSuccessor} disabled={saving || continueAfter} options={[
        { value: "", label: "待交接" },
        ...(assignment?.responsibleUserId && !assignment.candidates.some(candidate => candidate.id === assignment.responsibleUserId) ? [{ value: assignment.responsibleUserId, label: `${assignment.responsibleUserName ?? "当前责任人"}（不可接任）`, hidden: true }] : []),
        ...(assignment?.candidates ?? []).map(candidate => ({ value: candidate.id, label: candidate.name }))
      ]} />
      {assignmentError ? <p role="alert" className="text-destructive">{assignmentError}</p> : null}
    </FormDialog>
  </section></DesignProvider>;
}
