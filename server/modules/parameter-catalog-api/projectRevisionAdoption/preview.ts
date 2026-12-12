import { isDeepStrictEqual } from "node:util";
import type { Database } from "../../../shared/database/client";
import { ApiError } from "../../../shared/http/errors";
import { readDefinitionContent } from "../../catalog-kernel/runtime/currentSnapshot";
import { payloadToBindingView, rawTextToPayload } from "../../parameter-bindings/catalogProjectValueSync";
import { assertCanonicalValueConstraints } from "../../parameter-bindings/values/service";
import type { ProjectValuePayload } from "../../parameter-bindings/values/types";
import { DefinitionRevisionId, ParameterDefinitionId } from "../../parameter-catalog-contract";

export type Scope = { organizationId: string; projectId: string; actorId: string };
type RevisionDocument = Record<string, unknown>;
type BindingRow = {
  bindingId: string; definitionId: string; propertyKey: string; subjectName: string;
  fromRevisionId: string; toRevisionId: string; fromRevisionNumber: number; toRevisionNumber: number;
  currentValueId: string; sourcePinId: string | null; nodePath: string | null;
  previous: RevisionDocument; successor: RevisionDocument; payload: ProjectValuePayload | null;
};
type Selection = { scope: Scope; releaseId: string; after?: string; limit: number; search?: string; ids?: string[] };

export async function readReviewRows(db: Database, { scope, releaseId, limit, after, search, ids }: Selection) {
  return (await db.query<BindingRow>(`
    select b.id as "bindingId", b.definition_id as "definitionId", d.property_key as "propertyKey",
           subject.canonical_key as "subjectName", previous.id as "fromRevisionId", successor.id as "toRevisionId",
           previous.revision_number::integer as "fromRevisionNumber", successor.revision_number::integer as "toRevisionNumber",
           b.current_value_id as "currentValueId", pin.id as "sourcePinId", logical.node_locator as "nodePath",
           previous.content as previous, successor.content as successor,
           case when v.id is not null and v.value_state='present' then jsonb_build_object('kind',v.value_kind,'value',v.value) end as payload
    from parameter_catalog.current_project_parameter_bindings b
    join parameter_catalog.parameter_definitions d on d.id=b.definition_id and d.subject_id=b.subject_id
    join parameter_catalog.catalog_subjects subject on subject.id=b.subject_id and subject.kind in ('driver','node-type')
    join parameter_catalog.catalog_release_subjects member on member.subject_id=subject.id and member.release_id=$3 and member.lifecycle='active'
    join parameter_catalog.catalog_release_definition_heads h on h.definition_id=d.id and h.release_id=member.release_id
    join parameter_catalog.definition_revisions previous on previous.definition_id=d.id and previous.id=b.effective_revision_id
    join parameter_catalog.definition_revisions successor on successor.definition_id=d.id and successor.id=h.revision_id
    join parameter_catalog.project_parameter_source_occurrences occ on occ.id=b.source_occurrence_id and occ.occurrence_kind='dts'
      and occ.organization_id=b.organization_id and occ.project_id=b.project_id
    left join parameter_catalog.project_parameter_values v on v.id=b.current_value_id and v.definition_id=d.id and v.binding_id=b.id
    left join parameter_catalog.project_value_source_pins pin on pin.project_value_id=v.id and pin.binding_id=b.id and pin.definition_id=d.id
      and pin.organization_id=b.organization_id and pin.project_id=b.project_id and pin.source_occurrence_id=occ.id
      and pin.config_revision_id=v.config_revision_id and pin.format='dts'
    left join public.dts_logical_node_revisions logical on logical.logical_node_id=occ.logical_node_id and logical.config_revision_id=v.config_revision_id
    where b.organization_id=$1 and b.project_id=$2 and b.current_value_id is not null
      and successor.revision_number>previous.revision_number and successor.content->>'lifecycle' in ('active','deprecated')
      and (previous.content - array['id','number','contentDigest','supportsDtsHotReload'])
        <> (successor.content - array['id','number','contentDigest','supportsDtsHotReload'])
      and ($4::text is null or b.id>$4) and ($5::text[] is null or b.id=any($5))
      and ($6::text is null or strpos(lower(d.property_key),lower($6))>0 or strpos(lower(subject.canonical_key),lower($6))>0)
    order by b.id limit $7`, [scope.organizationId,scope.projectId,releaseId,after??null,ids??null,search??null,limit])).rows;
}

const ignored = new Set(["id","number","contentDigest"]);
function display(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : JSON.stringify(value);
}

function currentValueText(propertyKey: string, payload: ProjectValuePayload) {
  // Empty DTS ranges have a canonical JSON null payload. Other presence-only
  // properties are stored as boolean true and must not accept a JSON null.
  if (payload.kind === "json" && payload.value === null && rawTextToPayload(propertyKey, "").kind === "json") return "空属性";
  const view = payloadToBindingView(payload, "dts");
  const text = view.rawValue || (view.typedValue.kind === "boolean" ? "属性存在" : "空属性");
  return text.length <= 1024 ? text : text.slice(0, 1023) + "…";
}

const reasonText: Record<string, string> = {
  "active-project-required": "项目当前不可用。",
  "organization-suspended": "操作组织或管理员所属组织已停用，恢复后可采用修订。",
  "project-revision-source-required": "当前项目值缺少与绑定一致的 DTS 来源。",
  "inactive-organization-registration": "所属主体或驱动在本组织的登记不可用。",
  "pending-project-draft": "当前参数有待处理草稿。",
  "pending-project-review": "配置存在进行中的审核。",
  "publication-frozen": "目录发布处于维护冻结。",
  "suspended-source": "当前来源已暂停管理。",
  "catalog-release-changed": "目录已发布新版本，请刷新预览。",
};

export async function reviewItems(db: Database, scope: Scope, releaseId: string | null, rows: BindingRow[]) {
  const checks = await db.query<{binding_id: string; block_reason: string | null}>(
    "select * from parameter_catalog.preview_reviewed_project_definition_revisions($1,$2,$3,$4,$5::text[])",
    [scope.organizationId,scope.projectId,scope.actorId,releaseId,rows.map(row=>row.bindingId)],
  );
  const reasons = new Map(checks.rows.map(row => [row.binding_id, row.block_reason]));
  return rows.map(({ previous, successor, payload, ...row }) => {
    const keys = [...new Set([...Object.keys(previous), ...Object.keys(successor)])].sort();
    const changes = keys.filter(key => !ignored.has(key) && !isDeepStrictEqual(previous[key], successor[key]))
      .map(field => ({ field, before: display(previous[field]), after: display(successor[field]) }));
    const reason = reasons.get(row.bindingId);
    let blockReason = reason === null ? null : reasonText[reason ?? ""] ?? "绑定或配置状态已变化，请刷新预览。";
    let currentValue: string | null = null;
    if (payload) {
      try {
        currentValue = currentValueText(row.propertyKey, payload);
        assertCanonicalValueConstraints({
          id: DefinitionRevisionId(row.toRevisionId), definitionId: ParameterDefinitionId(row.definitionId),
          content: readDefinitionContent(successor),
        }, payload, true);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        const detail = error.details.constraintMessage;
        blockReason ??= typeof detail === "string" ? `当前项目值不符合目标定义：${detail}` : "当前项目值不符合目标定义或 DTS 格式。";
      }
    } else {
      blockReason ??= "项目缺少可验证的当前值。";
    }
    if (!row.sourcePinId) blockReason ??= reasonText["project-revision-source-required"]!;
    return { ...row, changes, changedFields: changes.map(change => change.field), currentValue,
      unitBefore: display(previous.unit), unitAfter: display(successor.unit), blockReason };
  });
}
