import { useEffect, useMemo, useState } from "react";

// Only the current component's read may be shared by overlapping subscribers
// (e.g. StrictMode effect replay). Never cache a response, error or write.
export function pendingRead<T>(read: () => Promise<T>) {
  let inFlight: Promise<T> | undefined;
  return () => inFlight ??= read().finally(() => { inFlight = undefined; });
}

/** The caller's stable callback owns the complete client, identity and URL scope. */
export function useSharedDtsiRead<T>(read: () => Promise<T>) {
  const request = useMemo(() => pendingRead(read), [read]);
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{
    request: typeof request; attempt: number;
    result: { ok: true; value: T } | { ok: false; cause: unknown };
  } | null>(null);
  useEffect(() => {
    let current = true;
    void request().then(
      value => { if (current) setSettled({ request, attempt, result: { ok: true, value } }); },
      cause => { if (current) setSettled({ request, attempt, result: { ok: false, cause } }); }
    );
    return () => { current = false; };
  }, [request, attempt]);
  return {
    result: settled?.request === request && settled.attempt === attempt ? settled.result : null,
    retry: () => setAttempt(value => value + 1)
  };
}
