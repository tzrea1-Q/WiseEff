import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";

import {
  createStructuredEditSession,
  type StructuredEditSession,
  type StructuredEditSessionOptions,
  type StructuredEditSessionSnapshot
} from "./structuredEditSession";

type StorageLike = NonNullable<StructuredEditSessionOptions["storage"]>;

function createSessionAdapter(storage: StorageLike | undefined) {
  let onRecovered: StructuredEditSessionOptions["onDraftsRecovered"];
  return {
    session: createStructuredEditSession({ storage, onDraftsRecovered: () => onRecovered?.() }),
    connect(callback: typeof onRecovered) {
      onRecovered = callback;
      return () => { onRecovered = undefined; };
    }
  };
}

export type UseStructuredEditSessionResult = StructuredEditSessionSnapshot & {
  session: StructuredEditSession;
};

/**
 * React adapter over {@link createStructuredEditSession}.
 * Tests should prefer the session command interface directly.
 */
export function useStructuredEditSession(options: {
  storage?: StorageLike;
  onDraftsRecovered?: () => void;
} = {}): UseStructuredEditSessionResult {
  const { storage, onDraftsRecovered } = options;
  const adapter = useMemo(() => createSessionAdapter(storage), [storage]);
  const { session } = adapter;
  useLayoutEffect(() => adapter.connect(onDraftsRecovered), [adapter, onDraftsRecovered]);

  const snapshot = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot
  );

  return { session, ...snapshot };
}
