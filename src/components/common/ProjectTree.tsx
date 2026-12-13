import { createContext, Fragment, useCallback, useContext, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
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
  return [...groups.values()].sort((a, b) => priority(a.key) - priority(b.key) || a.label.localeCompare(b.label, "zh-CN", { numeric: true }));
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

function navigateMenu(event: KeyboardEvent<HTMLDivElement>) {
  const target = event.target as HTMLElement;
  if (target.tagName === "INPUT" && event.key === "Enter") {
    event.preventDefault();
    if (event.nativeEvent.isComposing || !(target as HTMLInputElement).value.trim()) return;
    const results = event.currentTarget.querySelectorAll<HTMLButtonElement>(".project-tree__children [role=option]:enabled");
    if (results.length === 1) results[0]?.click();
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
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".project-tree__branch, [role=option]:enabled"));
  const index = rows.indexOf(target as HTMLButtonElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : index + (event.key === "ArrowDown" ? 1 : -1);
  if (next < 0) event.currentTarget.querySelector("input")?.focus();
  else rows[next]?.focus();
}

export function ProjectSelectControl({
  value, onValueChange, options, ariaLabel = "项目", ariaInvalid, ariaDescribedBy, ariaLabelledBy, ariaRequired,
  id, ref, title, onFocus, onBlur, className, placeholder, size = "default", compactControl, disabled, searchable
}: ProjectSelectProps) {
  const directory = useContext(Directory);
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
  const projectId = (item: ProjectOption) => item.projectId ?? item.value;
  const names = (item: ProjectOption) => item.platformNames ?? directory.get(projectId(item))?.platformNames;
  const standalone = (item: ProjectOption) => item.standalone || item.value === "";
  const selected = options.find(item => item.value === value);
  const selectedNames = selected && !standalone(selected) ? names(selected) : undefined;
  const prefix = selectedNames ? platformLabel(selectedNames) + " / " : "";
  const query = search.trim().toLocaleLowerCase();
  const visible = options.filter(item => !item.hidden && !standalone(item) && (!query || [
    platformLabel(names(item)), item.label, projectId(item), item.code, directory.get(projectId(item))?.name, directory.get(projectId(item))?.code
  ].some(text => typeof text === "string" && text.toLocaleLowerCase().includes(query))));
  const actions = options.filter(item => !item.hidden && standalone(item));
  const option = (item: ProjectOption) => <button key={item.value} type="button" role="option" aria-disabled={item.disabled}
    className="select-menu__item project-tree__option" disabled={item.disabled} data-disabled={item.disabled || undefined}
    data-value={item.value} aria-selected={value === item.value} data-state={value === item.value ? "checked" : "unchecked"}
    onClick={() => {
      setOpen(false);
      if (item.value !== value) onValueChange(item.value);
    }}>
    <span>{item.label}</span>{value === item.value && <Check size={14} aria-hidden="true" />}
  </button>;
  const searchField = <SearchField value={search} onValueChange={setSearch} disabled={disabled}
    ariaLabel={"搜索" + ariaLabel} placeholder="搜索平台、项目或代号" />;
  const control = <Popover.Root open={open && !disabled} onOpenChange={next => {
    setOpen(next);
    if (next && !searchable) setSearch("");
  }}>
    <Popover.Trigger asChild>
      <button type="button" ref={trigger} role="combobox" aria-haspopup="dialog" aria-controls={open ? popupId : undefined} aria-expanded={open && !disabled} id={id} data-slot="select-trigger"
        data-value={value} data-placeholder={!selected || undefined} data-size={size}
        data-compact-control={compactControl ?? (size === "filter" ? "filter" : undefined)}
        disabled={disabled} onFocus={onFocus} onBlur={onBlur} aria-label={ariaLabel} aria-labelledby={ariaLabelledBy}
        aria-invalid={ariaInvalid} aria-describedby={ariaDescribedBy} aria-required={ariaRequired}
        title={title ?? (typeof selected?.label === "string" ? prefix + selected.label : undefined)}
        className={["select-control", size === "filter" && "compact-filter-control", className].filter(Boolean).join(" ")}
        onKeyDown={event => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!searchable) setSearch("");
            setOpen(true);
          }
        }}>
        <span className="project-tree__value">
          {prefix && <span>{prefix}</span>}<span data-slot="select-value">{selected?.label ?? placeholder}</span>
        </span>
        <ChevronDown aria-hidden="true" className="select-control__chevron" />
      </button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content id={popupId} className={"select-menu project-tree__menu" + (modal ? " select-menu--modal" : "")}
        aria-label={ariaLabel + "选项"} align="start" sideOffset={4} collisionPadding={8}
        onKeyDown={navigateMenu} onEscapeKeyDown={event => event.stopPropagation()}
        onCloseAutoFocus={() => { restore.current = trigger.current?.disabled ?? false; }}>
        {!searchable && searchField}
        <div className="project-tree__options">
          {actions.length > 0 && <div role="listbox" aria-label="项目范围">{actions.map(option)}</div>}
          <ProjectTree optionLists items={visible} projectId={projectId} itemKey={item => item.value} platformNames={names}
            selectedId={value} query={query}>{option}</ProjectTree>
        </div>
        {!visible.length && <p role="status">{query ? "没有匹配项。" : "暂无可选项目"}</p>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
  return searchable ? <div className="space-y-2">{searchField}{control}
    {query && !visible.length && !open && <p role="status">没有匹配项。</p>}
  </div> : control;
}
