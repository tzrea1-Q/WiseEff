import { Fragment, useContext, useRef, useState, type ReactElement } from "react";
import { DropdownMenu } from "radix-ui";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { presentError } from "@/infrastructure/http/presentError";
import { ConfirmDialog, type ConfirmDialogProps } from "./ConfirmDialog";
import { ModalPopupContext } from "./ModalPopupContext";
import "./row-action-menu.css";

type RowAction = {
  id: string;
  label: string;
  ariaLabel?: string;
  descriptionId?: string;
  description?: string;
  title?: string;
  disabled?: boolean;
  onSelect: () => void | Promise<void>;
};

// JSX is recreated on each render. Its owner must identify the evidence
// behind the preview so rerenders are distinct from changes in impact.
type RowConfirmation = Pick<ConfirmDialogProps, "title" | "description" | "confirmLabel" | "acknowledgement" | "acknowledgementKey"> &
  ({ description: string; acknowledgement?: string } | { acknowledgementKey: string });

function sameEvidence(previous: RowConfirmation, next: RowConfirmation) {
  const text = (value: unknown) => typeof value === "string" ? value : undefined;
  return previous.title === next.title && previous.confirmLabel === next.confirmLabel &&
    previous.acknowledgementKey === next.acknowledgementKey &&
    text(previous.description) === text(next.description) &&
    text(previous.acknowledgement) === text(next.acknowledgement);
}

type DestructiveRowAction = RowAction & {
  destructive: true;
  /** A temporary write lock does not revoke the authority to retry. */
  busy?: boolean;
  confirmation: RowConfirmation;
};

type ConfirmedElsewhereRowAction = Omit<RowAction, "onSelect"> & {
  destructive: true;
  onRequestConfirmation: () => void;
};

export type RowActionMenuProps = {
  label: string;
  triggerLabel?: string;
  triggerText?: string;
  /** Lazy pages can supply their primary action without importing Ant in the shell. */
  renderTrigger?: (pending: boolean) => ReactElement;
  primaryAction?: RowAction & { destructive?: false };
  items: readonly (RowAction & { destructive?: false } | DestructiveRowAction | ConfirmedElsewhereRowAction)[];
};

export function RowActionMenu({ label, triggerLabel, triggerText = "更多", renderTrigger, primaryAction, items }: RowActionMenuProps) {
  const modalPopup = useContext(ModalPopupContext);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const focusHandedOff = useRef(false);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<(DestructiveRowAction & { expired?: boolean }) | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  // Permissions and available actions can change while a confirmation is open.
  const current = selected && !selected.expired ? items.find((item): item is DestructiveRowAction =>
    "confirmation" in item && item.id === selected.id && sameEvidence(selected.confirmation, item.confirmation)
  ) : undefined;
  const unavailable = !current || current.disabled;
  // Restoring permission must not revive an earlier confirmation or popup.
  if (open && !items.length) setOpen(false);
  if (selected && !selected.expired && unavailable) setSelected({ ...selected, expired: true });

  async function run(action: () => void | Promise<void>) {
    if (pending) return;
    setError("");
    try {
      const result = action();
      if (result) {
        setPending(true);
        await result;
      }
      setSelected(null);
    } catch (failure) {
      setError(presentError(failure, "操作失败，请重试。"));
    } finally {
      setPending(false);
    }
  }

  function choose(item: RowActionMenuProps["items"][number]) {
    if (pending || item.disabled || ("confirmation" in item && item.busy)) return;
    // Establish the return target before the action can open another dialog.
    // Radix's deferred close must not steal focus back from that dialog.
    focusHandedOff.current = true;
    triggerRef.current?.focus();
    if ("onRequestConfirmation" in item) {
      void run(item.onRequestConfirmation);
    } else if (item.destructive) {
      setError("");
      setSelected(item);
    } else {
      void run(item.onSelect);
    }
  }

  return (
    <div className="row-action-menu" role="group" aria-label={label} aria-busy={pending || undefined}>
      {primaryAction && <Button type="button" size="sm" variant="outline" title={primaryAction.title} aria-label={primaryAction.ariaLabel}
        disabled={primaryAction.disabled} aria-disabled={pending || undefined} onClick={() => void run(primaryAction.onSelect)}>
        {primaryAction.label}
      </Button>}
      {items.length > 0 && <DropdownMenu.Root modal={false} open={open} onOpenChange={(next) => {
        if (next && pending) return;
        if (next) focusHandedOff.current = false;
        setOpen(next);
      }}>
        <DropdownMenu.Trigger asChild ref={triggerRef}>
          {renderTrigger ? renderTrigger(pending) :
            <Button type="button" size="sm" variant="outline" aria-disabled={pending || undefined}
              aria-label={triggerLabel ?? `${label}：${triggerText}`}>{triggerText}<ChevronDown aria-hidden="true" className="size-3" /></Button>}
        </DropdownMenu.Trigger>
        {open && <DropdownMenu.Portal>
          <DropdownMenu.Content className={`row-action-menu__content${modalPopup ? " row-action-menu__content--modal" : ""}`}
            align="end" sideOffset={4} collisionPadding={8} onClick={(event) => event.stopPropagation()}
            onCloseAutoFocus={(event) => { if (focusHandedOff.current) event.preventDefault(); }}>
            {items.map((item, index) => <Fragment key={item.id}>
              {index > 0 && Boolean(items[index - 1]?.destructive) !== Boolean(item.destructive) &&
                <div className="row-action-menu__separator" role="separator" />}
              <DropdownMenu.Item className="row-action-menu__item button-size-sm" title={item.title}
                aria-label={item.ariaLabel} aria-describedby={item.descriptionId} textValue={item.label}
                data-destructive={item.destructive || undefined} disabled={item.disabled || ("confirmation" in item && item.busy)} onSelect={() => choose(item)}>
                <span>{item.label}</span>
                {item.description ? <span className="row-action-menu__description">{item.description}</span> : null}
              </DropdownMenu.Item>
            </Fragment>)}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>}
      </DropdownMenu.Root>}
      {error && !selected && <span className="row-action-menu__error" role="alert">{error}</span>}
      {selected && <ConfirmDialog open {...(current ?? selected).confirmation} tone="danger" pending={pending}
        confirmDisabled={unavailable || current?.busy}
        error={!pending && unavailable ? [error, "当前操作已不可用，请取消后重新检查。"].filter(Boolean).join(" ") : error}
        onCancel={() => { setError(""); setSelected(null); }}
        onConfirm={() => { if (current && !current.disabled && !current.busy) void run(current.onSelect); }} />}
    </div>
  );
}
