import type { DtsReloadRun } from "@/domain/dtsReload/types";

/**
 * Historical visibility rule for the removed promotion action (ADR-0035).
 * The server owns authorization and acknowledgement.
 */
export function isReloadRunPromotable(run: Pick<DtsReloadRun, "status" | "purpose">): boolean {
  return run.purpose !== "restore-baseline" && (run.status === "verified" || run.status === "unverifiable");
}
