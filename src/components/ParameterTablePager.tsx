import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { SelectControl } from "@/components/common/SelectControl";

type ParameterTablePagerProps = {
  page: number;
  pageCount: number;
  pageSize: number;
  onPageSizeChange: (size: number) => void;
  onPageChange: (page: number) => void;
};

export function ParameterTablePager({
  page, pageCount, pageSize, onPageSizeChange, onPageChange
}: ParameterTablePagerProps) {
  return (
    <DesignProvider>
      <nav className="parameters-table-pagination" aria-label="参数分页">
        <label>
          每页条数
          <SelectControl
            value={String(pageSize)}
            ariaLabel="每页条数"
            onValueChange={(value) => onPageSizeChange(Number(value))}
            size="filter"
            compactControl="pagination"
            options={[50, 100, 200].map((size) => ({ value: String(size), label: size }))}
          />
        </label>
        <span aria-live="polite">第 {page} / {pageCount} 页</span>
        <div>
          <Button disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}>上一页</Button>
          <Button disabled={page >= pageCount}
            onClick={() => onPageChange(page + 1)}>下一页</Button>
        </div>
      </nav>
    </DesignProvider>
  );
}
