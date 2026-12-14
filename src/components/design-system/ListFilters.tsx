import { useRef, type ReactNode } from "react";
import { Button } from "antd";
import { SearchField, type SearchFieldProps } from "@/components/common/SearchField";
import { DesignProvider } from "@/components/design-system/DesignProvider";

type ListFiltersProps = {
  search: SearchFieldProps;
  children?: ReactNode;
  active: boolean;
  onReset: () => void;
  matched: number;
  total: number;
  loading?: boolean;
};

// AdminListPage owns the labelled filter group and wrapping. Leave the URL,
// query and counts in the page so navigation and browser history stay in sync.
export function ListFilters({ search, children, active, onReset, matched, total, loading = false }: ListFiltersProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <DesignProvider>
      <SearchField {...search} ref={input} />
      {children}
      {active ? (
        <Button type="text" htmlType="button" size="small" onClick={() => {
          onReset();
          // Reset disappears once the parent clears the filters.
          input.current?.focus();
        }}>重置</Button>
      ) : null}
      <span className="ml-auto text-sm text-muted-foreground" role="status" aria-atomic="true" aria-busy={loading || undefined}>
        显示 {matched} / {total} 条{loading && total > 0 ? " · 正在更新" : ""}
      </span>
    </DesignProvider>
  );
}
