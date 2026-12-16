import { describe, expect, it, vi } from "vitest";

import { EFFECTIVE_TOPOLOGY_VIEW } from "@/domain/parameter-topology/types";
import { catalogReviewItem } from "@/application/parameter-catalog/fixtures";
import { WiseEffApiError, createApiClient } from "./apiClient";
import {
  bindingFromDto,
  bindingCompareEntryFromDto,
  createHttpParameterTopologyRepository,
  isParameterTopologyStaleRevisionError,
  isParameterTopologyValidationError,
  mapParameterTopologyError,
  specDetailFromDto,
  specReviewTaskFromDto,
  type ProjectBindingDto,
  type ParameterSpecDetailDto
} from "./parameterTopologyClient";

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

function fetchQueue(...bodies: unknown[]) {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => response(bodies.shift()));
}

const bindingDto: ProjectBindingDto = {
  id: "binding-1",
  parameterSpecId: "spec-1",
  parameterSpecVersionId: "spec-ver-1",
  definitionId: "definition-1",
  definitionRevisionId: "definition-revision-1",
  effectiveRevisionId: "definition-revision-1",
  currentValueId: "current-value-1",
  sourceFileId: "file-1",
  sourceNodePath: "/amba/i2c@FDF5E000/sc8562@6E",
  sourceOccurrenceId: "source-occurrence-1",
  projectId: "project-1",
  propertyKey: "gpio_int",
  driverModule: "sc8562",
  logicalNodeId: "logical-1",
  instanceName: "sc8562@6E",
  locator: "/amba/i2c@FDF5E000/sc8562@6E",
  effectiveValue: {
    kind: "cells",
    bits: 32,
    groups: [[{ kind: "integer", raw: "0", value: "0" }]]
  },
  rawValue: "<0>",
  schemaState: "valid",
  policyState: "pass",
  moduleId: "mod-charging",
  displayName: "GPIO 中断",
  description: "SC8562 中断 GPIO 展示描述。",
  documentation: "电荷泵中断引脚的完整参数说明。"
};

const specDetailDto: ParameterSpecDetailDto = {
  id: "spec-1",
  organizationId: null,
  sourceKind: "dts",
  specificationKey: "sc8562/gpio_int",
  propertyKey: "gpio_int",
  driverModule: "sc8562",
  lifecycle: "active",
  currentVersionId: "spec-ver-1",
  currentVersion: 1,
  attributionModules: [],
  displayName: "GPIO interrupt",
  description: "Interrupt pin",
  valueShape: { kind: "cells" },
  schemaDefault: { kind: "cells", bits: 32, groups: [[{ kind: "integer", raw: "0", value: "0" }]] },
  exampleValue: { kind: "cells", bits: 32, groups: [[{ kind: "integer", raw: "1", value: "1" }]] },
  schemaNamespace: "vendor,sc8562",
  units: null,
  constraints: null,
  documentation: null,
  compatiblePatterns: ["vendor,sc8562"],
  policyTarget: { kind: "cells", bits: 32, groups: [[{ kind: "integer", raw: "2", value: "2" }]] }
};

describe("parameterTopologyClient DTO mapping", () => {
  it("maps binding identity fields separately and never invents recommendedValue", () => {
    expect(bindingFromDto(bindingDto)).toMatchObject({
      propertyKey: "gpio_int",
      driverModule: "sc8562",
      instanceName: "sc8562@6E",
      locator: "/amba/i2c@FDF5E000/sc8562@6E",
      moduleId: "mod-charging",
      displayName: "GPIO 中断",
      description: "SC8562 中断 GPIO 展示描述。",
      documentation: "电荷泵中断引脚的完整参数说明。",
      definitionId: "definition-1",
      definitionRevisionId: "definition-revision-1",
      effectiveRevisionId: "definition-revision-1",
      currentValueId: "current-value-1",
      sourceFileId: "file-1",
      sourceNodePath: "/amba/i2c@FDF5E000/sc8562@6E",
      sourceOccurrenceId: "source-occurrence-1",
      projectId: "project-1"
    });
    expect(bindingFromDto(bindingDto)).not.toHaveProperty("recommendedValue");
    expect(bindingFromDto(bindingDto).effectiveValue).toEqual(bindingDto.effectiveValue);
  });

  it("preserves a genuine JSON binding value across the HTTP DTO boundary", () => {
    const jsonDto: ProjectBindingDto = {
      ...bindingDto,
      effectiveValue: { kind: "json", value: { kind: "cells", bits: 64 } },
      rawValue: '{\n  "bits": 64,\n  "kind": "cells"\n}\n'
    };

    expect(bindingFromDto(jsonDto).effectiveValue).toEqual(jsonDto.effectiveValue);
  });

  it("keeps canonical compare identity and derives a safe locator label from structured wire data", () => {
    const mapped = bindingCompareEntryFromDto({
      bindingId: "binding-aurora-2",
      definitionId: "definition-1",
      definitionRevisionId: "revision-3",
      projectId: "project-aurora",
      projectName: "Aurora",
      rawValue: "<2>",
      currentValueId: "value-2",
      effectiveRevisionId: "revision-3",
      sourceOccurrenceId: "occurrence-2",
      sourceIdentity: "occurrence-2",
      sourceRef: "file-version:file-2",
      sourceLocator: { path: "/charger@6e/gpio_int" },
      valueState: "present"
    });

    expect(mapped).toMatchObject({
      bindingId: "binding-aurora-2",
      definitionId: "definition-1",
      definitionRevisionId: "revision-3",
      currentValueId: "value-2",
      effectiveRevisionId: "revision-3",
      sourceOccurrenceId: "occurrence-2",
      sourceLocator: { path: "/charger@6e/gpio_int" },
      displayLocator: "/charger@6e/gpio_int"
    });
  });

  it("keeps exampleValue, schemaDefault, and policyTarget separate on specs", () => {
    const mapped = specDetailFromDto(specDetailDto);
    expect(mapped).toMatchObject({
      organizationId: null,
      propertyKey: "gpio_int",
      driverModule: "sc8562",
      exampleValue: specDetailDto.exampleValue,
      schemaDefault: specDetailDto.schemaDefault,
      policyTarget: specDetailDto.policyTarget
    });
    expect(mapped).not.toHaveProperty("recommendedValue");
    expect(mapped.exampleValue).not.toEqual(mapped.schemaDefault);
    expect(mapped.schemaDefault).not.toEqual(mapped.policyTarget);
  });
});

describe("createHttpParameterTopologyRepository", () => {
  it("opts into unconfigured definitions only for the project workbench", async () => {
    const row = { ...bindingDto, id: "default-test", usesDriverDefault: true, driverDefaultShape: "integer",
      rawValue: "", effectiveValue: { kind: "empty" } };
    const fetchImpl = fetchQueue({ items: [row] });
    const repository = createHttpParameterTopologyRepository(createApiClient({ baseUrl: "http://api.test", fetchImpl }));
    expect(await repository.listBindings("project-1", "rev-1", true)).toMatchObject([{
      id: row.id, usesDriverDefault: true, driverDefaultShape: "integer", rawValue: ""
    }]);
    expect(String(fetchImpl.mock.calls[0][0])).toContain("?revisionId=rev-1&includeDriverDefaults=true");
  });

  it("reads a bounded managed page and rejects incomplete or mismatched responses", async () => {
    const tree = { view: EFFECTIVE_TOPOLOGY_VIEW, scope: "managed", nodes: [] };
    const item = { tree, bindings: [bindingDto], total: 101, offset: 100 };
    const fetchImpl = fetchQueue({ item }, { item: { ...item, offset: 0 } }, { item: { ...item, bindings: [] } },
      { item: { ...item, tree: { ...tree, scope: "all" } } });
    const repository = createHttpParameterTopologyRepository(createApiClient({ baseUrl: "http://api.test", fetchImpl }));
    const read = () => repository.getManagedPage!("project-1", "set/1", "rev/1", 100, 100);
    expect(await read()).toEqual({ ...item, bindings: [bindingFromDto(bindingDto)] });
    expect(String(fetchImpl.mock.calls[0][0])).toBe(
      "http://api.test/api/v2/projects/project-1/config-sets/set%2F1/revisions/rev%2F1/managed-page?offset=100&limit=100"
    );
    for (let i = 0; i < 3; i++) await expect(read()).rejects.toThrow("纳管参数分页");
  });

  it("does not expose retired spec minting or make a request", () => {
    const fetchMock = fetchQueue({ item: specDetailDto });
    const repository = createHttpParameterTopologyRepository(
      createApiClient({ baseUrl: "http://api.test", fetchImpl: fetchMock })
    );
    for (const method of [
      "createParameterSpec",
      "listSpecs",
      "getSpec",
      "activateParameterSpec",
      "updateParameterSpec",
      "deprecateParameterSpec",
      "restoreParameterSpec",
      "reattributeParameterSpec",
      "listSpecReviewTasks"
    ]) {
      expect(repository).not.toHaveProperty(method);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lists bindings via v2 project bindings and maps DTOs", async () => {
    const fetchMock = fetchQueue({ items: [{ ...bindingDto, currentDisplayName: "当前中断名称" }] });
    const repository = createHttpParameterTopologyRepository(
      createApiClient({ baseUrl: "http://api.test", fetchImpl: fetchMock })
    );

    const items = await repository.listBindings("project-1", "rev-1");

    expect(fetchMock).toHaveBeenCalledWith(
      "http://api.test/api/v2/projects/project-1/parameter-bindings?revisionId=rev-1",
      expect.objectContaining({ method: "GET" })
    );
    expect(items[0]).toMatchObject({
      propertyKey: "gpio_int",
      driverModule: "sc8562",
      instanceName: "sc8562@6E",
      locator: "/amba/i2c@FDF5E000/sc8562@6E",
      displayName: "GPIO 中断",
      currentDisplayName: "当前中断名称",
      description: "SC8562 中断 GPIO 展示描述。",
      documentation: "电荷泵中断引脚的完整参数说明。"
    });
    expect(items[0]).not.toHaveProperty("recommendedValue");
  });

  it("lists binding-revision history via the v2 history endpoint and preserves from→to entries", async () => {
    const historyDto = [
      { id: "rev-2", changedAt: "2026-01-02T00:00:00.000Z", fromRawValue: "<0>", toRawValue: "<1>" },
      { id: "rev-1", changedAt: "2026-01-01T00:00:00.000Z", fromRawValue: null, toRawValue: "<0>" }
    ];
    const fetchMock = fetchQueue({ items: historyDto });
    const repository = createHttpParameterTopologyRepository(
      createApiClient({ baseUrl: "http://api.test", fetchImpl: fetchMock })
    );

    const items = await repository.listBindingHistory?.("project-1", "binding-1");

    expect(fetchMock).toHaveBeenCalledWith(
      "http://api.test/api/v2/projects/project-1/bindings/binding-1/history",
      expect.objectContaining({ method: "GET" })
    );
    expect(items).toEqual(historyDto);
  });

  it("lists cross-project compare entries via the v2 compare endpoint", async () => {
    const compareDto = [
      { projectId: "project-2", projectName: "Aurora", rawValue: "<1>", moduleName: "充电策略", driverModule: "sc8562" },
      { projectId: "project-3", projectName: "Borealis", rawValue: "<2>", moduleName: "充电策略", driverModule: "sc8562" }
    ];
    const fetchMock = fetchQueue({ items: compareDto });
    const repository = createHttpParameterTopologyRepository(
      createApiClient({ baseUrl: "http://api.test", fetchImpl: fetchMock })
    );

    const items = await repository.listBindingCompare?.("project-1", "binding-1");

    expect(fetchMock).toHaveBeenCalledWith(
      "http://api.test/api/v2/projects/project-1/bindings/binding-1/compare",
      expect.objectContaining({ method: "GET" })
    );
    expect(items).toEqual(compareDto);
  });

  it("loads topology source/effective views", async () => {
    const topology = {
      view: "effective" as const,
      revisionId: "rev-1",
      configSetId: "cs-1",
      projectId: "project-1",
      nodes: [
        {
          id: "lnr-1",
          logicalNodeId: "ln-1",
          locator: "/amba/i2c@FDF5E000/sc8562@6E",
          name: "sc8562",
          unitAddress: "6E",
          compatible: "vendor,sc8562",
          parentLogicalNodeId: null,
          effects: []
        }
      ]
    };
    const fetchMock = fetchQueue({ item: topology });
    const repository = createHttpParameterTopologyRepository(
      createApiClient({ baseUrl: "http://api.test", fetchImpl: fetchMock })
    );

    const result = await repository.getTopology("project-1", "cs-1", "rev-1", "effective");

    expect(fetchMock).toHaveBeenCalledWith(
      "http://api.test/api/v2/projects/project-1/config-sets/cs-1/revisions/rev-1/topology?view=effective",
      expect.objectContaining({ method: "GET" })
    );
    expect(result.view).toBe("effective");
    expect(result.nodes[0]).toMatchObject({ locator: "/amba/i2c@FDF5E000/sc8562@6E" });
  });

  it("requests managed summaries, exact node details and full trees with explicit scope", async () => {
    const item = { projectId: "p", configSetId: "set", revisionId: "r", view: EFFECTIVE_TOPOLOGY_VIEW, nodes: [] };
    const managed = { ...item, scope: "managed" };
    const fetchMock = fetchQueue({ item: managed }, { item: managed }, { item });
    const repository = createHttpParameterTopologyRepository(createApiClient({ baseUrl: "http://api.test", fetchImpl: fetchMock }));
    for (const options of [{ scope: "managed" }, { scope: "managed", logicalNodeId: "node/#1" }, { scope: "full" }] as const) {
      await repository.getTopology("p", "set", "r", EFFECTIVE_TOPOLOGY_VIEW, options);
    }
    const queries = fetchMock.mock.calls.map(([url]) => Object.fromEntries(new URL(String(url)).searchParams));
    expect(queries).toEqual([{ view: EFFECTIVE_TOPOLOGY_VIEW, scope: "managed" },
      { view: EFFECTIVE_TOPOLOGY_VIEW, scope: "managed", logicalNodeId: "node/#1" }, { view: EFFECTIVE_TOPOLOGY_VIEW, scope: "full" }]);
  });

  it.each([{}, { scope: "full" }])("rejects unrestricted responses to a managed request", async reportedScope => {
    const item = { projectId: "p", configSetId: "s", revisionId: "r", view: EFFECTIVE_TOPOLOGY_VIEW, nodes: [], ...reportedScope };
    const repository = createHttpParameterTopologyRepository(createApiClient({ baseUrl: "http://api.test", fetchImpl: fetchQueue({ item }) }));
    await expect(repository.getTopology("p", "s", "r", EFFECTIVE_TOPOLOGY_VIEW, { scope: "managed" }))
      .rejects.toThrow("服务端未返回本项目纳管范围");
  });

  it("lists only historical identity evidence from the split envelope and preserves its decision flags", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response({
          items: [catalogReviewItem],
          historicalItems: [
            {
              id: "map-1",
              projectId: "project-1",
              configRevisionId: "rev-1",
              previousLogicalNodeId: null,
              candidateLogicalNodeIds: ["ln-a", "ln-b"],
              taskKind: "identity-ambiguity",
              status: "open",
              reason: null,
              createdAt: "2026-07-16T00:00:00.000Z",
              resolvedAt: null,
              historicalOnly: true,
              needsCanonicalDecision: true,
              successor: "/api/v2/organizations/org-1/parameter-review-items"
            }
          ]
        })
      );

    const repository = createHttpParameterTopologyRepository(
      createApiClient({ baseUrl: "http://api.test", fetchImpl: fetchMock })
    );

    const tasks = await repository.listMappingTasks("project-1", "rev-1");
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.id).toBe("map-1");
    expect(tasks[0]?.taskKind).toBe("identity-ambiguity");
    expect(tasks[0]).toMatchObject({
      historicalOnly: true,
      needsCanonicalDecision: true,
      successor: "/api/v2/organizations/org-1/parameter-review-items"
    });
    expect(fetchMock.mock.calls[0]?.[0]).toContain("/api/v2/identity-mapping-tasks?projectId=project-1&configRevisionId=rev-1");
  });

  it.each([
    { name: "empty historical collection", historicalItems: [] },
    { name: "missing historical collection", historicalItems: undefined }
  ])("never adapts canonical items into legacy tasks with $name", async ({ historicalItems }) => {
    const repository = createHttpParameterTopologyRepository(
      createApiClient({
        baseUrl: "http://api.test",
        fetchImpl: fetchQueue({
          items: [catalogReviewItem],
          historicalItems
        })
      })
    );

    expect(await repository.listMappingTasks()).toEqual([]);
  });

  it("retains resolved historical evidence without requiring a canonical decision", async () => {
    const historicalTask = {
      id: "historical-resolved-task",
      projectId: "project-1",
      configRevisionId: "rev-1",
      previousLogicalNodeId: "previous-node-1",
      candidateLogicalNodeIds: ["candidate-node-1"],
      status: "resolved",
      createdAt: "2026-07-16T00:00:00.000Z",
      historicalOnly: true,
      needsCanonicalDecision: false,
      successor: "/api/v2/organizations/org-1/parameter-review-items"
    };
    const repository = createHttpParameterTopologyRepository(
      createApiClient({
        baseUrl: "http://api.test",
        fetchImpl: fetchQueue({ items: [], historicalItems: [historicalTask] })
      })
    );

    expect(await repository.listMappingTasks()).toEqual([historicalTask]);
  });

  it("validates a config revision", async () => {
    const fetchMock = fetchQueue({
      item: {
        id: "run-1",
        status: "passed",
        stage: "toolchain",
        artifactHashes: { revisionId: "rev-1", stage: "toolchain" }
      }
    });
    const repository = createHttpParameterTopologyRepository(
      createApiClient({ baseUrl: "http://api.test", fetchImpl: fetchMock })
    );

    const run = await repository.validateRevision("project-1", "rev-1");
    expect(fetchMock).toHaveBeenCalledWith(
      "http://api.test/api/v2/projects/project-1/config-revisions/rev-1/validate",
      expect.objectContaining({ method: "POST" })
    );
    expect(run).toMatchObject({ id: "run-1", status: "passed", stage: "toolchain" });
  });

  it("lists config revisions and maps requiresConfirmation on validate", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        response({
          items: [
            {
              id: "rev-2",
              configSetId: "cs-1",
              revisionNumber: 2,
              status: "resolved",
              createdAt: "2026-08-17T10:00:00.000Z"
            }
          ]
        })
      )
      .mockResolvedValueOnce(
        response({
          item: {
            id: "run-soft",
            status: "passed",
            stage: "toolchain",
            requiresConfirmation: true
          }
        })
      );
    const repository = createHttpParameterTopologyRepository(
      createApiClient({ baseUrl: "http://api.test", fetchImpl: fetchMock })
    );

    const listed = await repository.listConfigRevisions("project-1", "cs-1");
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "http://api.test/api/v2/projects/project-1/config-sets/cs-1/revisions"
    );
    expect(listed).toEqual([
      {
        id: "rev-2",
        configSetId: "cs-1",
        revisionNumber: 2,
        status: "resolved",
        createdAt: "2026-08-17T10:00:00.000Z"
      }
    ]);

    const run = await repository.validateRevision("project-1", "rev-2");
    expect(run.requiresConfirmation).toBe(true);
  });

  it("creates a typed binding draft via v2 drafts API", async () => {
    const fetchMock = fetchQueue({
      item: {
        draftId: "draft-1",
        parameterId: "binding-1",
        candidateRevisionId: "rev-2",
        workingCandidateRevisionId: "rev-working-2",
        rebasedDraftIds: ["draft-old-1", "draft-old-2"],
        rawText: "<3000>",
        action: "set",
        parameterSpecId: "spec-1",
        projectParameterBindingId: "binding-1",
        writeTarget: { role: "overlay", propertyKey: "iin_max", targetRef: "charging_core" },
        overlayFileId: "file-1",
        overlayFileName: "overlay.dts"
      }
    });
    const repository = createHttpParameterTopologyRepository(
      createApiClient({ baseUrl: "http://api.test", fetchImpl: fetchMock })
    );

    const draft = await repository.createBindingDraft("project-1", "binding-1", {
      baseRevisionId: "rev-1",
      targetValue: { kind: "cells", bits: 32, groups: [[{ kind: "integer", raw: "3000", value: "3000" }]] },
      reason: "Raise limit"
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "http://api.test/api/v2/projects/project-1/parameter-bindings/binding-1/drafts",
      expect.objectContaining({ method: "POST" })
    );
    expect(draft).toMatchObject({
      draftId: "draft-1",
      parameterId: "binding-1",
      candidateRevisionId: "rev-2",
      workingCandidateRevisionId: "rev-working-2",
      rebasedDraftIds: ["draft-old-1", "draft-old-2"],
      action: "set",
      projectParameterBindingId: "binding-1"
    });
  });

  it("keeps the canonical pending receipt and unchanged current value through the HTTP port", async () => {
    const repository = createHttpParameterTopologyRepository(createApiClient({ baseUrl: "http://api.test",
      fetchImpl: fetchQueue({ item: { draftId: "pvdr_staged", projectParameterBindingId: "pbind_exact",
        pending: true, currentValueId: "ppv_unchanged", writeTarget: { role: "canonical-project-value-draft" } } }) }));
    const draft = await repository.createBindingDraft("project-1", "pbind_exact", {
      baseRevisionId: "revision-1", reason: "Stage for review", targetValue: { kind: "strings", values: ["updated"] }
    });
    expect(draft).toMatchObject({ draftId: "pvdr_staged", pending: true, currentValueId: "ppv_unchanged",
      projectParameterBindingId: "pbind_exact", writeTarget: { role: "canonical-project-value-draft" } });
  });

  it("posts JSON sourceTarget as raw source text without coercing it to DtsValue", async () => {
    // This is a request-serialization test; unrelated legacy response fields
    // remain covered by the typed DTS response test above.
    const fetchMock = fetchQueue({
      item: {
        draftId: "draft-json-1",
        parameterId: "binding-json-1",
        candidateRevisionId: "rev-2",
        rawText: '{"kind":"cells","values":[1,2]}\n',
        action: "set",
        projectParameterBindingId: "binding-json-1",
        writeTarget: { role: "overlay", propertyKey: "charging-policy", targetRef: "charger0" },
        overlayFileId: "file-json-1",
        overlayFileName: "config.json",
        sourceFormat: "json",
        sourceTarget: { format: "json", sourceText: '{"kind":"cells","values":[1,2]}\n' },
        baseRevisionId: "rev-1",
        sourcePinId: "source-pin-1",
        candidateId: "candidate-1"
      }
    });
    const repository = createHttpParameterTopologyRepository(
      createApiClient({ baseUrl: "http://api.test", fetchImpl: fetchMock })
    );

    await repository.createBindingDraft("project-1", "binding-json-1", {
      baseRevisionId: "rev-1",
      sourceTarget: { format: "json", sourceText: '{"kind":"cells","values":[1,2]}\n' },
      reason: "Preserve JSON source"
    });

    const body = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body));
    expect(body).toEqual({
      baseRevisionId: "rev-1",
      sourceTarget: { format: "json", sourceText: '{"kind":"cells","values":[1,2]}\n' },
      reason: "Preserve JSON source"
    });
    expect(body).not.toHaveProperty("targetValue");
  });

  it("hydrates only this project's structural enablement drafts without canonical identity aliases", async () => {
    const draft = {
      id: "node-draft", projectId: "project with spaces", parameterId: "logical-charger",
      editSubjectKind: "node-enablement", logicalNodeId: "logical-charger", nodeLabel: "charger",
      candidateConfigRevisionId: "structural-candidate", currentValue: '"okay"', targetValue: '"disabled"',
      action: "set", reason: "Persisted disable", updatedAt: "2026-10-09T08:00:00.000Z"
    };
    const repository = createHttpParameterTopologyRepository(createApiClient({
      baseUrl: "", fetchImpl: fetchQueue({ items: [
        draft,
        { ...draft, id: "historical-value-draft", editSubjectKind: "binding", projectParameterBindingId: "old-binding" },
        { ...draft, id: "other-project-node-draft", projectId: "other-project" }
      ] })
    }));
    const hydrated = await repository.listNodeEnablementDrafts("project with spaces");
    expect(hydrated).toEqual([draft]);
    expect(hydrated[0]).not.toHaveProperty("bindingId");
    expect(hydrated[0]).not.toHaveProperty("parameterSpecId");
    expect(hydrated[0]).not.toHaveProperty("currentValueId");
  });

  it("preserves historical Spec task decision metadata across the shared DTO boundary", () => {
    const historicalTask = {
      id: "historical-spec-task",
      status: "dismissed" as const,
      parameterSpecId: null,
      propertyKey: "gpio_int",
      driverModule: "vendor,sc8562",
      evidence: ["Legacy candidates were rejected; canonical decision remains required"],
      candidates: [{ id: "legacy-spec-1", label: "vendor,sc8562 / gpio_int" }],
      ambiguous: true,
      projectCount: 1,
      createdAt: "2026-07-16T01:00:00.000Z",
      resolvedAt: null,
      reason: "Recorded legacy rejection",
      historicalOnly: true,
      needsCanonicalDecision: true,
      successor: "/api/v2/organizations/org-1/parameter-review-items"
    };
    expect(specReviewTaskFromDto(historicalTask)).toEqual(historicalTask);
  });

  it("preserves WiseEffApiError for stale-revision and structured diagnostics", async () => {
    const fetchMock = vi.fn(async () =>
      response(
        {
          error: {
            code: "CONFLICT",
            message: "Base config revision is stale for this binding.",
            details: { reason: "stale-revision", bindingId: "binding-1", baseRevisionId: "rev-old" },
            requestId: "req-1"
          }
        },
        409
      )
    );
    const repository = createHttpParameterTopologyRepository(
      createApiClient({ baseUrl: "http://api.test", fetchImpl: fetchMock })
    );

    await expect(repository.listBindings("project-1", "rev-old")).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(WiseEffApiError);
      expect(isParameterTopologyStaleRevisionError(error)).toBe(true);
      const mapped = mapParameterTopologyError(error);
      expect(mapped).toMatchObject({
        kind: "stale-revision",
        reason: "stale-revision",
        bindingId: "binding-1",
        baseRevisionId: "rev-old",
        message: "配置修订已过期，请刷新拓扑后基于最新修订重试。"
      });
      expect(typeof mapped).not.toBe("string");
      return true;
    });
  });

  it("keeps a top-level schema message as a diagnostic when details.diagnostics is absent", () => {
    const error = new WiseEffApiError(
      "VALIDATION_FAILED",
      "cell count must be 3",
      { reason: "schema-failure", code: "SCHEMA_CELL_COUNT" },
      "req-cell"
    );
    const mapped = mapParameterTopologyError(error, "保存参数绑定草稿失败，请检查后重试。");
    expect(mapped).toMatchObject({
      kind: "diagnostics",
      message: "提交内容未通过校验，请检查后重试。",
      diagnostics: [{ message: "cell count must be 3", code: "SCHEMA_CELL_COUNT" }]
    });
  });

  it("preserves structured validation diagnostics instead of collapsing to a string", async () => {
    const diagnostics = [
      { severity: "error", code: "schema-constraint", message: "gpio_int must be a phandle", path: "gpio_int" }
    ];
    const error = new WiseEffApiError("VALIDATION_FAILED", "Schema validation failed.", { diagnostics }, "req-2");
    expect(isParameterTopologyValidationError(error)).toBe(true);
    const mapped = mapParameterTopologyError(error, "保存参数绑定草稿失败，请检查后重试。");
    expect(mapped).toMatchObject({
      kind: "diagnostics",
      diagnostics,
      message: "提交内容未通过校验，请检查后重试。"
    });
    expect(typeof mapped).not.toBe("string");
  });

  it("maps topology API failures to Chinese product copy instead of raw English", () => {
    const error = new WiseEffApiError("INTERNAL_ERROR", "Unexpected topology ingest failure.", {}, "req-x");
    const mapped = mapParameterTopologyError(error, "加载拓扑失败，请稍后重试。");
    expect(mapped).toMatchObject({
      kind: "api",
      code: "INTERNAL_ERROR",
      message: "加载拓扑失败，请稍后重试。"
    });
    expect(mapped.message).not.toMatch(/topology ingest/i);
  });

  it("uses scenario-specific fallbacks for unmapped topology errors", () => {
    const error = new Error("Database connection pool exhausted.");
    const mapped = mapParameterTopologyError(error, "保存节点使能草稿失败，请检查后重试。");
    expect(mapped).toMatchObject({
      kind: "unknown",
      message: "保存节点使能草稿失败，请检查后重试。"
    });
  });

  it("surfaces abort/cancellation without converting it to a generic failure string", async () => {
    const abortError = new DOMException("The operation was aborted.", "AbortError");
    const mapped = mapParameterTopologyError(abortError);
    expect(mapped).toMatchObject({ kind: "cancelled", message: "请求已取消。" });
    expect(typeof mapped).not.toBe("string");
  });
});
