import { useState, type ReactElement, type ReactNode } from "react";
import { Tooltip } from "radix-ui";

export function TooltipProvider({ children }: { children: ReactNode }) {
  return <Tooltip.Provider delayDuration={0}>{children}</Tooltip.Provider>;
}

// Keep the trigger mounted across sidebar resizes. Expanded links already
// display their name and must not point aria-describedby at a missing tooltip.
export function SidebarTooltip({ label, children }: { label?: string; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  if (!label && open) setOpen(false);
  return (
    <Tooltip.Root open={open} onOpenChange={next => setOpen(Boolean(label) && next)}>
      <Tooltip.Trigger asChild data-slot="tooltip-trigger">{children}</Tooltip.Trigger>
      {label && (
        <Tooltip.Portal>
          <Tooltip.Content data-slot="tooltip-content" side="right"
            className="z-50 inline-flex w-fit max-w-xs origin-(--radix-tooltip-content-transform-origin) items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs text-background data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-[state=instant-open]:animate-in data-[state=instant-open]:fade-in-0 data-[state=instant-open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95">
            {label}
            <Tooltip.Arrow className="z-50 size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-[2px] bg-foreground fill-foreground" />
          </Tooltip.Content>
        </Tooltip.Portal>
      )}
    </Tooltip.Root>
  );
}
