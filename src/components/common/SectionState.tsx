import { Button } from "@/components/ui/button";
import { useRef, useState, type ReactNode } from "react";
import { Inbox } from "lucide-react";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";

type SectionSkeletonProps = {
  label: string;
};

export function SectionSkeleton({ label }: SectionSkeletonProps) {
  return (
    // aria-label names the region (role=status has no name-from-content);
    // the sr-only text is what the live region announces.
    <div className="section-skeleton" role="status" aria-live="polite" aria-atomic="true" aria-label={label}>
      <span className="sr-only">{label}</span>
      <div className="section-skeleton__line wide" />
      <div className="section-skeleton__line medium" />
      <div className="section-skeleton__line wide" />
    </div>
  );
}

type SectionEmptyProps = {
  className?: string;
  icon?: ReactNode;
  title?: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
};

export function SectionEmpty({ className = "section-empty", icon, title, message, actionLabel, onAction }: SectionEmptyProps) {
  return (
    <Empty className={className}>
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon ?? <Inbox aria-hidden="true" />}</EmptyMedia>
        {title ? <EmptyTitle>{title}</EmptyTitle> : null}
        <EmptyDescription><p role="status">{message}</p></EmptyDescription>
      </EmptyHeader>
      {actionLabel && onAction ? (
        <Button type="button" variant="outline" size="sm" onClick={onAction}>
          {actionLabel}
        </Button>
      ) : null}
    </Empty>
  );
}

type SectionErrorProps = {
  message: string;
  detail?: string;
  onRetry: () => void | Promise<unknown>;
};

export function SectionError({ message, detail, onRetry }: SectionErrorProps) {
  return (
    <div className="section-error" role="alert">
      <p>{message}</p>
      {detail && detail !== message ? <p>{detail}</p> : null}
      <RetryAction onRetry={onRetry} />
    </div>
  );
}

export function RetryAction({ onRetry, size = "sm" }: Pick<SectionErrorProps, "onRetry"> & { size?: "sm" | "default" }) {
  const inFlight = useRef(false);
  const [retrying, setRetrying] = useState(false);
  const [failed, setFailed] = useState(false);
  async function retry() {
    if (inFlight.current) return;
    inFlight.current = true;
    setFailed(false);
    try {
      const request = onRetry();
      if (request) {
        setRetrying(true);
        await request;
      }
    } catch {
      // The caller owns the domain error. Never expose raw transport details.
      setFailed(true);
    } finally {
      inFlight.current = false;
      setRetrying(false);
    }
  }
  return (
    <>
      {failed ? <p>重试未成功，请稍后再试。</p> : null}
      <Button type="button" variant="outline" size={size} aria-disabled={retrying} aria-busy={retrying} onClick={retry}>
        {retrying ? "正在重试…" : "重试"}
      </Button>
    </>
  );
}
