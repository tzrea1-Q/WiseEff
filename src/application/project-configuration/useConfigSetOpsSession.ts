import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";

import {
  createConfigSetOpsSession,
  type ConfigSetOpsSession,
  type ConfigSetOpsSnapshot
} from "./configSetOpsSession";

export type UseConfigSetOpsSessionResult = ConfigSetOpsSnapshot & {
  session: ConfigSetOpsSession;
  isCurrent: () => boolean;
};

/** React adapter over {@link createConfigSetOpsSession}. Prefer testing the session command interface. */
export function useConfigSetOpsSession(scope: string): UseConfigSetOpsSessionResult {
  const { session } = useMemo(() => ({ scope, session: createConfigSetOpsSession() }), [scope]);
  // Identity also distinguishes A → B → A while a mutation is in flight.
  const active = useRef<ConfigSetOpsSession | null>(null);
  useLayoutEffect(() => {
    active.current = session;
    return () => { active.current = null; };
  }, [session]);
  const isCurrent = useCallback(() => active.current === session, [session]);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  return { session, isCurrent, ...snapshot };
}
