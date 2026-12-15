import { SelectControl } from "./SelectControl";

/** Search keeps the current selection even when its label is filtered out. */
export function SearchableSelectControl({ id, ariaLabel, value, options, disabled, onValueChange }: {
  id: string; ariaLabel: string; value: string; options: Array<{ value: string; label: string }>;
  disabled?: boolean; onValueChange: (value: string) => void;
}) {
  return <SelectControl id={id} ariaLabel={ariaLabel} value={value} options={options} externalSearch
    disabled={disabled} onValueChange={onValueChange} />;
}
