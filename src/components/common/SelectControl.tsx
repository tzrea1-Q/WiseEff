import { isValidElement, useEffect, useImperativeHandle, useMemo, useRef, type FocusEventHandler, type ReactNode, type Ref } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SelectionOption, SelectionPopup, SelectionResults } from "./ProjectTree";

export type SelectOption<Value extends string = string> = {
  value: Value;
  label: ReactNode;
  searchText?: string;
  disabled?: boolean;
  /** Retain the selected label without offering this value in the menu. */
  hidden?: boolean;
};

export type SelectControlProps<Value extends string> = {
  value: Value;
  onValueChange: (value: Value) => void;
  options: ReadonlyArray<SelectOption<Value>>;
  ariaLabel?: string;
  ariaInvalid?: boolean;
  ariaDescribedBy?: string;
  ariaLabelledBy?: string;
  ariaRequired?: boolean;
  id?: string;
  ref?: Ref<HTMLButtonElement>;
  title?: string;
  onFocus?: FocusEventHandler<HTMLButtonElement>;
  onBlur?: FocusEventHandler<HTMLButtonElement>;
  className?: string;
  placeholder?: string;
  size?: "default" | "sm" | "filter";
  compactControl?: "filter" | "sort" | "pagination";
  disabled?: boolean;
  /** Keep a dedicated search field above the trigger, even for short lists. */
  externalSearch?: boolean;
  /** Always include a search box inside the menu, even for short lists. */
  searchInPopup?: boolean;
};

function labelText(label: ReactNode): string {
  if (typeof label === "string" || typeof label === "number") return String(label);
  if (Array.isArray(label)) return label.map(labelText).join("");
  return isValidElement<{ children?: ReactNode }>(label) ? labelText(label.props.children) : "";
}

function matches(option: SelectOption, query: string) {
  return !query || option.value.toLocaleLowerCase().includes(query) || labelText(option.label).toLocaleLowerCase().includes(query) ||
    Boolean(option.searchText?.toLocaleLowerCase().includes(query));
}

// A short list retains the existing typeahead and compact trigger. Radix Select
// mounts even its closed options, so use the shared paged popup for long lists.
export function SelectControl<Value extends string>(props: SelectControlProps<Value>) {
  if (props.searchInPopup || props.externalSearch || props.options.length >= 20) return <FilteredSelect {...props} />;
  return <ShortSelect {...props} />;
}

function FilteredSelect<Value extends string>({ options, onValueChange, externalSearch, searchInPopup: _searchInPopup, ...trigger }: SelectControlProps<Value>) {
  const selected = useMemo(() => options.find(item => item.value === trigger.value), [options, trigger.value]);
  const label = trigger.ariaLabel ?? "选项";
  return <SelectionPopup {...trigger} hasSelection={!!selected} selectedLabel={selected?.label}
    title={trigger.title ?? (typeof selected?.label === "string" ? selected.label : undefined)}
    searchable={externalSearch} searchPlaceholder={"搜索" + label}
    hasMatches={query => options.some(item => !item.hidden && item.value !== "" && matches(item, query))}>
    {({ query, close }) => {
      const rows = options.filter(item => !item.hidden && item.value !== "" && matches(item, query));
      const empty = options.find(item => !item.hidden && item.value === "");
      const option = (item: SelectOption<Value>) =>
        <SelectionOption key={item.value} item={item} selected={item.value === trigger.value} onSelect={() => {
          close();
          if (item.value !== trigger.value) onValueChange(item.value);
        }} />;
      return <SelectionResults rows={rows} query={query}
        selectedIndex={selected ? rows.indexOf(selected) : -1}
        leading={empty && <div role="listbox" aria-label={label + "范围"}>{option(empty)}</div>}>
        {page => page.length > 0 && <div role="listbox" aria-label={label}>{page.map(option)}</div>}
      </SelectionResults>;
    }}
  </SelectionPopup>;
}

// Encode every value so an empty option is valid without reserving any business value.
const VALUE_PREFIX = "select-control:";

function ShortSelect<Value extends string>({
  value,
  onValueChange,
  options,
  ariaLabel,
  ariaInvalid,
  ariaDescribedBy,
  ariaLabelledBy,
  ariaRequired,
  id,
  ref,
  title,
  onFocus,
  onBlur,
  className,
  placeholder,
  size,
  compactControl,
  disabled = false
}: SelectControlProps<Value>) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const restoreAfterLoading = useRef(false);
  useImperativeHandle(ref, () => triggerRef.current!, []);
  useEffect(() => {
    if (disabled || !restoreAfterLoading.current) return;
    restoreAfterLoading.current = false;
    // Radix cannot focus a trigger disabled by the selection's async work.
    // Restore only when focus is still unclaimed; another input/dialog owns it otherwise.
    if (document.activeElement === document.body) triggerRef.current?.focus({ preventScroll: true });
  }, [disabled]);
  const selectValue = value === "" && !options.some((option) => option.value === "") ? "" : VALUE_PREFIX + value;
  return (
    <Select value={selectValue} onValueChange={(nextValue) => onValueChange(nextValue.slice(VALUE_PREFIX.length) as Value)} disabled={disabled}>
      <SelectTrigger ref={triggerRef} id={id} data-value={value} data-compact-control={compactControl ?? (size === "filter" ? "filter" : undefined)} size={size} title={title} onFocus={onFocus} onBlur={onBlur} aria-label={ariaLabel} aria-labelledby={ariaLabelledBy} aria-invalid={ariaInvalid} aria-describedby={ariaDescribedBy} aria-required={ariaRequired} className={className}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent
        className="max-h-64 [&_[data-radix-select-viewport]]:max-h-64"
        position="popper"
        sideOffset={4}
        onCloseAutoFocus={() => { restoreAfterLoading.current = triggerRef.current?.disabled ?? false; }}
      >
        {options.map((option) => (
          <SelectItem key={option.value} data-value={option.value} value={VALUE_PREFIX + option.value} hidden={option.hidden} disabled={option.disabled || option.hidden}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
