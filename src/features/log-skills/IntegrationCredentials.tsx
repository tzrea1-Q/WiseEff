import { useScopeKey } from "@/hooks/useScopeKey";
import { Button, Checkbox, Input, Tag } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useEffect, useId, useRef, useState } from "react";
import { DataTable } from "@/components/admin/DataTable";
import { ModalDialog } from "@/components/common/ModalDialog";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { RowActionMenu } from "@/components/common/RowActionMenu";
import { SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { SelectControl } from "@/components/common/SelectControl";
import { SearchField } from "@/components/common/SearchField";
import { formatAbsolute } from "@/domain/format/formatDateTime";
import { presentError } from "@/infrastructure/http/presentError";
import type { SectionProps } from "./SkillWorkspace";
import type { IntegrationCredential, IntegrationCredentialSecret } from "./types";
import "./skill-workspace.css";

const ignoreBusyChange = (_busy: boolean) => {};
type CredentialsProps = Pick<SectionProps, "repository" | "apiMode" | "canEdit" | "disabled"> & Partial<Pick<SectionProps, "skill" | "onBusyChange">> & { canView?: boolean };

export function IntegrationCredentials(props: CredentialsProps) {
  const scope = useScopeKey(props.skill?.id, props.repository, props.apiMode, props.canEdit, props.canView ?? props.canEdit);
  return <CredentialManager key={scope} {...props} />;
}

function CredentialManager({ skill, repository, apiMode, canEdit, canView = canEdit, disabled, onBusyChange = ignoreBusyChange }: CredentialsProps) {
  const [items, setItems] = useState<IntegrationCredential[]>([]);
  const [loading, setLoading] = useState(Boolean(apiMode && canView && repository?.listIntegrationCredentials));
  const [loadError, setLoadError] = useState("");
  const [query, setQuery] = useState(""), [statusFilter, setStatusFilter] = useState("all");
  const [reload, setReload] = useState(0);
  const [issuing, setIssuing] = useState(false);
  const [name, setName] = useState("");
  const [bound, setBound] = useState(Boolean(skill));
  const [skillFilter, setSkillFilter] = useState("all");
  const [action, setAction] = useState<{ kind: "rename" | "rotate" | "revoke"; item: IntegrationCredential } | null>(null);
  const [reveal, setReveal] = useState<IntegrationCredentialSecret | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const tokenId = useId();
  useEffect(() => {
    onBusyChange(pending || !!reveal);
    return () => onBusyChange(false);
  }, [onBusyChange, pending, reveal]);
  useEffect(() => {
    if (!apiMode || !canView || !repository?.listIntegrationCredentials) return;
    let active = true;
    void repository.listIntegrationCredentials().then((next) => {
      if (active) { setItems(next); setLoading(false); }
    }).catch((failure: unknown) => { if (active) { setLoadError(presentError(failure, "无法加载集成凭据，请重试。")); setLoading(false); } });
    return () => { active = false; };
  }, [apiMode, canView, repository, reload]);
  const retry = () => {
    setLoading(true);
    setLoadError("");
    setReload((value) => value + 1);
  };
  const save = async () => {
    if (pending || !canEdit || disabled || ((!action || action.kind === "rename") && !name.trim())) return;
    setPending(true); setError("");
    try {
      if (action?.kind === "rename" || action?.kind === "revoke") {
        const item = action.kind === "rename" ? await repository!.renameIntegrationCredential!(action.item.id, name.trim())
          : await repository!.revokeIntegrationCredential!(action.item.id);
        setItems((previous) => previous.map((old) => old.id === item.id ? item : old));
      } else {
        const result = action ? await repository!.rotateIntegrationCredential!(action.item.id)
          : await repository!.issueIntegrationCredential!({ name: name.trim(), skillId: bound && skill ? skill.id : null });
        setItems((previous) => [result.item, ...previous.filter((old) => old.id !== result.item.id)]);
        setCopyStatus(""); setReveal(result);
      }
      setAction(null); setIssuing(false);
    } catch (failure) { setError(presentError(failure, "操作失败，请重试。")); }
    finally { setPending(false); }
  };
  const supported = !!repository?.listIntegrationCredentials && !!repository.issueIntegrationCredential && !!repository.rotateIntegrationCredential && !!repository.revokeIntegrationCredential;
  const renaming = action?.kind === "rename";
  const closeNameDialog = () => { setAction(null); setIssuing(false); };
  return <DesignProvider><section aria-label="集成凭据">
    {skill ? <h3>集成凭据</h3> : null}
    <div className="skill-credential-toolbar">
      <p>凭据仅能上传日志及读取自身创建的记录、报告和文件。{skill ? "默认绑定当前技能；归档技能会撤销绑定的凭据。" : "此处签发未绑定技能的组织凭据；绑定凭据可在相应技能的集成页签发。"}</p>
      {apiMode && canEdit && supported ? <Button {...actionStyle("primary")} htmlType="button" disabled={disabled || loading || Boolean(loadError)} onClick={() => { setName(""); setBound(Boolean(skill)); setError(""); setIssuing(true); }}>签发凭据</Button> : null}
    </div>
    {!apiMode || !canView ? <p>{apiMode ? "查看集成凭据需要技能管理权限。" : "请在 API 模式下管理集成凭据。"}</p>
      : !repository?.listIntegrationCredentials ? <p>当前无法查看集成凭据。</p> : <>
        {!canEdit ? <p>当前仅可查看集成凭据。</p> : null}
        <div className="skill-integration-actions"><SearchField ariaLabel="搜索集成凭据" placeholder="搜索凭据名称或技能" value={query} onValueChange={setQuery} />
          {!skill ? <SelectControl ariaLabel="筛选绑定技能" value={skillFilter} onValueChange={setSkillFilter} disabled={pending || loading} options={[
            { value: "all", label: "全部技能" }, { value: "unbound", label: "未绑定技能" },
            ...Array.from(new Map(items.filter(item => item.skillId).map(item => [item.skillId!, { value: item.skillId!, label: item.skillName ?? item.skillId! }])).values())
          ]} /> : null}
          <SelectControl ariaLabel="筛选凭据状态" value={statusFilter} onValueChange={setStatusFilter} options={[{ value: "all", label: "全部状态" }, { value: "active", label: "有效" }, { value: "revoked", label: "已撤销" }]} />
        </div>
        {loading ? <SectionSkeleton label="正在加载集成凭据" /> : loadError ? <SectionError message={loadError} onRetry={retry} />
          : <DataTable fluid ariaLabel="集成凭据列表" rows={items.filter((item) => (skill ? !item.skillId || item.skillId === skill.id : skillFilter === "all" || (skillFilter === "unbound" ? !item.skillId : item.skillId === skillFilter))
            && (statusFilter === "all" || item.status === statusFilter) && `${item.name} ${item.skillName ?? ""}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
            .sort((a, b) => Number(b.status === "active") - Number(a.status === "active") || Date.parse(b.createdAt) - Date.parse(a.createdAt))}
            rowKey={(item) => item.id} tableClassName="table-fixed" emptyMessage={query || statusFilter !== "all" || skillFilter !== "all" ? "没有符合筛选条件的集成凭据。" : "尚无集成凭据。"} columns={[
            { key: "name", header: "名称", className: "px-2", render: (item) => <><span className="block truncate" title={item.name}>{item.name}</span>
              <span className="block break-words text-xs text-muted-foreground">{item.skillId ? `绑定：${item.skillName ?? skill?.name ?? item.skillId}` : "未绑定"} · <time className="whitespace-nowrap" dateTime={item.createdAt} title={formatAbsolute(item.createdAt)}>创建于 {formatAbsolute(item.createdAt)}</time></span></> },
            { key: "status", header: "状态", widthClass: "w-20", className: "px-2", render: (item) => <Tag data-slot="badge" data-variant="outline" className={item.status === "active" ? "text-[var(--success)] bg-[var(--success-soft)]" : "text-muted-foreground bg-muted"}>{item.status === "active" ? "有效" : "已撤销"}</Tag> },
            { key: "used", header: "最近使用", widthClass: "w-44", className: "px-2 whitespace-nowrap", render: (item) => item.lastUsedAt ? <time dateTime={item.lastUsedAt} title={formatAbsolute(item.lastUsedAt)}>{formatAbsolute(item.lastUsedAt)}</time> : "尚未使用" },
            { key: "actions", header: "操作", widthClass: "w-24", className: "px-2", render: (item) => {
              const lifecycleActions = supported && item.status === "active" ? (["rotate", "revoke"] as const).map((kind) => ({ id: kind, label: kind === "rotate" ? "轮换" : "撤销", destructive: true as const, disabled,
                onRequestConfirmation: () => { setError(""); setAction({ kind, item }); } })) : [];
              const renameActions = repository.renameIntegrationCredential ? [{ id: "rename", label: "更正名称", disabled, onSelect: () => {
                setError(""); setName(item.name); setAction({ kind: "rename", item });
              } }] : [];
              return canEdit && (lifecycleActions.length || renameActions.length) ? <RowActionMenu label={`凭据 ${item.name}`} items={[...renameActions, ...lifecycleActions]} /> : <span className="text-muted-foreground">—</span>;
            } }
          ]} />}
      </>}
    <ModalDialog open={(issuing || renaming) && canEdit} initialFocusRef={nameRef} onDismiss={pending ? undefined : closeNameDialog} className="skill-publish-dialog">
      {({ titleId }) => <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void save(); }}><h2 id={titleId}>{renaming ? "更正集成凭据名称" : "签发集成凭据"}</h2><label>凭据名称<Input ref={(control) => { nameRef.current = control?.input ?? null; }} value={name} maxLength={120} disabled={pending} onChange={(event) => setName(event.target.value)} /></label>
        {renaming ? <p>新名称仅用于显示，已有调用可继续使用原密钥。</p> : <>
          {skill ? <Checkbox className="skill-credential-checkbox" checked={bound} disabled={pending} onChange={(event) => setBound(event.target.checked)}>绑定到当前技能</Checkbox> : null}
          {!bound ? <p>未绑定凭据可向本组织的其他技能上传日志。</p> : null}
        </>}
        {error ? <p role="alert" className="skill-field-error">{error}</p> : null}
        <div className="dialog-actions"><Button {...actionStyle("outline")} htmlType="button" disabled={pending} onClick={closeNameDialog}>取消</Button><Button {...actionStyle("primary")} htmlType="submit" disabled={disabled || pending || !name.trim() || (renaming && name.trim() === action.item.name)}>{renaming ? "保存名称" : "签发"}</Button></div></form>}
    </ModalDialog>
    <ConfirmDialog open={!!action && !renaming && canEdit} title={action?.kind === "rotate" ? "轮换集成凭据" : "撤销集成凭据"}
      description={action?.kind === "rotate" ? `轮换「${action.item.name}」后，旧密钥立即失效。请更新调用方。` : `撤销「${action?.item.name ?? ""}」后，该凭据立即失效且无法恢复。`}
      confirmLabel={action?.kind === "rotate" ? "轮换凭据" : "撤销凭据"} tone="danger" pending={pending} error={error}
      onConfirm={() => void save()} onCancel={() => setAction(null)} />
    <ModalDialog open={!!reveal} onDismiss={() => setReveal(null)} className="skill-publish-dialog" describedBy>
      {({ titleId, descriptionId }) => <><h2 id={titleId}>保存集成凭据</h2><p id={descriptionId}>密钥仅显示一次。请保存到安全的密钥管理工具，不要写入日志或代码仓库。</p>
        <div className="grid gap-2"><label htmlFor={tokenId}>集成凭据</label><div className="skill-credential-secret">
          <Input id={tokenId} readOnly value={reveal?.token ?? ""} autoComplete="off" spellCheck={false} />
          <Button {...actionStyle("outline")} htmlType="button" onClick={() => { void navigator.clipboard.writeText(reveal?.token ?? "").then(() => setCopyStatus("已复制密钥"), () => setCopyStatus("复制失败，请手动复制。")); }}>复制密钥</Button>
        </div>{copyStatus ? <p role="status" className="text-xs text-muted-foreground">{copyStatus}</p> : null}</div>
        <div className="dialog-actions"><Button {...actionStyle("primary")} htmlType="button" onClick={() => setReveal(null)}>完成</Button></div></>}
    </ModalDialog>
  </section></DesignProvider>;
}
