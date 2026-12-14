import { Suspense, type ReactNode } from "react";
import { ErrorBoundary } from "./ErrorBoundary";
import { ModalDialog } from "./ModalDialog";
import { SectionEmpty } from "./SectionState";

// The shell must remain dismissible even while the first dialog chunk is in flight.
export function LazyDialogBoundary({ title, onClose, children }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  function fallback(failed: boolean) {
    return <ModalDialog open className="confirm-dialog" onDismiss={onClose}>
      {({ titleId }) => <>
        <h2 id={titleId}>{failed ? `无法打开${title}` : `正在打开${title}…`}</h2>
        <SectionEmpty message={failed ? "请检查网络连接，刷新页面后重试。" : "正在加载，请稍候。"}
          actionLabel={failed ? "关闭" : "取消"} onAction={onClose} />
      </>}
    </ModalDialog>;
  }

  return <ErrorBoundary fallback={() => fallback(true)}>
    <Suspense fallback={fallback(false)}>{children}</Suspense>
  </ErrorBoundary>;
}
