import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestAuthContext } from "../../testing/authContext";
import { retireDriverSourceFixture } from "../../testing/parameterCatalog/driverSource";
import { getRootPostgresPool } from "../../shared/database/client";
import { loadPublishedCatalog } from "../parameter-bindings/catalogProjectValueSync";
import { EFFECTIVE_TOPOLOGY_VIEW } from "../../../src/domain/parameter-topology/types";
import { createUserInvocation } from "../auth/trustedInvocation";
import { createSourceAdminFixture, sourceAdminText } from "../parameter-files/sourceAdministration.testHelpers";
import { ingestConfigRevision } from "./ingestService";
import { getManagedPage, getTopology } from "./service";
import type { ConfigRevisionManifest } from "./types";

const hardware = `
/ {
  bus {
    status = "disabled";
    charger: primary { compatible = "acme,power"; iin_max = <12>; unmanaged-calibration = <7>; };
  };
  backup { compatible = "acme,power"; iin_max = <24>; };
  unrelated { compatible = "other,part"; iin_max = <96>; };
};
`;
const board = '/dts-v1/;\n/include/ "hardware.dtsi"\n/ { model = "topology test"; compatible = "test,board"; };\n&charger { iin_max = <36>; };\n';

describe("managed DTS topology (PostgreSQL API role)", () => {
  let fixture: Awaited<ReturnType<typeof createSourceAdminFixture>>;
  const read = async (revisionId: string, logicalNodeId?: string) => {
    const result = await getTopology(fixture.api, fixture.auth, { projectId: fixture.projectId,
      configSetId: fixture.configSetId, revisionId, view: EFFECTIVE_TOPOLOGY_VIEW, scope: "managed", logicalNodeId });
    if (result.view !== EFFECTIVE_TOPOLOGY_VIEW) throw new Error("Expected effective topology.");
    if (!logicalNodeId) {
      const page = await getManagedPage(fixture.api, fixture.auth, { projectId: fixture.projectId,
        configSetId: fixture.configSetId, revisionId, offset: 0, limit: 100 });
      expect(page.tree.nodes).toEqual(result.nodes);
      expect(page.total).toBe(result.nodes.flatMap(node => node.effects).length);
      expect(page.bindings).toHaveLength(page.total);
    }
    return result;
  };
  beforeAll(async () => {
    fixture = await createSourceAdminFixture("managed-tree", createUserInvocation, {
      sourceText: board, includes: [{ fileName: "hardware.dtsi", content: hardware }]
    });
  }, 120_000);
  afterAll(async () => { await fixture?.close(); });

  it("projects both instances, ancestor status and winners, then reads only selected property chains", async () => {
    const summary = await read("current");
    expect(summary).toMatchObject({ primaryDtsSource: { sourceName: "board.dts", versionNumber: 1 } });
    expect(summary.nodes.map(node => node.locator), JSON.stringify(summary.diagnostics)).toEqual(["/", "/backup", "/bus", "/bus/primary"]);
    const primary = summary.nodes.find(node => node.locator === "/bus/primary")!;
    const bus = summary.nodes.find(node => node.locator === "/bus")!;
    expect(bus.effects).toEqual([]);
    expect(primary.enablement).toMatchObject({ reachable: false, blockingAncestorId: bus.logicalNodeId });
    expect(primary.effects).toMatchObject([{ propertyName: "iin_max", valueText: "<36>",
      source: { sourceName: "board.dts", startLine: 4, nodePath: expect.stringContaining("charger") } }]);
    expect(summary.nodes.find(node => node.locator === "/backup")!.effects).toMatchObject([
      { propertyName: "iin_max", valueText: "<24>", source: { sourceName: "hardware.dtsi" } }
    ]);

    const detail = await read(summary.revisionId, primary.logicalNodeId);
    expect(detail.nodes).toHaveLength(1);
    expect(detail.nodes[0]!.enablement).toEqual(primary.enablement);
    expect(detail.nodes[0]!.effects.map(effect => [effect.propertyName, effect.valueText, effect.source?.sourceName]))
      .toEqual([["iin_max", "<12>", "hardware.dtsi"], ["iin_max", "<36>", "board.dts"]]);
    expect((await read(summary.revisionId, bus.logicalNodeId)).nodes).toEqual([bus]);
    const full = await getTopology(fixture.api, fixture.auth, { projectId: fixture.projectId,
      configSetId: fixture.configSetId, revisionId: summary.revisionId, view: EFFECTIVE_TOPOLOGY_VIEW });
    if (full.view !== EFFECTIVE_TOPOLOGY_VIEW) throw new Error("Expected complete effective topology.");
    const unrelated = full.nodes.find(node => node.locator === "/unrelated")!;
    expect(unrelated.effects.some(effect => effect.propertyName === "iin_max")).toBe(true);
    await expect(read(summary.revisionId, unrelated.logicalNodeId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const foreign = makeTestAuthContext({ organizationId: "another-tenant", roles: [{ projectId: null, roleId: "admin" }] });
    for (const [auth, projectId, configSetId] of [
      [foreign, fixture.projectId, fixture.configSetId],
      [fixture.auth, "another-project", fixture.configSetId],
      [fixture.auth, fixture.projectId, "another-set"]
    ] as const) {
      await expect(getTopology(fixture.api, auth, { projectId, configSetId, revisionId: summary.revisionId,
        view: EFFECTIVE_TOPOLOGY_VIEW, scope: "managed", logicalNodeId: primary.logicalNodeId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
  });

  it("re-proves unchanged current pins after ingest, hides retired current bindings and preserves historical pins", async () => {
    const original = await read("current");
    const files = (await fixture.db.query<{ id: string; version: string; name: string }>(
      'select id, current_version_id as version, file_name as name from public.project_parameter_files where project_id = $1',
      [fixture.projectId])).rows;
    const manifest: ConfigRevisionManifest = { organizationId: fixture.organizationId,
      projectId: fixture.projectId, configSetId: fixture.configSetId, entryFile: "board.dts",
      includeSearchPaths: ["."], overlayOrder: [], members: files.map(file => ({
        fileId: file.id, fileVersionId: file.version, fileName: file.name, sourceName: file.name,
        role: file.name === "board.dts" ? "base" : "include", sortOrder: 0, content: file.name === "board.dts" ? board : hardware
      })) };
    const next = await ingestConfigRevision(fixture.db, manifest, fixture.auth, { continuityBaseConfigRevisionId: original.revisionId });
    expect(next.id).not.toBe(original.revisionId);
    const summary = await read("current");
    expect(summary.nodes.map(node => node.logicalNodeId)).toEqual(original.nodes.map(node => node.logicalNodeId));
    // The same file and locator cannot bridge fresh, unreviewed logical IDs.
    const reassigned = await ingestConfigRevision(fixture.db, manifest, fixture.auth);
    expect((await read(reassigned.id)).nodes).toEqual([]);
    const successor = await ingestConfigRevision(fixture.db, manifest, fixture.auth, { continuityBaseConfigRevisionId: next.id });
    expect((await read(next.id)).nodes).toEqual(summary.nodes);
    // These are the persisted facts of a different CPP expansion at the same
    // original span. The read contract compares the semantic AST itself.
    const changed = await fixture.db.transaction(async tx => {
      const revision = await ingestConfigRevision(tx, manifest, fixture.auth, { continuityBaseConfigRevisionId: successor.id });
      const fact = await tx.query(`update public.dts_property_occurrences set ast_json=jsonb_set(
        jsonb_set(ast_json,'{groups,0,0,value}','"48"'),'{groups,0,0,raw}','"48"')
        where config_revision_id=$1 and property_name='iin_max' and raw_text='<36>'`, [revision.id]);
      expect(fact.rowCount).toBe(1);
      return revision;
    });
    const macroSummary = await read(changed.id);
    expect(macroSummary.nodes.map(node => node.locator)).toEqual(["/", "/backup"]);
    const full = await getTopology(fixture.api, fixture.auth, { projectId: fixture.projectId,
      configSetId: fixture.configSetId, revisionId: changed.id, view: EFFECTIVE_TOPOLOGY_VIEW });
    if (full.view !== EFFECTIVE_TOPOLOGY_VIEW) throw new Error("Expected complete effective topology.");
    expect(full.nodes.find(node => node.locator === "/bus/primary")!.effects
      .filter(effect => effect.propertyName === "iin_max").at(-1)!.valueText).toBe("<48>");
    await fixture.db.query("update public.dts_config_revisions set status='validation_failed' where id=$1", [changed.id]);
    expect((await read(successor.id)).nodes.map(node => node.locator)).toEqual(summary.nodes.map(node => node.locator));
    const snapshot = await loadPublishedCatalog(getRootPostgresPool(fixture.db)!);
    expect((await retireDriverSourceFixture(fixture.db, fixture.auth, {
      subjectId: "csub_acme_power", release: snapshot!.release, idempotencyKey: "retire-managed-tree", reason: "Retain historical source"
    })).ok).toBe(true);
    expect((await read(changed.id)).nodes).toEqual([]);
    expect((await read(original.revisionId)).nodes).toEqual(original.nodes);
    expect((await read(next.id)).nodes).toEqual(summary.nodes);
    await expect(read(changed.id, original.nodes.at(-1)!.logicalNodeId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const unreviewed = await ingestConfigRevision(fixture.db, manifest, fixture.auth);
    expect((await read(unreviewed.id)).nodes).toEqual([]);
    expect((await read(changed.id)).nodes).toEqual(macroSummary.nodes);
  });

  it("reads exact old values after a source edit and excludes the new deletion", async () => {
    const f = await createSourceAdminFixture("managed-reopened", createUserInvocation);
    try {
      const values = async (revisionId: string) => {
        const item = await getTopology(f.api, f.auth, { projectId: f.projectId, configSetId: f.configSetId,
          revisionId, view: EFFECTIVE_TOPOLOGY_VIEW, scope: "managed" });
        if (item.view !== EFFECTIVE_TOPOLOGY_VIEW) throw new Error("Expected effective configuration.");
        const page = await getManagedPage(f.api, f.auth, { projectId: f.projectId, configSetId: f.configSetId,
          revisionId, offset: 0, limit: 100 });
        expect(page.tree.nodes).toEqual(item.nodes);
        expect(page.bindings.map(binding => binding.rawValue)).toEqual(item.nodes.flatMap(node => node.effects.map(effect => effect.valueText)));
        return { id: item.revisionId, values: item.nodes.flatMap(node => node.effects.map(effect => effect.valueText)) };
      };
      const first = await values("current");
      const nextText = sourceAdminText.replace("<36>", "<48>");
      await (await f.stage(nextText, "edit-for-reopen")).apply();
      const second = await values("current");
      expect(second.values).toEqual(["<48>"]);
      await expect(f.db.query("update public.dts_config_revisions set status='validation_failed' where id=$1", [second.id]))
        .rejects.toMatchObject({ code: "55000" });
      expect(await values(first.id)).toEqual({ id: first.id, values: ["<36>"] });
      await (await f.stage(nextText.replace("iin_max = <48>;", ""), "delete-reopened-value")).apply();
      expect((await values("current")).values).toEqual([]);
      expect((await values(second.id)).values).toEqual(["<48>"]);
    } finally {
      await f.close();
    }
  }, 90_000);
});
