import { useState } from "react";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import type { ParsedImportRow, ReviewedImportRow } from "@/application/parameters/import/types";
import type { Project } from "@/domain/prototype/types";
import type { PowerManagementParameterTemplate } from "@/powerManagementConfig";
import { ImportReviewCard, type ReviewDraft } from "../ImportReviewCard";
import { useImportPagination } from "./useImportPagination";

export type StepRowReviewProps = {
  reviewedRows: ReviewedImportRow[];
  projects: Project[];
  moduleNames: string[];
  libraryParameters: PowerManagementParameterTemplate[];
  onApproveRow: (rowId: string) => void;
  onSkipRow: (rowId: string, reason: string) => void;
  onUpdateRow: (rowId: string, patch: Partial<ParsedImportRow>) => void;
  onConfirmNewRow: (rowId: string, patch: Partial<ParsedImportRow>) => void;
  onBack: () => void;
  onNext: () => void;
};

const RESOLVED_STATUSES = new Set<ReviewedImportRow["status"]>(["approved", "skipped", "new-confirmed"]);

export function StepRowReview({
  reviewedRows,
  projects,
  moduleNames,
  libraryParameters,
  onApproveRow,
  onSkipRow,
  onUpdateRow,
  onConfirmNewRow,
  onBack,
  onNext
}: StepRowReviewProps) {
  const totalExcludingSkipped = reviewedRows.filter((row) => row.status !== "skipped").length;
  const confirmedCount = reviewedRows.filter((row) => row.status === "approved" || row.status === "new-confirmed").length;
  const firstUnresolved = reviewedRows.findIndex((row) => !RESOLVED_STATUSES.has(row.status));
  const allRowsResolved = reviewedRows.length > 0 && firstUnresolved === -1;
  const { start, end, jumpToIssue, issueRef, pager } = useImportPagination(reviewedRows.length, firstUnresolved);
  // Keep in-progress edits local to this step while mounting only one page of cards.
  const [drafts] = useState(() => new Map<string, ReviewDraft>());

  return (
    <DesignProvider><section className="parameter-import-wizard-step" aria-label="逐行核对">
      <p className="parameter-import-wizard-progress">
        已核对 {confirmedCount}/{totalExcludingSkipped}
        {jumpToIssue && (
          <Button {...actionStyle("ghost")} htmlType="button" onClick={jumpToIssue}>
            定位首个待核对项
          </Button>
        )}
      </p>
      {pager}

      <div className="import-review-list">
        {reviewedRows.slice(start, end).map((row, index) => (
          <ImportReviewCard
            key={row.rowId}
            row={row}
            issueRef={start + index === firstUnresolved ? issueRef : undefined}
            drafts={drafts}
            projects={projects}
            moduleNames={moduleNames}
            libraryParameters={libraryParameters}
            onApprove={onApproveRow}
            onSkip={onSkipRow}
            onUpdate={onUpdateRow}
            onConfirmNew={onConfirmNewRow}
          />
        ))}
      </div>

      <div className="dialog-actions">
        <Button {...actionStyle("outline")} htmlType="button" onClick={onBack}>
          上一步
        </Button>
        <Button {...actionStyle("primary")} htmlType="button" disabled={!allRowsResolved} onClick={onNext}>
          下一步
        </Button>
      </div>
    </section></DesignProvider>
  );
}
