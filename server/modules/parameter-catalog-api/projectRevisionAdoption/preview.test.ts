import { expect, it } from "vitest";
import { createDatabase } from "../../../shared/database/client";
import { rawTextToPayload } from "../../parameter-bindings/catalogProjectValueSync";
import { reviewItems } from "./preview";

it("reviews canonical empty DTS ranges and rejects a null payload on ordinary properties", async () => {
  const keys = ["ranges", "dma-ranges", "other"];
  const sharedDescription = "x".repeat(1500);
  const db = createDatabase({ query: async <Row>() => ({
    rows: keys.map(binding_id => ({ binding_id, block_reason: null })) as Row[], rowCount: keys.length,
  }) });
  const rows = keys.map(propertyKey => ({
    bindingId: propertyKey, definitionId: "definition", subjectName: "driver", propertyKey,
    fromRevisionId: "rev1", toRevisionId: "rev2", fromRevisionNumber: 1, toRevisionNumber: 2,
    currentValueId: "value", sourcePinId: "pin", nodePath: "/node",
    previous: { valueSchema: {}, documentation: sharedDescription + "old" },
    successor: { valueSchema: { type: "null" }, documentation: sharedDescription + "new" }, payload: rawTextToPayload("ranges", ""),
  }));
  const reviewed = await reviewItems(db, { organizationId: "org", projectId: "project", actorId: "actor" }, "release", rows);
  expect(reviewed.slice(0, 2)).toEqual([
    expect.objectContaining({ propertyKey: "ranges", currentValue: "空属性", blockReason: null }),
    expect.objectContaining({ propertyKey: "dma-ranges", currentValue: "空属性", blockReason: null }),
  ]);
  expect(reviewed[2]?.blockReason).toBeTruthy();
  expect(reviewed[0]?.changes.find(change => change.field === "documentation")).toEqual({
    field: "documentation", before: sharedDescription + "old", after: sharedDescription + "new",
  });
});
