import { useCallback, useLayoutEffect, useRef } from "react";

// Invalidate continuations at commit, including an A → B → A switch.
export function useCurrentReviewScope(scope = 0) {
  const active = useRef<number | null>(null);
  useLayoutEffect(() => {
    active.current = scope;
    return () => { active.current = null; };
  }, [scope]);
  return useCallback(() => active.current === scope, [scope]);
}
