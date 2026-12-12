import { describe, expect, it } from "vitest";

import { patchXiaozeThreadBodySchema } from "../agent/xiaoze/threadSchemas";
import { createLogFileBodySchema } from "../logs/schemas";
import { createProjectBodySchema, saveDraftBodySchema } from "../parameters/schemas";

describe("frontend request payloads against backend request schemas", () => {
  it("accepts a project copy preview containing unassigned parameters and more than 128 members", () => {
    const members = Array.from({ length: 129 }, (_, index) => ({
      fileId: `file-${index}`, fileVersionId: `version-${index}`, checksum: "checksum",
      sourceName: `driver-${index}.dtsi`, format: "dts", sharedVersion: null
    }));
    const request = { name: "Target", code: "NEW", seed: {
      projectName: "Target", projectCode: "NEW", ownerUserId: "owner", sourceProjectIds: ["source"],
      primarySourceProjectId: "source", supplementSourceProjectIds: [], selectedModuleIds: [], selectedRisks: [],
      selectedSourceBindingIds: ["binding"], emptyLibrary: false, notes: "",
      bindingSnapshots: [{ id: "preview", sourceProjectId: "source", sourceRole: "primary", moduleId: "",
        sourceProjectParameterBindingId: "binding", sourceProjectValueId: "value", parameterSpecId: "spec",
        parameterSpecVersionId: "version", propertyKey: "limit", risk: null, effectiveValue: 1, rawValue: "<1>",
        currentValueState: "pending_project_confirmation", alternativeSourceBindingIds: [], needsEffectiveValueConfirmation: false }],
      sourceConfigSnapshots: [{ sourceProjectId: "source", sourceConfigSetId: "set", sourceConfigRevisionId: "revision",
        name: "default", ownership: "private", digest: "a".repeat(64), catalogReleaseId: "release", members }]
    } };
    expect(createProjectBodySchema.parse(request)).toEqual(request);
  });

  it("accepts the log-file upload body the HTTP client sends", () => {
    expect(
      createLogFileBodySchema.parse({
        fileName: "diagnostics.csv",
        contentType: "text/csv",
        contentBase64: Buffer.from("timestamp,message\n1,ok").toString("base64"),
        analysisQuestion: "Why did charging slow?",
        relatedParameterPin: { kind: "canonical-pin", projectId: "project-1", bindingId: "binding-1" }
      }).fileName
    ).toBe("diagnostics.csv");
  });

  it("accepts the parameter draft body the HTTP client sends", () => {
    expect(
      saveDraftBodySchema.parse({
        projectId: "aurora",
        parameterId: "aurora-fast-charge-current",
        targetValue: "3200",
        reason: "Reduce thermal risk."
      }).projectId
    ).toBe("aurora");
  });

  it("accepts the Xiaoze thread title patch body", () => {
    expect(patchXiaozeThreadBodySchema.parse({ title: "charge current" }).title).toBe("charge current");
  });
});
