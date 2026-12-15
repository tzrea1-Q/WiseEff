import { useEffect, useState } from "react";

// Both slots mount only in the open popup. Publish each module as soon as it
// resolves, without making the popup wait for a Suspense fallback to settle.
// The browser caches successful modules. A rejected load can retry on reopen.
export function usePopupModule<T extends object>(load: () => Promise<T>) {
  const [loaded, setLoaded] = useState<T | null>();
  useEffect(() => {
    let current = true;
    void load().then(
      module => { if (current) setLoaded(() => module); },
      () => { if (current) setLoaded(null); }
    );
    return () => { current = false; };
  }, [load]);
  return loaded;
}
