import type { ReactNode } from "react";
import { Button } from "antd";
import { ModalDialog } from "@/components/common/ModalDialog";
import { DesignProvider } from "./DesignProvider";
import { actionStyle } from "./actionStyle";
import "./detail-drawer.css";

type DetailDrawerProps = {
  title: ReactNode;
  wide?: boolean;
  pending: boolean;
  onDismiss: () => void;
  children: ReactNode;
  actions?: ReactNode;
};

// Mount for the lifetime of the task. The owner decides whether unsaved
// changes can be discarded. ModalDialog keeps its normal keyboard/focus stack.
export function DetailDrawer({ title, wide, pending, onDismiss, children, actions }: DetailDrawerProps) {
  return <DesignProvider>
    <ModalDialog open className="detail-drawer" backdropClassName="detail-drawer-backdrop"
      onDismiss={pending ? undefined : onDismiss}>
      {({ titleId }) => <>
        <h2 className="detail-drawer__title" id={titleId}>{title}</h2>
        <div className="detail-drawer__body" data-wide={wide || undefined}>{children}</div>
        <footer className="detail-drawer__actions">
          {actions}
          <Button {...actionStyle("outline")} htmlType="button" disabled={pending} onClick={onDismiss}>关闭</Button>
        </footer>
      </>}
    </ModalDialog>
  </DesignProvider>;
}
