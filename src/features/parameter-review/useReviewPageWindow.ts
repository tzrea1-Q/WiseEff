import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useScopeKey } from "@/hooks/useScopeKey";

const BATCH_SIZE = 12;

// Append in batches. Existing rows never unmount on scroll, and
// the selected row must exist before the keyboard hook restores focus.
export function useReviewPageWindow(
  total: number, selected: number, queue: RefObject<HTMLElement | null>,
  moreRef: RefObject<HTMLDivElement | null>, ...scope: readonly unknown[]
) {
  const page = useScopeKey(...scope);
  const [rendered, setRendered] = useState({ page, limit: BATCH_SIZE });
  const focusAfterReveal = useRef<{ page: number; index: number } | null>(null);
  const limit = rendered.page === page ? rendered.limit : BATCH_SIZE;
  const needed = Math.max(limit, Math.ceil((selected + 1) / BATCH_SIZE) * BATCH_SIZE);
  if (needed > limit) setRendered({ page, limit: needed });
  const count = typeof IntersectionObserver === "undefined" ? total : Math.min(needed, total);
  const partial = count < total;

  useLayoutEffect(() => {
    const target = moreRef.current;
    if (!partial || !target) return;
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (active && entries.some(entry => entry.isIntersecting) && !target.contains(document.activeElement)) {
        // Avoid a final batch of just two rows on a 50-row page.
        const next = total - count <= BATCH_SIZE + 2 ? total : count + BATCH_SIZE;
        setRendered({ page, limit: next });
      }
    }, { root: target.closest('[data-slot="table-container"]'), rootMargin: "0px 0px 240px" });
    observer.observe(target);
    return () => { active = false; observer.disconnect(); };
  }, [page, partial, total, count, moreRef]);

  useLayoutEffect(() => {
    const pending = focusAfterReveal.current;
    if (pending?.page === page) {
      const next = queue.current?.querySelectorAll<HTMLElement>("[data-review-row-id]")[pending.index];
      (next?.querySelector<HTMLElement>(".review-inbox__detail-button:not(:disabled)") ?? next)?.focus();
    }
    focusAfterReveal.current = null;
  }, [page, partial, queue]);

  const show = () => {
    focusAfterReveal.current = { page, index: count };
    setRendered({ page, limit: total });
  };
  return { count, show };
}
