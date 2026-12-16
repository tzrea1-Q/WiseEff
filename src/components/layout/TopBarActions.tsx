import { createContext, useContext, useEffect, useEffectEvent } from "react";
import { useScopeKey } from "@/hooks/useScopeKey";
import type { DependencyList, Dispatch, ReactNode, SetStateAction } from "react";

export type TopBarActionsContextValue = {
  setActions: Dispatch<SetStateAction<ReactNode | null>>;
  setLeadingActions: Dispatch<SetStateAction<ReactNode | null>>;
};

export const TopBarActionsContext = createContext<TopBarActionsContextValue | null>(null);

function useActionSlot(slot: keyof TopBarActionsContextValue, actions: ReactNode, deps: DependencyList) {
  const setter = useContext(TopBarActionsContext)?.[slot];
  // Callers declare when the slot changes. An inline JSX element alone must not
  // keep updating the parent that renders it.
  const revision = useScopeKey(...deps);
  const currentActions = useEffectEvent(() => actions);
  useEffect(() => {
    if (!setter) return;
    setter(currentActions());
    return () => setter(null);
  }, [setter, revision]);
}

export function useTopBarActions(actions: ReactNode, deps: DependencyList) {
  useActionSlot("setActions", actions, deps);
}

export function useTopBarLeadingActions(actions: ReactNode, deps: DependencyList) {
  useActionSlot("setLeadingActions", actions, deps);
}
