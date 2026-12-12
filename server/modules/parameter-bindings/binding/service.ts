import pg from "pg";
import type { Queryable } from "../../../shared/database/client";
import { loadOrganizationRecognitionRules, lockOrganizationModuleRecognition } from "../../parameter-modules/recognitionSettings";
import { readModuleRecognitionSubjectDefaults } from "../../parameter-catalog-api/governance";
import { lockOrganizationSubjectRegistration } from "../../parameter-modules/recognitionLock";

import {
  CatalogSubjectId,
  DefinitionRevisionId,
  ParameterBindingId,
  ParameterDefinitionId,
  ProjectValueId,
  SubjectRegistrationId,
} from "../../parameter-catalog-contract/index";

import {
  casEffectiveRevision,
  activeOwnerRegistered,
  deriveBindingId,
  derivePlaceholderValueId,
  insertBinding,
  insertInitialDtsBindings,
  insertIdentityPlaceholderValue,
  loadBindingByComposite,
  loadProjectOwner,
  loadRegistrationForAgreement,
  loadStoredProjectBindings,
  loadSourceRegistrationAgreement,
  type BindingRow,
  type BindingWriterClient,
  type RegistrationAgreementRow,
} from "./repositories";
import type {
  Binding,
  BindingConflict,
  BindingResult,
  Result,
  StabilizeBindingCommand,
} from "./types";

export const readStoredProjectBindings = (
  client: BindingWriterClient,
  organizationId: string,
  projectId: string,
  bindingIds: readonly string[],
): Promise<BindingRow[]> => loadStoredProjectBindings(client, organizationId, projectId, bindingIds);

export type BindingService = {
  stabilize(
    command: StabilizeBindingCommand,
  ): Promise<Result<BindingResult, BindingConflict>>;
};

export type CanonicalBindingWriteOptions = {
  readonly preservedBindingId?: ParameterBindingId;
};

const fail = (error: BindingConflict): Result<never, BindingConflict> => ({
  ok: false,
  error,
});

const controlFree = (value: string): boolean =>
  value.length > 0 && value.trim() === value && !/[\u0000-\u001F\u007F-\u009F]/u.test(value);

/** Source writers may admit only a fully scoped, active and currently placed subject. */
export async function readSourceRegistrationAgreement(client: Queryable, input: { organizationId: string; subjectId: string }) {
  if (!controlFree(input.organizationId) || !controlFree(input.subjectId)) return null;
  return loadSourceRegistrationAgreement(client,input);
}

const validateBindingCommand = (
  command: StabilizeBindingCommand,
): Result<StabilizeBindingCommand, BindingConflict> => {
  if (!controlFree(command.organizationId)) {
    return fail({ kind: "invalid-command", reason: "organizationId" });
  }
  if (!controlFree(command.projectId)) {
    return fail({ kind: "invalid-command", reason: "projectId" });
  }
  if (command.logicalNodeId === null ? !command.sourceOccurrenceId : !controlFree(command.logicalNodeId)) {
    return fail({ kind: "invalid-command", reason: "logicalNodeId" });
  }
  if (!controlFree(command.registrationId)) {
    return fail({ kind: "invalid-command", reason: "registrationId" });
  }
  if (!controlFree(command.definitionId)) {
    return fail({ kind: "invalid-command", reason: "definitionId" });
  }
  if (!controlFree(command.effectiveRevisionId)) {
    return fail({ kind: "invalid-command", reason: "effectiveRevisionId" });
  }
  if (
    command.expectedEffectiveRevisionId !== null &&
    !controlFree(command.expectedEffectiveRevisionId)
  ) {
    return fail({ kind: "invalid-command", reason: "expectedEffectiveRevisionId" });
  }
  return { ok: true, value: command };
};

const toBinding = (row: BindingRow, command: StabilizeBindingCommand): Binding => ({
  id: ParameterBindingId(row.id),
  organizationId: row.organization_id,
  projectId: row.project_id,
  logicalNodeId: row.logical_node_id,
  sourceOccurrenceId: row.source_occurrence_id,
  registrationId: SubjectRegistrationId(row.registration_id),
  subjectId: CatalogSubjectId(row.subject_id),
  definitionId: ParameterDefinitionId(row.definition_id),
  effectiveRevisionId: DefinitionRevisionId(row.effective_revision_id),
  catalogRelease: command.snapshot.release,
  currentValueId: ProjectValueId(row.current_value_id),
});

const ownerMatches = (row: BindingRow, command: StabilizeBindingCommand, subjectId: string): boolean =>
  row.organization_id === command.organizationId &&
  row.project_id === command.projectId &&
  row.logical_node_id === command.logicalNodeId &&
  (command.sourceOccurrenceId === undefined || row.source_occurrence_id === command.sourceOccurrenceId) &&
  row.registration_id === command.registrationId &&
  row.subject_id === subjectId &&
  row.definition_id === command.definitionId;

const agreeBindingIdentity = (
  command: StabilizeBindingCommand,
  registration: { readonly organization_id: string; readonly subject_id: string; readonly status: string },
): Result<{ readonly subjectId: string }, BindingConflict> => {
  if (registration.organization_id !== command.organizationId) {
    return fail({ kind: "agreement-conflict", reason: "project-owner-mismatch" });
  }
  if (registration.status !== "active") {
    return fail({ kind: "agreement-conflict", reason: "registration-inactive" });
  }

  const definition = command.snapshot.getDefinitionById(command.definitionId);
  if (definition.status !== "found") {
    return fail({ kind: "agreement-conflict", reason: "definition-unknown" });
  }
  if (definition.definition.subjectId !== registration.subject_id) {
    return fail({ kind: "agreement-conflict", reason: "subject-mismatch" });
  }
  if (command.effectiveRevisionId !== definition.definition.selectedRevision.id) {
    return fail({ kind: "agreement-conflict", reason: "latest-head" });
  }

  const revision = command.snapshot.getDefinitionRevision({
    definitionId: command.definitionId,
    revisionId: command.effectiveRevisionId,
  });
  if (revision.status !== "found") {
    return fail({ kind: "agreement-conflict", reason: "revision-unavailable" });
  }
  return { ok: true, value: { subjectId: registration.subject_id } };
};

type BindingSession = pg.Pool | BindingWriterClient;

const isPool = (session: BindingSession): session is pg.Pool => session instanceof pg.Pool;

const withBindingUnitOfWork = async <T>(
  session: BindingSession,
  work: (client: BindingWriterClient) => Promise<Result<T, BindingConflict>>,
): Promise<Result<T, BindingConflict>> => {
  if (!isPool(session)) {
    await session.query("savepoint wiseeff_canonical_binding");
    try {
      await session.query("set constraints all deferred");
      const result = await work(session);
      if (!result.ok) {
        await session.query("rollback to wiseeff_canonical_binding");
        await session.query("release savepoint wiseeff_canonical_binding");
        return result;
      }
      // The owning transaction must append the real value and its source pin
      // before validating the transient identity placeholder at commit.
      await session.query("release savepoint wiseeff_canonical_binding");
      return result;
    } catch (error) {
      await session.query("rollback to wiseeff_canonical_binding").catch(() => undefined);
      await session.query("release savepoint wiseeff_canonical_binding").catch(() => undefined);
      throw error;
    }
  }

  const client = await session.connect();
  try {
    await client.query("begin");
    await client.query("set constraints all deferred");
    try {
      const result = await work(client);
      if (!result.ok) {
        await client.query("rollback");
        return result;
      }
      await client.query("set constraints all immediate");
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    }
  } finally {
    client.release();
  }
};

const writeExisting = async (
  client: BindingWriterClient,
  command: StabilizeBindingCommand,
  existing: BindingRow,
  subjectId: string,
): Promise<Result<BindingResult, BindingConflict>> => {
  if (!ownerMatches(existing, command, subjectId)) {
    return fail({
      kind: "owner-conflict",
      bindingId: ParameterBindingId(existing.id),
      existingOrganizationId: existing.organization_id,
      attemptedOrganizationId: command.organizationId,
    });
  }

  if (command.expectedEffectiveRevisionId === null) {
    if (existing.effective_revision_id === command.effectiveRevisionId) {
      return { ok: true, value: { outcome: "replayed", binding: toBinding(existing, command) } };
    }
    return fail({
      kind: "cas-mismatch",
      bindingId: ParameterBindingId(existing.id),
      expectedEffectiveRevisionId: DefinitionRevisionId(existing.effective_revision_id),
      actualEffectiveRevisionId: DefinitionRevisionId(existing.effective_revision_id),
    });
  }

  if (existing.effective_revision_id !== command.expectedEffectiveRevisionId) {
    return fail({
      kind: "cas-mismatch",
      bindingId: ParameterBindingId(existing.id),
      expectedEffectiveRevisionId: command.expectedEffectiveRevisionId,
      actualEffectiveRevisionId: DefinitionRevisionId(existing.effective_revision_id),
    });
  }

  if (existing.effective_revision_id === command.effectiveRevisionId) {
    return { ok: true, value: { outcome: "replayed", binding: toBinding(existing, command) } };
  }

  const updated = await casEffectiveRevision(client, {
    id: existing.id,
    expectedEffectiveRevisionId: command.expectedEffectiveRevisionId,
    nextEffectiveRevisionId: command.effectiveRevisionId,
    nextCatalogReleaseId: command.snapshot.release.id,
  });
  if (!updated) {
    const raced = await loadBindingByComposite(client, command);
    return fail({
      kind: "cas-mismatch",
      bindingId: ParameterBindingId(existing.id),
      expectedEffectiveRevisionId: command.expectedEffectiveRevisionId,
      actualEffectiveRevisionId: DefinitionRevisionId(
        raced?.effective_revision_id ?? existing.effective_revision_id,
      ),
    });
  }

  return {
    ok: true,
    value: {
      outcome: "committed",
      binding: toBinding(
        {
          ...existing,
          catalog_release_id: command.snapshot.release.id,
          effective_revision_id: command.effectiveRevisionId,
        },
        command,
      ),
    },
  };
};

export const writeCanonicalBinding = async (
  session: BindingSession,
  command: StabilizeBindingCommand,
  options: CanonicalBindingWriteOptions = {},
): Promise<Result<BindingResult, BindingConflict>> => {
  const validated = validateBindingCommand(command);
  if (!validated.ok) return validated;

  try {
    return await withBindingUnitOfWork(session, async (client) => {
      // The same organization fence protects recognition edits and source admission.
      await lockOrganizationModuleRecognition(client as unknown as Queryable, command.organizationId);
      await lockOrganizationSubjectRegistration(client as unknown as Queryable, command.organizationId);
      const projectOwned = await loadProjectOwner(
        client,
        command.projectId,
        command.organizationId,
      );
      if (!projectOwned) {
        return fail({ kind: "agreement-conflict", reason: "project-owner-mismatch" });
      }

      const registration = await loadRegistrationForAgreement(client, command.registrationId);
      if (!registration) {
        return fail({ kind: "agreement-conflict", reason: "registration-not-found" });
      }

      const agreed = agreeBindingIdentity(command, registration);
      if (!agreed.ok) return agreed;
      if (!await activeOwnerRegistered(client, command.organizationId, registration.subject_id)) {
        return fail({ kind: "agreement-conflict", reason: "registration-inactive" });
      }

      const rules = await loadOrganizationRecognitionRules(client as unknown as Queryable, command.organizationId);
      const override = rules.find((rule) => rule.canonical_subject_id === agreed.value.subjectId);
      const cardinality = override ? override.instance_cardinality : (await readModuleRecognitionSubjectDefaults(
        client as unknown as Queryable, [agreed.value.subjectId], null))[0]?.cardinality;
      const singleton = cardinality === "singleton-per-project";
      const singletonConflict = singleton ? await client.query(
        `select 1 from parameter_catalog.current_project_parameter_bindings binding
             where binding.organization_id=$1 and binding.project_id=$3 and binding.subject_id=$2
               and binding.logical_node_id is distinct from $4
         limit 1`,
        [command.organizationId, agreed.value.subjectId, command.projectId, command.logicalNodeId],
      ) : null;
      if (singletonConflict?.rows.length) {
        return fail({ kind: "agreement-conflict", reason: "singleton-cardinality" });
      }

      if (command.sourceOccurrenceId) {
        const source = await client.query(
          `select id from parameter_catalog.project_parameter_source_occurrences
           where id=$1 and organization_id=$2 and project_id=$3
             and logical_node_id is not distinct from $4
             and (occurrence_kind='dts' or configuration_schema_subject_id=$5)`,
          [command.sourceOccurrenceId, command.organizationId, command.projectId, command.logicalNodeId, agreed.value.subjectId],
        );
        if (source.rows.length !== 1) return fail({ kind: "invalid-command", reason: "sourceOccurrenceId" });
      }

      const existing = await loadBindingByComposite(client, command);
      if (existing) {
        return writeExisting(client, command, existing, agreed.value.subjectId);
      }

      if (command.expectedEffectiveRevisionId !== null) {
        return fail({ kind: "invalid-command", reason: "binding-not-found" });
      }

      if (!command.sourceOccurrenceId || !controlFree(command.sourceOccurrenceId)) {
        return fail({ kind: "invalid-command", reason: "sourceOccurrenceId" });
      }

      const bindingId =
        options.preservedBindingId ??
        deriveBindingId({
          organizationId: command.organizationId,
          projectId: command.projectId,
          logicalNodeId: command.logicalNodeId,
          sourceOccurrenceId: command.sourceOccurrenceId,
          registrationId: command.registrationId,
          subjectId: agreed.value.subjectId,
          definitionId: command.definitionId,
        });
      const currentValueId = derivePlaceholderValueId(bindingId);

      const inserted = await insertBinding(client, {
        id: bindingId,
        organizationId: command.organizationId,
        catalogReleaseId: command.snapshot.release.id,
        projectId: command.projectId,
        logicalNodeId: command.logicalNodeId,
        sourceOccurrenceId: command.sourceOccurrenceId,
        registrationId: command.registrationId,
        subjectId: agreed.value.subjectId,
        definitionId: command.definitionId,
        effectiveRevisionId: command.effectiveRevisionId,
        currentValueId,
      });

      const stored =
        inserted ??
        (await loadBindingByComposite(client, command));
      if (!stored) {
        return fail({ kind: "invalid-command", reason: "binding-not-found" });
      }
      if (!inserted) {
        return writeExisting(client, command, stored, agreed.value.subjectId);
      }

      await insertIdentityPlaceholderValue(client, {
        id: currentValueId,
        bindingId: stored.id,
        definitionId: command.definitionId,
        definitionRevisionId: command.effectiveRevisionId,
      });

      return {
        ok: true,
        value: { outcome: "committed", binding: toBinding(stored, command) },
      };
    });
  } catch (error) {
    if (error instanceof pg.DatabaseError && error.code === "23503") {
      return fail({ kind: "agreement-conflict", reason: "revision-unavailable" });
    }
    if (error instanceof pg.DatabaseError && error.code === "23505") {
      return fail({
        kind: "owner-conflict",
        bindingId: ParameterBindingId(command.registrationId),
        existingOrganizationId: command.organizationId,
        attemptedOrganizationId: command.organizationId,
      });
    }
    throw error;
  }
};

export const stabilizeCanonicalBinding = (
  session: pg.Pool | BindingWriterClient,
  command: StabilizeBindingCommand,
): Promise<Result<BindingResult, BindingConflict>> => writeCanonicalBinding(session, command);

/** Only initialize a fresh group. An existing source/definition (including a replaced
 * binding) returns null before any writes so the regular replay path owns it. */
export async function initializeDtsBindings(
  client: BindingWriterClient, commands: readonly StabilizeBindingCommand[],
): Promise<Result<Binding[], BindingConflict> | null> {
  const first = commands[0];
  if (!first) return { ok: true, value: [] };
  const { organizationId, projectId } = first;
  for (const command of commands) {
    const checked = validateBindingCommand(command);
    if (!checked.ok) return checked;
    if (command.organizationId !== organizationId || command.projectId !== projectId || command.snapshot !== first.snapshot
      || command.expectedEffectiveRevisionId !== null || !command.logicalNodeId || !command.sourceOccurrenceId
      || !controlFree(command.sourceOccurrenceId)) return fail({ kind: "invalid-command", reason: "initial-dts-scope" });
  }
  const tx = client as unknown as Queryable;
  await lockOrganizationModuleRecognition(tx, organizationId);
  await lockOrganizationSubjectRegistration(tx, organizationId);
  if (!await loadProjectOwner(client, projectId, organizationId)) {
    return fail({ kind: "agreement-conflict", reason: "project-owner-mismatch" });
  }
  const prior = await client.query(
    `select 1 from parameter_catalog.project_parameter_bindings b
       join unnest($2::text[], $3::text[]) as c(source_occurrence_id, definition_id)
         on c.source_occurrence_id=b.source_occurrence_id and c.definition_id=b.definition_id
      where b.project_id=$1 limit 1`,
    [projectId, commands.map(command => command.sourceOccurrenceId), commands.map(command => command.definitionId)],
  );
  if (prior.rows.length) return null;
  const registrations = await client.query<RegistrationAgreementRow>(
    `select id, organization_id, subject_id, status from parameter_catalog.organization_subject_registrations
      where organization_id=$1 and id=any($2::text[]) order by id for update`,
    [organizationId, [...new Set(commands.map(command => command.registrationId))]],
  );
  const byId = new Map(registrations.rows.map(row => [row.id, row]));
  const subjects = [...new Set(registrations.rows.map(row => row.subject_id))];
  for (const subjectId of subjects) {
    if (!await activeOwnerRegistered(client, organizationId, subjectId)) {
      return fail({ kind: "agreement-conflict", reason: "registration-inactive" });
    }
  }
  const rules = await loadOrganizationRecognitionRules(tx, organizationId);
  const defaults = await readModuleRecognitionSubjectDefaults(tx, subjects, null);
  const singletons = new Map<string, string | null>();
  const singletonSubjects = subjects.filter(id => {
    const override = rules.find(rule => rule.canonical_subject_id === id);
    return (override ? override.instance_cardinality : defaults.find(row => row.subject_id === id)?.cardinality) === "singleton-per-project";
  });
  const singletonConflict = () => fail({ kind: "agreement-conflict", reason: "singleton-cardinality" });
  if (singletonSubjects.length) {
    const existing = await client.query<{ subject_id: string; logical_node_id: string | null }>(
      `select distinct subject_id,logical_node_id from parameter_catalog.current_project_parameter_bindings
        where organization_id=$1 and project_id=$2 and subject_id=any($3::text[])`,
      [organizationId, projectId, singletonSubjects],
    );
    for (const row of existing.rows) {
      if (singletons.has(row.subject_id)) return singletonConflict();
      singletons.set(row.subject_id, row.logical_node_id);
    }
  }
  const rows: BindingRow[] = [];
  for (const command of commands) {
    const registration = byId.get(command.registrationId);
    if (!registration) return fail({ kind: "agreement-conflict", reason: "registration-not-found" });
    const agreed = agreeBindingIdentity(command, registration);
    if (!agreed.ok) return agreed;
    const { subjectId } = agreed.value;
    if (singletonSubjects.includes(subjectId)) {
      if (singletons.has(subjectId) && singletons.get(subjectId) !== command.logicalNodeId) return singletonConflict();
      singletons.set(subjectId, command.logicalNodeId);
    }
    const id = deriveBindingId({ ...command, subjectId });
    rows.push({ id, organization_id: organizationId, project_id: projectId, logical_node_id: command.logicalNodeId,
      catalog_release_id: command.snapshot.release.id, source_occurrence_id: command.sourceOccurrenceId!,
      registration_id: command.registrationId, subject_id: subjectId, definition_id: command.definitionId,
      effective_revision_id: command.effectiveRevisionId, current_value_id: derivePlaceholderValueId(id) });
  }
  if (new Set(rows.map(row => row.id)).size !== rows.length) return null;
  return withBindingUnitOfWork<Binding[]>(client, async txClient => {
    const stored = await insertInitialDtsBindings(txClient, rows);
    if (!stored) return fail({ kind: "invalid-command", reason: "sourceOccurrenceId" });
    const inserted = new Map(stored.map(row => [row.id, row]));
    return { ok: true, value: rows.map((row, index) => toBinding(inserted.get(row.id)!, commands[index]!)) };
  });
}

export const createBindingService = (pool: pg.Pool): BindingService => ({
  stabilize: (command) => stabilizeCanonicalBinding(pool, command),
});
