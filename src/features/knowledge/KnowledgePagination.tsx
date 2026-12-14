import { useCallback, useState } from "react";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";

const PAGE_SIZE = 20;

/** Page only the visible list. Bulk operations still use the full selection. */
export function useKnowledgePagination<T>(items: readonly T[], label: string) {
  const [requested, setRequested] = useState(1);
  const reset = useCallback(() => setRequested(1), []);
  const count = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const page = Math.min(requested, count);
  return {
    page,
    reset,
    visible: items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    pager: count > 1 ? (
      <DesignProvider>
        <nav aria-label={label} className="flex shrink-0 items-center justify-end gap-2 text-xs">
          <span aria-live="polite">共 {items.length} 条 · 第 {page} / {count} 页</span>
          <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={page === 1}
            onClick={() => setRequested(page - 1)}>上一页</Button>
          <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={page === count}
            onClick={() => setRequested(page + 1)}>下一页</Button>
        </nav>
      </DesignProvider>
    ) : null
  };
}
