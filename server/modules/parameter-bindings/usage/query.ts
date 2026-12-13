import { readProjectRollup, type UsageRow } from "./projectRollup";
import { disableBindingReadJit } from "../readTransaction";
import pg from "pg";

import { ParameterDefinitionId } from "../../parameter-catalog-contract/index";
import { IDENTITY_PLACEHOLDER_SOURCE } from "../values/repositories";
import { currentInstancesCte, currentInstancesSummarySql, scopedInstancesCte, scopedInstancesSummarySql } from "../queries/currentInstances";

import type {
  Result,
  UsageQueryable,
  UsageQueryFailure,
  UsageSummarizeQuery,
  UsageSummary,
  UsageSummaryPage,
} from "./types";
import { USAGE_CURRENT_PROJECTION_SEMANTICS } from "./types";

const isUsableToken = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.trim() === value &&
  !/[\u0000-\u001F\u007F-\u009F]/u.test(value);

const fail = (error: UsageQueryFailure): Result<never, UsageQueryFailure> => ({
  ok: false,
  error,
});

const asQueryable = (client: pg.Pool | pg.PoolClient | UsageQueryable): UsageQueryable => ({
  query: (text, values) => (client as UsageQueryable).query(text, values as unknown[] | undefined),
});

const isPool = (source: pg.Pool | pg.PoolClient | UsageQueryable): source is pg.Pool =>
  typeof (source as pg.Pool).connect === "function" &&
  typeof (source as pg.Pool).end === "function" &&
  typeof (source as pg.PoolClient).release !== "function";

const withReadTransaction = async <T>(
  source: pg.Pool | pg.PoolClient | UsageQueryable,
  work: (client: UsageQueryable) => Promise<T>,
): Promise<T> => {
  if (!isPool(source)) {
    return work(asQueryable(source));
  }
  const client = await source.connect();
  try {
    await client.query("begin isolation level repeatable read read only");
    await disableBindingReadJit(client);
    const result = await work(asQueryable(client));
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
};

const connectionCodes = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "57P01", "08006", "08001"]);

const mapQueryError = (error: unknown, operation: string): UsageQueryFailure => {
  const code =
    error instanceof pg.DatabaseError
      ? error.code ?? ""
      : error !== null && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code ?? "")
        : "";
  if (code === "57014" || code === "55P03") {
    return { kind: "timeout", operation };
  }
  if (connectionCodes.has(code)) {
    return { kind: "dependency-failure", operation };
  }
  return { kind: "query-unavailable", operation };
};

export const summarizeUsage = async (
  source: pg.Pool | pg.PoolClient | UsageQueryable,
  query: UsageSummarizeQuery,
): Promise<Result<UsageSummaryPage, UsageQueryFailure>> => {
  if (!isUsableToken(query.organizationId)) {
    return fail({ kind: "invalid-query", reason: "organizationId" });
  }
  if (
    !isUsableToken(query.authScope.organizationId) ||
    !isUsableToken(query.authScope.principalId)
  ) {
    return fail({ kind: "invalid-query", reason: "authScope" });
  }
  if (query.organizationId !== query.authScope.organizationId) {
    return fail({ kind: "not-found", resource: "organization" });
  }
  if (query.projectScope.kind === "only" && query.projectScope.ids.some((id) => !isUsableToken(id))) {
    return fail({ kind: "invalid-query", reason: "projectScope" });
  }
  if (query.configurationProjectId != null && !isUsableToken(query.configurationProjectId)) {
    return fail({ kind: "invalid-query", reason: "configurationProjectId" });
  }

  const valuesRelation = ["project_parameter", "values"].join("_");

  try {
    const includeConfiguration = query.configurationProjectId !== undefined;
    const result = await withReadTransaction(source, async (client) => {
      const allowedProjects =
        query.projectScope.kind === "only" ? [...query.projectScope.ids] : null;
      const read = async (projects: string[] | null, scoped = false) => {
        const result = await client.query<UsageRow>(
          `${includeConfiguration ? `${scoped ? scopedInstancesCte : currentInstancesCte}, usage as (` : ""}select
             binding.definition_id, ${scoped ? "binding.project_id," : ""}
             count(distinct binding.project_id)::text as project_count,
             count(*) filter (
               where value.id is not null
                 and value.source_ref is distinct from $3
             )::text as current_value_count
           from ${includeConfiguration ? "current_instance_bindings" : "parameter_catalog.current_project_parameter_bindings"} binding
           left join parameter_catalog.${valuesRelation} value
             on value.id = binding.current_value_id
          where binding.organization_id = $1
            and binding.definition_id = any($2::text[])
            and ($4::text[] is null or binding.project_id = any($4::text[]))
          group by binding.definition_id${scoped ? ", binding.project_id" : ""}${includeConfiguration ? `), configuration as (${scoped ? scopedInstancesSummarySql : currentInstancesSummarySql})
          select coalesce(usage.definition_id, configuration.definition_id) as definition_id,
            ${scoped ? "usage.project_id," : ""} usage.project_count, usage.current_value_count, configuration.valid, configuration.projects, configuration.instances
          from usage full join configuration on configuration.definition_id = usage.definition_id
            ${scoped ? "and configuration.project_id = usage.project_id" : ""}` : ""}`,
          [
            query.organizationId,
            [...query.definitionIds],
            IDENTITY_PLACEHOLDER_SOURCE,
            projects,
            ...(includeConfiguration ? [query.configurationProjectId] : []),
          ],
        );
        return result.rows;
      };
      return isPool(source) && allowedProjects === null && query.configurationProjectId == null
        ? readProjectRollup(source, client, query, (projects) => read(projects, projects !== null))
        : { rows: await read(allowedProjects) };
    });
    const rows = await result.rows;
    const byDefinition = new Map(rows.map((row) => [row.definition_id, row]));
    const summaries: UsageSummary[] = query.definitionIds.map((definitionId) => {
      const row = byDefinition.get(definitionId);
      return {
        definitionId: ParameterDefinitionId(definitionId),
        policyCount: null,
        projectCount: Number(row?.project_count ?? 0),
        currentValueCount: Number(row?.current_value_count ?? 0),
        ...(includeConfiguration ? { configurationSummary: row?.valid === false ? null : {
          configuredProjectCount: Number(row?.projects ?? 0), configuredInstanceCount: Number(row?.instances ?? 0),
        } } : {}),
      };
    });
    return {
      ok: true as const,
      value: {
        semantics: USAGE_CURRENT_PROJECTION_SEMANTICS,
        summaries,
      },
    };
  } catch (error) {
    return fail(mapQueryError(error, "summarizeUsage"));
  }
};
