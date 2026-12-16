import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import type {
  CatalogPublicationCandidateResponse,
  CatalogPublicationJobResponse,
} from "@/infrastructure/http/parameterCatalogDtos";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { catalogFailureReason } from "@/infrastructure/http/parameterCatalogClient";
import { usePublicationJobPolling } from "./usePublicationJobPolling";
import { createGovernanceIdempotencyKey } from "./governanceState";
import {
  clearStoredPublicationJob, readStoredPublicationJob, writeStoredPublicationJob,
  type StoredPublicationJob,
} from "./publicationJobStorage";
import {
  createPublicationSubmitGate, publicationFailureCopy, publicationJobIsPending, publicationSuccessKind,
  type PublicationSubmitGate,
} from "./publicationState";

type Candidate = CatalogPublicationCandidateResponse["item"];
type Job = CatalogPublicationJobResponse["item"];

/** A repository or identity change starts a fresh dialog, while a release change preserves edits. */
export function usePublicationSessionKey(
  { catalog, organizationId, currentPersonId }: {
    catalog: ParameterCatalogRepository; organizationId: string; currentPersonId: string;
  },
  ...context: unknown[]
) {
  const [owner, setOwner] = useState({ catalog, version: 0 });
  if (owner.catalog !== catalog) setOwner({ catalog, version: owner.version + 1 });
  return JSON.stringify([organizationId, currentPersonId, owner.version, ...context]);
}

/** Shared lifecycle for freezing, confirming, publishing and restoring publication jobs. */
export function usePublicationFlow(input: {
  catalog: ParameterCatalogRepository;
  catalogReleaseId: string;
  currentPersonId: string;
  organizationId: string;
  claimedOwners?: boolean;
  markdownImport?: boolean;
  fingerprint?: (record: StoredPublicationJob) => string;
  subjectIdentityId?: string;
  createIdempotencyKey?: () => string;
  onCompleted?: () => void;
  onRefreshEvidence?: () => void | Promise<void>;
}) {
  const { catalog, catalogReleaseId, currentPersonId, organizationId } = input;
  const gateRef = useRef<PublicationSubmitGate>(createPublicationSubmitGate());
  const completedRef = useRef(false);
  const active = useRef(false);
  const [stored] = useState(() => {
    const record = readStoredPublicationJob({ userId: currentPersonId, organizationId });
    if (!record || Boolean(record.markdownImport) !== Boolean(input.markdownImport)
      || Boolean(record.claimedOwners) !== Boolean(input.claimedOwners)
      || record.subjectIdentityId !== input.subjectIdentityId) return null;
    return record;
  });
  const [candidate, setCandidate] = useState<Candidate | null>(() => stored ? {
      id: stored.candidateId, expectedBaseReleaseId: stored.catalogReleaseId,
      expectedBaseReleaseDigest: "", riskClass: "low",
      impactSummary: { addedDefinitionCount: 1, changedDefinitionCount: 0, addedSubjectCount: 0,
        ...(Array.isArray(stored.addedSubjectIds) ? { addedSubjectIds: stored.addedSubjectIds.filter((id): id is string => typeof id === "string") } : {}) },
      capabilityContract: { revision: "", allowListId: "" },
  } : null);
  const [candidateVerified, setCandidateVerified] = useState(false);
  const [previewFingerprint, setPreviewFingerprint] = useState<string | null>(() => stored ? input.fingerprint?.(stored) ?? null : null);
  const [job, setJob] = useState<Job | null>(() => stored ? {
      id: stored.jobId, candidateId: stored.candidateId, status: "queued", attemptCount: 0,
      effective: false, isCurrent: false, currentness: null, failure: null,
  } : null);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(stored?.idempotencyKey ?? null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"preview" | "publish" | null>(null);

  const applyJob = (next: Job) => {
    setJob(next);
    if (publicationSuccessKind(next) && !completedRef.current) {
      completedRef.current = true;
      if (readStoredPublicationJob({ userId: currentPersonId, organizationId })?.jobId === next.id) {
        clearStoredPublicationJob();
      }
      input.onCompleted?.();
      void Promise.resolve().then(() => input.onRefreshEvidence?.())
        .catch((error: unknown) => setFailure(publicationFailureCopy(error)));
    }
  };
  const { startPolling, stopPolling, pollJob, pollFailure } = usePublicationJobPolling(catalog, applyJob);
  const reset = () => {
    stopPolling();
    gateRef.current = createPublicationSubmitGate();
    completedRef.current = false;
    setCandidate(null);
    setCandidateVerified(false);
    setPreviewFingerprint(null);
    setJob(null);
    setIdempotencyKey(null);
    setPending(false);
    setFailure(null);
    setConfirm(null);
  };
  const resumeJob = useEffectEvent((jobId: string) => startPolling(jobId));
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; stopPolling(); };
  }, [stopPolling]);
  useEffect(() => {
    if (stored) resumeJob(stored.jobId);
  }, [stored]);
  const captureError = (error: unknown) => {
    const reason = error instanceof WiseEffApiError ? catalogFailureReason(error) : null;
    if (reason === "needs-rebase") {
      setFailure(null);
      setJob((current) => ({
        id: current?.id ?? "", candidateId: current?.candidateId || candidate?.id || "",
        status: "needs-rebase", attemptCount: current?.attemptCount ?? 0, effective: false,
        isCurrent: false, currentness: null, failure: { class: "candidate", reason: "needs-rebase" },
      }));
      return;
    }
    setFailure(reason === "release-drift"
      ? "目录已更新，请更新发布状态后重新预览。已填写内容会保留。"
      : publicationFailureCopy(error));
  };
  const preview = async (
    request: () => Promise<Candidate | null>,
    fingerprint: string,
    onError: (error: unknown) => void,
  ) => {
    const gate = gateRef.current;
    if (!active.current || !gate.begin()) return;
    setPending(true);
    try {
      const next = await request();
      if (!active.current || gate !== gateRef.current) return;
      setCandidate(next);
      completedRef.current = false;
      setCandidateVerified(true);
      setPreviewFingerprint(fingerprint);
      setJob(null);
      setIdempotencyKey(null);
      setFailure(null);
    } catch (error) {
      if (active.current && gate === gateRef.current) onError(error);
    } finally {
      gate.finish();
      if (active.current && gate === gateRef.current) {
        setPending(false);
        setConfirm(null);
      }
    }
  };
  const publish = async (
    draft: StoredPublicationJob["draft"],
    markdownImport: boolean,
    onError: (error: unknown) => void,
  ) => {
    const gate = gateRef.current;
    if (!active.current || !candidate || !gate.begin()) return;
    setPending(true);
    const key = idempotencyKey ?? (input.createIdempotencyKey ?? createGovernanceIdempotencyKey)();
    setIdempotencyKey(key);
    try {
      const published = await catalog.publishPublicationCandidate(
        candidate.id, { idempotencyKey: key }, { catalogReleaseId },
      );
      if (!active.current || gate !== gateRef.current) return;
      writeStoredPublicationJob({
        jobId: published.item.id, candidateId: candidate.id, catalogReleaseId,
        userId: currentPersonId, organizationId, draft,
        ...(candidate.impactSummary.addedSubjectIds ? { addedSubjectIds: candidate.impactSummary.addedSubjectIds } : {}),
        ...(markdownImport ? { markdownImport: true } : {}), idempotencyKey: key,
        ...(input.claimedOwners ? { claimedOwners: true } : {}),
        ...(input.subjectIdentityId ? { subjectIdentityId: input.subjectIdentityId } : {}),
      });
      applyJob(published.item);
      if (publicationJobIsPending(published.item)) startPolling(published.item.id);
      setFailure(null);
    } catch (error) {
      if (active.current && gate === gateRef.current) onError(error);
    } finally {
      gate.finish();
      if (active.current && gate === gateRef.current) {
        setPending(false);
        setConfirm(null);
      }
    }
  };
  return {
    candidate, setCandidate, candidateVerified, setCandidateVerified, previewFingerprint, setPreviewFingerprint,
    job, setJob, idempotencyKey, setIdempotencyKey, pending, setPending, failure: failure ?? pollFailure, setFailure,
    confirm, setConfirm, gateRef, stopPolling, pollJob, pollFailure, reset, stored, preview, publish, captureError,
  };
}
