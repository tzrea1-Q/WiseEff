import { useMemo, type ComponentProps } from "react";
import type { DtsConfigSetMemberFile } from "@/application/ports/DtsStructuredRepository";
import { SectionEmpty, SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { ViewSwitch } from "@/components/ui/view-switch";
import type { useWorkbenchEffectiveTopology } from "./useWorkbenchEffectiveTopology";
import { effectiveStructureNodes, WorkbenchEffectiveConfiguration } from "./WorkbenchEffectiveConfiguration";
import { effectiveOverrideTargets, effectivePath, type resolveEffectiveRead } from "./workbenchEffectiveView";
import { WorkbenchStructureTree } from "./WorkbenchStructureTree";

type EffectiveView = {
  effective: ReturnType<typeof useWorkbenchEffectiveTopology>;
  projectId: string;
  search: string;
  onNavigate: (path: string) => void;
  selectScope: (value: string) => void;
};

type NavigationProps = EffectiveView & {
  showScope: boolean;
  requestedProperty: string | null;
  closeInspector: () => void;
};

export function WorkbenchEffectiveNavigation({
  effective, projectId, search, onNavigate, selectScope, showScope, requestedProperty, closeInspector
}: NavigationProps) {
  const { scope, nodePath, summary: { tree } } = effective;
  const nodes = useMemo(() => effectiveStructureNodes(tree?.nodes ?? []), [tree]);
  const selectNode = (node: string, property: string | null = null) => {
    closeInspector();
    onNavigate(effectivePath(projectId, search, scope, { node, property }));
  };
  return <>
    {showScope ? <div className="configuration-workbench__effective-scope">
      <ViewSwitch variant="toggle" ariaLabel="设备树范围" value={scope} onValueChange={selectScope}
        items={[{ value: "managed", label: "本项目纳管参数" }, { value: "full", label: "完整设备树" }]} />
    </div> : null}
    {nodes.length ? <div role="tree" aria-label="生效设备树"><WorkbenchStructureTree nodes={nodes} fileId="effective"
      selectedNodePath={nodePath} selectedPropertyName={requestedProperty} sessionDrafts={{}} ariaLabel="生效节点"
      onSelectNode={selectNode} onSelectProperty={selectNode} showValues includeRoot defaultExpandDepth={3} /></div> : null}
  </>;
}

type PaneProps = EffectiveView & Pick<ComponentProps<typeof WorkbenchEffectiveConfiguration>, "configSetId" | "onPrepareOverride"> & {
  read: ReturnType<typeof resolveEffectiveRead>;
  members: readonly DtsConfigSetMemberFile[];
  requestedNode: string | null;
};

export function WorkbenchEffectivePane({
  effective, projectId, configSetId, search, onNavigate, selectScope, read, members, requestedNode, onPrepareOverride
}: PaneProps) {
  const { summary, node, scope, blockingAncestorPath } = effective;
  const canOverride = Boolean(onPrepareOverride);
  const overrideTargets = useMemo(() => canOverride ? effectiveOverrideTargets(members) : [],
    [members, canOverride]);
  if (read.state === "empty") return <SectionEmpty message={read.message} />;
  if (read.state === "error") return <SectionError message={read.message} onRetry={read.retry} />;
  if (read.state === "loading") return <SectionSkeleton label="正在加载生效配置…" />;
  if (summary.error) return <SectionError message={summary.error} onRetry={summary.retry} />;
  if (!summary.tree) return <SectionSkeleton label="正在加载生效配置…" />;
  const showFull = () => selectScope("full");
  if (!summary.tree.nodes.length) return scope === "managed"
    ? <SectionEmpty title="此修订没有已纳管的设备树参数" message="可以在完整设备树中查看此次修订的其他驱动和属性。"
        actionLabel="查看完整设备树" onAction={showFull} />
    : <SectionEmpty message="当前配置修订没有生效设备树节点。" />;
  if (effective.detailError) return <SectionError message={effective.detailError} onRetry={effective.retryDetail} />;
  if (effective.detailLoading) return <SectionSkeleton label="正在加载节点详情…" />;
  if (effective.missingManagedProperty) return <SectionEmpty message="所选属性不在本项目纳管范围内。"
    actionLabel="查看完整设备树" onAction={showFull} />;
  if (requestedNode && !node) return <SectionEmpty message="所选节点不在当前设备树范围内。"
    actionLabel={scope === "managed" ? "查看完整设备树" : undefined} onAction={showFull} />;
  return <WorkbenchEffectiveConfiguration key={`${summary.key}/${node?.logicalNodeId}`} node={node} scope={scope}
    blockingAncestorPath={blockingAncestorPath} projectId={projectId} configSetId={configSetId}
    revisionId={summary.tree.revisionId} search={search} onNavigate={onNavigate}
    overrideTargets={overrideTargets} onPrepareOverride={onPrepareOverride} />;
}
