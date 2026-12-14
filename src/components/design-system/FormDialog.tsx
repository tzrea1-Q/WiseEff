import { useRef, type FormEvent, type ReactNode } from "react";
import { Button } from "antd";
import { ModalDialog } from "@/components/common/ModalDialog";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "./actionStyle";
import "./form-dialog.css";

type FormDialogProps = {
  open: boolean;
  title: string;
  description?: ReactNode;
  dismissLabel?: string;
  size?: "sm" | "md" | "lg";
  children: ReactNode;
  saving: boolean;
  onDismiss: () => void;
  submit?: {
    label: string;
    pendingLabel: string;
    disabled: boolean;
    onSubmit: () => Promise<void>;
  };
};

// The caller owns the draft, validation, write errors and leave decision.
// A missing submit action makes this dialog read-only, including implicit Enter.
export function FormDialog({ open, title, description, dismissLabel = "关闭", size = "md", children, saving, onDismiss, submit }: FormDialogProps) {
  const pending = useRef(false);
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!submit || submit.disabled || saving || pending.current) return;
    // Lock before a second submit can arrive, even before React renders saving.
    pending.current = true;
    try {
      await submit.onSubmit();
    } finally {
      pending.current = false;
    }
  }
  function dismiss() {
    if (!saving && !pending.current) onDismiss();
  }

  return <DesignProvider>
    <ModalDialog open={open} onDismiss={saving ? undefined : dismiss} describedBy={Boolean(description)}
      className={`form-dialog modal-card--${size}`}>
      {({ titleId, descriptionId }) => (
        <form aria-labelledby={titleId} aria-busy={saving} onSubmit={(event) => void handleSubmit(event)}>
          <h3 id={titleId}>{title}</h3>
          <div className="form-dialog__body">
            {description ? <div id={descriptionId}>{description}</div> : null}
            {children}
          </div>
          <div className="form-dialog__actions">
            <Button {...actionStyle("ghost")} htmlType="button" disabled={saving} onClick={dismiss}>{dismissLabel}</Button>
            {submit ? <Button {...actionStyle("primary")} htmlType="submit" disabled={saving || submit.disabled}>
              {saving ? submit.pendingLabel : submit.label}
            </Button> : null}
          </div>
        </form>
      )}
    </ModalDialog>
  </DesignProvider>;
}
