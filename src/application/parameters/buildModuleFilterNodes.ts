import {
  buildTreeFilterTree,
  flattenTreeFilterTree,
  type TreeFilterNode
} from "@/domain/tree-filter/treeFilter";

export type ParameterModuleFilterRegistryNode = {
  id: string;
  name: string;
  parentId: string | null;
  sortOrder?: number;
};

export type ParameterModuleFilterRow = {
  moduleId: string;
  moduleName: string;
  modulePath?: readonly string[];
};

export type PathModuleFilterRow = {
  moduleName: string;
  modulePath?: readonly string[];
};

type ModuleFilterNodeInfo = {
  moduleId: string;
  moduleName: string;
  modulePath?: readonly string[];
};

function normalizedId(id: string): string {
  return id.trim();
}

/**
 * Build the option scope for a module column filter.
 *
 * Only modules represented by the current result scope are emitted, while
 * registry ancestors are retained to preserve the real hierarchy. Counts are
 * occurrences in the current scope, not registry-wide totals.
 */
export function buildParameterModuleFilterNodes(
  rows: readonly ParameterModuleFilterRow[],
  modules: readonly ParameterModuleFilterRegistryNode[] = []
): TreeFilterNode[] {
  const registryById = new Map(modules.map((module) => [module.id, module]));
  const rowInfoById = new Map<string, ModuleFilterNodeInfo>();
  const directCounts = new Map<string, number>();

  for (const row of rows) {
    const id = normalizedId(row.moduleId);
    if (!id) continue;
    directCounts.set(id, (directCounts.get(id) ?? 0) + 1);
    if (!rowInfoById.has(id)) {
      rowInfoById.set(id, {
        moduleId: id,
        moduleName: row.moduleName.trim() || "未分类",
        modulePath: row.modulePath
      });
    }
  }

  const optionIds = new Set(directCounts.keys());
  const counts = new Map(directCounts);
  for (const [id, count] of directCounts) {
    const visited = new Set([id]);
    let current = registryById.get(id);
    while (current?.parentId && !visited.has(current.parentId)) {
      const parent = registryById.get(current.parentId);
      if (!parent) break;
      visited.add(parent.id);
      counts.set(parent.id, (counts.get(parent.id) ?? 0) + count);
      optionIds.add(parent.id);
      current = parent;
    }
  }

  const pathFor = (id: string): string[] => {
    const segments: string[] = [];
    const visited = new Set<string>();
    let current = registryById.get(id);
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      segments.unshift(current.name);
      current = current.parentId ? registryById.get(current.parentId) : undefined;
    }
    const fallback = rowInfoById.get(id);
    return segments.length > 0 ? segments : fallback?.modulePath ? [...fallback.modulePath] : [fallback?.moduleName ?? id];
  };

  const rawNodes = Array.from(optionIds).map<TreeFilterNode>((id) => {
    const registryModule = registryById.get(id);
    const fallback = rowInfoById.get(id);
    const path = pathFor(id);
    return {
      id,
      label: registryModule?.name ?? fallback?.moduleName ?? id,
      parentId:
        registryModule?.parentId && optionIds.has(registryModule.parentId)
          ? registryModule.parentId
          : null,
      path,
      count: counts.get(id) ?? 0,
      sortOrder: registryModule?.sortOrder ?? Number.MAX_SAFE_INTEGER
    };
  });

  const tree = buildTreeFilterTree(rawNodes);
  return flattenTreeFilterTree(tree).map(({ children: _children, ...node }) => node);
}

function pathNodeId(path: readonly string[]): string {
  return `path:${path.map((segment) => encodeURIComponent(segment)).join("/")}`;
}

/** Build a tree when the caller has root-to-leaf paths but no separate registry. */
export function buildPathModuleFilterNodes(rows: readonly PathModuleFilterRow[]): TreeFilterNode[] {
  const registry: ParameterModuleFilterRegistryNode[] = [];
  const seenRegistryIds = new Set<string>();
  const normalizedRows: ParameterModuleFilterRow[] = [];

  for (const row of rows) {
    const path = (row.modulePath ?? [])
      .map((segment) => segment.trim())
      .filter(Boolean);
    const normalizedPath = path.length > 0 ? path : [row.moduleName.trim() || "未归类"];

    normalizedPath.forEach((segment, index) => {
      const currentPath = normalizedPath.slice(0, index + 1);
      const id = pathNodeId(currentPath);
      if (seenRegistryIds.has(id)) return;
      seenRegistryIds.add(id);
      registry.push({
        id,
        name: segment,
        parentId: index > 0 ? pathNodeId(currentPath.slice(0, -1)) : null,
        sortOrder: registry.length
      });
    });

    normalizedRows.push({
      moduleId: pathNodeId(normalizedPath),
      moduleName: normalizedPath.at(-1) ?? "未归类",
      modulePath: normalizedPath
    });
  }

  return buildParameterModuleFilterNodes(normalizedRows, registry);
}
