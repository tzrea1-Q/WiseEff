import { randomUUID } from "node:crypto";
import type { Database } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import { asAuditTx, writeTrustedAuditEventInTx } from "../audit/auditedWrite";
import { requireActiveOrganization } from "../auth/organizationLifecycle";
import { trustedDomainAttribution } from "../auth/trustedInvocation";
import type { AuthContext } from "../auth/types";
import type { ObjectStore } from "../logs/objectStore";
import { lockOrganizationModuleRecognition } from "../parameter-modules/recognitionLock";
import { parameterOrganizationId } from "../parameters/operatingScope";
import { requireCanonicalUserInvocation, type CanonicalSourceSecurityContext } from "./canonicalSource";
import { withCanonicalSourceAttemptTransaction } from "./canonicalSourceAttemptTransaction";
import { MAX_PARAMETER_SOURCE_BYTES } from "./jsonSource";
import { assertLegacySourceMutationAllowed, insertFileVersion } from "./repository";
import { requireCurrentSourceAdministrator, sourceRevisionDigest } from "./sourceRevisionService";
import { rethrowSourceTransactionError } from "./sourceVersion";

type SourceEdit = {
  projectId: string;
  configSetId: string;
  fileId: string;
  expectedVersionId: string;
  sourceText: string;
  reason: string;
  clientMutationId: string;
};
type SavedVersion = { fileId: string; fileVersionId: string };

/** Save private source bytes while a configuration is still being assembled. */
export async function saveInitialConfigurationSource(db: Database, objectStore: ObjectStore, auth: AuthContext,
  input: SourceEdit, security: CanonicalSourceSecurityContext): Promise<SavedVersion> {
  const { projectId, configSetId, fileId, expectedVersionId, reason, clientMutationId } = input;
  const invocation = await requireCanonicalUserInvocation(auth, security, {
    projectId, operation: "initial configuration source edit", targetType: "project-parameter-file", targetId: fileId
  });
  if (!reason.trim() || !clientMutationId.trim() || clientMutationId.length > 160) {
    throw new ApiError("VALIDATION_FAILED", "请提供修改原因和有效的操作编号。");
  }
  if (Buffer.byteLength(input.sourceText, "utf8") > MAX_PARAMETER_SOURCE_BYTES) {
    throw new ApiError("VALIDATION_FAILED", "源码超过 2 MiB 大小限制。");
  }
  const bytes = Buffer.from(input.sourceText, "utf8");
  if (bytes.toString("utf8") !== input.sourceText) throw new ApiError("VALIDATION_FAILED", "源码必须是完整的 UTF-8 文本。");
  const organizationId = parameterOrganizationId(auth);
  const mutationDigest = sourceRevisionDigest([configSetId, fileId, expectedVersionId, sourceRevisionDigest(bytes), reason]);
  try {
    return await withCanonicalSourceAttemptTransaction(db, objectStore, async (tx, attempt) => {
      await requireActiveOrganization(tx, organizationId, true);
      await requireCurrentSourceAdministrator(tx, auth, projectId);
      // Existing upload and first-revision writers take this lock before locking the configuration and files.
      await lockOrganizationModuleRecognition(tx, organizationId);
      const receipt = (await tx.query<{ metadata: { mutationDigest: string; result: SavedVersion } }>(
        `select metadata from public.audit_events
         where organization_id=$1 and project_id=$2 and actor_user_id=$3 and kind='initial-configuration-source'
           and action='save' and metadata->>'clientMutationId'=$4`, [organizationId, projectId, auth.user.id, clientMutationId]
      )).rows[0];
      if (receipt) {
        if (receipt.metadata.mutationDigest !== mutationDigest) throw new ApiError("CONFLICT", "此操作编号已用于其他修改。");
        return receipt.metadata.result;
      }
      const set = await tx.query("select id from public.dts_config_set where organization_id=$1 and project_id=$2 and id=$3 for update",
        [organizationId, projectId, configSetId]);
      if (!set.rows.length) throw new ApiError("NOT_FOUND", "目标配置不存在或不属于当前项目。");
      const file = (await tx.query<{ current_version_id: string | null }>(
        `select current_version_id from public.project_parameter_files
         where organization_id=$1 and project_id=$2 and config_set_id=$3 and id=$4 and format='dts' for update`,
        [organizationId, projectId, configSetId, fileId]
      )).rows[0];
      if (!file) throw new ApiError("NOT_FOUND", "当前配置中找不到该 DTS 文件。");
      const history = await tx.query("select 1 from public.dts_config_revisions where config_set_id=$1 limit 1", [configSetId]);
      if (history.rows.length) throw new ApiError("CONFLICT", "此配置已有修订，请刷新后通过源码修订流程保存。");
      await assertLegacySourceMutationAllowed(tx, fileId);
      if (file.current_version_id !== expectedVersionId) throw new ApiError("CONFLICT", "源码版本已变化，请刷新后重新核对修改。");

      const versionId = randomUUID();
      const stored = await attempt.objectStore.put({ organizationId, fileName: versionId, contentType: "text/plain", bytes });
      // The complete include graph may not exist yet. Only initialization builds the effective configuration.
      await insertFileVersion(tx, { id: versionId, fileId, versionNumber: 0, origin: "writeback", parsedIndex: {},
        storageKey: stored.storageKey, checksum: stored.checksumSha256, sizeBytes: stored.fileSizeBytes,
        attribution: trustedDomainAttribution(invocation) });
      const changed = await tx.query("update public.project_parameter_files set current_version_id=$2, updated_at=now() where id=$1 and current_version_id=$3",
        [fileId, versionId, expectedVersionId]);
      if (changed.rowCount !== 1) throw new ApiError("CONFLICT", "源码版本已变化，请刷新后重新核对修改。");
      const result = { fileId, fileVersionId: versionId };
      await writeTrustedAuditEventInTx(asAuditTx(tx), { invocation, app: "parameters", kind: "initial-configuration-source", action: "save",
        severity: "Medium", projectId, targetType: "project-parameter-file", targetId: fileId, traceId: security.requestId,
        metadata: { configSetId, expectedVersionId, reason, clientMutationId, mutationDigest, result } });
      return result;
    });
  } catch (error) { rethrowSourceTransactionError(error); }
}
