import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useRef, useState } from "react";
import type { ApiClient } from "@/infrastructure/http/apiClient";
import { withOrganizationScope } from "@/infrastructure/http/organizationScope";

export function WorkbenchDriverDiscovery({ api, projectId, configSetId, revisionId, organizationId }: {
  api: ApiClient; projectId: string; configSetId: string; revisionId: string; organizationId?: string;
}) {
  const pending = useRef(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{candidateCount: number; newEvidenceCount: number} | null>(null);
  const [error, setError] = useState("");
  async function discover() {
    if (pending.current) return;
    pending.current = true;
    setRunning(true);
    setResult(null);
    setError("");
    try {
      const path = `/api/v2/projects/${encodeURIComponent(projectId)}/config-sets/${encodeURIComponent(configSetId)}/revisions/${encodeURIComponent(revisionId)}/driver-discovery`;
      const { item } = await api.post<{ item: { candidateCount: number; newEvidenceCount: number } }>(withOrganizationScope(path, organizationId), {});
      setResult(item);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "发现未登记驱动失败，请重试。");
    } finally {
      pending.current = false;
      setRunning(false);
    }
  }
  return <DesignProvider><div className="configuration-workbench__discovery">
    <Button {...actionStyle("outline")} htmlType="button" disabled={running} onClick={() => void discover()}>
      {running ? "正在发现…" : "发现未登记驱动"}
    </Button>
    {result ? <span role="status">发现 {result.candidateCount} 条未登记驱动或子节点证据，本次新增 {result.newEvidenceCount} 条。</span> : null}
    {result && result.candidateCount > 0
      ? <a href={withOrganizationScope("/parameter-admin/specs?review=open", organizationId)}>查看复核队列</a> : null}
    {error ? <span role="alert">{error}</span> : null}
  </div></DesignProvider>;
}
