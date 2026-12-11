import {
  catalogDefinitionLifecycleSchema, catalogDefinitionRevisionDtoSchema, catalogPublicationJobDtoSchema, catalogSubjectTypeSchema
} from "@wiseeff/dto-schemas";
import { z } from "zod";
import type { CatalogPublicationJobResponse } from "@/infrastructure/http/parameterCatalogDtos";
import type { ReviewDefinition, ReviewDraft } from "./DefinitionRevisionReview";
import { publicationJobIsPending, publicationSuccessKind } from "./publicationState";

type Job = CatalogPublicationJobResponse["item"];

export type DefinitionPublicationRecord = {
  definitionId: string;
  catalogReleaseId: string;
  job: Job;
  jobMissing?: boolean;
  original: ReviewDefinition;
  draft: ReviewDraft;
  reason: string;
};

const schemaDraft: z.ZodType<ReviewDraft["schema"]> = z.lazy(() => z.object({
  shape: z.enum(["integer", "number", "string", "boolean", "empty", "array", "mixed"]),
  lower: z.string(), upper: z.string(), description: z.string(), items: schemaDraft.optional(),
}));
const recordSchema = z.object({
  definitionId: z.string(), catalogReleaseId: z.string(), job: catalogPublicationJobDtoSchema, jobMissing: z.boolean().optional(),
  original: z.object({
    id: z.string(), propertyKey: z.string(), lifecycle: catalogDefinitionLifecycleSchema,
    subject: z.object({ id: z.string(), canonicalName: z.string(), type: catalogSubjectTypeSchema }),
    currentRevision: catalogDefinitionRevisionDtoSchema,
  }),
  draft: z.object({
    subjectId: z.string(), propertyKey: z.string(), displayName: z.string(), documentation: z.string(),
    description: z.string(), unit: z.string(), examples: z.string(), dtsExamples: z.array(z.string()).optional(),
    supportsDtsHotReload: z.boolean().optional(),
    schema: schemaDraft, lifecycle: z.object({ deprecated: z.boolean(), successor: z.string() }),
  }),
  reason: z.string(),
});

const recordsByScope = new Map<string, DefinitionPublicationRecord[]>();
const listeners = new Set<() => void>();
const scopeKey = (userId: string, organizationId: string) =>
  "wiseeff.catalog.definition-publications.v1." + JSON.stringify([userId, organizationId]);

export function publicationNeedsRebase(job: Job): boolean {
  return job.status === "needs-rebase" || job.failure?.reason === "needs-rebase";
}

export function listDefinitionPublications(userId: string, organizationId: string): DefinitionPublicationRecord[] {
  if (!userId) return [];
  const key = scopeKey(userId, organizationId);
  const cached = recordsByScope.get(key);
  if (cached) return cached;
  const records: DefinitionPublicationRecord[] = [];
  try {
    const stored: unknown = JSON.parse(window.sessionStorage.getItem(key) ?? "[]");
    if (Array.isArray(stored)) {
      for (const item of stored) {
        const parsed = recordSchema.safeParse(item);
        if (parsed.success && parsed.data.original.id === parsed.data.definitionId &&
            parsed.data.original.currentRevision.definitionId === parsed.data.definitionId) records.push(parsed.data);
      }
    }
  } catch { /* Keep this page usable when session storage is unavailable. */ }
  recordsByScope.set(key, records);
  return records;
}

export function subscribeDefinitionPublications(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function persist(userId: string, organizationId: string, records: DefinitionPublicationRecord[]) {
  const key = scopeKey(userId, organizationId);
  recordsByScope.set(key, records);
  try {
    if (records.length) window.sessionStorage.setItem(key, JSON.stringify(records));
    else window.sessionStorage.removeItem(key);
  } catch { /* In-memory records still survive closing and reopening the editor. */ }
  for (const listener of listeners) listener();
}

export function storeDefinitionPublication(userId: string, organizationId: string, record: DefinitionPublicationRecord) {
  if (!userId) return;
  const records = listDefinitionPublications(userId, organizationId);
  const { id, subject, propertyKey, lifecycle, currentRevision } = record.original;
  const snapshot = { ...record, original: { id, subject, propertyKey, lifecycle, currentRevision } };
  persist(userId, organizationId, [...records.filter(item => item.definitionId !== record.definitionId), snapshot]);
}

export function forgetDefinitionPublication(userId: string, organizationId: string, definitionId: string, jobId: string) {
  const records = listDefinitionPublications(userId, organizationId);
  const remaining = records.filter(item => item.definitionId !== definitionId || item.job.id !== jobId);
  if (remaining.length !== records.length) persist(userId, organizationId, remaining);
}

export function markDefinitionPublicationMissing(userId: string, organizationId: string, definitionId: string, jobId: string) {
  const records = listDefinitionPublications(userId, organizationId);
  const record = records.find(item => item.definitionId === definitionId && item.job.id === jobId);
  if (record && !record.jobMissing && !publicationNeedsRebase(record.job)) persist(userId, organizationId, records.map(item =>
    item === record ? { ...item, jobMissing: true } : item));
}

export function updateDefinitionPublicationJob(userId: string, organizationId: string, definitionId: string, job: Job) {
  const records = listDefinitionPublications(userId, organizationId);
  const record = records.find(item => item.definitionId === definitionId && item.job.id === job.id);
  if (!record || publicationNeedsRebase(record.job)) return;
  if (publicationNeedsRebase(job)) {
    persist(userId, organizationId, records.map(item => item === record ? { ...record, job, jobMissing: false } : item));
  } else if (publicationSuccessKind(job) || !publicationJobIsPending(job)) {
    forgetDefinitionPublication(userId, organizationId, definitionId, job.id);
  } else if (record.jobMissing) {
    persist(userId, organizationId, records.map(item => item === record ? { ...record, job, jobMissing: false } : item));
  }
}
