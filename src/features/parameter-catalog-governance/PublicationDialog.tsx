import { SelectControl } from "@/components/common/SelectControl";
import { Button, Checkbox, Input } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useEffect, useId, useState } from "react";
import type { SharedDtsiRecognitionReference } from "@wiseeff/dto-schemas";

import type { CatalogActorKind } from "@/application/parameter-catalog/authority";
import type { CatalogDomainState } from "@/application/parameter-catalog/states";
import type { ParameterCatalogGovernanceRepository } from "@/application/ports/ParameterCatalogGovernanceRepository";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ModalDialog } from "@/components/common/ModalDialog";
import { listAllCanonicalPages } from "@/components/parameter-admin-next/CanonicalSubjectPlacementPanel";
import type {
  CatalogSubjectResponse
} from "@/infrastructure/http/parameterCatalogDtos";
import { catalogSubjectTypeLabel } from "@/features/parameter-catalog/catalogPresentation";
import "@/features/parameter-catalog/parameter-catalog.css";

import { createGovernanceIdempotencyKey } from "./governanceState";
import { clearStoredPublicationJob } from "./publicationJobStorage";
import { usePublicationFlow } from "./usePublicationFlow";
import { PublicationConfirmation } from "./PublicationConfirmation";
import { DtsExamplesEditor } from "./DtsExamplesEditor";
import { publicationSurfaceAdvisory, type PublicationSurfaceItem } from "./publicationSurface";
import {
  buildPublicationChangeSet,
  definitionContentOf,
  canExecutePublicationAction,
  canSavePublicationDraft,
  emptyPublicationDraft,
  parsePublicationExamples,
  parsePublicationDtsExamples,
  fingerprintPublicationDraft,
  publicationApprovalCopy,
  publicationCopy,
  publicationDialogTitle,
  publicationDriverCardinalities,
  publicationDriverNatures,
  publicationFailureCopy,
  publicationFieldError,
  publicationJobIsPending,
  publicationMustRePreview,
  publicationPreviewIsStale,
  publicationStatusCopy,
  publicationSuccessKind,
  publicationSupportedUnits,
  publicationValueTypeLabel,
  publicationSupportedValueTypes,
  valueSchemaOf,
  type PublicationDraft,
  type PublicationSubjectKind,
  type PublicationValueType
} from "./publicationState";

type SubjectItem = CatalogSubjectResponse["item"];

export type PublicationDialogProps = {
  open: boolean;
  intent?: "create-definition" | "create-subject";
  initialSubjectId?: string;
  initialOwnerSubjectId?: string;
  sourcePrefill?: { compatible: string; label: string; href: string; reference: SharedDtsiRecognitionReference };
  onAddDefinition?: (subjectId: string) => void;
  onBatchRegistration?: (subjectId: string) => void;
  actor: CatalogActorKind;
  sessionPermissions?: readonly string[] | null;
  domainState: CatalogDomainState;
  catalog: ParameterCatalogRepository;
  governance: ParameterCatalogGovernanceRepository;
  catalogReleaseId: string;
  currentPersonId: string;
  organizationId: string;
  publicationSurface?: PublicationSurfaceItem | null;
  createIdempotencyKey?: () => string;
  onOpenChange: (open: boolean) => void;
  onCompleted?: () => void;
  onRefreshEvidence?: () => void | Promise<void>;
};

export function PublicationDialog({
  open,
  intent = "create-definition",
  initialSubjectId = "",
  initialOwnerSubjectId = "",
  sourcePrefill,
  onAddDefinition,
  onBatchRegistration,
  actor,
  sessionPermissions,
  domainState,
  catalog,
  governance,
  catalogReleaseId,
  currentPersonId,
  organizationId,
  publicationSurface,
  createIdempotencyKey,
  onOpenChange,
  onCompleted,
  onRefreshEvidence
}: PublicationDialogProps) {
  const surfaceAllowsAuthoring = publicationSurface?.authoringAllowed === true;
  const surfaceAllowsPublishing = publicationSurface?.publishingAllowed === true;
  // A healthy surface carries no advisory: it stays silent instead of restating
  // that publishing is enabled.
  const publicationAdvisory = publicationSurface
    ? publicationSurfaceAdvisory(publicationSurface)
    : null;
  const canPreview =
    surfaceAllowsAuthoring &&
    canExecutePublicationAction(actor, "preview-publication", domainState, sessionPermissions);
  const canSaveDraft =
    surfaceAllowsAuthoring && canSavePublicationDraft(actor, domainState, sessionPermissions);
  const flow = usePublicationFlow({
    catalog, catalogReleaseId, currentPersonId, organizationId,
    createIdempotencyKey, onCompleted, onRefreshEvidence,
  });
  const {
    candidate, candidateVerified, previewFingerprint, job, pending, setPending,
    failure, setFailure, confirm, setConfirm, gateRef, pollJob,
  } = flow;
  const canPublish = (publicationSurface?.reviewHighRiskAllowed === true
    && canExecutePublicationAction(actor, "review-high-risk-publication", domainState, sessionPermissions))
    || (candidate?.riskClass === "low" && surfaceAllowsPublishing
      && canExecutePublicationAction(actor, "publish-publication", domainState, sessionPermissions));
  const formId = useId();
  const initialDraft = (): PublicationDraft => ({ ...emptyPublicationDraft(), mode: intent, subjectId: initialSubjectId,
    ...(intent === "create-subject" ? { nature: "", cardinality: "", selectorValue: sourcePrefill?.compatible ?? "",
      ...(initialOwnerSubjectId ? { subjectKind: "node-type", ownerSubjectId: initialOwnerSubjectId } : {}) } : {}) });
  const [draft, setDraft] = useState<PublicationDraft>(initialDraft);
  const [subjects, setSubjects] = useState<SubjectItem[]>([]);
  const [subjectReadEpoch, setSubjectReadEpoch] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [proposalId, setProposalId] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<{ input: keyof PublicationDraft; message: string } | null>(
    null
  );
  const [leaveConfirm, setLeaveConfirm] = useState(false);
  const [draftSaved, setDraftSaved] = useState(false);

  const previewStale = publicationPreviewIsStale(previewFingerprint, draft) ||
    Boolean(candidate && (!candidateVerified || candidate.expectedBaseReleaseId !== catalogReleaseId));
  const selectedSubject = subjects.find((item) => item.id === draft.subjectId) ?? null;
  const selectedSubjectKind = selectedSubject?.canonicalType ?? selectedSubject?.type;
  const definitionDraft = { ...draft, subjectKind: selectedSubjectKind ?? draft.subjectKind };
  const publishedSubjects = subjects.filter((item) => item.membership.status === "active" && item.registration.status !== "retired");
  const publishedSubjectIds = new Set(publishedSubjects.map((item) => item.id));
  const publishedDrivers = publishedSubjects.filter((item) => item.type === "driver" && (item.canonicalType ?? item.type) === "driver");
  const requiresOwner = draft.mode === "create-subject" && draft.subjectKind === "node-type" &&
    Boolean(draft.ownerSubjectId || initialOwnerSubjectId);
  const ownerAllowed = !requiresOwner || publishedDrivers.some((item) => item.id === draft.ownerSubjectId);
  const targetAllowed = !loading && !loadError && ((draft.mode === "create-subject" && ownerAllowed) ||
    (draft.mode === "create-definition" && publishedSubjectIds.has(draft.subjectId)));
  const targetUnavailable = !loading && !loadError && draft.mode === "create-definition" &&
    Boolean(draft.subjectId) && !targetAllowed;
  useEffect(() => {
    if (!targetAllowed) setConfirm(null);
  }, [targetAllowed]);
  const mustRePreview = publicationMustRePreview({
    previewStale,
    jobStatus: job?.status,
    failureReason: job?.failure?.reason
  });
  const succeeded = job ? publicationSuccessKind(job) : null;
  const draftDirty =
    draft.mode !== "revise-definition" && !succeeded &&
    fingerprintPublicationDraft(draft) !== fingerprintPublicationDraft(initialDraft());
  const fieldsComplete = draft.mode === "create-subject"
    ? Boolean(draft.selectorValue.trim() && (draft.subjectKind !== "driver" || draft.nature && draft.cardinality))
    : Boolean(draft.propertyKey.trim() && draft.displayName.trim() && draft.subjectId);

  useEffect(() => {
    if (!open || !draftDirty) {
      return undefined;
    }
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [open, draftDirty]);

  const requestClose = () => {
    if (draftDirty && !leaveConfirm) {
      setLeaveConfirm(true);
      return;
    }
    setLeaveConfirm(false);
    onOpenChange(false);
  };

  const patchDraft = (patch: Partial<PublicationDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setFailure(null);
    setFieldError(null);
  };
  useEffect(() => {
    if (!open) {
      flow.stopPolling();
      return undefined;
    }
    setFieldError(null);
    setProposalId(null);
    setDraftSaved(false);
    const stored = flow.restore(false, (record) =>
      fingerprintPublicationDraft({ ...emptyPublicationDraft(), ...record.draft }));
    if (stored) {
      const restoredDraft = { ...emptyPublicationDraft(), ...stored.draft };
      setDraft(restoredDraft);
    } else {
      setDraft(initialDraft());
    }
    return flow.stopPolling;
  }, [open, catalog, currentPersonId, organizationId, intent, initialSubjectId, initialOwnerSubjectId, sourcePrefill]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setSubjects([]);
    void (async () => {
      try {
        const listed = await listAllCanonicalPages((query) => catalog.listSubjects(query), { catalogReleaseId });
        if (!cancelled) setSubjects(listed);
      } catch {
        if (!cancelled) {
          setLoadError("主体列表加载失败，请稍后重试。");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, catalog, catalogReleaseId, subjectReadEpoch]);

  useEffect(() => {
    setProposalId(null);
    setDraftSaved(false);
  }, [catalogReleaseId]);

  const retryPublicationState = async () => {
    setPending(true);
    try {
      await onRefreshEvidence?.();
      setFailure(null);
      setSubjectReadEpoch((value) => value + 1);
    } catch (error) {
      setFailure(publicationFailureCopy(error));
    } finally {
      setPending(false);
    }
  };

  const captureError = (error: unknown) => {
    setFieldError(publicationFieldError(error));
    flow.captureError(error);
  };

  const validateExamples = () => {
    if (draft.mode === "create-subject") return true;
    try {
      parsePublicationExamples(draft);
    } catch (error) {
      setFieldError({ input: "examples", message: `${error instanceof Error ? error.message : publicationCopy.invalidExamples}当前输入已保留。` });
      return false;
    }
    try {
      parsePublicationDtsExamples(definitionDraft);
      return true;
    } catch (error) {
      setFieldError({ input: "dtsExamples", message: `${error instanceof Error ? error.message : publicationCopy.dtsExamples}当前输入已保留。` });
      return false;
    }
  };

  const saveDraft = async () => {
    if (!canSaveDraft || !targetAllowed || pending || !fieldsComplete || !draft.reason.trim()) {
      return;
    }
    if (draft.mode === "create-definition" && !draft.subjectId) {
      return;
    }
    if (draft.mode === "revise-definition" && !draft.definitionId) {
      return;
    }
    if (draft.mode === "create-subject" && !draft.selectorValue.trim()) {
      return;
    }
    if (!validateExamples() || !gateRef.current.begin()) {
      return;
    }
    setPending(true);
    try {
      const created = await governance.createProposal(
        {
          base: { catalogReleaseId },
          requestedChange: draft.mode === "create-subject" ? {
            kind: "create-subject", changeSet: buildPublicationChangeSet(draft),
            ...(sourcePrefill?{sourceReference:sourcePrefill.reference}:{})
          } : {
            kind:
              draft.mode === "revise-definition"
                  ? "revise-definition"
                  : "create-definition",
            ...(draft.mode === "create-definition" ? { subjectId: draft.subjectId } : {}),
            ...(draft.mode === "revise-definition" ? { definitionId: draft.definitionId } : {}),
            propertyKey: draft.propertyKey.trim(),
            content: definitionContentOf(definitionDraft)
          },
          reason: draft.reason.trim()
        },
        {
          catalogReleaseId,
          idempotencyKey: (createIdempotencyKey ?? createGovernanceIdempotencyKey)()
        }
      );
      setProposalId(created.item.id);
      setDraftSaved(true);
      setFailure(null);
    } catch (error) {
      captureError(error);
    } finally {
      gateRef.current.finish();
      setPending(false);
    }
  };

  const runPreview = async () => {
    if (!canPreview || !targetAllowed || pending || !fieldsComplete) {
      return;
    }
    if (draft.mode === "create-definition" && !draft.subjectId) {
      return;
    }
    if (draft.mode === "revise-definition" && !draft.definitionId) {
      return;
    }
    if (!fieldsComplete) {
      return;
    }
    if (!validateExamples()) return;
    await flow.preview(async () => {
      const created = await catalog.createPublicationCandidate(
        { changeSet: buildPublicationChangeSet(draft.mode === "create-subject" ? draft : definitionDraft), ...(proposalId ? { proposalId } : {}) },
        { catalogReleaseId },
      );
      setFieldError(null);
      return created.item;
    }, fingerprintPublicationDraft(draft), captureError);
  };

  const runPublish = async () => {
    if (
      !canPublish ||
      !targetAllowed ||
      pending ||
      !candidate ||
      publicationMustRePreview({
        previewStale,
        jobStatus: job?.status,
        failureReason: job?.failure?.reason
      })
    ) {
      return;
    }
    await flow.publish(draft, false, captureError);
  };

  const status = job ? publicationStatusCopy(job) : null;
  const catalogSucceeded = job ? publicationSuccessKind(job) : null;
  const addedSubjectId = candidate?.impactSummary.addedSubjectIds?.[0] ?? null;
  const registrationTargetId = requiresOwner
    ? (publishedDrivers.find((item) => item.id === draft.ownerSubjectId)?.registration.status === "unregistered" ? draft.ownerSubjectId : null)
    : addedSubjectId;
  const describedById = `${formId}-help`;
  const fieldMessageId = `${formId}-field`;

  return (
    <DesignProvider>
      <ModalDialog
        open={open}
        onDismiss={pending ? undefined : requestClose}
        className="confirm-dialog governance-confirm-dialog parameter-catalog-publication-dialog"
        backdropClassName="param-admin-modal-backdrop"
        describedBy
      >
        {({ titleId, descriptionId }) => (
          <>
            <h2 id={titleId}>{draft.mode === "revise-definition" ? "历史发布任务" : publicationDialogTitle(draft.mode)}</h2>
            <div className="confirm-dialog__scroll">
              <div id={descriptionId} className="governance-confirm-dialog__body">
                <p id={describedById}>{draft.mode === "create-subject"
                  ? "参数定义可在主体发布后补充。" : "此处编写共享参数规范，项目取值在项目工作台修改。"}</p>
                {publicationAdvisory ? (
                  <p role="status" data-tone={publicationAdvisory.tone}>
                    {publicationAdvisory.message}
                  </p>
                ) : null}
                {status ? (
                  <p
                    role="status"
                    data-publication-status={job?.status}
                    data-tone={status.tone}
                    className={
                      status.tone === "danger"
                        ? "governance-confirm-dialog__error"
                        : "parameter-catalog-publication-dialog__status"
                    }
                  >
                    {status.message}
                  </p>
                ) : null}
                {failure ? (
                  <p
                    className="governance-confirm-dialog__error"
                    role="alert"
                    data-preserve-input="true"
                    data-silent-retry="false"
                  >
                    {failure}
                  </p>
                ) : null}
                {loadError ? (
                  <p className="governance-confirm-dialog__error" role="alert">
                    {loadError}
                    <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={loading || pending}
                      onClick={() => setSubjectReadEpoch((value) => value + 1)}>重试</Button>
                  </p>
                ) : null}
                {targetUnavailable ? <p role="alert" className="governance-confirm-dialog__error">
                  所选主体当前不可编写，请重新选择有效主体。
                </p> : null}
                {!loading && !loadError && !ownerAllowed ? <p role="alert" className="governance-confirm-dialog__error">
                  所选驱动当前不可编写，请重新选择有效驱动。
                </p> : null}
                {!loading && draft.mode === "create-definition" && publishedSubjects.length === 0 ? (
                  <p>{publicationCopy.unpublishedEmpty}</p>
                ) : null}
                {draft.mode === "revise-definition" ? <p role="status">
                  此处仅跟踪已有发布任务。修改已有定义，请关闭此窗口后使用目录列表中的“编辑”。
                </p> : null}
                {canPreview && !catalogSucceeded && draft.mode !== "revise-definition" ? (
                  <div className="parameter-catalog-publication-dialog__form">
                    {draft.mode === "create-subject" ? (
                      <>
                        {sourcePrefill ? <p className="shared-dtsi-source-context">来源：<a href={sourcePrefill.href} target="_blank" rel="noreferrer">{sourcePrefill.label}</a>。仅预填 compatible 标识；驱动性质与实例基数须单独确认。</p> : null}
                        <label>
                          {publicationCopy.subjectKindPick}
                          <SelectControl
                            ariaLabel={publicationCopy.subjectKindPick}
                            disabled={Boolean(sourcePrefill || initialOwnerSubjectId)}
                            value={draft.subjectKind}
                            onValueChange={(value) =>
                              patchDraft({ subjectKind: value as PublicationSubjectKind, ownerSubjectId: "" })
                            }
                            options={[{ value: "driver", label: publicationCopy.driver }, { value: "node-type", label: publicationCopy.nodeType },
                              { value: "configuration-schema", label: publicationCopy.configurationSchema }]}
                          />
                        </label>
                        {draft.subjectKind === "node-type" ? <label>
                          所属驱动
                          <SelectControl ariaLabel="所属驱动" value={draft.ownerSubjectId} disabled={loading || pending}
                            onValueChange={(value) => patchDraft({ ownerSubjectId: value })}
                            options={[
                              { value: "", label: initialOwnerSubjectId ? "选择所属驱动" : "独立节点类型（无所属驱动）" },
                              ...(draft.ownerSubjectId && !ownerAllowed ? [{ value: draft.ownerSubjectId, label: "原驱动（当前不可编写）", disabled: true }] : []),
                              ...publishedDrivers.map((item) => ({ value: item.id, label: item.canonicalName }))
                            ]} />
                          <span className="muted">子节点继承所属驱动的业务归属与登记状态。发布后所属驱动不可变更。</span>
                        </label> : null}
                        <label>
                          {publicationCopy.selectorValue[draft.subjectKind]}
                          <Input data-slot="input"
                            aria-label={publicationCopy.selectorValue[draft.subjectKind]}
                            value={draft.selectorValue}
                            readOnly={Boolean(sourcePrefill)}
                            onChange={(event) => patchDraft({ selectorValue: event.target.value })}
                          />
                        </label>
                        {draft.subjectKind === "driver" ? (
                          <>
                            <label>
                              {publicationCopy.nature}
                              <SelectControl
                                ariaLabel={publicationCopy.nature}
                                value={draft.nature}
                                onValueChange={(value) =>
                                  patchDraft({ nature: value as PublicationDraft["nature"] })
                                }
                                options={[{ value: "", label: "选择驱动性质" }, ...publicationDriverNatures.map((nature) => ({
                                  value: nature,
                                  label: nature === "physical-device" ? publicationCopy.naturePhysical : publicationCopy.natureLogical
                                }))]}
                              />
                            </label>
                            <label>
                              {publicationCopy.cardinality}
                              <SelectControl
                                ariaLabel={publicationCopy.cardinality}
                                value={draft.cardinality}
                                onValueChange={(value) =>
                                  patchDraft({
                                    cardinality: value as PublicationDraft["cardinality"]
                                  })
                                }
                                options={[{ value: "", label: "选择实例基数" }, ...publicationDriverCardinalities.map((cardinality) => ({
                                  value: cardinality,
                                  label: cardinality === "multiple" ? publicationCopy.cardinalityMultiple : publicationCopy.cardinalitySingleton
                                }))]}
                              />
                            </label>
                          </>
                        ) : null}
                      </>
                    ) : (
                    <>
                    <label>
                      {publicationCopy.subject}
                      <SelectControl
                        ariaLabel={publicationCopy.subject}
                        value={draft.subjectId}
                        ariaInvalid={fieldError?.input === "subjectId"}
                        ariaDescribedBy={fieldError?.input === "subjectId" ? fieldMessageId : describedById}
                        onValueChange={(value) => patchDraft({ subjectId: value, supportsDtsHotReload: undefined })}
                        options={[{ value: "", label: "选择主体" },
                          ...(draft.subjectId && !publishedSubjectIds.has(draft.subjectId) ? [{ value: draft.subjectId, label: `${selectedSubject?.canonicalName || "原主体"}（当前不可编写）`, disabled: true }] : []),
                          ...publishedSubjects.map((item) => ({ value: item.id, label: `${catalogSubjectTypeLabel(item.type)} · ${item.canonicalName}` }))]}
                      />
                    </label>
                    </>
                    )}
                    {draft.mode !== "create-subject" ? <>
                    <label>
                      {publicationCopy.propertyKey}
                      <Input data-slot="input"
                        aria-label={publicationCopy.propertyKey}
                        value={draft.propertyKey}
                        status={fieldError?.input === "propertyKey" ? "error" : undefined}
                        aria-invalid={fieldError?.input === "propertyKey"}
                        aria-describedby={fieldError?.input === "propertyKey" ? fieldMessageId : describedById}
                        onChange={(event) => patchDraft({ propertyKey: event.target.value })}
                      />
                    </label>
                    <label>
                      {publicationCopy.displayName}
                      <Input data-slot="input"
                        aria-label={publicationCopy.displayName}
                        value={draft.displayName}
                        status={fieldError?.input === "displayName" ? "error" : undefined}
                        aria-invalid={fieldError?.input === "displayName"}
                        onChange={(event) => patchDraft({ displayName: event.target.value })}
                      />
                    </label>
                    <label>
                      {publicationCopy.documentation}
                      <Input.TextArea data-slot="textarea"
                        aria-label={publicationCopy.documentation}
                        value={draft.documentation}
                        status={fieldError?.input === "documentation" ? "error" : undefined}
                        aria-invalid={fieldError?.input === "documentation"}
                        onChange={(event) => patchDraft({ documentation: event.target.value })}
                      />
                    </label>
                    <label>
                      {publicationCopy.valueType}
                      <SelectControl
                        ariaLabel={publicationCopy.valueType}
                        value={draft.valueType}
                        onValueChange={(value) =>
                          patchDraft({ valueType: value as PublicationValueType })
                        }
                        options={publicationSupportedValueTypes.map((type) => ({ value: type, label: publicationValueTypeLabel(type) }))}
                      />
                    </label>
                    {draft.valueType === "integer" || draft.valueType === "number" ? (
                      <>
                        <label>
                          {publicationCopy.minimum}
                          <Input data-slot="input"
                            aria-label={publicationCopy.minimum}
                            inputMode="decimal"
                            value={draft.minimum}
                            onChange={(event) => patchDraft({ minimum: event.target.value })}
                          />
                        </label>
                        <label>
                          {publicationCopy.maximum}
                          <Input data-slot="input"
                            aria-label={publicationCopy.maximum}
                            inputMode="decimal"
                            value={draft.maximum}
                            onChange={(event) => patchDraft({ maximum: event.target.value })}
                          />
                        </label>
                      </>
                    ) : null}
                    <label>
                      {publicationCopy.unit}
                      <Input data-slot="input"
                        aria-label={publicationCopy.unit}
                        list="publication-unit-options"
                        value={draft.unit}
                        onChange={(event) => patchDraft({ unit: event.target.value })}
                        placeholder={publicationCopy.unitNone}
                      />
                      <datalist id="publication-unit-options">
                        {publicationSupportedUnits.map((unit) => (
                          <option key={unit} value={unit} />
                        ))}
                      </datalist>
                    </label>
                    <label>
                      {publicationCopy.examples}
                      <Input.TextArea data-slot="textarea"
                        aria-label={publicationCopy.examples}
                        status={fieldError?.input === "examples" ? "error" : undefined}
                        aria-invalid={fieldError?.input === "examples"}
                        aria-describedby={fieldError?.input === "examples" ? fieldMessageId : describedById}
                        value={draft.examples}
                        rows={4}
                        placeholder={publicationCopy.examplesPlaceholder}
                        onChange={(event) => patchDraft({ examples: event.target.value })}
                      />
                    </label>
                    {selectedSubjectKind === "driver" || selectedSubjectKind === "node-type" ? <>
                      <Checkbox checked={draft.supportsDtsHotReload === true}
                        onChange={event => patchDraft({ supportsDtsHotReload: event.target.checked || undefined })}>
                        {publicationCopy.supportsDtsHotReload}
                      </Checkbox>
                      <DtsExamplesEditor examples={draft.dtsExamples} propertyKey={draft.propertyKey} schema={valueSchemaOf(draft)}
                        onChange={(dtsExamples) => patchDraft({ dtsExamples })} />
                    </> : null}
                    </> : null}
                    <label>
                      {publicationCopy.reason}
                      <Input.TextArea data-slot="textarea"
                        rows={3}
                        aria-label={publicationCopy.reason}
                        value={draft.reason}
                        onChange={(event) => patchDraft({ reason: event.target.value })}
                      />
                    </label>
                  </div>
                ) : !canPreview ? (
                  <p>{publicationCopy.authorRequired}</p>
                ) : null}
                {fieldError ? (
                  <p id={fieldMessageId} className="governance-confirm-dialog__error" role="alert">
                    {fieldError.message}
                  </p>
                ) : null}
                {draftSaved && !catalogSucceeded ? <p>{publicationCopy.draftSaved}</p> : null}
                {previewStale && candidate && !catalogSucceeded ? <p>{publicationCopy.previewStale}</p> : null}
                {candidate && !previewStale && !catalogSucceeded ? (
                  <dl className="parameter-catalog-publication-dialog__preview" aria-label="发布预览">
                    <div>
                      <dt>{publicationCopy.added}</dt>
                      <dd>{candidate.impactSummary.addedDefinitionCount}</dd>
                    </div>
                    <div>
                      <dt>{publicationCopy.changed}</dt>
                      <dd>{candidate.impactSummary.changedDefinitionCount}</dd>
                    </div>
                    {draft.mode === "create-definition" && (selectedSubjectKind === "driver" || selectedSubjectKind === "node-type") ? <div>
                      <dt>{publicationCopy.supportsDtsHotReload}</dt>
                      <dd>{draft.supportsDtsHotReload ? "是" : "否"}</dd>
                    </div> : null}
                    <div>
                      <dt>{publicationCopy.addedSubjects}</dt>
                      <dd>{candidate.impactSummary.addedSubjectCount}</dd>
                    </div>
                    <div>
                      <dt>{publicationCopy.risk}</dt>
                      <dd>
                        {candidate.riskClass === "high" ? publicationCopy.riskHigh : publicationCopy.riskLow}
                      </dd>
                    </div>
                    <div>
                      <dt>{publicationCopy.approval}</dt>
                      <dd>{publicationApprovalCopy(candidate.riskClass)}</dd>
                    </div>
                    <div>
                      <dt>{publicationCopy.scope}</dt>
                      <dd>{draft.mode === "create-subject" ? "主体发布到共享目录，组织登记与项目配置分别维护。" : publicationCopy.sharedScope}</dd>
                    </div>
                  </dl>
                ) : null}
                {candidate && !previewStale && !catalogSucceeded && draft.subjectKind === "driver" && candidate.riskClass === "high" && candidate.impactSummary.addedSubjectCount > 0 ? (
                  <p>{publicationCopy.fallbackImpact}</p>
                ) : null}
                {candidate && !previewStale && draft.mode === "revise-definition" && draft.reviseClass === "semantic" ? (
                  <p>{publicationCopy.catalogNotAdopted}</p>
                ) : null}
                {catalogSucceeded && addedSubjectId && requiresOwner ? <p>子节点随所属驱动一同登记，可在模块管理中调整本组织的所属驱动或单独移除、恢复。</p> : null}
                {catalogSucceeded && addedSubjectId && !requiresOwner && !onBatchRegistration ? (
                  <p>{publicationCopy.registerFollowupHint}</p>
                ) : null}
              </div>
            </div>
            <div className="dialog-actions">
              {draft.mode === "revise-definition" && job && !publicationJobIsPending(job) ? (
                <Button {...actionStyle("primary", "sm")} htmlType="button" onClick={() => {
                  clearStoredPublicationJob();
                  flow.reset();
                  setDraft(emptyPublicationDraft());
                }}>结束跟踪并开始新增</Button>
              ) : null}
              {canSaveDraft && !catalogSucceeded && draft.mode !== "revise-definition" ? (
                <Button
                  {...actionStyle("outline", "sm")} htmlType="button"
                  disabled={!targetAllowed || pending || !draft.reason.trim() || !fieldsComplete}
                  onClick={() => void saveDraft()}
                >
                  {pending ? publicationCopy.processing : publicationCopy.saveDraft}
                </Button>
              ) : null}
              {canPreview && !catalogSucceeded && (!candidate || mustRePreview) && draft.mode !== "revise-definition" ? (
                <Button
                  {...actionStyle("primary", "sm")} htmlType="button"
                  disabled={
                    pending ||
                    !targetAllowed ||
                    !fieldsComplete
                  }
                  onClick={() => setConfirm("preview")}
                >
                  {mustRePreview ? publicationCopy.rebase : publicationCopy.preview}
                </Button>
              ) : null}
              {canPublish && candidate && !catalogSucceeded && draft.mode !== "revise-definition" ? (
                <Button
                  {...actionStyle("primary", "sm")} htmlType="button"
                  disabled={
                    pending ||
                    !targetAllowed ||
                    !candidate ||
                    mustRePreview ||
                    publicationJobIsPending(job)
                  }
                  title={!canPublish ? "缺少发布权限" : undefined}
                  onClick={() => setConfirm("publish")}
                >
                  {pending ? publicationCopy.processing : publicationCopy.publish}
                </Button>
              ) : null}
              {catalogSucceeded && addedSubjectId && onAddDefinition ? <Button {...actionStyle("primary", "sm")} htmlType="button"
                onClick={() => onAddDefinition(addedSubjectId)}>新增参数定义</Button> : null}
              {catalogSucceeded && registrationTargetId && onBatchRegistration ? (
                <Button
                  {...actionStyle("outline", "sm")} htmlType="button"
                  disabled={pending}
                  onClick={() => onBatchRegistration(registrationTargetId)}
                >
                  {requiresOwner ? "前往登记所属驱动" : publicationCopy.batchRegistration}
                </Button>
              ) : null}
              {job && publicationJobIsPending(job) ? (
                <Button
                  {...actionStyle("ghost", "sm")} htmlType="button"
                  onClick={() => void pollJob(job.id)}
                >
                  {publicationCopy.refreshJob}
                </Button>
              ) : null}
              {onRefreshEvidence && (failure || job?.status === "needs-rebase" || job?.failure?.reason === "needs-rebase" || publicationAdvisory) && draft.mode !== "revise-definition" ? (
                <Button
                  {...actionStyle("ghost", "sm")} htmlType="button"
                  disabled={pending}
                  onClick={() => void retryPublicationState()}
                >
                  更新发布状态
                </Button>
              ) : null}
              <Button
                {...actionStyle("ghost", "sm")} htmlType="button"
                disabled={pending}
                onClick={requestClose}
              >
                关闭
              </Button>
            </div>
          </>
        )}
      </ModalDialog>
      <PublicationConfirmation confirm={confirm} allowed={targetAllowed && (confirm === "publish" ? canPublish : canPreview)}
        risk={candidate?.riskClass ?? "high"} pending={pending}
        onPreview={() => void runPreview()} onPublish={() => void runPublish()} onCancel={() => setConfirm(null)} />
      <ConfirmDialog
        open={leaveConfirm}
        title="离开未保存的编写"
        description={<p>当前正文尚未发布。离开将保留本机定位，但不把未保存内容当作已生效。</p>}
        confirmLabel="离开"
        cancelLabel="继续编写"
        onConfirm={() => {
          setLeaveConfirm(false);
          onOpenChange(false);
        }}
        onCancel={() => setLeaveConfirm(false)}
      />
    </DesignProvider>
  );
}
