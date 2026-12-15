import { ModalDialog } from "@/components/common/ModalDialog";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";

export type ArchiveDebugParameterDialogProps = {
  open: boolean;
  parameterName: string;
  loading: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

export function ArchiveDebugParameterDialog({
  open,
  parameterName,
  loading,
  onConfirm,
  onCancel
}: ArchiveDebugParameterDialogProps) {
  return (
    <ModalDialog
      open={open}
      onDismiss={loading ? undefined : onCancel}
      className="confirm-dialog delete-parameter-dialog modal-card--sm"
      describedBy
    >
      {({ titleId, descriptionId }) => (
        <DesignProvider>
          <h2 id={titleId}>
            归档参数 <code>{parameterName}</code>
          </h2>
          <p id={descriptionId}>归档后该参数将从运行时下发清单中隐藏，但不会删除历史记录。</p>
          <ul className="del-consequences">
            <li>参数定义和路径绑定会被保留，可随时恢复。</li>
            <li>操作会记录到审计日志，便于追踪归档人和时间。</li>
          </ul>
          <div className="dialog-actions">
            <Button {...actionStyle("outline")} htmlType="button" onClick={onCancel} disabled={loading}>
              取消
            </Button>
            <Button
              {...actionStyle("destructive")} htmlType="button"
              onClick={onConfirm}
              disabled={loading}
            >
              归档
            </Button>
          </div>
        </DesignProvider>
      )}
    </ModalDialog>
  );
}
