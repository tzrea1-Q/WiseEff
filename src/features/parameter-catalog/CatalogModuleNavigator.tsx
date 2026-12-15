import { useMemo, useState } from "react";
import { Box, ChevronDown, ChevronRight, Cpu, Folder, FolderOpen, Layers } from "lucide-react";
import { SearchField } from "@/components/common/SearchField";

import type { CatalogNavigatorNode } from "./catalogModuleScope";

export type CatalogModuleNavigatorProps = {
  nodes: readonly CatalogNavigatorNode[];
  /** Selected module id, or `subject:<subjectId>` for a subject leaf. */
  selectedId: string | null;
  onSelectNode: (node: CatalogNavigatorNode) => void;
  /** Initial expansion depth; deeper nodes stay collapsed for compactness. */
  defaultExpandDepth?: number;
  ariaLabel?: string;
  emptyMessage?: string;
  searchLabel?: string;
};

type Disclosure = { selection: string | null; expanded: boolean };
type TreeView = {
  path: ReadonlySet<string>;
  visible: ReadonlySet<string> | null;
  disclosure: ReadonlyMap<string, Disclosure>;
  toggle: (id: string, expanded: boolean) => void;
};

function TreeNode({
  node,
  selectedId,
  onSelectNode,
  depth,
  defaultExpandDepth,
  view
}: {
  node: CatalogNavigatorNode;
  selectedId: string | null;
  onSelectNode: (node: CatalogNavigatorNode) => void;
  depth: number;
  defaultExpandDepth: number;
  view: TreeView;
}) {
  const selected = node.id === selectedId;
  const disclosure = view.disclosure.get(node.id);
  const expanded = (disclosure?.expanded ?? (view.visible !== null || depth < defaultExpandDepth))
    || (disclosure?.selection !== selectedId && view.path.has(node.id));
  const hasChildren = node.children.length > 0;
  const selectable = node.kind !== "unregistered-group";
  const Icon = node.kind === "module" ? (expanded ? FolderOpen : Folder)
    : node.kind === "unregistered-group" ? Layers : node.subjectType === "node-type" ? Box : Cpu;

  return (
    <li className="parameter-catalog__tree-node">
      <div className={`parameter-catalog__tree-row dts-topology-navigator__item${selected ? " is-selected" : ""}`} data-retired={node.retired || undefined}>
        {hasChildren ? (
          <button
            type="button"
            className="parameter-catalog__tree-toggle dts-topology-navigator__disclosure"
            aria-label={`${expanded ? "收起" : "展开"} ${node.displayName}`}
            aria-expanded={expanded}
            onClick={() => view.toggle(node.id, !expanded)}
          >
            {expanded
              ? <ChevronDown size={15} strokeWidth={2} aria-hidden="true" />
              : <ChevronRight size={15} strokeWidth={2} aria-hidden="true" />}
          </button>
        ) : (
          <span className="parameter-catalog__tree-toggle dts-topology-navigator__disclosure" aria-hidden="true" />
        )}
        {selectable ? (
          <button
            type="button"
            className="parameter-catalog__tree-select"
            aria-pressed={selected}
            aria-label={
              node.kind === "subject" ? `选择主体 ${node.displayName}` : undefined
            }
            data-catalog-node-kind={node.kind}
            title={[node.displayName, node.meta].filter(Boolean).join(" · ")}
            {...(node.kind === "subject"
              ? { "data-catalog-subject-node": "true", "data-catalog-subject-id": node.subjectId }
              : {})}
            onClick={() => onSelectNode(node)}
          >
            <Icon size={15} className="parameter-catalog__tree-icon" aria-hidden="true" />
            <span className="parameter-catalog__tree-content">
              <span className="parameter-catalog__tree-label" title={node.displayName}>{node.displayName}</span>
              {node.kind === "subject" && node.meta ? <span className="parameter-catalog__subject-meta">{node.meta}</span> : null}
            </span>
            {node.kind !== "subject" ? <span className="parameter-catalog__module-count" title={`包含 ${node.subjectCount} 个主体`}>{node.subjectCount}</span> : null}
          </button>
        ) : (
          <span
            className="parameter-catalog__tree-select parameter-catalog__tree-select--group"
            data-catalog-node-kind={node.kind}
          >
            <Icon size={15} className="parameter-catalog__tree-icon" aria-hidden="true" />
            <span className="parameter-catalog__tree-content"><span className="parameter-catalog__tree-label">{node.displayName}</span></span>
            <span className="parameter-catalog__module-count">{node.subjectCount}</span>
          </span>
        )}
      </div>
      {hasChildren && expanded ? (
        <ul className="parameter-catalog__tree dts-topology-navigator__group">
          {node.children.map((child) => !view.visible || view.visible.has(child.id) ? (
            <TreeNode
              key={child.id}
              node={child}
              selectedId={selectedId}
              onSelectNode={onSelectNode}
              depth={depth + 1}
              defaultExpandDepth={defaultExpandDepth}
              view={view}
            />
          ) : null)}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * Organization module navigator for the restored definition workspace.
 *
 * One tree carries the whole navigation: maintained modules are the branches and
 * subjects sit under their module (library node types may nest under a driver;
 * subjects with no placement stay under `待登记主体`). Selecting a module scopes the
 * collection to the node and its whole subtree, selecting a subject scopes it to
 * that subject, and clearing the selection returns to the complete organization
 * collection.
 */
export function CatalogModuleNavigator({
  nodes,
  selectedId,
  onSelectNode,
  defaultExpandDepth = 0,
  ariaLabel = "参数定义模块树",
  emptyMessage = "当前还没有模块分类。",
  searchLabel
}: CatalogModuleNavigatorProps) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase();
  const index = useMemo(() => {
    const names = new Map<string, string>();
    const parent = new Map<string, string>();
    const visit = (node: CatalogNavigatorNode) => {
      names.set(node.id, node.displayName.toLocaleLowerCase());
      for (const child of node.children) {
        parent.set(child.id, node.id);
        visit(child);
      }
    };
    nodes.forEach(visit);
    return { names, parent };
  }, [nodes]);
  const path = useMemo(() => {
    const ids = new Set<string>();
    for (let id = selectedId; id !== null && !ids.has(id); id = index.parent.get(id) ?? null) ids.add(id);
    return ids;
  }, [index, selectedId]);
  const visibleIds = useMemo(() => {
    if (!query) return null;
    const matches = new Set<string>();
    const visit = (node: CatalogNavigatorNode, parentMatches: boolean): boolean => {
      const ownMatch = parentMatches || !!index.names.get(node.id)?.includes(query);
      let childMatch = false;
      for (const child of node.children) childMatch = visit(child, ownMatch) || childMatch;
      if (ownMatch || childMatch) matches.add(node.id);
      return ownMatch || childMatch;
    };
    nodes.forEach(node => visit(node, false));
    return matches;
  }, [nodes, query, index]);

  // Non-matches are unmounted. Keep the user's normal expansion here, separate
  // from the temporary collapsed branches for this particular search.
  const [normal, setNormal] = useState(() => new Map<string, Disclosure>(
    [...path].map(id => [id, { selection: selectedId, expanded: true }])
  ));
  const [filtered, setFiltered] = useState({ matches: visibleIds, values: new Map<string, Disclosure>() });
  const disclosure = visibleIds === null ? normal : filtered.matches === visibleIds ? filtered.values : new Map<string, Disclosure>();
  const view: TreeView = {
    path, visible: visibleIds, disclosure,
    toggle: (id, expanded) => {
      const values = new Map(disclosure).set(id, { selection: selectedId, expanded });
      if (visibleIds !== null) setFiltered({ matches: visibleIds, values });
      else setNormal(values);
    }
  };
  return (
    <nav aria-label={ariaLabel}>
      <div className="parameter-catalog__navigator-search">
        <SearchField value={search} onValueChange={setSearch} ariaLabel={searchLabel ?? "搜索模块"} placeholder={searchLabel ?? "搜索模块或主体"} />
      </div>
      {nodes.length === 0 ? (
        <p className="parameter-catalog__muted">{emptyMessage}</p>
      ) : null}
      {nodes.length > 0 && visibleIds?.size === 0 ? <p className="parameter-catalog__muted" role="status">没有匹配的模块或主体。</p> : null}
      <ul className="parameter-catalog__tree">
        {nodes.map((node) => !visibleIds || visibleIds.has(node.id) ? (
          <TreeNode
            key={node.id}
            node={node}
            selectedId={selectedId}
            onSelectNode={onSelectNode}
            depth={0}
            defaultExpandDepth={defaultExpandDepth}
            view={view}
          />
        ) : null)}
      </ul>
    </nav>
  );
}
