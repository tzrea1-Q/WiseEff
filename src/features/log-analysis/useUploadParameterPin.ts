import { useEffect, useMemo, useState } from "react";
import type { LogRelatedParameterPin } from "@/application/ports/LogAnalysisRepository";
import type { ParameterRepository, ProjectSummary } from "@/application/ports/ParameterRepository";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import type { CatalogProtectedProjectBindingListResponse } from "@/infrastructure/http/parameterCatalogDtos";
import { presentError } from "@/infrastructure/http/presentError";

const noProjects: ProjectSummary[] = [];
const noBindings: CatalogProtectedProjectBindingListResponse["items"] = [];

// Scope both the available bindings and the chosen revision to the current
// project request. A retry must never submit a selection from the old result.
export function useUploadParameterPin(
  parameterRepository?: Pick<ParameterRepository, "listProjects">,
  parameterCatalogRepository?: Pick<ParameterCatalogRepository, "listProtectedProjectBindings">
) {
  const [projectId, setProjectId] = useState("");
  const [bindingRefresh, setBindingRefresh] = useState(0);
  const projectRequest = useMemo(() => ({ parameterRepository, bindingRefresh }), [parameterRepository, bindingRefresh]);
  const bindingRequest = useMemo(() => ({ projectRequest, parameterCatalogRepository, projectId }), [projectRequest, parameterCatalogRepository, projectId]);
  const [projectResult, setProjectResult] = useState<{
    request: typeof projectRequest; items: ProjectSummary[]; error?: string
  } | null>(null);
  const [bindingResult, setBindingResult] = useState<{
    request: typeof bindingRequest; items: CatalogProtectedProjectBindingListResponse["items"]; error?: string
  } | null>(null);
  const [selection, setSelection] = useState<{ request: typeof bindingRequest; id: string } | null>(null);
  const bindingId = selection?.request === bindingRequest ? selection.id : "";
  const projects = projectResult?.request === projectRequest ? projectResult.items : noProjects;
  const bindings = bindingResult?.request === bindingRequest ? bindingResult.items : noBindings;
  const bindingLoading = Boolean(projectId && parameterRepository && bindingResult?.request !== bindingRequest);
  const bindingError = (bindingResult?.request === bindingRequest && bindingResult.error)
    || (projectResult?.request === projectRequest && projectResult.error);
  const binding = useMemo(
    () => bindings.find((item) => item.projectId === projectId && item.id === bindingId),
    [bindings, projectId, bindingId]
  );
  const relatedParameterPin: LogRelatedParameterPin | undefined = binding ? {
    kind: "canonical-pin", projectId, bindingId: binding.id,
    definitionRevisionId: binding.effectiveRevisionId!
  } : undefined;
  const associationReady = !projectId || Boolean(!bindingLoading && !bindingError && relatedParameterPin);

  useEffect(() => {
    const { parameterRepository } = projectRequest;
    if (!parameterRepository) return;
    let cancelled = false;
    void parameterRepository.listProjects().then((items) => {
      if (!cancelled) setProjectResult({ request: projectRequest, items });
    }).catch((cause) => {
      if (!cancelled) setProjectResult({ request: projectRequest, items: [], error: presentError(cause, "加载可关联项目失败；可以不关联参数上传。") });
    });
    return () => { cancelled = true; };
  }, [projectRequest]);

  useEffect(() => {
    const { projectRequest, parameterCatalogRepository, projectId } = bindingRequest;
    if (!projectId || !projectRequest.parameterRepository) return;
    let cancelled = false;
    void (parameterCatalogRepository?.listProtectedProjectBindings?.(projectId)
      ?? Promise.reject(new Error("Canonical binding reader unavailable"))).then(({ items }) => {
      if (cancelled) return;
      setBindingResult({ request: bindingRequest, items: items.filter((item) =>
        item.projectId === projectId && item.id && item.effectiveRevisionId && item.currentValueId) });
    }).catch((cause) => {
      if (!cancelled) setBindingResult({ request: bindingRequest, items: [], error: presentError(cause, "加载项目参数失败；请重试或取消关联。") });
    });
    return () => { cancelled = true; };
  }, [bindingRequest]);

  const projectOptions = useMemo(() => [
    { value: "", label: "不关联参数" },
    ...projects.map((project) => ({
      value: project.id, platformNames: project.platformNames, label: `${project.code} · ${project.name}`
    }))
  ], [projects]);
  const bindingOptions = useMemo(() => [
    { value: "", label: bindingLoading ? "正在加载参数…" : "请选择项目参数" },
    ...bindings.map((item) => ({ value: item.id, label: item.displayName || "未命名参数" }))
  ], [bindings, bindingLoading]);

  return {
    projectControl: { value: projectId, onValueChange: setProjectId, options: projectOptions },
    bindingControl: {
      value: bindingId, options: bindingOptions,
      onValueChange: (id: string) => setSelection({ request: bindingRequest, id })
    },
    bindingLoading, bindingError, showNoBindings: !bindingLoading && !bindingError && !bindings.length,
    associationReady, relatedParameterPin,
    retryBindings: () => setBindingRefresh((value) => value + 1)
  };
}
