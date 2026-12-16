import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";

/** A manual refresh supersedes an initial read. Late refreshes from old dialogs cannot take ownership. */
export function useGovernanceListRead<T>(
  request: () => Promise<T>,
  accept: (data: T) => void,
  reject: (error: unknown) => void,
  setLoading: (loading: boolean) => void,
  release?: string,
) {
  const generation = useRef(0);
  const scope = useMemo(() => ({ request, release }), [request, release]);
  const owner = useRef<typeof scope | null>(null);
  useLayoutEffect(() => {
    owner.current = scope;
    return () => { owner.current = null; generation.current += 1; };
  }, [scope]);
  const isCurrent = useCallback(() => owner.current === scope, [scope]);
  const read = useCallback(async (begin?: () => void) => {
    if (!isCurrent()) return;
    begin?.();
    const current = ++generation.current;
    try {
      const data = await request();
      if (current === generation.current) accept(data);
    } catch (error) {
      if (current === generation.current) reject(error);
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [request, accept, reject, setLoading, isCurrent]);
  useEffect(() => { void read(); }, [read]);
  return { read, generation, isCurrent };
}
