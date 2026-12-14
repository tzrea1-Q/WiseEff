import { Tag } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import type { KnowledgeExtractionStatus, KnowledgeOrigin, KnowledgeStatus } from "@/domain/knowledge/types";
import { knowledgeExtractionStatusLabels, knowledgeOriginLabels, knowledgeStatusLabels } from "@/domain/knowledge/types";
import { cn } from "@/lib/utils";
import { presentErrorMessage } from "@/infrastructure/http/presentError";

export function KnowledgeUnsearchableBadge() {
  return <DesignProvider><Tag color="warning">不可检索</Tag></DesignProvider>;
}

const statusBadgeClasses: Record<KnowledgeStatus, string> = {
  draft: "bg-[var(--warning-soft)] text-[var(--warning)]",
  published: "bg-[var(--success-soft)] text-[var(--success)]",
  archived: "bg-muted text-muted-foreground"
};

export function KnowledgeOriginBadge({ origin }: { origin: KnowledgeOrigin }) {
  return <span className="inline-flex h-5 shrink-0 items-center rounded-md bg-muted px-1.5 text-[11px] text-muted-foreground" data-origin={origin}>{knowledgeOriginLabels[origin]}</span>;
}

export function KnowledgeStatusBadge({ status }: { status: KnowledgeStatus }) {
  return (
    <span
      className={cn("inline-flex h-5 items-center rounded-md px-1.5 text-[11px] font-medium", statusBadgeClasses[status])}
      data-status={status}
      data-row-status
    >
      {knowledgeStatusLabels[status]}
    </span>
  );
}

const extractionBadgeClasses: Record<KnowledgeExtractionStatus, string> = {
  pending: "bg-[var(--info-soft)] text-[var(--info)]",
  succeeded: "bg-[var(--success-soft)] text-[var(--success)]",
  failed: "bg-[var(--danger-soft)] text-[var(--danger)]"
};

export function KnowledgeExtractionBadge({
  status,
  error
}: {
  status: KnowledgeExtractionStatus;
  error?: string | null;
}) {
  return (
    <span
      className={cn("inline-flex h-5 items-center rounded-md px-1.5 text-[11px] font-medium", extractionBadgeClasses[status])}
      data-extraction-status={status}
      title={status === "failed" && error ? presentErrorMessage(error, "服务暂时不可用，请稍后重试。") : undefined}
    >
      {knowledgeExtractionStatusLabels[status]}
    </span>
  );
}

export function KnowledgeTagList({ tags }: { tags: string[] }) {
  if (tags.length === 0) {
    return <span className="text-xs text-muted-foreground">—</span>;
  }
  return (
    <span className="flex flex-wrap gap-1">
      {tags.map((tag) => (
        <span key={tag} className="inline-flex h-5 items-center rounded-md bg-muted px-1.5 text-[11px] text-muted-foreground">
          {tag}
        </span>
      ))}
    </span>
  );
}
