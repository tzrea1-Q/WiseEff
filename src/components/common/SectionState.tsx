import { Button } from "@/components/ui/button";
import { useRef, useState, type ReactNode } from "react";
import { Inbox } from "lucide-react";
import { cn } from "@/lib/utils";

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
    <div data-slot="empty" className={cn(
      "flex w-full min-w-0 flex-1 flex-col items-center justify-center gap-4 rounded-xl border-dashed p-6 text-center text-balance",
      className
    )}>
      <div data-slot="empty-header" className="flex max-w-sm flex-col items-center gap-2">
        <div data-slot="empty-icon" data-variant="icon"
          className="mb-2 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4">
          {icon ?? <Inbox aria-hidden="true" />}
        </div>
        {title ? <div data-slot="empty-title" className="font-heading text-sm font-medium tracking-tight">{title}</div> : null}
        <div data-slot="empty-description" className="text-sm/relaxed text-muted-foreground">
          <p role="status">{message}</p>
        </div>
      </div>
      {actionLabel && onAction ? (
        <Button type="button" variant="outline" size="sm" onClick={onAction}>
          {actionLabel}
        </Button>
      ) : null}
    </div>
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
