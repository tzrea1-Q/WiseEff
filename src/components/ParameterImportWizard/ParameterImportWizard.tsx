import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useProjectPath } from "@/components/common/ProjectTree";
import { CircleX } from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState, type Dispatch } from "react";
import type { AppAction } from "@/application/state/appState";
import type { ParameterPageActions } from "@/app/routes";
import { buildImportTemplateWorkbook } from "@/application/parameters/import/buildImportTemplate";
import { parseImportSource } from "@/application/parameters/import/detectImportFormat";
import { findExistingParameter, matchToLibrary } from "@/application/parameters/import/matchToLibrary";
import type { ParsedImportRow, ReviewedImportRow } from "@/application/parameters/import/types";
import type { ParameterImportBatchDto } from "@/application/ports/ParameterRepository";
import { resolveDtsStructuredRepository } from "@/application/parameters/dtsStructuredRuntime";
import { resolveParameterTopologyRepository } from "@/application/parameters/parameterTopologyResolve";
import { presentError } from "@/infrastructure/http/presentError";
import { parameterRecordFromBinding } from "@/infrastructure/http/parameterCatalogDtos";
import { ProjectAdminFormDialog } from "@/components/admin/ProjectAdminFormDialog";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ModalDialog } from "@/components/common/ModalDialog";
import { createParameterAdminClient } from "@/infrastructure/http/parameterAdminClient";
import type { ApiClient } from "@/infrastructure/http/apiClient";
import { createDtsStructuredClient } from "@/infrastructure/http/dtsStructuredClient";
import { createHttpParameterTopologyRepository } from "@/infrastructure/http/parameterTopologyClient";
import type { WiseEffRuntimeMode } from "@/infrastructure/http/runtimeMode";
import type { ParameterRecord, Project } from "@/domain/prototype/types";
import { buildParameterLibraryFromRecords, buildParameterModulesFromRecords } from "@/parameterAdminLibrary";
import { listParameterModuleNames } from "@/powerManagementConfig";
import { StepBatchPreview } from "./steps/StepBatchPreview";
import { StepConfirmApply } from "./steps/StepConfirmApply";
import { StepParseReport } from "./steps/StepParseReport";
import { StepRowReview } from "./steps/StepRowReview";
import { StepSourceAndProject } from "./steps/StepSourceAndProject";

const RESOLVED_ROW_STATUSES = new Set<ReviewedImportRow["status"]>(["approved", "skipped", "new-confirmed"]);

function reviewRowMatchKey(row: ReviewedImportRow): string {
  return `${row.name}::${row.module}`;
}

async function libraryForImport(
  parameters: ParameterRecord[],
  projectId: string,
  runtimeMode: WiseEffRuntimeMode | undefined,
  apiClient?: ApiClient
): Promise<ParameterRecord[]> {
  if (runtimeMode !== "api") {
    return parameters;
  }
  const sets = await (apiClient ? createDtsStructuredClient(apiClient) : resolveDtsStructuredRepository("api")).listConfigSets(projectId);
  const configSet = sets.find((item) => item.name === "default") ?? sets[0];
  if (!configSet) {
    return [];
  }
  const topology = apiClient ? createHttpParameterTopologyRepository(apiClient) : resolveParameterTopologyRepository("api");
  const tree = await topology.getTopology(projectId, configSet.id, "current", "effective");
  const items = await topology.listBindings(projectId, tree.revisionId);
  return items.map((binding) => parameterRecordFromBinding(projectId, binding));
}

function reconcileReviewedRows(rows: ReviewedImportRow[], parameters: ParameterRecord[], targetProjectId: string): ReviewedImportRow[] {
  const matchKeyCounts = new Map<string, number>();
  for (const row of rows) {
    const key = reviewRowMatchKey(row);
    matchKeyCounts.set(key, (matchKeyCounts.get(key) ?? 0) + 1);
  }

  return rows.map((row) => {
    const matchKey = reviewRowMatchKey(row);
    if (RESOLVED_ROW_STATUSES.has(row.status)) {
      return { ...row, matchKey };
    }

    const duplicateInBatch = (matchKeyCounts.get(matchKey) ?? 0) > 1;
    if (duplicateInBatch) {
      return { ...row, matchKey, status: "conflict" as const, existingParameter: undefined };
    }

    if (!row.module.trim()) {
      return { ...row, matchKey, status: "needs-module" as const, existingParameter: undefined };
    }

    const existingParameter = findExistingParameter(row.name, row.module, parameters, targetProjectId);
    if (!existingParameter) {
      return { ...row, matchKey, status: "unmatched" as const, existingParameter: undefined };
    }
    return {
      ...row,
      matchKey,
      status: "pending" as const,
      existingParameter
    };
  });
}

export type ParameterImportWizardStep = 1 | 2 | 3 | 4 | 5;

export type ParameterImportWizardProps = {
  onProjectCreated?: () => void;
  apiClient?: ApiClient;
  open: boolean;
  onClose: () => void;
  projects: Project[];
  parameters: ParameterRecord[];
  activeProjectId: string;
  parameterActions?: ParameterPageActions;
  dispatch: Dispatch<AppAction>;
  onNavigate: (path: string) => void;
  runtimeMode?: WiseEffRuntimeMode;
};

const TEMPLATE_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const WIZARD_STEP_LABELS = ["来源与项目", "解析校验", "逐行核对", "批次预览", "确认应用"] as const;

const PROJECT_CHANGE_RESET_MESSAGE = "更改项目将重新匹配 diff，已核对进度会重置。";

function slugifyProjectCode(code: string) {
  return code
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function downloadImportTemplate() {
  const bytes = Uint8Array.from(buildImportTemplateWorkbook());
  const blob = new Blob([bytes], { type: TEMPLATE_MIME });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "参数导入模板.xlsx";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function ParameterImportWizard({
  onProjectCreated,
  apiClient,
  open,
  onClose,
  projects,
  parameters,
  activeProjectId,
  parameterActions,
  dispatch,
  onNavigate,
  runtimeMode
}: ParameterImportWizardProps) {
  const isApiMode = runtimeMode === "api";
  const adminClient = useMemo(() => createParameterAdminClient(apiClient), [apiClient]);
  const [step, setStep] = useState<ParameterImportWizardStep>(1);
  const projectPath = useProjectPath();
  const [targetProjectId, setTargetProjectId] = useState(activeProjectId);
  const [sourceName, setSourceName] = useState("");
  const [sourceText, setSourceText] = useState("");
  const [sourceBytes, setSourceBytes] = useState<Uint8Array | null>(null);
  const [sourceFromFile, setSourceFromFile] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [createProjectPending, setCreateProjectPending] = useState(false);
  const [createProjectError, setCreateProjectError] = useState("");
  const [creationNotice, setCreationNotice] = useState("");
  const [parsedRows, setParsedRows] = useState<ParsedImportRow[]>([]);
  const [reviewedRows, setReviewedRows] = useState<ReviewedImportRow[]>([]);
  const [canonicalLibrary, setCanonicalLibrary] = useState<{ projectId: string; parameters: ParameterRecord[] } | null>(null);
  const importRequestGeneration = useRef(0);
  const [parseErrors, setParseErrors] = useState<string[]>([]);
  const [previewBatch, setPreviewBatch] = useState<ParameterImportBatchDto | null>(null);
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());
  const [applyPending, setApplyPending] = useState(false);
  const [parsePending, setParsePending] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [pendingProjectChangeId, setPendingProjectChangeId] = useState<string | null>(null);

  const importParameters = useMemo(
    () => isApiMode
      ? (canonicalLibrary?.projectId === targetProjectId ? canonicalLibrary.parameters : [])
      : parameters,
    [isApiMode, canonicalLibrary, targetProjectId, parameters]
  );
  const libraryParameters = useMemo(() => buildParameterLibraryFromRecords(importParameters, projects), [importParameters, projects]);
  const moduleNames = useMemo(
    () => listParameterModuleNames(buildParameterModulesFromRecords(importParameters)),
    [importParameters]
  );
  const targetProject = useMemo(
    () => projects.find((project) => project.id === targetProjectId),
    [projects, targetProjectId]
  );

  // The active project seeds a new import. It may change while the wizard's
  // own creation request refreshes the shell. Do not reset the user's source.
  const openingTarget = useEffectEvent(() =>
    projects.some(project => project.id === activeProjectId) ? activeProjectId : ""
  );
  useEffect(() => {
    importRequestGeneration.current += 1;
    if (!open) {
      return;
    }
    setStep(1);
    setTargetProjectId(openingTarget());
    setSourceName("");
    setSourceText("");
    setSourceBytes(null);
    setSourceFromFile(false);
    setCreateProjectOpen(false);
    setCreateProjectError("");
    setCreationNotice("");
    setParsedRows([]);
    setReviewedRows([]);
    setCanonicalLibrary(null);
    setParseErrors([]);
    setPreviewBatch(null);
    setSelectedItemIds(new Set());
    setApplyPending(false);
    setParsePending(false);
    setCompleted(false);
    setCloseConfirmOpen(false);
    return () => { importRequestGeneration.current += 1; };
  }, [open]);

  // Progress worth protecting: any step past the source picker, or parse /
  // review state already produced on step 1.
  const hasGuardedProgress =
    step >= 2 || parsedRows.length > 0 || reviewedRows.length > 0 || parseErrors.length > 0;
  const reviewedProgressCount = reviewedRows.filter((row) => RESOLVED_ROW_STATUSES.has(row.status)).length;

  const requestClose = () => {
    // Never allow closing while the apply request is in flight.
    if (createProjectPending || applyPending || parsePending) {
      return;
    }
    if (hasGuardedProgress && !completed) {
      setCloseConfirmOpen(true);
      return;
    }
    onClose();
  };
  if (!open) {
    return null;
  }

  const parseAndMatch = async (projectId: string) => {
    setPreviewBatch(null);
    setSelectedItemIds(new Set());
    const requestGeneration = ++importRequestGeneration.current;
    const errors: string[] = [];
    let parsed: ParsedImportRow[] = [];
    try {
      parsed = await parseImportSource(
        {
          fileName: sourceName || undefined,
          bytes: sourceBytes ?? undefined,
          text: sourceText || undefined
        },
        parameterActions
          ? { parseDtsFullDeps: { parseDtsImport: (input) => parameterActions.parseDtsImport(input) } }
          : undefined
      );
    } catch (error) {
      const details =
        error && typeof error === "object" && "details" in error
          ? (error as { details?: { code?: string } }).details
          : undefined;
      if (details?.code === "dts-include-unsupported") {
        errors.push(presentError(error, "DTS /include/ 暂不支持，请提供展开后的文件。"));
      } else {
        errors.push(presentError(error, "解析失败，请检查文件内容。"));
      }
    }
    if (requestGeneration !== importRequestGeneration.current) {
      return false;
    }
    try {
      const library = await libraryForImport(parameters, projectId, runtimeMode, apiClient);
      if (requestGeneration !== importRequestGeneration.current) {
        return false;
      }
      setCanonicalLibrary({ projectId, parameters: library });
      setReviewedRows(matchToLibrary(parsed, library, projectId));
    } catch (error) {
      if (requestGeneration !== importRequestGeneration.current) {
        return false;
      }
      errors.push(presentError(error, "无法加载当前项目的已发布参数，已停止匹配以免误建新定义。"));
      setReviewedRows([]);
      setCanonicalLibrary(null);
    }
    setParsedRows(parsed);
    setParseErrors(errors);
    return true;
  };

  const handleParseAndAdvance = async () => {
    if (parsePending || !targetProject) return;
    setParsePending(true);
    const request = parseAndMatch(targetProjectId);
    const generation = importRequestGeneration.current;
    try {
      if (await request) setStep(2);
    } finally {
      if (generation === importRequestGeneration.current) setParsePending(false);
    }
  };

  const applyProjectChange = (nextProjectId: string) => {
    setTargetProjectId(nextProjectId);
    void parseAndMatch(nextProjectId).then((isCurrentRequest) => {
      if (!isCurrentRequest) {
        return;
      }
      setPreviewBatch(null);
      setSelectedItemIds(new Set());
      setStep(2);
    });
  };

  const handleTargetProjectChange = (nextProjectId: string) => {
    setCreationNotice("");
    if (nextProjectId === targetProjectId) {
      return;
    }
    if (step >= 3) {
      setPendingProjectChangeId(nextProjectId);
      return;
    }
    importRequestGeneration.current += 1;
    setParsePending(false);
    setCanonicalLibrary(null);
    setTargetProjectId(nextProjectId);
  };

  const handleCreateProject = async (input: { name: string; code: string }) => {
    setCreateProjectPending(true);
    setCreateProjectError("");
    try {
      if (isApiMode) {
        const created = await adminClient.createProject({ name: input.name, code: input.code });
        onProjectCreated?.();
        // The creation committed. A failed selector refresh must not invite a second POST
        // or leave the old project selected for the upcoming import.
        const result = await parameterActions?.refresh({ notifyOnFailure: false }).catch(() => undefined);
        if (result && "projects" in result && result.projects.some(project => project.id === created.id)) {
          handleTargetProjectChange(created.id);
        } else {
          handleTargetProjectChange("");
          setCreationNotice(`${input.name} 已创建，项目列表尚未同步。请刷新页面，无需重复创建。`);
        }
      } else {
        const id = slugifyProjectCode(input.code) || `project-${Date.now()}`;
        dispatch({ type: "ADD_PARAMETER_ADMIN_PROJECT", project: { id, name: input.name, code: input.code } });
        handleTargetProjectChange(id);
      }
      setCreateProjectOpen(false);
    } catch (error) {
      setCreateProjectError(presentError(error, "创建项目失败，请稍后重试。"));
    } finally {
      setCreateProjectPending(false);
    }
  };

  const handleApproveRow = (rowId: string) => {
    setPreviewBatch(null);
    setReviewedRows((current) => current.map((row) => (row.rowId === rowId ? { ...row, status: "approved" as const } : row)));
  };

  const handleSkipRow = (rowId: string, reason: string) => {
    setPreviewBatch(null);
    setReviewedRows((current) =>
      current.map((row) => (row.rowId === rowId ? { ...row, status: "skipped" as const, skipReason: reason } : row))
    );
  };

  const handleUpdateRow = (rowId: string, patch: Partial<ParsedImportRow>) => {
    setPreviewBatch(null);
    setReviewedRows((current) => {
      const updated = current.map((row) => (row.rowId === rowId ? { ...row, ...patch } : row));
      return reconcileReviewedRows(updated, importParameters, targetProjectId);
    });
  };

  const handleConfirmNewRow = (rowId: string, patch: Partial<ParsedImportRow>) => {
    setPreviewBatch(null);
    setReviewedRows((current) =>
      current.map((row) => (row.rowId === rowId ? { ...row, ...patch, status: "new-confirmed" as const } : row))
    );
  };

  return (
    <DesignProvider>
      <ModalDialog
        open
        onDismiss={requestClose}
        className="submission-dialog submission-dialog--wide parameter-import-wizard"
      >
        {({ titleId }) => (
          <>
          <div className="submission-dialog-head param-admin-editor-dialog-head">
            <div className="param-admin-editor-dialog-head-text">
              <h2 id={titleId}>项目值批量导入</h2>
              <p className="text-sm text-muted-foreground">{completed ? "导入处理完成" : `步骤 ${step} / 5`}</p>
              <p>{completed ? "保留本次处理回执，继续完成项目参数审核。" : "选择目标项目与导入来源，逐步核对后再应用变更。"}</p>
            </div>
            <Button {...actionStyle("ghost")} htmlType="button" className="audit-dialog-close-icon" disabled={parsePending || applyPending || createProjectPending} onClick={requestClose} aria-label="关闭">
              <CircleX size={22} strokeWidth={1.75} aria-hidden="true" />
            </Button>
          </div>

          <nav className="parameter-import-wizard-steps" aria-label="导入步骤">
            {WIZARD_STEP_LABELS.map((label, index) => {
              const stepNumber = (index + 1) as ParameterImportWizardStep;
              const classNames = [
                step === stepNumber ? "active" : "",
                step > stepNumber ? "complete" : ""
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <span key={label} className={classNames || undefined} aria-current={step === stepNumber ? "step" : undefined}>
                  <small>{stepNumber}</small>
                  {label}
                </span>
              );
            })}
          </nav>

          {step >= 3 && targetProject ? (
            <div className="parameter-import-wizard-project-bar">
              <div className="parameter-import-wizard-project-readonly" aria-label="目标项目">
                <span className="parameter-import-wizard-project-readonly__label">目标项目</span>
                <strong>
                  {projectPath(targetProject.id, targetProject.name, targetProject.platformNames)}（{targetProject.code}）
                </strong>
              </div>
            </div>
          ) : null}

          {step === 1 && creationNotice ? <p role="alert">{creationNotice}</p> : null}
          {step === 1 ? (
            <StepSourceAndProject
              projects={projects}
              targetProjectId={targetProject?.id ?? ""}
              onTargetProjectChange={handleTargetProjectChange}
              onCreateProject={() => {
                setCreateProjectError("");
                setCreateProjectOpen(true);
              }}
              sourceName={sourceName}
              sourceText={sourceText}
              sourceBytes={sourceBytes}
              sourceFromFile={sourceFromFile}
              onSourceChange={({ name, text, bytes, sourceFromFile: fromFile }) => {
                setSourceName(name);
                setSourceText(text);
                setSourceBytes(bytes);
                setSourceFromFile(fromFile);
              }}
              onDownloadTemplate={downloadImportTemplate}
              onNext={handleParseAndAdvance}
              pending={parsePending}
            />
          ) : step === 2 ? (
            <StepParseReport
              parsedRows={parsedRows}
              reviewedRows={reviewedRows}
              parseErrors={parseErrors}
              onBack={() => setStep(1)}
              onNext={() => setStep(3)}
            />
          ) : step === 3 ? (
            <StepRowReview
              reviewedRows={reviewedRows}
              projects={projects}
              moduleNames={moduleNames}
              libraryParameters={libraryParameters}
              onApproveRow={handleApproveRow}
              onSkipRow={handleSkipRow}
              onUpdateRow={handleUpdateRow}
              onConfirmNewRow={handleConfirmNewRow}
              onBack={() => setStep(2)}
              onNext={() => setStep(4)}
            />
          ) : step === 4 ? (
            <StepBatchPreview
              targetProjectId={targetProjectId}
              sourceName={sourceName}
              reviewedRows={reviewedRows}
              parameterActions={parameterActions}
              dispatch={dispatch}
              previewBatch={previewBatch}
              selectedItemIds={selectedItemIds}
              onPreviewBatchChange={setPreviewBatch}
              onSelectedItemIdsChange={setSelectedItemIds}
              onBack={() => setStep(3)}
              onNext={() => setStep(5)}
            />
          ) : (
            <StepConfirmApply
              project={projects.find((project) => project.id === targetProjectId)}
              sourceName={sourceName}
              previewBatch={previewBatch}
              selectedItemIds={selectedItemIds}
              reviewedRows={reviewedRows}
              parameterActions={parameterActions}
              dispatch={dispatch}
              onBack={() => setStep(4)}
              onApplied={onClose}
              onCompleted={() => setCompleted(true)}
              onNavigate={onNavigate}
              onPendingChange={setApplyPending}
            />
          )}
          </>
        )}
      </ModalDialog>

      <ConfirmDialog
        open={pendingProjectChangeId !== null}
        title="更换目标项目"
        description={PROJECT_CHANGE_RESET_MESSAGE}
        confirmLabel="确认更换"
        onConfirm={() => {
          if (pendingProjectChangeId) {
            applyProjectChange(pendingProjectChangeId);
          }
          setPendingProjectChangeId(null);
        }}
        onCancel={() => setPendingProjectChangeId(null)}
      />

      <ConfirmDialog
        open={closeConfirmOpen}
        title="退出批量导入向导？"
        description={
          <p>
            关闭后将丢弃当前导入进度
            {reviewedProgressCount > 0 ? `（已核对 ${reviewedProgressCount} 行）` : ""}
            ，下次需要重新上传并核对。
          </p>
        }
        confirmLabel="丢弃并退出"
        cancelLabel="继续导入"
        tone="danger"
        onCancel={() => setCloseConfirmOpen(false)}
        onConfirm={() => {
          setCloseConfirmOpen(false);
          onClose();
        }}
      />

      <ProjectAdminFormDialog
        open={createProjectOpen}
        mode="create"
        loading={createProjectPending}
        error={createProjectError}
        onClose={() => {
          if (!createProjectPending) {
            setCreateProjectOpen(false);
            setCreateProjectError("");
          }
        }}
        onSubmit={handleCreateProject}
      />
    </DesignProvider>
  );
}
