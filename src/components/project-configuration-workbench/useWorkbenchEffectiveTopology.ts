import { useEffect, useMemo, useState } from "react";
import type { ParameterTopologyRepository } from "@/application/ports/ParameterTopologyRepository";
import type { TopologyTree } from "@/domain/parameter-topology/types";
import { useScopeKey } from "@/hooks/useScopeKey";
import { presentError } from "@/infrastructure/http/presentError";

type EffectiveTree = Extract<TopologyTree, { view: "effective" }>;
type TreeScope = "managed" | "full";
type ReadContext = {
  repository?: Pick<ParameterTopologyRepository, "getTopology">;
  projectId: string;
  configSetId?: string;
  revisionId: string | null;
  principal: string;
};

function useEffectiveRead({ repository, projectId, configSetId, revisionId, session }: ReadContext & { session: number },
  scope: TreeScope, enabled: boolean, logicalNodeId?: string) {
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([session, scope, logicalNodeId, attempt]);
  const [result, setResult] = useState<{ key: string; tree?: EffectiveTree; error?: string }>();
  if (result && (!enabled || result.key !== key)) setResult(undefined);
  useEffect(() => {
    if (!enabled || !repository || !configSetId || !revisionId) return;
    let active = true;
    const options = logicalNodeId ? { scope, logicalNodeId } : { scope };
    void repository.getTopology(projectId, configSetId, revisionId, "effective", options).then(tree => {
      if (tree.view !== "effective" || tree.projectId !== projectId || tree.configSetId !== configSetId || tree.revisionId !== revisionId) {
        throw new Error("读取结果与当前配置修订不一致，请重试。");
      }
      if (logicalNodeId && (tree.nodes.length !== 1 || tree.nodes[0]?.logicalNodeId !== logicalNodeId)) {
        throw new Error("读取结果与所选节点不一致，请重试。");
      }
      if (active) setResult({ key, tree });
    }).catch(cause => {
      if (active) setResult({ key, error: presentError(cause, logicalNodeId ? "节点详情加载失败。" : "生效配置加载失败。") });
    });
    return () => { active = false; };
  }, [configSetId, enabled, key, logicalNodeId, projectId, repository, revisionId, scope]);

  return { key, tree: enabled && result?.key === key ? result.tree : undefined,
    error: enabled && result?.key === key ? result.error : undefined, retry: () => setAttempt(count => count + 1) };
}

export function useWorkbenchEffectiveTopology(input: ReadContext, requestedScope: string | null,
  requestedNode: string | null, requestedProperty: string | null, legacyNodeLink: boolean) {
  const session = useScopeKey(input.repository, input.principal, input.projectId, input.configSetId, input.revisionId);
  const context = { ...input, session };
  const managed = useEffectiveRead(context, "managed", requestedScope !== "full");
  const managedSelection = useMemo(() => requestedNode === null ? undefined
    : managed.tree?.nodes.find(node => node.locator === requestedNode), [managed.tree, requestedNode]);
  // Links created before scopes existed address the complete tree. Resolve them in the
  // managed projection first, and load the full tree only if their target is missing.
  const missingProperty = useMemo(() => !!requestedNode && !!requestedProperty && !!managedSelection &&
    !managedSelection.effects.some(effect => effect.propertyName === requestedProperty), [managedSelection, requestedNode, requestedProperty]);
  const missingLegacyTarget = legacyNodeLink && !!managed.tree && (!requestedNode || !managedSelection || !managedSelection.effects.length || missingProperty);
  const scope: TreeScope = requestedScope === "full" || missingLegacyTarget ? "full" : "managed";
  const complete = useEffectiveRead(context, "full", scope === "full");
  const summary = scope === "full" ? complete : managed;
  const selection = useMemo(() => {
    if (scope === "managed") return managedSelection;
    const nodes = complete.tree?.nodes;
    if (requestedNode !== null) return nodes?.find(node => node.locator === requestedNode);
    return nodes?.find(node => node.locator !== "/") ?? nodes?.[0];
  }, [complete.tree, managedSelection, requestedNode, scope]);
  const nodePath = requestedNode ?? (scope === "full" ? selection?.locator ?? "/" : null);
  const needsDetail = scope === "managed" && !missingProperty && !!selection?.effects.length;
  const detail = useEffectiveRead(context, "managed", needsDetail, selection?.logicalNodeId);
  const node = (needsDetail ? detail.tree?.nodes[0] : selection) ?? null;
  const blockingId = node?.enablement?.blockingAncestorId;
  const blockingAncestorPath = useMemo(() => blockingId == null ? undefined
    : summary.tree?.nodes.find(ancestor => ancestor.logicalNodeId === blockingId)?.locator, [blockingId, summary.tree]);
  return {
    scope, summary, nodePath, missingManagedProperty: scope === "managed" && missingProperty,
    node, blockingAncestorPath,
    detailLoading: needsDetail && !detail.tree && !detail.error, detailError: detail.error, retryDetail: detail.retry
  };
}
