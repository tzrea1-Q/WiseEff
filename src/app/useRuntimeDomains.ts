import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch } from "react";
import type { DebuggingRuntimeActions } from "@/application/debugging/debuggingRuntime";
import { readInitialNodeDebuggingProtocol } from "@/application/debugging/nodeDebuggingSession";
import type { LogRuntimeActions } from "@/application/logs/logRuntime";
import type { ParameterRuntimeActions } from "@/application/parameters/parameterRuntime";
import type { ApiRuntimeDataDomain, AppAction } from "@/application/state/appState";
import { useCurrentOwner } from "./useShellScope";

type DomainStates = Record<ApiRuntimeDataDomain, "loading" | "ready" | "error">;
const pending: DomainStates = { parameters: "loading", logs: "loading", debugging: "loading" };

type RuntimeDomains = {
  enabled: boolean;
  nodeDebugging: boolean;
  canViewLogs: boolean;
  canUseDebugging: boolean;
  parameterActions: ParameterRuntimeActions;
  logActions: LogRuntimeActions;
  debuggingActions: DebuggingRuntimeActions;
  dispatch: Dispatch<AppAction>;
};

export function useRuntimeDomains({
  enabled, nodeDebugging, canViewLogs, canUseDebugging, parameterActions, logActions, debuggingActions, dispatch
}: RuntimeDomains) {
  const owner = useMemo(() => ({ parameterActions, logActions, debuggingActions, canViewLogs, canUseDebugging }),
    [parameterActions, logActions, debuggingActions, canViewLogs, canUseDebugging]);
  const isCurrent = useCurrentOwner(owner);
  const [snapshot, setSnapshot] = useState({ owner, states: pending });
  const states = owner === snapshot.owner ? snapshot.states : pending;

  const load = useCallback(async (domain: ApiRuntimeDataDomain) => {
    if (!isCurrent()) return;
    let failed = false;
    try {
      if (domain === "parameters") {
        const result = await owner.parameterActions.refresh({ notifyOnFailure: false });
        failed = Boolean(result && "notification" in result);
      } else if (domain === "logs") {
        if (owner.canViewLogs) await owner.logActions.refresh(undefined, { notifyOnFailure: false });
      } else if (owner.canUseDebugging) {
        const protocol = nodeDebugging ? readInitialNodeDebuggingProtocol() : "hdc";
        await owner.debuggingActions.refresh({ protocol }, { notifyOnFailure: false });
      }
    } catch {
      failed = true;
    }
    if (!isCurrent()) return;
    // Parameter refresh owns its own clear-on-error action.
    if (failed && domain !== "parameters") dispatch({ type: "CLEAR_API_RUNTIME_DOMAIN", domain });
    setSnapshot(previous => ({
      owner,
      states: { ...(previous.owner === owner ? previous.states : pending), [domain]: failed ? "error" : "ready" }
    }));
  }, [owner, nodeDebugging, isCurrent, dispatch]);

  const started = useRef<typeof owner | null>(null);
  useEffect(() => {
    if (!enabled || started.current === owner) return;
    started.current = owner;
    void load("parameters");
    void load("logs");
    void load("debugging");
  }, [enabled, owner, load]);

  // A retry must not restart other domains, supersede a pending discovery,
  // or make a previously usable page transition back to loading.
  function retry(domain: ApiRuntimeDataDomain) {
    if (!enabled || !isCurrent() || states[domain] !== "error") return;
    setSnapshot(previous => previous.owner !== owner ? previous : {
      owner, states: { ...previous.states, [domain]: "loading" }
    });
    return load(domain);
  }
  return { states, retry };
}
