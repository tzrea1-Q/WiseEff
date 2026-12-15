import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ModalDialog } from "@/components/common/ModalDialog";

export type ConfirmDialogProps = {
  open: boolean;
  className?: string;
  title: string;
  headerExtra?: ReactNode;
  /** State the blast radius here, not just the action name. */
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "primary" | "danger";
  pending?: boolean;
  confirmDisabled?: boolean;
  pendingLabel?: string;
  /**
   * An extra risk the user must tick before confirming, used when a validation gate
   * reports `requiresConfirmation`. Confirming stays disabled until it is acknowledged.
   */
  acknowledgement?: ReactNode;
  /** Reset acknowledgement when preview evidence changes without remounting the dialog. */
  acknowledgementKey?: string;
  /** Additional fields the confirmation collects, such as an audit reason. */
  extra?: ReactNode;
  error?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * The house confirmation step for irreversible governance operations, following the
 * DeleteProjectDialog pattern on top of the shared modal contract.
 */
export function ConfirmDialog({
  open,
  className,
  title,
  headerExtra,
  description,
  confirmLabel,
  cancelLabel = "取消",
  tone = "primary",
  pending = false,
  confirmDisabled = false,
  pendingLabel,
  acknowledgement,
  acknowledgementKey,
  extra,
  error = "",
  onConfirm,
  onCancel
}: ConfirmDialogProps) {
  const [accepted, setAccepted] = useState<{ title: string; key?: string; text?: string } | null>(null);
  const riskText = typeof acknowledgement === "string" ? acknowledgement : undefined;
  // Changing the evidence must block this render, even before effects run.
  // Forget the old consent so switching back cannot silently restore it.
  const acknowledged = open && Boolean(acknowledgement) && accepted !== null &&
    accepted.title === title && accepted.key === acknowledgementKey && accepted.text === riskText;
  if (accepted && !acknowledged) setAccepted(null);
  const blocked = Boolean(acknowledgement) && !acknowledged;

  const errorId = useId();
  const errorRef = useRef<HTMLDivElement>(null);
  const hasError = Boolean(error);
  useEffect(() => {
    const alert = errorRef.current;
    if (!pending && alert && alert.closest('[role="dialog"]') === document.activeElement) {
      alert.scrollIntoView?.({ block: "nearest" });
    }
  }, [open, pending, hasError]);

  return (
    <ModalDialog
      open={open}
      onDismiss={pending ? undefined : onCancel}
      className={`confirm-dialog governance-confirm-dialog${className ? ` ${className}` : ""}`}
      backdropClassName="param-admin-modal-backdrop"
      describedBy
    >
      {({ titleId, descriptionId }) => (
        <>
          {headerExtra ? <div className="grid gap-4"><h2 id={titleId}>{title}</h2>{headerExtra}</div> : <h2 id={titleId}>{title}</h2>}
          <div className="confirm-dialog__scroll">
            <div id={descriptionId} className="governance-confirm-dialog__body">
              {description}
            </div>
            {extra}
            {acknowledgement ? (
              <label className="governance-confirm-dialog__acknowledge">
                <input
                  type="checkbox"
                  checked={acknowledged}
                  disabled={pending}
                  onChange={(event) => setAccepted(event.target.checked ? { title, key: acknowledgementKey, text: riskText } : null)}
                />
                <span>{acknowledgement}</span>
              </label>
            ) : null}
            {hasError ? (
              <div ref={errorRef} id={errorId} className="governance-confirm-dialog__error" role="alert">
                {error}
              </div>
            ) : null}
          </div>
          <div className="dialog-actions" aria-busy={pending}>
            <button className="button subtle" type="button" data-variant="outline" disabled={pending} onClick={onCancel}>
              {cancelLabel}
            </button>
            <button
              className={`button ${tone}`}
              type="button"
              data-variant={tone === "danger" ? "destructive" : "default"}
              data-destructive={tone === "danger" || undefined}
              data-primary-action={tone === "primary" || undefined}
              aria-describedby={hasError ? errorId : undefined}
              aria-live="polite"
              disabled={pending || blocked || confirmDisabled}
              onClick={(event) => {
                // Disabled buttons lose focus in the browser. Keep keyboard
                // navigation in this dialog while the owner submits or retries.
                event.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
                onConfirm();
              }}
            >
              {pending ? (pendingLabel ?? "处理中…") : confirmLabel}
            </button>
          </div>
        </>
      )}
    </ModalDialog>
  );
}
