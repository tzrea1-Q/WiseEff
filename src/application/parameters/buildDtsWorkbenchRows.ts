import type {
  DtsValue,
  EffectiveTopologyEffect,
  EffectiveTopologyNode,
  IdentityMappingTask,
  ProjectParameterBinding,
  SourceTopologyProperty,
  SourceTopologyNode,
  TopologyView
} from "@/domain/parameter-topology/types";
import type {
  DtsWorkbenchGovernanceState,
  DtsParameterWorkbenchRow
} from "@/domain/parameter-topology/workbenchTypes";
import { nodeTypeKeyForNode, isProvisionalScaffoldingUnclassifiedModuleName, isScaffoldingDriverLabel } from "@/domain/parameter-topology/modulePlacement";
import {
  describeModuleAssignment,
  EMPTY_PARAMETER_MODULE_REGISTRY,
  indexModuleRegistry,
  resolveModulePathNames,
  type ParameterModuleRegistry
} from "@/domain/parameter-topology/moduleRegistry";
import { isParameterSurfaceRow } from "@/domain/parameter-topology/parameterSurface";
import { DRIVER_DEFAULT_LABEL } from "@/domain/parameter-topology/formatDtsRawValueForUi";

export type BuildDtsWorkbenchRowsInput = {
  projectId: string;
  configRevisionId: string;
  view: TopologyView;
  bindings: ProjectParameterBinding[];
  sourceNodes?: SourceTopologyNode[];
  effectiveNodes: EffectiveTopologyNode[];
  mappingTasks: IdentityMappingTask[];
  /** Admin-maintained module registry; falls back to driver grouping when absent. */
  moduleRegistry?: ParameterModuleRegistry;
  /** When false (default), drop structural/scaffolding DTS properties from the workbench list. */
  includeNonSurface?: boolean;
};

function nodeSegment(node: { name: string; unitAddress?: string }): string {
  return `${node.name}${node.unitAddress ? `@${node.unitAddress}` : ""}`;
}

function buildParentPath<T extends { id: string; name: string; unitAddress?: string }>(
  node: T | undefined,
  getParentId: (node: T) => string | null,
  nodesById: Map<string, T>
): string | null {
  if (!node) return null;

  const segments: string[] = [];
  const visited = new Set<string>();
  let current: T | undefined = node;
  while (current) {
    if (visited.has(current.id)) return null;
    visited.add(current.id);
    if (current.name !== "/") segments.unshift(nodeSegment(current));

    const parentId = getParentId(current);
    if (parentId === null) return segments.length > 0 ? `/${segments.join("/")}` : "/";
    current = nodesById.get(parentId);
    if (!current) return null;
  }
  return null;
}

function summarizeDtsValue(value: DtsValue): string {
  switch (value.kind) {
    case "boolean":
      return "boolean";
    case "empty":
      return "empty property";
    case "strings":
      return `${value.values.length === 1 ? "string" : "string-list"} · ${value.values.length} ${
        value.values.length === 1 ? "item" : "items"
      }`;
    case "bytes":
      return `byte-array · ${value.values.length} bytes`;
    case "mixed":
      return `mixed · ${value.segments.length} ${value.segments.length === 1 ? "segment" : "segments"}`;
    case "cells": {
      const kind = value.groups.some((group) => group.some((cell) => cell.kind === "phandle"))
        ? "phandle-list"
        : "cell-array";
      const groupSizes = [...new Set(value.groups.map((group) => group.length))];
      if (value.groups.length === 1) {
        const cellCount = value.groups[0]?.length ?? 0;
        return `${kind} · ${value.bits} bit · ${cellCount} ${cellCount === 1 ? "cell" : "cells"}`;
      }
      const cellsPerGroup = groupSizes.length === 0 ? "0" : groupSizes.join("/");
      return `${kind} · ${value.bits} bit · ${value.groups.length} groups · ${cellsPerGroup} cells per group`;
    }
  }
}

const isDtsBinding = (
  binding: ProjectParameterBinding
): binding is ProjectParameterBinding & { effectiveValue: DtsValue } =>
  binding.effectiveValue.kind !== "json";

/**
 * User-facing governance badge for the parameter workbench.
 *
 * - `blocked`: schema invalid or policy fail — actionable blockers.
 * - `attention`: open identity-mapping tasks only — actionable triage.
 * - `valid`: everything else, including provisional-surface `unreviewed`
 *   (no compatible / no releasable schema match). That state is Admin spec-
 *   governance signal (SpecReviewQueue), not a per-row user "待处理" item.
 *   Elevating it after retiring synthetic-base DTS flooded the module navigator
 *   with false attention for every self-anchored overlay fragment.
 */
function resolveGovernanceState(
  binding: ProjectParameterBinding,
  mappingOpen: boolean
): DtsWorkbenchGovernanceState {
  if (binding.schemaState === "invalid" || binding.policyState === "fail") return "blocked";
  if (mappingOpen) return "attention";
  return "valid";
}

type SourcePropertyIndex = {
  byId: Map<string, SourceTopologyProperty>;
  latestByName: Map<string, SourceTopologyProperty>;
};

function indexSourceProperties(nodes: SourceTopologyNode[]): Map<string, SourcePropertyIndex> {
  return new Map(
    nodes.map((node) => {
      const byId = new Map<string, SourceTopologyProperty>();
      const latestByName = new Map<string, SourceTopologyProperty>();
      for (const property of node.properties) {
        byId.set(property.id, property);
        const latest = latestByName.get(property.propertyName);
        if (!latest || property.sourceOrder > latest.sourceOrder) {
          latestByName.set(property.propertyName, property);
        }
      }
      return [node.id, { byId, latestByName }];
    })
  );
}

function indexPropertyEffects(
  nodes: EffectiveTopologyNode[]
): Map<string, Map<string, EffectiveTopologyEffect[]>> {
  const result = new Map<string, Map<string, EffectiveTopologyEffect[]>>();
  for (const node of nodes) {
    const byProperty = new Map<string, EffectiveTopologyEffect[]>();
    for (const effect of node.effects) {
      if (!effect.propertyName) continue;
      const propertyEffects = byProperty.get(effect.propertyName) ?? [];
      propertyEffects.push(effect);
      byProperty.set(effect.propertyName, propertyEffects);
    }
    for (const propertyEffects of byProperty.values()) {
      propertyEffects.sort((left, right) => left.sourceOrder - right.sourceOrder);
    }
    result.set(node.logicalNodeId, byProperty);
  }
  return result;
}

function latestSource(
  binding: ProjectParameterBinding,
  effects: EffectiveTopologyEffect[],
  sourceById: Map<string, SourceTopologyNode>,
  sourcePropertiesByNodeId: Map<string, SourcePropertyIndex>
): { node: SourceTopologyNode | undefined; line: number | null } {
  const effect = effects.at(-1);
  const node = effect?.nodeOccurrenceId ? sourceById.get(effect.nodeOccurrenceId) : undefined;
  if (!node) return { node: undefined, line: null };

  const propertyIndex = sourcePropertiesByNodeId.get(node.id);
  const property = effect?.propertyOccurrenceId ? propertyIndex?.byId.get(effect.propertyOccurrenceId) : undefined;
  const fallbackProperty = propertyIndex?.latestByName.get(binding.propertyKey);
  return { node, line: property?.startLine ?? fallbackProperty?.startLine ?? null };
}

function indexOpenMappingLogicalIds(
  projectId: string,
  configRevisionId: string,
  tasks: IdentityMappingTask[]
): Set<string> {
  const result = new Set<string>();
  for (const task of tasks) {
    if (
      task.status !== "open" ||
      task.projectId !== projectId ||
      task.configRevisionId !== configRevisionId
    ) {
      continue;
    }
    if (task.previousLogicalNodeId) result.add(task.previousLogicalNodeId);
    for (const candidateLogicalNodeId of task.candidateLogicalNodeIds) {
      result.add(candidateLogicalNodeId);
    }
  }
  return result;
}

function buildSearchText(parts: Array<string | number | null | undefined>): string {
  return parts
    .filter((part): part is string | number => part !== null && part !== undefined && part !== "")
    .join(" ")
    .toLocaleLowerCase();
}

/**
 * Converts authoritative semantic bindings into display rows without deriving identity from paths.
 */
export function buildDtsWorkbenchRows({
  projectId,
  configRevisionId,
  view,
  bindings,
  sourceNodes = [],
  effectiveNodes,
  mappingTasks,
  moduleRegistry = EMPTY_PARAMETER_MODULE_REGISTRY,
  includeNonSurface = false
}: BuildDtsWorkbenchRowsInput): DtsParameterWorkbenchRow[] {
  const sourceById = new Map(sourceNodes.map((node) => [node.id, node]));
  const effectiveByLogicalId = new Map(effectiveNodes.map((node) => [node.logicalNodeId, node]));
  const sourcePropertiesByNodeId = indexSourceProperties(sourceNodes);
  const propertyEffectsByLogicalId = indexPropertyEffects(effectiveNodes);
  const openMappingLogicalIds = indexOpenMappingLogicalIds(projectId, configRevisionId, mappingTasks);
  const moduleIndex = indexModuleRegistry(moduleRegistry);

  const rows = bindings.filter(isDtsBinding).map((binding) => {
    const effectiveNode = binding.logicalNodeId
      ? effectiveByLogicalId.get(binding.logicalNodeId)
      : undefined;
    const effects = binding.logicalNodeId
      ? propertyEffectsByLogicalId.get(binding.logicalNodeId)?.get(binding.propertyKey) ?? []
      : [];
    const source = latestSource(binding, effects, sourceById, sourcePropertiesByNodeId);
    const finalEffect = effects.at(-1);
    const sourcePath = finalEffect?.source?.nodePath ?? buildParentPath(source.node, (node) => node.parentOccurrenceId, sourceById);
    const sourceFileName = finalEffect?.source?.sourceName ?? source.node?.fileName ?? null;
    const sourceLine = finalEffect?.source?.startLine ?? source.line;
    const sourceOccurrenceId = finalEffect?.nodeOccurrenceId ?? source.node?.id ?? null;
    const effectivePath = buildParentPath(
      effectiveNode,
      (node) => node.parentLogicalNodeId,
      effectiveByLogicalId
    );
    const topologyPath = view === "source" ? sourcePath : effectivePath;
    const topologyNodeId = view === "source" ? sourceOccurrenceId : effectiveNode?.id ?? null;
    const unitAddress =
      (view === "source" ? source.node?.unitAddress : effectiveNode?.unitAddress) ??
      effectiveNode?.unitAddress ??
      source.node?.unitAddress ??
      null;
    const valueShapeSummary = binding.usesDriverDefault
      ? `${DRIVER_DEFAULT_LABEL} · 未配置 · default · ${binding.driverDefaultShape ?? "DTS"}`
      : summarizeDtsValue(binding.effectiveValue);
    const mappingOpen = binding.logicalNodeId ? openMappingLogicalIds.has(binding.logicalNodeId) : false;
    const governanceState = resolveGovernanceState(binding, mappingOpen);
    // Phase 2 §5.1: the persisted binding.moduleId is the browse source of truth — never
    // substitute a different module derived from mapping rules at read time.
    const moduleAssignment = describeModuleAssignment(
      binding.moduleId,
      {
        driverModule: binding.driverModule,
        compatible: effectiveNode?.compatible ?? null,
        nodeType: binding.instanceName ? nodeTypeKeyForNode({ name: binding.instanceName }) : null
      },
      moduleRegistry,
      moduleIndex
    );
    const modulePath = resolveModulePathNames(
      moduleAssignment.moduleId,
      moduleAssignment.moduleName,
      moduleRegistry,
      moduleIndex.byId
    );

    const nodeEnablement = effectiveNode?.enablement ?? null;
    let nodeEnablementNotice: string | null = null;
    if (nodeEnablement && !nodeEnablement.selfEnabled) {
      nodeEnablementNotice =
        nodeEnablement.override === "nonstandard"
          ? `所属节点启用状态为非标准取值（${nodeEnablement.rawToken ?? "?"}），此参数不生效`
          : "所属节点已禁用，此参数不生效";
    } else if (nodeEnablement && !nodeEnablement.reachable && nodeEnablement.blockingAncestorLabel) {
      nodeEnablementNotice = `所属节点不可达（阻断点：${nodeEnablement.blockingAncestorLabel}），此参数不生效`;
    }

    return {
      bindingId: binding.id,
      ...(binding.usesDriverDefault ? { usesDriverDefault: true, driverDefaultShape: binding.driverDefaultShape } : {}),
      parameterSpecId: binding.parameterSpecId,
      parameterSpecVersionId: binding.parameterSpecVersionId,
      definitionId: binding.definitionId ?? binding.parameterSpecId,
      effectiveRevisionId:
        binding.effectiveRevisionId ?? binding.definitionRevisionId ?? binding.parameterSpecVersionId,
      logicalNodeId: binding.logicalNodeId,
      propertyKey: binding.propertyKey,
      displayName: binding.displayName?.trim() || null,
      currentDisplayName: binding.currentDisplayName?.trim() || null,
      description: binding.description?.trim() || null,
      documentation: binding.documentation?.trim() || null,
      driverModule: binding.driverModule,
      compatible: effectiveNode?.compatible ?? null,
      instanceName: binding.instanceName,
      moduleId: moduleAssignment.moduleId,
      moduleName: moduleAssignment.moduleName,
      modulePath,
      importance: moduleAssignment.importance,
      moduleSortOrder: moduleAssignment.sortOrder,
      moduleMapped: moduleAssignment.mapped,
      unitAddress,
      topologyPath,
      topologyNodeId,
      sourceOccurrenceId,
      sourceFileName,
      sourceNodePath: sourcePath,
      sourceLine,
      rawValue: binding.rawValue,
      effectiveValue: binding.effectiveValue,
      valueShapeSummary,
      schemaState: binding.schemaState,
      policyState: binding.policyState,
      mappingOpen,
      governanceState,
      effects,
      searchText: buildSearchText([
        binding.propertyKey,
        binding.displayName,
        binding.currentDisplayName,
        binding.description,
        binding.documentation,
        moduleAssignment.moduleName,
        ...modulePath,
        binding.driverModule,
        effectiveNode?.compatible,
        binding.instanceName,
        unitAddress,
        topologyPath,
        sourcePath,
        sourceFileName,
        sourceLine,
        binding.rawValue,
        valueShapeSummary,
        binding.schemaState,
        binding.policyState,
        governanceState,
        nodeEnablementNotice
      ]),
      view,
      nodeEnablement,
      nodeEnablementNotice
    };
  });

  if (includeNonSurface) {
    return rows;
  }

  return rows.filter((row) => {
    if (
      isProvisionalScaffoldingUnclassifiedModuleName(row.moduleName) ||
      isScaffoldingDriverLabel(row.compatible) ||
      isScaffoldingDriverLabel(row.driverModule)
    ) {
      return false;
    }
    const locator = row.topologyPath ?? row.sourceNodePath;
    return isParameterSurfaceRow({
      propertyKey: row.propertyKey,
      locator,
      compatible: row.compatible,
      driverModule: row.driverModule,
      moduleName: row.moduleName
    });
  });
}
