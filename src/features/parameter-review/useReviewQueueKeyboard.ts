import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { shouldIgnoreAppShortcut } from "@/app/keyboardShortcuts";

export function useReviewQueueKeyboard({
  enabled,
  rows,
  selectedIndex,
  onSelect,
  onOpenSelected,
  queueRef,
  detailRef
}: {
  enabled: boolean;
  rows: readonly { id: string }[];
  selectedIndex: number;
  onSelect: (index: number) => void;
  onOpenSelected: () => void;
  queueRef: RefObject<HTMLElement | null>;
  detailRef: RefObject<HTMLElement | null>;
}): void {
  // Crossing a page boundary unmounts the old row. Move focus only after
  // React has committed the requested selection, never for a mouse click.
  const pendingFocus = useRef<string | null>(null);
  const selectedId = rows[selectedIndex]?.id;
  useLayoutEffect(() => {
    if (enabled && selectedId && pendingFocus.current === selectedId) {
      queueRef.current?.querySelector<HTMLElement>('[data-review-row-id][tabindex="0"]')?.focus();
    }
    pendingFocus.current = null;
  }, [enabled, selectedId, selectedIndex, queueRef]);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        return;
      }
      if (event.altKey && event.key === "1") {
        event.preventDefault();
        const selectedRow = queueRef.current?.querySelector<HTMLElement>('[data-review-row-id][tabindex="0"]');
        (selectedRow ?? queueRef.current)?.focus();
        return;
      }
      if (event.altKey && event.key === "2") {
        event.preventDefault();
        detailRef.current?.focus();
        return;
      }
      if (shouldIgnoreAppShortcut(event)) {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (!target || !queueRef.current?.contains(target)
        || target.closest('[role="tree"], [role="listbox"], [role="combobox"], summary')) {
        return;
      }

      const down = event.key === "j" || event.key === "ArrowDown";
      if (down || event.key === "k" || event.key === "ArrowUp") {
        const next = selectedIndex + (down ? 1 : -1);
        if (selectedIndex < 0 || !rows[next]) return;
        event.preventDefault();
        pendingFocus.current = rows[next].id;
        onSelect(next);
        return;
      }
      if (event.key === "Enter") {
        const tag = (event.target as HTMLElement | null)?.tagName;
        if (tag === "BUTTON" || tag === "A" || tag === "INPUT" || tag === "TEXTAREA") {
          return;
        }
        event.preventDefault();
        onOpenSelected();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [detailRef, enabled, onOpenSelected, onSelect, queueRef, rows, selectedIndex]);
}
