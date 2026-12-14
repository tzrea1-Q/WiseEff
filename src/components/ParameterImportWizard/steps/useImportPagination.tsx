import { useRef, useState } from "react";
import { ParameterTablePager } from "@/components/ParameterTablePager";

const DEFAULT_PAGE_SIZE = 50;

export function useImportPagination(count: number, issueIndex: number) {
  const focusOnJump = useRef(false);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [requestedPage, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(count / pageSize));
  const page = Math.min(pageCount, requestedPage);
  const start = (page - 1) * pageSize;
  const end = start + pageSize;

  return {
    start,
    end,
    jumpToIssue: issueIndex >= 0 && (issueIndex < start || issueIndex >= end) ? () => {
      focusOnJump.current = true;
      setPage(Math.floor(issueIndex / pageSize) + 1);
    } : undefined,
    issueRef: (node: HTMLElement | null) => {
      if (node && focusOnJump.current) {
        focusOnJump.current = false;
        node.focus();
      }
    },
    pager: count > DEFAULT_PAGE_SIZE ? (
      <ParameterTablePager
        page={page}
        pageCount={pageCount}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={(size) => {
          setPageSize(size);
          setPage(Math.floor(start / size) + 1);
        }}
      />
    ) : null
  };
}
