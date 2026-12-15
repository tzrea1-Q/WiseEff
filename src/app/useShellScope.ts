import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { PrototypeState } from "@/domain/prototype/types";
import { createMockRuntimeState, writeMockState } from "@/infrastructure/mock/mockState";

// Interrupted renders must not invalidate callbacks belonging to the visible
// tree. Retire the old owner only when React commits, including on unmount.
export function useCurrentOwner<T extends object>(owner: T) {
  const committed = useRef<T | null>(null);
  useLayoutEffect(() => {
    committed.current = owner;
    return () => { committed.current = null; };
  }, [owner]);
  return useCallback(() => committed.current === owner, [owner]);
}

export function useShellScope(key: string, state: PrototypeState) {
  const [previous, setScope] = useState(() => ({ key, generation: 0, mockRuntime: createMockRuntimeState(state) }));
  // A → B → A must produce three independent owners even if the caller
  // injected a single repository for all of them.
  const scope = previous.key === key ? previous
    : { key, generation: previous.generation + 1, mockRuntime: createMockRuntimeState(state) };
  if (scope !== previous) setScope(scope);
  const { mockRuntime } = scope;
  const currentState = useRef(state);
  useLayoutEffect(() => {
    currentState.current = state;
    writeMockState(mockRuntime, state);
  }, [mockRuntime, state]);
  const getState = useCallback(() => currentState.current, []);
  return { scope, getState, isCurrent: useCurrentOwner(scope) };
}
