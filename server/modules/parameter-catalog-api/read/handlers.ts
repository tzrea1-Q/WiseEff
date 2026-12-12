import type {
  CatalogPageInfo,
  CatalogSnapshot,
  CurrentCatalogSnapshot,
} from "../../catalog-kernel/interface";
import { serializeMarkdownRevision } from "../../catalog-publication/import/markdownImport";
import { exportDriverDocument } from "./exportDriverDocument";
import type { z } from "zod";
import {
  CATALOG_RELEASE_HEADER,
  catalogRevisionDocumentResponseSchema,
  parameterCatalogCanonicalRoutes,
  parameterCatalogKernelReadByRouteId,
} from "../../contracts/dtoSchemas/parameterCatalog";
import {
  CatalogPageLimit,
  CatalogSubjectId,
  DefinitionRevisionId,
  ParameterDefinitionId,
  type CatalogCursor,
  type OptionalValue,
  type SubjectLifecycle,
} from "../../parameter-catalog-contract/index";
import {
  definitionLifecycle,
  emptyReasonFor,
  mapCatalogDefinition,
  mapCatalogDocument,
  mapCatalogSubject,
  mapDefinitionRevision,
  nextCursorValue,
} from "./dto";
import {
  CatalogProjectionError,
  catalogNotReady,
  catalogReadOk,
  forbidden,
  mapInvalidPage,
  mapKernelLoadError,
  mapProjectionError,
  notFound,
  releaseDrift,
  unauthenticated,
  validationFailed,
} from "./errors";
import {
  absent,
  asDefinitionId,
  asSubjectId,
  catalogPageLimit,
  currentLibraryDefinitionIds,
  currentLibrarySubjectIds,
  defaultDefinitionLifecycles,
  defaultSubjectLifecycles,
  fingerprintIdSelection,
  headerValue,
  mergeIdSelection,
  parseCatalogListQuery,
  queryValue,
  queryArray,
  requestCarriesLegacySpecIdentity,
  searchValue,
  stripSpoofHeaders,
  subjectKinds,
} from "./query";
import type {
  CatalogDocumentFacts,
  CatalogIdSelection,
  CatalogReadPorts,
  CatalogReadRequest,
  CatalogReadResponse,
  CatalogReadRouteId,
  LoadedCatalogSnapshot,
  TrustedCatalogScope,
} from "./types";

const READ_ROUTE_IDS = new Set<string>(Object.keys(parameterCatalogKernelReadByRouteId));
const ORGANIZATION_RECOGNITION_ROUTES = new Set<CatalogReadRouteId>([
  "catalog.listSubjects", "catalog.getSubject", "catalog.listSubjectDefinitions",
  "catalog.listDefinitions", "catalog.getDefinition",
]);

const catalogReadRoutes = parameterCatalogCanonicalRoutes
  .filter((route) => route.method === "GET" && READ_ROUTE_IDS.has(route.id))
  .map((route) => {
    const segments = route.path.split("/").filter(Boolean);
    return {
      id: route.id as CatalogReadRouteId,
      path: route.path,
      segments,
      staticCount: segments.filter((segment) => !segment.startsWith(":")).length,
    };
  })
  .sort(
    (left, right) =>
      right.segments.length - left.segments.length || right.staticCount - left.staticCount,
  );

export function matchCatalogReadRoute(
  path: string,
): { readonly id: CatalogReadRouteId; readonly params: Record<string, string> } | null {
  const pathSegments = path.split("/").filter(Boolean);
  for (const route of catalogReadRoutes) {
    if (route.segments.length !== pathSegments.length) {
      continue;
    }
    const params: Record<string, string> = {};
    let matched = true;
    for (let index = 0; index < route.segments.length; index += 1) {
      const expected = route.segments[index]!;
      const actual = pathSegments[index]!;
      if (expected.startsWith(":")) {
        try {
          params[expected.slice(1)] = decodeURIComponent(actual);
        } catch {
          matched = false;
          break;
        }
      } else if (expected !== actual) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return { id: route.id, params };
    }
  }
  return null;
}

function hiddenId(selection: { kind: "all" } | { kind: "only"; ids: readonly string[] }, id: string): boolean {
  return selection.kind === "only" && !selection.ids.includes(id);
}

/**
 * Resolve the optional organization module subtree to a trusted subject
 * selection. An unknown module is a not-found rather than an empty selection,
 * because an empty selection would render as "this module has no definitions".
 */
async function resolvePlacementSelection(
  ports: CatalogReadPorts,
  scope: TrustedCatalogScope,
  query: { readonly placementModuleId?: string; readonly placementScope?: "library"; readonly view?: "library" },
  snapshot: CatalogSnapshot,
  lifecycles: readonly SubjectLifecycle[],
): Promise<
  | { readonly ok: true; readonly selection: CatalogIdSelection<CatalogSubjectId>; readonly moduleName: string | null }
  | { readonly ok: false; readonly response: CatalogReadResponse }
> {
  if (!query.placementModuleId) {
    return { ok: true, selection: { kind: "all" }, moduleName: null };
  }
  const subtree = await ports.registration.selectPlacementSubtreeSubjectIds({
    organizationId: scope.organizationId,
    principalId: scope.principalId,
    moduleId: query.placementModuleId,
    includeRetired: query.placementScope === "library" && query.view !== "library",
  });
  const allowed = scope.subjects.kind === "all" ? null : new Set<string>(scope.subjects.ids);
  const subjectIds = allowed
    ? subtree.subjectIds.filter((id) => allowed.has(id))
    : [...subtree.subjectIds];
  if (query.placementScope === "library") {
    const page = snapshot.listSubjects({ selection: scope.subjects, kinds: [], lifecycles,
      search: absent, page: { limit: CatalogPageLimit(Number.MAX_SAFE_INTEGER), after: absent } });
    if (page.status === "found") {
      const eligible = page.page.items;
      const eligibleIds = new Set(eligible.map((subject) => subject.id));
      const owners = new Set(subjectIds.filter((id) => eligibleIds.has(id)));
      const children = eligible.filter((subject) => subject.kind === "node-type" && subject.owner && owners.has(subject.owner));
      const unregistered = await ports.registration.selectSubjectIds({ organizationId: scope.organizationId,
        principalId: scope.principalId, registration: "unregistered", catalogSubjectIds: children.map((subject) => subject.id) });
      subjectIds.push(...(unregistered.kind === "only" ? unregistered.ids : children.map((subject) => subject.id)));
    }
  }
  return {
    ok: true,
    selection: { kind: "only", ids: subjectIds, fingerprint: fingerprintIdSelection(subjectIds) },
    moduleName: subtree.moduleName,
  };
}

function listEnvelope(
  items: readonly unknown[],
  next: OptionalValue<CatalogCursor>,
  catalogReleaseId: string,
  emptyReason: ReturnType<typeof emptyReasonFor>,
  pageInfo: CatalogPageInfo,
  extra: Readonly<Record<string, unknown>> = {},
): unknown {
  return {
    items: [...items],
    nextCursor: nextCursorValue(next),
    catalogReleaseId,
    totalCount: pageInfo.totalCount,
    hasMore: pageInfo.hasMore,
    ...extra,
    ...(emptyReason ? { emptyReason } : {}),
  };
}

function catalogSubjectUniverse(
  snapshot: CatalogSnapshot,
  lifecycles: readonly SubjectLifecycle[] = ["active", "retired"],
  kinds: ReturnType<typeof subjectKinds> = [],
): CatalogSubjectId[] {
  const result = snapshot.listSubjects({
    selection: { kind: "all" },
    kinds,
    lifecycles,
    search: absent,
    page: { limit: CatalogPageLimit(Number.MAX_SAFE_INTEGER), after: absent },
  });
  if (result.status !== "found") {
    return [];
  }
  return result.page.items.map((item) => item.id);
}

function catalogDefinitionIndex(
  snapshot: CatalogSnapshot,
): Array<{ id: ParameterDefinitionId; subjectId: CatalogSubjectId }> {
  const result = snapshot.listDefinitions({
    selection: { kind: "all" },
    scope: { kind: "all" },
    lifecycles: ["active", "deprecated", "retired"],
    propertyKey: absent,
    search: absent,
    page: { limit: CatalogPageLimit(Number.MAX_SAFE_INTEGER), after: absent },
  });
  if (result.status !== "found" && result.status !== "retired") {
    return [];
  }
  return result.page.items.map((item) => ({ id: item.id, subjectId: item.subjectId }));
}

/** Restrict the business library before the kernel counts or pages results. */
async function currentLibraryScope(snapshot: CatalogSnapshot, ports: CatalogReadPorts, scope: TrustedCatalogScope,
  route: CatalogReadRouteId): Promise<TrustedCatalogScope> {
  const subjects = snapshot.listSubjects({ selection: { kind: "all" }, kinds: [], lifecycles: ["active"],
    search: absent, page: { limit: CatalogPageLimit(Number.MAX_SAFE_INTEGER), after: absent } });
  if (subjects.status !== "found" || subjects.page.next.kind !== "absent" || subjects.page.pageInfo.hasMore)
    throw new CatalogProjectionError({ kind: "query-unavailable", operation: "currentLibrarySubjects" });
  const eligible = await ports.registration.selectSubjectIds({ organizationId: scope.organizationId,
    principalId: scope.principalId, registration: "not-retired", catalogSubjectIds: subjects.page.items.map((item) => item.id) });
  const subjectIds = currentLibrarySubjectIds(subjects.page.items, eligible, scope.subjects);
  const visibleSubjects = { kind: "only" as const, ids: subjectIds, fingerprint: fingerprintIdSelection(subjectIds) };
  // Navigation only reads subject projections. Grant no definition IDs here,
  // so each cursor page can avoid enumerating and hashing the entire catalog.
  if (route === "catalog.listSubjects" || route === "catalog.getSubject") {
    return { ...scope, subjects: visibleSubjects, definitions: { kind: "only", ids: [], fingerprint: fingerprintIdSelection([]) } };
  }
  const definitions = snapshot.listDefinitions({ selection: scope.definitions, scope: { kind: "all" },
    lifecycles: ["active", "deprecated"], propertyKey: absent, search: absent,
    page: { limit: CatalogPageLimit(Number.MAX_SAFE_INTEGER), after: absent } });
  if ((definitions.status !== "found" && definitions.status !== "retired")
    || definitions.page.next.kind !== "absent" || definitions.page.pageInfo.hasMore)
    throw new CatalogProjectionError({ kind: "query-unavailable", operation: "currentLibraryDefinitions" });
  const definitionIds = currentLibraryDefinitionIds(definitions.page.items, subjectIds);
  return { ...scope,
    subjects: visibleSubjects,
    definitions: { kind: "only", ids: definitionIds, fingerprint: fingerprintIdSelection(definitionIds) } };
}

function observedPin(snapshot: CatalogSnapshot) {
  return { id: snapshot.release.id, digest: snapshot.release.digest };
}

async function resolveDocumentFacts(
  ports: CatalogReadPorts,
  request: CatalogReadRequest,
  documentRoute: boolean,
): Promise<{ ok: true; facts: CatalogDocumentFacts } | { ok: false; response: CatalogReadResponse }> {
  const queryRelease = queryValue(request.query, "catalogReleaseId");
  const headerRelease = headerValue(request.headers, CATALOG_RELEASE_HEADER);
  const expectedDigest = queryValue(request.query, "catalogReleaseDigest");
  if (queryRelease && headerRelease && queryRelease !== headerRelease && !documentRoute) {
    return { ok: false, response: releaseDrift(request.requestId, headerRelease, queryRelease) };
  }
  const named = queryRelease;
  const readiness = named
    ? await ports.readiness.named(named, expectedDigest)
    : await ports.readiness.current();
  if (readiness.status === "unpublished") {
    if (!documentRoute || named || expectedDigest || headerRelease) {
      return { ok: false, response: notFound(request.requestId, "subject-not-published") };
    }
    return { ok: false, response: {
      status: 200,
      headers: { "Cache-Control": "no-store" },
      body: { item: null, publicationState: "unpublished" },
    } };
  }
  if (readiness.status === "not-ready") {
    return { ok: false, response: catalogNotReady(request.requestId, readiness.retryAfterSeconds) };
  }
  if (readiness.status === "unknown") {
    return { ok: false, response: notFound(request.requestId, "subject-not-published") };
  }
  if (expectedDigest && expectedDigest !== readiness.document.pin.digest) {
    return {
      ok: false,
      response: releaseDrift(request.requestId, queryRelease ?? readiness.document.pin.id, readiness.document.pin.id),
    };
  }
  if (!documentRoute && headerRelease && headerRelease !== readiness.document.pin.id) {
    return {
      ok: false,
      response: releaseDrift(request.requestId, headerRelease, readiness.document.pin.id),
    };
  }
  return { ok: true, facts: readiness.document };
}

async function loadSnapshot(
  ports: CatalogReadPorts,
  facts: CatalogDocumentFacts,
  requestId: string,
  documentRoute: boolean,
): Promise<{ ok: true; snapshot: LoadedCatalogSnapshot } | { ok: false; response: CatalogReadResponse }> {
  const loaded =
    facts.snapshotKind === "pinned"
      ? await ports.runtime.loadPinnedCatalog(facts.pin)
      : await ports.runtime.loadCurrentCatalog(facts.pin);
  if (!loaded.ok) {
    return { ok: false, response: mapKernelLoadError(loaded.error, requestId, documentRoute) };
  }
  const snapshot = loaded.value;
  if (snapshot.release.id !== facts.pin.id || snapshot.release.digest !== facts.pin.digest) {
    return {
      ok: false,
      response: documentRoute
        ? catalogNotReady(requestId)
        : releaseDrift(requestId, facts.pin.id, snapshot.release.id),
    };
  }
  if (
    documentRoute &&
    snapshot.snapshotKind === "current" &&
    snapshot.materializationFingerprint !== facts.materializationFingerprint
  ) {
    return { ok: false, response: catalogNotReady(requestId) };
  }
  return { ok: true, snapshot };
}

async function handleGetCatalog(
  snapshot: LoadedCatalogSnapshot,
  facts: CatalogDocumentFacts,
  requestId: string,
): Promise<CatalogReadResponse> {
  const current = snapshot as CurrentCatalogSnapshot;
  if (snapshot.snapshotKind === "current" && !current.materializationFingerprint) {
    return catalogNotReady(requestId);
  }
  return catalogReadOk({ item: mapCatalogDocument(snapshot, facts) }, snapshot.release.id, requestId);
}

async function handleRevisionExport(snapshot: CatalogSnapshot, ports: CatalogReadPorts, scope: TrustedCatalogScope,
  request: CatalogReadRequest): Promise<CatalogReadResponse> {
  const ids = queryArray(request.query, "definitionId") ?? [];
  const driverId = request.query.driverSubjectId;
  if (driverId !== undefined && (typeof driverId !== "string" || !driverId.trim() || ids.length)) {
    return validationFailed(request.requestId, "driverSubjectId");
  }
  if (!queryValue(request.query, "catalogReleaseId")) return validationFailed(request.requestId, "catalogReleaseId");
  const expectedDigest = request.query.catalogReleaseDigest;
  if (driverId && (typeof expectedDigest !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(expectedDigest))) {
    return validationFailed(request.requestId, "catalogReleaseDigest");
  }
  if (!driverId && (!ids.length || ids.length > 128 || ids.some((id) => !id.trim()))) {
    return validationFailed(request.requestId, "definitionId");
  }
  const current = await ports.readiness.current();
  if (current.status !== "ready") return catalogNotReady(request.requestId);
  if (current.document.pin.id !== snapshot.release.id || current.document.pin.digest !== snapshot.release.digest ||
      (driverId && expectedDigest !== current.document.pin.digest)) {
    return releaseDrift(request.requestId, snapshot.release.id, current.document.pin.id);
  }
  const source = await ports.loadRevisionExportSnapshot?.(observedPin(snapshot));
  if (!source || source.manifest.release.id !== snapshot.release.id) return catalogNotReady(request.requestId);
  if (driverId) {
    const item = exportDriverDocument(source, driverId, scope);
    return item ? catalogReadOk({ item }, snapshot.release.id, request.requestId) : notFound(request.requestId, "subject-not-published");
  }
  const allowed: string[] = [];
  const skipped: z.infer<typeof catalogRevisionDocumentResponseSchema>["item"]["skipped"] = [];
  for (const id of ids) {
    if (hiddenId(scope.definitions, id)) { skipped.push({ id, reason: "not-visible" }); continue; }
    const result = snapshot.getDefinitionById(ParameterDefinitionId(id));
    if (result.status === "unknown" || result.status === "not-published") { skipped.push({ id, reason: "unknown" }); continue; }
    if (hiddenId(scope.subjects, result.definition.subjectId)) { skipped.push({ id, reason: "not-visible" }); continue; }
    if (result.status === "retired" || definitionLifecycle(result.definition) === "retired") {
      skipped.push({ id, reason: "retired" }); continue;
    }
    if (definitionLifecycle(result.definition) === "deprecated") { skipped.push({ id, reason: "deprecated" }); continue; }
    const sourceDefinition = source.documents.find((item) => item.kind === "definition" && item.content.id === id);
    if (!sourceDefinition || sourceDefinition.kind !== "definition") return catalogNotReady(request.requestId);
    allowed.push(id);
  }
  const serialized = serializeMarkdownRevision(source, allowed);
  skipped.push(...serialized.skipped.map(({ definitionId, reason }) => ({ id: definitionId, reason })));
  skipped.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  return catalogReadOk({ item: { document: serialized.document, skipped } }, snapshot.release.id, request.requestId);
}

async function handleListSubjects(
  snapshot: LoadedCatalogSnapshot,
  ports: CatalogReadPorts,
  scope: TrustedCatalogScope,
  request: CatalogReadRequest,
): Promise<CatalogReadResponse> {
  const parsed = parseCatalogListQuery(request);
  if (!parsed.ok) {
    return parsed.response;
  }
  let lifecycles;
  try {
    lifecycles = defaultSubjectLifecycles(parsed.query.lifecycle);
  } catch {
    return validationFailed(request.requestId, "lifecycle");
  }
  const registrationSelection = await ports.registration.selectSubjectIds({
    organizationId: scope.organizationId,
    principalId: scope.principalId,
    registration: parsed.query.registration,
    catalogSubjectIds: parsed.query.registration
      ? catalogSubjectUniverse(snapshot)
      : undefined,
  });
  // A module subtree resolves to trusted subject ids before pagination, so the
  // module selection filters the complete result set rather than a loaded page.
  const placementSelection = await resolvePlacementSelection(ports, scope, parsed.query, snapshot, lifecycles);
  if (!placementSelection.ok) {
    return placementSelection.response;
  }
  const selection = mergeIdSelection(
    mergeIdSelection(scope.subjects, registrationSelection),
    placementSelection.selection,
  );
  const result = snapshot.listSubjects({
    selection,
    kinds: subjectKinds(parsed.query.type),
    lifecycles,
    search: searchValue(parsed.query.search),
    page: { limit: catalogPageLimit(parsed.query.limit), after: parsed.query.cursor },
  });
  if (result.status === "invalid-page") {
    return mapInvalidPage(result.reason, request.requestId, snapshot.release.id);
  }
  const projections: Awaited<ReturnType<CatalogReadPorts["registration"]["projectSubjects"]>> = result.page.items.length === 0 ? new Map() : await ports.registration.projectSubjects({
    organizationId: scope.organizationId,
    principalId: scope.principalId,
    subjectIds: [...new Set(result.page.items.map((subject) => subject.id))],
    canRegister: scope.canRegister,
    observedRelease: observedPin(snapshot),
  });
  const items = [];
  for (const subject of result.page.items) {
    const projection = projections.get(subject.id);
    if (!projection) return catalogNotReady(request.requestId);
    const mapped = mapCatalogSubject(subject, projection.registration, {
      organizationOwnership: snapshot.snapshotKind === "current",
      reviewCount: projection.reviewCount,
      availableActions:
        !subject.owner && projection.registration.status === "unregistered" && scope.canRegister ? ["register"] : [],
    });
    items.push(parsed.query.view === "library" ? { ...mapped, definitionCounts: { ...mapped.definitionCounts, retired: 0 } } : mapped);
  }
  const extraFiltered = Boolean(
    parsed.query.type ||
      parsed.query.lifecycle ||
      parsed.query.search ||
      parsed.query.cursor.kind === "present" ||
      parsed.query.placementModuleId,
  );
  const filtered = extraFiltered || Boolean(parsed.query.registration);
  const noRegistrations =
    Boolean(parsed.query.registration) && items.length === 0 && !extraFiltered;
  return catalogReadOk(
    listEnvelope(
      items,
      result.page.next,
      snapshot.release.id,
      emptyReasonFor(items.length, "subjects", filtered, { noRegistrations }),
      result.page.pageInfo,
      placementSelection.moduleName ? { placementModuleName: placementSelection.moduleName } : {},
    ),
    snapshot.release.id,
    request.requestId,
  );
}

async function handleGetSubject(
  snapshot: LoadedCatalogSnapshot,
  ports: CatalogReadPorts,
  scope: TrustedCatalogScope,
  request: CatalogReadRequest,
): Promise<CatalogReadResponse> {
  const parsedId = asSubjectId(request.params.subjectId ?? "", request.requestId);
  if (!parsedId.ok) {
    return parsedId.response;
  }
  if (hiddenId(scope.subjects, parsedId.value)) {
    return notFound(request.requestId, "subject-not-published");
  }
  const result = snapshot.getSubject(parsedId.value);
  if (result.status === "unknown" || result.status === "not-published") {
    return notFound(request.requestId, "subject-not-published");
  }
  const subject = result.subject;
  const projection = await ports.registration.projectSubject({
    organizationId: scope.organizationId,
    principalId: scope.principalId,
    subjectId: subject.id,
    canRegister: scope.canRegister,
    observedRelease: observedPin(snapshot),
  });
  const mapped = mapCatalogSubject(subject, projection.registration, {
    organizationOwnership: snapshot.snapshotKind === "current",
    reviewCount: projection.reviewCount,
    availableActions:
      !subject.owner && projection.registration.status === "unregistered" && scope.canRegister ? ["register"] : [],
  });
  return catalogReadOk(
    { item: queryValue(request.query, "view") === "library" ? { ...mapped, definitionCounts: { ...mapped.definitionCounts, retired: 0 } } : mapped },
    snapshot.release.id,
    request.requestId,
  );
}

async function handleListDefinitions(
  snapshot: CatalogSnapshot,
  ports: CatalogReadPorts,
  scope: TrustedCatalogScope,
  request: CatalogReadRequest,
  scopedSubjectId?: string,
): Promise<CatalogReadResponse> {
  const parsed = parseCatalogListQuery(request);
  if (!parsed.ok) {
    return parsed.response;
  }
  let lifecycles;
  try {
    lifecycles = defaultDefinitionLifecycles(parsed.query.lifecycle);
  } catch {
    return validationFailed(request.requestId, "lifecycle");
  }
  const placementSelection = await resolvePlacementSelection(ports, scope, parsed.query, snapshot,
    parsed.query.subjectLifecycle ? [parsed.query.subjectLifecycle] : ["active", "retired"]);
  if (!placementSelection.ok) {
    return placementSelection.response;
  }
  let definitionScope:
    | { kind: "all" }
    | { kind: "subject"; subjectId: CatalogSubjectId }
    | { kind: "subjects"; subjectIds: readonly CatalogSubjectId[] } = { kind: "all" };
  if (scopedSubjectId) {
    const parsedSubject = asSubjectId(scopedSubjectId, request.requestId);
    if (!parsedSubject.ok) {
      return parsedSubject.response;
    }
    if (hiddenId(scope.subjects, parsedSubject.value)) {
      return notFound(request.requestId, "subject-not-published");
    }
    definitionScope = { kind: "subject", subjectId: parsedSubject.value };
  } else if (parsed.query.subjectId) {
    if (hiddenId(scope.subjects, parsed.query.subjectId)) {
      return notFound(request.requestId, "subject-not-published");
    }
    definitionScope = { kind: "subject", subjectId: parsed.query.subjectId };
  } else if (placementSelection.selection.kind === "only") {
    definitionScope = { kind: "subjects", subjectIds: placementSelection.selection.ids };
  } else if (parsed.query.subjectIds) {
    for (const candidate of parsed.query.subjectIds) {
      if (hiddenId(scope.subjects, candidate)) {
        return notFound(request.requestId, "subject-not-published");
      }
    }
    definitionScope = { kind: "subjects", subjectIds: parsed.query.subjectIds };
  }

  // The complete index can be needed by three filters in the same request.
  let index: ReturnType<typeof catalogDefinitionIndex> | undefined;
  const definitionIndex = () => index ??= catalogDefinitionIndex(snapshot);
  const visibleSubjects = scope.subjects.kind === "only" ? new Set(scope.subjects.ids) : null;
  const registrationSelection = await ports.registration.selectDefinitionIds({
    organizationId: scope.organizationId,
    principalId: scope.principalId,
    registration: parsed.query.registration,
    catalogDefinitions: parsed.query.registration ? definitionIndex() : undefined,
  });
  let selection = mergeIdSelection(scope.definitions, registrationSelection);
  let configuredSummaries: Awaited<ReturnType<NonNullable<CatalogReadPorts["selectConfiguredDefinitions"]>>> | undefined;
  if (parsed.query.usageProjectId) {
    if (scope.projectScope.kind !== "all" || !ports.selectConfiguredDefinitions) return catalogNotReady(request.requestId);
    const visibleDefinitions = selection.kind === "only" ? new Set(selection.ids) : null;
    configuredSummaries = await ports.selectConfiguredDefinitions(scope.organizationId, definitionIndex()
      .filter((item) => (!visibleDefinitions || visibleDefinitions.has(item.id))
        && (!visibleSubjects || visibleSubjects.has(item.subjectId))).map((item) => item.id), parsed.query.usageProjectId);
    const matches = [...configuredSummaries.keys()].map((id) => ParameterDefinitionId(id));
    const filtered = mergeIdSelection(selection, { kind: "only", ids: matches, fingerprint: fingerprintIdSelection(matches) });
    // Keep the fixed legacy slot so existing project-usage cursors remain valid.
    selection = { kind: "only", ids: filtered.kind === "only" ? filtered.ids : matches,
      fingerprint: fingerprintIdSelection(["configured=false", `project=${parsed.query.usageProjectId}`, filtered.kind === "only" ? filtered.fingerprint : "all"]) };
  }
  // The normal library landing query already selected precisely these active
  // owners in currentLibraryScope. Preserve the existing cursor fingerprint.
  if (parsed.query.view === "library" && parsed.query.subjectLifecycle === "active" &&
      !parsed.query.type && !parsed.query.subjectId && !parsed.query.subjectIds &&
      placementSelection.selection.kind === "all" && selection === scope.definitions && selection.kind === "only") {
    selection = { ...selection, fingerprint: fingerprintIdSelection([
      "subjectLifecycle=active", "type=undefined", selection.fingerprint,
    ]) };
  } else if (parsed.query.subjectLifecycle || parsed.query.type) {
    const allowedSubjects = new Set(catalogSubjectUniverse(snapshot,
      parsed.query.subjectLifecycle ? [parsed.query.subjectLifecycle] : undefined, subjectKinds(parsed.query.type)));
    const explicitSubjects = parsed.query.subjectIds ? new Set(parsed.query.subjectIds) : null;
    const placed = placementSelection.selection.kind === "only" ? new Set(placementSelection.selection.ids) : null;
    const definitionIds = definitionIndex()
      .filter(({ subjectId }) =>
        allowedSubjects.has(subjectId) &&
        (!visibleSubjects || visibleSubjects.has(subjectId)) &&
        (!placed || placed.has(subjectId)) &&
        (!parsed.query.subjectId || parsed.query.subjectId === subjectId) &&
        (!explicitSubjects || explicitSubjects.has(subjectId)),
      )
      .map(({ id }) => id);
    const filtered = mergeIdSelection(selection, {
      kind: "only",
      ids: definitionIds,
      fingerprint: fingerprintIdSelection(definitionIds),
    });
    // Bind the filter itself as well as its IDs, including an empty selection.
    selection = {
      kind: "only",
      ids: filtered.kind === "only" ? filtered.ids : definitionIds,
      fingerprint: fingerprintIdSelection([
        `subjectLifecycle=${parsed.query.subjectLifecycle}`,
        `type=${parsed.query.type}`,
        filtered.kind === "only" ? filtered.fingerprint : "all",
      ]),
    };
  }
  const result = snapshot.listDefinitions({
    selection,
    scope: definitionScope,
    lifecycles,
    propertyKey: parsed.query.propertyKey ? { kind: "present", value: parsed.query.propertyKey } : absent,
    search: searchValue(parsed.query.search),
    page: { limit: catalogPageLimit(parsed.query.limit), after: parsed.query.cursor },
  });
  if (result.status === "invalid-page") {
    return mapInvalidPage(result.reason, request.requestId, snapshot.release.id);
  }
  if (result.status === "unknown" || result.status === "not-published") {
    return notFound(request.requestId, "subject-not-published");
  }
  const page = result.status === "found" || result.status === "retired" ? result.page : null;
  if (!page) {
    return notFound(request.requestId, "definition-not-found");
  }
  const registrations = page.items.length === 0 ? new Map() : await ports.registration.projectSubjects({
    organizationId: scope.organizationId,
    principalId: scope.principalId,
    subjectIds: [...new Set(page.items.map((definition) => definition.subjectId))],
    canRegister: scope.canRegister,
    observedRelease: observedPin(snapshot),
  });
  const summaries = page.items.length === 0 ? new Map() : await ports.usage.summarizeMany({
    organizationId: scope.organizationId,
    principalId: scope.principalId,
    projectScope: scope.projectScope,
    definitionIds: [...new Set(page.items.map((definition) => definition.id))],
    configurationProjectId: parsed.query.usageProjectId,
    configurationAlreadySelected: configuredSummaries !== undefined,
  });
  const items = [];
  for (const definition of page.items) {
    const projection = registrations.get(definition.subjectId);
    const usage = summaries.get(definition.id);
    if (!projection || !usage) return catalogNotReady(request.requestId);
    const mapped = mapCatalogDefinition(snapshot, definition, projection.registration, usage);
    if (!mapped) {
      return catalogNotReady(request.requestId);
    }
    const configurationSummary = configuredSummaries?.get(definition.id) ?? usage.configurationSummary;
    if (configuredSummaries && !configurationSummary) return catalogNotReady(request.requestId);
    items.push(configurationSummary !== undefined ? { ...mapped, configurationSummary } : mapped);
  }
  const filtered = Boolean(
    parsed.query.lifecycle ||
      parsed.query.type ||
      parsed.query.subjectLifecycle ||
      parsed.query.registration ||
      parsed.query.usageProjectId ||
      parsed.query.search ||
      parsed.query.propertyKey ||
      parsed.query.subjectId ||
      parsed.query.subjectIds ||
      parsed.query.placementModuleId ||
      parsed.query.cursor.kind === "present",
  );
  return catalogReadOk(
    listEnvelope(
      items,
      page.next,
      snapshot.release.id,
      emptyReasonFor(items.length, "definitions", filtered),
      page.pageInfo,
      placementSelection.moduleName ? { placementModuleName: placementSelection.moduleName } : {},
    ),
    snapshot.release.id,
    request.requestId,
  );
}

async function handleGetDefinition(
  snapshot: CatalogSnapshot,
  ports: CatalogReadPorts,
  scope: TrustedCatalogScope,
  request: CatalogReadRequest,
): Promise<CatalogReadResponse> {
  const parsedId = asDefinitionId(request.params.definitionId ?? "", request.requestId);
  if (!parsedId.ok) {
    return parsedId.response;
  }
  if (hiddenId(scope.definitions, parsedId.value)) {
    return notFound(request.requestId, "definition-not-found");
  }
  const result = snapshot.getDefinitionById(parsedId.value);
  if (result.status === "unknown" || result.status === "not-published") {
    return notFound(
      request.requestId,
      result.status === "not-published" && result.target === "subject"
        ? "subject-not-published"
        : "definition-not-found",
    );
  }
  const definition = result.definition;
  if (hiddenId(scope.subjects, definition.subjectId)) {
    return notFound(request.requestId, "definition-not-found");
  }
  const registration = await ports.registration.projectDefinition({
    organizationId: scope.organizationId,
    principalId: scope.principalId,
    subjectId: definition.subjectId,
    observedRelease: observedPin(snapshot),
  });
  const usage = await ports.usage.summarize({
    organizationId: scope.organizationId,
    principalId: scope.principalId,
    projectScope: scope.projectScope,
    definitionId: definition.id,
  });
  const mapped = mapCatalogDefinition(snapshot, definition, registration, usage);
  if (!mapped) {
    return notFound(request.requestId, "definition-not-found");
  }
  return catalogReadOk({ item: usage.configurationSummary !== undefined ? { ...mapped, configurationSummary: usage.configurationSummary } : mapped }, snapshot.release.id, request.requestId);
}

async function handleListRevisions(
  snapshot: CatalogSnapshot,
  request: CatalogReadRequest,
  scope: TrustedCatalogScope,
): Promise<CatalogReadResponse> {
  const parsedId = asDefinitionId(request.params.definitionId ?? "", request.requestId);
  if (!parsedId.ok) {
    return parsedId.response;
  }
  if (hiddenId(scope.definitions, parsedId.value)) {
    return notFound(request.requestId, "definition-not-found");
  }
  const parsed = parseCatalogListQuery(request);
  if (!parsed.ok) {
    return parsed.response;
  }
  const result = snapshot.listDefinitionRevisions({
    definitionId: parsedId.value,
    page: { limit: catalogPageLimit(parsed.query.limit), after: parsed.query.cursor },
  });
  if (result.status === "invalid-page") {
    return mapInvalidPage(result.reason, request.requestId, snapshot.release.id);
  }
  if (result.status === "unknown" || result.status === "not-published") {
    return notFound(request.requestId, "definition-not-found");
  }
  const items = result.page.items.map(mapDefinitionRevision);
  return catalogReadOk(
    listEnvelope(
      items,
      result.page.next,
      snapshot.release.id,
      emptyReasonFor(items.length, "revisions", parsed.query.cursor.kind === "present"),
      result.page.pageInfo,
    ),
    snapshot.release.id,
    request.requestId,
  );
}

async function handleGetRevision(
  snapshot: CatalogSnapshot,
  request: CatalogReadRequest,
  scope: TrustedCatalogScope,
): Promise<CatalogReadResponse> {
  const parsedDefinition = asDefinitionId(request.params.definitionId ?? "", request.requestId);
  if (!parsedDefinition.ok) {
    return parsedDefinition.response;
  }
  if (hiddenId(scope.definitions, parsedDefinition.value)) {
    return notFound(request.requestId, "definition-not-found");
  }
  let revisionId;
  try {
    revisionId = DefinitionRevisionId(request.params.revisionId ?? "");
  } catch {
    return validationFailed(request.requestId, "revisionId");
  }
  const result = snapshot.getDefinitionRevision({
    definitionId: parsedDefinition.value,
    revisionId,
  });
  if (result.status !== "found") {
    return notFound(request.requestId, "definition-not-found");
  }
  return catalogReadOk({ item: mapDefinitionRevision(result.revision) }, snapshot.release.id, request.requestId);
}

async function handleListTimeline(
  snapshot: CatalogSnapshot,
  ports: CatalogReadPorts,
  scope: TrustedCatalogScope,
  request: CatalogReadRequest,
): Promise<CatalogReadResponse> {
  const parsedId = asDefinitionId(request.params.definitionId ?? "", request.requestId);
  if (!parsedId.ok) {
    return parsedId.response;
  }
  if (hiddenId(scope.definitions, parsedId.value)) {
    return notFound(request.requestId, "definition-not-found");
  }
  const parsed = parseCatalogListQuery(request);
  if (!parsed.ok) {
    return parsed.response;
  }
  const result = snapshot.listDefinitionTimelineFacts({
    definitionId: parsedId.value,
    page: { limit: catalogPageLimit(parsed.query.limit), after: parsed.query.cursor },
  });
  if (result.status === "invalid-page") {
    return mapInvalidPage(result.reason, request.requestId, snapshot.release.id);
  }
  if (result.status === "unknown" || result.status === "not-published") {
    return notFound(request.requestId, "definition-not-found");
  }
  const composed = await ports.timeline.compose({
    definitionId: parsedId.value,
    facts: result.page.items,
    next: result.page.next,
    scope,
  });
  return catalogReadOk(
    listEnvelope(
      composed.items,
      composed.next,
      snapshot.release.id,
      emptyReasonFor(composed.items.length, "timeline", parsed.query.cursor.kind === "present"),
      result.page.pageInfo,
    ),
    snapshot.release.id,
    request.requestId,
  );
}

export async function handleCatalogRead(
  ports: CatalogReadPorts,
  rawRequest: CatalogReadRequest,
): Promise<CatalogReadResponse> {
  const libraryView = queryValue(rawRequest.query, "view") === "library";
  if (queryValue(rawRequest.query, "view") !== undefined && !libraryView) return validationFailed(rawRequest.requestId, "view");
  const headers = stripSpoofHeaders(rawRequest.headers);
  const query = { ...rawRequest.query };
  if (libraryView) {
    delete query.catalogReleaseId;
    delete query.catalogReleaseDigest;
    for (const key of Object.keys(headers)) if (key.toLowerCase() === CATALOG_RELEASE_HEADER.toLowerCase()) delete headers[key];
  }
  const request: CatalogReadRequest = {
    ...rawRequest,
    query,
    headers,
  };
  const matched = matchCatalogReadRoute(request.path);
  if (!matched || rawRequest.method !== "GET") {
    return notFound(request.requestId, "definition-not-found");
  }
  if (requestCarriesLegacySpecIdentity(rawRequest)) {
    return validationFailed(request.requestId, "legacy-identity");
  }
  const auth = await ports.authenticate(request);
  if (!auth.ok) {
    return auth.status === 401 ? unauthenticated(request.requestId) : forbidden(request.requestId);
  }
  if (!auth.scope.canReadCatalog) {
    return forbidden(request.requestId);
  }
  const documentRoute = matched.id === "catalog.get";
  const facts = await resolveDocumentFacts(ports, request, documentRoute);
  if (!facts.ok) {
    return facts.response;
  }
  const loaded = await loadSnapshot(ports, facts.facts, request.requestId, documentRoute);
  if (!loaded.ok) {
    return loaded.response;
  }
  const scopedRequest = { ...request, params: { ...request.params, ...matched.params } };

  try {
    const snapshot = loaded.snapshot.snapshotKind === "current" && (ORGANIZATION_RECOGNITION_ROUTES.has(matched.id) || (libraryView && matched.id !== "catalog.get"))
      && ports.projectOrganizationRecognition
      ? await ports.projectOrganizationRecognition(auth.scope.organizationId, loaded.snapshot)
      : loaded.snapshot;
    const scope = libraryView && matched.id !== "catalog.get"
      ? await currentLibraryScope(snapshot, ports, auth.scope, matched.id) : auth.scope;
    // Await inside this boundary so asynchronous projection failures use the Catalog contract.
    switch (matched.id) {
      case "catalog.get":
        return await handleGetCatalog(snapshot, facts.facts, request.requestId);
      case "catalog.exportRevisionDocument":
        return await handleRevisionExport(snapshot, ports, scope, scopedRequest);
      case "catalog.listSubjects":
        return await handleListSubjects(snapshot, ports, scope, scopedRequest);
      case "catalog.getSubject":
        return await handleGetSubject(snapshot, ports, scope, scopedRequest);
      case "catalog.listSubjectDefinitions":
        return await handleListDefinitions(snapshot, ports, scope, scopedRequest, scopedRequest.params.subjectId);
      case "catalog.listDefinitions":
        return await handleListDefinitions(snapshot, ports, scope, scopedRequest);
      case "catalog.getDefinition":
        return await handleGetDefinition(snapshot, ports, scope, scopedRequest);
      case "catalog.listDefinitionRevisions":
        return await handleListRevisions(snapshot, scopedRequest, scope);
      case "catalog.getDefinitionRevision":
        return await handleGetRevision(snapshot, scopedRequest, scope);
      case "catalog.listDefinitionTimeline":
        return await handleListTimeline(snapshot, ports, scope, scopedRequest);
      default:
        return notFound(request.requestId, "definition-not-found");
    }
  } catch (error) {
    if (error instanceof CatalogProjectionError) {
      return mapProjectionError(error, request.requestId);
    }
    throw error;
  }
}

export const catalogReadRouteIds = Object.keys(parameterCatalogKernelReadByRouteId) as CatalogReadRouteId[];
