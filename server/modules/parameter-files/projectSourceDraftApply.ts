import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import type { Database } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { TrustedInvocationDomainAttribution } from "../auth/trustedInvocation";
import type { DtsConfigSetResult } from "../dts/configSetResolver";
import type { ObjectStore } from "../logs/objectStore";
import { MAX_PARAMETER_SOURCE_BYTES } from "./jsonSource";
import type { ProjectSourceScope, ReviewedProjectSourceDraft } from "./projectSourceDraft";
import { assertProjectSourceWritable, configurationSourceFileName, insertFileVersion, insertProjectParameterFile } from "./repository";
import { sourceRevisionDigest } from "./sourceRevisionService";
import { ingestDtsFileVersion } from "./structuralIngest";

function stale(): never {
  throw new ApiError("CONFLICT", "项目私有文件已变化，整批操作已回滚。请重新预览。", { reason: "project-source-draft-stale" });
}
/** Attach/advance private versions using the same transaction and object custody as the frozen composition. */
export async function applyReviewedProjectSources(tx: Database, store: ObjectStore, organizationId: string, scope: ProjectSourceScope,
  draft: ReviewedProjectSourceDraft, frozen: ReadonlyArray<{ fileId: string; sourceName: string; role: string; sortOrder: number }>,
  resolved: DtsConfigSetResult | null, attribution: TrustedInvocationDomainAttribution) {
  const planned = new Map(frozen.map(member => [member.fileId, member]));
  const active = new Set(resolved?.sourceFiles);
  const nodePaths = resolved ? new Set(resolved.effective.nodesByLocator.keys()) : undefined;
  for (const file of draft.members) {
    if (file.fileVersionId === file.previousFileVersionId) continue;
    const final = planned.get(file.fileId);
    if (!final) stale();
    if (!file.previousFileVersionId) {
      await insertProjectParameterFile(tx, { id: file.fileId, organizationId, projectId: scope.projectId, enabled: true, format: "dts",
        fileName: configurationSourceFileName(scope.configSetId, `private/${file.fileId}${extname(file.sourceName)}`) });
    }
    await assertProjectSourceWritable(tx, file.fileId);
    let key = file.previousStorageKey;
    if (file.contentChanged) {
      const stored = await store.put({ organizationId, fileName: randomUUID(), contentType: "text/plain", bytes: Buffer.from(file.content) });
      key = stored.storageKey;
      if (!store.getBounded || sourceRevisionDigest(await store.getBounded(key, MAX_PARAMETER_SOURCE_BYTES)) !== file.checksum.slice(7)) stale();
    }
    if (!key) stale();
    await insertFileVersion(tx, { id: file.fileVersionId, fileId: file.fileId, versionNumber: 0, storageKey: key,
      checksum: file.checksum, sizeBytes: file.sizeBytes, attribution, origin: file.previousFileVersionId ? "writeback" : "upload" });
    if (active.has(final.sourceName) && !/\.(h|hpp)$/iu.test(file.sourceName)) {
      await ingestDtsFileVersion(tx, file.fileVersionId, file.content, resolved?.preprocessing?.originalDocuments.get(final.sourceName), nodePaths);
    }
    const changed = await tx.query(`update public.project_parameter_files set current_version_id=$1,config_set_id=$2,
      config_set_role=$3,config_set_sort_order=$4,updated_at=now() where id=$5 and organization_id=$6 and project_id=$7
      and config_set_id is not distinct from $8::text and current_version_id is not distinct from $9::text`,
      [file.fileVersionId, scope.configSetId, final.role === "include" ? "misc" : final.role, final.sortOrder, file.fileId,
        organizationId, scope.projectId, file.previousFileVersionId ? scope.configSetId : null, file.previousFileVersionId]);
    if (changed.rowCount !== 1) stale();
  }
  for (const file of draft.removed) {
    await assertProjectSourceWritable(tx, file.fileId);
    const changed = await tx.query(`update public.project_parameter_files set config_set_id=null,updated_at=now()
      where organization_id=$1 and project_id=$2 and config_set_id=$3 and id=$4 and current_version_id=$5`,
      [organizationId, scope.projectId, scope.configSetId, file.fileId, file.fileVersionId]);
    if (changed.rowCount !== 1) stale();
  }
  const cleared = await tx.query(`update public.dts_config_set set project_source_draft=null,project_source_draft_generation=project_source_draft_generation+1
    where organization_id=$1 and project_id=$2 and id=$3 and project_source_draft->>'id'=$4`,
    [organizationId, scope.projectId, scope.configSetId, draft.draftId]);
  if (cleared.rowCount !== 1) stale();
}
