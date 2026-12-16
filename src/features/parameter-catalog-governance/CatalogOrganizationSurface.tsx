import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";

import {
  catalogActorForRole,
  catalogActionsForSession,
  type CatalogActorKind,
  type CatalogAuthorizedAction,
  type CatalogDomainState
} from "@/application/parameter-catalog";
import { buildCatalogHref, parseCatalogUrlAnchor, readLegacyCatalogBookmark } from "@/application/parameter-catalog/urlAnchor";
import { mayRegisterInOrganization } from "@/application/parameter-catalog/authority";
import type { ParameterCatalogGovernanceRepository } from "@/application/ports/ParameterCatalogGovernanceRepository";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import type { ParameterModuleRegistryRepository } from "@/application/ports/ParameterModuleRegistryRepository";
import { CatalogPage } from "@/features/parameter-catalog";
import { onDefinitionImportHandoff, takeDefinitionImportHandoff } from "@/features/agent/definitionImportHandoff";

import { CatalogHistoryBody } from "../parameter-catalog/CatalogPage";
import { DefinitionEditorBody } from "./DefinitionEditorBody";
import { useBackgroundDefinitionPublications } from "./useBackgroundDefinitionPublications";
import { DefinitionLifecycleDialog, type DefinitionLifecycleIntent } from "./DefinitionLifecycleDialog";

import { createGovernanceIdempotencyKey } from "./governanceState";
import { PublicationDialog } from "./PublicationDialog";
import { DefinitionImportDialog } from "./DefinitionImportDialog";
import { DriverDirectoryExport } from "./DriverDirectoryExport";
import { withOrganizationScope } from "@/infrastructure/http/organizationScope";
import { ClaimedOwnerPublicationDialog } from "./ClaimedOwnerPublicationDialog";
import { BatchRegistrationTable, type BatchRegistrationEntry } from "./BatchRegistrationTable";
import { onBatchRegistrationHandoff, takeBatchRegistrationHandoff } from "./batchRegistrationHandoff";
import {
  publicationSurfaceAllowsAuthoring,
  publicationSurfaceAllowsPublishing,
  publicationSurfaceCopy,
  publicationSurfaceAdvisory,
  type PublicationSurfaceItem
} from "./publicationSurface";
import { catalogPendingWorkLabel } from "../parameter-catalog/copy";
import { RegistrationDialog, type RegistrationModuleOption } from "./RegistrationDialog";
import { ModalDialog } from "@/components/common/ModalDialog";
import { SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { useCatalogNavigator } from "../parameter-catalog/useCatalogNavigator";
import { modulePathSegments } from "@/components/admin/moduleManagementTreeUtils";
import { toAttributionFlatNodes } from "@/components/parameter-topology/moduleAttributionTreeUtils";

import { ReviewQueue } from "./ReviewQueue";
import type { CatalogDefinitionResponse, CatalogDefinitionErasureListResponse } from "@/infrastructure/http/parameterCatalogDtos";
import type { SpecRelatedKnowledgeSource } from "@/components/parameter-topology/ParameterSpecDetail";
import type { AuthContextDto } from "@/infrastructure/http/authClient";
import type { WiseEffRuntimeMode } from "@/infrastructure/http/runtimeMode";

export type CatalogOrganizationSurfaceProps = {
  catalog: ParameterCatalogRepository;
  runtimeMode?: WiseEffRuntimeMode;
  governance: ParameterCatalogGovernanceRepository;
  actor?: CatalogActorKind;
  roleId?: string;
  sessionPermissions?: readonly string[] | null;
  sessionRoles?: readonly AuthContextDto["roles"][number][] | null;
  search: string;
  onAnchorChange: (href: string, mode: "push" | "replace") => void;
  organizationId?: string;
  currentPersonId: string;
  relatedKnowledge?: SpecRelatedKnowledgeSource;
  projects?: readonly { id: string; name: string }[];
  moduleRegistry?: Pick<ParameterModuleRegistryRepository, "getRegistry">;
  taskContent?: ReactNode;
};

// Handoffs can arrive before navigation finishes. Subscribe before draining the owner-specific buffer.
function subscribeToHandoff<T>(
  subscribe: (listener: () => void) => () => void,
  take: () => T | undefined,
  receive: (value: T) => void,
) {
  const drain = () => {
    const value = take();
    if (value !== undefined) receive(value);
  };
  const unsubscribe = subscribe(drain);
  drain();
  return unsubscribe;
}

export function CatalogOrganizationSurface(props: CatalogOrganizationSurfaceProps) {
  return <CatalogOrganizationSession key={JSON.stringify([props.currentPersonId, props.organizationId])} {...props} />;
}

function CatalogOrganizationSession({
  catalog,
  runtimeMode,
  governance,
  actor: actorProp,
  roleId,
  sessionPermissions,
  sessionRoles,
  search,
  onAnchorChange,
  organizationId,
  currentPersonId,
  relatedKnowledge,
  projects,
  moduleRegistry,
  taskContent
}: CatalogOrganizationSurfaceProps) {
  const actor = actorProp ?? catalogActorForRole(roleId ?? "");
  const definitionDeletionAllowed = Boolean(sessionRoles?.some((role) => role.roleId === "platform-admin" && role.projectId === null));
  const cleanupKey = JSON.stringify([currentPersonId, organizationId]);
  const [cleanupState, setCleanupState] = useState<{ key: string; entries: CatalogDefinitionErasureListResponse["items"]; error: string }>({ key: "", entries: [], error: "" });
  const [cleanupRetry, setCleanupRetry] = useState<{ key: string; definitionId: string; error: string }>({ key: "", definitionId: "", error: "" });
  const [cleanupEpoch, setCleanupEpoch] = useState(0);
  const cleanupGeneration = useRef(0);
  const pendingCleanup = definitionDeletionAllowed && cleanupState.key === cleanupKey ? cleanupState.entries : [];
  const cleanupError = definitionDeletionAllowed && cleanupState.key === cleanupKey ? cleanupState.error : "";
  const [previousCleanup, setPreviousCleanup] = useState({ catalog, definitionDeletionAllowed, cleanupEpoch });
  if (previousCleanup.catalog !== catalog || previousCleanup.definitionDeletionAllowed !== definitionDeletionAllowed
    || previousCleanup.cleanupEpoch !== cleanupEpoch) {
    if (previousCleanup.catalog !== catalog || !definitionDeletionAllowed) {
      setCleanupState({ key: "", entries: [], error: "" });
    }
    setPreviousCleanup({ catalog, definitionDeletionAllowed, cleanupEpoch });
    setCleanupRetry({ key: cleanupKey, definitionId: "", error: "" });
  }
  useEffect(() => {
    const generation = ++cleanupGeneration.current;
    if (definitionDeletionAllowed && catalog.listDefinitionErasures) {
      void catalog.listDefinitionErasures().then(({ items }) => {
        if (generation === cleanupGeneration.current) setCleanupState({ key: cleanupKey, entries: items, error: "" });
      }).catch(() => {
        if (generation === cleanupGeneration.current) setCleanupState({ key: cleanupKey, entries: [], error: "无法读取待完成存储清理。" });
      });
    }
    return () => { cleanupGeneration.current += 1; };
  }, [catalog, cleanupKey, definitionDeletionAllowed, cleanupEpoch]);
  const reviewActor = sessionRoles === undefined ? actor
    : sessionRoles?.some((role) => role.roleId === "platform-admin" && role.projectId === null) ? "platform-admin"
      : sessionRoles?.some((role) => role.roleId === "admin" && role.projectId === null) ? "org-admin" : "user";
  const reviewQueueAllowed = catalogActionsForSession({ actor: reviewActor, permissions: sessionPermissions }).includes("resolve-review-item");
  const registrationAllowed = mayRegisterInOrganization(actor, sessionPermissions, undefined, reviewActor);
  const [batchEntry, setBatchEntry] = useState<BatchRegistrationEntry | null>(null);
  const [batchEpoch, setBatchEpoch] = useState(0);
  useEffect(() => {
    if (!registrationAllowed || !organizationId) return;
    return subscribeToHandoff(onBatchRegistrationHandoff,
      () => takeBatchRegistrationHandoff(organizationId, currentPersonId),
      (entry) => { setBatchEntry(entry); setBatchEpoch((value) => value + 1); });
  }, [registrationAllowed, organizationId, currentPersonId]);
  const anchor = parseCatalogUrlAnchor(search);
  const reviewQueueRequested = new URLSearchParams(search).get("review") === "open";
  const [domainState, setDomainState] = useState<CatalogDomainState | null>(null);
  const [action, setAction] = useState<CatalogAuthorizedAction | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [claimedOwnersOpen, setClaimedOwnersOpen] = useState(false);
  const [importDocument, setImportDocument] = useState<string | undefined>();
  const [actionRegistrationId, setActionRegistrationId] = useState<string | null>(null);
  const [surfaceEpoch, setSurfaceEpoch] = useState(0);
  const [deletionOpen, setDeletionOpen] = useState(false);
  const [pendingWorkOpen, setPendingWorkOpen] = useState(Boolean(anchor.reviewItemId) || reviewQueueRequested);
  const [reviewEditorActive, setReviewEditorActive] = useState(false);
  const [reviewCount, setReviewCount] = useState<number | null | undefined>(undefined);
  const reviewLeaveGuard = useRef<(() => boolean) | null>(null);
  const reviewTitle = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (pendingWorkOpen) reviewTitle.current?.focus(); }, [pendingWorkOpen, reviewEditorActive]);
  const setReviewLeaveGuard = useCallback((guard: (() => boolean) | null) => { reviewLeaveGuard.current = guard; }, []);
  const [publicationSurface, setPublicationSurface] = useState<PublicationSurfaceItem | null>(null);
  const [publicationSurfaceLoad, setPublicationSurfaceLoad] = useState<"loading" | "ready" | "error">("loading");
  const definitionCreationRequested = anchor.createDefinition === true;
  const openCreation = Boolean(definitionCreationRequested && publicationSurface?.authoringAllowed && domainState);
  const [previousCreation, setPreviousCreation] = useState(false);
  if (previousCreation !== openCreation) {
    setPreviousCreation(openCreation);
    if (openCreation) setAction("preview-publication");
  }
  const [lifecycle, setLifecycle] = useState<{
    intent: DefinitionLifecycleIntent;
    mode: "single" | "batch";
    definitions: CatalogDefinitionResponse["item"][];
    ownerState: CatalogDomainState;
  } | null>(null);
  const catalogReleaseId = domainState?.catalogReleaseId ?? anchor.catalogReleaseId ?? "";
  const canImportDefinitions = Boolean(actor !== "agent" && sessionPermissions?.includes("catalog:author")
    && publicationSurfaceAllowsAuthoring(publicationSurface) && domainState && organizationId && catalogReleaseId);
  const canPublishDefinitionLifecycle = actor !== "agent" && publicationSurfaceAllowsAuthoring(publicationSurface)
    && publicationSurface?.reviewHighRiskAllowed === true && sessionPermissions?.includes("catalog:author") === true
    && sessionPermissions.includes("catalog:review-high-risk");
  useEffect(() => {
    if (importOpen || !canImportDefinitions || !organizationId) return;
    return subscribeToHandoff(onDefinitionImportHandoff,
      () => takeDefinitionImportHandoff(organizationId, currentPersonId),
      (document) => { setImportDocument(document); setImportOpen(true); });
  }, [importOpen, canImportDefinitions, organizationId, currentPersonId]);
  const [previousRelease, setPreviousRelease] = useState(catalogReleaseId);
  if (previousRelease !== catalogReleaseId) {
    setPreviousRelease(catalogReleaseId);
    setReviewCount(undefined);
  }
  const [previousReview, setPreviousReview] = useState({ id: anchor.reviewItemId, reviewQueueRequested });
  if (previousReview.id !== anchor.reviewItemId || previousReview.reviewQueueRequested !== reviewQueueRequested) {
    setPreviousReview({ id: anchor.reviewItemId, reviewQueueRequested });
    if (anchor.reviewItemId || reviewQueueRequested) setPendingWorkOpen(true);
  }
  const subjectId = anchor.subjectId ?? "";
  const navigator = useCatalogNavigator({
    repository: catalog, moduleRegistry, organizationId, releaseId: anchor.catalogReleaseId, refreshEpoch: surfaceEpoch,
    enabled: Boolean(anchor.definitionId || anchor.subjectId || !readLegacyCatalogBookmark(search))
  });
  const subjectLoad = navigator.pending ? "loading" : navigator.error !== undefined ? "error" : "ready";
  const catalogSubjects = subjectLoad === "ready" ? navigator.data?.subjects?.items ?? [] : [];
  const modules = subjectLoad === "ready" ? navigator.data?.modules : undefined;
  const targetModules = useMemo<RegistrationModuleOption[]>(() => {
    if (!modules) return [];
    const nodes = toAttributionFlatNodes(modules);
    return modules.filter(module => module.kind === "business" || (module.kind === "unclassified" && module.parentId === null))
      .map(module => ({
        id: module.id, displayName: modulePathSegments(module, nodes).join(" / "), kind: module.kind,
        impactSummary: `该模块已有 ${module.definitionCount ?? 0} 条定义。`
      }));
  }, [modules]);

  const handleAction = useCallback(
    (next: CatalogAuthorizedAction, context?: { subjectId?: string | null; registrationId?: string | null }) => {
      if (
        next === "register-subject" ||
        next === "update-placement" ||
        next === "preview-publication" ||
        next === "publish-publication"
      ) {
        setAction(next);
        setActionRegistrationId(context?.registrationId ?? null);
      }
    },
    []
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const surface = await catalog.getPublicationSurface();
        if (cancelled) return;
        setPublicationSurface(surface.item);
        setPublicationSurfaceLoad("ready");
      } catch {
        if (!cancelled) {
          setPublicationSurface(null);
          setPublicationSurfaceLoad("error");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [catalog, surfaceEpoch]);

  const handleSelectReviewItem = useCallback(
    (id: string | null) => {
      onAnchorChange(
        buildCatalogHref({
          ...anchor,
          reviewItemId: id
        }),
        "push"
      );
    },
    [anchor, onAnchorChange]
  );

  const surfaceStatus = publicationSurface ? publicationSurfaceAdvisory(publicationSurface) : null;
  const selectCatalogRelease = useCallback((releaseId: string) => {
    onAnchorChange(buildCatalogHref({ ...parseCatalogUrlAnchor(search),
      catalogReleaseId: releaseId, cursor: null, cursorTrail: null }), "replace");
    setSurfaceEpoch((value) => value + 1);
  }, [search, onAnchorChange]);
  const routeGeneration = useRef(0);
  useLayoutEffect(() => () => { routeGeneration.current += 1; }, [catalog, search, currentPersonId, organizationId]);
  const refreshCurrentCatalog = useCallback(async (requireSameRoute = false) => {
    const generation = routeGeneration.current;
    const latest = await catalog.getCatalog();
    if (!latest.item) throw new Error("Catalog is not published");
    if (generation === routeGeneration.current) selectCatalogRelease(latest.item.catalogReleaseId);
    else if (requireSameRoute) throw new Error("目录页面已切换");
    return latest.item.catalogReleaseId;
  }, [catalog, selectCatalogRelease]);
  const canFollowPublication = !anchor.definitionId && !anchor.reviewItemId && !definitionCreationRequested &&
    (Boolean(anchor.subjectId) || !readLegacyCatalogBookmark(search)) && !action && !pendingWorkOpen &&
    !lifecycle && !deletionOpen && !importOpen && !claimedOwnersOpen && !batchEntry;
  const mayReadPublication = actor !== "agent" && Boolean(sessionPermissions?.some(permission =>
    ["catalog:author", "catalog:publish", "catalog:review-high-risk"].includes(permission)));
  const recoverablePublications = useBackgroundDefinitionPublications({
    catalog, userId: mayReadPublication ? currentPersonId : "", organizationId: organizationId ?? "",
    definitionId: anchor.definitionId, releaseId: anchor.catalogReleaseId, canFollow: canFollowPublication,
    selectRelease: selectCatalogRelease,
  });
  const showRecovery = canFollowPublication && recoverablePublications.length > 0;
  const dismissReview = () => {
    if (reviewEditorActive) {
      if (reviewLeaveGuard.current?.() !== false) handleSelectReviewItem(null);
      return;
    }
    setPendingWorkOpen(false);
    setReviewCount(undefined);
    onAnchorChange(buildCatalogHref({ ...anchor, reviewItemId: null }), "replace");
  };
  const adoptionNotice = publicationSurface?.blockers.includes("catalog-not-adopted");
  const operatorAudience = sessionRoles === undefined
    ? actor === "platform-admin" || roleId === "operator"
    : sessionRoles?.some((role) => role.projectId === null && ["platform-admin", "operator"].includes(role.roleId));
  const retryCleanup = async (definitionId: string) => {
    if (!definitionDeletionAllowed || !catalog.retryDefinitionCleanup || (cleanupRetry.key === cleanupKey && cleanupRetry.definitionId)) return;
    const generation = cleanupGeneration.current;
    setCleanupRetry({ key: cleanupKey, definitionId, error: "" });
    try {
      await catalog.retryDefinitionCleanup(definitionId);
      if (generation !== cleanupGeneration.current) return;
      setCleanupRetry({ key: cleanupKey, definitionId: "", error: "" });
      setCleanupEpoch(value => value + 1);
    } catch (reason) {
      if (generation === cleanupGeneration.current) setCleanupRetry({ key: cleanupKey, definitionId: "",
        error: `存储清理未完成，请重试。${reason instanceof Error ? reason.message : ""}` });
    }
  };

  return (
    <DesignProvider><div className="parameter-catalog-organization">
      <CatalogPage
        refreshEpoch={surfaceEpoch}
        navigatorRead={navigator}
        reviewCountOverride={reviewCount}
        taskContent={taskContent}
        notice={showRecovery || publicationSurfaceLoad === "error" || surfaceStatus || pendingCleanup.length > 0 || cleanupError ? <>
          {showRecovery ? <section className="parameter-catalog__banner" data-tone="warning" aria-label="待核对的内容修订">
            <p>{recoverablePublications.length} 笔内容修订的发布结果需要核对。打开修订可查看已保留的输入。</p>
            {recoverablePublications.map(record => <Button key={record.job.id} {...actionStyle("outline")} htmlType="button"
              onClick={() => onAnchorChange(buildCatalogHref({ ...anchor, definitionId: record.definitionId,
                subjectId: record.original.subject.id, catalogReleaseId: record.catalogReleaseId, cursor: null, cursorTrail: null }), "push")}>
              核对 {catalogSubjects.find(item => item.id === record.original.subject.id)?.canonicalName ?? record.original.subject.id} / {record.original.propertyKey}
            </Button>)}
          </section> : null}
          {definitionDeletionAllowed && (pendingCleanup.length > 0 || cleanupError) ? (
            <section className="parameter-catalog__banner" data-tone="warning" aria-label="待完成存储清理">
              <p>待完成存储清理（{pendingCleanup.length}）</p>
              {pendingCleanup.map(entry => <div key={entry.definitionId}>
                <span>{entry.definitionId} · {new Date(entry.deletedAt).toLocaleString("zh-CN")} · {entry.pendingObjectCount} 个对象</span>
                <Button {...actionStyle("outline")} htmlType="button" aria-label={`继续清理 ${entry.definitionId}`}
                  disabled={cleanupRetry.key === cleanupKey && Boolean(cleanupRetry.definitionId)}
                  onClick={() => void retryCleanup(entry.definitionId)}>
                  {cleanupRetry.key === cleanupKey && cleanupRetry.definitionId === entry.definitionId ? "正在清理…" : "继续清理"}
                </Button>
              </div>)}
              {cleanupError ? <><p role="alert">{cleanupError}</p><Button {...actionStyle("outline")} htmlType="button"
                onClick={() => setCleanupEpoch(value => value + 1)}>重试读取</Button></> : null}
              {cleanupRetry.key === cleanupKey && cleanupRetry.error ? <p role="alert">{cleanupRetry.error}</p> : null}
            </section>
          ) : null}
          {publicationSurfaceLoad === "error" ? (
            <section className="parameter-catalog__banner" data-tone="danger" aria-label={publicationSurfaceCopy.title}>
              <p>{publicationSurfaceCopy.fetchFailed}</p>
              <p>{publicationSurfaceCopy.nextStep}：刷新页面后重试。不要把超时当成已生效。</p>
            </section>
          ) : surfaceStatus ? (
            <section
              className="parameter-catalog__banner"
              data-tone={surfaceStatus.tone}
              aria-label={publicationSurfaceCopy.title}
            >
              <p>{surfaceStatus.message}</p>
              {adoptionNotice ? (
                <details>
                  <summary>{publicationSurfaceCopy.adoptionDetails}</summary>
                  <p>{surfaceStatus.next}</p>
                  {operatorAudience ? <>
                    <p>{publicationSurfaceCopy.adoptionOperator}</p>
                    <p>{publicationSurfaceCopy.adoptionHandbook}</p>
                  </> : null}
                </details>
              ) : <p>{publicationSurfaceCopy.nextStep}：{surfaceStatus.next}</p>}
            </section>
          ) : null}
        </> : undefined}
        repository={catalog}
        moduleRegistry={moduleRegistry}
        actor={actor}
        sessionPermissions={sessionPermissions}
        search={search}
        onAnchorChange={onAnchorChange}
        onDomainStateChange={setDomainState}
        onAction={handleAction}
        onImportDefinitions={canImportDefinitions ? () => { setImportDocument(undefined); setImportOpen(true); } : undefined}
        driverDirectoryExport={runtimeMode === "api" && subjectLoad === "ready" && navigator.data?.document.item && catalog.exportRevisionDocument
          ? <DriverDirectoryExport key={JSON.stringify([organizationId, currentPersonId, navigator.data.document.item.digest, anchor.moduleNodeId, surfaceEpoch])}
              subjects={catalogSubjects} modules={modules ?? []} moduleId={anchor.moduleNodeId}
              catalogReleaseId={navigator.data.document.item.catalogReleaseId} catalogReleaseDigest={navigator.data.document.item.digest}
              latestCatalogHref={withOrganizationScope(buildCatalogHref({ ...anchor, catalogReleaseId: null, cursor: null, cursorTrail: null }), organizationId)}
              exportDocument={catalog.exportRevisionDocument} />
          : undefined}
        onPublishClaimedOwners={actor !== "agent" && organizationId && catalogReleaseId && sessionPermissions?.some(permission =>
          ["catalog:author", "catalog:publish", "catalog:review-high-risk"].includes(permission))
          ? () => setClaimedOwnersOpen(true) : undefined}
        onOpenUnregisteredSubjects={registrationAllowed && organizationId && catalogReleaseId ? () => { setBatchEntry({}); setBatchEpoch((value) => value + 1); } : undefined}
        onOpenPendingWork={reviewQueueAllowed ? () => setPendingWorkOpen(true) : undefined}
        onEditorClosed={(changed) => { if (changed) setSurfaceEpoch(value => value + 1); }}
        onDefinitionDeletionOpenChange={setDeletionOpen}
        onDefinitionDeleted={() => setCleanupEpoch(value => value + 1)}
        organizationId={organizationId}
        listReviewItems={
          organizationId && reviewQueueAllowed ? (orgId, query) => governance.listReviewItems(orgId, query) : undefined
        }
        definitionPublishingAllowed={canPublishDefinitionLifecycle}
        definitionAuthoringAllowed={publicationSurfaceAllowsAuthoring(publicationSurface)}
        definitionDeletionAllowed={definitionDeletionAllowed}
        definitionAuthoringDisabledReason={publicationSurfaceLoad === "error"
          ? publicationSurfaceCopy.fetchFailed
          : publicationSurfaceLoad === "loading"
            ? "正在确认目录编写状态，请稍候。"
            : surfaceStatus?.message}
        onDefinitionCommand={(command, definition, ownerState) => {
          // Identity correction now lives inside the definition's own 编辑 dialog
          // (renderDefinitionEditor below); the row only offers that one action.
          if (command === "correct-identity") return;
          setLifecycle({ intent: command, mode: "single", definitions: [definition], ownerState });
        }}
        onBatchDefinitionCommand={canPublishDefinitionLifecycle
          ? (intent, definitions, ownerState) => {
            const definition = definitions[0];
            if (definition) setLifecycle({ intent, mode: "batch", definitions, ownerState });
          } : undefined}
        renderDefinitionEditor={
          domainState
            ? (definition, history) => (
          <>
          {subjectLoad === "loading" ? <SectionSkeleton label="正在读取主体列表" /> : null}
          {subjectLoad === "error" ? (
            <SectionError
              message="无法读取主体列表，请重试。"
              onRetry={() => void navigator.reload()}
            />
          ) : null}
          <DefinitionEditorBody
            key={JSON.stringify([organizationId, currentPersonId, definition.id])}
            currentPersonId={currentPersonId}
            recoveryAllowed={mayReadPublication}
            actor={actor}
            organizationId={organizationId}
            sessionPermissions={sessionPermissions}
            domainState={history.domainState}
            catalog={catalog}
            catalogReleaseId={history.loadedReleaseId ?? ""}
            onSelectRelease={selectCatalogRelease}
            definition={definition}
            relatedKnowledge={relatedKnowledge}
            subjects={catalogSubjects}
            projects={projects}
            onEditorStateChange={history.onEditorStateChange}
            createIdempotencyKey={createGovernanceIdempotencyKey}
            // Refresh the release anchor after activation, keeping the result
            // panel mounted while subsequent reads use the applied revision.
            onCompleted={history.onChanged}
            onRefreshEvidence={async () => { history.onChanged?.(); await refreshCurrentCatalog(true); }}
            authoringAllowed={publicationSurfaceAllowsAuthoring(publicationSurface)}
            publishingAllowed={publicationSurfaceAllowsPublishing(publicationSurface)}
            reviewHighRiskAllowed={publicationSurface?.reviewHighRiskAllowed}
            onHistoryOpenChange={history.onHistoryOpenChange}
            onClose={history.onClose}
            onRetireDefinition={canPublishDefinitionLifecycle ? () => {
              history.onClose?.();
              setLifecycle({ intent: "retire-definition", mode: "single", definitions: [definition], ownerState: history.domainState });
            } : undefined}
            history={
              <CatalogHistoryBody
                timeline={history.timeline}
                revisions={history.revisions}
                currentRevision={definition.currentRevision}
                hasMore={history.historyHasMore}
                pending={history.historyPending}
                error={history.historyError}
                onLoadMore={history.onLoadMoreHistory}
              />
            }
          />
          </>
              )
            : undefined
        }
      />
      {batchEntry && organizationId && catalogReleaseId ? <BatchRegistrationTable key={batchEpoch} repository={governance}
        organizationId={organizationId} catalogReleaseId={catalogReleaseId} initial={batchEntry}
        onCompleted={() => setSurfaceEpoch((value) => value + 1)} onRefreshEvidence={refreshCurrentCatalog}
        onClose={() => setBatchEntry(null)} /> : null}
      {reviewQueueAllowed && domainState && catalogReleaseId && organizationId ? (
        <ModalDialog
          open={pendingWorkOpen}
          onDismiss={dismissReview}
          className="confirm-dialog governance-confirm-dialog parameter-catalog__pending-dialog review-workbench-dialog"
          describedBy
        >
          {({ titleId, descriptionId }) => (
            <>
              <h2 ref={reviewTitle} tabIndex={-1} id={titleId}>{reviewEditorActive ? "处理审核" : catalogPendingWorkLabel}</h2>
              <div id={descriptionId} className="confirm-dialog__scroll">
                {subjectLoad === "error" ? <SectionError message={navigator.registryFailed ? "目标模块读取失败，已禁止默认选择。"
                  : "主体信息读取失败，登记前请重新读取。"} onRetry={() => void navigator.reload()} /> : null}
                <ReviewQueue
                  embedded
                  onEditorActiveChange={setReviewEditorActive}
                  onLeaveGuardChange={setReviewLeaveGuard}
                  onCountChange={setReviewCount}
                  onResolved={() => setSurfaceEpoch((value) => value + 1)}
                  actor={reviewActor}
                  domainState={domainState}
                  repository={governance}
                  organizationId={organizationId}
                  catalogReleaseId={catalogReleaseId}
                  selectedReviewItemId={anchor.reviewItemId ?? undefined}
                  moduleOptions={targetModules}
                  subjects={catalogSubjects}
                  onContinueDefinition={(context) => {
                    setPendingWorkOpen(false);
                    setReviewCount(undefined);
                    const targetSubject = catalogSubjects.find((subject) => subject.id === context.subjectId);
                    onAnchorChange(buildCatalogHref({ ...anchor,
                      reviewItemId: null, definitionId: null, subjectId: targetSubject?.id ?? null,
                      q: targetSubject && context.propertyKey !== "compatible" ? context.propertyKey ?? null : null,
                      cursor: null, catalogReleaseId
                    }), "push");
                  }}
                  onSelectReviewItem={handleSelectReviewItem}
                  onRefreshEvidence={async () => {
                    if (navigator.pending) throw new Error("正在读取审核上下文");
                    const evidence = await navigator.reload(catalogReleaseId);
                    if (!evidence) throw new Error("审核上下文或目录发布已变化");
                  }}
                />
              </div>
              {!reviewEditorActive ? <div className="dialog-actions">
                <Button {...actionStyle("outline")} htmlType="button" onClick={dismissReview}>关闭</Button>
              </div> : null}
            </>
          )}
        </ModalDialog>
      ) : null}
      {organizationId &&
      catalogReleaseId &&
      domainState &&
      subjectId &&
      (action === "register-subject" || action === "update-placement") ? (
        <RegistrationDialog
          open
          intent={action}
          actor={actor}
          domainState={domainState}
          repository={governance}
          organizationId={organizationId}
          subjectId={subjectId}
          catalogReleaseId={catalogReleaseId}
          registrationId={actionRegistrationId ?? undefined}
          moduleOptions={action === "register-subject" ? targetModules : undefined}
          createIdempotencyKey={createGovernanceIdempotencyKey}
          onCompleted={() => setSurfaceEpoch((value) => value + 1)}
          onRefreshEvidence={() => setSurfaceEpoch((value) => value + 1)}
          onOpenChange={(open) => {
            if (!open) {
              setAction(null);
              setActionRegistrationId(null);
            }
          }}
        />
      ) : null}
      {claimedOwnersOpen && organizationId && catalogReleaseId ? <ClaimedOwnerPublicationDialog
        key={`claimed-owners-${organizationId}-${currentPersonId}`} catalog={catalog} catalogReleaseId={catalogReleaseId}
        currentPersonId={currentPersonId} organizationId={organizationId} actor={actor} surface={publicationSurface}
        runtimeMode={runtimeMode} onClose={() => setClaimedOwnersOpen(false)} onRefreshEvidence={async () => { await refreshCurrentCatalog(); }} /> : null}
      {catalogReleaseId && domainState && organizationId && importOpen ? <DefinitionImportDialog key={`markdown-import-${organizationId}-${currentPersonId}`}
        open initialDocument={importDocument} runtimeMode={runtimeMode} actor={actor} sessionPermissions={sessionPermissions} domainState={domainState} catalog={catalog} governance={governance} moduleRegistry={moduleRegistry}
        catalogReleaseId={catalogReleaseId} currentPersonId={currentPersonId} organizationId={organizationId}
        publicationSurface={publicationSurface} createIdempotencyKey={createGovernanceIdempotencyKey}
        onCompleted={() => setSurfaceEpoch((value) => value + 1)} onRefreshEvidence={async () => { await refreshCurrentCatalog(); }}
        onOpenChange={setImportOpen} /> : null}
      {catalogReleaseId &&
      domainState &&
      organizationId &&
      (action === "preview-publication" || action === "publish-publication") ? (
        <PublicationDialog
          open
          initialSubjectId={subjectId}
          actor={actor}
          sessionPermissions={sessionPermissions}
          domainState={domainState}
          catalog={catalog}
          governance={governance}
          catalogReleaseId={catalogReleaseId}
          currentPersonId={currentPersonId}
          organizationId={organizationId}
          publicationSurface={publicationSurface}
          createIdempotencyKey={createGovernanceIdempotencyKey}
          onCompleted={() => setSurfaceEpoch((value) => value + 1)}
          onRefreshEvidence={async () => { await refreshCurrentCatalog(); }}
          onOpenChange={(open) => {
            if (!open) {
              setAction(null);
              if (definitionCreationRequested) onAnchorChange(buildCatalogHref({ ...anchor, createDefinition: false }), "replace");
            }
          }}
        />
      ) : null}
      {lifecycle && catalogReleaseId && domainState ? (
        <DefinitionLifecycleDialog
          open
          intent={lifecycle.intent}
          actor={actor}
          sessionPermissions={sessionPermissions}
          domainState={lifecycle.ownerState}
          catalog={catalog}
          catalogReleaseId={catalogReleaseId}
          mode={lifecycle.mode}
          definitions={lifecycle.definitions}
          runtimeMode={runtimeMode}
          createIdempotencyKey={createGovernanceIdempotencyKey}
          onRefreshEvidence={async () => { await refreshCurrentCatalog(); }}
          onOpenChange={(open) => {
            if (!open) {
              setLifecycle(null);
            }
          }}
        />
      ) : null}

    </div></DesignProvider>
  );
}
