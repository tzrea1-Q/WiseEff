import { useScopeKey } from "@/hooks/useScopeKey";
import { Button, Input } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useEffect, useId, useRef, useState } from "react";
import { DataTable } from "./DataTable";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { SectionEmpty, SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { SearchField } from "@/components/common/SearchField";
import { SelectControl } from "@/components/common/SelectControl";
import { formatAbsolute } from "@/domain/format/formatDateTime";
import { presentError } from "@/infrastructure/http/presentError";
import { listOrganizationBridges, revokeOrganizationBridge, type OrganizationDeviceBridge } from "@/infrastructure/http/deviceBridgeClient";

const defaultActions = { list: listOrganizationBridges, revoke: revokeOrganizationBridge };

type OrganizationBridgePanelProps = {
  enabled: boolean;
  readOnly?: boolean;
  onNavigate?: (path: string) => void;
  actions?: { list(): Promise<OrganizationDeviceBridge[]>; revoke(id: string, reason: string): Promise<OrganizationDeviceBridge>; rename?(id: string, label: string): Promise<OrganizationDeviceBridge> };
};

export function OrganizationBridgePanel(props: OrganizationBridgePanelProps) {
  const key = useScopeKey(props.enabled, props.actions, props.readOnly ?? false);
  return <OrganizationBridgePanelContent key={key} {...props} />;
}

function OrganizationBridgePanelContent({ enabled, actions = defaultActions, readOnly = false, onNavigate }: OrganizationBridgePanelProps) {
  const reasonId = useId();
  const [items, setItems] = useState<OrganizationDeviceBridge[] | null>(null);
  const [error, setError] = useState("");
  const [selection, setSelection] = useState<{ item: OrganizationDeviceBridge; action: "rename" | "revoke" } | null>(null);
  const [value, setValue] = useState("");
  const [mutationError, setMutationError] = useState("");
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(enabled), [query, setQuery] = useState(""), [status, setStatus] = useState("all");
  const generation = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const selected = selection?.item;
  const renaming = selection?.action === "rename";
  const canSubmit = Boolean(value.trim() && (renaming ? actions.rename && value.trim() !== selected?.machineLabel : true));
  const load = () => { setError(""); setLoading(true); setAttempt(value => value + 1); };
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const request = ++generation.current;
    void actions.list().then(items => {
      if (!cancelled && request === generation.current) setItems(items);
    }).catch((failure: unknown) => {
      if (!cancelled && request === generation.current) setError(presentError(failure, "无法加载设备代理，请重试。"));
    }).finally(() => { if (!cancelled && request === generation.current) setLoading(false); });
    return () => { cancelled = true; };
  }, [enabled, actions, attempt]);
  function open(item: OrganizationDeviceBridge, action: "rename" | "revoke") {
    setSelection({ item, action });
    setValue(action === "rename" ? item.machineLabel : "");
    setMutationError("");
  }
  async function save() {
    const mutate = renaming ? actions.rename : actions.revoke;
    if (!selected || pending || readOnly || !canSubmit || !mutate) return;
    generation.current++; setLoading(false);
    setPending(true); setMutationError("");
    try {
      const item = await mutate(selected.id, value.trim());
      setItems(current => current?.map(existing => existing.id === item.id ? item : existing) ?? null);
      setSelection(null);
    } catch (failure) { setMutationError(presentError(failure, renaming ? "设备名称保存失败，请重试。" : "撤销失败，请重试。")); }
    finally { setPending(false); }
  }
  if (!enabled) return <SectionEmpty title="设备代理治理需要管理员权限与 API 模式" message="请在已连接后台的组织管理页面操作。" />;
  return <DesignProvider><section className="grid gap-4" aria-label="组织设备代理">
    <p className="text-sm text-muted-foreground">查看成员的设备代理配对。{readOnly ? "当前组织仅可查看。" : "撤销后，原连接和凭据立即失效。"}</p>
    <div className="flex flex-wrap items-center gap-3"><SearchField ariaLabel="搜索设备代理" placeholder="搜索成员、机器或代理编号" value={query} onValueChange={setQuery} />
      <SelectControl ariaLabel="筛选设备代理状态" value={status} onValueChange={setStatus} options={[{ value: "all", label: "全部状态" }, { value: "online", label: "在线" }, { value: "offline", label: "离线" }, { value: "revoked", label: "已撤销" }]} />
      <Button {...actionStyle("outline")} htmlType="button" disabled={pending || loading} onClick={load}>{loading ? "刷新中…" : "刷新目录"}</Button></div>
    {error ? <SectionError message={error} onRetry={load} /> : null}
    {!items ? !error && <SectionSkeleton label="正在加载设备代理" /> :
      <DataTable rows={items.filter(item => `${item.ownerName ?? ""} ${item.ownerUserId} ${item.machineLabel} ${item.id}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
        && (status === "all" || (item.revokedAt ? status === "revoked" : item.online ? status === "online" : status === "offline")))} rowKey={item => item.id} ariaLabel="组织设备代理" emptyState={query || status !== "all" ? <SectionEmpty title="没有匹配的设备代理" message="调整名称或状态筛选后重试。" actionLabel="清除筛选" onAction={() => { setQuery(""); setStatus("all"); }} /> : <SectionEmpty title="本组织尚无设备代理" message="成员完成本机配对后显示在此。" actionLabel={!readOnly && onNavigate ? "前往节点调试配对" : undefined} onAction={() => onNavigate?.("/node-debugging")} />} columns={[
        { key: "owner", header: "所有者", render: item => <span title={item.ownerUserId}>{item.ownerName ?? item.ownerUserId}</span> },
        { key: "machine", header: "机器", render: item => <div className="max-w-64 break-all"><strong>{item.machineLabel}</strong><p className="text-xs text-muted-foreground">{item.id}</p></div> },
        { key: "version", header: "平台 / 版本", render: item => <span>{item.platform} / {item.arch}<br />{item.clientVersion ?? "版本未知"}</span> },
        { key: "state", header: "状态", render: item => item.revokedAt ? "已撤销" : item.online ? "在线" : "离线" },
        { key: "seen", header: "最后活动", render: item => item.lastSeenAt ? formatAbsolute(item.lastSeenAt) : "尚无活动" },
        { key: "revoked", header: "撤销时间", render: item => item.revokedAt ? formatAbsolute(item.revokedAt) : "—" }
      ]} renderRowActions={readOnly ? undefined : item => <div className="flex flex-wrap gap-2">
        {actions.rename ? <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={pending || loading} onClick={() => open(item, "rename")}>更正设备名称</Button> : null}
        {!item.revokedAt ? <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={pending || loading} onClick={() => open(item, "revoke")}>撤销配对</Button> : null}
      </div>} />}
    <ConfirmDialog open={!!selected && !readOnly} title={renaming ? "更正设备名称" : "撤销设备代理配对？"} tone={renaming ? "primary" : "danger"}
      confirmLabel={renaming ? "保存名称" : "撤销配对"} pending={pending} confirmDisabled={!canSubmit} error={mutationError}
      description={renaming
        ? <>更正“{selected?.ownerName ?? selected?.ownerUserId}”名下设备“{selected?.machineLabel}”（{selected?.id}）的显示名称。</>
        : <>将撤销“{selected?.ownerName ?? selected?.ownerUserId}”的“{selected?.machineLabel}”（{selected?.id}）。该电脑的现有连接和凭据将失效，重新使用需由成员重新配对。</>}
      extra={renaming ? <label className="grid gap-2">设备名称<Input data-slot="input" value={value} disabled={pending} onChange={event => setValue(event.target.value)} /></label>
        : <label className="grid gap-2" htmlFor={reasonId}>撤销原因<Input.TextArea id={reasonId} data-slot="textarea" value={value} maxLength={500} disabled={pending} onChange={event => setValue(event.target.value)} /></label>}
      onCancel={() => setSelection(null)} onConfirm={() => void save()} />
  </section></DesignProvider>;
}
