import type {
  DebugConnectionProtocol,
  DebugNodeProtocolBinding,
  DebugParameterBindingStatus,
  DebugParameterNodeBinding
} from "@/domain/debugging/types";

export function bindingForProtocol(
  bindings: DebugParameterNodeBinding[] | DebugNodeProtocolBinding[] | undefined,
  protocol: DebugConnectionProtocol
): DebugParameterNodeBinding {
  return (
    bindings?.find((binding) => binding.protocol === protocol) ?? {
      protocol,
      nodePath: "",
      accessMode: "RO",
      enabled: false,
      notes: ""
    }
  );
}

export function nodeBindingStatus(
  bindings: DebugNodeProtocolBinding[] | undefined,
  protocol: DebugConnectionProtocol
): DebugParameterBindingStatus {
  const binding = bindings?.find((item) => item.protocol === protocol);
  if (!binding || !binding.nodePath.trim()) {
    return "missing";
  }
  if (!binding.enabled) {
    return "disabled";
  }
  return "configured";
}
