import type { Database } from "../../../shared/database/client";
import { ApiError } from "../../../shared/http/errors";
import { asAuditTx, writeAuditEventInTx } from "../../audit/auditedWrite";
import { createUserInvocation } from "../../auth/trustedInvocation";
import type { AuthContext } from "../../auth/types";
import type { ObjectStore } from "../../logs/objectStore";
import { canAdminParameters } from "../../parameter-kernel/policy";
import { lockOrganizationModuleRecognition } from "../../parameter-modules/recognitionSettings";
import { getConfigRevisionById, getLatestConfigRevision } from "../../parameter-topology/repository";
import { parameterInvocation, parameterOrganizationId } from "../../parameters/operatingScope";
import { produceDtsReviewEvidenceInTransaction } from "./dtsProducer";

export async function discoverDtsDrivers(db: Database, storage: ObjectStore, auth: AuthContext,
  input: { projectId: string; configSetId: string; revisionId: string }, requestId: string) {
  if (!canAdminParameters(auth)) throw new ApiError("FORBIDDEN", "Parameter admin permission is required.");
  const organizationId = parameterOrganizationId(auth);
  return db.transaction(async tx => {
    await lockOrganizationModuleRecognition(tx, organizationId);
    const configSet = await tx.query(`select id from public.dts_config_set
      where organization_id=$1 and project_id=$2 and id=$3 for update`, [organizationId, input.projectId, input.configSetId]);
    if (!configSet.rowCount || !await getConfigRevisionById(tx, { organizationId, ...input })) {
      throw new ApiError("NOT_FOUND", "当前项目配置中没有此修订。");
    }
    const head = await getLatestConfigRevision(tx, { organizationId, ...input });
    if (head?.id !== input.revisionId || !["resolved", "needs_mapping", "validated", "validation_failed", "compiled", "pending_approval"].includes(head.status)) {
      throw new ApiError("CONFLICT", "配置修订已更新或尚未解析，请刷新后重试。");
    }
    const result = await produceDtsReviewEvidenceInTransaction(tx, db, storage, auth, head.id, "discover");
    if (result.newEvidenceCount) {
      await writeAuditEventInTx(asAuditTx(tx), parameterInvocation(auth) ?? createUserInvocation(auth), { requestId }, {
        app: "parameter-governance", kind: "dts-driver-discovery", action: "dts-driver-discovery", severity: "Medium",
        projectId: input.projectId, targetType: "dts-config-revision", targetId: head.id,
        metadata: { configSetId: input.configSetId, ...result },
      });
    }
    return result;
  });
}
