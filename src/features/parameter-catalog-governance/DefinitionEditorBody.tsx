import { SelectControl } from "@/components/common/SelectControl";
import { ProjectTree, useProjectPath, useProjectPlatforms } from "@/components/common/ProjectTree";
import { DefinitionDocumentation } from "@/components/parameters/DefinitionDocumentation";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { CatalogActorKind } from "@/application/parameter-catalog/authority";
import { catalogStateFromFailure, type CatalogDomainState } from "@/application/parameter-catalog/states";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import { exampleMatchesSchema } from "@/domain/parameter-catalog/dtsExamples";
import { SpecRelatedKnowledgeSection, type SpecRelatedKnowledgeSource } from "@/components/parameter-topology/ParameterSpecDetail";
import { DefinitionExamples } from "@/components/parameter-topology/DefinitionExamples";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import type {
  CatalogDefinitionResponse,
  CatalogPublicationCandidateResponse,
  CatalogPublicationJobResponse,
  CatalogReplacement,
  CatalogReplacementPreview,
  CatalogReplacementResponse,
  CatalogSubjectResponse
} from "@/infrastructure/http/parameterCatalogDtos";

import {
  catalogLifecycleLabel,
  catalogRegistrationLabel,
  catalogStateMessage,
  catalogValueShapeLabel
} from "../parameter-catalog/catalogPresentation";
import {
  catalogErrorCopy,
  catalogHistoryCloseLabel,
  catalogHistoryOpenLabel
} from "../parameter-catalog/copy";

import {
  buildPublicationChangeSet,
  canExecutePublicationAction,
  definitionContentOf,
  emptyPublicationDraft,
  parsePublicationExamples,
  parsePublicationDtsExamples,
  publicationCopy,
  publicationFieldError,
  publicationJobIsPending,
  publicationStatusCopy,
  publicationSuccessKind,
  type PublicationDraft,
  type PublicationValueSchema
} from "./publicationState";
import { createGovernanceIdempotencyKey } from "./governanceState";
import { DtsExamplesEditor } from "./DtsExamplesEditor";
import { DefinitionValueSchemaFields, definitionSchemaOf } from "./DefinitionValueSchemaFields";
import { contentDraftOf, DefinitionRevisionReview, reviewDraftOf, type ContentDraft, type ReviewDefinition, type ReviewDraft } from "./DefinitionRevisionReview";
import {
  forgetDefinitionPublication, listDefinitionPublications, markDefinitionPublicationMissing, publicationNeedsRebase,
  storeDefinitionPublication, updateDefinitionPublicationJob
} from "./definitionPublicationRecovery";

export type DefinitionEditorBodyProps = {
  actor: CatalogActorKind;
  organizationId?: string;
  currentPersonId?: string;
  recoveryAllowed?: boolean;
  sessionPermissions?: readonly string[] | null;
  domainState: CatalogDomainState;
  catalog: ParameterCatalogRepository;
  catalogReleaseId: string;
  definition: CatalogDefinitionResponse["item"];
  relatedKnowledge?: SpecRelatedKnowledgeSource;
  subjects: readonly CatalogSubjectResponse["item"][];
  /**
   * Authorized projects of the current organization. Selection is explicit: the
   * administrator names the projects to migrate and the server rejects any
   * project that is not in the caller's organization.
   */
  projects?: readonly { id: string; name: string; platformNames?: readonly string[] }[];
  onEditorStateChange?: (state: { dirty: boolean; pending: boolean }) => void;
  createIdempotencyKey?: () => string;
  onCompleted?: () => void;
  onRefreshEvidence?: () => void | Promise<void>;
  /** Select the verified current release while keeping the same definition dialog open. */
  onSelectRelease?: (releaseId: string) => void;
  /** Read-only history the page loaded for this definition. */
  history: ReactNode;
  /** Ask the page to load revisions and the timeline for this definition. */
  onHistoryOpenChange?: (open: boolean) => void;
  /** Close callback to dismiss the host dialog. */
  onClose?: () => void;
  onRetireDefinition?: () => void;
  /** Server gate: without it the dialog only reads. */
  authoringAllowed: boolean;
  publishingAllowed?: boolean;
  reviewHighRiskAllowed?: boolean;
};


const fingerprintContent = (draft: ContentDraft): string =>
  [draft.displayName, draft.documentation, draft.unit, JSON.stringify(draft.schema), draft.examples,
    JSON.stringify(draft.dtsExamples ?? []), draft.supportsDtsHotReload === true].join(
    "\u0000"
  );

type Phase = "compose" | "preview" | "executed" | "content-saved";

/** Bounded wait for the publication manager to install the successor release. */
const ACTIVATION_RETRY_LIMIT = 8;
const ACTIVATION_RETRY_DELAY_MS = 1500;

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * A create answer that only means "the successor publication this command
 * enqueued is not installed yet": the release is not ready, or the manager
 * activated the successor so the pinned release moved on.
 */
const awaitsSuccessorActivation = (error: unknown): boolean =>
  error instanceof WiseEffApiError &&
  (error.details.reason === "catalog-not-ready" || error.details.reason === "release-drift");

const deniedPublicationRead = (error: unknown) => error instanceof WiseEffApiError &&
  (error.code === "FORBIDDEN" || error.code === "UNAUTHENTICATED");

const projectStatusLabel = {
  completed: "已完成",
  blocked: "已阻止",
  failed: "失败",
  pending: "待处理"
} as const;

/**
 * One dialog body for a definition: read it, then correct it (issue #847
 * decisions 12-17).
 *
 * The identity fields are the form: 主体/属性键/显示名 show what the definition
 * is today and are the values a correction changes. Publishing a replacement
 * identity and migrating an explicitly selected, authorized project manifest is
 * the write path (preview -> confirm -> execute -> continue); it never rewrites
 * the old identity and reports per-project progress instead of claiming an
 * instance-wide transaction. Read-only facts sit behind 更多信息 and the loaded
 * history behind 查看历史 so the dialog stays short.
 */
export function DefinitionEditorBody({
  actor,
  organizationId,
  currentPersonId = "",
  recoveryAllowed = true,
  sessionPermissions,
  domainState,
  catalog,
  catalogReleaseId,
  definition,
  relatedKnowledge,
  subjects,
  projects = [],
  onEditorStateChange,
  createIdempotencyKey,
  onCompleted,
  onRefreshEvidence,
  onSelectRelease,
  history,
  onHistoryOpenChange,
  onClose,
  onRetireDefinition,
  authoringAllowed,
  publishingAllowed = false,
  reviewHighRiskAllowed = false
}: DefinitionEditorBodyProps) {
  const projectPath = useProjectPath();
  const platforms = useProjectPlatforms();
  const migrationPlatforms = useMemo(() => new Map(projects.map(project => [project.id, project.platformNames ?? platforms(project.id)])), [projects, platforms]);
  const [phase, setPhase] = useState<Phase>("compose");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [subjectId, setSubjectId] = useState(definition.subject.id);
  const [propertyKey, setPropertyKey] = useState(definition.propertyKey);
  const [content, setContent] = useState(() => contentDraftOf(definition));
  const [editingDefinition, setEditingDefinition] = useState<ReviewDefinition>(definition);
  const [recovery, setRecovery] = useState<{ target: string | null } | null>(null);
  const recoveryRead = useRef(0);
  const [loadingLatest, setLoadingLatest] = useState(false);
  useEffect(() => {
    setLoadingLatest(false);
    return () => { recoveryRead.current += 1; };
  }, [catalog, definition.id, organizationId, currentPersonId, recoveryAllowed]);
  const [reason, setReason] = useState("");
  const [selectedProjects, setSelectedProjects] = useState<string[]>([]);
  const [preview, setPreview] = useState<CatalogReplacementPreview | null>(null);
  const [publicationJob, setPublicationJob] = useState<
    CatalogPublicationJobResponse["item"] | null
  >(null);
  const [submittedJobId, setSubmittedJobId] = useState<string | null>(null);
  const [jobReadState, setJobReadState] = useState<"missing" | "denied" | "restored-active" | null>(null);
  const publicationRead = useRef(0);
  const initializedScope = useRef<string | null>(null);
  const [discardRecoveryOpen, setDiscardRecoveryOpen] = useState(false);
  const [replacement, setReplacement] = useState<CatalogReplacement | null>(null);
  const [replacementRecords, setReplacementRecords] = useState<CatalogReplacement[] | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [commandPending, setPending] = useState(false);
  const pending = commandPending || loadingLatest;
  const [error, setError] = useState("");
  const [existingDefinition, setExistingDefinition] = useState<{ definitionId: string; subjectId: string } | null>(null);
  const [mergeChoices, setMergeChoices] = useState<Record<string, "source" | "target">>({});
  const publishedSuccessor = definition.currentRevision.successorDefinitionId ?? "";
  const [deprecated, setDeprecated] = useState(definition.lifecycle === "deprecated");
  const [successor, setSuccessor] = useState(publishedSuccessor);
  const [successorSearch, setSuccessorSearch] = useState("");
  const [successorOptions, setSuccessorOptions] = useState<CatalogDefinitionResponse["item"][]>([]);
  const [revisionCandidate, setRevisionCandidate] = useState<(CatalogPublicationCandidateResponse["item"] & { draftFingerprint?: string }) | null>(null);
  const [reviewId, setReviewId] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [previewIdempotencyKey, setPreviewIdempotencyKey] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);
  const reviewFingerprint = () => JSON.stringify([content, subjectId, propertyKey, deprecated, successor, reason]);
  const reviewInputChanged = revisionCandidate?.draftFingerprint !== undefined && revisionCandidate.draftFingerprint !== reviewFingerprint();

  const publicationState: CatalogDomainState = actor === "platform-admin" && domainState.kind === "retired" &&
    (domainState.target === "registration" || (domainState.target === "definition" && definition.lifecycle === "deprecated"))
      ? { kind: "ready", catalogReleaseId, writesEnabled: true } : domainState;
  const allowed = canExecutePublicationAction(
    actor,
    "preview-publication",
    publicationState,
    sessionPermissions
  );
  const publishDisabledReason = !publishingAllowed
    ? "当前目录暂不允许发布，请查看发布状态说明。"
    : "当前会话缺少目录发布权限。";

  const applyDraft = (base: ReviewDefinition, { subjectId, propertyKey, lifecycle, ...fields }: ReviewDraft) => {
    setSubjectId(subjectId);
    setPropertyKey(propertyKey);
    setDeprecated(lifecycle.deprecated);
    setSuccessor(lifecycle.successor);
    setContent({ ...fields, supportsDtsHotReload: fields.supportsDtsHotReload ?? base.currentRevision.supportsDtsHotReload === true });
    setEditingDefinition(base);
  };

  useLayoutEffect(() => {
    const scope = JSON.stringify([currentPersonId, organizationId, definition.id]);
    const scopeChanged = scope !== initializedScope.current;
    initializedScope.current = scope;
    const stored = recoveryAllowed ? listDefinitionPublications(currentPersonId, organizationId ?? "").find(item => item.definitionId === definition.id) : undefined;
    // A permission update only mounts or removes a submitted draft. Ordinary unsaved edits stay in place.
    if (!scopeChanged && !stored && !submittedJobId) return;
    setPhase(stored ? "content-saved" : "compose");
    applyDraft(stored?.original ?? definition, stored?.draft ?? reviewDraftOf(definition));
    setRecovery(null);
    setReason(stored?.reason ?? "");
    setSelectedProjects([]);
    setPreview(null);
    setReplacement(null);
    setReplacementRecords(null);
    setSubmittedJobId(stored?.job.id ?? null);
    setPublicationJob(stored?.job ?? null);
    setJobReadState(stored?.jobMissing ? "missing" : stored && publicationSuccessKind(stored.job) ? "restored-active" : null);
    setDiscardRecoveryOpen(false);
    setConfirmOpen(false);
    setPending(false);
    setError("");
    setExistingDefinition(null);
    setMergeChoices({});
    setSuccessorSearch("");
    setSuccessorOptions([]);
    setRevisionCandidate(null);
    setReviewId("");
    setReviewing(false);
    setPreviewIdempotencyKey(null);
    setIdempotencyKey(null);
    setHistoryOpen(false);
    return () => { publicationRead.current += 1; };
    // A fresh release for this same editor must preserve the user's input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [definition.id, organizationId, currentPersonId, recoveryAllowed]);

  const definitionSubject = useMemo(
    () => subjects.find((subject) => subject.id === definition.subject.id),
    [definition.subject.id, subjects]
  );

  const selectableSubjects = useMemo(
    () => subjects.filter((subject) => subject.membership.status === "active" &&
      (actor === "platform-admin" || subject.registration.status !== "retired")),
    [actor, subjects]
  );
  const editable = authoringAllowed && allowed &&
    (definition.lifecycle === "active" || (actor === "platform-admin" && definition.lifecycle === "deprecated")) &&
    definitionSubject?.membership.status === "active" &&
    (actor === "platform-admin" || (definitionSubject.registration.status !== "retired" && definition.registration.status !== "retired"));
  const targetSubject = selectableSubjects.find((subject) => subject.id === subjectId);
  const targetSubjectAllowed = Boolean(targetSubject);
  const targetSubjectKind = targetSubject?.canonicalType ?? targetSubject?.type;
  const canPublish = editable && targetSubjectAllowed && publishingAllowed && canExecutePublicationAction(
    actor, "publish-publication", publicationState, sessionPermissions
  );
  useEffect(() => {
    if (!editable || !targetSubjectAllowed) setConfirmOpen(false);
  }, [editable, targetSubjectAllowed]);

  /** The form edits identity and content, so "unchanged" is a real state. */
  const identityChanged =
    subjectId !== definition.subject.id || propertyKey.trim() !== definition.propertyKey;
  const currentContent = useMemo(() => contentDraftOf(definition), [definition]);
  const contentChanged = useMemo(
    () =>
      fingerprintContent(content) !== fingerprintContent(currentContent),
    [content, currentContent]
  );
  const deprecationChanged = deprecated !== (definition.lifecycle === "deprecated") ||
    (deprecated && successor !== publishedSuccessor);
  const canReviewRevision = editable && targetSubjectAllowed && reviewHighRiskAllowed && canExecutePublicationAction(
    actor, "review-high-risk-publication", publicationState, sessionPermissions
  );
  const staleContent = editingDefinition.currentRevision.id !== definition.currentRevision.id;
  const needsReview = recovery !== null || staleContent;
  const reviewReady = Boolean(recovery?.target && recovery.target === catalogReleaseId);
  const canSaveContentRevision = !needsReview && (deprecationChanged ? editable && targetSubjectAllowed : canPublish || canReviewRevision);
  const unresolvedMerge = preview?.projects.some(project => project.mergeConflict && !project.mergeConflict.choice) ||
    preview?.projects.some(project => project.mergeConflict &&
      (mergeChoices[project.projectId] ?? project.mergeConflict.choice) !== project.mergeConflict.choice);
  const removedOptionalContent = [
    currentContent.unit.trim() && !content.unit.trim() ? "单位" : null,
    currentContent.examples.trim() && !content.examples.trim() ? "示例" : null,
    currentContent.dtsExamples?.length && !content.dtsExamples?.length ? "DTS 示例" : null
  ].filter(Boolean);
  const schemaChanged = JSON.stringify(content.schema) !== JSON.stringify(currentContent.schema);
  const reloadSupportChanged = content.supportsDtsHotReload !== currentContent.supportsDtsHotReload;
  let valueSchema = definition.currentRevision.valueShape.schema as PublicationValueSchema;
  let schemaError = "";
  if (schemaChanged) {
    try {
      valueSchema = definitionSchemaOf(content.schema);
    } catch (caught) {
      schemaError = caught instanceof Error ? caught.message : "取值约束无效。";
    }
  }
  const dirty = (phase === "compose" || phase === "preview") &&
    (identityChanged || contentChanged || deprecationChanged || Boolean(reason.trim()) || selectedProjects.length > 0);

  useEffect(() => {
    onEditorStateChange?.({ dirty, pending });
  }, [dirty, pending, onEditorStateChange]);

  useEffect(() => {
    if (!dirty && !pending) return;
    const preventUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", preventUnload);
    return () => window.removeEventListener("beforeunload", preventUnload);
  }, [dirty, pending]);

  const beginRevisionReview = () => {
    publicationRead.current += 1;
    setPublicationJob(null);
    setJobReadState(null);
    setRecovery({ target: null });
    setRevisionCandidate(null);
    setPreview(null);
    setExistingDefinition(null);
    setMergeChoices({});
    setReviewId("");
    setReviewing(false);
    setIdempotencyKey(null);
    setPreviewIdempotencyKey(null);
    setPhase("compose");
    setError("");
  };

  const showEditFailure = (caught: unknown) => {
    if (caught instanceof WiseEffApiError && caught.details.reason === "release-drift") beginRevisionReview();
    else setError(failureText(caught));
  };

  const loadLatestRevision = async () => {
    if (pending || !onSelectRelease) return;
    const attempt = ++recoveryRead.current;
    setLoadingLatest(true);
    setError("");
    setRecovery({ target: null });
    try {
      const latest = (await catalog.getCatalog()).item;
      if (attempt !== recoveryRead.current) return;
      if (!latest) throw new Error("unpublished");
      setRecovery({ target: latest.catalogReleaseId });
      onSelectRelease(latest.catalogReleaseId);
    } catch {
      if (attempt === recoveryRead.current) setError("加载最新修订失败，当前输入已保留。请重试。");
    } finally {
      if (attempt === recoveryRead.current) setLoadingLatest(false);
    }
  };

  const applyPublicationStatus = async (job: CatalogPublicationJobResponse["item"], attempt: number) => {
    if (attempt !== publicationRead.current) return;
    if (publicationSuccessKind(job)) {
      try { await onRefreshEvidence?.(); }
      catch (caught) {
        if (attempt !== publicationRead.current) return;
        setPublicationJob(job);
        setJobReadState(deniedPublicationRead(caught) ? "denied" : "restored-active");
        setError("修订已生效，读取当前目录失败。请刷新发布状态。");
        return;
      }
    }
    if (attempt !== publicationRead.current) return;
    updateDefinitionPublicationJob(currentPersonId, organizationId ?? "", definition.id, job);
    setPublicationJob(job);
    setJobReadState(null);
    setError("");
  };

  const refreshPublication = async () => {
    if (!publicationJob) return;
    const attempt = ++publicationRead.current;
    let job: CatalogPublicationJobResponse["item"];
    try {
      ({ item: job } = await catalog.getPublication(publicationJob.id));
      if (job.id !== publicationJob.id) throw new Error("发布状态与当前任务不匹配。");
    } catch (caught) {
      if (attempt !== publicationRead.current) return;
      if (caught instanceof WiseEffApiError && caught.code === "NOT_FOUND") {
        markDefinitionPublicationMissing(currentPersonId, organizationId ?? "", definition.id, publicationJob.id);
        setJobReadState("missing");
        setError("");
      } else if (deniedPublicationRead(caught)) {
        setJobReadState("denied");
        setError("当前会话无法读取发布任务。恢复访问权限后可刷新发布状态。");
      } else setError(failureText(caught));
      return;
    }
    await applyPublicationStatus(job, attempt);
  };
  const pollPublication = useEffectEvent(refreshPublication);
  const publicationJobId = publicationJob?.id;
  const publicationPending = recoveryAllowed && (jobReadState === "restored-active" || (!jobReadState && publicationJobIsPending(publicationJob)));

  useEffect(() => {
    if (!publicationJobId || !publicationPending) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await pollPublication();
      if (!cancelled) timer = setTimeout(() => void poll(), 1000);
    };
    timer = setTimeout(() => void poll(), 1000);
    return () => { cancelled = true; publicationRead.current += 1; clearTimeout(timer); };
  }, [catalog, publicationJobId, publicationPending]);

  const runPreview = async (mergeIntoDefinitionId?: string) => {
    if (!editable || !targetSubjectAllowed || needsReview || pending) return;
    const draft = contentDraft(propertyKey);
    if (!validateExamples(draft)) return;
    if (selectedProjects.length === 0 && actor !== "platform-admin") {
      setError("请选择至少一个受影响的项目。");
      return;
    }
    if (!reason.trim()) {
      setError("请填写纠错原因，用于审计。");
      return;
    }
    setPending(true);
    if (!mergeIntoDefinitionId) {
      setExistingDefinition(null);
      setMergeChoices({});
    }
    try {
      // Preview is a catalog write route: it requires an idempotency key, kept
      // stable so a retry of the same preview is not a second command.
      const key = previewIdempotencyKey ?? (createIdempotencyKey ?? createGovernanceIdempotencyKey)();
      setPreviewIdempotencyKey(key);
      const response = await catalog.previewDefinitionReplacement(
        {
          oldDefinitionId: definition.id,
          newSubjectId: subjectId,
          newPropertyKey: propertyKey.trim(),
          projectIds: [...selectedProjects],
          reason: reason.trim(),
          ...(mergeIntoDefinitionId ? { mergeIntoDefinitionId, mergeChoices } : {}),
          ...definitionContentOf(draft, valueSchema)
        },
        { catalogReleaseId, idempotencyKey: key }
      );
      setPreview(response.item);
      setPhase("preview");
      setError("");
    } catch (caught) {
      if (caught instanceof WiseEffApiError && caught.details.replacement === "target-identity-conflict" &&
        typeof caught.details.existingDefinitionId === "string" && typeof caught.details.subjectId === "string") {
        setExistingDefinition({ definitionId: caught.details.existingDefinitionId, subjectId: caught.details.subjectId });
      }
      showEditFailure(caught);
    } finally {
      setPending(false);
    }
  };

  const contentDraft = (key = definition.propertyKey): PublicationDraft => {
    const { schema, ...fields } = content;
    const valueType = schema.shape === "array"
      ? schema.items?.shape === "string" ? "string-list" : "u32-array"
      : schema.shape;
    return {
      ...emptyPublicationDraft(),
      mode: "revise-definition",
      definitionId: definition.id,
      reviseClass: schemaChanged || reloadSupportChanged ? "semantic" : "documentation",
      propertyKey: key.trim(),
      subjectKind: targetSubjectKind ?? "driver",
      ...fields,
      supportsDtsHotReload: identityChanged || reloadSupportChanged ? fields.supportsDtsHotReload : undefined,
      valueType,
      reason: reason.trim()
    };
  };

  const validateExamples = (draft = contentDraft()) => {
    if (schemaError) return false;
    try {
      const examples = parsePublicationExamples(draft, valueSchema);
      if (examples?.some(example => !exampleMatchesSchema(valueSchema, example))) {
        throw new Error("示例不符合取值类型或约束，请更新或清空现有示例。");
      }
      parsePublicationDtsExamples(draft, valueSchema);
      return true;
    } catch (error) {
      setError(`${error instanceof Error ? error.message : publicationCopy.invalidExamples}当前输入已保留。`);
      return false;
    }
  };

  /** Content-only edit: publish a revision, no project reference moves. */
  const finishContentPublication = async (job: CatalogPublicationJobResponse["item"], ownDraft = true) => {
    setJobReadState(null);
    setSubmittedJobId(ownDraft ? job.id : null);
    if (recoveryAllowed && ownDraft && (publicationJobIsPending(job) || publicationNeedsRebase(job) || publicationSuccessKind(job))) {
      storeDefinitionPublication(currentPersonId, organizationId ?? "", {
        definitionId: definition.id, catalogReleaseId, job, original: editingDefinition,
        draft: { ...content, subjectId, propertyKey, lifecycle: { deprecated, successor } }, reason,
      });
    }
    setPublicationJob(job);
    setPhase("content-saved");
    onCompleted?.();
    if (publicationSuccessKind(job)) await applyPublicationStatus(job, ++publicationRead.current);
  };

  const saveContentRevision = async () => {
    if (!canSaveContentRevision || pending) return;
    if (deprecationChanged ? (contentChanged || identityChanged || (deprecated && !successor)) : !validateExamples()) return;
    if (!reason.trim()) {
      setError("请填写修改原因，用于审计。");
      return;
    }
    if (reason.trim().length > 512) {
      setError("修改原因最多可填写 512 个字符。当前输入已保留。");
      return;
    }
    setPending(true);
    setError("");
    try {
      const key = (!reviewInputChanged && idempotencyKey) || (createIdempotencyKey ?? createGovernanceIdempotencyKey)();
      setIdempotencyKey(key);
      const candidate = await catalog.createPublicationCandidate(
        { changeSet: deprecationChanged ? [{ op: "revise-definition", definitionId: definition.id, class: "semantic",
          successorDefinitionId: deprecated ? successor : null, reason: reason.trim() }] : buildPublicationChangeSet(contentDraft(), valueSchema) as never },
        { catalogReleaseId }
      );
      if (deprecationChanged || (candidate.item.riskClass === "high" && (!canReviewRevision || reloadSupportChanged))) {
        setRevisionCandidate({ ...candidate.item, draftFingerprint: reviewFingerprint() });
        setReviewing(canReviewRevision);
        return;
      }
      const published = await catalog.publishPublicationCandidate(
        candidate.item.id,
        { idempotencyKey: key },
        { catalogReleaseId }
      );
      await finishContentPublication(published.item);
    } catch (caught) {
      showEditFailure(caught);
    } finally {
      setPending(false);
    }
  };

  const searchSuccessors = async () => {
    setPending(true);
    setError("");
    try {
      const result = await catalog.listDefinitions({ search: successorSearch.trim(), lifecycle: "active,deprecated",
        subjectLifecycle: "active", catalogReleaseId, limit: 30 });
      setSuccessorOptions(result.items.filter(item => item.id !== definition.id));
    } catch (caught) {
      setError(failureText(caught));
    } finally {
      setPending(false);
    }
  };

  const loadReplacements = async () => {
    setPending(true);
    setError("");
    try {
      const result = await catalog.listDefinitionReplacements();
      setReplacementRecords(result.items.filter(item => item.oldIdentity.definitionId === definition.id));
    } catch (caught) {
      setError(failureText(caught));
    } finally {
      setPending(false);
    }
  };

  const loadRevisionCandidate = async () => {
    if (!canReviewRevision || !reviewId.trim()) return;
    setPending(true);
    setError("");
    setRevisionCandidate(null);
    try {
      const result = await catalog.getPublicationCandidate(reviewId.trim());
      const { definitionSuccessorChange, definitionDtsHotReloadChange, definitionReplacement } = result.item.impactSummary;
      const change = definitionSuccessorChange ?? definitionDtsHotReloadChange ?? definitionReplacement;
      if (change?.definitionId !== definition.id) {
        setError("此候选不属于当前定义的弃用修订、热重载能力修订或身份纠错。");
        return;
      }
      setRevisionCandidate(result.item);
      setReviewing(true);
    } catch (caught) {
      setError(failureText(caught));
    } finally {
      setPending(false);
    }
  };

  const publishReviewedRevision = async () => {
    if (needsReview || reviewInputChanged || !canReviewRevision || !reviewing || !revisionCandidate || revisionCandidate.expectedBaseReleaseId !== catalogReleaseId) return;
    setPending(true);
    setError("");
    try {
      const key = idempotencyKey ?? (createIdempotencyKey ?? createGovernanceIdempotencyKey)();
      setIdempotencyKey(key);
      const result = await catalog.publishPublicationCandidate(revisionCandidate.id, { idempotencyKey: key }, { catalogReleaseId });
      await finishContentPublication(result.item, revisionCandidate.draftFingerprint !== undefined);
    } catch (caught) {
      showEditFailure(caught);
    } finally {
      setPending(false);
    }
  };

  const execute = async () => {
    if (!canPublish || !preview || pending || unresolvedMerge) return;
    setPending(true);
    const key = idempotencyKey ?? (createIdempotencyKey ?? createGovernanceIdempotencyKey)();
    setIdempotencyKey(key);
    try {
      // The API enqueues the successor publication and the publication manager
      // installs it (CP-07 isolation): the first answer is a retryable
      // "catalog not ready", and once the manager activated the successor the
      // same command answers release-drift because the fresh release is current.
      // Retry the same idempotent command with a refreshed release pin instead of
      // reporting a failure the operator would have to guess about.
      let releaseId = catalogReleaseId;
      let response: CatalogReplacementResponse | null = null;
      for (let attempt = 0; attempt < ACTIVATION_RETRY_LIMIT; attempt += 1) {
        try {
          response = await catalog.createDefinitionReplacement(
            {
              previewId: preview.previewId,
              previewFingerprint: preview.previewFingerprint,
              idempotencyKey: key
            },
            // The frozen preview fingerprint is the If-Match: an ETag alone cannot
            // detect a source or per-project tip change since the preview.
            { catalogReleaseId: releaseId, idempotencyKey: key, ifMatch: preview.previewFingerprint }
          );
          break;
        } catch (caught) {
          if (!awaitsSuccessorActivation(caught) || attempt === ACTIVATION_RETRY_LIMIT - 1) {
            throw caught;
          }
          const refreshed = await catalog.getCatalog();
          releaseId = refreshed.item?.catalogReleaseId ?? releaseId;
          await delay(ACTIVATION_RETRY_DELAY_MS);
        }
      }
      if (!response) {
        throw new Error("definition-replacement activation did not complete");
      }
      setReplacement(response.item);
      setPhase("executed");
      setConfirmOpen(false);
      onCompleted?.();
      await onRefreshEvidence?.();
    } catch (caught) {
      setError(failureText(caught));
      setConfirmOpen(false);
    } finally {
      setPending(false);
    }
  };

  const continueBlocked = async () => {
    if (!canPublish || !replacement || pending) return;
    setError("");
    setPending(true);
    const key = (createIdempotencyKey ?? createGovernanceIdempotencyKey)();
    try {
      const response = await catalog.continueDefinitionReplacement(
        replacement.id,
        {
          idempotencyKey: key,
          projectIds: replacement.projects
            .filter((project) => project.status === "blocked" || project.status === "pending")
            .map((project) => project.projectId)
        },
        // Continue is fenced on the replacement's own ETag version.
        { catalogReleaseId, idempotencyKey: key, ifMatch: replacement.etag }
      );
      setReplacement(response.item);
      await onRefreshEvidence?.();
    } catch (caught) {
      setError(failureText(caught));
    } finally {
      setPending(false);
    }
  };

  const retireOldDefinition = async () => {
    if (!replacement || pending || !onRetireDefinition) return;
    setPending(true);
    try {
      const current = (await catalog.getDefinitionReplacement(replacement.id)).item;
      setReplacement(current);
      if (current.status === "completed" && current.retirementEvidence?.authoritative &&
        current.retirementEvidence.scope === "platform" && current.retirementEvidence.remainingCurrentReferenceCount === 0) {
        onRetireDefinition();
      } else setError("旧定义已有当前项目引用，暂不能从纠错结果中退役；请先核对并迁移实际项目。当前输入已保留。");
    } catch (caught) { setError(failureText(caught)); }
    finally { setPending(false); }
  };

  const canContinue = replacement?.projects.some(project => project.status === "blocked" || project.status === "pending");

  return (
    <>
      <section
        className="definition-editor"
        aria-label="定义详情"
        data-catalog-detail-region="true"
      >
        <header className="definition-editor__head">
          <span className="parameter-catalog__badge" data-tone={definition.lifecycle === "active" ? undefined : "retired"}>
            {catalogLifecycleLabel(definition.lifecycle)}
          </span>
          <span className="definition-editor__subject">{definition.subject.canonicalName || definitionSubject?.canonicalName || definition.subject.id}</span>
          <span className="parameter-catalog__muted">{`修订 #${definition.currentRevision.revisionNumber}`}</span>
          <code className="definition-editor__id">{definition.id}</code>
        </header>

        {editable ? (
          <div className="definition-editor__form">
            <fieldset className="definition-editor__inputs" disabled={pending || reviewReady || phase !== "compose"}>
            <div className="definition-editor__card">
              <div className="definition-editor__card-header">
                <span className="definition-editor__card-title">核心属性定义</span>
                <span className="definition-editor__card-desc">配置参数的所属主体、全局属性键及值类型规范</span>
              </div>
              <div className="definition-editor__fields">
                <label className="definition-editor__field">
                  <span className="definition-editor__field-label">
                    主体 <span className="definition-editor__required" aria-hidden="true">*</span>
                  </span>
                  <SelectControl
                    value={subjectId}
                    ariaLabel="主体"
                    disabled={pending || phase !== "compose"}
                    onValueChange={(value) => setSubjectId(value)}
                    options={[
                      ...(!targetSubjectAllowed ? [{ value: subjectId, label: `${subjects.find((subject) => subject.id === subjectId)?.canonicalName || subjectId}（当前不可用）`, disabled: true }] : []),
                      ...selectableSubjects.map((subject) => ({ value: subject.id, label: subject.canonicalName }))
                    ]}
                  />
                </label>
                <label className="definition-editor__field">
                  <span className="definition-editor__field-label">
                    属性键 <span className="definition-editor__required" aria-hidden="true">*</span>
                  </span>
                  <input
                    value={propertyKey}
                    aria-label="属性键"
                    onChange={(event) => setPropertyKey(event.target.value)}
                  />
                </label>
                <label className="definition-editor__field">
                  <span className="definition-editor__field-label">显示名</span>
                  <input
                    value={content.displayName}
                    aria-label="显示名"
                    placeholder="输入参数显示名称"
                    onChange={(event) => setContent({ ...content, displayName: event.target.value })}
                  />
                </label>
                <label className="definition-editor__field">
                  <span className="definition-editor__field-label">单位</span>
                  <input
                    value={content.unit}
                    aria-label="单位"
                    placeholder="例如 mA, us, ℃"
                    onChange={(event) => setContent({ ...content, unit: event.target.value })}
                  />
                </label>
                <DefinitionValueSchemaFields draft={content.schema} disabled={pending || phase !== "compose"}
                  onChange={schema => { if (schema) setContent({ ...content, schema }); }} />
                {targetSubjectKind === "driver" || targetSubjectKind === "node-type" ? (
                  <label className="definition-editor__checkbox definition-editor__field--full">
                    <input type="checkbox" checked={content.supportsDtsHotReload === true}
                      onChange={event => setContent({ ...content, supportsDtsHotReload: event.target.checked })} />
                    {publicationCopy.supportsDtsHotReload}
                  </label>
                ) : null}
                {schemaError ? <p className="definition-editor__field--full definition-editor__error" role="alert">{schemaError}</p> : null}
                <label className="definition-editor__field definition-editor__field--full">
                  <span className="definition-editor__field-label">{publicationCopy.examples}</span>
                  <textarea
                    value={content.examples}
                    aria-label={publicationCopy.examples}
                    rows={4}
                    placeholder={publicationCopy.examplesPlaceholder}
                    onChange={(event) => setContent({ ...content, examples: event.target.value })}
                  />
                </label>
                {targetSubjectKind === "driver" || targetSubjectKind === "node-type" ?
                  <DtsExamplesEditor examples={content.dtsExamples} propertyKey={propertyKey} schema={schemaError ? undefined : valueSchema}
                    onChange={(dtsExamples) => setContent({ ...content, dtsExamples: dtsExamples.length || currentContent.dtsExamples?.length ? dtsExamples : undefined })} /> : null}
                <label className="definition-editor__field definition-editor__field--full">
                  <span className="definition-editor__field-label">说明</span>
                  <textarea
                    value={content.documentation}
                    aria-label="说明"
                    rows={2}
                    placeholder="请详细描述该参数的工程含义、硬件接口与约束要求…"
                    onChange={(event) => setContent({ ...content, documentation: event.target.value })}
                  />
                </label>
              </div>
            </div>

            <div className="definition-editor__card">
              <div className="definition-editor__card-header">
                <span className="definition-editor__card-title">变更治理与审计</span>
                <span className="definition-editor__card-desc">配置受影响范围并填写修改原因，保障每次变更可溯</span>
              </div>

              {identityChanged ? (
                <div className="definition-editor__banner" data-tone="warning">
                  <strong>身份纠错变更模式：</strong>
                  <span>检测到主体或属性键发生变化。保存将发布替代身份，并把选定项目的当前引用迁移至新身份；旧身份与历史版本保持不变。</span>
                </div>
              ) : null}

              <div className="definition-editor__governance-stack">
                {actor === "platform-admin" && (definitionSubject?.registration.status === "retired" || definition.registration.status === "retired") ?
                  <p role="status">当前组织的登记已停用。此处编辑共享目录定义，组织登记与识别规则继续生效。</p> : null}
                {actor === "platform-admin" && !identityChanged ? <fieldset className="definition-editor__projects">
                  <legend>共享定义弃用</legend>
                  <label><input type="checkbox" checked={deprecated} onChange={event => setDeprecated(event.target.checked)} />弃用此定义</label>
                  {deprecated ? <>
                    <p>现有项目继续显示固定版本的值。请选择推荐的后继定义。</p>
                    <label>搜索后继定义<input value={successorSearch} onChange={event => setSuccessorSearch(event.target.value)} /></label>
                    <button type="button" className="button subtle" onClick={() => void searchSuccessors()}>查找定义</button>
                    <label><span>后继定义</span><SelectControl ariaLabel="后继定义" value={successor} onValueChange={setSuccessor}
                      options={[
                        { value: "", label: "请选择后继定义" },
                        ...(successor && !successorOptions.some(item => item.id === successor)
                          ? [{ value: successor, label: successor }] : []),
                        ...successorOptions.map(item => ({ value: item.id, label: `${item.subject.canonicalName} · ${item.propertyKey}` }))
                      ]} /></label>
                  </> : null}
                  {deprecationChanged && contentChanged ? <p role="status">内容修订与弃用变更须分别保存，便于复核。</p> : null}
                </fieldset> : null}
                {identityChanged ? <fieldset className="definition-editor__projects">
                  <legend>受影响项目</legend>
                  {organizationId ? <p>目标组织 <code>{organizationId}</code></p> : null}
                  <p className="parameter-catalog__muted">{actor === "platform-admin"
                    ? "不选择项目时，预演和发布会核对全平台当前引用；仅无引用定义可直接纠错。有引用时请选择实际项目并沿用迁移流程。"
                    : "仅迁移明确选中的项目，预演会核对其引用与兼容性。"}</p>
                  {projects.length === 0 ? <p role="status">{actor === "platform-admin"
                    ? "无需创建或选择无关项目。"
                    : "当前没有可选择的项目。请确认项目访问权限后重试。"}</p> :
                    <ProjectTree items={projects} projectId={project => project.id} platformNames={project => migrationPlatforms.get(project.id)}>
                      {project => <label>
                        <input type="checkbox" checked={selectedProjects.includes(project.id)}
                          onChange={(event) => setSelectedProjects((current) => event.target.checked
                            ? [...current, project.id] : current.filter((id) => id !== project.id))} />
                        {project.name}
                      </label>}
                    </ProjectTree>}
                </fieldset> : null}
                <label className="definition-editor__field definition-editor__field--full">
                  <span className="definition-editor__field-label">
                    修改原因 <span className="definition-editor__required" aria-hidden="true">*</span>
                  </span>
                  <textarea
                    value={reason}
                    aria-label="修改原因"
                    rows={2}
                    placeholder="请填写详细的修改原因，该信息将写入不可变发布审计日志…"
                    onChange={(event) => setReason(event.target.value)}
                  />
                </label>
              </div>
            </div>
            </fieldset>

            <div className="definition-editor__disclosures">
              <details className="definition-editor__more">
                <summary>更多信息</summary>
                <dl className="parameter-catalog__dl definition-editor__dl">
                  <dt>主体编号</dt>
                  <dd><code>{definition.subject.id}</code></dd>
                  <dt>定义编号</dt>
                  <dd><code>{definition.id}</code></dd>
                  <dt>当前修订</dt>
                  <dd>{`修订 #${definition.currentRevision.revisionNumber}`}</dd>
                  <dt>纳入发布</dt>
                  <dd><code>{definition.currentRevision.publishedInCatalogReleaseId}</code></dd>
                  <dt>取值形状</dt>
                  <dd>{catalogValueShapeLabel(definition.currentRevision.valueShape.schema as never)}</dd>
                  <dt>单位</dt>
                  <dd>{definition.currentRevision.unit?.symbol ?? "未设置"}</dd>
                  <dt>{publicationCopy.supportsDtsHotReload}</dt>
                  <dd>{definition.currentRevision.supportsDtsHotReload ? "是" : "否"}</dd>
                  <dt>说明</dt>
                  <dd aria-label="已发布参数说明"><DefinitionDocumentation documentation={definition.currentRevision.documentation} empty="无" /></dd>
                  {definition.currentRevision.dtsExamples?.length || definition.currentRevision.examples?.length ? <>
                    <dt>{definition.currentRevision.dtsExamples?.length ? "DTS 示例" : "示例"}</dt>
                    <dd><DefinitionExamples {...definition.currentRevision} showLabel={false} /></dd>
                  </> : null}
                  <dt>使用</dt>
                  <dd>
                    {definition.usageSummary.policyCount === null
                      ? "策略使用量暂不可用"
                      : `策略 ${definition.usageSummary.policyCount}`} · 项目 {definition.usageSummary.projectCount} · 当前值{" "}
                    {definition.usageSummary.currentValueCount}
                  </dd>
                  <dt>登记</dt>
                  <dd>
                    {catalogRegistrationLabel(definition.registration.status)}
                    {definition.registration.status !== "unregistered" && definition.registration.id
                      ? ` · ${definition.registration.id}`
                      : ""}
                  </dd>
                  <dt>放置</dt>
                  <dd>
                    {definition.registration.status === "unregistered"
                      ? "未建立"
                      : definition.registration.placement?.displayName ?? "未建立"}
                  </dd>
                  {definitionSubject?.aliases?.length ? (
                    <>
                      <dt>别名</dt>
                      <dd>{definitionSubject.aliases.join("、")}</dd>
                    </>
                  ) : null}
                </dl>
              </details>

              <div className="definition-editor__history">
                <div className="definition-editor__history-header">
                  <span className="definition-editor__history-title">定义时间线与变更历史</span>
                  <button
                    type="button"
                    className="button subtle sm"
                    data-catalog-history-toggle="true"
                    aria-expanded={historyOpen}
                    onClick={() => {
                      const next = !historyOpen;
                      setHistoryOpen(next);
                      onHistoryOpenChange?.(next);
                    }}
                  >
                    {historyOpen ? catalogHistoryCloseLabel : catalogHistoryOpenLabel}
                  </button>
                </div>
                {historyOpen ? (
                  <section aria-label="定义时间线" data-catalog-history-region="true" className="definition-editor__history-body">
                    {history}
                  </section>
                ) : null}
              </div>
            </div>

            {phase === "compose" ? (
              <div className="definition-editor__footer">
                <div className="definition-editor__footer-status">
                  <span
                    className="definition-editor__status-dot"
                    data-status={identityChanged || staleContent ? "warning" : contentChanged ? "info" : "neutral"}
                  />
                  <p className="parameter-catalog__muted" data-definition-editor-hint="true">
                    {needsReview ? "请先核对最新修订，再保存当前输入。" : identityChanged
                      ? "保存会发布替代身份，并把选定项目的当前引用迁移过去；旧身份与历史保持不变。"
                      : reloadSupportChanged
                        ? `支持 DTS 热重载：${currentContent.supportsDtsHotReload ? "是 → 否" : "否 → 是"}。发布后，若与项目当前修订仅有开关差异，后台会自动采用。其他差异可在项目清单中预览并采用。${removedOptionalContent.length ? `本次将移除：${removedOptionalContent.join("、")}。` : ""}`
                      : contentChanged
                        ? `${targetSubjectKind === "driver" || targetSubjectKind === "node-type"
                          ? "发布后，管理员可在项目清单中预览受影响的 DTS 参数，并批量采用新修订。"
                          : "发布后，项目继续使用当前定义修订。"}${removedOptionalContent.length ? `本次将移除：${removedOptionalContent.join("、")}。` : ""}`
                        : "未做任何修改。"}
                  </p>
                </div>
                <div className="dialog-actions definition-editor__dialog-actions">
                  {onClose ? (
                    <button
                      type="button"
                      className="button subtle"
                      disabled={pending}
                      onClick={onClose}
                    >
                      取消
                    </button>
                  ) : null}
                  {identityChanged ? (
                    <button
                      type="button"
                      className="button primary"
                      data-correction-action="preview"
                      disabled={
                        !allowed ||
                        !targetSubjectAllowed ||
                        needsReview ||
                        pending ||
                         Boolean(schemaError) ||
                        (selectedProjects.length === 0 && actor !== "platform-admin") ||
                        !reason.trim()
                      }
                      title={allowed ? undefined : "当前会话缺少发布能力。"}
                      onClick={() => void runPreview()}
                    >
                      {pending ? "正在预演…" : "预演影响"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="button primary"
                      data-editor-action="save-content"
                      disabled={!canSaveContentRevision || pending || Boolean(schemaError) || (!contentChanged && !deprecationChanged) ||
                        (deprecationChanged && (contentChanged || (deprecated && !successor))) || !reason.trim()}
                      title={canSaveContentRevision || staleContent ? undefined : publishDisabledReason}
                      onClick={() => void saveContentRevision()}
                    >
                      {pending ? "正在处理…" : deprecationChanged ? "预览弃用修订" : "保存内容修订"}
                    </button>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="definition-editor__readonly">
            <dl className="parameter-catalog__dl definition-editor__dl">
              <dt>显示名</dt>
              <dd>{definition.currentRevision.displayName || "未设置"}</dd>
              <dt>取值形状</dt>
              <dd>{catalogValueShapeLabel(definition.currentRevision.valueShape.schema as never)}</dd>
              <dt>单位</dt>
              <dd>{definition.currentRevision.unit?.symbol ?? "未设置"}</dd>
              <dt>{publicationCopy.supportsDtsHotReload}</dt>
              <dd>{definition.currentRevision.supportsDtsHotReload ? "是" : "否"}</dd>
              <dt>登记</dt>
              <dd>{catalogRegistrationLabel(definition.registration.status)}</dd>
              <dt>所属模块</dt>
              <dd>{definition.registration.status === "unregistered" ? "未建立" : definition.registration.placement?.displayName ?? "未建立"}</dd>
              <dt>取值约束</dt>
              <dd><details><summary>查看完整约束</summary><pre>{JSON.stringify(definition.currentRevision.valueShape.schema, null, 2)}</pre></details></dd>
              {typeof definition.currentRevision.valueShape.schema.minimum === "number" ? <>
                <dt>最小值</dt><dd>{String(definition.currentRevision.valueShape.schema.minimum)}</dd>
              </> : null}
              {typeof definition.currentRevision.valueShape.schema.maximum === "number" ? <>
                <dt>最大值</dt><dd>{String(definition.currentRevision.valueShape.schema.maximum)}</dd>
              </> : null}
              <dt>当前修订</dt>
              <dd>{`修订 #${definition.currentRevision.revisionNumber}`}</dd>
              <dt>说明</dt>
              <dd aria-label="已发布参数说明"><DefinitionDocumentation documentation={definition.currentRevision.documentation} empty="无" /></dd>
              {definition.currentRevision.dtsExamples?.length || definition.currentRevision.examples?.length ? <>
                <dt>{definition.currentRevision.dtsExamples?.length ? "DTS 示例" : "示例"}</dt>
                <dd><DefinitionExamples {...definition.currentRevision} showLabel={false} /></dd>
              </> : null}
              <dt>使用</dt>
              <dd>
                {definition.usageSummary.policyCount === null
                  ? "策略使用量暂不可用"
                  : `策略 ${definition.usageSummary.policyCount}`} · 项目 {definition.usageSummary.projectCount} · 当前值{" "}
                {definition.usageSummary.currentValueCount}
              </dd>
            </dl>
            <details className="definition-editor__more">
              <summary>技术标识</summary>
              <dl className="parameter-catalog__dl definition-editor__dl">
                <dt>主体编号</dt><dd><code>{definition.subject.id}</code></dd>
                <dt>定义编号</dt><dd><code>{definition.id}</code></dd>
                <dt>纳入发布</dt><dd><code>{definition.currentRevision.publishedInCatalogReleaseId}</code></dd>
              </dl>
            </details>
            <div className="definition-editor__history">
              <div className="definition-editor__history-header">
                <span className="definition-editor__history-title">定义时间线与变更历史</span>
                <button
                  type="button"
                  className="button subtle sm"
                  data-catalog-history-toggle="true"
                  aria-expanded={historyOpen}
                  onClick={() => {
                    const next = !historyOpen;
                    setHistoryOpen(next);
                    onHistoryOpenChange?.(next);
                  }}
                >
                  {historyOpen ? catalogHistoryCloseLabel : catalogHistoryOpenLabel}
                </button>
              </div>
              {historyOpen ? (
                <section
                  aria-label="定义时间线"
                  data-catalog-history-region="true"
                  className="definition-editor__history-body"
                >
                  {history}
                </section>
              ) : null}
            </div>
          </div>
        )}

        {editable && phase === "preview" && preview ? (
          <section aria-label="纠错影响预览" data-correction-preview="true" className="definition-editor__phase-panel">
            <div className="definition-editor__card-header">
              <h3 className="definition-editor__card-title">纠错影响预览</h3>
              <span className="definition-editor__card-desc">{preview.impact.selectedProjectCount === 0 ? "发布时会再次核对全平台当前引用" : "核对受影响项目的兼容性与迁移阻挡原因"}</span>
            </div>
            {preview.publicationCandidateId ? <details className="definition-editor__more">
              <summary>发布与复核信息</summary>
              <p>候选编号 <code>{preview.publicationCandidateId}</code>。具备高风险复核权限的人员可确认发布，发布生效后可继续执行项目迁移。</p>
            </details> : null}
            <dl className="parameter-catalog__dl definition-editor__preview-dl">
              <dt>目标组织</dt><dd>{preview.organizationId}</dd>
              <dt>选定项目</dt>
              <dd>{preview.impact.selectedProjectCount}</dd>
              <dt>可迁移</dt>
              <dd className="definition-editor__val--success">{preview.impact.compatibleProjectCount}</dd>
              <dt>被阻止</dt>
              <dd className={preview.impact.blockedProjectCount > 0 ? "definition-editor__val--danger" : ""}>
                {preview.impact.blockedProjectCount}
              </dd>
              <dt>{preview.impact.selectedProjectCount === 0 ? "全平台当前引用" : "旧定义当前引用"}</dt>
              <dd>{preview.impact.oldDefinitionCurrentReferenceCount}</dd>
              <dt>源格式受支持</dt>
              <dd>{preview.impact.sourceFormatSupported ? "是" : "否"}</dd>
              <dt>新主体需要登记</dt>
              <dd>{preview.impact.targetRegistrationRequired ? "是" : "否"}</dd>
            </dl>
            {preview.remainingProjects?.length ? <div>本组织剩余项目
              <ProjectTree items={preview.remainingProjects} projectId={project => project.id}>{project => <div>{project.name}</div>}</ProjectTree>
            </div> : null}
            {preview.merge ? <dl className="parameter-catalog__dl">
              <dt>来源定义</dt><dd>{preview.oldIdentity.propertyKey} · {preview.merge.source.valueType ?? "未知类型"} · {preview.merge.source.unit ?? "无单位"} · <code>{preview.oldIdentity.revisionId}</code></dd>
              <dt>已有目标</dt><dd>{preview.newIdentity.propertyKey} · {preview.merge.target.valueType ?? "未知类型"} · {preview.merge.target.unit ?? "无单位"} · <code>{preview.newIdentity.revisionId}</code></dd>
            </dl> : null}
            {preview.blockers.length > 0 ? (
              <ul data-correction-blockers="true" className="definition-editor__blockers">
                {preview.blockers.map((blocker) => (
                  <li key={blocker}>{blocker}</li>
                ))}
              </ul>
            ) : null}
            {preview.projects.length > 0 ? <div className="definition-editor__table-wrap">
              <table aria-label="项目迁移预览" className="definition-editor__table">
                <thead>
                  <tr>
                    <th scope="col">项目</th>
                    <th scope="col">状态</th>
                    <th scope="col">取值兼容</th>
                    <th scope="col">阻止原因</th>
                  </tr>
                </thead>
                <tbody>
                  <ProjectTree items={preview.projects} projectId={project => project.projectId} tableColumns={4}
                    platformNames={project => migrationPlatforms.get(project.projectId) ?? platforms(project.projectId)}>
                  {project => (
                    <tr>
                      <td>{project.projectName}</td>
                      <td>{projectStatusLabel[project.status]}</td>
                      <td>{project.compatible ? "兼容" : "不兼容"}</td>
                      <td>{replacementBlockerLabel(project.blockerReason)}</td>
                    </tr>
                  )}
                  </ProjectTree>
                </tbody>
              </table>
            </div> : null}
            {preview.projects.filter(project => project.mergeConflict).map(project => {
              const conflict = project.mergeConflict!;
              return <fieldset key={project.projectId} className="definition-editor__projects" disabled={pending}>
                <legend>{projectPath(project.projectId, project.projectName, migrationPlatforms.get(project.projectId))}的值冲突</legend>
                <p>来源 <code>{JSON.stringify(conflict.sourceValue)}</code> · <code>{project.oldBindingId}</code> · 修订 <code>{conflict.sourceRevisionId}</code></p>
                <p>目标 <code>{JSON.stringify(conflict.targetValue)}</code> · <code>{conflict.targetBindingId}</code> · 修订 <code>{conflict.targetRevisionId}</code></p>
                <SelectControl ariaLabel={`${project.projectName}保留的值`}
                  value={mergeChoices[project.projectId] ?? conflict.choice ?? ""}
                  onValueChange={value => setMergeChoices(current => ({ ...current, [project.projectId]: value as "source" | "target" }))}
                  options={[{ value: "", label: "请选择保留的值", disabled: true },
                    { value: "target", label: "保留目标值" }, { value: "source", label: "保留来源值" }]} />
                {isMergeSourcePending(project.blockerReason) ? <p>确认后将保存本次选择。项目来源变更需另行提交审核，审核生效后可继续合并。</p> : null}
              </fieldset>;
            })}
            <div className="dialog-actions definition-editor__dialog-actions">
              <button
                type="button"
                className="button ghost"
                disabled={pending}
                onClick={() => { setPhase("compose"); setPreview(null); setPreviewIdempotencyKey(null); setIdempotencyKey(null); setError(""); }}
              >
                返回修改
              </button>
              {preview.merge && unresolvedMerge ? <button type="button" className="button subtle" disabled={pending ||
                preview.projects.some(project => project.mergeConflict && !(mergeChoices[project.projectId] ?? project.mergeConflict.choice))}
                onClick={() => void runPreview(preview.newIdentity.definitionId)}>重新预演合并</button> : null}
              <button
                type="button"
                className="button primary"
                data-correction-action="execute"
                disabled={!canPublish || pending || unresolvedMerge || preview.blockers.includes("unbound-project") && preview.projects.length === 0}
                title={canPublish ? undefined : publishDisabledReason}
                onClick={() => setConfirmOpen(true)}
              >
                {preview.merge ? "确认并执行合并" : preview.impact.selectedProjectCount === 0 ? "确认并执行纠错" : "确认并执行迁移"}
              </button>
            </div>
          </section>
        ) : null}

        {phase === "executed" && replacement ? (
          <section aria-label="纠错执行结果" data-correction-result={replacement.status} className="definition-editor__phase-panel">
            <div className="definition-editor__card-header">
              <h3 className="definition-editor__card-title">纠错执行结果</h3>
              <span className="definition-editor__card-desc">{preview?.impact.selectedProjectCount === 0
                ? "替代身份已发布，旧定义保持有效；纠错不会自动退役或删除旧定义。"
                : `目标组织 ${replacement.organizationId} · ${replacement.oldIdentity.propertyKey} → ${replacement.newIdentity.propertyKey}`}</span>
            </div>
            {preview?.impact.selectedProjectCount === 0 ? <dl className="parameter-catalog__dl">
              <dt>旧身份</dt><dd>{replacement.oldIdentity.propertyKey}</dd>
              <dt>替代身份</dt><dd>{replacement.newIdentity.propertyKey}</dd>
            </dl> : <><ul className="definition-editor__stats-list">
              <li>已完成 {replacement.projects.filter((p) => p.status === "completed").length}</li>
              <li>被阻止 {replacement.projects.filter((p) => p.status === "blocked").length}</li>
              <li>失败 {replacement.projects.filter((p) => p.status === "failed").length}</li>
              <li>待处理 {replacement.projects.filter((p) => p.status === "pending").length}</li>
            </ul>
            <div className="definition-editor__table-wrap">
              <table aria-label="项目迁移结果" className="definition-editor__table">
                <thead>
                  <tr>
                    <th scope="col">项目</th>
                    <th scope="col">状态</th>
                    <th scope="col">说明</th>
                  </tr>
                </thead>
                <tbody>
                  <ProjectTree items={replacement.projects} projectId={project => project.projectId} tableColumns={3}
                    platformNames={project => migrationPlatforms.get(project.projectId) ?? platforms(project.projectId)}>
                  {project => {
                    const conflict = project.mergeConflict;
                    const changeTarget = project.blockerReason === "merge-target-value-required";
                    return <tr>
                      <td>{project.projectName}</td>
                      <td>{projectStatusLabel[project.status]}</td>
                      <td>
                        {conflict && project.status === "completed"
                          ? (conflict.choice === "source" ? "已保留来源值" : "已保留目标值")
                          : replacementBlockerLabel(project.blockerReason)}
                        {conflict && isMergeSourcePending(project.blockerReason) ? <p>
                          {changeTarget ? <>在目标绑定中写入 <code>{JSON.stringify(conflict.sourceValue)}</code>。审核生效后返回继续。</>
                            : <>在来源绑定中移除旧属性。审核生效后返回继续。</>}{" "}
                          <a target="_blank" rel="noreferrer" href={`/parameters?${new URLSearchParams({
                            project: project.projectId, organizationId: replacement.organizationId,
                            bindingId: changeTarget ? conflict.targetBindingId : project.oldBindingId,
                            definitionId: changeTarget ? replacement.newIdentity.definitionId : replacement.oldIdentity.definitionId,
                          })}`}>{changeTarget ? "打开目标绑定" : "打开来源绑定"}</a>
                        </p> : null}
                      </td>
                    </tr>;
                  }}
                  </ProjectTree>
                </tbody>
              </table>
            </div></>}
            <div className="dialog-actions definition-editor__dialog-actions">
              {actor === "platform-admin" && onRetireDefinition && replacement.status === "completed" &&
                replacement.retirementEvidence?.authoritative && replacement.retirementEvidence.scope === "platform" &&
                replacement.retirementEvidence.remainingCurrentReferenceCount === 0 ? (
                  <button type="button" className="button subtle" disabled={!canPublish || pending} onClick={() => void retireOldDefinition()}>
                    单独退役旧定义
                  </button>
                ) : null}
              {onClose ? (
                <button type="button" className="button subtle" onClick={onClose}>
                  关闭
                </button>
              ) : null}
              {canContinue ? (
                <button
                  type="button"
                  className="button subtle"
                  data-correction-continue="true"
                  disabled={!canPublish || pending}
                  onClick={() => void continueBlocked()}
                >
                  {replacement.projects.some(project => isMergeSourcePending(project.blockerReason)) ? "核对来源变更并继续合并" : "继续处理被阻止的项目"}
                </button>
              ) : null}
            </div>
          </section>
        ) : null}

        {phase === "content-saved" && publicationJob ? (
          <section aria-label="内容修订结果" data-editor-result="content" className="definition-editor__phase-panel">
            <div className="definition-editor__card-header">
              <h3 className="definition-editor__card-title">内容修订结果</h3>
            </div>
            {jobReadState === "denied" ? null : publicationNeedsRebase(publicationJob) || jobReadState === "missing" ? (
              submittedJobId === publicationJob.id ? <>
                <p role="status">{jobReadState === "missing"
                  ? "未找到原发布任务。请加载最新修订，核对已发布的值和本次输入后再决定是否保存。"
                  : "目录版本已变化，本次修订尚未生效。已保留提交的内容和修改原因，请加载最新修订并核对后再保存。"}</p>
                {onSelectRelease ? <button type="button" className="button primary" disabled={pending}
                  onClick={() => { beginRevisionReview(); void loadLatestRevision(); }}>加载最新修订</button> : null}
                <button type="button" className="button subtle" onClick={() => setDiscardRecoveryOpen(true)}>放弃本次草稿</button>
              </> : <p role="status">{jobReadState === "missing" ? "未找到原发布任务，请检查已发布的修订。" :
                "目录版本已变化，此候选未生效。请提交人基于最新修订创建新候选后重新复核。"}</p>
            ) : <p>{publicationStatusCopy(publicationJob).message}</p>}
            {publicationJobIsPending(publicationJob) && !jobReadState ? (
              <p className="parameter-catalog__muted">
                发布任务仍在处理中，状态将自动更新。
              </p>
            ) : null}
            {publicationJobIsPending(publicationJob) || jobReadState || error ? <button type="button" className="button subtle" onClick={() => void refreshPublication()}>刷新发布状态</button> : null}
            {onClose ? (
              <div className="dialog-actions definition-editor__dialog-actions">
                <button type="button" className="button subtle" onClick={onClose}>
                  关闭
                </button>
              </div>
            ) : null}
          </section>
        ) : null}

        {error ? (
          <p role="alert" data-preserve-input="true" className="definition-editor__error">
            {error}
          </p>
        ) : null}
        {phase === "compose" && needsReview ? <>
          {reviewReady ? <DefinitionRevisionReview
            key={JSON.stringify([catalogReleaseId, definition.currentRevision.id])}
            original={editingDefinition} latest={definition} writable={editable} onReload={loadLatestRevision}
            draft={{ ...content, subjectId, propertyKey, lifecycle: { deprecated, successor } }}
            onConfirm={merged => {
              applyDraft(definition, merged);
              const stored = listDefinitionPublications(currentPersonId, organizationId ?? "")
                .find(item => item.definitionId === definition.id && item.job.id === submittedJobId);
              if (stored) storeDefinitionPublication(currentPersonId, organizationId ?? "", { ...stored, original: definition, draft: merged, reason });
              setRecovery(null);
              setError("");
              setRevisionCandidate(null);
              setPreview(null);
              setIdempotencyKey(null);
              setPreviewIdempotencyKey(null);
            }} /> : <div className="definition-editor__phase-panel">
            <p role="alert">{recovery ? "目录版本已变化。当前输入和修改原因已保留。" : "当前定义已有新修订。当前输入和修改原因已保留。"}</p>
            {recovery?.target && (domainState.kind === "error" || domainState.kind === "conflict") ?
              <p>未能读取最新修订，请重新加载。</p> : null}
            {onSelectRelease ? <button type="button" className="button subtle"
              disabled={pending || Boolean(recovery?.target && domainState.kind === "loading")}
              onClick={() => void loadLatestRevision()}>加载最新修订</button> : null}
          </div>}
        </> : null}
        {existingDefinition && phase === "compose" && identityChanged ? <div className="dialog-actions">
          <a target="_blank" rel="noreferrer" href={`?${new URLSearchParams({
            subjectId: existingDefinition.subjectId, definitionId: existingDefinition.definitionId })}`}>查看已有定义</a>
          <button type="button" className="button subtle" disabled={pending || selectedProjects.length === 0}
            onClick={() => void runPreview(existingDefinition.definitionId)}>预演合并到已有定义</button>
        </div> : null}
        {editable && phase === "compose" && (actor === "platform-admin" || actor === "org-admin") ? <details className="definition-editor__more">
          <summary>查看本组织迁移记录</summary>
          <button type="button" className="button subtle" disabled={pending || dirty} onClick={() => void loadReplacements()}>读取迁移记录</button>
          {replacementRecords?.length === 0 ? <p role="status">本组织暂无此定义的迁移记录。</p> : null}
          {replacementRecords?.map(item => <p key={item.id}><button type="button" className="button subtle" disabled={pending || dirty}
            onClick={() => { setReplacement(item); setPreview(null); setIdempotencyKey(null); setPhase("executed"); }}>
            {item.newIdentity.propertyKey} · {item.createdAt} · {item.reason}</button></p>)}
        </details> : null}
        {canReviewRevision && phase === "compose" && !needsReview ? <details className="definition-editor__more">
          <summary>复核定义发布候选</summary>
          <label>候选编号<input value={reviewId} disabled={pending} onChange={event => { setReviewId(event.target.value); setReviewing(false); }} /></label>
          <button type="button" className="button subtle" disabled={pending || !reviewId.trim()} onClick={() => void loadRevisionCandidate()}>读取候选</button>
        </details> : null}
        {revisionCandidate && phase === "compose" && !needsReview ? <section aria-label="定义发布候选">
          <p>{canReviewRevision && reviewing ? "核对共享定义的变更后确认发布。" : "请由具备高风险复核权限的人员核对候选并确认发布。"}</p>
          <dl className="parameter-catalog__dl">
            <dt>候选编号</dt><dd><code>{revisionCandidate.id}</code></dd>
            {revisionCandidate.impactSummary.definitionDtsHotReloadChange ? <>
              <dt>{publicationCopy.supportsDtsHotReload}</dt>
              <dd>{revisionCandidate.impactSummary.definitionDtsHotReloadChange.before ? "是" : "否"} → {revisionCandidate.impactSummary.definitionDtsHotReloadChange.after ? "是" : "否"}</dd>
            </> : null}
            {revisionCandidate.impactSummary.definitionSuccessorChange ? <>
              <dt>后继定义</dt><dd>{revisionCandidate.impactSummary.definitionSuccessorChange.successorLabel ??
                (revisionCandidate.impactSummary.definitionSuccessorChange.successorDefinitionId || "撤销弃用")}</dd>
              <dt>修改原因</dt><dd>{revisionCandidate.impactSummary.definitionSuccessorChange.reason}</dd>
            </> : null}
            {revisionCandidate.impactSummary.definitionReplacement ? <>
              <dt>新属性键</dt><dd>{revisionCandidate.impactSummary.definitionReplacement.propertyKey}</dd>
              <dt>目标主体</dt><dd>{subjects.find(subject => subject.id === revisionCandidate.impactSummary.definitionReplacement?.subjectId)?.canonicalName ??
                revisionCandidate.impactSummary.definitionReplacement.subjectId}</dd>
            </> : null}
          </dl>
          {reviewInputChanged ? <p role="status">输入已修改，请重新预览本次修订。</p> : null}
          {canReviewRevision && reviewing ? <button type="button" className="button primary" disabled={pending || reviewInputChanged || revisionCandidate.expectedBaseReleaseId !== catalogReleaseId}
            onClick={() => void publishReviewedRevision()}>确认发布定义候选</button> : null}
          {revisionCandidate.expectedBaseReleaseId !== catalogReleaseId ? <p role="alert">目录版本已变化，请重新预览。</p> : null}
        </section> : null}
        {relatedKnowledge ? (
          <details className="definition-editor__more">
            <summary>相关知识</summary>
            <SpecRelatedKnowledgeSection key={definition.id} specId={definition.id} source={relatedKnowledge} allowLink />
          </details>
        ) : null}
      </section>
      <ConfirmDialog open={discardRecoveryOpen} title="放弃本次草稿？"
        description="将清除这次未生效的输入和修改原因。已发布的参数修订会保留。"
        confirmLabel="放弃草稿" cancelLabel="保留草稿"
        onCancel={() => setDiscardRecoveryOpen(false)}
        onConfirm={() => {
          if (submittedJobId) forgetDefinitionPublication(currentPersonId, organizationId ?? "", definition.id, submittedJobId);
          setSubmittedJobId(null);
          setDiscardRecoveryOpen(false);
          setPublicationJob(null);
          setReason("");
          setRecovery(null);
          setError("");
          setPhase("compose");
          setIdempotencyKey(null);
          setRevisionCandidate(null);
          applyDraft(definition, reviewDraftOf(definition));
          onClose?.();
        }} />
      <ConfirmDialog
        open={confirmOpen && canPublish}
        title={preview?.impact.selectedProjectCount === 0 ? "确认执行身份纠错" : "确认执行身份纠错迁移"}
        description={
          preview
            ? [
                preview.merge ? `将确认迁移到已有定义 ${preview.newIdentity.propertyKey}（主体 ${preview.newIdentity.subjectName}）。`
                  : `将发布替代身份 ${preview.newIdentity.propertyKey}（主体 ${preview.newIdentity.subjectName}）。`,
                preview.impact.selectedProjectCount === 0
                  ? "全平台当前引用为 0，无需迁移项目；发布时将重新检查。"
                  : `迁移 ${preview.impact.compatibleProjectCount} 个项目，${preview.impact.blockedProjectCount} 个项目会被阻止并保留待续。`,
                "旧身份与旧取值不会被重写；迁移不会自动退役旧定义。"
              ].join("\n")
            : ""
        }
        confirmLabel="确认执行"
        pending={pending}
        pendingLabel="正在执行…"
        error={error}
        onConfirm={() => void execute()}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}

function failureText(error: unknown): string {
  const fieldError = publicationFieldError(error);
  if (fieldError?.input === "dtsExamples" || fieldError?.input === "supportsDtsHotReload") {
    return `${fieldError.message}当前输入已保留。`;
  }
  if (error instanceof WiseEffApiError) {
    if (error.details.reason === "release-drift") return "目录版本已变化。当前输入已保留。";
    switch (error.details.field) {
      case "definition-successor-missing": return "后继定义不存在，或后继链缺少定义。";
      case "definition-successor-invalid": return "定义不能将自身设为后继。";
      case "definition-successor-cycle": return "后继链存在循环，请选择其他定义。";
      case "definition-successor-terminal-invalid": return "后继链必须最终指向有效定义。";
    }
    if (error.details.replacement === "current-project-references") return "旧定义已有当前项目引用，请选择实际项目并使用迁移流程。当前输入已保留。";
    if (error.details.replacement === "target-identity-conflict") return "目标身份已存在，请查看已有定义或修改目标身份。当前输入已保留。";
    if (error.details.replacement === "replacement-target-unavailable") return "已发布的替代定义当前不可用，请刷新 Catalog 后核对目标身份。当前输入已保留。";
    if (error.details.reason === "publication-self-approval-forbidden") return catalogErrorCopy(error.details.reason);
  }
  const state = catalogStateFromFailure(error);
  const message = catalogStateMessage(state) ?? "操作未完成，请稍后重试。";
  return message.endsWith("输入已保留。") ? message : `${message} 当前输入已保留。`;
}

function isMergeSourcePending(reason: string | null): boolean {
  return reason === "merge-target-value-required" || reason === "merge-source-removal-required";
}

function replacementBlockerLabel(reason: string | null): string {
  switch (reason) {
    case "merge-choice-required": return "请选择要保留的值。";
    case "merge-target-value-required": return "等待审核写入目标值";
    case "merge-source-removal-required": return "等待审核移除来源属性";
    case "merge-multiple-target-bindings": return "项目存在多个目标绑定，无法确定应保留的绑定。";
    case "merge-unit-mismatch": return "两侧定义的单位不同，需先核对并纠正单位。";
    case "missing-source-provenance": return "无法确认绑定的来源版本。";
    case "stale-preview": return "当前来源或取值已变化，请重新预演。";
    default: return reason ?? "—";
  }
}
