import { latestDecisionsByRequest } from "./legacyReviewIndex";
import { Button, Checkbox, Input } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { canPerform, projectReviewRoles } from "@/app/permissions";
import { mapChangeProjects } from "./changeCenterProjects";
import { resolveParameterFileRepository } from "@/application/parameters/parameterFileRuntime";
import { type PageProps } from "@/app/routes";
import { useProjectPath } from "@/components/common/ProjectTree";
import { ModalDialog } from "@/components/common/ModalDialog";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { formatAbsolute, formatRelativeOrAbsolute } from "@/domain/format/formatDateTime";
import { isValidMergeLink } from "@/domain/parameters/mergeLink";
import { isActiveSubmissionRound } from "@/domain/parameters/submissionRound";
import { presentError } from "@/infrastructure/http/presentError";
import { canActOnReviewRequest, isReviewHistoryForRole, splitChangeRequestsForReviewQueue } from "@/domain/parameters/reviewQueue";
import { type ChangeRequest, type ParameterSubmissionRound } from "@/domain/prototype/types";
import { migrateLegacyRoleId, type PlatformRoleId } from "@/domain/users/types";
import {
  VerticalTimeline,
  findRetainedSubmissionRound,
  formatWorkflowDisplayText,
  type VerticalTimelineItem
} from "@/features/parameter-review/reviewUi";
import {
  ReviewChangeValueSummary,
  ReviewDetailSummary,
  SubmissionHistoryDiffCard,
  isComplexSubmissionHistoryItem,
  shouldShowSubmissionRoundSummary
} from "@/features/parameter-review/submissionHistoryDiff";
import { shouldSummarizeReviewChange } from "@/parameterValueKind";
import { EmptyState, SectionLabel, getContextQuery } from "@/workbenchUi";
import { WorkbenchLayout } from "@/components/layout/WorkbenchLayout";
import { CheckCircle2, CircleOff, FileText, Link2 } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import "./parameter-review.css";
import { ReviewInbox, type ReviewInboxRow } from "./ReviewInbox";
import { ReviewProvenance } from "./ReviewProvenance";
import { StatusBadge } from "./reviewUi";
import { ReviewImpactList } from "@/components/parameters/ReviewImpactList";

type ParameterReviewMode = "pending" | "history";

const emptyRequests: ChangeRequest[] = [];
const emptyRounds: ParameterSubmissionRound[] = [];

function resolveRetainedUserName(
  users: ReadonlyMap<string, string>,
  userId: string | null | undefined,
  historicalName?: string | null
) {
  if (historicalName !== undefined) return historicalName ?? "历史署名未记录";
  if (userId === undefined) return "未指派";
  if (userId === null) return "已注销用户";
  return users.get(userId) ?? "成员姓名暂不可用";
}

export function ParameterReviewPage({
  state: initialState,
  dispatch,
  onNavigate,
  search,
  parameterActions,
  runtime,
  runtimeMode,
  sessionPermissions,
  sessionRoles,
  onBusyChange,
  projectIds,
  reviewRoles
}: PageProps & {
  projectIds?: readonly string[];
  reviewRoles?: ReadonlyMap<string, readonly PlatformRoleId[]>;
}) {
  const sourceRepository = useMemo(() => runtimeMode === "api" ? runtime?.parameterFileRepository ?? resolveParameterFileRepository("api") : undefined, [runtimeMode, runtime?.parameterFileRepository]);
  const canonicalProjectId = getContextQuery(search).projectId || (projectIds ? "" : initialState.activeProjectId);
  const queryProjects = useMemo(() => projectIds ?? [canonicalProjectId], [projectIds, canonicalProjectId]);
  const parameterRepository = runtime?.parameterRepository;
  const currentUser = initialState.users.find((user) => user.id === initialState.currentUserId);
  const permissionKey = JSON.stringify([currentUser?.isActive, currentUser?.roles, sessionPermissions, sessionRoles, runtime?.operatingOrganizationId]);
  const reviewScope = useMemo(() => ({ parameterRepository, queryProjects, runtimeMode,
    userId: initialState.currentUserId, activeRoleId: initialState.activeRoleId, permissionKey }),
  [parameterRepository, queryProjects, runtimeMode, initialState.currentUserId, initialState.activeRoleId, permissionKey]);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [reviewProjection, setReviewProjection] = useState<{
    scope: typeof reviewScope;
    refreshVersion: number;
    requests: ChangeRequest[];
    rounds: ParameterSubmissionRound[];
    error: string | null;
  } | null>(null);
  useEffect(() => {
    if (runtimeMode !== "api" || !parameterRepository) return;
    let cancelled = false;
    void mapChangeProjects(queryProjects, async (projectId) => {
      const [requests, rounds] = await Promise.all([
        parameterRepository.listChangeRequests({ projectId }),
        parameterRepository.listSubmissionRounds({ projectId })
      ]);
      if (!projectIds) return { requests, rounds };
      // Older DTOs may omit the project. Bind those rows to the server query,
      // never to the shell's last active project or an unrelated parameter.
      return {
        requests: requests.filter((item) => !item.projectId || item.projectId === projectId)
          .map((item) => item.projectId ? item : { ...item, projectId }),
        rounds: rounds.filter((round) => round.projectId === projectId)
      };
    }, () => cancelled).then(({ results, errors }) => {
      if (cancelled) return;
      const error = errors.length ? presentError(errors[0], "审阅记录加载失败，请稍后重试。") : null;
      setReviewProjection({ scope: reviewScope, refreshVersion, requests: results.flatMap((item) => item.requests),
        rounds: results.flatMap((item) => item.rounds), error });
      if (error) dispatch({ type: "ADD_NOTIFICATION", message: error });
    });
    return () => { cancelled = true; };
  }, [dispatch, reviewScope, refreshVersion, runtimeMode, parameterRepository, projectIds, queryProjects]);
  const currentReviewProjection = reviewProjection?.scope === reviewScope && reviewProjection.refreshVersion === refreshVersion ? reviewProjection : null;
  const state = runtimeMode === "api" && parameterRepository ? {
    ...initialState,
    changeRequests: currentReviewProjection?.requests ?? emptyRequests,
    parameterSubmissionRounds: currentReviewProjection?.rounds ?? emptyRounds
  } : initialState;
  const searchParams = new URLSearchParams(search);
  const requestedUrlRequestId = searchParams.get("request") ?? "";
  const requestedLegacyQueryId = searchParams.get("legacyRequest") ?? "";
  const reviewerFor = useCallback((request: ChangeRequest) => {
    if (!reviewRoles) return migrateLegacyRoleId(state.activeRoleId);
    const roles = reviewRoles.get(request.projectId ?? "") ?? [];
    return roles.find((role) => role === "admin")
      ?? roles.find((role) => canActOnReviewRequest(role, request))
      ?? roles.find((role) => isReviewHistoryForRole(role, request))
      ?? roles[0] ?? "guest";
  }, [reviewRoles, state.activeRoleId]);
  const requestedLegacyRequest = state.changeRequests.find((request) => request.id === (requestedLegacyQueryId || requestedUrlRequestId));
  const requestedLegacyIsHistory = requestedLegacyRequest && isReviewHistoryForRole(reviewerFor(requestedLegacyRequest), requestedLegacyRequest);
  const [selectedId, setSelectedId] = useState(() => requestedLegacyRequest?.id ?? state.changeRequests[0]?.id ?? "");
  const [rejectOpen, setRejectOpen] = useState(false);
  const [actionTarget, setActionTarget] = useState<ChangeRequest | null>(null);
  const [advanceConfirmOpen, setAdvanceConfirmOpen] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionMergeLink, setActionMergeLink] = useState("");
  const [actionScopeKey, setActionScopeKey] = useState<typeof reviewScope | null>(null);
  const [detailOpenScope, setDetailOpenScope] = useState<typeof reviewScope | null>(null);
  const [mergeDraft, setMergeDraft] = useState({ scope: reviewScope, requestId: selectedId, value: "" });
  const [batchSelectedIds, setBatchSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [visibleLegacyIds, setVisibleLegacyIds] = useState<string[] | null>(null);
  const [batchConfirmOpen, setBatchConfirmOpen] = useState(false);
  const [batchTargets, setBatchTargets] = useState<ChangeRequest[]>([]);
  const [batchScopeKey, setBatchScopeKey] = useState<typeof reviewScope | null>(null);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [batchFailures, setBatchFailures] = useState<Array<{ requestId: string; title: string; notification: string }>>([]);
  const [reviewMode, setReviewMode] = useState<ParameterReviewMode>(requestedLegacyIsHistory ? "history" : "pending");
  const reviewProjectionPending = runtimeMode === "api" && parameterRepository && !currentReviewProjection;
  const currentActionScopeKey = reviewScope;
  const actionScopeRef = useRef<typeof currentActionScopeKey | null>(currentActionScopeKey);
  useLayoutEffect(() => {
    actionScopeRef.current = currentActionScopeKey;
    return () => { actionScopeRef.current = null; };
  }, [currentActionScopeKey]);
  const [previousScope, setPreviousScope] = useState(reviewScope);
  if (previousScope !== reviewScope) {
    setPreviousScope(reviewScope);
    setBatchProgress(null);
    setActionPending(false);
    setBatchTargets([]);
    setBatchSelectedIds(new Set());
    setBatchFailures([]);
    setBatchConfirmOpen(false);
    setRejectOpen(false);
    setAdvanceConfirmOpen(false);
    setActionTarget(null);
    setActionMergeLink("");
    setDetailOpenScope(null);
  }
  // The canonical API accepts only an organization administrator or a
  // software committer bound to this project. Scoped admin is insufficient.
  const canReviewProjectIds = useMemo(() => {
    if (!currentUser?.isActive || (sessionPermissions && !sessionPermissions.includes("parameter:review"))) return [];
    const roles = sessionRoles ?? currentUser.roles ?? [];
    return queryProjects.filter((id) => projectReviewRoles(roles, id).some((role) =>
      (role.roleId === "admin" && role.projectId === null) || role.roleId === "software-committer"));
  }, [currentUser, queryProjects, sessionPermissions, sessionRoles]);
  const userNames = useMemo(() => new Map(state.users.map((user) => [user.id, user.name])), [state.users]);
  const requestsById = useMemo(() => new Map(state.changeRequests.map((request) => [request.id, request])), [state.changeRequests]);
  type Parameter = typeof state.parameters[number];
  const parametersById = useMemo(() => {
    const byId = new Map<string, Parameter>();
    for (const parameter of state.parameters) {
      const key = JSON.stringify([parameter.id, parameter.projectId]);
      if (!byId.has(key)) byId.set(key, parameter);
      const fallback = JSON.stringify([parameter.id]);
      if (!byId.has(fallback)) byId.set(fallback, parameter);
    }
    return byId;
  }, [state.parameters]);
  const parameterFor = useCallback((request: ChangeRequest) => parametersById.get(
    JSON.stringify(request.projectId ? [request.parameterId, request.projectId] : [request.parameterId])
  ), [parametersById]);
  const retainedRoundFor = useMemo(() => {
    const roundsById = new Map<string, ParameterSubmissionRound[]>();
    for (const round of state.parameterSubmissionRounds) {
      const bucket = roundsById.get(round.id);
      if (bucket) bucket.push(round);
      else roundsById.set(round.id, [round]);
    }
    return (request: ChangeRequest) => request.submissionRoundId
      ? findRetainedSubmissionRound(roundsById.get(request.submissionRoundId) ?? [], request) : null;
  }, [state.parameterSubmissionRounds]);
  const { pending: pendingRequests, history: historyRequests } = useMemo(() => {
    const pending: ChangeRequest[] = [];
    const history: ChangeRequest[] = [];
    const allowed = new Set(queryProjects);
    for (const item of state.changeRequests) {
      const projectId = item.projectId
        ?? retainedRoundFor(item)?.projectId
        ?? parametersById.get(JSON.stringify([item.parameterId]))?.projectId;
      if (projectIds && (!projectId || !allowed.has(projectId))) continue;
      const request = item.projectId || !projectId ? item : { ...item, projectId };
      const role = reviewerFor(request);
      const split = splitChangeRequestsForReviewQueue(role, [request]);
      if (split.history.length) history.push(request);
      // Canonical value changes have their own workflow. Only assigned nodes
      // (and administrators' nodes) can still be advanced on this surface.
      if (split.pending.length && (runtimeMode !== "api" || (request.editSubjectKind === "node-enablement"
        && (request.assignedTo === state.currentUserId || role === "admin")))) pending.push(request);
    }
    return { pending, history };
  }, [reviewerFor, runtimeMode, projectIds, queryProjects, state.changeRequests, state.currentUserId, retainedRoundFor, parametersById]);
  const visibleRequests = reviewMode === "history" ? historyRequests : pendingRequests;
  const projectPath = useProjectPath();
  const projectNames = useMemo(() => new Map(state.configDraft.projects.map((project) => [project.id, project.name])), [state.configDraft.projects]);
  const projectLabel = useCallback((request: ChangeRequest) =>
    projectNames.get(request.projectId ?? "") ?? retainedRoundFor(request)?.projectName
      ?? request.projectId ?? "未关联项目", [projectNames, retainedRoundFor]);
  const selected = visibleRequests.find((request) => request.id === selectedId) ?? visibleRequests[0] ?? null;
  // A refresh briefly clears selection. Keep the draft until the real target changes.
  if (mergeDraft.scope !== reviewScope || (selected && selected.id !== mergeDraft.requestId)) {
    setMergeDraft({ scope: reviewScope, requestId: selected?.id ?? "", value: "" });
  }
  const mergeLink = mergeDraft.value;
  const invalidMergeLink = mergeLink.trim().length > 0 && !isValidMergeLink(mergeLink);
  const selectedCreatedAt = selected?.createdAtTs || selected?.createdAt || "";

  const selectedRound = useMemo(() => selected ? retainedRoundFor(selected) : null, [selected, retainedRoundFor]);
  const selectedDetailRound = useMemo((): ParameterSubmissionRound | null => {
    if (!selected) return null;
    if (selectedRound) return selectedRound;

    const parameter = parameterFor(selected);

    return {
      id: selected.submissionRoundId ?? selected.id,
      projectId: selected.projectId || "unknown",
      projectName: projectLabel(selected),
      submitter: selected.submitter,
      createdAt: selected.createdAt,
      status: selected.status,
      summary: selected.title,
      items: [
        {
          requestId: selected.id,
          editSubjectKind: selected.editSubjectKind,
          logicalNodeId: selected.logicalNodeId,
          parameterId: selected.parameterId,
          name: parameter?.name ?? selected.title,
          module: selected.module,
          currentValue: selected.currentValue,
          targetValue: selected.targetValue,
          unit: "",
          // The legacy item shape requires a risk, but no frozen metadata was
          // retained here. The fallback card hides it instead of asserting it.
          risk: "Medium",
          valueKind: selected.valueKind ?? parameter?.valueKind ?? "scalar",
          reason: ""
        }
      ]
    };
  }, [projectLabel, selected, selectedRound, parameterFor]);
  const selectedDetailItem = selectedDetailRound?.items.find((item) => selected && item.requestId === selected.id && item.parameterId === selected.parameterId);
  const otherRoundItems = selectedDetailRound?.items.filter((item) => item !== selectedDetailItem) ?? [];
  const canExpandSubmission = otherRoundItems.length > 0 || Boolean(selectedDetailItem && isComplexSubmissionHistoryItem(selectedDetailItem));
  const selectedReviewParameter = selected ? parameterFor(selected) : undefined;
  const historicalMetadataNotice = reviewMode === "history" && selected && selected.editSubjectKind !== "node-enablement" && !selectedReviewParameter && !selectedRound
    ? <p role="note">历史参数引用缺少精确的显示元数据，仅展示归档记录，不推测当前参数。</p>
    : null;
  const selectedModuleDescription = selected?.moduleDescription?.trim() || "";
  const selectedParameterDescription =
    selected?.parameterDescription?.trim() ||
    selectedReviewParameter?.description?.trim() ||
    "";
  const dispatchParameterActionFailure = (result: Awaited<ReturnType<NonNullable<PageProps["parameterActions"]>["reviewChange"]>>) => {
    if (result && "notification" in result) {
      if (!result.alreadyNotified) {
        dispatch({ type: "ADD_NOTIFICATION", message: result.notification });
      }
      return true;
    }
    return false;
  };

  const rejectSelected = async (reason: string) => {
    if (!actionTarget || actionScopeKey !== currentActionScopeKey || actionPending) return;
    setActionPending(true);
    setActionError("");
    try {
      const selected = actionTarget;
      const result = parameterActions
        ? await parameterActions.reviewChange({ requestId: selected.id, decision: "reject", note: reason })
        : await Promise.resolve(dispatch({ type: "REJECT_REVIEW", requestId: selected.id, reason }));
      if (actionScopeRef.current !== actionScopeKey) return;
      if (dispatchParameterActionFailure(result)) {
        if (result && "notification" in result) setActionError(result.notification);
        return;
      }
      setRefreshVersion((version) => version + 1);
      setRejectOpen(false);
      setActionTarget(null);
    } catch (error) {
      if (actionScopeRef.current === actionScopeKey) setActionError(presentError(error, "打回失败，请稍后重试。"));
    } finally {
      if (actionScopeRef.current === actionScopeKey) setActionPending(false);
    }
  };
  const advanceSelected = async () => {
    if (!actionTarget || actionScopeKey !== currentActionScopeKey || actionPending) return;
    setActionPending(true);
    setActionError("");
    try {
      const selected = actionTarget;
      const requiresMergeLink = selected.status === "软件User合入";
      const trimmedMergeLink = actionMergeLink.trim();
      if (requiresMergeLink && !isValidMergeLink(trimmedMergeLink)) return;
      const input = {
        requestId: selected.id,
        decision: "advance" as const,
        ...(selected.baseVersion !== undefined ? { expectedVersion: selected.baseVersion } : {}),
        ...(requiresMergeLink ? { note: trimmedMergeLink } : {})
      };
      const result = parameterActions
        ? await parameterActions.reviewChange(input)
        : await Promise.resolve(dispatch({ type: "ADVANCE_REVIEW", requestId: selected.id,
          ...(requiresMergeLink ? { note: trimmedMergeLink } : {}) }));
      if (actionScopeRef.current !== actionScopeKey) return;
      if (dispatchParameterActionFailure(result)) {
        if (result && "notification" in result) setActionError(result.notification);
      } else {
        setRefreshVersion((version) => version + 1);
        setAdvanceConfirmOpen(false);
      }
    } catch (error) {
      if (actionScopeRef.current === actionScopeKey) setActionError(presentError(error, "处理失败，请稍后重试。"));
    } finally {
      if (actionScopeRef.current === actionScopeKey) setActionPending(false);
    }
  };
  const openDecision = (decision: "advance" | "reject") => {
    setActionTarget(selected);
    setActionScopeKey(currentActionScopeKey);
    setActionMergeLink(mergeLink);
    setActionError("");
    if (decision === "reject") setRejectOpen(true);
    else setAdvanceConfirmOpen(true);
  };
  const openSubmissionDetail = (request: ChangeRequest) => {
    setSelectedId(request.id);
    setDetailOpenScope(reviewScope);
  };
  // Batch advance targets review stages only: the merge stage (软件User合入)
  // requires a per-request merge link and stays single-item.
  const batchableRequests = useMemo(() => {
    if (reviewMode !== "pending") return [];
    const visible = visibleLegacyIds === null ? null : new Set(visibleLegacyIds);
    return visibleRequests.filter((request) => (!visible || visible.has(request.id))
      && request.status !== "软件User合入" && canActOnReviewRequest(reviewerFor(request), request));
  }, [reviewMode, visibleRequests, reviewerFor, visibleLegacyIds]);
  const batchableIds = useMemo(() => new Set(batchableRequests.map((request) => request.id)), [batchableRequests]);
  const selectedBatchRequests = useMemo(() => batchableRequests.filter((request) => batchSelectedIds.has(request.id)),
    [batchableRequests, batchSelectedIds]);
  const toggleBatchId = useCallback((requestId: string) => {
    setBatchSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(requestId)) {
        next.delete(requestId);
      } else {
        next.add(requestId);
      }
      return next;
    });
  }, []);
  const batchBusy = actionPending || batchProgress !== null;
  const renderRowSelection = useCallback((row: ReviewInboxRow) => batchableIds.has(row.id) ?
    <span role="presentation" onClick={(event) => event.stopPropagation()}>
      <Checkbox aria-label={`选择 ${row.title} 加入批量通过`} checked={batchSelectedIds.has(row.id)}
        disabled={batchBusy} onChange={() => toggleBatchId(row.id)} />
    </span> : null, [batchableIds, batchSelectedIds, batchBusy, toggleBatchId]);
  const renderRowTitle = useCallback((row: ReviewInboxRow) => {
    const request = row.kind === "legacy" ? requestsById.get(row.id) : undefined;
    return request ? <ReviewChangeValueSummary parameter={parameterFor(request)} request={request} /> : row.title;
  }, [requestsById, parameterFor]);
  const toggleBatchAll = () => {
    setBatchSelectedIds((current) =>
      batchableRequests.every((request) => current.has(request.id))
        ? new Set()
        : new Set(batchableRequests.map((request) => request.id))
    );
  };
  const runBatchAdvance = async () => {
    const targets = batchTargets;
    if (targets.length === 0 || batchProgress || batchScopeKey !== currentActionScopeKey) {
      return;
    }
    setBatchProgress({ done: 0, total: targets.length });
    setBatchFailures([]);
    const failures: Array<{ requestId: string; title: string; notification: string }> = [];
    try {
      for (const [index, request] of targets.entries()) {
        if (actionScopeRef.current !== batchScopeKey) break;
        try {
          const result = parameterActions
            ? await parameterActions.reviewChange(
                {
                  requestId: request.id,
                  decision: "advance",
                  ...(request.baseVersion !== undefined ? { expectedVersion: request.baseVersion } : {})
                },
                // Failures are summarized once below instead of one toast per item.
                { notifyOnFailure: false }
              )
            : await Promise.resolve(dispatch({ type: "ADVANCE_REVIEW", requestId: request.id }));
          if (result && "notification" in result) {
            failures.push({ requestId: request.id, title: request.title, notification: result.notification });
          }
        } catch (error) {
          failures.push({ requestId: request.id, title: request.title, notification: presentError(error, "处理失败，请重试。") });
        }
        if (actionScopeRef.current !== batchScopeKey) break;
        setBatchProgress({ done: index + 1, total: targets.length });
      }
    } finally {
      if (actionScopeRef.current === batchScopeKey) {
        setRefreshVersion((version) => version + 1);
        setBatchProgress(null);
        setBatchConfirmOpen(false);
      }
    }
    const succeeded = targets.length - failures.length;
    if (actionScopeRef.current !== batchScopeKey) return;
    setBatchFailures(failures);
    if (succeeded > 0) {
      dispatch({ type: "ADD_NOTIFICATION", message: `已批量通过 ${succeeded} 项变更` });
    }
    if (failures.length > 0) {
      dispatch({
        type: "ADD_NOTIFICATION",
        message: `批量通过失败 ${failures.length} 项（${failures[0].title}：${failures[0].notification}）`
      });
    }
    // Failed rows stay selected so the reviewer can retry them after a look.
    const failedIds = new Set(failures.map((failure) => failure.requestId));
    setBatchSelectedIds(new Set(targets.filter((request) => failedIds.has(request.id)).map((request) => request.id)));
  };
  const canActOnSelectedReview = selected ? canActOnReviewRequest(reviewerFor(selected), selected) : false;
  const canRejectSelectedReview = selected && canPerform(reviewerFor(selected), "parameter.review");
  const reviewPageTitle = "变更审阅";
  const selectLegacyRequest = useCallback((id: string | null, view: ParameterReviewMode) => {
    setSelectedId(id ?? "");
    setReviewMode(view);
  }, []);
  const decisionsByRequest = useMemo(() => latestDecisionsByRequest(state.parameterReviewDecisions), [state.parameterReviewDecisions]);
  const inboxLegacyRows = useMemo<ReviewInboxRow[]>(() => [
    ...pendingRequests.map((request) => ({ request, view: "pending" as const })),
    ...historyRequests.map((request) => ({ request, view: "history" as const }))
  ].map(({ request, view }) => ({
    id: request.id, kind: "legacy", view,
    parameterId: request.parameterId,
    typeLabel: request.editSubjectKind === "node-enablement" ? "节点状态" : runtimeMode === "api" ? "历史参数" : "参数变更",
    projectId: request.projectId ?? "", project: projectLabel(request),
    module: request.module, title: request.title,
    submitter: request.submitter, status: formatWorkflowDisplayText(request.status),
    createdAt: request.createdAtTs || request.createdAt,
    handledAt: view === "history" ? request.updatedAt : undefined,
    assignedToId: request.assignedTo,
    handledBy: view === "history" ? (() => {
      const decision = decisionsByRequest.get(request.id);
      return decision ? resolveRetainedUserName(userNames, decision.reviewerUserId, decision.reviewerName) : undefined;
    })() : undefined,
    assignedTo: resolveRetainedUserName(userNames, request.assignedTo)
  })), [pendingRequests, historyRequests, runtimeMode, projectLabel, decisionsByRequest, userNames]);
  const mergeUrl =
    selected?.status === "已合入" && selected.reviewerNote && isValidMergeLink(selected.reviewerNote)
      ? selected.reviewerNote.trim()
      : null;
  const selectedWorkflowItems: VerticalTimelineItem[] = selected
    ? (() => {
        const recordedItems: VerticalTimelineItem[] = [
          { time: formatRelativeOrAbsolute(selectedCreatedAt), titleHint: formatAbsolute(selectedCreatedAt), title: "提交变更", body: `${selected.submitter} 提交了本次修改。` },
          ...state.parameterReviewDecisions.filter((decision) => decision.requestId === selected.id)
            .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
            .map((decision) => ({ time: formatRelativeOrAbsolute(decision.createdAt), titleHint: formatAbsolute(decision.createdAt),
              title: decision.decision === "reject" ? "打回修改" : "通过检视",
              body: `${resolveRetainedUserName(userNames, decision.reviewerUserId, decision.reviewerName)}：${decision.fromStatus} → ${decision.toStatus}` }))
        ];
        if (reviewMode === "history") {
          return [...recordedItems, { time: selected.updatedAt ? formatRelativeOrAbsolute(selected.updatedAt) : "处理结果",
            titleHint: selected.updatedAt ? formatAbsolute(selected.updatedAt) : undefined, title: selected.status,
            body: "此记录已结束本阶段审阅。" }];
        }
        return recordedItems;
      })()
    : [];

  return (
    <DesignProvider><WorkbenchLayout title={reviewPageTitle}>
      <ReviewInbox projectId={canonicalProjectId} projectIds={projectIds} canReviewProjectIds={canReviewProjectIds}
        repository={runtimeMode === "api" ? runtime?.parameterCatalogRepository : undefined}
        sourceRepository={sourceRepository}
        state={state} search={search} runtimeMode={runtimeMode} sessionPermissions={sessionPermissions} sessionRoles={sessionRoles} parameterActions={parameterActions} legacyRows={inboxLegacyRows}
        onNavigate={onNavigate}
        busy={actionPending || batchProgress !== null}
        onBusyChange={onBusyChange}
        loading={Boolean(reviewProjectionPending)} error={currentReviewProjection?.error}
        onRequestsChanged={() => setRefreshVersion((version) => version + 1)}
        onVisibleLegacyIds={setVisibleLegacyIds}
        renderRowTitle={renderRowTitle}
        onLegacySelect={selectLegacyRequest}
        queueActions={<>
          {reviewMode === "pending" && (selectedBatchRequests.length > 0 || batchFailures.length > 0) ? (
          <div className="review-batch-toolbar" role="toolbar" aria-label="批量审阅操作">
            <span className="review-batch-toolbar__hint">
              已选 {selectedBatchRequests.length} 项待检视变更
            </span>
            <Button
              {...actionStyle("primary")}
              htmlType="button"
              disabled={selectedBatchRequests.length === 0 || batchProgress !== null || actionPending}
              onClick={() => {
                setBatchTargets(selectedBatchRequests);
                setBatchScopeKey(currentActionScopeKey);
                setBatchConfirmOpen(true);
              }}
            >
              {batchProgress ? `通过中 ${batchProgress.done}/${batchProgress.total}…` : `批量通过（${selectedBatchRequests.length} 项）`}
            </Button>
          </div>
        ) : null}
          {batchFailures.length > 0 ? <details className="review-batch-failures" open>
            <summary>{batchFailures.length} 项未通过，失败项已保留</summary>
            <ul>{batchFailures.map((failure) => <li key={failure.requestId}>{failure.title}：{failure.notification}</li>)}</ul>
          </details> : null}
          <ConfirmDialog
            open={batchConfirmOpen && batchScopeKey === currentActionScopeKey}
            title="确认批量通过"
            description={
              <p>
                将通过选中的 {batchTargets.length} 项当前检视，失败项会保留在列表。合入阶段的请求不在批量范围内。
                {projectIds && projectIds.length > 1 ? <>涉及项目为 {[...new Set(batchTargets.map(request => projectPath(request.projectId ?? "", projectLabel(request))))].join("、")}。</> : null}
              </p>
            }
            confirmLabel={`通过 ${batchTargets.length} 项`}
            pending={batchProgress !== null}
            pendingLabel={batchProgress ? `通过中 ${batchProgress.done}/${batchProgress.total}…` : "通过中…"}
            onCancel={() => {
              if (batchProgress) return;
              setBatchConfirmOpen(false);
            }}
            onConfirm={() => void runBatchAdvance()}
          />
        </>}
        selectAll={batchableRequests.length ? <Checkbox aria-label="全选可批量通过的变更"
          disabled={actionPending || batchProgress !== null} checked={selectedBatchRequests.length === batchableRequests.length}
          indeterminate={selectedBatchRequests.length > 0 && selectedBatchRequests.length < batchableRequests.length} onChange={toggleBatchAll} /> : null}
        renderRowSelection={batchableRequests.length ? renderRowSelection : undefined}
        renderLegacyDetail={(row) => row.id === selected?.id && row.projectId === (selected.projectId ?? "") ? <>
        {selected ? (
          <>
            <div className="ai-summary-card review-detail-hero">
              <div className="review-detail-hero__header">
                <h3>{selected.title}</h3>
                <StatusBadge status={selected.status} />
                <p className="review-detail-hero__meta">
                  提交人 {selected.submitter}
                  {isActiveSubmissionRound(selected.status) ? <><span aria-hidden="true"> · </span>指定处理人 {resolveRetainedUserName(userNames, selected.assignedTo)}</> : null}
                  <span aria-hidden="true"> · </span>
                  提交时间 <time dateTime={selectedCreatedAt} title={formatAbsolute(selectedCreatedAt)}>{formatRelativeOrAbsolute(selectedCreatedAt)}</time>
                </p>
              </div>
              {historicalMetadataNotice}
              <ReviewDetailSummary
                request={selected}
                moduleName={selected.module}
                moduleDescription={selectedModuleDescription}
                parameterDescription={selectedParameterDescription}
                parameterDocumentation={selectedReviewParameter?.explanation}
              />
              {canExpandSubmission ? (
                <Button
                  {...actionStyle("outline")}
                  htmlType="button"
                  className="review-detail-hero__detail-action"
                  onClick={() => openSubmissionDetail(selected)}
                >
                  <FileText size={16} />
                  {otherRoundItems.length > 0 ? `查看本轮其他 ${otherRoundItems.length} 项` : "展开完整对比"}
                </Button>
              ) : null}
            </div>
            <section className="review-legacy-section review-inbox__comparison" aria-label="本条变更">
              <h3>前后对比</h3>
              {otherRoundItems.length > 0 ? <p>本轮共 {selectedDetailRound!.items.length} 项，本次仅审阅这一项。</p> : null}
              {selectedDetailItem ? <SubmissionHistoryDiffCard item={selectedDetailItem}
                compactIdentity={selectedDetailItem.name === selected.title}
                incompleteMetadata={!selectedRound} /> : null}
            </section>
            {selected.impact.length > 0 ? <section className="review-legacy-section" aria-label="影响范围">
              <ReviewImpactList items={selected.impact} />
            </section> : null}
            {selected.rejectReason ? (
              <div className="rejection-reason-card">
                <SectionLabel icon={<CircleOff size={16} />} label="打回原因" />
                <p>{selected.rejectReason}</p>
              </div>
            ) : null}
            {mergeUrl ? (
              <div className="merge-link-card">
                <SectionLabel icon={<Link2 size={16} />} label="合入链接" />
                <p>
                  <a href={mergeUrl} target="_blank" rel="noopener noreferrer">
                    {mergeUrl}
                  </a>
                </p>
              </div>
            ) : null}
            <details className="review-workflow-records">
              <summary>处理记录</summary>
              <VerticalTimeline items={selectedWorkflowItems} />
            </details>
            {reviewMode === "pending" && canActOnSelectedReview ? (
              <div className="action-panel review-detail-actions">
                <p className="review-action-description">{selected.status === "软件User合入" ? "确认后将本条修改记为已合入，并保存填写的合入链接。" : "通过本条当前检视，后续仍按项目审批流程处理。"}{otherRoundItems.length > 0 ? "本轮其他变更需分别审阅。" : ""}</p>
                {selected.status === "软件User合入" ? (
                  <div className="review-merge-link">
                    <label htmlFor="review-merge-link">合入链接</label>
                    <Input
                      id="review-merge-link"
                      data-slot="input"
                      type="url"
                      inputMode="url"
                      autoComplete="off"
                      placeholder="https://"
                      value={mergeLink}
                      disabled={actionPending}
                      onChange={(event) => setMergeDraft({ scope: reviewScope, requestId: selected.id, value: event.target.value })}
                      status={invalidMergeLink ? "error" : undefined}
                      aria-invalid={invalidMergeLink}
                      aria-describedby="review-merge-link-hint"
                    />
                    <span id="review-merge-link-hint" className="review-merge-link__hint" role={invalidMergeLink ? "status" : undefined}>
                      {invalidMergeLink ? "请输入以 http 或 https 开头的合入链接" : "填写本次修改的 http 或 https 合入链接"}
                    </span>
                  </div>
                ) : null}
                <Button
                  {...actionStyle("primary")}
                  htmlType="button"
                  disabled={actionPending || (selected.status === "软件User合入" && !isValidMergeLink(mergeLink))}
                  onClick={() => openDecision("advance")}
                >
                  <CheckCircle2 size={17} />
                  {selected.status === "软件User合入" ? "确认合入" : "通过检视"}
                </Button>
                {canRejectSelectedReview ? (
                  <Button {...actionStyle("destructive")} htmlType="button" disabled={actionPending} onClick={() => openDecision("reject")}>
                    <CircleOff size={17} />
                    打回修改
                  </Button>
                ) : null}
              </div>
            ) : null}
            <ReviewProvenance key={selected.id} entries={[
              { label: "请求 ID", value: selected.id },
              { label: "参数 ID", value: selected.editSubjectKind !== "node-enablement" ? selected.parameterId : undefined },
              { label: "逻辑节点 ID", value: selected.logicalNodeId },
              { label: "项目 ID", value: selected.projectId },
              { label: "提交轮次 ID", value: selected.submissionRoundId },
              { label: "当前处理人 ID", value: selected.assignedTo },
              { label: "基线版本", value: selected.baseVersion },
              { label: "提交时间", value: selectedCreatedAt }
            ]} />
          </>
        ) : (
          <EmptyState text={reviewMode === "history" ? "当前没有历史审阅。" : "当前没有待审阅请求。"} />
        )}
        </> : null} />
      {actionTarget && actionScopeKey === currentActionScopeKey ? (
        <RejectReviewDialog
          key={actionTarget.id}
          open={rejectOpen}
          targetTitle={actionTarget.title}
          pending={actionPending}
          error={actionError}
          onCancel={() => setRejectOpen(false)}
          onSubmit={rejectSelected}
        />
      ) : null}
      <ConfirmDialog
        open={advanceConfirmOpen && actionTarget !== null && actionScopeKey === currentActionScopeKey}
        title={actionTarget?.status === "软件User合入" ? "确认合入" : "确认通过检视"}
        description={<><p>仅处理“{actionTarget?.title}”这一条变更（{actionTarget ? formatWorkflowDisplayText(actionTarget.status) : ""}）。</p>
            {actionTarget && !shouldSummarizeReviewChange(actionTarget) ? <p><code>{actionTarget.currentValue}</code> → <code>{actionTarget.targetValue}</code></p> : null}
            <p>{actionTarget?.status === "软件User合入" ? `将记为已合入，合入链接：${actionMergeLink}` : "通过当前检视后，请求交给下一阶段处理。"}</p></>}
        confirmLabel={actionTarget?.status === "软件User合入" ? "确认合入" : "确认通过"}
        pending={actionPending} pendingLabel="处理中…" error={actionError}
        onCancel={() => setAdvanceConfirmOpen(false)} onConfirm={() => void advanceSelected()}
      />
      {detailOpenScope === reviewScope && selectedDetailRound ? (
        <ModalDialog
          open
          onDismiss={() => setDetailOpenScope(null)}
          className={[
            "submission-dialog",
            selectedDetailRound.items.some(isComplexSubmissionHistoryItem) ? "submission-dialog--wide" : "",
            "submission-detail-dialog"
          ]
            .filter(Boolean)
            .join(" ")}
        >
          {({ titleId }) => (
            <>
              <div className="submission-dialog-head">
                <div>
                  <span className="eyebrow">{selectedDetailRound.projectName}</span>
                  <h2 id={titleId}>{otherRoundItems.length > 0 ? "本轮变更" : "完整对比"}</h2>
                  <p>{selectedDetailRound.items.length} 项变更 · 提交人 {selectedDetailRound.submitter} · 提交时间 {formatRelativeOrAbsolute(selectedDetailRound.createdAt)}</p>
                  {historicalMetadataNotice}
                  {selectedRound && selectedDetailRound.summary !== selected?.title && shouldShowSubmissionRoundSummary(selectedDetailRound) ? <p>{selectedDetailRound.summary}</p> : null}
                </div>
              </div>
              <div className="submission-diff-list">
                {selectedDetailRound.items.map((item) => <SubmissionHistoryDiffCard item={item} incompleteMetadata={!selectedRound} key={item.requestId} />)}
              </div>
              <div className="dialog-actions">
                <Button {...actionStyle("outline")} htmlType="button" onClick={() => setDetailOpenScope(null)}>关闭</Button>
              </div>
            </>
          )}
        </ModalDialog>
      ) : null}
    </WorkbenchLayout></DesignProvider>
  );
}

function RejectReviewDialog({
  open,
  targetTitle,
  pending,
  error,
  onCancel,
  onSubmit
}: {
  open: boolean;
  targetTitle: string;
  pending: boolean;
  error: string;
  onCancel: () => void;
  onSubmit: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const trimmedReason = reason.trim();
  const submitRejection = () => {
    if (trimmedReason) {
      void onSubmit(trimmedReason);
    }
  };

  return (
    <ConfirmDialog open={open} title="打回修改" className="rejection-dialog"
      description={<p>将“{targetTitle}”退回提交人，本次变更不会继续应用。</p>}
      confirmLabel="提交打回" tone="danger" pending={pending} pendingLabel="提交中…"
      confirmDisabled={!trimmedReason} error={error} onConfirm={submitRejection} onCancel={onCancel}
      extra={<div className="review-rejection-field">
        <label htmlFor="reject-reason">打回原因</label>
        <Input.TextArea data-slot="textarea"
          id="reject-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          rows={5}
          required
          disabled={pending}
          placeholder="说明需要补充的依据或调整方向"
        />
      </div>}
    />
  );
}
