import type { Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { ObjectStore } from "../logs/objectStore";
import { objectStoreFailureLabel } from "../logs/objectStoreFailure";
import { listConfigSetMemberFiles } from "./baselineRepository";
import { loadDtsPlatformMounts } from "../parameter-topology/platformComposition";
import type { PlatformIncludeMounts } from "../dts/includeTarget";
import type { ConfigSetRole, ParameterFileFormat, ConfigSetMemberFileDto } from "./types";

/** Roles applied over the base when assembling/compiling a config set. */
const OVERLAY_ROLES = new Set<ConfigSetRole>(["overlay", "charging", "thermal", "misc"]);
const SOURCE_READ_BATCH_SIZE = 16;

export class ConfigSetSourceReadError extends ApiError {
  constructor(readonly fileId: string, readonly fileName: string, versionNumber: number | undefined, error: unknown) {
    const failure = objectStoreFailureLabel(error);
    const version = versionNumber === undefined ? "" : `第 ${versionNumber} 版`;
    super("INTERNAL_ERROR", `无法读取配置文件「${fileName}」的${version}源码${failure ? `（${failure}）` : ""}。`, {
      reason: "config-set-source-read-failed", fileId, fileName, versionNumber, storageFailure: failure
    });
  }
}

/** Retain actual prior roots and complete-source overlay inputs validated on package import. */
export async function loadFormerRootOverlayFiles(db: Queryable, configSetId: string,
  members: ReadonlyArray<{ fileId: string; sourceName: string }>, overlayOrder: string[]) {
  const roots = (await db.query<{ file_id: string }>(`select distinct member.file_id
    from public.dts_config_revision_members member
    join public.dts_config_revisions revision on revision.id=member.config_revision_id
    where revision.config_set_id=$1 and revision.status='resolved' and member.role='base' and revision.entry_file=member.source_name
      and member.file_id=any($2::text[])
    union select source.id from public.audit_events event
      cross join lateral jsonb_array_elements(coalesce(event.metadata->'sourceOverlayCopies','[]'::jsonb)) copied
      cross join lateral jsonb_array_elements_text(copied->'fileIds') admission(file_id)
      join public.dts_config_set configuration on configuration.id=copied->>'configSetId'
        and configuration.organization_id=event.organization_id and configuration.project_id=event.project_id
      join public.project_parameter_files source on source.id=admission.file_id and source.config_set_id=configuration.id
        and source.organization_id=configuration.organization_id and source.project_id=configuration.project_id
      where configuration.id=$1 and event.app='parameter-admin'
        and ((event.kind='project-initialization-approved' and event.action='approve' and event.target_type='project-parameter-initialization-review')
          or (event.kind='project-source-copied' and event.action='copy' and event.target_type='project' and event.target_id=event.project_id))
        and source.id=any($2::text[])
    union select admission.file_id from public.audit_events event
      join public.dts_config_set configuration on configuration.id=event.target_id
        and configuration.organization_id=event.organization_id and configuration.project_id=event.project_id
      cross join lateral jsonb_array_elements_text(coalesce(event.metadata->'sourceOverlayFileIds','[]'::jsonb)) admission(file_id)
      join public.project_parameter_files source on source.id=admission.file_id
        and source.organization_id=configuration.organization_id and source.project_id=configuration.project_id
      where configuration.id=$1 and event.app='parameters' and event.kind='config-set' and event.action='imported'
        and event.target_type='dts-config-set' and admission.file_id=any($2::text[])`, [configSetId, members.map((row) => row.fileId)])).rows;
  return members.filter((row) => overlayOrder.includes(row.sourceName) && roots.some((root) => root.file_id === row.fileId))
    .map((row) => row.sourceName);
}

export type ConfigSetSnapshotMember = {
  sharedReference?: ConfigSetMemberFileDto["sharedReference"];
  fileId: string;
  fileName: string;
  format: ParameterFileFormat;
  role: ConfigSetRole;
  sortOrder: number;
  versionId: string;
  versionNumber: number;
  content: string;
};

export type ConfigSetSnapshotSkipped = {
  fileId: string;
  fileName: string;
  reason: "no-current-version";
};

export type ConfigSetSnapshot = {
  /** Exact saved manifest used for these member versions, when available. */
  configRevisionId?: string;
  includeResolutions?: import("../contracts/dtoSchemas/canonicalMemberAddition").ProjectIncludeResolution[];
  platformVersionId?: string;
  platformPackageMounts?: PlatformIncludeMounts;
  sourceMembers?: Array<{ fileId: string; sourceName: string; role: import("../parameter-topology/types").ConfigRevisionMemberRole }>;
  preprocessing?: import("../dts/cppSources").DtsPreprocessingReceipt;
  declaredBuildInputs?: import("../contracts/dtoSchemas/dtsPreprocessing").DtsBuildInputs;
  configSetId: string;
  /** Members with a current version, in config-set order, contents loaded. */
  members: ConfigSetSnapshotMember[];
  /** Members without a current version — callers decide whether that matters. */
  skipped: ConfigSetSnapshotSkipped[];
  /**
   * DTS compile entry: the base-role member with the lowest sortOrder, falling
   * back to the first DTS member when roles are not annotated (legacy sets).
   */
  entryFile: string | null;
  includeSearchPaths: string[];
  /** DTS overlay file names in application order (all non-base roles). */
  overlayOrder: string[];
  formerRootOverlayFiles?: string[];
  /** DTS members as validator input. */
  dtsFiles: Array<{ name: string; content: string }>;
  /** DTS members keyed by file name, the shape the DTS toolchain consumes. */
  toolchainFiles: Map<string, { content: string; fileVersionId: string }>;
};

/** Construct once per baseline write. Never share source bytes or approval across requests. */
export class BaselineSourceRead {
  private members?: string;
  private revision?: string | null;
  private readonly contents = new Map<string, Promise<string>>();

  checkMembers(rows: readonly ConfigSetMemberFileDto[]) {
    const identity = JSON.stringify(rows);
    this.members ??= identity;
    if (this.members !== identity) this.stale();
  }

  checkRevision(id: string | undefined) {
    if (this.revision === undefined) this.revision = id ?? null;
    if (this.revision !== (id ?? null)) this.stale();
  }

  private stale(): never {
    throw new ApiError("CONFLICT", "配置组成已变化，请刷新后重新检查。", { code: "readiness-gate-stale" });
  }

  read(store: ObjectStore, key: string): Promise<string> {
    const cached = this.contents.get(key);
    if (cached) return cached;
    const content = store.get(key).then(bytes => bytes.toString("utf8"));
    this.contents.set(key, content);
    return content;
  }
}

/**
 * One loader for "the current content of a config set."
 *
 * Members arrive from a single query that already joins the current version
 * (name, format, role, sortOrder, version, storage key); contents are fetched
 * from the object store in bounded batches. Callers previously re-implemented this as
 * a serial loop with three redundant per-member lookups (file for the format,
 * membership for the role, version for the storage key) — all of it data the
 * member row already carried.
 */
export async function loadConfigSetSnapshot(
  db: Queryable,
  objectStore: ObjectStore,
  configSetId: string,
  sourceRead?: BaselineSourceRead
): Promise<ConfigSetSnapshot> {
  const rows = await listConfigSetMemberFiles(db, configSetId);
  sourceRead?.checkMembers(rows);

  const skipped: ConfigSetSnapshotSkipped[] = [];
  const loadable = rows.filter((row) => {
    if (row.currentVersionId && row.currentVersionStorageKey) {
      return true;
    }
    skipped.push({ fileId: row.fileId, fileName: row.fileName, reason: "no-current-version" });
    return false;
  });

  const contents: string[] = [];
  for (let start = 0; start < loadable.length; start += SOURCE_READ_BATCH_SIZE) {
    const batch = loadable.slice(start, start + SOURCE_READ_BATCH_SIZE);
    const results = await Promise.allSettled(batch.map(async row => {
      const key = row.currentVersionStorageKey!;
      return sourceRead ? sourceRead.read(objectStore, key) : (await objectStore.get(key)).toString("utf8");
    }));
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") {
        const member = batch[index]!;
        throw new ConfigSetSourceReadError(member.fileId, member.fileName, member.currentVersionNumber, result.reason);
      }
      contents.push(result.value);
    }
  }

  const members: ConfigSetSnapshotMember[] = loadable.map((row, index) => ({
    ...(row.sharedReference ? { sharedReference: row.sharedReference } : {}),
    fileId: row.fileId,
    fileName: row.fileName,
    format: row.format,
    role: row.role,
    sortOrder: row.sortOrder,
    versionId: row.currentVersionId!,
    versionNumber: row.currentVersionNumber ?? 0,
    content: contents[index]
  }));

  const dts = members.filter((member) => member.format === "dts");
  let entryFile: string | null = null;
  let entrySort = Number.POSITIVE_INFINITY;
  const overlays: Array<{ name: string; sortOrder: number }> = [];
  for (const member of dts) {
    if (member.role === "base" && member.sortOrder <= entrySort) {
      entryFile = member.fileName;
      entrySort = member.sortOrder;
    } else if (OVERLAY_ROLES.has(member.role)) {
      overlays.push({ name: member.fileName, sortOrder: member.sortOrder });
    }
  }
  if (!entryFile) {
    entryFile = dts[0]?.fileName ?? null;
  }
  overlays.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));

  // Canonical revisions already persist exact parser inputs. Reusing them
  // avoids compiling include-only members as overlays from legacy role names.
  const manifest = (await db.query<{ include_resolutions: ConfigSetSnapshot["includeResolutions"] | null; id:string; entry_file: string | null; include_search_paths: string[]; overlay_order: string[]; organization_id: string; platform_version_id: string | null; exact: boolean;
    preprocessing: import("../dts/cppSources").DtsPreprocessingReceipt | null;
    declared_build_inputs: import("../contracts/dtoSchemas/dtsPreprocessing").DtsBuildInputs;
    members: Array<NonNullable<ConfigSetSnapshot["sourceMembers"]>[number] & { versionId: string; sortOrder: number }> }>(`select revision.id,revision.include_resolutions,revision.entry_file,revision.include_search_paths,revision.overlay_order,revision.preprocessing,revision.declared_build_inputs,revision.organization_id,revision.platform_version_id,
      inventory.members,inventory.exact
    from dts_config_revisions revision cross join lateral (
      select jsonb_agg(jsonb_build_object('fileId',member.file_id,'sourceName',member.source_name,'role',member.role,
        'versionId',member.file_version_id,'sortOrder',member.sort_order)) as members,
        count(*)=$2 and bool_and(file.id is not null and file.current_version_id is not distinct from member.file_version_id
          and file.config_set_role is not distinct from case when member.role='include' then 'misc' else member.role end
          and file.config_set_sort_order is not distinct from member.sort_order) as exact
      from dts_config_revision_members member left join project_parameter_files file on file.id=member.file_id and file.config_set_id=revision.config_set_id
      where member.config_revision_id=revision.id
    ) inventory where revision.config_set_id=$1 and revision.status in ('resolved','validated','compiled','pending_approval')
      and (inventory.exact or revision.platform_version_id is not null)
    order by revision.revision_number desc limit 1`,[configSetId,members.length])).rows[0];
  const exactManifest = manifest && Array.isArray(manifest.members) ? manifest : null;
  const manifestByFile = new Map(exactManifest?.members.map(member => [member.fileId, member]));
  // The SQL match sees the current pointers. An upload during object reads may
  // already have advanced them to a successor with the same number of members.
  const changedDuringRead = exactManifest && (manifestByFile.size !== members.length || members.some(member => {
    const pinned = manifestByFile.get(member.fileId);
    return !pinned || pinned.versionId !== member.versionId || pinned.sortOrder !== member.sortOrder
      || (pinned.role === "include" ? "misc" : pinned.role) !== member.role;
  }));
  if (manifest?.platform_version_id && (!manifest.exact || skipped.length || changedDuringRead)) {
    throw new ApiError("CONFLICT", "平台配置的文件或版本与当前修订不一致，请刷新工作台并核对配置组成。", { reason: "platform-source-stale" });
  }
  if (changedDuringRead) {
    throw new ApiError("CONFLICT", "读取源码期间配置组成已变化，请刷新工作台并重新检查。", { reason: "config-set-source-stale" });
  }
  // PostgreSQL can aggregate identical pins in a different order on the
  // export recheck. Use the verified file inventory order for both projections.
  const sourceMembers = exactManifest ? members.map(({ fileId }) => {
    const { sourceName, role } = manifestByFile.get(fileId)!;
    return { fileId, sourceName, role };
  }) : undefined;
  const overlayOrder = exactManifest?.overlay_order ?? overlays.map((overlay) => overlay.name);

  return {
    ...(exactManifest?.platform_version_id ? { platformVersionId: exactManifest.platform_version_id,
      platformPackageMounts: await loadDtsPlatformMounts(db, exactManifest.organization_id, exactManifest.platform_version_id, exactManifest.id) } : {}),
    ...(exactManifest?.include_resolutions && { includeResolutions: exactManifest.include_resolutions }),
    ...(exactManifest && sourceMembers ? { configRevisionId: exactManifest.id, sourceMembers } : {}),
    ...(exactManifest?.preprocessing ? { preprocessing: exactManifest.preprocessing } : {}),
    ...(exactManifest ? { declaredBuildInputs: exactManifest.declared_build_inputs } : {}),
    configSetId,
    members,
    skipped,
    entryFile: exactManifest ? exactManifest.entry_file : entryFile,
    includeSearchPaths: exactManifest?.include_search_paths ?? [],
    overlayOrder,
    formerRootOverlayFiles: sourceMembers ? await loadFormerRootOverlayFiles(db, configSetId, sourceMembers, overlayOrder) : [],
    dtsFiles: dts.map((member) => ({ name: member.fileName, content: member.content })),
    toolchainFiles: new Map(dts.map((member) => [manifestByFile.get(member.fileId)?.sourceName ?? member.fileName, { content: member.content, fileVersionId: member.versionId }]))
  };
}
