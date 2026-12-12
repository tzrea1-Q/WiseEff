import type { ParameterInitializationRepository } from "@/application/ports/ParameterInitializationRepository";

export function createMockParameterInitializationRepository(): ParameterInitializationRepository {
  return {
    async previewSnapshot(input) {
      if (!input.primarySourceProjectId) {
        return [];
      }
      const bindingId = `binding-${input.primarySourceProjectId}`;
      if (input.selectedSourceBindingIds?.length && !input.selectedSourceBindingIds.includes(bindingId)) return [];
      return [
        {
          id: `preview-${input.primarySourceProjectId}`,
          sourceProjectId: input.primarySourceProjectId,
          sourceProjectParameterBindingId: bindingId,
          sourceProjectValueId: `value-${input.primarySourceProjectId}`,
          sourceRole: "primary",
          parameterSpecId: "spec-preview",
          parameterSpecVersionId: "spec-version-preview",
          propertyKey: "preview_key",
          moduleId: "module-preview",
          risk: "Medium",
          effectiveValue: null,
          rawValue: "",
          currentValueState: "pending_project_confirmation",
          alternativeSourceBindingIds: [],
          sourceConfigSetId: `config-${input.primarySourceProjectId}`,
          sourceConfigRevisionId: `revision-${input.primarySourceProjectId}`,
          sourceOccurrenceId: `occurrence-${input.primarySourceProjectId}`,
          sourceName: "preview.dts",
          sourceLocatorLabel: "/preview/node@0/preview_key",
          sourceFormat: "dts",
          needsEffectiveValueConfirmation: true
        }
      ];
    }
  };
}
