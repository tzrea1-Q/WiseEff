import { useScopeChanged, useScopeKey } from "@/hooks/useScopeKey";
import { FilePicker } from "@/components/common/FileDropZone";
import { AdminWorkspace } from "@/components/layout/AdminWorkspace";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PageProps } from "@/app/routes";
import { readDebugNodeCatalogSearch, writeDebugNodeCatalogSearch } from "@/application/debugging/debugNodeCatalogSearch";
import { ArchiveDebugNodeDialog } from "@/components/admin/ArchiveDebugNodeDialog";
import { DeleteDebugNodeDialog } from "@/components/admin/DeleteDebugNodeDialog";
import { DebugModuleManagementDialog } from "@/components/admin/DebugModuleManagementDialog";
import type { DebugModuleDeletionInput } from "@/infrastructure/http/debuggingAdminClient";
import { DebugNodeEditorDialog, type DebugNodeDraft } from "@/components/admin/DebugNodeEditorDialog";
import { DebugNodeLibraryTable, type DebugNodeLibrarySearch } from "@/components/admin/DebugNodeLibraryTable";
import { bindingForProtocol } from "@/debugAdminDraft";
import { buildDebugModuleTree, countDebugNodesByModuleId } from "@/debugAdminModules";
import type { DebugConnectionProtocol, DebugNodeProtocolBinding, DebugNodeRegistryEntry, DebugParameter } from "@/domain/debugging/types";
import type { FlatModuleNode } from "@/domain/modules/moduleTree";
import {
  formatDebugAdminBindingSaveError,
  getBindingNodePathValidationError,
} from "@/domain/debugging/bindingNodePath";
import type { DtsReloadRepository } from "@/application/ports/DtsReloadRepository";
import { ReloadConfigurationAdminPanel } from "@/components/admin/ReloadConfigurationAdminPanel";
import { DebuggingAdminScopeNav } from "@/components/admin/DebuggingAdminScopeNav";
import { DebugNodeCatalogImportDialog } from "@/components/admin/DebugNodeCatalogImportDialog";
import {
  createDebuggingAdminClient,
  DEBUG_CATALOG_FORMAT_V2,
  DEBUG_CATALOG_MAX_DOCUMENT_BYTES,
  type CatalogImportPreview,
  type DebugCatalogDocument,
  type DebugCatalogV2Document
} from "@/infrastructure/http/debuggingAdminClient";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { wiseEffRuntimeMode, type WiseEffRuntimeMode } from "@/infrastructure/http/runtimeMode";
import type { ParameterModuleDraft } from "@/powerManagementConfig";
import { createHttpParameterRepository } from "@/infrastructure/http/parameterClient";
import type { ParameterRepository } from "@/application/ports/ParameterRepository";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import "./components/admin/debug-admin-nodes.css";

function readFileText(file: File) {
  if (typeof file.text === "function") {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("无法读取导入文件。"));
    reader.readAsText(file);
  });
}

function downloadJson(fileName: string, value: unknown) {
  const blob = new Blob([`${JSON.stringify(value, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
}

function catalogDocumentFromLibrary(
  nodes: readonly DebugNodeRegistryEntry[],
  moduleNodes: readonly FlatModuleNode[]
): DebugCatalogV2Document {
  const byId = new Map(moduleNodes.map((module) => [module.id, module]));
  const namePath = (moduleId: string | undefined): string[] => {
    if (!moduleId) {
      return [];
    }
    const names: string[] = [];
    let current = byId.get(moduleId);
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      names.unshift(current.name);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return names;
  };

  const namePaths = new Map(moduleNodes.map((module) => [module.id, namePath(module.id)]));
  const document: DebugCatalogV2Document = {
    format: DEBUG_CATALOG_FORMAT_V2,
    source: {
      organizationName: "本地演示数据（非服务器全量节点）",
      exportedAt: new Date().toISOString()
    },
    counts: {
      modules: moduleNodes.length,
      nodes: nodes.length,
      bindings: nodes.reduce((total, node) => total + (node.bindings ?? []).length, 0)
    },
    modules: moduleNodes.map((module) => ({
      name: module.name,
      parentNamePath: namePath(module.parentId ?? undefined),
      description: module.description ?? "",
      scope: module.scope ?? "",
      sortOrder: module.sortOrder
    })),
    nodes: nodes.map((node) => ({
      sourceId: node.id,
      name: node.name,
      description: node.description,
      detailedDescription: node.detailedDescription,
      writeFormatExample: node.writeFormatExample,
      writeFormatHint: node.writeFormatHint,
      moduleNamePath: node.modulePath ?? namePaths.get(node.moduleId ?? "") ?? (node.module ? [node.module] : []),
      enabled: node.enabled,
      bindings: (node.bindings ?? []).map((binding) => ({
        protocol: binding.protocol,
        nodePath: binding.nodePath,
        accessMode: binding.accessMode,
        enabled: binding.enabled,
        notes: binding.notes
      }))
    }))
  };
  return document;
}

function nodeWriteBodyFromDraft(draft: DebugNodeDraft) {
  return {
    name: draft.name,
    description: draft.description,
    detailedDescription: draft.detailedDescription,
    writeFormatExample: draft.writeFormatExample,
    writeFormatHint: draft.writeFormatHint,
    moduleId: draft.moduleId,
    module: draft.module,
    enabled: draft.enabled,
    ...(draft.bindings?.length ? { bindings: draft.bindings } : {}),
    ...(draft.archiveProtocols?.length ? { archiveProtocols: draft.archiveProtocols } : {}),
    ...(draft.canonicalBinding !== undefined ? { canonicalBinding: draft.canonicalBinding } : {})
  };
}

function catalogTransferDetails(error: unknown) {
  return error && typeof error === "object" && "details" in error
    ? (error as { details?: Record<string, unknown> }).details
    : undefined;
}

function isStalePreviewError(error: unknown) {
  return catalogTransferDetails(error)?.reason === "stale-preview";
}

/**
 * A lost response or dropped connection leaves the real outcome unknown: the request may
 * or may not have committed. The UI must not claim either way, so it asks the server to
 * re-classify the same file, which is the only way to observe the actual state.
 */
function isUnknownSubmitOutcome(error: unknown) {
  if (error instanceof TypeError) {
    return true;
  }
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/**
 * Surfaces the server's structured reason instead of collapsing every failure into a
 * locatable-less "import failed" message.
 */
function describeCatalogTransferError(error: unknown, fallback: string) {
  if (error instanceof Error && "code" in error) {
    const code = String((error as { code?: unknown }).code ?? "");
    if (code === "PAYLOAD_TOO_LARGE") {
      return `文件超过服务器容量上限（HTTP 413）。${fallback}`;
    }
    if (code === "FORBIDDEN") {
      return "当前账号没有节点库管理权限（HTTP 403）。";
    }
    if (code === "CONFLICT") {
      const conflicts = catalogTransferDetails(error)?.conflicts;
      if (Array.isArray(conflicts) && conflicts.length > 0) {
        const first = conflicts[0] as { location?: string; message?: string };
        return `存在阻断冲突：${first.location ?? ""} ${first.message ?? ""}`.trim();
      }
      return "目标节点库在预览后发生变化，请重新预览后再确认（HTTP 409）。";
    }
    if (code === "VALIDATION_FAILED") {
      return `文件校验未通过（HTTP 400）。${error.message}`;
    }
    return `${fallback}${error.message ? ` ${error.message}` : ""}`;
  }
  return fallback;
}

function mockNodesFromParameters(parameters: readonly DebugParameter[]): DebugNodeRegistryEntry[] {
  return parameters.map((parameter) => ({
    id: parameter.id,
    name: parameter.name,
    description: parameter.description,
    detailedDescription: parameter.detailedDescription ?? parameter.description,
    writeFormatExample: parameter.writeFormatExample ?? "",
    writeFormatHint: parameter.writeFormatHint ?? "",
    module: parameter.module,
    moduleId: parameter.moduleId,
    modulePath: parameter.modulePath,
    enabled: parameter.enabled !== false && !parameter.archivedAt,
    bindings:
      parameter.bindings && parameter.bindings.length > 0
        ? parameter.bindings.map((binding) => ({
            protocol: binding.protocol,
            nodePath: binding.nodePath,
            accessMode: binding.accessMode,
            enabled: binding.enabled,
            notes: binding.notes
          }))
        : parameter.nodePath
          ? [{ protocol: "hdc", nodePath: parameter.nodePath, accessMode: parameter.accessMode, enabled: true }]
          : []
  }));
}

function mergeNodeBinding(
  bindings: DebugNodeProtocolBinding[],
  protocol: DebugConnectionProtocol,
  patch: Partial<DebugNodeProtocolBinding>
) {
  const current = bindingForProtocol(bindings, protocol);
  const next = bindings.filter((binding) => binding.protocol !== protocol);
  return [...next, { ...current, ...patch, protocol }];
}

type DebuggingAdminPageProps = PageProps & {
  area?: "parameter" | "nodes";
  runtimeMode?: WiseEffRuntimeMode;
  debuggingAdminClient?: ReturnType<typeof createDebuggingAdminClient>;
  parameterRepository?: Pick<ParameterRepository, "listProjects">;
  parameterCatalogRepository?: Pick<ParameterCatalogRepository, "listProtectedProjectBindings">;
  dtsReloadRepository?: DtsReloadRepository;
  apiAuthPermissions?: string[];
};

export function DebuggingAdminPage(props: DebuggingAdminPageProps) {
  const organizationId = props.runtime?.operatingOrganizationId ?? new URLSearchParams(props.search).get("organizationId");
  const key = useScopeKey(props.area, props.runtimeMode, props.debuggingAdminClient, organizationId,
    props.state.currentUserId, props.state.activeRoleId, props.apiAuthPermissions?.includes("debugging:admin") ?? false);
  return <DebuggingAdminContent key={key} {...props} />;
}

function DebuggingAdminContent({
  state,
  dispatch,
  onNavigate,
  search = "",
  area = "parameter",
  runtimeMode = wiseEffRuntimeMode,
  debuggingAdminClient,
  parameterRepository: injectedParameterRepository,
  parameterCatalogRepository,
  dtsReloadRepository,
  apiAuthPermissions = []
}: DebuggingAdminPageProps) {
  const [adminNodes, setAdminNodes] = useState<DebugNodeRegistryEntry[]>([]);
  const needsCatalog = area === "nodes" && runtimeMode === "api";
  const [adminLoading, setAdminLoading] = useState(needsCatalog && Boolean(debuggingAdminClient));
  const [catalogRuntimeState, setCatalogRuntimeState] = useState<"loading" | "ready" | "error">(
    () => !needsCatalog ? "ready" : debuggingAdminClient ? "loading" : "error"
  );
  const [catalogLoadAttempt, setCatalogLoadAttempt] = useState(0);
  const [importNeedsRefresh, setImportNeedsRefresh] = useState(false);
  const [adminError, setAdminError] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [saveStatus, setSaveStatus] = useState("");
  const [saveFlash, setSaveFlash] = useState(false);
  const [nodeSearch, setNodeSearch] = useState<DebugNodeLibrarySearch>(() => readDebugNodeCatalogSearch(search));
  if (useScopeChanged(search)) setNodeSearch(readDebugNodeCatalogSearch(search));
  const updateNodeSearch = (patch: Partial<DebugNodeLibrarySearch>) => {
    const next = { ...nodeSearch, ...patch, page: patch.page ?? 1 };
    setNodeSearch(next);
    onNavigate(`/debugging-admin/nodes${writeDebugNodeCatalogSearch(search, next)}${window.location.hash}`, { replace: patch.q !== undefined });
  };

  const [mockDisabledNodeIds, setMockDisabledNodeIds] = useState<Set<string>>(() => new Set());
  const [mockDeletedNodeIds, setMockDeletedNodeIds] = useState<Set<string>>(() => new Set());
  const [editorMode, setEditorMode] = useState<"create" | "edit" | null>(null);
  const [editorNodeId, setEditorNodeId] = useState<string | null>(null);
  const [disableNodeId, setDisableNodeId] = useState<string | null>(null);
  const [deleteNodeId, setDeleteNodeId] = useState<string | null>(null);
  const [moduleDialogOpen, setModuleDialogOpen] = useState(false);
  const [adminModuleNodes, setAdminModuleNodes] = useState<FlatModuleNode[]>([]);
  const editorNodeRef = useRef<DebugNodeRegistryEntry | null>(null);
  const saveInFlightRef = useRef(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const deleteInFlightRef = useRef(false);
  const importInFlightRef = useRef(false);
  const importGeneration = useRef(0);
  const [catalogImportFileName, setCatalogImportFileName] = useState("");
  const [catalogImportDocument, setCatalogImportDocument] = useState<DebugCatalogDocument | null>(null);
  const [catalogImportPreview, setCatalogImportPreview] = useState<CatalogImportPreview | null>(null);
  const [catalogImportOpen, setCatalogImportOpen] = useState(false);
  const [catalogImportLoading, setCatalogImportLoading] = useState(false);
  const [catalogImportSubmitting, setCatalogImportSubmitting] = useState(false);
  const [catalogImportError, setCatalogImportError] = useState("");
  // Survives a successful re-preview: "the outcome is unknown" must stay visible.
  const [catalogImportNotice, setCatalogImportNotice] = useState("");

  const isApiMode = runtimeMode === "api";
  const parameterRepository = useMemo(() => isApiMode ? injectedParameterRepository ?? createHttpParameterRepository() : undefined, [injectedParameterRepository, isApiMode]);
  const canEditAdminCatalog = !isApiMode || apiAuthPermissions.includes("debugging:admin");
  const importedCatalogStale = isApiMode && importNeedsRefresh;
  const catalogEditorOpen = Boolean(editorMode || disableNodeId || deleteNodeId || moduleDialogOpen);
  const library = useMemo(() => {
    if (isApiMode) {
      return adminNodes;
    }
    const nodes = mockNodesFromParameters(state.configDraft.debugParameters).filter((node) => !mockDeletedNodeIds.has(node.id));
    return nodes.map((node) => (mockDisabledNodeIds.has(node.id) ? { ...node, enabled: false } : node));
  }, [adminNodes, isApiMode, mockDeletedNodeIds, mockDisabledNodeIds, state.configDraft.debugParameters]);

  const moduleNodes = useMemo(() => {
    if (isApiMode) {
      return adminModuleNodes;
    }
    return buildDebugModuleTree(library, state.configDraft.parameterModules);
  }, [adminModuleNodes, isApiMode, library, state.configDraft.parameterModules]);

  const mounted = useRef(false);
  const reloadAdminModules = useCallback(async () => {
    if (!mounted.current || !debuggingAdminClient) {
      return;
    }
    const items = await debuggingAdminClient.listModules();
    if (mounted.current) setAdminModuleNodes(items);
  }, [debuggingAdminClient]);

  const resolveModuleName = useCallback(
    (moduleId: string) => moduleNodes.find((node) => node.id === moduleId)?.name ?? moduleId,
    [moduleNodes]
  );

  if (useScopeChanged(catalogLoadAttempt) && needsCatalog && debuggingAdminClient) {
    setAdminLoading(true);
    setCatalogRuntimeState("loading");
    setAdminError("");
  }

  useLayoutEffect(() => {
    if (!needsCatalog || !debuggingAdminClient) return;
    let cancelled = false;
    Promise.all([
      debuggingAdminClient.listNodes({ includeArchived: true }),
      debuggingAdminClient.listModules()
    ])
      .then(([nodes, loadedModules]) => {
        if (cancelled) return;
        setAdminNodes(nodes);
        setAdminModuleNodes(loadedModules);
        setImportNeedsRefresh(false);
        setCatalogRuntimeState("ready");
      })
      .catch(() => {
        if (!cancelled) {
          setCatalogRuntimeState("error");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setAdminLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [needsCatalog, catalogLoadAttempt, debuggingAdminClient]);

  const saveFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A new user, organization, client or permission set owns a different subtree.
  // Invalidate pending side effects as soon as this one leaves the committed tree.
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (saveFlashTimer.current) clearTimeout(saveFlashTimer.current);
    };
  }, []);

  const flashSaved = (nextStatus: string) => {
    if (!mounted.current) return;
    setSaveStatus(nextStatus);
    setSaveFlash(true);
    if (saveFlashTimer.current) {
      clearTimeout(saveFlashTimer.current);
    }
    saveFlashTimer.current = setTimeout(() => setSaveFlash(false), 1500);
  };

  const replaceAdminNode = (node: DebugNodeRegistryEntry) => {
    setAdminNodes((nodes) => {
      const index = nodes.findIndex((item) => item.id === node.id);
      if (index === -1) return [...nodes, node];
      return nodes.map((item) => (item.id === node.id ? node : item));
    });
  };

  const editorNode = useMemo(() => {
    if (!editorNodeId) return null;
    return library.find((node) => node.id === editorNodeId) ?? null;
  }, [editorNodeId, library]);
  useLayoutEffect(() => { editorNodeRef.current = editorNode; }, [editorNode]);

  const saveMockNode = (draft: DebugNodeDraft, existingNode?: DebugNodeRegistryEntry | null) => {
    let bindings = existingNode?.bindings ?? [];
    for (const binding of draft.bindings ?? []) bindings = mergeNodeBinding(bindings, binding.protocol, binding);
    bindings = bindings.map((binding) => draft.archiveProtocols?.includes(binding.protocol) ? { ...binding, enabled: false } : binding);
    const preferred = bindingForProtocol(bindings, "hdc");
    if (existingNode) {
      dispatch({
        type: "UPDATE_DEBUG_PARAMETER",
        parameterId: existingNode.id,
        patch: {
          name: draft.name,
          description: draft.description,
          detailedDescription: draft.detailedDescription,
          writeFormatExample: draft.writeFormatExample,
          writeFormatHint: draft.writeFormatHint,
          module: draft.module,
          moduleId: draft.moduleId,
          enabled: draft.enabled,
          bindings,
          nodePath: preferred.nodePath,
          accessMode: preferred.accessMode
        }
      });
      setMockDisabledNodeIds((current) => {
        const next = new Set(current);
        if (draft.enabled) {
          next.delete(existingNode.id);
        } else {
          next.add(existingNode.id);
        }
        return next;
      });
      return;
    }

    dispatch({
      type: "ADD_DEBUG_PARAMETER",
      initialDraft: {
        name: draft.name,
        description: draft.description,
        detailedDescription: draft.detailedDescription,
        writeFormatExample: draft.writeFormatExample,
        writeFormatHint: draft.writeFormatHint,
        nodePath: preferred.nodePath,
        accessMode: preferred.accessMode,
        bindings,
        enabled: draft.enabled,
        moduleId: draft.moduleId,
        key: `debug.node.${Date.now()}`,
        module: draft.module || "Device Lab",
        currentValue: "",
        targetValue: "",
        unit: "",
        range: "",
        risk: "Low",
        status: "已同步"
      }
    });
  };

  const saveNode = async (draft: DebugNodeDraft) => {
    if (saveInFlightRef.current) return;
    const existingNode = editorNodeRef.current;
    if (isApiMode) {
      if (!debuggingAdminClient || !canEditAdminCatalog) return;
      saveInFlightRef.current = true;
      setAdminLoading(true);
      setAdminError("");
      setSaveStatus("");
      try {
        const saved =
          editorMode === "edit" && existingNode
            ? await debuggingAdminClient.updateNode(existingNode.id, nodeWriteBodyFromDraft(draft))
            : await debuggingAdminClient.createNode(nodeWriteBodyFromDraft(draft));
        replaceAdminNode(saved);
        setEditorMode(null);
        setEditorNodeId(null);
        flashSaved("已保存");
      } catch (error) {
        const pathIssue = error instanceof WiseEffApiError && Array.isArray(error.details.issues) && error.details.issues.some((issue) =>
          issue && typeof issue === "object" && "path" in issue && Array.isArray(issue.path) && issue.path.includes("nodePath"));
        setAdminError(pathIssue ? formatDebugAdminBindingSaveError(error) : "保存节点配置失败，当前输入已保留。");
      } finally {
        saveInFlightRef.current = false;
        setAdminLoading(false);
      }
      return;
    }

    saveMockNode(draft, existingNode);
    setEditorMode(null);
    setEditorNodeId(null);
    flashSaved("已保存");
  };

  const addDebugModule = async (draft: ParameterModuleDraft, parentId?: string | null) => {
    if (isApiMode) {
      if (!debuggingAdminClient || !canEditAdminCatalog) {
        return;
      }
      setAdminLoading(true);
      setAdminError("");
      try {
        await debuggingAdminClient.createModule({
          name: draft.name,
          description: draft.description,
          scope: draft.scope,
          parentId: parentId ?? null
        });
        await reloadAdminModules();
        flashSaved("模块已创建");
      } catch (error) {
        setAdminError("创建模块失败。");
        throw error;
      } finally {
        setAdminLoading(false);
      }
      return;
    }
    dispatch({ type: "ADD_PARAMETER_MODULE", module: { ...draft, ...(parentId ? { parent: resolveModuleName(parentId) } : {}) } });
    flashSaved("模块已创建");
  };

  const updateDebugModule = async (moduleId: string, patch: ParameterModuleDraft) => {
    const nextName = patch.name.trim();
    if (!nextName) {
      return;
    }

    if (isApiMode) {
      if (!debuggingAdminClient || !canEditAdminCatalog) {
        return;
      }

      setAdminLoading(true);
      setAdminError("");
      try {
        await debuggingAdminClient.updateModule(moduleId, {
          name: patch.name,
          description: patch.description,
          scope: patch.scope
        });
        await reloadAdminModules();
        if (!mounted.current) return;
        const nodes = await debuggingAdminClient.listNodes({ includeArchived: true });
        if (!mounted.current) return;
        setAdminNodes(nodes);
        flashSaved("模块已更新");
      } catch (error) {
        setAdminError("更新模块失败。");
        throw error;
      } finally {
        setAdminLoading(false);
      }
      return;
    }

    dispatch({ type: "UPDATE_PARAMETER_MODULE", moduleName: resolveModuleName(moduleId), patch });
    flashSaved("模块已更新");
  };

  const moveDebugModule = async (moduleId: string, parentId: string | null) => {
    if (!isApiMode) {
      const module = moduleNodes.find((node) => node.id === moduleId);
      const parentName = parentId ? moduleNodes.find((node) => node.id === parentId)?.name : undefined;
      const isRegisteredModule = module
        ? state.configDraft.parameterModules.some((candidate) => candidate.name === module.name)
        : false;
      if (!module || (parentId && !parentName) || !isRegisteredModule) {
        throw new Error("当前模块无法在演示模式下移动。");
      }

      dispatch({
        type: "UPDATE_PARAMETER_MODULE",
        moduleName: module.name,
        patch: {
          name: module.name,
          description: module.description ?? "",
          scope: module.scope ?? "",
          parent: parentName ?? ""
        }
      });
      flashSaved("模块已移动");
      return;
    }

    if (!debuggingAdminClient || !canEditAdminCatalog) {
      return;
    }
    setAdminLoading(true);
    setAdminError("");
    try {
      await debuggingAdminClient.moveModule(moduleId, { parentId });
      await reloadAdminModules();
      flashSaved("模块已移动");
    } catch {
      const error = new Error("移动模块失败，请重试。");
      setAdminError(error.message);
      throw error;
    } finally {
      setAdminLoading(false);
    }
  };

  const deleteDebugModule = async (moduleId: string, confirmation?: DebugModuleDeletionInput) => {
    if (!isApiMode && countDebugNodesByModuleId(library, moduleId, moduleNodes) > 0) {
      return;
    }
    if (isApiMode) {
      if (!debuggingAdminClient || !canEditAdminCatalog) {
        return;
      }
      setAdminLoading(true);
      setAdminError("");
      try {
        await debuggingAdminClient.deleteModule(moduleId, confirmation);
        if (!mounted.current) return;
        const [modules, nodes] = await Promise.all([debuggingAdminClient.listModules(), debuggingAdminClient.listNodes({ includeArchived: true })]);
        if (!mounted.current) return;
        setAdminModuleNodes(modules);
        setAdminNodes(nodes);
        flashSaved("模块已删除");
      } catch (error) {
        setAdminError("删除模块失败。");
        throw error;
      } finally {
        setAdminLoading(false);
      }
      return;
    }
    dispatch({ type: "DELETE_PARAMETER_MODULE", moduleName: resolveModuleName(moduleId) });
    flashSaved("模块已删除");
  };

  const openNodeEditorFromModule = (nodeId: string) => {
    setModuleDialogOpen(false);
    setEditorMode("edit");
    setEditorNodeId(nodeId);
  };

  const openNodeDeleteFromModule = (nodeId: string) => {
    setModuleDialogOpen(false);
    setAdminError("");
    setDeleteError("");
    setDeleteNodeId(nodeId);
  };

  const exportCatalog = async () => {
    if (isApiMode) {
      if (!debuggingAdminClient || !canEditAdminCatalog) {
        return;
      }
      setAdminLoading(true);
      setAdminError("");
      try {
        const exported = await debuggingAdminClient.exportCatalog();
        if (!mounted.current) return;
        downloadJson("debug-node-catalog.json", exported.document);
        flashSaved(
          `已导出全部节点：节点 ${exported.counts.nodes}，模块 ${exported.counts.modules}，绑定 ${exported.counts.bindings}`
        );
      } catch (error) {
        if (mounted.current) setAdminError(describeCatalogTransferError(error, "导出全部节点失败。"));
      } finally {
        if (mounted.current) setAdminLoading(false);
      }
      return;
    }

    // Demo mode carries local demonstration data only; the file records that in `source`.
    const demoDocument = catalogDocumentFromLibrary(library, moduleNodes);
    downloadJson("debug-node-catalog.json", demoDocument);
    flashSaved(
      `已导出本地演示数据：节点 ${demoDocument.counts.nodes}，模块 ${demoDocument.counts.modules}，绑定 ${demoDocument.counts.bindings}`
    );
  };

  const resetCatalogImport = useCallback(() => {
    ++importGeneration.current;
    setCatalogImportLoading(false);
    setCatalogImportOpen(false);
    setCatalogImportPreview(null);
    setCatalogImportDocument(null);
    setCatalogImportFileName("");
    setCatalogImportError("");
    setCatalogImportNotice("");
  }, []);

  // A slow read or re-preview must not restore an obsolete document/digest
  // after a scope change, an intervening edit, or a more recent selection.
  useLayoutEffect(() => resetCatalogImport, [area, canEditAdminCatalog, catalogEditorOpen, debuggingAdminClient, isApiMode, resetCatalogImport]);

  const openCatalogImportPreview = async (document: DebugCatalogDocument, fileName: string) => {
    if (!debuggingAdminClient || !canEditAdminCatalog) {
      return;
    }
    const generation = ++importGeneration.current;
    setCatalogImportDocument(document);
    setCatalogImportFileName(fileName);
    setCatalogImportPreview(null);
    setCatalogImportLoading(true);
    setCatalogImportError("");
    try {
      const preview = await debuggingAdminClient.previewCatalogImport(document);
      if (generation !== importGeneration.current) return;
      setCatalogImportPreview(preview);
    } catch (error) {
      if (generation !== importGeneration.current) return;
      setCatalogImportError(describeCatalogTransferError(error, "导入预览失败。"));
    } finally {
      if (generation === importGeneration.current) {
        setCatalogImportLoading(false);
        setCatalogImportOpen(true);
      }
    }
  };

  const selectCatalogImportFile = async (file: File) => {
    if (importInFlightRef.current || catalogEditorOpen || importedCatalogStale) return;
    if (!isApiMode || !debuggingAdminClient || !canEditAdminCatalog) {
      setAdminError("导入仅在 API 模式下可用。");
      return;
    }

    setAdminError("");
    resetCatalogImport();
    const generation = importGeneration.current;
    setCatalogImportLoading(true);
    try {
      const text = await readFileText(file);
      if (generation !== importGeneration.current) return;
      if (new TextEncoder().encode(text).length > DEBUG_CATALOG_MAX_DOCUMENT_BYTES) {
        setCatalogImportFileName(file.name);
        setCatalogImportLoading(false);
        setCatalogImportError(
          `文件超过 ${Math.round(DEBUG_CATALOG_MAX_DOCUMENT_BYTES / (1024 * 1024))} MiB 上限，已在上传前拒绝。`
        );
        setCatalogImportOpen(true);
        return;
      }
      const parsed = JSON.parse(text) as DebugCatalogDocument;
      await openCatalogImportPreview(parsed, file.name);
    } catch (error) {
      if (generation !== importGeneration.current) return;
      setCatalogImportFileName(file.name);
      setCatalogImportLoading(false);
      setCatalogImportError(
        error instanceof SyntaxError ? "文件不是有效的 JSON。" : describeCatalogTransferError(error, "读取文件失败。")
      );
      setCatalogImportOpen(true);
    }
  };

  const confirmCatalogImport = async () => {
    if (!debuggingAdminClient || !canEditAdminCatalog) return;
    if (importInFlightRef.current || catalogImportLoading || catalogImportError) return;
    if (!catalogImportDocument || !catalogImportPreview?.canSubmit || !catalogImportPreview.previewDigest) {
      setCatalogImportError("请先重新预览文件，再确认导入。");
      return;
    }

    importInFlightRef.current = true;
    setCatalogImportSubmitting(true);
    setCatalogImportError("");
    setCatalogImportNotice("");
    const document = catalogImportDocument;
    const digest = catalogImportPreview.previewDigest;
    const generation = importGeneration.current;
    try {
      const result = await debuggingAdminClient.importCatalog(document, digest);
      if (generation !== importGeneration.current) return;
      // The write is complete. A subsequent list failure can only retry the
      // catalog read, never resubmit the already committed file.
      resetCatalogImport();
      setImportNeedsRefresh(true);
      setCatalogLoadAttempt(attempt => attempt + 1);
      flashSaved(
        [
          `已导入：新增 ${result.nodesCreated + result.modulesCreated + result.bindingsCreated}`,
          `更新 ${result.nodesUpdated + result.modulesUpdated + result.bindingsUpdated}`,
          `不变 ${result.nodesUnchanged + result.modulesUnchanged + result.bindingsUnchanged}`
        ].join("，")
      );
    } catch (error) {
      if (generation !== importGeneration.current) return;
      // Both a stale preview and a lost response are resolved by the same action: ask the
      // server to re-classify the file. A stale preview means re-review; an unknown outcome
      // means "check the current state", never "it rolled back" or "it succeeded".
      const unknownOutcome = isUnknownSubmitOutcome(error);
      setCatalogImportError(unknownOutcome ? "" : describeCatalogTransferError(error, "导入失败。"));
      if (unknownOutcome) {
        setCatalogImportNotice("提交结果未知（连接中断）。不要重复提交，请先核对重新预览的结果。");
      }
      if (unknownOutcome || isStalePreviewError(error)) {
        void openCatalogImportPreview(document, catalogImportFileName);
      }
    } finally {
      importInFlightRef.current = false;
      setCatalogImportSubmitting(false);
    }
  };

  const disableNode = async (node: DebugNodeRegistryEntry) => {
    if (isApiMode) {
      if (!debuggingAdminClient || !canEditAdminCatalog) return;
      setAdminLoading(true);
      setAdminError("");
      setSaveStatus("");
      try {
        const saved = await debuggingAdminClient.updateNode(node.id, { enabled: false });
        replaceAdminNode(saved);
        flashSaved("已禁用");
      } catch {
        setAdminError("禁用调试节点失败。");
      } finally {
        setAdminLoading(false);
      }
      return;
    }

    setMockDisabledNodeIds((current) => new Set(current).add(node.id));
    flashSaved("已禁用");
  };

  const deleteNode = async (node: DebugNodeRegistryEntry) => {
    if (isApiMode) {
      if (!debuggingAdminClient || !canEditAdminCatalog) return;
      if (deleteInFlightRef.current) return;
      deleteInFlightRef.current = true;
      setAdminLoading(true);
      setAdminError("");
      setDeleteError("");
      setSaveStatus("");
      try {
        await debuggingAdminClient.deleteNode(node.id);
        if (!mounted.current) return;
        setAdminNodes((nodes) => nodes.filter((item) => item.id !== node.id));
        setDeleteNodeId(null);
        flashSaved("节点已删除");
      } catch (error) {
        if (!mounted.current) return;
        if (error instanceof WiseEffApiError && error.code === "NOT_FOUND") {
          try {
            const [nodes, loadedModules] = await Promise.all([
              debuggingAdminClient.listNodes({ includeArchived: true }),
              debuggingAdminClient.listModules()
            ]);
            if (!mounted.current) return;
            setAdminNodes(nodes);
            setAdminModuleNodes(loadedModules);
            setDeleteNodeId(null);
            flashSaved("节点已不存在，列表已刷新");
          } catch {
            setDeleteError("节点已不存在，但列表刷新失败，请稍后重试。");
          }
          return;
        }
        const message = "永久删除调试节点失败，请稍后重试。";
        setDeleteError(message);
        setAdminError(message);
      } finally {
        deleteInFlightRef.current = false;
        setAdminLoading(false);
      }
      return;
    }

    setMockDeletedNodeIds((current) => new Set(current).add(node.id));
    dispatch({ type: "DELETE_DEBUG_PARAMETER", parameterId: node.id });
    setDeleteNodeId(null);
    setDeleteError("");
    flashSaved("节点已删除");
  };

  const missingBindings = library.filter((node) => !node.bindings.some((binding) => binding.enabled && !getBindingNodePathValidationError(binding.nodePath))).length;

  const disableTarget = disableNodeId ? library.find((node) => node.id === disableNodeId) : null;
  const deleteTarget = deleteNodeId ? library.find((node) => node.id === deleteNodeId) : null;
  const readOnlyNotice = isApiMode && !canEditAdminCatalog
    ? <p className="debug-admin-error">缺少 debugging:admin 权限，目录仅可查看。</p>
    : null;

  return (
    <DesignProvider><AdminWorkspace
      className={area === "nodes" ? "debug-admin-shell debug-admin-nodes" : "debug-admin-shell"}
      navigation={<DebuggingAdminScopeNav active={area} onNavigate={onNavigate} />}
    >
      {area === "parameter" ? (
        <main className="param-admin-main" aria-label="参数调试">
          {readOnlyNotice}
          <ReloadConfigurationAdminPanel
            repository={isApiMode ? dtsReloadRepository ?? null : null}
            canEdit={canEditAdminCatalog}
            onNavigate={onNavigate}
            canViewAudit={!isApiMode || apiAuthPermissions.includes("admin:access")}
            users={state.users}
            unavailableReason={isApiMode ? undefined : "重载配置仅在 API 模式下可用。"}
          />
        </main>
      ) : (
        <>
          <div className="debug-node-overview">
            {importedCatalogStale ? null : <dl className="debug-node-summary" aria-label="节点目录概览">
              <div><dt>节点总数</dt><dd>{adminLoading && library.length === 0 ? "—" : library.length}</dd></div>
              <div><dt>已启用</dt><dd>{adminLoading && library.length === 0 ? "—" : library.filter((node) => node.enabled).length}</dd></div>
              <div><dt>模块</dt><dd>{adminLoading && moduleNodes.length === 0 ? "—" : moduleNodes.length}</dd></div>
              <div><dt>待配置路径</dt><dd>{adminLoading && library.length === 0 ? "—" : missingBindings}</dd></div>
            </dl>}
            <span className="debug-node-feedback" role="status" title={saveFlash ? saveStatus : undefined}>{saveFlash ? saveStatus : ""}</span>
          </div>
          {catalogRuntimeState === "loading" ? <div className="api-runtime-sync-banner" role="status">正在加载可调节点目录…</div> : null}
          {catalogImportLoading && !catalogImportOpen ? <div className="api-runtime-sync-banner" role="status">正在读取文件并预览节点差异…</div> : null}
          <main className="param-admin-main" aria-label="节点调试" data-runtime-state={catalogRuntimeState}
            aria-busy={catalogRuntimeState === "loading"} inert={catalogRuntimeState === "loading"}>
            {catalogRuntimeState === "error" ? <p className="debug-admin-error" role="alert">无法加载可调节点目录。
              {importedCatalogStale && "导入已完成，请重试刷新目录后再操作，无需重新导入。"}
              <Button {...actionStyle("outline")} htmlType="button" onClick={() => setCatalogLoadAttempt((attempt) => attempt + 1)}>重试</Button>
            </p> : null}
            {adminError && !editorMode && !moduleDialogOpen ? <p className="debug-admin-error" role="alert">{adminError}</p> : null}
            {readOnlyNotice}
            {!importedCatalogStale && <DebugNodeLibraryTable
              nodes={library}
              moduleNodes={moduleNodes}
              search={nodeSearch}
              onUpdateSearch={updateNodeSearch}
              onEdit={(nodeId) => {
                setAdminError("");
                setEditorMode("edit");
                setEditorNodeId(nodeId);
              }}
              onDisable={setDisableNodeId}
              onDelete={(nodeId) => {
                setAdminError("");
                setDeleteError("");
                setDeleteNodeId(nodeId);
              }}
              onCreate={() => {
                setAdminError("");
                setEditorMode("create");
                setEditorNodeId(null);
              }}
              onManageModules={() => { setAdminError(""); setModuleDialogOpen(true); }}
              onExport={() => void exportCatalog()}
              onImport={() => importInputRef.current?.click()}
              canEdit={canEditAdminCatalog}
              loading={adminLoading}
            />}
            <FilePicker
              ref={importInputRef}
              disabled={!canEditAdminCatalog || adminLoading || importedCatalogStale || catalogEditorOpen}
              accept="application/json,.json"
              aria-label="导入节点文件"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) {
                  void selectCatalogImportFile(file);
                }
              }}
            />
          </main>

          <DebugNodeCatalogImportDialog
            open={catalogImportOpen}
            fileName={catalogImportFileName}
            preview={catalogImportPreview}
            loading={catalogImportLoading}
            submitting={catalogImportSubmitting}
            error={catalogImportError}
            targetOrganizationName="当前组织"
            notice={catalogImportNotice}
            onCancel={resetCatalogImport}
            onConfirm={() => void confirmCatalogImport()}
            onReloadPreview={catalogImportDocument
              ? () => void openCatalogImportPreview(catalogImportDocument, catalogImportFileName)
              : undefined}
          />

          <DebugNodeEditorDialog
            open={editorMode !== null}
            mode={editorMode === "create" ? "create" : "edit"}
            node={editorNode}
            moduleNodes={moduleNodes}
            loading={adminLoading}
            error={adminError}
            canEdit={canEditAdminCatalog}
            parameterRepository={parameterRepository}
            parameterCatalogRepository={parameterCatalogRepository}
            onSave={(draft) => void saveNode(draft)}
            onClose={() => {
              setEditorMode(null);
              setEditorNodeId(null);
            }}
          />

          <ArchiveDebugNodeDialog
            open={Boolean(disableTarget)}
            nodeName={disableTarget?.name ?? ""}
            loading={adminLoading}
            onCancel={() => setDisableNodeId(null)}
            onConfirm={() => {
              if (!disableTarget) return;
              void disableNode(disableTarget);
              setDisableNodeId(null);
            }}
          />

          <DeleteDebugNodeDialog
            open={Boolean(deleteTarget)}
            nodeName={deleteTarget?.name ?? ""}
            loading={adminLoading}
            error={deleteError}
            onCancel={() => {
              setDeleteError("");
              setDeleteNodeId(null);
            }}
            onConfirm={() => {
              if (!deleteTarget) return;
              void deleteNode(deleteTarget);
            }}
          />

          <DebugModuleManagementDialog
            open={moduleDialogOpen}
            moduleNodes={moduleNodes}
            nodes={library}
            canEdit={canEditAdminCatalog}
            onClose={() => setModuleDialogOpen(false)}
            onAddModule={addDebugModule}
            onUpdateModule={updateDebugModule}
            onMoveModule={moveDebugModule}
            onDeleteModule={deleteDebugModule}
            onPreviewDeleteModule={isApiMode ? debuggingAdminClient?.previewModuleDeletion : undefined}
            onEditNode={openNodeEditorFromModule}
            onDeleteNode={openNodeDeleteFromModule}
          />
        </>
      )}
    </AdminWorkspace></DesignProvider>
  );
}
