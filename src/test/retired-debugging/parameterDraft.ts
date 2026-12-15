import { bindingForProtocol } from "@/debugAdminDraft";
import type { DebugParameter } from "@/domain/debugging/types";
import {
  DEBUG_NORMALIZATION_MODE_TRIM,
  DEBUG_VALUE_FORMAT_RAW,
  DEBUG_VALUE_KIND_SCALAR
} from "@/debugValueKind";

export type DebugAdminParameterDraft = Pick<DebugParameter,
  | "name" | "key" | "description" | "module" | "currentValue" | "targetValue"
  | "unit" | "range" | "minValue" | "maxValue" | "risk" | "nodePath" | "accessMode"
  | "valueKind" | "valueFormat" | "normalizationMode" | "maxValueBytes"
> & Required<Pick<DebugParameter, "sortOrder" | "enabled" | "bindings">> & { id?: string };

export function createParameterDraft(index: number): DebugAdminParameterDraft {
  return {
    name: `new_debug_parameter_${index}`,
    key: `debug.new_parameter_${index}`,
    description: "",
    module: "Diagnostics",
    currentValue: "",
    targetValue: "",
    unit: "",
    range: "",
    minValue: null,
    maxValue: null,
    risk: "Low",
    nodePath: "",
    accessMode: "RO",
    sortOrder: index,
    enabled: true,
    bindings: [bindingForProtocol([], "hdc"), bindingForProtocol([], "adb")],
    valueKind: DEBUG_VALUE_KIND_SCALAR,
    valueFormat: DEBUG_VALUE_FORMAT_RAW,
    normalizationMode: DEBUG_NORMALIZATION_MODE_TRIM,
    maxValueBytes: null
  };
}
