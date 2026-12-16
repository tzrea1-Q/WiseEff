import { describe, expect, it } from "vitest";

import type { ConfigRevisionSummary } from "@/domain/parameter-topology/types";
import { resolveWorkbenchRevisions } from "./useWorkbenchSelection";

function revision(
  revisionNumber: number,
  status: ConfigRevisionSummary["status"],
  configSetId = "product"
): ConfigRevisionSummary {
  return { id: `${configSetId}-${revisionNumber}`, configSetId, revisionNumber, status, createdAt: "2026-01-01" };
}

describe("resolveWorkbenchRevisions", () => {
  it("keeps inspection and editing scoped to the selected configuration in an unordered list", () => {
    const failed = revision(5, "validation_failed");
    const editable = revision(4, "pending_approval");
    const revisions = Object.freeze([
      revision(1, "compiled"), revision(7, "validated", "other"), failed,
      revision(6, "resolving"), editable, revision(3, "resolved")
    ]);
    expect(resolveWorkbenchRevisions(revisions, "product")).toEqual({
      hasListedRevisions: true, latestRevision: failed, editableRevision: editable
    });
  });

  it("distinguishes an in-progress revision from an empty configuration", () => {
    const revisions = [revision(1, "resolving")];
    expect(resolveWorkbenchRevisions(revisions, "product")).toEqual({
      hasListedRevisions: true, latestRevision: undefined, editableRevision: undefined
    });
    expect(resolveWorkbenchRevisions(revisions, "other").hasListedRevisions).toBe(false);
    expect(resolveWorkbenchRevisions(revisions).hasListedRevisions).toBe(false);
  });

  it("retains the first equally numbered revision returned by the repository", () => {
    const first = revision(2, "validated");
    const second = { ...first, id: "duplicate" };
    const result = resolveWorkbenchRevisions([first, second], "product");
    expect(result.latestRevision).toBe(first);
    expect(result.editableRevision).toBe(first);
  });
});
