import type { Database } from "../../../shared/database/client";

type RevisionDifference = {
  subjectId: string;
  definitionId: string;
  propertyKey: string;
  projectRevisionId: string;
  catalogRevisionId: string | null;
  projectEnabled: boolean;
  catalogEnabled: boolean;
  bindingCount: number;
  automaticallyAdopted: number;
  reason: "current" | "same-effective-content" | "flag-only" | "other-definition-changes" | "no-newer-catalog-head";
  changedFields: string[];
};

/** Compare published and pinned revisions once per distinct definition/revision pair.
 * A flag-only difference can still be waiting for source or governance prerequisites.
 * This diagnostic never queries project value payloads or invokes the writer.
 */
export function readProjectDefinitionRevisionStatus(db: Database, projectId: string) {
  return db.transaction(async tx => {
    await tx.query("set transaction isolation level repeatable read, read only");
    const project = (await tx.query<{
      organizationId: string; projectStatus: string; catalogReleaseId: string | null; publicationFrozen: boolean | null;
    }>(`select p.organization_id as "organizationId", p.status as "projectStatus",
             state.current_catalog_release_id as "catalogReleaseId", policy.frozen as "publicationFrozen"
        from public.projects p
        left join parameter_catalog.catalog_state state on state.singleton
        left join catalog_publication.publication_freeze policy on policy.singleton
       where p.id = $1`, [projectId])).rows[0];
    if (!project) return null;

    const rows = (await tx.query<RevisionDifference>(`
      with bindings as (
        select b.definition_id, b.effective_revision_id, count(*)::int as bindings,
               count(*) filter (where (b.id, b.effective_revision_id) in (
                 select event.binding_id, event.new_effective_revision_id
                   from parameter_catalog.binding_history_events event
                  where event.reason = 'automatic-dts-definition-adoption'
               ))::int as adopted
          from parameter_catalog.current_project_parameter_bindings b
         where b.organization_id = $1 and b.project_id = $2
         group by b.definition_id, b.effective_revision_id
      )
      select def.subject_id as "subjectId", def.id as "definitionId", def.property_key as "propertyKey",
             old.id as "projectRevisionId", head.id as "catalogRevisionId",
             old.content @> '{"supportsDtsHotReload":true}'::jsonb as "projectEnabled",
             coalesce(head.content @> '{"supportsDtsHotReload":true}'::jsonb, false) as "catalogEnabled",
             b.bindings as "bindingCount", b.adopted as "automaticallyAdopted",
             case when old.id = head.id then 'current'
                  when head.id is null or head.revision_number <= old.revision_number then 'no-newer-catalog-head'
                  when parameter_catalog.is_dts_reload_only_revision(old.content, head.content) then 'flag-only'
                  when cardinality(diff.fields) = 0 then 'same-effective-content'
                  else 'other-definition-changes' end as reason,
             diff.fields as "changedFields"
        from bindings b
        join parameter_catalog.parameter_definitions def on def.id = b.definition_id
        join parameter_catalog.definition_revisions old on old.definition_id = def.id and old.id = b.effective_revision_id
        left join parameter_catalog.catalog_release_definition_heads selected on selected.definition_id = def.id and selected.release_id = $3
        left join parameter_catalog.definition_revisions head on head.definition_id = def.id and head.id = selected.revision_id
        cross join lateral (select array(
          select field from jsonb_object_keys(old.content || head.content) field
           where old.id <> head.id and field not in ('id', 'number', 'contentDigest')
             and case when field = 'supportsDtsHotReload'
                   then (old.content @> '{"supportsDtsHotReload":true}'::jsonb) <> (head.content @> '{"supportsDtsHotReload":true}'::jsonb)
                   else old.content -> field is distinct from head.content -> field end
           order by field
        ) as fields) diff
       order by def.subject_id, def.property_key, old.revision_number`,
    [project.organizationId, projectId, project.catalogReleaseId])).rows;

    const summary = { totalBindings: 0, atPublishedRevision: 0, automaticallyAdoptedAtHead: 0, sameEffectiveContent: 0,
      flagOnlyPending: 0, heldForOtherChanges: 0, noNewerCatalogHead: 0, projectEnabled: 0, catalogEnabled: 0 };
    for (const row of rows) {
      summary.totalBindings += row.bindingCount;
      if (row.projectEnabled) summary.projectEnabled += row.bindingCount;
      if (row.catalogEnabled) summary.catalogEnabled += row.bindingCount;
      switch (row.reason) {
        case "current":
          summary.atPublishedRevision += row.bindingCount;
          summary.automaticallyAdoptedAtHead += row.automaticallyAdopted;
          break;
        case "same-effective-content": summary.sameEffectiveContent += row.bindingCount; break;
        case "flag-only": summary.flagOnlyPending += row.bindingCount; break;
        case "other-definition-changes": summary.heldForOtherChanges += row.bindingCount; break;
        case "no-newer-catalog-head": summary.noNewerCatalogHead += row.bindingCount; break;
      }
    }
    const held = rows.filter(row => row.reason === "other-definition-changes" || row.reason === "no-newer-catalog-head");
    return { kind: "project-definition-revision-status", projectId, ...project, summary, held };
  });
}
