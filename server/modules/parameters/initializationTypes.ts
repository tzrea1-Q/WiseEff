export type InitializationRiskLevel = "High" | "Medium" | "Low";
export type { InitializationConfigSnapshot } from "../../../src/domain/parameters/initializationTypes";
import type { InitializationConfigSnapshot } from "../../../src/domain/parameters/initializationTypes";

export type InitializationSnapshotItemDto = {
  /** Stable id within the preview (not the target binding id). */
  id: string;
  sourceProjectId: string;
  sourceProjectParameterBindingId: string;
  /** Immutable canonical value selected for inheritance; binding id alone is not a source pin. */
  sourceProjectValueId: string;
  sourceRole: "primary" | "supplement";
  parameterSpecId: string;
  parameterSpecVersionId: string;
  propertyKey: string;
  /** Name from the source binding's immutable effective Definition revision. */
  displayName?: string;
  moduleId: string;
  risk: InitializationRiskLevel | null;
  /** Serializable effective value copied from source binding at snapshot time. */
  effectiveValue: unknown;
  rawValue: string;
  currentValueState: "pending_project_confirmation";
  alternativeSourceBindingIds: string[];
  alternativeSourceValueIds?: string[];
  sourceConfigSetId?: string;
  sourceConfigRevisionId?: string;
  sourceOccurrenceId?: string;
  sourceFormat?: "dts" | "json";
  sourceName?: string;
  sourceLocatorLabel?: string;
  needsEffectiveValueConfirmation: boolean;
  notes?: string;
};

export type ProjectSeed = {
  sourceConfigSnapshots?: InitializationConfigSnapshot[];
  projectName: string;
  projectCode: string;
  ownerUserId: string;
  sourceProjectIds: string[];
  primarySourceProjectId: string | null;
  supplementSourceProjectIds: string[];
  selectedModuleIds: string[];
  selectedRisks: InitializationRiskLevel[];
  selectedSourceBindingIds: string[];
  bindingSnapshots: InitializationSnapshotItemDto[];
  emptyLibrary: boolean;
  notes: string;
};

export type PreviewInitializationSnapshotInput = {
  projectId: string;
  primarySourceProjectId: string | null;
  supplementSourceProjectIds: string[];
  selectedSourceBindingIds?: string[];
  selectedModuleIds?: string[];
  selectedRisks?: InitializationRiskLevel[];
};
