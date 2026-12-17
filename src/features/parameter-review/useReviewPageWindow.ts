import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useScopeKey } from "@/hooks/useScopeKey";

const INITIAL_ROWS = 12;
const MAX_APPEND = 10;
// Leave about one desktop viewport for the next batch to render while scrolling.
const PRELOAD_PX = 600;

// Spread the remaining rows evenly. A full page grows by 10, 10, 9 and 9,
// without a large final commit or a separate scroll for one leftover row.
export function nextReviewRowCount(count: number, total: number) {
  const remaining = total - count;
  if (remaining <= 0) return total;
  const batches = Math.ceil(remaining / MAX_APPEND);
  return count + Math.ceil(remaining / batches);
}

// Append in batches. Existing rows never unmount on scroll, and
// the selected row must exist before the keyboard hook restores focus.
export function useReviewPageWindow(
  total: number, selected: number, queue: RefObject<HTMLElement | null>,
  moreRef: RefObject<HTMLDivElement | null>, ...scope: readonly unknown[]
) {
  const page = useScopeKey(...scope);
  const [rendered, setRendered] = useState({ page, limit: INITIAL_ROWS });
  const focusAfterReveal = useRef<{ page: number; index: number } | null>(null);
  const limit = rendered.page === page ? rendered.limit : INITIAL_ROWS;
  // Jump to the target batch in one render, including deep links. Moving
  // inside an already mounted batch should never cause another append.
  let needed = limit;
  while (needed < total && selected >= needed) needed = nextReviewRowCount(needed, total);
  if (needed > limit) setRendered({ page, limit: needed });
  const count = typeof IntersectionObserver === "undefined" ? total : Math.min(needed, total);
  const partial = count < total;

  useLayoutEffect(() => {
    const target = moreRef.current;
    if (!partial || !target) return;
    const root = target.closest('[data-slot="table-container"]');
    let active = true;
    const observer = new IntersectionObserver(entries => {
      // A fast reversal can enqueue both entry and exit before delivery.
      if (!active || !entries.at(-1)?.isIntersecting || target.contains(document.activeElement)) return;
      const next = nextReviewRowCount(count, total);
      setRendered(current => current.page === page && current.limit >= next ? current : { page, limit: next });
    }, { root, rootMargin: `0px 0px ${PRELOAD_PX}px` });
    // Focus protects the manual action. Leaving it may not cross the threshold
    // again, so ask for a fresh measurement instead of replaying an old entry.
    const recheck = () => {
      observer.unobserve(target);
      observer.observe(target);
    };
    target.addEventListener("focusout", recheck);
    observer.observe(target);
    return () => {
      active = false;
      target.removeEventListener("focusout", recheck);
      observer.disconnect();
    };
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
