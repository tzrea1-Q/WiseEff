import { useEffect, useState } from "react";

// Publish the chat runtime and each popup slot as soon as the module
// resolves, without making the popup wait for a Suspense fallback to settle.
// The browser caches successful modules. A rejected load can retry on reopen.
export function usePopupModule<T extends object>(load: () => Promise<T>, attempt = 0) {
  const [loaded, setLoaded] = useState<T | null>();
  useEffect(() => {
    let current = true;
    void load().then(
      module => { if (current) setLoaded(() => module); },
      () => { if (current) setLoaded(null); }
    );
    return () => { current = false; };
  }, [load, attempt]);
  return loaded;
}
