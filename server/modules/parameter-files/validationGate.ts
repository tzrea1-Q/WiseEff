import { parameterOrganizationId, parameterInvocation } from "../parameters/operatingScope";
import { randomUUID } from "node:crypto";

import { createUserInvocation, type TrustedInvocationContext } from "../auth/trustedInvocation";
import { withAuditedWrite } from "../audit/auditedWrite";
import type { AuditCorrelationContext } from "../audit/types";
import type { AuthContext } from "../auth/types";
import type { ObjectStore } from "../logs/objectStore";
import type { Database, Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import { loadConfigSetSnapshot, type BaselineSourceRead, type ConfigSetSnapshot } from "./configSetSnapshot";
import { loadRegisteredDtsCatalog, registeredDtsValueDiagnostics } from "./catalogDtsProperties";
import { resolveDtsConfigSetAsync } from "../dts";
import { withProjectLayers, type ProjectSourceLayers } from "../dts/includeTarget";
import { isConfigRevisionSourcePinned } from "../parameter-topology/repository";
import { getConfigSetById } from "./configSetRepository";
import { parseJsonSource } from "./jsonSource";
import {
  readDtsValidationMode,
  type DtcDiagnostic,
  type DtcValidator,
  type ValidationMode
} from "./dtcValidator";
import {
  createDtsToolchainRunner,
  DtsCacheMiss,
  lookupDtsValidation,
  toToolchainMode,
  type DtsToolchainRunner,
  type DtsToolchainResult
} from "./dtsToolchain";

export type ValidationGateResult = {
  ok: boolean;
  mode: ValidationMode;
  requiresConfirmation: boolean;
  diagnostics: DtcDiagnostic[];
  compiler: "dtc" | "unavailable" | DtsToolchainResult["compiler"];
  artifacts?: DtsToolchainResult["artifacts"];
  failureCode?: DtsToolchainResult["failureCode"];
};

export type ValidationGateInput = {
  configSetId: string;
  mode?: ValidationMode;
  /** When true (releaseBaseline), warn/off are rejected before validation. */
  forRelease?: boolean;
};

export type ValidationGateStage = "configuration" | "identity" | "sources" | "json" | "catalog" | "resolve" | "values" | "toolchain" | "audit";

type ValidationGateContext = AuditCorrelationContext & {
  onStage?: (stage: ValidationGateStage) => void;
};

export type ValidationGateDeps = {
  objectStore: ObjectStore;
  sourceRead?: BaselineSourceRead;
  /** Automatic workbench refresh only. Release actions always reread the current bytes. */
  cachedOnly?: boolean;
  /** Legacy file-by-file stub/injector retained for unit tests. */
  validator?: DtcValidator;
  /** Preferred complete config-set toolchain runner. */
  toolchain?: DtsToolchainRunner;
};

// A source-pinned platform revision already owns immutable parameter evidence.
// Only for that case can a background refresh use stored SHA-256s in place of
// object reads. Other cases need the regular JSON / Catalog / source checks.
async function cachedPlatformGate(db: Database, organizationId: string, projectId: string, configSetId: string) {
  const current = (await db.query<{
    id: string; platform_version_id: string; entry_file: string; include_search_paths: string[]; overlay_order: string[];
    project_source_layers: ProjectSourceLayers; preprocessing: ConfigSetSnapshot["preprocessing"] | null;
    files: Array<[string, string]>;
  }>(`with latest as (
      select id, platform_version_id, entry_file, include_search_paths, overlay_order, project_source_layers, preprocessing
      from dts_config_revisions where organization_id=$1 and project_id=$2 and config_set_id=$3
      order by revision_number desc limit 1
    ) select latest.*, inventory.files from latest cross join lateral (
      select jsonb_agg(jsonb_build_array(m.source_name, v.checksum)) as files
      from dts_config_revision_members m
      join project_parameter_files f on f.id=m.file_id and f.current_version_id=m.file_version_id
        and f.organization_id=$1 and f.project_id=$2 and f.config_set_id=$3 and f.format='dts'
        and f.config_set_role=case when m.role='include' then 'misc' else m.role end
        and f.config_set_sort_order=m.sort_order
      join project_parameter_file_versions v on v.id=m.file_version_id and v.file_id=f.id
      where m.config_revision_id=latest.id
      having count(*)>0 and count(*)=(select count(*) from project_parameter_files where config_set_id=$3)
        and count(*)=(select count(*) from dts_config_revision_members where config_revision_id=latest.id)
    ) inventory where latest.platform_version_id is not null and latest.project_source_layers is not null
      and latest.entry_file is not null and exists (select 1 from dts_config_revisions r where r.id=latest.id
        and r.status in ('resolved','validated','compiled','pending_approval'))`, [organizationId, projectId, configSetId])).rows[0];
  if (!current || !(await isConfigRevisionSourcePinned(db, current.id))) throw new DtsCacheMiss();
  const checksums = new Map(current.files.map(([name, sum]) => [name, sum.replace(/^sha256:/, "")]));
  if (checksums.size !== current.files.length) throw new DtsCacheMiss();
  return lookupDtsValidation({ organizationId, projectId, configSetId, platformVersionId: current.platform_version_id }, {
    entryFile: current.entry_file, includeSearchPaths: current.include_search_paths, overlayOrder: current.overlay_order,
    platformPackageMounts: withProjectLayers(current.project_source_layers.packageMounts, current.project_source_layers),
    defines: current.preprocessing?.defines, frozenPreprocessing: current.preprocessing
  }, checksums);
}

function countErrors(diagnostics: DtcDiagnostic[]) {
  return diagnostics.filter((diagnostic) => diagnostic.severity === "error").length;
}

function computeRequiresConfirmation(result: {
  ok: boolean;
  mode: ValidationMode;
  compiler: ValidationGateResult["compiler"];
}) {
  if (result.mode === "off") {
    return false;
  }
  if (result.mode === "warn") {
    return true;
  }
  if (result.compiler === "unavailable" && result.ok) {
    return true;
  }
  if (
    typeof result.compiler === "object" &&
    result.ok &&
    (!result.compiler.dtc || !result.compiler.fdtoverlay)
  ) {
    return true;
  }
  return false;
}

async function writeValidationGateAudit(
  db: Database,
  invocation: TrustedInvocationContext,
  input: {
    configSetId: string;
    projectId: string | null;
    ok: boolean;
    mode: ValidationMode;
    compiler: ValidationGateResult["compiler"];
    diagnostics: DtcDiagnostic[];
    requiresConfirmation: boolean;
  },
  context: ValidationGateContext = {}
) {
  context.onStage?.("audit");
  const errorCount = countErrors(input.diagnostics);
  // A gate run has no domain write; the audit event is the only persistent effect,
  // so it gets an audited write of its own (ADR-0027) — deliberately independent of
  // any caller transaction: a failed release must not erase the evidence that the
  // gate ran. requestId fallback survives only until gate contexts become mandatory.
  await withAuditedWrite(db, invocation, { requestId: context.requestId ?? randomUUID() }, async () => ({
    result: undefined,
    audit: {
      app: "parameters",
      kind: "validation.gate",
      action: "run",
      severity: input.ok ? ("Medium" as const) : ("High" as const),
      projectId: input.projectId,
      targetType: "dts-config-set",
      targetId: input.configSetId,
      metadata: {
        ok: input.ok,
        mode: input.mode,
        compiler: input.compiler,
        diagnosticCount: input.diagnostics.length,
        errorCount,
        requiresConfirmation: input.requiresConfirmation
      }
    }
  }));
}

function toGateDiagnostics(result: DtsToolchainResult): DtcDiagnostic[] {
  return result.diagnostics.map((diagnostic) => ({
    file: diagnostic.file,
    line: diagnostic.line,
    severity: diagnostic.severity,
    message: diagnostic.message
  }));
}

function compilerSummary(result: DtsToolchainResult): ValidationGateResult["compiler"] {
  if (!result.compiler.dtc && !result.compiler.fdtoverlay) {
    return "unavailable";
  }
  return result.compiler;
}

async function validateGateProperties(db: Database, organizationId: string, snapshot: ConfigSetSnapshot, mode: ValidationMode,
  context: ValidationGateContext) {
  context.onStage?.("catalog");
  if (mode === "off" || !snapshot.entryFile || !snapshot.toolchainFiles.size
    || (snapshot.configRevisionId && await isConfigRevisionSourcePinned(db, snapshot.configRevisionId))) return { diagnostics: [] };
  const catalog = await loadRegisteredDtsCatalog(db, organizationId);
  if (!catalog) return { diagnostics: [] };
  const files = snapshot.toolchainFiles;
  context.onStage?.("resolve");
  const resolved = await resolveDtsConfigSetAsync({ files, entryFile: snapshot.entryFile, overlayOrder: snapshot.overlayOrder,
    includeSearchPaths: snapshot.includeSearchPaths, platformPackageMounts: snapshot.platformPackageMounts,
    defines: snapshot.preprocessing?.defines, preprocessing: snapshot.preprocessing });
  // File-only legacy imports can be fragments of an external graph. Check only subjects established by these inputs.
  const diagnostics: DtcDiagnostic[] = snapshot.configRevisionId ? resolved.diagnostics.filter(row => row.severity === "error")
    .map(row => ({ file: row.fileName, line: row.line, message: row.message, severity: row.severity })) : [];
  context.onStage?.("values");
  diagnostics.push(...await registeredDtsValueDiagnostics(db, organizationId, catalog, resolved.effective, files));
  return { diagnostics, preparedSources: resolved.preprocessing };
}

export async function runValidationGate(
  db: Database,
  auth: AuthContext,
  input: ValidationGateInput,
  deps: ValidationGateDeps,
  context: ValidationGateContext = {}
): Promise<ValidationGateResult> {
  context.onStage?.("configuration");
  const configSet = await getConfigSetById(db, {
    organizationId: parameterOrganizationId(auth),
    configSetId: input.configSetId
  });
  if (!configSet) {
    throw new ApiError("NOT_FOUND", "Config set not found.", { configSetId: input.configSetId });
  }

  const mode = input.mode ?? readDtsValidationMode();

  if (input.forRelease && (mode === "warn" || mode === "off")) {
    throw new ApiError(
      "CONFLICT",
      "Release baseline rejects warn/off DTS validation; fail-closed release mode is required.",
      { code: "dts-release-mode-required", mode }
    );
  }

  context.onStage?.("identity");
  const invocation = parameterInvocation(auth) ?? createUserInvocation(auth);
  if (deps.cachedOnly) {
    if (input.forRelease || mode !== "block" || deps.validator || deps.toolchain) throw new DtsCacheMiss();
    const cached = await cachedPlatformGate(db, configSet.organizationId, configSet.projectId, input.configSetId);
    const result: ValidationGateResult = { ok: true, mode, diagnostics: toGateDiagnostics(cached),
      compiler: compilerSummary(cached), artifacts: cached.artifacts, requiresConfirmation: false };
    await writeValidationGateAudit(db, invocation, { configSetId: input.configSetId, projectId: configSet.projectId, ...result }, context);
    return result;
  }
  context.onStage?.("sources");
  const snapshot = await loadConfigSetSnapshot(db, deps.objectStore, input.configSetId, deps.sourceRead);
  context.onStage?.("json");
  for (const member of snapshot.members.filter((row) => row.format === "json")) parseJsonSource(member.content);
  if (snapshot.members.length > 0 && snapshot.skipped.length === 0 && snapshot.members.every((row) => row.format === "json")) {
    const result: ValidationGateResult = { ok: true, mode, requiresConfirmation: false, diagnostics: [], compiler: "unavailable" };
    await writeValidationGateAudit(db, invocation, { configSetId: input.configSetId,
      projectId: configSet.projectId, ...result }, context);
    return result;
  }

  const values = await validateGateProperties(db, configSet.organizationId, snapshot, mode, context);
  context.onStage?.("toolchain");
  // Prefer injected legacy validator for focused unit tests.
  if (deps.validator) {
    const validator = deps.validator;
    const native = await validator.validate(snapshot.dtsFiles, { mode });
    const validation = { ...native, ok: native.ok && (mode !== "block" || !values.diagnostics.length),
      diagnostics: [...native.diagnostics, ...values.diagnostics] };
    const requiresConfirmation = computeRequiresConfirmation(validation);

    await writeValidationGateAudit(
      db,
      invocation,
      {
        configSetId: input.configSetId,
        projectId: configSet.projectId,
        ok: validation.ok,
        mode: validation.mode,
        compiler: validation.compiler,
        diagnostics: validation.diagnostics,
        requiresConfirmation
      },
      context
    );

    if (!validation.ok) {
      throw new ApiError("CONFLICT", "DTS validation failed.", {
        code: "dts-validation-failed",
        diagnostics: validation.diagnostics,
        mode: validation.mode,
        compiler: validation.compiler
      });
    }

    return {
      ok: validation.ok,
      mode: validation.mode,
      requiresConfirmation,
      diagnostics: validation.diagnostics,
      compiler: validation.compiler
    };
  }

  const toolchain = deps.toolchain ?? createDtsToolchainRunner();
  const files = snapshot.toolchainFiles;
  const entryFile = snapshot.entryFile;

  if (!entryFile || files.size === 0) {
    // Release/baseline must never soft-pass an empty Config Set.
    if (input.forRelease || mode === "block") {
      const diagnostics: DtcDiagnostic[] = [
        {
          file: "<config-set>",
          severity: "error",
          message: "Config set has no DTS members to validate."
        }
      ];
      await writeValidationGateAudit(
        db,
        invocation,
        {
          configSetId: input.configSetId,
          projectId: configSet.projectId,
          ok: false,
          mode,
          compiler: "unavailable",
          diagnostics,
          requiresConfirmation: false
        },
        context
      );
      throw new ApiError("CONFLICT", "Empty config set cannot be released.", {
        code: "dts-empty-config-set",
        diagnostics,
        mode,
        compiler: "unavailable"
      });
    }

    const empty: ValidationGateResult = {
      ok: true,
      mode,
      requiresConfirmation: mode === "warn",
      diagnostics: [],
      compiler: "unavailable"
    };
    await writeValidationGateAudit(
      db,
      invocation,
      {
        configSetId: input.configSetId,
        projectId: configSet.projectId,
        ok: empty.ok,
        mode: empty.mode,
        compiler: empty.compiler,
        diagnostics: empty.diagnostics,
        requiresConfirmation: empty.requiresConfirmation
      },
      context
    );
    return empty;
  }

  const toolchainMode = input.forRelease ? "release" : toToolchainMode(mode);
  const toolchainResult = await toolchain.validate(
    {
      entryFile,
      includeSearchPaths: snapshot.includeSearchPaths,
      overlayOrder: snapshot.overlayOrder,
      platformPackageMounts: snapshot.platformPackageMounts,
      defines: snapshot.preprocessing?.defines,
      preparedSources: values.preparedSources,
      frozenPreprocessing: snapshot.preprocessing,
      formerRootOverlayFiles: snapshot.formerRootOverlayFiles,
      files
    },
    { mode: toolchainMode, cacheScope: { organizationId: configSet.organizationId, projectId: configSet.projectId,
      configSetId: input.configSetId, platformVersionId: snapshot.platformVersionId } }
  );

  const diagnostics = [...toGateDiagnostics(toolchainResult), ...values.diagnostics];
  const ok = toolchainResult.ok && (mode !== "block" || !values.diagnostics.length);
  const gateMode: ValidationMode =
    mode === "warn" || mode === "off" || mode === "block" ? mode : "block";
  const mapped: ValidationGateResult = {
    ok,
    mode: gateMode,
    requiresConfirmation: computeRequiresConfirmation({
      ok,
      mode: gateMode,
      compiler: compilerSummary(toolchainResult)
    }),
    diagnostics,
    compiler: compilerSummary(toolchainResult),
    artifacts: toolchainResult.artifacts,
    failureCode: toolchainResult.failureCode ?? (values.diagnostics.length ? "schema-failed" : undefined)
  };

  await writeValidationGateAudit(
    db,
    invocation,
    {
      configSetId: input.configSetId,
      projectId: configSet.projectId,
      ok: mapped.ok,
      mode: mapped.mode,
      compiler: mapped.compiler,
      diagnostics: mapped.diagnostics,
      requiresConfirmation: mapped.requiresConfirmation
    },
    context
  );

  if (!mapped.ok) {
    throw new ApiError("CONFLICT", "DTS validation failed.", {
      code: "dts-validation-failed",
      diagnostics: mapped.diagnostics,
      mode: mapped.mode,
      compiler: mapped.compiler,
      failureCode: mapped.failureCode,
      artifacts: mapped.artifacts
    });
  }

  return mapped;
}
