import { expect, type APIRequestContext } from "playwright/test";
import type { Database } from "../../../server/shared/database/client";
import { catalogPublicationCandidateResponseSchema } from "../../../server/modules/contracts/dtoSchemas/parameterCatalog";
import { catalogJson } from "./catalogBrowser";

// Exercise the storage boundary on demand. Each ancestor is a real, activated
// release whose canonical documents and YAML source contain the example.
export async function growDefinitionRevisionHistory(db: Database, request: APIRequestContext, subjectId: string,
  activate: () => Promise<"claimed" | "idle">) {
  const history = () => db.query<{ id: string; bytes: number; releases: number }>(`
    with recursive ancestors as (
      select a.target_release_id, a.predecessor_release_digest, octet_length(a.artifact_bytes) as bytes
        from catalog_publication.release_artifacts a join parameter_catalog.catalog_state s
          on s.current_catalog_release_id = a.target_release_id
      union all
      select a.target_release_id, a.predecessor_release_digest, octet_length(a.artifact_bytes)
        from catalog_publication.release_artifacts a join ancestors p on p.predecessor_release_digest = a.artifact_digest
    ) select (select current_catalog_release_id from parameter_catalog.catalog_state) as id,
             sum(bytes)::float8 as bytes, count(*)::int as releases from ancestors`);
  let [head] = (await history()).rows;
  const propertyKey = "ancestry_example";
  const content = { valueSchema: { type: "string" }, documentation: "Large catalog history acceptance." };
  const publish = async (change: object) => {
    const headers = { "X-WiseEff-Catalog-Release": head!.id };
    const candidate = await catalogJson(request, "POST", "/api/v2/catalog/publication-candidates",
      { headers, data: { changeSet: [change] } });
    expect(candidate.status, JSON.stringify(candidate.body)).toBe(201);
    const id = catalogPublicationCandidateResponseSchema.parse(candidate.body).item.id;
    const queued = await catalogJson(request, "POST", `/api/v2/catalog/publication-candidates/${id}/publish`,
      { headers, data: { idempotencyKey: id } });
    expect(queued.status, JSON.stringify(queued.body)).toBe(201);
    expect(await activate()).toBe("claimed");
    const [next] = (await history()).rows;
    expect(next!.id).not.toBe(head!.id);
    head = next;
  };
  await publish({ op: "create-definition", subjectId, propertyKey, content: { ...content, displayName: "History" } });
  const { rows: [definition] } = await db.query<{ id: string }>(
    "select id from parameter_catalog.parameter_definitions where property_key=$1 and subject_id=$2", [propertyKey, subjectId]);
  const example = "x".repeat(8 * 1024 * 1024);
  const revise = (displayName: string, examples?: string[]) => publish({
    op: "revise-definition", definitionId: definition!.id, class: "documentation", reason: "Grow active catalog history",
    content: { ...content, displayName, ...(examples ? { examples } : {}) },
  });
  await revise("History sample", [example]);
  while (head!.bytes <= 1024 ** 3) {
    await revise(`History sample ${head!.releases}`);
  }
  // Remove the large sample from the current target, retaining all immutable ancestors.
  await revise("History sample archived", []);
  expect(head!.bytes).toBeGreaterThan(1024 ** 3);
  console.info("active definition revision history", head);
}
