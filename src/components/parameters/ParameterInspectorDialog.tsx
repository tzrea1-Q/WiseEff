import { CircleX } from "lucide-react";
import type { ReactNode } from "react";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import "../parameter-topology/parameter-inspector.css";

type ParameterInspectorDialogProps = {
  title: string;
  propertyKey: string;
  subtitle: string;
  context: string;
  status: string;
  closeLabel: string;
  onClose: () => void;
  pending?: boolean;
  notice?: ReactNode;
  tabs: ReactNode;
  children: ReactNode;
  feedback: ReactNode;
  actions: ReactNode;
};

export function ParameterInspectorDialog({
  title, propertyKey, subtitle, context, status, closeLabel, onClose, pending = false,
  notice, tabs, children, feedback, actions
}: ParameterInspectorDialogProps) {
  return (
    <DesignProvider><ModalDialog open onDismiss={pending ? undefined : onClose} describedBy
      className="dts-binding-detail-dialog parameter-inspector" backdropClassName="dts-binding-detail-dialog__overlay">
      {({ titleId, descriptionId }) => <>
        <header className="parameter-inspector__header">
          <div>
            <h2 id={titleId}>{title}</h2>
            <p id={descriptionId}><code>{propertyKey}</code><span>{subtitle}</span></p>
          </div>
          <Button {...actionStyle("ghost", "sm")} htmlType="button" aria-label={closeLabel} disabled={pending} onClick={onClose}>
            <CircleX size={20} aria-hidden="true" />
          </Button>
        </header>
        <div className="parameter-inspector__context"><span>{context}</span><span role="status">{status}</span></div>
        {notice ? <p className="parameter-inspector__notice">{notice}</p> : null}
        {tabs}
        <div className="parameter-inspector__content dts-binding-detail-dialog__content">{children}</div>
        <footer className="parameter-inspector__footer">
          <div aria-live="polite">{feedback}</div>
          <div className="parameter-inspector__value-actions">{actions}</div>
        </footer>
      </>}
    </ModalDialog></DesignProvider>
  );
}
