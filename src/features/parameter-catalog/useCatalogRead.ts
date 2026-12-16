import { useEffect, useState } from "react";

export function useCatalogRead<T>(scope: object, load: ((isCurrent: () => boolean) => Promise<T>) | null, retry = 0) {
  const [result, setResult] = useState<{ scope: object; load: typeof load; retry: number; data?: T; error?: unknown }>();
  useEffect(() => {
    if (!load) return;
    let current = true;
    void Promise.resolve().then(async () => {
      if (!current) return;
      try {
        const data = await load(() => current);
        if (current) setResult({ scope, load, retry, data });
      } catch (error) {
        if (current) setResult(previous => ({ scope, load, retry, error, data: previous?.scope === scope ? previous.data : undefined }));
      }
    });
    return () => { current = false; };
  }, [load, scope, retry]);
  const matching = result?.scope === scope ? result : undefined;
  const settled = Boolean(load && matching?.load === load && matching.retry === retry);
  return { data: matching?.data, pending: Boolean(load && !settled), error: settled ? matching?.error : undefined };
}
