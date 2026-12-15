import { useEffect, useRef, useState, type RefObject } from "react";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import { RetryAction } from "@/components/common/SectionState";
import type { XiaozeProviderProps } from "./XiaozeProvider";
import { dispatchXiaozeOpenHandoff, XIAOZE_OPEN_HANDOFF_EVENT, type XiaozeOpenHandoffDetail } from "./xiaozeOpenHandoff";
import { usePopupModule } from "./usePopupModule";
import "@copilotkit/react-core/v2/styles.css";

type Props = Omit<XiaozeProviderProps, "children" | "enabled">;
const loadRuntime = () => import("./XiaozeProvider");

type Pending = { owner: string; detail: XiaozeOpenHandoffDetail } | null;

function ChatFailure({ retry }: { retry: () => void }) {
  return (
    <div role="alert" className="fixed bottom-4 right-4 flex items-center gap-2 rounded-md border bg-background p-2">
      小泽加载失败
      <RetryAction onRetry={retry} />
    </div>
  );
}

function Runtime({ retry, pending, ...props }: Props & { retry: () => void; pending: RefObject<Pending> }) {
  const runtime = usePopupModule(loadRuntime);
  const owner = JSON.stringify([props.page?.path, props.page?.projectId, props.page?.roleId]);

  // A page may hand off a question before the independent chat chunk mounts.
  // Replay only after the child composer has subscribed, inside the same page.
  useEffect(() => {
    const last = pending.current;
    if (runtime || last?.owner !== owner) pending.current = null;
    if (runtime) {
      if (last && last.owner === owner) dispatchXiaozeOpenHandoff(last.detail);
      return;
    }
    function remember(event: Event) {
      pending.current = { owner, detail: (event as CustomEvent<XiaozeOpenHandoffDetail>).detail };
    }
    window.addEventListener(XIAOZE_OPEN_HANDOFF_EVENT, remember);
    return () => window.removeEventListener(XIAOZE_OPEN_HANDOFF_EVENT, remember);
  }, [runtime, owner, pending]);

  if (runtime === undefined) return null;
  if (runtime === null) return <ChatFailure retry={retry} />;
  return <runtime.XiaozeProvider {...props}>{null}</runtime.XiaozeProvider>;
}

export function XiaozeRuntimeSlot(props: Props) {
  const pending = useRef<Pending>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt(previous => previous + 1);
  return (
    <ErrorBoundary key={attempt} fallback={() => <ChatFailure retry={retry} />}>
      <Runtime {...props} pending={pending} retry={retry} />
    </ErrorBoundary>
  );
}
