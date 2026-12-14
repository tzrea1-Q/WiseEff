import type { ProductFeedback, ProductFeedbackResolutionCode, ProductFeedbackStatus } from "@/domain/productFeedback/types";
import {
  productFeedbackResolutionLabels,
  productFeedbackStatusLabels
} from "@/domain/productFeedback/types";
import { cn } from "@/lib/utils";

export type FeedbackDisplayStatus = "draft" | ProductFeedbackStatus;

const statusBadgeClasses: Record<FeedbackDisplayStatus, string> = {
  draft: "bg-muted text-muted-foreground",
  open: "bg-[var(--warning-soft)] text-[var(--warning)]",
  in_progress: "bg-[var(--info-soft)] text-[var(--info)]",
  resolved: "bg-[var(--success-soft)] text-[var(--success)]",
  closed: "bg-muted text-muted-foreground"
};

export function getFeedbackDisplayStatus(feedback: Pick<ProductFeedback, "status" | "submittedAt">): FeedbackDisplayStatus {
  if (feedback.submittedAt === null || feedback.submittedAt === undefined) {
    return "draft";
  }
  return feedback.status;
}

export function FeedbackStatusBadge({
  status,
  resolutionCode,
  className
}: {
  status: FeedbackDisplayStatus;
  resolutionCode?: ProductFeedbackResolutionCode | null;
  className?: string;
}) {
  const label = status === "draft" ? "草稿" : productFeedbackStatusLabels[status];
  const resolutionText =
    (status === "resolved" || status === "closed") && resolutionCode && resolutionCode !== "completed"
      ? ` · ${productFeedbackResolutionLabels[resolutionCode]}`
      : "";

  return (
    <span
      data-row-status
      className={cn(
        "inline-flex min-h-5 items-center rounded-md px-1.5 text-xs font-medium",
        statusBadgeClasses[status],
        className
      )}
    >
      {label}
      {resolutionText}
    </span>
  );
}
