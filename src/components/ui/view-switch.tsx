import { Fragment, useId, type KeyboardEvent, type ReactNode } from "react";
import { RadioGroup, Tabs } from "radix-ui";
import { handleSpaLinkClick } from "@/linear-template/spaLinkNavigation";

import "./view-switch.css";

type ViewSwitchItem = {
  value: string;
  label: ReactNode;
  disabled?: boolean;
  title?: string;
};

type Destination = ViewSwitchItem & { group?: string; href?: string };

type ViewSwitchProps = {
  ariaLabel: string;
  value: string;
  onValueChange: (value: string) => void;
} & (
  | { variant: "toggle" | "toggle-outline"; items: ViewSwitchItem[] }
  | { variant: "section" | "page"; items: Destination[] }
  | { variant: "tabs"; items: (ViewSwitchItem & { id: string; panelId: string })[] }
);

function handleNavigationRovingFocus(event: KeyboardEvent<HTMLElement>) {
  const nav = event.currentTarget.closest("nav");
  if (!nav) return;
  const items = [...nav.querySelectorAll<HTMLElement>("button.view-switch__item:not(:disabled), a.view-switch__item[href]")];
  const current = items.indexOf(event.currentTarget);
  if (current < 0) return;
  let next: number;
  switch (event.key) {
    case "Home":
      next = 0;
      break;
    case "End":
      next = items.length - 1;
      break;
    case "ArrowRight":
      next = (current + 1) % items.length;
      break;
    case "ArrowLeft":
      next = (current - 1 + items.length) % items.length;
      break;
    default:
      return;
  }
  event.preventDefault();
  items[next]?.focus();
}

export function ViewSwitch({ variant, ariaLabel, value, onValueChange, items }: ViewSwitchProps) {
  const captionId = useId();
  if (variant === "toggle" || variant === "toggle-outline") {
    return (
      <RadioGroup.Root className={`view-switch view-switch--toggle${variant === "toggle-outline" ? " view-switch--toggle-outline" : ""}`} aria-label={ariaLabel}
        value={value} onValueChange={onValueChange}>
        {items.map((item) => (
          <RadioGroup.Item key={item.value} value={item.value} className="view-switch__item" disabled={item.disabled}
            title={item.title}>
            {item.label}
          </RadioGroup.Item>
        ))}
      </RadioGroup.Root>
    );
  }
  if (variant === "tabs") {
    return (
      <Tabs.Root value={value} onValueChange={onValueChange} activationMode="manual">
        <Tabs.List className="view-switch view-switch--tabs" aria-label={ariaLabel}>
          {items.map((item) => (
            <Tabs.Trigger key={item.value} value={item.value} id={item.id} aria-controls={item.panelId}
              className="view-switch__item" disabled={item.disabled} title={item.title}>
              {item.label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
      </Tabs.Root>
    );
  }
  const renderDestination = (item: Destination) => {
    const props = {
      className: "view-switch__item",
      title: item.title,
      "aria-current": item.value === value ? "page" as const : undefined,
      onKeyDown: handleNavigationRovingFocus
    };
    const href = item.disabled ? undefined : item.href;
    return href ? <a key={item.value} {...props} href={href}
      onClick={(event) => handleSpaLinkClick(event, href, () => onValueChange(item.value))}>{item.label}</a>
      : <button key={item.value} {...props} type="button" disabled={item.disabled}
        onClick={() => onValueChange(item.value)}>{item.label}</button>;
  };

  const groups: { caption?: string; items: Destination[] }[] = [];
  if (variant === "page") {
    for (const item of items) {
      const previous = groups.at(-1);
      if (previous && previous.caption === item.group) {
        previous.items.push(item);
      } else {
        groups.push({ caption: item.group, items: [item] });
      }
    }
  }

  return (
    <nav className={`view-switch view-switch--${variant}`} aria-label={ariaLabel}>
      {variant === "page" ? groups.map(({ caption, items: groupItems }, index) => {
        const id = `${captionId}-${index}`;
        const key = groupItems[0].value;
        const buttons = groupItems.map(renderDestination);
        return caption ? (
          <div className="view-switch__group" key={key} role="group" aria-labelledby={id}>
            <span className="view-switch__caption" id={id}>{caption}</span>
            {buttons}
          </div>
        ) : <Fragment key={key}>{buttons}</Fragment>;
      }) : items.map(renderDestination)}
    </nav>
  );
}
