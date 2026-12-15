import { useContext, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button, Checkbox } from "antd";
import { Popover } from "radix-ui";
import { ChevronDown } from "lucide-react";
import { createSearchIndex } from "@/lib/search";
import { DesignProvider } from "./design-system/DesignProvider";
import { actionStyle } from "./design-system/actionStyle";
import { SearchField } from "./common/SearchField";
import { ModalPopupContext } from "./common/ModalPopupContext";
import "./common/select-control.css";
import "./multi-select-dropdown.css";

export type DropdownOption = {
  value: string;
  label: string;
  keywords?: readonly string[];
};

const PAGE_SIZE = 50;

function navigateOptions(event: KeyboardEvent<HTMLDivElement>) {
  if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target as HTMLElement;
  const inSearch = target.matches("input[type=search]");
  if (!inSearch && !target.closest(".multi-select-dropdown__options")) return;
  if (event.key === "Enter" && target.matches("input")) {
    event.preventDefault();
    if (!inSearch) target.click();
    return;
  }
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  if (inSearch && (event.key === "Home" || event.key === "End")) return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
    ".multi-select-dropdown__options :is(button, input[type=checkbox]):enabled"
  ));
  event.preventDefault();
  const current = rows.indexOf(target);
  const next = event.key === "Home" ? 0 : event.key === "End" || (inSearch && event.key === "ArrowUp")
    ? rows.length - 1 : current + (event.key === "ArrowDown" ? 1 : -1);
  if (next < 0) event.currentTarget.querySelector<HTMLInputElement>("input[type=search]")?.focus();
  else rows[next]?.focus();
}

export function MultiSelectDropdown({
  label,
  value,
  options,
  onChange,
  compact = false,
  disabled = false,
  searchable = false,
  allowBulk = false,
  renderOptions
}: {
  label: string;
  value: string[];
  options: DropdownOption[];
  onChange: (next: string[]) => void;
  compact?: boolean;
  disabled?: boolean;
  searchable?: boolean;
  /** Explicit opt-in for flat lists. Role grants and collapsed groups stay individual. */
  allowBulk?: boolean;
  renderOptions?: (options: DropdownOption[], renderOption: (option: DropdownOption) => ReactNode, query: string) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const results = useRef<HTMLDivElement>(null);
  const summaryId = useId();
  const selectedLabels = useMemo(() => {
    if (compact || !value.length) return null;
    const labels = new Map(options.map((option) => [option.value, option.label]));
    return value.map((id) => labels.get(id) ?? id).join("、");
  }, [compact, options, value]);
  const modalPopup = useContext(ModalPopupContext);

  if (disabled && open) setOpen(false);
  const changeSearch = (query: string) => {
    setSearch(query);
    setPage(0);
    if (results.current) results.current.scrollTop = 0;
  };
  const hasQuery = Boolean(open && searchable && search.trim());
  const index = useMemo(() => hasQuery ? createSearchIndex(options, {
    fields: [{ name: "label", weight: 1, getValues: (option) => [option.label, ...(option.keywords ?? [])] }]
  }) : null, [hasQuery, options]);
  const matches = useMemo(() => index ? index.search(search).map(hit => hit.item) : options, [index, options, search]);
  const selected = useMemo(() => new Set(value), [value]);
  const pageCount = renderOptions ? 1 : Math.ceil(matches.length / PAGE_SIZE);
  const currentPage = Math.max(0, Math.min(page, pageCount - 1));
  const movePage = (next: number) => {
    if (next < 0 || next >= pageCount) return;
    setPage(next);
    if (results.current) {
      results.current.scrollTop = 0;
      results.current.focus({ preventScroll: true });
    }
  };
  const matchingIds = open && allowBulk && !renderOptions ? new Set(matches.map(option => option.value)) : null;
  const changeMatches = (check: boolean) => {
    if (disabled || !matchingIds?.size) return;
    // The action button becomes disabled after applying its selection.
    results.current?.focus({ preventScroll: true });
    onChange(check ? [...new Set([...value, ...matchingIds])] : value.filter(id => !matchingIds.has(id)));
  };

  const toggleValue = (nextValue: string) => {
    if (disabled) return;
    if (selected.has(nextValue)) {
      onChange(value.filter((item) => item !== nextValue));
      return;
    }
    onChange([...value, nextValue]);
  };

  const renderOption = (option: DropdownOption) => (
    <Checkbox className="multi-select-dropdown__option" key={option.value} aria-label={option.label}
      checked={selected.has(option.value)} disabled={disabled} onChange={() => toggleValue(option.value)}>
      {option.label}
    </Checkbox>
  );

  return (
    <DesignProvider><Popover.Root open={open && !disabled} onOpenChange={next => { setOpen(next); changeSearch(""); }}>
      <Popover.Trigger asChild><Button {...actionStyle("outline")}
        className={`select-control multi-select-dropdown__trigger${compact ? " compact-filter-control" : ""}`}
        data-compact-control={compact ? "filter" : undefined}
        aria-describedby={selectedLabels ? summaryId : undefined}
        htmlType="button"
        disabled={disabled}
        onKeyDown={event => {
          if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !disabled) {
            event.preventDefault();
            changeSearch("");
            setOpen(true);
          }
        }}
      >
        <span>{label}{value.length > 0 ? ` (${value.length})` : ""}</span>
        <ChevronDown aria-hidden="true" className="select-control__chevron" />
      </Button></Popover.Trigger>
      {open && !disabled ? <Popover.Portal><Popover.Content
        aria-label={`${label}选项`}
        className={`select-menu multi-select-dropdown__content${modalPopup ? " multi-select-dropdown__content--modal" : ""}`}
        align="start" sideOffset={4} collisionPadding={8}
        onEscapeKeyDown={event => {
          event.stopPropagation();
          if (event.isComposing) event.preventDefault();
        }}
        onKeyDown={event => {
          if (!event.nativeEvent.isComposing && pageCount > 1 && (event.key === "PageDown" || event.key === "PageUp")) {
            event.preventDefault();
            movePage(currentPage + (event.key === "PageDown" ? 1 : -1));
          } else navigateOptions(event);
        }}
      >
        {searchable ? <SearchField ariaLabel={`搜索${label}`} placeholder={`搜索${label}`} value={search} onValueChange={changeSearch} /> : null}
        <div className="multi-select-dropdown__actions">
          <span aria-live="polite">已选 {value.length} · {hasQuery ? "匹配" : "共"} {matches.length} 项</span>
          {matchingIds?.size ? <>
            <Button {...actionStyle("link", "sm")} htmlType="button" onClick={() => changeMatches(true)}
              disabled={matches.every(option => selected.has(option.value))}>{hasQuery ? "全选匹配项" : "全选"}</Button>
            <Button {...actionStyle("link", "sm")} htmlType="button" onClick={() => changeMatches(false)}
              disabled={!matches.some(option => selected.has(option.value))}>{hasQuery ? "清除匹配项" : "清除"}</Button>
          </> : null}
        </div>
        <div ref={results} tabIndex={-1} className="multi-select-dropdown__options" role="group" aria-label={label}>
          {renderOptions ? renderOptions(matches, renderOption, search) : matches.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map(renderOption)}
          {!matches.length ? <p role="status" className="multi-select-dropdown__empty">{hasQuery ? "没有匹配选项" : "暂无可选项"}</p> : null}
        </div>
        {pageCount > 1 ? <div className="multi-select-dropdown__actions">
          <span aria-live="polite">第 {currentPage + 1} / {pageCount} 页</span>
          <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={!currentPage} onClick={() => movePage(currentPage - 1)}>上一页</Button>
          <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={currentPage + 1 === pageCount} onClick={() => movePage(currentPage + 1)}>下一页</Button>
        </div> : null}
      </Popover.Content></Popover.Portal> : null}
    </Popover.Root>
    {selectedLabels ? <p id={summaryId} className={renderOptions ? "sr-only" : "multi-select-dropdown__summary"}>{selectedLabels}</p> : null}
    </DesignProvider>
  );
}
