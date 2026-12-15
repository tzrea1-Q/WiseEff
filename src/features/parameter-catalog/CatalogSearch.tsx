import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { SearchField } from "@/components/common/SearchField";
import type { CatalogUrlAnchor } from "@/application/parameter-catalog/urlAnchor";
import { catalogSearchLabel } from "./copy";

// Keep uncommitted typing local so the module tree and current table don't
// re-render for each keystroke. Back/Forward still owns the committed query.
export function CatalogSearch({ anchor, commitAnchor, resetRef }: {
  anchor: CatalogUrlAnchor;
  commitAnchor: (value: CatalogUrlAnchor, mode: "replace") => void;
  resetRef: Ref<() => void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState({ query: anchor.q, value: anchor.q ?? "", pending: false });
  if (draft.query !== anchor.q) {
    setDraft({ query: anchor.q, value: anchor.q ?? "", pending: false });
  }
  useImperativeHandle(resetRef, () => () => {
    setDraft({ query: anchor.q, value: "", pending: false });
    input.current?.focus();
  }, [anchor.q]);
  const submit = useCallback(() => {
    if (composing || !draft.pending) return;
    const q = draft.value.trim() || null;
    setDraft({ ...draft, pending: false });
    if (q !== anchor.q) commitAnchor({ ...anchor, q, cursor: null, cursorTrail: null }, "replace");
  }, [anchor, commitAnchor, composing, draft]);
  useEffect(() => {
    if (!draft.pending || composing) return;
    const timer = window.setTimeout(submit, 300);
    return () => window.clearTimeout(timer);
  }, [draft.pending, composing, submit]);
  return (
    <form className="parameter-catalog__search"
      onCompositionStart={() => setComposing(true)}
      onCompositionEnd={() => setComposing(false)}
      onSubmit={event => { event.preventDefault(); submit(); }}>
      <SearchField ref={input} value={draft.value}
        onValueChange={value => setDraft({ query: anchor.q, value, pending: true })}
        ariaLabel={catalogSearchLabel} placeholder={catalogSearchLabel} />
    </form>
  );
}
