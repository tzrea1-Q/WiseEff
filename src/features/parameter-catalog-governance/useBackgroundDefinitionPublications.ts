import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import type { CatalogPublicationJobResponse } from "@/infrastructure/http/parameterCatalogDtos";
import {
  listDefinitionPublications, markDefinitionPublicationMissing, publicationNeedsRebase,
  subscribeDefinitionPublications, updateDefinitionPublicationJob,
  type DefinitionPublicationRecord,
} from "./definitionPublicationRecovery";
import { publicationJobIsPending, publicationSuccessKind } from "./publicationState";

type Job = CatalogPublicationJobResponse["item"];
const emptyRecords: readonly DefinitionPublicationRecord[] = [];
const unavailable = (error: unknown) => error instanceof WiseEffApiError &&
  ["UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND"].includes(error.code);

/** The open editor observes its own job. The list follows jobs whose editors have closed. */
export function useBackgroundDefinitionPublications({
  catalog, userId, organizationId, definitionId, releaseId, canFollow, selectRelease,
}: {
  catalog: ParameterCatalogRepository;
  userId: string;
  organizationId: string;
  definitionId: string | null;
  releaseId: string | null;
  canFollow: boolean;
  selectRelease: (id: string) => void;
}) {
  const getRecords = useCallback(() => userId ? listDefinitionPublications(userId, organizationId) : emptyRecords,
    [userId, organizationId]);
  const records = useSyncExternalStore(subscribeDefinitionPublications, getRecords, () => emptyRecords);

  useLayoutEffect(() => {
    const closed = records.filter(record => record.definitionId !== definitionId && !record.jobMissing);
    const waiting = new Set(closed.filter(record => publicationJobIsPending(record.job)));
    const activated = new Map<DefinitionPublicationRecord, Job>();
    for (const record of closed) {
      if (publicationSuccessKind(record.job)) activated.set(record, record.job);
    }
    if (!waiting.size && !(canFollow && activated.size)) return;
    let current = true;
    let timer: number;
    const poll = async () => {
      await Promise.all(Array.from(waiting, async record => {
        try {
          const { item } = await catalog.getPublication(record.job.id);
          if (!current || item.id !== record.job.id || publicationJobIsPending(item)) return;
          waiting.delete(record);
          if (publicationSuccessKind(item)) activated.set(record, item);
          else updateDefinitionPublicationJob(userId, organizationId, record.definitionId, item);
        } catch (error) {
          if (current && unavailable(error)) {
            waiting.delete(record);
            if (error instanceof WiseEffApiError && error.code === "NOT_FOUND") {
              markDefinitionPublicationMissing(userId, organizationId, record.definitionId, record.job.id);
            }
          }
        }
      }));
      if (!current) return;
      if (canFollow && activated.size) {
        // Only advance the page from a submission's own base. Preserve other explicit history pins.
        const followsBase = !releaseId || Array.from(activated.keys()).some(record => record.catalogReleaseId === releaseId);
        try {
          const { item } = await catalog.getCatalog();
          if (!current) return;
          if (!item) throw new Error("Catalog is not published");
          if (followsBase && item.catalogReleaseId !== releaseId) selectRelease(item.catalogReleaseId);
          for (const [record, job] of activated) {
            updateDefinitionPublicationJob(userId, organizationId, record.definitionId, job);
          }
          activated.clear();
        } catch (error) {
          // A denied read waits for a new session. A transient read is retried with the accepted jobs.
          if (unavailable(error)) activated.clear();
        }
      }
      if (current && (waiting.size || (canFollow && activated.size))) timer = window.setTimeout(() => void poll(), 1000);
    };
    timer = window.setTimeout(() => void poll(), 1000);
    return () => { current = false; window.clearTimeout(timer); };
  }, [catalog, records, definitionId, releaseId, canFollow, selectRelease, userId, organizationId]);

  return records.filter(record => record.jobMissing || publicationNeedsRebase(record.job));
}
