import { describe, expect, it } from "vitest";
import { createUserInvocation } from "../../auth/trustedInvocation";
import { createSourceAdminFixture } from "../../parameter-files/sourceAdministration.testHelpers";
import { getManagedPage, getTopology } from "../../parameter-topology/service";
import { listDriverDefaults } from "./driverDefaults";

describe("enabled driver defaults", () => {
  it("pages real sources first and selects only reachable, registered, missing properties per instance", async () => {
    const fixture = await createSourceAdminFixture("driver-defaults", createUserInvocation, {
      sourceText: `/dts-v1/;
        /include/ "base.dtsi"
        / {
          main { compatible = "acme,power"; status = "ok"; };
          spare { compatible = "acme,power"; };
          disabled { compatible = "acme,power"; status = "disabled"; };
          bus { status = "disabled"; child { compatible = "acme,power"; status = "okay"; }; };
          unrelated { compatible = "acme,other"; };
        };`,
      includes: [{ fileName: "base.dtsi", content: '/ { inherited { compatible = "acme,power"; iin_max = <0>; }; };' }]
    });
    try {
      const { api, auth, organizationId, projectId, configSetId } = fixture;
      const scope = { organizationId, projectId, configSetId };
      const defaults = await listDriverDefaults(api, scope);
      expect(defaults.map(row => row.node_path)).toEqual(["/main","/spare"]);
      const [first, second] = defaults;
      expect(first!.binding_id).not.toBe(second!.binding_id);
      expect(await listDriverDefaults(api, { ...scope, reloadOnly: true })).toEqual([]);
      expect(await listDriverDefaults(api, { ...scope, organizationId: "wrong" })).toEqual([]);
      expect(await listDriverDefaults(api, { ...scope, projectId: "wrong" })).toEqual([]);
      expect(await listDriverDefaults(api, { ...scope, revisionId: "wrong" })).toEqual([]);
      expect(await listDriverDefaults(api, { ...scope, bindingIds: [first!.binding_id], logicalNodeId: second!.logical_node_id })).toEqual([]);
      const page = (offset: number, limit: number) => getManagedPage(api, auth, { projectId, configSetId, revisionId: "current", offset, limit });
      const firstPage = await page(0, 2);
      expect(firstPage.total).toBe(3);
      expect(firstPage.bindings).toMatchObject([
        { locator: "/inherited", rawValue: "<0>" },
        { id: first!.binding_id, locator: "/main", propertyKey: "iin_max", usesDriverDefault: true, rawValue: "" }
      ]);
      expect(firstPage.bindings[1]).not.toHaveProperty("currentValueId");
      expect((await page(1, 1)).bindings).toEqual(firstPage.bindings.slice(1));
      const lastPage = await page(2, 2);
      expect(lastPage.bindings.map(item => item.id)).toEqual([second!.binding_id]);
      expect(lastPage.tree.nodes.map(node => node.locator)).toEqual(["/", "/spare"]);
      expect((await page(3, 2)).bindings).toEqual([]);
      const full = await getTopology(api, auth, { projectId, configSetId, revisionId: "current", view: "effective", scope: "managed" });
      expect(full.nodes).toMatchObject([{ locator: "/" }, { locator: "/inherited" }, { locator: "/main", effects: [] }, { locator: "/spare", effects: [] }]);
    } finally { await fixture.close(); }
  }, 120_000);
});
