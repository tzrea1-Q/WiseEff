import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { listAllCanonicalPages } from "@/application/parameter-catalog/listAllCanonicalPages";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import type { CatalogDefinitionResponse } from "@/infrastructure/http/parameterCatalogDtos";

type Definition = CatalogDefinitionResponse["item"];
type Selection = { scope: object; items: Definition[] };
type Read = { scope: object; subjectId: string; error?: string };

export function mergeSelection(previous: Definition[], incoming: Definition[]) {
  const ids = new Set(incoming.map(item => item.id));
  return [...previous.filter(item => !ids.has(item.id)), ...incoming];
}

// Selections may span subjects and pages. In-flight "select subject" reads
// belong only to the initiating subject and must stop if authority changes.
export function useDefinitionSelection(repository: ParameterCatalogRepository, scope: object,
  subjectId: string | null, releaseId: string | undefined) {
  const [selection, setSelection] = useState<Selection>({ scope, items: [] });
  const [read, setRead] = useState<Read | null>(null);
  if (selection.scope !== scope) setSelection({ scope, items: [] });
  if (read && (read.scope !== scope || read.subjectId !== subjectId)) setRead(null);
  const request = useRef<Read | null>(null);
  useLayoutEffect(() => () => { request.current = null; }, [scope, subjectId]);
  const ids = useMemo(() => new Set(selection.items.map(item => item.id)), [selection.items]);
  const clear = () => {
    request.current = null;
    setRead(null);
    setSelection({ scope, items: [] });
  };
  const selectAll = async () => {
    if (!subjectId || !releaseId || request.current) return;
    const token = { scope, subjectId };
    const isCancelled = () => request.current !== token;
    request.current = token;
    setRead(token);
    try {
      const rows = await listAllCanonicalPages(query => repository.listSubjectDefinitions(subjectId, query),
        { catalogReleaseId: releaseId }, { isCancelled });
      if (isCancelled()) return;
      setSelection(current => current.scope === scope ? { scope, items: mergeSelection(current.items, rows) } : current);
      setRead(null);
    } catch {
      if (!isCancelled()) setRead({ ...token, error: "无法读取该主体的全部定义，请重试。" });
    } finally {
      if (!isCancelled()) request.current = null;
    }
  };
  const toggle = (item: Definition, checked: boolean) => setSelection(current => {
    const items = current.items.filter(row => row.id !== item.id);
    return { scope, items: checked ? [...items, item] : items };
  });
  return { ids, items: selection.items, clear, toggle, selectAll, pending: !!read && !read.error, error: read?.error };
}
