import type { Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { ObjectStore } from "../logs/objectStore";
import { loadExactSourceRevisionForProof } from "../parameter-files/sourceVersion";
import { loadDtsPlatformMounts } from "../parameter-topology/platformComposition";
import type { ReloadBaseInput } from "./preflight";
import { listProjectDtsMemberSources } from "./repository";
import { mergeEphemeralStubWithSource, withEphemeralDanglingAnchorStub } from "../dts";

export interface ReloadBaseSourceMember {
  fileName: string;
  role: string;
  sortOrder: number;
  content: string;
}

/**
 * Build one compile-ready DTS document for a project's configuration set, so the pre-flight gate
 * dry-runs the debug overlay against the same tree the project actually describes: entry file
 * first, then overlay members in manifest order.
 *
 * `&label` overlay members are folded into a single document rather than applied as compiled
 * overlays, because a project primary is often overlay-only and its labels are defined by the
 * ephemeral compile companion (see `danglingAnchorStub.ts`), which cannot be applied to a blob.
 */
export function buildReloadBaseSource(members: readonly ReloadBaseSourceMember[]): string {
  const ordered = [...members].sort(compareMembers);
  if (ordered.length === 0) {
    throw new Error("A reload base device tree needs at least one configuration-set member.");
  }

  const combined = ordered
    .map((member) => member.content)
    .reduce((left, right) => mergeEphemeralStubWithSource(left, right));

  return withEphemeralDanglingAnchorStub(combined);
}

function compareMembers(left: ReloadBaseSourceMember, right: ReloadBaseSourceMember): number {
  const leftEntry = isEntryRole(left.role) ? 0 : 1;
  const rightEntry = isEntryRole(right.role) ? 0 : 1;
  return (
    leftEntry - rightEntry ||
    left.sortOrder - right.sortOrder ||
    left.fileName.localeCompare(right.fileName)
  );
}

function isEntryRole(role: string): boolean {
  return role === "base" || role === "entry" || role === "primary";
}

export async function loadReloadBaseInput(
  db: Queryable,
  objectStore: ObjectStore,
  organizationId: string,
  projectId: string,
  configRevisionIds: string[]
): Promise<ReloadBaseInput> {
  const members = await listProjectDtsMemberSources(db, {
    organizationId,
    projectId,
    configRevisionIds
  });

  if (members.length === 0) {
    throw new ApiError(
      "CONFLICT",
      "The project has no DTS configuration-set members to build a base device tree from.",
      { code: "reload-base-missing", projectId }
    );
  }
  const platform = members.find(member => member.platform_version_id != null);
  if (platform || members[0]!.includes_platform_revision) {
    if (configRevisionIds.length !== 1 || !platform?.platform_config_set_id) {
      throw new ApiError("CONFLICT", "一次参数调试必须使用同一平台修订的 base 和产品 overlay。", {code:"reload-base-revision-conflict", projectId});
    }
    const source = await loadExactSourceRevisionForProof(db, objectStore, { organizationId, projectId,
      configSetId: platform.platform_config_set_id, configRevisionId: configRevisionIds[0]!, fileId: platform.file_id, fileVersionId: platform.file_version_id });
    const revision = source.revision;
    const platformPackageMounts = await loadDtsPlatformMounts(db, organizationId, revision.platformVersionId, configRevisionIds[0]);
    if (!platformPackageMounts || revision.platformVersionId !== platform.platform_version_id || !revision.entryFile || !revision.overlayOrder.length) {
      throw new ApiError("CONFLICT", "固化修订缺少平台版本、base 或产品 overlay。", {code:"reload-base-source-invalid", projectId});
    }
    return {reloadScope: {
      organizationId, projectId, configSetId: platform.platform_config_set_id,
      platformVersionId: revision.platformVersionId, configRevisionId: configRevisionIds[0]!,
    }, platformConfig: {
      platformPackageMounts, entryFile: revision.entryFile, overlayOrder: revision.overlayOrder, includeSearchPaths: revision.includeSearchPaths,
      defines: revision.preprocessing?.defines ?? revision.declaredBuildInputs.defines, frozenPreprocessing: revision.preprocessing,
      files: new Map(source.members.filter(member => member.format === "dts").map(member => [member.sourceName, {content:member.content}])),
    }};
  }
  if (new Set(members.map((member) => member.file_id)).size !== members.length) {
    throw new ApiError("CONFLICT", "Reload targets reference incompatible versions of the same source file.", {
      code: "reload-base-source-version-conflict", projectId
    });
  }

  const sources = [];
  for (const member of members) {
    let bytes: Buffer;
    try {
      bytes = await objectStore.get(member.storage_key);
    } catch (error) {
      // A storage read failure is not a "missing config set" — surface it distinctly so the
      // blocked run does not mislead operators into thinking the project has no DTS members.
      throw new ApiError(
        "CONFLICT",
        `Failed to read DTS configuration-set member "${member.file_name}" from storage.`,
        {
          code: "reload-base-read-failed",
          projectId,
          fileName: member.file_name,
          cause: error instanceof Error ? error.message : String(error)
        }
      );
    }
    sources.push({
      fileName: member.file_name,
      role: member.role,
      sortOrder: Number(member.sort_order),
      content: bytes.toString("utf8")
    });
  }

  return { baseSource: buildReloadBaseSource(sources) };
}
