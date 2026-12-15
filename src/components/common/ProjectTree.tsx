import { createContext, Fragment, useCallback, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight, Layers } from "lucide-react";
import { Popover } from "radix-ui";
import type { SelectControlProps, SelectOption } from "./SelectControl";
import { ModalPopupContext } from "./ModalPopupContext";
import { SearchField } from "./SearchField";
import "./select-control.css";
import "./project-tree.css";

type Names = readonly string[] | undefined;
type Summary = { id: string; name?: string; code?: string; platformNames?: readonly string[] };
const Directory = createContext<ReadonlyMap<string, Summary>>(new Map());

// The directory can annotate the caller's visible records, never add options.
export function ProjectPlatformProvider({ projects, children }: { projects: readonly Summary[]; children: ReactNode }) {
  const byId = useMemo(() => new Map(projects.map(item => [item.id, item])), [projects]);
  return <Directory.Provider value={byId}>{children}</Directory.Provider>;
}

function platformLabel(names: Names) {
  if (!names) return "平台信息不可用";
  return names.length ? names.join(" + ") : "未绑定平台";
}

export function useProjectPlatforms() {
  const directory = useContext(Directory);
  return useCallback((id: string) => directory.get(id)?.platformNames, [directory]);
}

export function useProjectPath() {
  const directory = useContext(Directory);
  return useCallback((id: string, label: string, platformNames?: readonly string[]) => {
    const names = platformNames ?? directory.get(id)?.platformNames;
    return names ? platformLabel(names) + " / " + label : label;
  }, [directory]);
}

type ProjectGroup<T> = { key: string; label: string; items: T[] };
const platformOrder = new Intl.Collator("zh-CN", { numeric: true });

// A project can have multiple config sets. Group by the complete set of
// platform names so one project always has exactly one selectable leaf.
export function groupProjects<T>(items: readonly T[], platformNames: (item: T) => Names) {
  const groups = new Map<string, ProjectGroup<T>>();
  for (const item of items) {
    const raw = platformNames(item);
    const names = raw && [...new Set(raw)].sort();
    const key = JSON.stringify(names ?? null);
    let group = groups.get(key);
    if (!group) {
      group = { key, label: platformLabel(names), items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  const priority = (key: string) => key === "null" ? 2 : key === "[]" ? 1 : 0;
  return [...groups.values()].sort((a, b) => priority(a.key) - priority(b.key) || platformOrder.compare(a.label, b.label));
}

type TreeProps<T> = {
  items: readonly T[];
  projectId: (item: T) => string;
  itemKey?: (item: T) => string;
  children: (item: T) => ReactNode;
  platformNames?: (item: T) => Names;
  query?: string;
  selectedId?: string;
  tableColumns?: number;
  optionLists?: boolean;
};

export function ProjectTree<T>({ items, projectId, itemKey = projectId, children, platformNames, query, selectedId, tableColumns, optionLists }: TreeProps<T>) {
  const directory = useContext(Directory);
  const groups = groupProjects(items, platformNames ?? (item => directory.get(projectId(item))?.platformNames));
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  return groups.map(group => {
    const current = group.items.some(item => itemKey(item) === selectedId);
    const initial = Boolean(query?.trim()) || current || items.length <= 12 || groups.length === 1;
    const key = JSON.stringify([group.key, query?.trim(), current]);
    const open = expanded[key] ?? initial;
    const heading = <button type="button" className="project-tree__branch" aria-expanded={open}
      onClick={() => setExpanded(previous => ({ ...previous, [key]: !open }))}>
      {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
      <Layers size={14} aria-hidden="true" />
      <span>{group.label}</span><small>{group.items.length}</small>
    </button>;
    const entries = open && group.items.map(item => <Fragment key={itemKey(item)}>{children(item)}</Fragment>);
    return tableColumns ? <Fragment key={group.key}>
      <tr><th colSpan={tableColumns} scope="rowgroup">{heading}</th></tr>{entries}
    </Fragment> : <div key={group.key} className="project-tree" role="group" aria-label={group.label}>
      {heading}
      {open && <div className="project-tree__children" role={optionLists ? "listbox" : undefined}
        aria-label={optionLists ? group.label : undefined}>{entries}</div>}
    </div>;
  });
}

type ProjectOption = SelectOption & {
  projectId?: string;
  platformNames?: readonly string[];
  standalone?: boolean;
  code?: string;
};
type ProjectSelectProps = Omit<SelectControlProps<string>, "options"> & {
  options: readonly ProjectOption[];
  /** Preserve an existing, always-visible search field. */
  searchable?: boolean;
};

const OPTION_PAGE_SIZE = 100;
const projectId = (item: ProjectOption) => item.projectId ?? item.value;
const standalone = (item: ProjectOption) => item.standalone || item.value === "";

function navigateMenu(event: KeyboardEvent<HTMLDivElement>) {
  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  const target = event.target as HTMLElement;
  const menu = event.currentTarget;
  if (event.key === "PageDown" || event.key === "PageUp") {
    const step = event.key === "PageDown" ? 1 : -1;
    const button = menu.querySelector<HTMLButtonElement>(`[data-page-step="${step}"]`);
    if (button) {
      event.preventDefault();
      button.click();
    }
    return;
  }
  if (target.tagName === "INPUT" && event.key === "Enter") {
    event.preventDefault();
    if (!(target as HTMLInputElement).value.trim()) return;
    // Exclude standalone scope actions. A page boundary or folded branch must
    // never turn an ambiguous search into a selection.
    const matches = menu.querySelector<HTMLElement>("[data-match-count]");
    if (!matches || matches.querySelectorAll("[role=option]").length !== Number(matches.dataset.matchCount)) return;
    const enabled = matches.querySelectorAll<HTMLButtonElement>("[role=option]:enabled");
    if (enabled.length === 1) enabled[0]?.click();
    return;
  }
  if (target.tagName === "BUTTON" && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
    const branch = target.closest(".project-tree")?.querySelector<HTMLButtonElement>(".project-tree__branch");
    if (!branch) return;
    event.preventDefault();
    if (target !== branch) {
      if (event.key === "ArrowLeft") branch.focus();
    } else if ((branch.getAttribute("aria-expanded") === "true") !== (event.key === "ArrowRight")) {
      branch.click();
    } else if (event.key === "ArrowRight") {
      branch.nextElementSibling?.querySelector<HTMLButtonElement>("[role=option]:enabled")?.focus();
    }
    return;
  }
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  if (target.tagName === "INPUT" && ["Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const rows = Array.from(menu.querySelectorAll<HTMLButtonElement>(".project-tree__branch, [role=option]:enabled"));
  const index = rows.indexOf(target as HTMLButtonElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : index + (event.key === "ArrowDown" ? 1 : -1);
  if (next < 0) menu.querySelector("input")?.focus();
  else rows[next]?.focus();
}

type PickerPopoverProps = Pick<ComponentProps<typeof Popover.Content>,
  "id" | "aria-label" | "className" | "onKeyDown" | "onClickCapture" | "onCloseAutoFocus" | "children"> & {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  trigger: ReactNode;
  triggerProps?: ComponentProps<typeof Popover.Trigger> & Record<`data-${string}`, unknown>;
};

// Searchable pickers share portal placement and keyboard ownership. The
// caller owns the query, paging and selection rules, including remote data.
export function PickerPopover({ open, onOpenChange, trigger, triggerProps, ...content }: PickerPopoverProps) {
  return <Popover.Root open={open} onOpenChange={onOpenChange}>
    <Popover.Trigger asChild={!triggerProps} {...triggerProps} onKeyDown={event => {
      if (!open && !event.currentTarget.disabled && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 &&
          (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        onOpenChange(true);
      }
    }}>{trigger}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content align="start" sideOffset={4} collisionPadding={8} {...content}
        onEscapeKeyDown={event => {
          event.stopPropagation();
          if (event.isComposing || event.keyCode === 229) event.preventDefault();
        }} />
    </Popover.Portal>
  </Popover.Root>;
}

type PopupContent = {
  query: string;
  close: () => void;
};

type SelectionPopupProps = Omit<SelectControlProps<string>, "options" | "onValueChange"> & {
  hasSelection: boolean;
  selectedLabel: ReactNode;
  prefix?: ReactNode;
  searchPlaceholder: string;
  searchable?: boolean;
  hasMatches?: (query: string) => boolean;
  children: (content: PopupContent) => ReactNode;
};

// The project switcher is part of the initial application shell. Keep the
// trigger lightweight and mount the results only while the popup is open.
export function SelectionPopup({
  value, ariaLabel, ariaInvalid, ariaDescribedBy, ariaLabelledBy, ariaRequired, id, ref, title, onFocus, onBlur,
  className, placeholder, size = "default", compactControl, disabled, searchable, searchPlaceholder, hasMatches,
  hasSelection, selectedLabel, prefix, children
}: SelectionPopupProps) {
  const popupId = useId();
  const modal = useContext(ModalPopupContext);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  useImperativeHandle(ref, () => trigger.current!, []);
  if (disabled && open) setOpen(false);
  useEffect(() => {
    if (!disabled && restore.current) {
      restore.current = false;
      if (document.activeElement === document.body) trigger.current?.focus({ preventScroll: true });
    }
  }, [disabled]);
  const query = search.trim().toLocaleLowerCase();
  const changeOpen = (next: boolean) => {
    if (next && !searchable) setSearch("");
    setOpen(next);
  };
  const searchField = <SearchField value={search} onValueChange={setSearch} disabled={disabled}
    onKeyDown={searchable ? event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !["ArrowDown", "Enter"].includes(event.key)) return;
      event.preventDefault();
      changeOpen(true);
    } : undefined}
    ariaLabel={"搜索" + (ariaLabel ?? "选项")} placeholder={searchPlaceholder} />;
  const control = <PickerPopover open={open && !disabled} onOpenChange={changeOpen}
    triggerProps={{
      type: "button", ref: trigger, role: "combobox", "aria-haspopup": "dialog",
      "aria-controls": open ? popupId : undefined, "aria-expanded": open && !disabled, id,
      "data-slot": "select-trigger", "data-value": value, "data-placeholder": !hasSelection || undefined, "data-size": size,
      "data-compact-control": compactControl ?? (size === "filter" ? "filter" : undefined),
      disabled, "data-disabled": disabled ? "" : undefined, onFocus, onBlur,
      "aria-label": ariaLabel, "aria-labelledby": ariaLabelledBy, "aria-invalid": ariaInvalid,
      "aria-describedby": ariaDescribedBy, "aria-required": ariaRequired,
      title, className: ["select-control", size === "filter" && "compact-filter-control", className].filter(Boolean).join(" ")
    }}
    trigger={<>
      <span className="project-tree__value">
        {prefix && <span>{prefix}</span>}<span data-slot="select-value">{selectedLabel ?? placeholder}</span>
      </span>
      <ChevronDown aria-hidden="true" className="select-control__chevron" />
    </>}
    id={popupId} className={"select-menu project-tree__menu" + (modal ? " select-menu--modal" : "")}
    aria-label={(ariaLabel ?? "") + "选项"}
    onKeyDown={navigateMenu}
    onClickCapture={event => {
      // A selection can immediately open a discard confirmation. Give it
      // a stable return target before the selected option unmounts.
      if ((event.target as Element).closest('[role="option"]:enabled')) trigger.current?.focus({ preventScroll: true });
    }}
    onCloseAutoFocus={() => { restore.current = trigger.current?.disabled ?? false; }}>
    {!searchable && searchField}
    {open && !disabled && children({ query, close: () => setOpen(false) })}
  </PickerPopover>;
  return searchable ? <div className="space-y-2">{searchField}{control}
    {query && !open && hasMatches && !hasMatches(query) && <p role="status">没有匹配项。</p>}
  </div> : control;
}

export function SelectionOption({ item, selected, onSelect }: {
  item: SelectOption; selected: boolean; onSelect: () => void;
}) {
  return <button type="button" role="option" aria-disabled={item.disabled}
    className="select-menu__item project-tree__option" disabled={item.disabled} data-disabled={item.disabled || undefined}
    data-value={item.value} aria-selected={selected} data-state={selected ? "checked" : "unchecked"}
    onClick={onSelect}>
    <span>{item.label}</span>{selected && <Check size={14} aria-hidden="true" />}
  </button>;
}

type SelectionResultsProps<T> = {
  query: string;
  rows: readonly T[];
  selectedIndex: number;
  leading?: ReactNode;
  emptyLabel?: string;
  children: (pageRows: readonly T[]) => ReactNode;
};

export function SelectionResults<T>(props: SelectionResultsProps<T>) {
  // Remount only the paged results when searching. Keep the field and index intact.
  return <ResultPage key={props.query} {...props} />;
}

function ResultPage<T>({ rows, query, selectedIndex, leading, emptyLabel, children }: SelectionResultsProps<T>) {
  const resultsRef = useRef<HTMLDivElement>(null);
  const [requestedPage, setRequestedPage] = useState<number>();
  const pages = Math.ceil(rows.length / OPTION_PAGE_SIZE);
  const initialPage = query ? 0 : Math.max(0, Math.floor(selectedIndex / OPTION_PAGE_SIZE));
  const page = Math.min(requestedPage ?? initialPage, Math.max(0, pages - 1));
  const offset = page * OPTION_PAGE_SIZE;
  const pageRows = rows.slice(offset, offset + OPTION_PAGE_SIZE);
  useLayoutEffect(() => {
    // Only scroll this viewport. scrollIntoView can move the underlying page
    // or the dialog that owns the trigger.
    if (query || requestedPage !== undefined || selectedIndex < 0) return;
    const viewport = resultsRef.current;
    const selected = viewport?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
    if (!viewport || !selected) return;
    // Radix measures the available height after the portal mounts.
    const frame = requestAnimationFrame(() => {
      const bounds = viewport.getBoundingClientRect();
      const row = selected.getBoundingClientRect();
      if (row.bottom > bounds.bottom || row.top < bounds.top) {
        viewport.scrollTop += row.top - bounds.top - (bounds.height - row.height) / 2;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [query, requestedPage, selectedIndex]);
  const movePage = (next: number) => {
    setRequestedPage(next);
    if (resultsRef.current) {
      resultsRef.current.scrollTop = 0;
      resultsRef.current.focus({ preventScroll: true });
    }
  };
  return <>
    <div className="project-tree__options" ref={resultsRef} tabIndex={-1}>
      {leading}
      <div key={page} data-match-count={rows.length}>{children(pageRows)}</div>
    </div>
    {pages > 1 && <div className="project-tree__pager">
      <span aria-live="polite">第 {offset + 1}–{offset + pageRows.length} 项，共 {rows.length} 项</span>
      {[-1, 1].map(step => <button key={step} type="button" data-page-step={step}
        disabled={page + step < 0 || page + step >= pages}
        onClick={() => movePage(page + step)}>{step < 0 ? "上一页" : "下一页"}</button>)}
    </div>}
    {!rows.length && <p role="status">{query ? "没有匹配项。" : emptyLabel ?? "暂无可选项"}</p>}
  </>;
}

function projectFields(item: ProjectOption, summary?: Summary) {
  return [platformLabel(item.platformNames ?? summary?.platformNames), item.label, projectId(item), item.code, summary?.name, summary?.code]
    .filter((field): field is string => typeof field === "string").map(field => field.toLocaleLowerCase());
}

function ProjectResults({ options, value, onValueChange, query, close }: ProjectSelectProps & PopupContent) {
  const directory = useContext(Directory);
  const { actions, index } = useMemo(() => {
    const actions: ProjectOption[] = [];
    const index: { item: ProjectOption; names: Names; fields: string[] }[] = [];
    for (const item of options) {
      if (item.hidden) continue;
      if (standalone(item)) {
        actions.push(item);
        continue;
      }
      const summary = directory.get(projectId(item));
      index.push({ item, names: item.platformNames ?? summary?.platformNames, fields: projectFields(item, summary) });
    }
    // Keep platforms contiguous across pages even when the caller interleaves them.
    return { actions, index: index.length > OPTION_PAGE_SIZE
      ? groupProjects(index, row => row.names).flatMap(group => group.items) : index };
  }, [options, directory]);
  const visible = query ? index.filter(row => row.fields.some(field => field.includes(query))) : index;
  const option = (item: ProjectOption) => <SelectionOption key={item.value} item={item} selected={value === item.value} onSelect={() => {
    close();
    if (item.value !== value) onValueChange(item.value);
  }} />;
  return <SelectionResults query={query} rows={visible} emptyLabel="暂无可选项目"
    selectedIndex={visible.findIndex(row => row.item.value === value)}
    leading={actions.length > 0 && <div role="listbox" aria-label="项目范围">{actions.map(option)}</div>}>
    {rows => <ProjectTree optionLists items={rows} projectId={row => projectId(row.item)} itemKey={row => row.item.value}
      platformNames={row => row.names} selectedId={value} query={query}>{row => option(row.item)}</ProjectTree>}
  </SelectionResults>;
}

export function ProjectSelectControl({ value, onValueChange, options, ariaLabel = "项目", title, ...props }: ProjectSelectProps) {
  const directory = useContext(Directory);
  const selected = options.find(item => item.value === value);
  const selectedNames = selected && !standalone(selected) ? selected.platformNames ?? directory.get(projectId(selected))?.platformNames : undefined;
  const prefix = selectedNames ? platformLabel(selectedNames) + " / " : "";
  return <SelectionPopup {...props} value={value} ariaLabel={ariaLabel} hasSelection={Boolean(selected)}
    selectedLabel={selected?.label} prefix={prefix} title={title ?? (typeof selected?.label === "string" ? prefix + selected.label : undefined)}
    searchPlaceholder="搜索平台、项目或代号"
    hasMatches={query => options.some(item => !item.hidden && !standalone(item)
      && projectFields(item, directory.get(projectId(item))).some(field => field.includes(query)))}>
    {content => <ProjectResults {...content} options={options} value={value} onValueChange={onValueChange} />}
  </SelectionPopup>;
}
