import { useEffect, useRef, useState } from "react";
import { SelectControl } from "@/components/common/SelectControl";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { presentError } from "@/infrastructure/http/presentError";
import type { ProjectIncludeResolution } from "@wiseeff/dto-schemas";
import { WorkbenchIncludeResolutions } from "./WorkbenchIncludeResolutions";
import type { ConfigRevisionStatus } from "@/domain/parameter-topology/types";
import {
  presentRevisionValidation,
  type ConfigRevisionGateSnapshot
} from "@/application/project-configuration/configRevisionGateSession";

const STATUS_LABELS: Record<ConfigRevisionStatus, string> = {
  draft: "草稿",
  resolving: "解析中",
  needs_mapping: "待节点对应",
  invalid: "无效",
  resolved: "已解析",
  validated: "已校验",
  validation_failed: "校验失败",
  compiled: "已编译",
  pending_approval: "待审批"
};

export function configRevisionOptionLabel(revisionNumber: number, status: ConfigRevisionStatus): string {
  return `修订 ${revisionNumber} · ${STATUS_LABELS[status]}`;
}

export type WorkbenchRevisionGateProps = {
  snapshot: ConfigRevisionGateSnapshot;
  canAdmin: boolean;
  onSelect: (revisionId: string) => void;
  onValidate: () => void;
  onRetry: () => void;
  readIncludeSources?: (id: string) => Promise<ProjectIncludeResolution[] | null>;
  organizationId?: string;
};

function RevisionIncludes({id, read, organizationId}: {id:string; read:NonNullable<WorkbenchRevisionGateProps["readIncludeSources"]>; organizationId?:string}) {
  const [items,setItems] = useState<ProjectIncludeResolution[] | null>();
  const [error,setError] = useState(""), [loading,setLoading] = useState(false);
  const mounted = useRef(true), busy = useRef(false);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  async function load() {
    if (busy.current) return;
    busy.current = true; setLoading(true); setError("");
    try {
      const result = await read(id);
      if (mounted.current) setItems(result);
    } catch (cause) {if (mounted.current) setError(presentError(cause, "无法读取该修订固定的引用来源。"));}
    finally {busy.current = false; if (mounted.current) setLoading(false);}
  }
  if (items === null) return <p>此历史修订未记录逐条 include 的来源。</p>;
  if (items) return <WorkbenchIncludeResolutions items={items} expanded organizationId={organizationId} />;
  return <div>{error && <p role="alert">{error}</p>}
    <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={loading} onClick={() => void load()}>{loading ? "正在读取来源…" : "查看修订引用来源"}</Button>
  </div>;
}

export function WorkbenchRevisionGate({
  snapshot,
  canAdmin,
  onSelect,
  onValidate,
  onRetry,
  readIncludeSources, organizationId
}: WorkbenchRevisionGateProps) {
  const presented = presentRevisionValidation(snapshot.lastRun);
  const selected = snapshot.revisions.find(revision => revision.id === snapshot.selectedRevisionId);
  const empty = !snapshot.loading && snapshot.revisions.length === 0 && !snapshot.error;
  const validateDisabledReason = !canAdmin
    ? "仅管理员可以校验配置修订。"
    : snapshot.loading
      ? "配置修订仍在加载。"
      : snapshot.validating
        ? "正在校验配置修订。"
        : !snapshot.selectedRevisionId
          ? "请先选择配置修订。"
          : undefined;
  const validateDisabled = Boolean(validateDisabledReason);

  return (
    <DesignProvider><section className="configuration-workbench__revision-gate" aria-label="配置修订门禁">
      <header className="configuration-workbench__revision-gate-header">
        <strong>配置修订</strong>
        {snapshot.loading ? <span role="status">加载中…</span> : null}
      </header>

      {snapshot.error ? (
        <p role="alert">
          {snapshot.error}
          <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={onRetry}>
            重试
          </Button>
        </p>
      ) : null}

      {empty ? (
        <p role="status">尚无配置修订。添加来源文件并完成解析后，可在这里校验。</p>
      ) : snapshot.revisions.length > 1 ? (
        <label>
          <span className="sr-only">配置修订</span>
          <SelectControl
            ariaLabel="配置修订"
            value={snapshot.selectedRevisionId ?? ""}
            disabled={snapshot.loading}
            onValueChange={(value) => {
              if (value) onSelect(value);
            }}
            options={snapshot.revisions.map((revision) => ({
              value: revision.id,
              label: configRevisionOptionLabel(revision.revisionNumber, revision.status)
            }))}
          />
        </label>
      ) : snapshot.revisions[0] ? (
        <p>{configRevisionOptionLabel(snapshot.revisions[0].revisionNumber, snapshot.revisions[0].status)}</p>
      ) : null}

      {selected?.platformVersionId && <p>固定平台版本：<code>{selected.platformVersionId}</code></p>}
      {selected?.platformVersionId && readIncludeSources && <RevisionIncludes key={selected.id} id={selected.id} read={readIncludeSources} organizationId={organizationId} />}
      <div className="configuration-workbench__revision-gate-actions">
        <Button
          {...actionStyle("outline", "sm")}
          htmlType="button"
          disabled={validateDisabled}
          title={validateDisabledReason}
          onClick={onValidate}
        >
          {snapshot.validating ? "校验中…" : "校验修订"}
        </Button>
      </div>

      {snapshot.actionError ? <p role="alert">{snapshot.actionError}</p> : null}
      {presented ? (
        <p role="status" data-tone={presented.tone}>
          {presented.summary}
        </p>
      ) : null}
    </section></DesignProvider>
  );
}
