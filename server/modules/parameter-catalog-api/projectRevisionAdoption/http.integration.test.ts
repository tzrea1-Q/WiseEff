import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { z } from "zod";
import { getRootPostgresPool } from "../../../shared/database/client";
import { createRouter } from "../../../shared/http/router";
import { createHttpServer } from "../../../shared/http/server";
import { requestJson } from "../../../test/testClient";
import { makeTestAuthContext } from "../../../testing/authContext";
import { publishReloadDefinitionSuccessor, reloadDefinitionFixtureBundle } from "../../../testing/parameterCatalog/reloadDefinition";
import { createUserInvocation } from "../../auth/trustedInvocation";
import { projectRevisionAdoptionPreviewResponseSchema, type projectRevisionAdoptionApplyRequestSchema } from "../../contracts/dtoSchemas/projectRevisionAdoption";
import { readProjectProtectedParameters } from "../../parameter-bindings/adapters";
import { listCatalogBindingRowsForProject } from "../../parameter-bindings/catalogProjectValueSync";
import { readManagedTopologyProperties } from "../../parameter-bindings/queries/managedTopology";
import { loadOwnedProjectValueSourcePin } from "../../parameter-bindings/values";
import { createSourceAdminFixture } from "../../parameter-files/sourceAdministration.testHelpers";
import { registerParameterCatalogApi } from "../productionWire";

type Target = z.infer<typeof projectRevisionAdoptionApplyRequestSchema>["targets"][number];
type Preview = z.infer<typeof projectRevisionAdoptionPreviewResponseSchema>;
function target(row: Preview["items"][number]): Target {
  const { bindingId, definitionId, fromRevisionId, toRevisionId, currentValueId, sourcePinId } = row;
  if (!sourcePinId) throw new Error("Expected a real source-backed parameter");
  return { bindingId, definitionId, fromRevisionId, toRevisionId, currentValueId, sourcePinId };
}

const source = `/dts-v1/;
/ {
  first { compatible = "acme,power"; iin_max = <10>; };
  second { compatible = "acme,power"; iin_max = <20>; };
  third { compatible = "acme,power"; iin_max = <30>; };
};`;
const change = { supportsDtsHotReload: true, unit: "A", valueSchema: { type: "integer", minimum: 15 } };
type Fixture = Awaited<ReturnType<typeof createSourceAdminFixture>>;

describe("project administrator definition revision adoption over production HTTP", { timeout: 120_000 }, () => {
  let f: Fixture;
  let published: Awaited<ReturnType<typeof publishReloadDefinitionSuccessor>>;
  const endpoint = (projectId = f.projectId) => `/api/v2/projects/${projectId}/definition-revision-adoptions`;
  const server = (auth = f.auth) => {
    const router = createRouter();
    registerParameterCatalogApi(router, { db: f.api, objectStore: f.storage, resolveAuth: () => auth });
    return createHttpServer(router);
  };
  async function preview(query = "") {
    const response = await requestJson(server(), `${endpoint()}/preview${query}`);
    expect(response.status, response.bodyText).toBe(200);
    const body = projectRevisionAdoptionPreviewResponseSchema.parse(response.body);
    if (!body.catalogReleaseId) throw new Error("Expected a published catalog");
    return { ...body, catalogReleaseId: body.catalogReleaseId };
  }
  const apply = (catalogReleaseId: string, targets: Target[], auth = f.auth, projectId = f.projectId) =>
    requestJson<{ item: { adopted: number; replayed: boolean } }>(server(auth), `${endpoint(projectId)}/apply`, {
      method: "POST", body: JSON.stringify({ catalogReleaseId, targets }),
    });
  const list = () => listCatalogBindingRowsForProject(f.api, f.auth, { projectId: f.projectId });
  const protectedParameters = () => readProjectProtectedParameters(getRootPostgresPool(f.api)!, {
    invocation: createUserInvocation(f.auth), projectId: f.projectId,
  });
  beforeEach(async () => {
    f = await createSourceAdminFixture("adoptionhttp", createUserInvocation, { sourceText: source });
    published = await publishReloadDefinitionSuccessor(getRootPostgresPool(f.db)!, reloadDefinitionFixtureBundle(false), change);
  });
  afterEach(async () => { await f?.close(); });

  it("validates each current value, adopts only selected compatible bindings and preserves ordinary reads and historical sources", async () => {
    const before = await list();
    const low = before.find(row => row.rawValue === "<10>")!;
    const medium = before.find(row => row.rawValue === "<20>")!;
    const high = before.find(row => row.rawValue === "<30>")!;
    const scope = { organizationId: f.organizationId, projectId: f.projectId, bindingId: medium.id };
    const oldSource = await loadOwnedProjectValueSourcePin(f.api, { ...scope, projectValueId: medium.currentValueId });
    const page = await preview();
    expect(page.items).toHaveLength(3);
    const firstPage = await preview("?limit=2&search=iin_max");
    expect(firstPage.items).toHaveLength(2);
    expect(firstPage.nextCursor).toBeTruthy();
    const secondPage = await preview(`?limit=2&search=iin_max&after=${encodeURIComponent(firstPage.nextCursor!)}`);
    expect([...firstPage.items, ...secondPage.items].map(row => row.bindingId)).toEqual(page.items.map(row => row.bindingId));
    expect((await preview("?search=another-driver")).items).toEqual([]);
    const lookup = (bindingId: string) => page.items.find(row => row.bindingId === bindingId)!;
    expect(lookup(low.id).blockReason).toBeTruthy();
    for (const binding of [medium, high]) {
      expect(lookup(binding.id)).toMatchObject({ blockReason: null, unitBefore: "mA", unitAfter: "A", toRevisionId: published.revisionId });
      expect(lookup(binding.id).changedFields).toEqual(expect.arrayContaining(["unit", "valueSchema"]));
    }
    const selected = target(lookup(medium.id));
    expect(lookup(medium.id).changes).toContainEqual({ field: "unit", before: "mA", after: "A" });
    const refused = await apply(page.catalogReleaseId, [selected, target(lookup(low.id))]);
    expect(refused.status, refused.bodyText).toBe(409);
    expect(await list()).toEqual(before);

    const confirmed = await apply(page.catalogReleaseId, [selected]);
    expect(confirmed.status, confirmed.bodyText).toBe(200);
    expect(confirmed.body.item).toMatchObject({ adopted: 1, replayed: false });
    const after = await list();
    const moved = after.find(row => row.id === medium.id)!;
    expect(moved).toMatchObject({ effectiveRevisionId: published.revisionId, rawValue: "<20>" });
    expect(moved.currentValueId).not.toBe(medium.currentValueId);
    for (const retained of [high, low]) {
      expect(after.find(row => row.id === retained.id)).toMatchObject({
        effectiveRevisionId: retained.effectiveRevisionId, currentValueId: retained.currentValueId,
      });
    }
    expect((await protectedParameters()).find(row => row.pin.bindingId === medium.id)?.pin)
      .toMatchObject({ currentValueId: moved.currentValueId, definitionRevisionId: published.revisionId });
    expect(await loadOwnedProjectValueSourcePin(f.api, { ...scope, projectValueId: medium.currentValueId })).toEqual(oldSource);
    const newSource = await loadOwnedProjectValueSourcePin(f.api, { ...scope, projectValueId: moved.currentValueId });
    expect(newSource).toMatchObject({ configRevisionId: oldSource!.configRevisionId, fileVersionId: oldSource!.fileVersionId,
      sourceOccurrenceId: oldSource!.sourceOccurrenceId, locator: oldSource!.locator });
    expect(newSource!.sourcePinId).not.toBe(oldSource!.sourcePinId);
    const topologyScope = { ...scope, configSetId: f.configSetId, revisionId: oldSource!.configRevisionId };
    const historical = await readManagedTopologyProperties(f.api, { ...topologyScope, current: false });
    expect(historical).toHaveLength(3);
    expect(historical.find(row => row.bindingId === medium.id)).toMatchObject({ pinId: oldSource!.sourcePinId, projectValueId: medium.currentValueId });
    const replay = await apply(page.catalogReleaseId, [selected]);
    expect(replay.status, replay.bodyText).toBe(200);
    expect(replay.body.item.replayed).toBe(true);
    const partialReplay = await apply(page.catalogReleaseId, [selected, target(lookup(high.id))]);
    expect(partialReplay.status, partialReplay.bodyText).toBe(409);
    expect(await list()).toEqual(after);

    await publishReloadDefinitionSuccessor(getRootPostgresPool(f.db)!, published.bundle, { ...change, valueSchema: { type: "string" } });
    const stale = await apply(page.catalogReleaseId, [target(lookup(high.id))]);
    expect(stale.status, stale.bodyText).toBe(409);
    const incompatible = await preview();
    expect(incompatible.items).toHaveLength(3);
    expect(incompatible.items.every(row => row.blockReason !== null)).toBe(true);
    const rejected = await apply(incompatible.catalogReleaseId, [target(incompatible.items[0]!)]);
    expect(rejected.status, rejected.bodyText).toBe(409);
    expect((await list()).map(row => row.currentValueId)).toEqual(after.map(row => row.currentValueId));
  });

  it("rejects a project participant and cross-organization project selection on preview and apply", async () => {
    const before = await list();
    const page = await preview();
    const selected = target(page.items.find(row => row.blockReason === null)!);
    const memberId = "adoption-member";
    await f.db.query("insert into users(id,organization_id,name,title,is_active) values ($1,$2,'Editor','Engineer',true)", [memberId,f.organizationId]);
    await f.db.query("insert into user_role_bindings(id,user_id,organization_id,project_id,role_id) values ('adoption-role',$1,$2,$3,'software-user')", [memberId,f.organizationId,f.projectId]);
    const member = makeTestAuthContext({ userId: memberId, organizationId: f.organizationId,
      roles: [{ projectId: f.projectId, roleId: "software-user" }] });
    expect((await requestJson(server(member), `${endpoint()}/preview`)).status).toBe(403);
    expect((await apply(page.catalogReleaseId, [selected], member)).status).toBe(403);
    await f.db.query("insert into projects(id,organization_id,name,code) values ('adoption-sibling-project',$1,'Sibling project','SIBLING')", [f.organizationId]);
    const sibling = await requestJson<Preview>(server(), `${endpoint("adoption-sibling-project")}/preview`);
    expect(sibling.status, sibling.bodyText).toBe(200);
    expect(sibling.body.items).toEqual([]);
    expect((await apply(page.catalogReleaseId, [selected], f.auth, "adoption-sibling-project")).status).toBe(409);
    await f.db.query("insert into organizations(id,name) values ('adoption-foreign','Other organization')");
    await f.db.query("insert into projects(id,organization_id,name,code) values ('adoption-foreign-project','adoption-foreign','Other project','FOREIGN')");
    expect((await requestJson(server(), `${endpoint("adoption-foreign-project")}/preview`)).status).toBe(404);
    expect((await apply(page.catalogReleaseId, [selected], f.auth, "adoption-foreign-project")).status).toBe(404);
    expect(await list()).toEqual(before);
  });

  it("requires a fresh preview when the project's current source changes behind an open selection", async () => {
    const page = await preview();
    const selected = page.items.filter(row => row.blockReason === null).map(target);
    const edit = await f.stage(source.replace("<20>", "<12>"), "edit-behind-preview");
    await edit.apply();
    const afterEdit = await list();
    const rebound = afterEdit.find(row => row.rawValue === "<12>")!;
    expect(rebound).toBeDefined();
    const stale = await apply(page.catalogReleaseId, selected);
    expect(stale.status, stale.bodyText).toBe(409);
    expect(await list()).toEqual(afterEdit);
    const refreshed = await preview();
    const nowIncompatible = refreshed.items.find(row => row.bindingId === rebound.id)!;
    expect(nowIncompatible.currentValueId).toBe(rebound.currentValueId);
    expect(nowIncompatible.blockReason).toBeTruthy();
  });

  it("rolls back the entire selection and its replay receipt on a late second history event failure", async () => {
    const page = await preview();
    const targets = page.items.filter(row => row.blockReason === null).map(target);
    expect(targets).toHaveLength(2);
    const before = await list();
    await f.db.query(`create function public.refuse_second_adoption_event() returns trigger language plpgsql as $$
      begin
        if new.reason='reviewed-dts-definition-adoption' and exists (
          select 1 from parameter_catalog.binding_history_events where reason=new.reason
        ) then raise exception 'controlled late adoption failure'; end if;
        return new;
      end $$`);
    await f.db.query(`create trigger refuse_second_adoption_event before insert on parameter_catalog.binding_history_events
      for each row execute function public.refuse_second_adoption_event()`);
    const failed = await apply(page.catalogReleaseId, targets);
    expect(failed.status, failed.bodyText).toBe(500);
    expect(await list()).toEqual(before);
    expect((await f.db.query("select id from parameter_catalog.binding_history_events where reason='reviewed-dts-definition-adoption'")).rows).toEqual([]);
    await f.db.query("drop trigger refuse_second_adoption_event on parameter_catalog.binding_history_events");
    const retried = await apply(page.catalogReleaseId, targets);
    expect(retried.status, retried.bodyText).toBe(200);
    expect(retried.body.item).toMatchObject({ adopted: 2, replayed: false });
  });
});
