import { useState } from "react";

// A repository or client may change without a change of user or project ID.
// Track identity locally. Returning to a previous owner starts a fresh session.
function useScopeRevision(parts: readonly unknown[]) {
  const [scope, setScope] = useState({ parts, revision: 0 });
  const changed = scope.parts.length !== parts.length
    || parts.some((value, index) => !Object.is(value, scope.parts[index]));
  const revision = changed ? scope.revision + 1 : scope.revision;
  if (changed) setScope({ parts, revision });
  return { changed, revision };
}

/** Use as the key of a subtree that owns drafts, pending requests and receipts. */
export function useScopeKey(...parts: readonly unknown[]) {
  return useScopeRevision(parts).revision;
}

/** Reset selected local state during render, before committing the new scope. */
export function useScopeChanged(...parts: readonly unknown[]) {
  return useScopeRevision(parts).changed;
}
