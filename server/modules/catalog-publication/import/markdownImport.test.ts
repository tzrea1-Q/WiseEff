import { describe, expect, it } from "vitest";

import { allocationFor, firstAcmePredecessor, frozenPageIdentity } from "../builder/predecessorHarness";
import { buildCompleteSuccessor } from "../builder/completeSuccessor";
import { parseBundleBytes, targetReleaseOf } from "../builder/bundleCodec";
import { serializeContract, type ContractJsonValue } from "../../parameter-catalog-contract/index";
import { planMarkdownImport, serializeMarkdownRevision } from "./markdownImport";
import { DEFINITION_IMPORT_GUIDE, DEFINITION_IMPORT_TEMPLATE } from "../../../../src/domain/parameter-catalog/definitionImportTemplate";
import { definitionSchemaDraftOf } from "../../../../src/features/parameter-catalog-governance/definitionSchema";
import { buildCreateDefinitionChangeSet, buildPublicationChangeSet, emptyPublicationDraft } from "../../../../src/features/parameter-catalog-governance/publicationState";
import { compileLocalizedVendorCatalogSuccessor } from "../../../../scripts/compile-vendor-catalog-release";

const document = `# Driver \`acme,power\`

## \`import-one\` 输入电流
| 字段 | 值 |
| --- | --- |
| 类型 | integer |
| 单位 | mA |
| 最小值 | 0 |
| 示例 | 3 |
| 简述 | 输入电流限制 |

说明正文。

## \`import-two\` 名称
| 字段 | 值 |
| --- | --- |
| 类型 | string |
`;

describe("Definition import planner", () => {
  const dtsDocument = "# Driver `acme,power`\n## `matrix` Matrix\n| 字段 | 值 |\n| --- | --- |\n| 类型 | array<array<integer>> |\n| 示例 | [[1,2]] |";
  const dtsSection = (body: string) => `\n\n### DTS 示例\n${body}`;
  const dtsFence = (source: string, fence = "```") => `${fence}dts\n${source}\n${fence}`;

  it("round trips the DTS reload declaration and plans only explicit capability changes", () => {
    const legacy = firstAcmePredecessor().first;
    const definition = legacy.documents.find((item) => item.kind === "definition")!;
    const enabled = { ...legacy, documents: legacy.documents.map((item) => item === definition
      ? { ...definition, content: { ...definition.content, revision: { ...definition.content.revision, supportsDtsHotReload: true } } }
      : item) };
    const check = (snapshot: typeof legacy, expected: string, changed: string) => {
      const exported = serializeMarkdownRevision(snapshot, [definition.content.id]);
      expect(exported.skipped).toEqual([]);
      const row = `| 支持 DTS 热重载 | ${expected} |`;
      expect(exported.document.split("\n")).toContain(row);
      const plan = (markdown: string) => planMarkdownImport(markdown, "revision.md", snapshot);
      expect(plan(exported.document).noChange).toBe(true);
      expect(plan(exported.document.replace(row + "\n", "")).noChange).toBe(true);
      const revised = plan(exported.document.replace(row, `| 支持 DTS 热重载 | ${changed} |`));
      expect(revised.entries[0]).toMatchObject({ outcome: "revise", revisionClass: "semantic",
        diffs: [{ field: "支持 DTS 热重载", oldValue: expected, newValue: changed }] });
      expect(revised.changeSet).toMatchObject([{ op: "revise-definition", content: { supportsDtsHotReload: changed === "是" } }]);
    };
    check(legacy, "否", "是");
    check(enabled, "是", "否");
  });

  it.each(["", "-", "true", "启用"])("locates an invalid reload declaration %j in its source file", (value) => {
    const invalid = dtsDocument + `\n| 支持 DTS 热重载 | ${value} |\n| 支持 DTS 热重载 | 是 |`;
    const plan = planMarkdownImport(document, "valid.md", firstAcmePredecessor().first, [{ fileName: "invalid.md", document: invalid }]);
    expect(plan.changeSet).toBeNull();
    expect(plan.entries.at(-1)).toMatchObject({ fileName: "invalid.md", propertyKey: "matrix", outcome: "error", diagnostics: [
      { field: "支持 DTS 热重载", line: 7, message: expect.stringContaining("请填写") },
      { field: "支持 DTS 热重载", line: 8, message: "字段不可重复。" },
    ] });
  });

  it("limits enabled reload declarations to DTS subject kinds", () => {
    const snapshot = firstAcmePredecessor().first;
    const schema = dtsDocument.replace("# Driver `acme,power`", "# ConfigurationSchema `acme/policy`");
    const plan = (value: string) => planMarkdownImport(schema + `\n| 支持 DTS 热重载 | ${value} |`, "schema.md", snapshot);
    expect(plan("是").entries[0]).toMatchObject({ fileName: "schema.md", propertyKey: "matrix", outcome: "error", diagnostics: [
      { field: "支持 DTS 热重载", line: 7, message: expect.stringContaining("Driver 和 NodeType") },
    ] });
    expect(plan("否").entries[0]?.outcome).toBe("create");
  });

  it("keeps DTS bytes through revision export and supports omitted, cleared and replaced sections", async () => {
    const predecessor = firstAcmePredecessor();
    const source = "\tmatrix = <0x1 0x2>,\n\t\t/* Keep the groups\n```\n### Keep this comment too\n*/\n\t\t<0x3 0x4>;  ";
    const input = dtsDocument + "\n\nDescription." + dtsSection(dtsFence(`\n${source}\n\t`, "````")) + "\n### Notes\nDetails.";
    const parsed = planMarkdownImport(input.replaceAll("\n", "\r\n"), "matrix.md", predecessor.first);
    expect(parsed.changeSet).toMatchObject([{ content: {
      documentation: "Description.\n\n### Notes\nDetails.", examples: [[[1, 2]]], dtsExamples: [source],
    } }]);
    if (!parsed.changeSet) throw new Error(JSON.stringify(parsed.entries));
    const built = await buildCompleteSuccessor({ changeSet: parsed.changeSet,
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes }, frozenIdentity: frozenPageIdentity([allocationFor("matrix")]),
    });
    if (!built.ok || built.value.kind !== "successor") throw new Error(JSON.stringify(built));
    const snapshot = targetReleaseOf(built.value.artifact.bundle)!;
    const exported = serializeMarkdownRevision(snapshot, ["pdef_acme_power_matrix"]);
    expect(exported.skipped).toEqual([]);
    expect(exported.document).toContain(dtsFence(source, "````"));
    expect(planMarkdownImport(exported.document, "export.md", snapshot).entries[0]?.outcome).toBe("skip");

    const revision = `${dtsDocument.split("\n").slice(0, 4).join("\n")}\n| 操作 | 修订 |`;
    expect(planMarkdownImport(revision, "keep.md", snapshot).entries[0]?.outcome).toBe("skip");
    const wording = planMarkdownImport(`${revision}\n\nUpdated description.`, "wording.md", snapshot);
    expect(wording.changeSet?.[0]).toMatchObject({ content: { documentation: "Updated description." } });
    expect(wording.changeSet?.[0]).not.toHaveProperty("content.dtsExamples");
    const cleared = planMarkdownImport(revision + dtsSection("-"), "clear.md", snapshot);
    expect(cleared.changeSet?.[0]).toMatchObject({ content: { dtsExamples: null } });
    expect(cleared.entries[0]).toMatchObject({ outcome: "revise", revisionClass: "documentation",
      diffs: [{ field: "DTS 示例", oldValue: [source], newValue: null }],
    });
    const replaced = planMarkdownImport(revision + dtsSection(dtsFence("<0xF 0xA>")), "replace.md", snapshot);
    expect(replaced.changeSet?.[0]).toMatchObject({ content: { dtsExamples: ["<0xF 0xA>"] } });
    const narrowed = planMarkdownImport(`${revision}\n| 最多项数 | 1 |`, "narrow.md", snapshot);
    expect(narrowed.entries[0]?.diagnostics).toContainEqual(expect.objectContaining({ field: "DTS 示例", message: expect.stringContaining("类型或约束") }));
  });

  const gpioSource = "gpio_int = <&gpio28 5 0>;";
  const gpioDefinitionId = "pdef_drv_sc8562_gpio_int";
  const gpioRevision = `# Driver \`sc8562\`
## \`gpio_int\` 中断 GPIO
| 字段 | 值 |
| --- | --- |
| 操作 | 修订 |
| 类型 | array<mixed> |
| 类型说明 | GPIO 控制器引用、引脚编号和标志。 |
| 最少项数 | 3 |
| 最多项数 | 3 |`;
  const replaceSchema = "\n| 类型约束 | 替换 |";
  const gpioValueSchema = { type: "array", minItems: 3, maxItems: 3, items: { description: "GPIO 控制器引用、引脚编号和标志。" } };

  it("replaces the constrained sc8562 GPIO array only by explicit request and builds a semantic successor", async () => {
    const predecessor = compileLocalizedVendorCatalogSuccessor();
    const snapshot = targetReleaseOf(predecessor.bundle)!;
    const current = snapshot.documents.find((item) => item.kind === "definition" && item.content.id === gpioDefinitionId);
    if (current?.kind !== "definition") throw new Error("expected the seeded sc8562 GPIO definition");
    const legacySchema = current.content.revision.valueSchema;
    expect(legacySchema).toMatchObject({ type: "array", items: { type: "array", minItems: 3, maxItems: 3 } });

    const dts = dtsSection(dtsFence(gpioSource));
    const blocked = planMarkdownImport(gpioRevision + dts, "gpio.md", snapshot);
    expect(blocked.changeSet).toBeNull();
    expect(blocked.entries[0]?.diagnostics).toContainEqual(expect.objectContaining({ field: "类型", line: 6, message: expect.stringContaining("丢失现有约束") }));

    const revised = planMarkdownImport(gpioRevision + replaceSchema + dts, "gpio.md", snapshot);
    expect(revised.entries[0]).toMatchObject({ outcome: "revise", revisionClass: "semantic", diagnostics: [],
      diffs: expect.arrayContaining([{ field: "类型约束", oldValue: legacySchema, newValue: gpioValueSchema }]),
    });
    const change = revised.changeSet?.[0];
    if (change?.op !== "revise-definition") throw new Error(JSON.stringify(revised.entries));
    expect(change).toMatchObject({ class: "semantic", definitionId: gpioDefinitionId,
      content: { displayName: current.content.revision.displayName, documentation: current.content.revision.documentation,
        dtsExamples: [gpioSource] },
    });
    expect(change.content?.valueSchema).toEqual(gpioValueSchema);

    const built = await buildCompleteSuccessor({ productPath: "m2-core", changeSet: [change],
      predecessorArtifact: { digest: predecessor.compiled.aggregateDigest,
        bytes: new TextEncoder().encode(serializeContract(predecessor.bundle as unknown as ContractJsonValue)) },
      frozenIdentity: frozenPageIdentity([{ subjectId: current.content.subjectId, propertyKey: "gpio_int",
        definitionId: gpioDefinitionId, revisionId: "drev_drv_sc8562_gpio_int_4" }], "gpio_schema", "1.2.2"),
    });
    if (!built.ok || built.value.kind !== "successor") throw new Error(JSON.stringify(built));
    const successor = targetReleaseOf(built.value.artifact.bundle)!;
    expect(successor.documents.find((item) => item.content.id === gpioDefinitionId)).toMatchObject({
      content: { revision: { number: current.content.revision.number + 1, valueSchema: gpioValueSchema, dtsExamples: [gpioSource] } },
    });
    expect(planMarkdownImport(serializeMarkdownRevision(successor, [gpioDefinitionId]).document, "export.md", successor).noChange).toBe(true);
  });

  it("validates both retained JSON examples and retained DTS examples against the replacement schema", () => {
    const source = targetReleaseOf(compileLocalizedVendorCatalogSuccessor().bundle)!;
    const snapshot = { ...source, documents: source.documents.map((item) => item.kind === "definition" && item.content.id === gpioDefinitionId
      ? { ...item, content: { ...item.content, revision: { ...item.content.revision,
        examples: [[["&gpio28", 5, 0]]], dtsExamples: [gpioSource],
      } } } : item) };
    const revision = gpioRevision + replaceSchema;
    const inherited = planMarkdownImport(revision, "gpio.md", snapshot);
    expect(inherited.changeSet).toBeNull();
    expect(inherited.entries[0]).toMatchObject({ outcome: "error", diagnostics: [
      expect.objectContaining({ field: "示例", message: expect.stringContaining("更新或清空") }),
    ] });
    const updated = planMarkdownImport(revision + '\n| 示例 | ["&gpio28", 5, 0] |', "gpio.md", snapshot);
    expect(updated.changeSet?.[0]).toMatchObject({ content: { examples: [["&gpio28", 5, 0]], valueSchema: gpioValueSchema } });
    expect(updated.changeSet?.[0]).not.toHaveProperty("content.dtsExamples");

    for (const cells of ["<&gpio28 5>", "<&gpio28 5 0 1>"]) {
      const wrongCount = planMarkdownImport(revision + "\n| 示例 | - |" + dtsSection(dtsFence(cells)), "gpio.md", snapshot);
      expect(wrongCount.changeSet).toBeNull();
      expect(wrongCount.entries[0]?.diagnostics).toContainEqual(expect.objectContaining({ field: "DTS 示例", message: expect.stringContaining("类型或约束") }));
    }
  });

  it.each([
    ["| 类型约束 | 替换 |\n| 类型 | integer |", "仅可用于修订"],
    ["| 操作 | 新建 |\n| 类型约束 | 替换 |\n| 类型 | integer |", "仅可用于修订"],
    ["| 操作 | 修订 |\n| 类型约束 | 合并 |\n| 类型 | integer |", "只能填写替换"],
    ["| 操作 | 修订 |\n| 类型约束 | 替换 |", "必须填写类型"],
    ["| 操作 | 修订 |\n| 类型约束 | 替换 |\n| 类型 |   |", "必须填写类型"],
  ])("reports invalid schema replacement at the mode row even with no current definition %#", (fields, message) => {
    const input = `# Driver \`acme,power\`\n## \`missing\` 名称\n| 字段 | 值 |\n| --- | --- |\n${fields}`;
    const line = input.split("\n").findIndex((item) => item.includes("类型约束")) + 1;
    const result = planMarkdownImport(input, "schema.md", firstAcmePredecessor().first);
    expect(result.changeSet).toBeNull();
    expect(result.entries[0]).toMatchObject({ outcome: "error", diagnostics: expect.arrayContaining([
      expect.objectContaining({ field: "类型约束", line, message: expect.stringContaining(message) }),
    ]) });
  });

  it.each([
    ["```json\n[1, 2]\n```", 9, "语言须为 dts"],
    ["Some prose", 9, "只能填写"],
    ["```dts\n<matrix", 9, "未闭合"],
    [Array.from({ length: 9 }, () => dtsFence("<1>")).join("\n"), 33, "最多填写 8 个"],
    [dtsFence("<1"), 10, "格式无效"],
    [dtsFence("other = <1>;"), 10, "属性名"],
    [dtsFence('"wrong shape"'), 10, "类型或约束"],
    [dtsFence("<1>\u0007"), 10, "控制字符"],
  ])("locates invalid DTS sections at their source line %#", (body, line, message) => {
    const result = planMarkdownImport(dtsDocument + dtsSection(body), "invalid.md", firstAcmePredecessor().first);
    expect(result.changeSet).toBeNull();
    expect(result.entries[0]?.diagnostics).toContainEqual(expect.objectContaining({ line, field: "DTS 示例", message: expect.stringContaining(message) }));
  });

  it("rejects a DTS section for a configuration-schema definition", () => {
    const input = dtsDocument.replace("Driver `acme,power`", "ConfigurationSchema `acme/power`");
    const result = planMarkdownImport(input + dtsSection(dtsFence("<1>")), "config.md", firstAcmePredecessor().first);
    expect(result.changeSet).toBeNull();
    expect(result.entries[0]?.diagnostics).toContainEqual(expect.objectContaining({ line: 8, field: "DTS 示例", message: expect.stringContaining("仅适用于驱动和节点类型") }));
  });

  it("requires explicit confirmation for the Huawei short name in the selected organization", () => {
    const snapshot = targetReleaseOf(compileLocalizedVendorCatalogSuccessor().bundle)!;
    const shortName = "# Driver `direct_charger`\n## `support_series_bat_mode` 串联电池模式\n| 字段 | 值 |\n| --- | --- |\n| 类型 | boolean |";
    const subjectId = "csub_drv_huawei_direct_charger";
    const rules = new Map([["direct_charger", [subjectId]]]);
    const unconfirmed = planMarkdownImport(shortName, "charger.md", snapshot, [], { rules });
    expect(unconfirmed.changeSet).toBeNull();
    expect(unconfirmed.entries[0]?.matchCandidates).toMatchObject([{ subjectId, source: "organization-compatible" }]);
    const confirmed = planMarkdownImport(shortName, "charger.md", snapshot, [], {
      rules, selections: [{ selector: "direct_charger", subjectId }],
    });
    expect(confirmed.changeSet).toMatchObject([{ op: "create-definition", subjectId, propertyKey: "support_series_bat_mode" }]);
    expect(confirmed.entries[0]?.match).toMatchObject({ subjectId, source: "organization-compatible" });
    const foreign = planMarkdownImport(shortName, "charger.md", snapshot);
    expect(foreign.entries[0]?.diagnostics[0]?.message).toContain("nature 和 cardinality");
    const ambiguous = planMarkdownImport(shortName, "charger.md", snapshot, [], {
      rules: new Map([["direct_charger", [subjectId, "csub_drv_huawei_charging_core"]]]),
    });
    expect(ambiguous.changeSet).toBeNull();
    expect(ambiguous.entries[0]?.matchCandidates?.map(candidate => candidate.subjectId).sort()).toEqual(["csub_drv_huawei_charging_core", subjectId]);
  });

  it("does not invent format errors for valid revision clears when the target is missing", () => {
    const input = "# Driver `acme,power`\n## `missing` 缺失\n| 字段 | 值 |\n| --- | --- |\n| 操作 | 修订 |\n| 最小值 | - |\n| 最多项数 | - |\n| 示例 | - |";
    for (const document of [input, input + "\n| 类型 | integer |"]) {
      const plan = planMarkdownImport(document, "missing.md", firstAcmePredecessor().first);
      expect(plan.entries[0]!.diagnostics.map(item => item.field)).toEqual(["操作"]);
    }
  });
  it("reports independent errors and existing-key conflicts from all files in one plan", () => {
    const prefix = "# Driver `acme,power`\n";
    const table = "\n| 字段 | 值 |\n| --- | --- |\n";
    const plan = planMarkdownImport(prefix + "## `missing` 缺失修订" + table
      + "| 操作 | 修订 |\n| 类型 | enum |\n| 未知 | x |", "missing.md", firstAcmePredecessor().first, [
      { fileName: "bounds.md", document: prefix + "## `bounds` 边界" + table
        + "| 类型 | integer |\n| 最小值 | 1.5 |\n| 最大值 | 2.5 |" },
      { fileName: "conflict.md", document: prefix + "## `iin_max` 已有定义" + table + "| 类型 | enum |" },
    ]);
    expect(plan.changeSet).toBeNull();
    expect(plan.entries).toHaveLength(3);
    expect(plan.entries[0]!.diagnostics.map(item => item.field)).toEqual(expect.arrayContaining(["操作", "类型", "未知"]));
    expect(plan.entries[1]!.diagnostics.map(item => item.field)).toEqual(expect.arrayContaining(["最小值", "最大值"]));
    expect(plan.entries[2]!.diagnostics.map(item => item.field)).toEqual(expect.arrayContaining(["类型", "属性键"]));
    expect(plan.entries.map(item => item.fileName)).toEqual(["missing.md", "bounds.md", "conflict.md"]);
  });

  it("plans and compiles 1024 definitions as one successor", async () => {
    const predecessor = firstAcmePredecessor();
    const keys = Array.from({ length: 1024 }, (_, index) => `bulk_${index}`);
    const markdown = "# Driver `acme,power`\n" + keys.map(key => `## \`${key}\` 名称\n| 字段 | 值 |\n| --- | --- |\n| 类型 | integer |`).join("\n");
    const plan = planMarkdownImport(markdown, "1024.md", predecessor.first);
    expect(plan.entries).toHaveLength(1024);
    expect(plan.changeSet).toHaveLength(1024);
    if (!plan.changeSet) throw new Error("missing batch");
    const built = await buildCompleteSuccessor({ predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      frozenIdentity: frozenPageIdentity(keys.map(allocationFor)), changeSet: plan.changeSet });
    expect(built.ok).toBe(true);
  });
  it("plans files atomically, retaining local lines and detecting cross-file duplicates", () => {
    const snapshot = firstAcmePredecessor().first;
    const next = document.replaceAll("import-one", "other-one").replaceAll("import-two", "other-two");
    const plan = planMarkdownImport(document, "first.md", snapshot, [{ document: next, fileName: "second.md" }]);
    expect(plan.changeSet).toHaveLength(4);
    expect(plan.entries.map(entry => entry.fileName)).toEqual(["first.md", "first.md", "second.md", "second.md"]);
    expect(plan.source.files).toHaveLength(2);
    expect(planMarkdownImport(document, "first.md", snapshot, [{ document, fileName: "duplicate.md" }]).changeSet).toBeNull();
    const invalid = planMarkdownImport(document, "first.md", snapshot, [{ document: "unexpected\n" + next, fileName: "bad.md" }]);
    expect(invalid.changeSet).toBeNull();
    expect(invalid.entries.find(entry => entry.outcome === "error")).toMatchObject({ fileName: "bad.md", diagnostics: [{ line: 1 }] });
    expect(planMarkdownImport(document, "first.md", snapshot, [{ document: "", fileName: "empty.md" }]).changeSet).toBeNull();
  });

  it("keeps file parsing isolated and enforces the combined definition budget", () => {
    const snapshot = firstAcmePredecessor().first;
    const next = document.replaceAll("import-one", "other-one").replaceAll("import-two", "other-two");
    const isolated = planMarkdownImport(document + "\n```\nunfinished", "fence.md", snapshot, [{ document: next, fileName: "next.md" }]);
    expect(isolated.entries).toHaveLength(4);
    const oversized = planMarkdownImport(document, "first.md", snapshot, Array.from({ length: 512 }, (_, i) => ({ document, fileName: `${i}.md` })));
    expect(oversized.changeSet).toBeNull();
    expect(oversized.entries[0]?.diagnostics[0]?.message).toContain("1026");
  });
  it("keeps long vendor keys exact through preview and successor compilation", async () => {
    const keys = [
      "clear_water_intrused_flag_after_read",
      "support_sink_hiz_switch_from_rsc",
      "adapter_protocol_ic_sysfs_support",
      "V" + "a".repeat(63),
    ];
    const predecessor = firstAcmePredecessor();
    const markdown = "# Driver `acme,power`\n" + keys.map((key) =>
      `## \`${key}\` 参数\n| 字段 | 值 |\n| --- | --- |\n| 类型 | integer |\n`
    ).join("\n");
    const plan = planMarkdownImport(markdown, "long-keys.md", predecessor.first);
    expect(plan.entries.map((entry) => [entry.propertyKey, entry.outcome])).toEqual(
      keys.map((key) => [key, "create"]),
    );
    expect(plan.changeSet).toHaveLength(keys.length);
    if (!plan.changeSet) throw new Error("expected long-key changes");
    const successor = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      frozenIdentity: frozenPageIdentity(keys.map(allocationFor)),
      changeSet: plan.changeSet,
    });
    expect(successor.ok && successor.value.kind === "successor").toBe(true);
    if (!successor.ok || successor.value.kind !== "successor") throw new Error("expected successor");
    const parsed = parseBundleBytes(successor.value.artifact.artifactBytes);
    if (!parsed.ok) throw new Error(parsed.detail);
    const definitions = targetReleaseOf(parsed.bundle)?.documents.filter((item) => item.kind === "definition") ?? [];
    expect(definitions.map((item) => item.content.propertyKey)).toEqual(expect.arrayContaining(keys));
  });

  it("reports an error for a 65-character property key in the import preview", () => {
    const markdown = document.replace("import-one", "a".repeat(65));
    const plan = planMarkdownImport(markdown, "too-long.md", firstAcmePredecessor().first);
    expect(plan.entries[0]).toMatchObject({ outcome: "error", diagnostics: [
      expect.objectContaining({ field: "属性键", message: "属性键不能超过 64 个字符。" }),
    ] });
    expect(plan.changeSet).toBeNull();
  });

  it("accepts a parent driver directive for node-type sections", () => {
    const input = document.replace("# Driver `acme,power`", "# NodeType `battery1`\nparent: acme,power");
    const plan = planMarkdownImport(input, "owned.md", firstAcmePredecessor().first);
    expect(plan.changeSet).toMatchObject([{ op: "create-subject-with-definitions", kind: "node-type", ownerSubjectId: "csub_acme_power" }]);
    expect(planMarkdownImport(input.replace("acme,power", "unknown,driver"), "owned.md", firstAcmePredecessor().first).changeSet).toBeNull();
  });
  it("reports only the missing target when a revision omits its type", () => {
    const input = "# Driver `acme,power`\n\n## `no_such_key` 不存在\n| 字段 | 值 |\n| --- | --- |\n| 操作 | 修订 |\n| 单位 | V |";
    const plan = planMarkdownImport(input, "revision.md", firstAcmePredecessor().first);
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]).toMatchObject({ outcome: "error" });
    expect(plan.entries[0]?.diagnostics).toEqual([{
      subjectHeading: "# Driver `acme,power`", definitionHeading: "## `no_such_key` 不存在",
      field: "操作", message: "修订的定义不存在。", line: 3,
    }]);
    expect(plan.changeSet).toBeNull();
  });
  it("retains subject diagnostics when a revision target is missing", () => {
    const input = "# Driver `acme,power`\nnature: logical-service · cardinality: multiple\n## `no_such_key` 不存在\n| 字段 | 值 |\n| --- | --- |\n| 操作 | 修订 |\n| 单位 | V |";
    const plan = planMarkdownImport(input, "revision.md", firstAcmePredecessor().first);
    expect(plan.entries[0]).toMatchObject({ outcome: "error" });
    expect(plan.entries[0]?.diagnostics).toEqual([
      expect.objectContaining({ field: "主体", line: 2, message: "主体性质或基数与目录不一致。" }),
      expect.objectContaining({ field: "操作", line: 3, message: "修订的定义不存在。" }),
    ]);
  });
  it("retains definition syntax diagnostics when a revision target is missing", () => {
    const input = "# Driver `acme,power`\n## `no_such_key` 不存在\n| 字段 | 值 |\n| --- | --- |\n| 操作 | 修订 |\n| 错误的表格行 |\n| 单位 | V |";
    const plan = planMarkdownImport(input, "revision.md", firstAcmePredecessor().first);
    expect(plan.entries[0]).toMatchObject({ outcome: "error" });
    expect(plan.entries[0]?.diagnostics).toEqual([
      expect.objectContaining({ field: "操作", line: 2, message: "修订的定义不存在。" }),
      expect.objectContaining({ field: "字段表", line: 6, message: "字段表格式无效。" }),
    ]);
  });
  it.each([ ["retired", "定义已退役，请先在目录列表中恢复。"], ["deprecated", "仅可修订现行定义。"] ] as const)("rejects revision of a %s definition", (lifecycle, message) => {
    const snapshot = firstAcmePredecessor().first;
    const input = { ...snapshot, documents: snapshot.documents.map((item) => item.kind === "definition"
      ? { ...item, content: { ...item.content, revision: { ...item.content.revision, lifecycle } } } : item) };
    const plan = planMarkdownImport("# Driver `acme,power`\n## `iin_max` Input current limit\n| 字段 | 值 |\n| --- | --- |\n| 操作 | 修订 |\n| 说明 | 新说明 |", "revision.md", input);
    expect(plan.entries[0]).toMatchObject({ outcome: "conflict", diagnostics: expect.arrayContaining([expect.objectContaining({ message })]) });
    expect(plan.entries[0]?.diagnostics.some((issue) => issue.message.includes("如要修订"))).toBe(false);
  });
  it("round trips exported revision documents without changes", () => {
    const snapshot = firstAcmePredecessor().first;
    const original = snapshot.documents.find((item) => item.kind === "definition");
    if (!original || original.kind !== "definition") throw new Error("fixture missing");
    const numeric = { ...original, content: { ...original.content, revision: { ...original.content.revision,
      valueSchema: { type: "array", minItems: 1, maxItems: 3, items: { type: "array", minItems: 1, maxItems: 2, items: { type: "integer", minimum: 0, maximum: 10 } } },
      examples: [[[1, 2]]], description: "输入 \\ 路径 | 输出", documentation: "第一段。\n\n第二段。" } } };
    const mixed = { ...original, content: { ...original.content, id: "pdef_mixed", propertyKey: "mixed",
      revision: { ...original.content.revision, displayName: "混合", valueSchema: { type: "array", items: { description: "整数或字符串" } }, examples: [[1, "a"]] } } };
    const input = { ...snapshot, documents: [...snapshot.documents.filter((item) => item !== original), numeric, mixed] };
    const { document: markdown } = serializeMarkdownRevision(input, [numeric.content.id, mixed.content.id]);
    expect(markdown).toContain("> # WiseEff 定义导入填写说明");
    expect(markdown).toContain("删除字段行表示保留旧值");
    expect(markdown).toContain(`导出时的目录版本：\`${input.manifest.release.id}\``);
    expect(markdown).toContain("# Driver `acme,power`");
    expect(markdown).toContain("| 操作 | 修订 |");
    expect(markdown).toContain("输入 \\\\ 路径 \\| 输出");
    const plan = planMarkdownImport(markdown, "revision.md", input);
    expect(plan.entries.map((entry) => entry.outcome)).toEqual(["skip", "skip"]);
    expect(plan.entries.every((entry) => entry.diagnostics.some((issue) => issue.message === "无变化。"))).toBe(true);
    expect(plan.changeSet).toBeNull();
    expect(plan.noChange).toBe(true);
  });
  it("round trips literal dashes and distinguishes them from clearing fields", () => {
    const snapshot = firstAcmePredecessor().first;
    const input = { ...snapshot, documents: snapshot.documents.map((item) => item.kind === "definition"
      ? { ...item, content: { ...item.content, revision: { ...item.content.revision, unit: "-", description: "-", documentation: "-",
        valueSchema: { type: "string" }, examples: ["-"] } } } : item) };
    const { document: markdown } = serializeMarkdownRevision(input, ["pdef_acme_power_iin_max"]);
    expect(markdown).toContain("| 单位 | \\- |");
    expect(markdown).toContain("| 简述 | \\- |");
    expect(markdown).toContain("| 示例 | \\- |");
    expect(markdown).toContain("| 说明 | \\- |");
    expect(planMarkdownImport(markdown, "revision.md", input)).toMatchObject({ noChange: true, changeSet: null,
      entries: [{ outcome: "skip" }] });
    const cleared = planMarkdownImport(markdown.replace("| 单位 | \\- |", "| 单位 | - |"), "revision.md", input);
    expect(cleared.changeSet).toMatchObject([{ op: "revise-definition", content: { unit: null } }]);
    const clearedDocumentation = planMarkdownImport(markdown.replace("| 说明 | \\- |", "| 说明 | - |"), "revision.md", input);
    expect(clearedDocumentation.changeSet).toMatchObject([{ op: "revise-definition", content: { documentation: "" } }]);
    const literal = planMarkdownImport("# Driver `acme,power`\n## `iin_max` Input current limit\n| 字段 | 值 |\n| --- | --- |\n| 操作 | 修订 |\n| 单位 | \\- |", "revision.md", snapshot);
    expect(literal.changeSet).toMatchObject([{ op: "revise-definition", content: { unit: "-" } }]);
  });
  it("plans deterministic partial revisions with the builder's content class", () => {
    const snapshot = firstAcmePredecessor().first;
    const revision = "# Driver `acme,power`\n## `iin_max` Input current limit\n| 字段 | 值 |\n| --- | --- |\n| 操作 | 修订 |\n| 最大值 | 3000 |";
    const plan = planMarkdownImport(revision, "d.md", snapshot);
    expect(plan.entries[0]).toMatchObject({ outcome: "revise", revisionClass: "semantic",
      diffs: [expect.objectContaining({ field: "最大值", oldValue: null, newValue: 3000 })] });
    expect(plan.changeSet).toEqual(planMarkdownImport(revision, "d.md", snapshot).changeSet);
    expect(plan.changeSet).toMatchObject([{ op: "revise-definition", class: "semantic", content: {
      unit: "mA", documentation: "Maximum accepted input current.", valueSchema: { type: "integer", minimum: 0, maximum: 3000 },
    } }]);
    const documentation = revision.replace("| 最大值 | 3000 |", "| 简述 | 新说明 |");
    expect(planMarkdownImport(documentation, "d.md", snapshot).entries[0]).toMatchObject({ outcome: "revise", revisionClass: "documentation" });
  });
  it("keeps each entry's resolved definition, operation and tightening facts", () => {
    const base = firstAcmePredecessor().first;
    const original = base.documents.find((item) => item.kind === "definition");
    if (!original || original.kind !== "definition") throw new Error("fixture missing");
    const snapshot = { ...base, documents: [...base.documents, { ...original, content: { ...original.content, id: "pdef_other", propertyKey: "other" } }] };
    const input = "# Driver `acme,power`\n## `iin_max` Input current limit\n| 字段 | 值 |\n| --- | --- |\n| 操作 | 修订 |\n| 最小值 | 1 |\n## `other` Input current limit\n| 字段 | 值 |\n| --- | --- |\n| 操作 | 修订 |\n| 单位 | A |";
    const plan = planMarkdownImport(input, "batch.md", snapshot);
    expect(plan.entries).toMatchObject([
      { definitionId: "pdef_acme_power_iin_max", operationIndex: 0, tightensExistingContract: true },
      { definitionId: "pdef_other", operationIndex: 1, tightensExistingContract: false },
    ]);
  });
  it("builds identical artifact bytes and candidate content with or without placement hints", async () => {
    const predecessor = firstAcmePredecessor();
    const plain = planMarkdownImport(document, "d.md", predecessor.first);
    const hinted = planMarkdownImport(document.replace("# Driver `acme,power`", "# Driver `acme,power`\n业务分类：电源 · 展示别名：设备"), "d.md", predecessor.first);
    expect(plain.changeSet).not.toBeNull();
    expect(hinted.changeSet).toEqual(plain.changeSet);
    if (!plain.changeSet || !hinted.changeSet) throw new Error("expected changes");
    const input = { predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      frozenIdentity: frozenPageIdentity([allocationFor("import-one"), allocationFor("import-two")]) };
    const original = await buildCompleteSuccessor({ ...input, changeSet: plain.changeSet });
    const withHints = await buildCompleteSuccessor({ ...input, changeSet: hinted.changeSet });
    expect(original.ok && original.value.kind === "successor").toBe(true);
    expect(withHints.ok && withHints.value.kind === "successor").toBe(true);
    if (!original.ok || original.value.kind !== "successor" || !withHints.ok || withHints.value.kind !== "successor") throw new Error("expected successor");
    expect(withHints.value.artifact.artifactBytes).toEqual(original.value.artifact.artifactBytes);
    expect(withHints.value.candidate).toEqual(original.value.candidate);
  });

  it("keeps optional placement hints outside the change set for every subject kind", () => {
    const snapshot = firstAcmePredecessor().first;
    for (const kind of ["Driver", "NodeType", "ConfigurationSchema"]) {
      const base = document.replace("Driver `acme,power`", `${kind} \`acme,new\``)
        .replace("\n\n##", kind === "Driver" ? "\nnature: physical-device · cardinality: multiple\n\n##" : "\n\n##");
      const hinted = base.replace("\n\n##", `${kind === "Driver" ? " · " : "\n"}业务分类：电源 / 充电管理 · 展示别名：充电芯片\n\n##`);
      const plain = planMarkdownImport(base, "d.md", snapshot);
      const plan = planMarkdownImport(hinted, "d.md", snapshot);
      expect(plan.changeSet).toEqual(plain.changeSet);
      expect(plan.placementHints).toEqual([expect.objectContaining({ selector: "acme,new", categoryPath: "电源 / 充电管理", displayAlias: "充电芯片" })]);
      const invalid = planMarkdownImport(hinted.replace("电源 / 充电管理", "电源 / "), "d.md", snapshot);
      expect(invalid.entries[0]).toMatchObject({ outcome: "error", diagnostics: expect.arrayContaining([expect.objectContaining({ line: 2 })]) });
    }
  });
  it("warns about the legacy moduleName directive and maps it only for a root subject", () => {
    const snapshot = firstAcmePredecessor().first;
    const root = document.replace("# Driver `acme,power`", "# Driver `acme,power`\nmoduleName: 旧名称");
    const plan = planMarkdownImport(root, "d.md", snapshot);
    expect(plan.changeSet).toEqual(planMarkdownImport(document, "d.md", snapshot).changeSet);
    expect(plan.placementHints).toEqual([expect.objectContaining({ displayAlias: "旧名称",
      warnings: [expect.objectContaining({ message: expect.stringContaining("已弃用"), line: 2 })] })]);
    const child = document.replace("# Driver `acme,power`", "# NodeType `battery`\nparent: acme,power · 模块名称：旧名称");
    const childPlan = planMarkdownImport(child, "d.md", snapshot);
    expect(childPlan.placementHints[0]).not.toHaveProperty("displayAlias");
    expect(childPlan.placementHints[0]?.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ message: expect.stringContaining("已弃用"), line: 2 })]));
  });
  it("preserves the deprecation warning line when a later metadata line contains categoryPath", () => {
    const source = document.replace("# Driver `acme,power`", "# Driver `acme,power`\nmoduleName: 旧名称\ncategoryPath: 电源 / 充电管理");
    const hint = planMarkdownImport(source, "d.md", firstAcmePredecessor().first).placementHints[0];
    expect(hint).toMatchObject({ categoryPath: "电源 / 充电管理", line: 3,
      warnings: [{ message: expect.stringContaining("已弃用"), line: 2 }] });
  });
  it("creates subjects with their definitions and checks driver facts", () => {
    const snapshot = firstAcmePredecessor().first;
    const fresh = document.replace("acme,power", "acme,new").replace("\n\n##", "\nnature: physical-device · cardinality: multiple\n\n##");
    const plan = planMarkdownImport(fresh, "new.md", snapshot);
    expect(plan.changeSet).toEqual([expect.objectContaining({ op: "create-subject-with-definitions",
      kind: "driver", canonicalKey: "driver:acme,new", selector: { kind: "driver-compatible", value: "acme,new" },
      nature: "physical-device", cardinality: "multiple", definitions: expect.arrayContaining([
        expect.objectContaining({ propertyKey: "import-one" }), expect.objectContaining({ propertyKey: "import-two" }),
      ]) })]);
    expect(planMarkdownImport(document.replace("acme,power", "acme,new"), "new.md", snapshot).changeSet).toBeNull();
    expect(planMarkdownImport(document.replace("# Driver `acme,power`", "# Driver `acme,power`\nnature: physical-device · cardinality: multiple"), "d.md", snapshot).changeSet).not.toBeNull();
    expect(planMarkdownImport(document.replace("# Driver `acme,power`", "# Driver `acme,power`\nnature: physical-device · cardinality: singleton-per-project"), "d.md", snapshot).changeSet).toBeNull();
    expect(planMarkdownImport(document.replace("# Driver `acme,power`", "# Driver `acme,power`\nnature: logical-service · cardinality: multiple"), "d.md", snapshot).changeSet).toBeNull();
    for (const kind of ["NodeType", "ConfigurationSchema"]) {
      expect(planMarkdownImport(document.replace("Driver `acme,power`", `${kind} \`new-subject\``), "d.md", snapshot).changeSet?.[0]).toMatchObject({ op: "create-subject-with-definitions", definitions: expect.any(Array) });
    }
  });

  it("combines repeated new-subject sections and rejects inconsistent facts or duplicate keys", () => {
    const snapshot = firstAcmePredecessor().first;
    const section = (key: string, nature = "physical-device") => `# Driver \`acme,new\`\nnature: ${nature} · cardinality: multiple\n## \`${key}\` 参数\n| 字段 | 值 |\n| --- | --- |\n| 类型 | string |\n`;
    expect(planMarkdownImport(section("a") + section("b"), "d.md", snapshot).changeSet).toMatchObject([
      { op: "create-subject-with-definitions", definitions: [{ propertyKey: "a" }, { propertyKey: "b" }] },
    ]);
    expect(planMarkdownImport(section("a") + section("b", "logical-service"), "d.md", snapshot).changeSet).toBeNull();
    expect(planMarkdownImport(section("a") + section("a").replace("`acme,new`", "`acme,new`  "), "d.md", snapshot).changeSet).toBeNull();
    expect(planMarkdownImport(section("a").replace("Driver `acme,new`", "NodeType `acme,power`"), "d.md", snapshot).changeSet).toBeNull();
  });
  it("skips identical heads and only creates new entries in a repeated document", () => {
    const existing = "# Driver `acme,power`\n## `iin_max` Input current limit\n| 字段 | 值 |\n| --- | --- |\n| 类型 | integer |\n| 单位 | mA |\n| 最小值 | 0 |\n\nMaximum accepted input current.";
    const snapshot = firstAcmePredecessor().first;
    const allSkip = planMarkdownImport(existing, "d.md", snapshot);
    expect(allSkip.entries.map((entry) => entry.outcome)).toEqual(["skip"]);
    expect(allSkip.changeSet).toBeNull();
    expect(allSkip.noChange).toBe(true);
    const mixed = planMarkdownImport(`${existing}\n${document.slice(document.indexOf("## `import-two`"))}`, "d.md", snapshot);
    expect(mixed.entries.map((entry) => entry.outcome)).toEqual(["skip", "create"]);
    expect(mixed.changeSet).toHaveLength(1);
    expect(mixed.changeSet?.[0]).toMatchObject({ propertyKey: "import-two" });
  });

  it("reports changed and retired heads as conflicts alongside located errors", () => {
    const snapshot = structuredClone(firstAcmePredecessor().first);
    const existing = snapshot.documents.find((item) => item.kind === "definition" && item.content.propertyKey === "iin_max");
    if (!existing || existing.kind !== "definition") throw new Error("fixture missing");
    const changed = "# Driver `acme,power`\n## `iin_max` Changed\n| 字段 | 值 |\n| --- | --- |\n| 类型 | integer |\n";
    const input = `${changed}\n## \`invalid\` 参数\n| 字段 | 值 |\n| --- | --- |\n| 类型 | unknown |\n| 默认值 | 1 |\n${changed.slice(changed.indexOf("##"))}`;
    const plan = planMarkdownImport(input, "d.md", snapshot);
    expect(plan.entries.map((entry) => entry.outcome)).toEqual(["conflict", "error", "error"]);
    expect(plan.entries[0]?.diagnostics[0]).toMatchObject({ subjectHeading: "# Driver `acme,power`", definitionHeading: "## `iin_max` Changed", field: "属性键", line: 2 });
    expect(plan.entries[1]?.diagnostics.map((item) => item.field)).toEqual(expect.arrayContaining(["类型", "默认值"]));
    expect(plan.entries[2]?.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ field: "属性键", message: expect.stringContaining("重复") })]));
    expect(plan.entries[2]?.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ message: expect.stringContaining("不同内容") })]));
    expect(plan.changeSet).toBeNull();
    expect(plan.noChange).toBe(false);
    const retiredSnapshot = { ...snapshot, documents: snapshot.documents.map((item) => item === existing
      ? { ...existing, content: { ...existing.content, revision: { ...existing.content.revision, lifecycle: "retired" as const } } } : item) };
    const retired = planMarkdownImport(changed, "d.md", retiredSnapshot);
    expect(retired.entries[0]).toMatchObject({ outcome: "conflict", diagnostics: [expect.objectContaining({ message: expect.stringContaining("恢复") })] });
    const invalidRetired = planMarkdownImport(changed.replace("integer", "unknown"), "d.md", retiredSnapshot);
    expect(invalidRetired.entries[0]).toMatchObject({ outcome: "conflict", diagnostics: expect.arrayContaining([
      expect.objectContaining({ field: "类型" }), expect.objectContaining({ message: expect.stringContaining("恢复") }),
    ]) });
  });

  it.each([
    { description: "other" }, { unit: "V" }, { examples: [3] },
    { valueSchema: { type: "integer", minimum: 1 } }, { documentation: "Other" }, { displayName: "Other" },
    { lifecycle: "deprecated" as const },
  ])("treats every changed head content or non-active lifecycle as conflict: %j", (changed) => {
    const snapshot = firstAcmePredecessor().first;
    const modified = { ...snapshot, documents: snapshot.documents.map((item) => item.kind === "definition" && item.content.propertyKey === "iin_max"
      ? { ...item, content: { ...item.content, revision: { ...item.content.revision, ...changed } } } : item) };
    const input = "# Driver `acme,power`\n## `iin_max` Input current limit\n| 字段 | 值 |\n| --- | --- |\n| 类型 | integer |\n| 单位 | mA |\n| 最小值 | 0 |\n\nMaximum accepted input current.";
    expect(planMarkdownImport(input, "d.md", modified).entries[0]?.outcome).toBe("conflict");
  });

  it.each([
    ["array<mixed>", "| 类型说明 | 引用、编号、标志 |", { description: "引用、编号、标志" }],
    ["array<string>", "", { type: "string" }],
    ["array<array<integer>>", "| 最小值 | -40 |", { type: "array", items: { type: "integer", minimum: -40 } }],
  ] as const)("uses the same %s constraints for creation, revision and Markdown", (shape, fields, items) => {
    const source = ["# Driver `acme,power`", "## `table-value` 参数表", "| 字段 | 值 |", "| --- | --- |",
      "| 类型 | " + shape + " |", "| 最少项数 | 3 |", "| 最多项数 | 3 |", "| 简述 | 参数简述 |", fields].join("\n");
    const schema = { type: "array" as const, minItems: 3, maxItems: 3, items };
    const draft = { ...emptyPublicationDraft(), schema: definitionSchemaDraftOf(schema), description: "参数简述" };
    const expected = { content: { valueSchema: schema, description: draft.description } };
    const imported = planMarkdownImport(source, "definitions.md", firstAcmePredecessor().first);
    expect(imported.changeSet?.[0]).toMatchObject(expected);
    expect(buildCreateDefinitionChangeSet(draft)[0]).toMatchObject(expected);
    expect(buildPublicationChangeSet({ ...draft, mode: "revise-definition" })[0]).toMatchObject(expected);
  });

  it("plans a deterministic batch against the snapshot", () => {
    const snapshot = firstAcmePredecessor().first;
    const plan = planMarkdownImport(document, "definitions.md", snapshot);
    expect(plan).toEqual(planMarkdownImport(document, "definitions.md", snapshot));
    expect(plan.source.sha256).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(plan.entries.map((entry) => entry.outcome)).toEqual(["create", "create"]);
    expect(plan.entries[0]).toMatchObject({ selector: "acme,power", propertyKey: "import-one", displayName: "输入电流" });
    expect(plan.changeSet).toEqual([
      { op: "create-definition", subjectId: "csub_acme_power", propertyKey: "import-one", content: {
        displayName: "输入电流", documentation: "说明正文。", description: "输入电流限制", unit: "mA",
        valueSchema: { type: "integer", minimum: 0 }, examples: [3],
      } },
      { op: "create-definition", subjectId: "csub_acme_power", propertyKey: "import-two", content: {
        displayName: "名称", documentation: "", valueSchema: { type: "string" },
      } },
    ]);
  });

  it("orders diagnostics by line without repeating a generic error for a specific field error", () => {
    const input = "# Driver `missing,device`\n## `bad` 名称\n| 字段 | 值 |\n| --- | --- |\n"
      + "| 类型 | enum |\n| 未知 | 值 |\n| 单位 | mA |\n| 单位 | V |";
    const diagnostics = planMarkdownImport(input, "bad.md", firstAcmePredecessor().first).entries[0]!.diagnostics;
    expect(diagnostics.map((item) => item.line)).toEqual([1, 5, 6, 8]);
    expect(diagnostics.filter((item) => item.field === "类型")).toEqual([
      expect.objectContaining({ field: "类型", line: 5 }),
    ]);
  });

  it("reports located format, unsupported field and type errors together", () => {
    const plan = planMarkdownImport(document.replace("| 类型 | integer |", "| 类型 | array<invalid> |\n| 默认值 | 1 |").replace("| 类型 | string |", "| 类型 string |"), "bad.md", firstAcmePredecessor().first);
    expect(plan.changeSet).toBeNull();
    expect(plan.entries).toHaveLength(2);
    expect(plan.entries.every((entry) => entry.outcome === "error")).toBe(true);
    expect(plan.entries[0]?.diagnostics.map((item) => item.field)).toEqual(expect.arrayContaining(["类型", "默认值"]));
    expect(plan.entries[0]?.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "类型", line: 6 }),
      expect.objectContaining({ field: "默认值", line: 7 }),
    ]));
    expect(plan.entries[1]?.diagnostics.some((item) => item.subjectHeading && item.definitionHeading)).toBe(true);
  });

  it("locates subject, heading, duplicate and content diagnostics at their source lines", () => {
    const input = "# Driver `missing,device`\n## `bad` 名称\n| 字段 | 值 |\n| --- | --- |\n| 类型 | integer |\n| 最小值 | nope |\n| 单位 | mA |\n| 单位 | V |";
    const plan = planMarkdownImport(input, "bad.md", firstAcmePredecessor().first);
    expect(plan.entries[0]?.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "主体", line: 1 }),
      expect.objectContaining({ field: "最小值", line: 6 }),
      expect.objectContaining({ field: "单位", line: 8 }),
    ]));
  });

  it("locates a later example that violates its numeric bound", () => {
    const input = "# Driver `acme,power`\n## `example` 名称\n| 字段 | 值 |\n| --- | --- |\n"
      + "| 类型 | integer |\n| 最小值 | 0 |\n| 示例 | 1 |\n| 示例 | -2 |";
    const plan = planMarkdownImport(input, "bad.md", firstAcmePredecessor().first);
    expect(plan.entries[0]?.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "示例", line: 8 }),
    ]));
  });

  it("rejects duplicate keys, subject mismatch, extra text and batches over the budget", () => {
    const snapshot = firstAcmePredecessor().first;
    expect(planMarkdownImport(document + document.slice(document.indexOf("##")), "d.md", snapshot).changeSet).toBeNull();
    expect(planMarkdownImport(document.replace("# Driver `acme,power`", "# Driver `acme,power`\nnature: logical-service · cardinality: multiple"), "d.md", snapshot).changeSet).toBeNull();
    expect(planMarkdownImport(`意外内容\n${document}`, "d.md", snapshot).changeSet).toBeNull();
    const many = `# Driver \`acme,power\`\n${Array.from({ length: 1025 }, (_, i) => `## \`import-${i}\` 名称\n| 字段 | 值 |\n| --- | --- |\n| 类型 | string |`).join("\n")}`;
    const oversized = planMarkdownImport(many, "d.md", snapshot);
    expect(oversized.changeSet).toBeNull();
    expect(oversized.entries).toHaveLength(1);
    expect(oversized.entries[0]).toMatchObject({ outcome: "error", subjectHeading: "", diagnostics: [
      expect.objectContaining({ field: "文档", message: "最多导入 1024 条定义（本批次 1025 条），请分批导入。" }),
    ] });
  });

  it("unescapes GFM pipes in field values", () => {
    const plan = planMarkdownImport(document.replace("输入电流限制", "输入\\|电流"), "d.md", firstAcmePredecessor().first);
    expect(plan.changeSet?.[0]).toMatchObject({ content: { description: "输入|电流" } });
  });

  it("reports declared driver facts when the existing subject lacks them", () => {
    const snapshot = firstAcmePredecessor().first;
    const missingFacts = { ...snapshot, documents: snapshot.documents.map((item) =>
      item.kind === "subject" && item.content.id === "csub_acme_power"
        ? { ...item, content: { ...item.content, subtype: {} } } : item) } as typeof snapshot;
    const input = document.replace("# Driver `acme,power`", "# Driver `acme,power`\nnature: physical-device · cardinality: multiple");
    expect(planMarkdownImport(input, "d.md", missingFacts).entries[0]).toMatchObject({ outcome: "error",
      diagnostics: expect.arrayContaining([expect.objectContaining({ message: "主体性质或基数与目录不一致。" })]) });
  });

  it("counts definitions, not document-level diagnostics, against the 1024-definition limit", () => {
    const definitions = Array.from({ length: 1024 }, (_, i) =>
      `## \`import-${i}\` 名称\n| 字段 | 值 |\n| --- | --- |\n| 类型 | string |`).join("\n");
    const plan = planMarkdownImport(`额外内容\n# Driver \`acme,power\`\n${definitions}`, "d.md", firstAcmePredecessor().first);
    expect(plan.changeSet).toBeNull();
    expect(plan.entries.flatMap((entry) => entry.diagnostics).some((item) => item.message.includes("1024 条"))).toBe(false);
  });

  it("keeps Markdown tables and fenced headings in documentation after the field table", () => {
    const input = document.replace("说明正文。", "说明正文。\n\n| 项目 | 说明 |\n| --- | --- |\n| A | B |\n\n```text\n## 不是定义\n```");
    const plan = planMarkdownImport(input, "d.md", firstAcmePredecessor().first);
    expect(plan.entries).toHaveLength(2);
    expect(plan.changeSet?.[0]).toMatchObject({ content: { documentation: "说明正文。\n\n| 项目 | 说明 |\n| --- | --- |\n| A | B |\n\n```text\n## 不是定义\n```" } });
  });

  it("requires the field table immediately after the definition heading", () => {
    const plan = planMarkdownImport(document.replace("## `import-one` 输入电流\n", "## `import-one` 输入电流\n正文先出现。\n"), "d.md", firstAcmePredecessor().first);
    expect(plan.changeSet).toBeNull();
    expect(plan.entries[0]?.diagnostics.some((item) => item.field === "字段表")).toBe(true);
  });

  it("resolves an active subject alias and detects duplicates across aliases", () => {
    const snapshot = firstAcmePredecessor().first;
    expect(planMarkdownImport(document.replace("acme,power`", "acme,power-v1`"), "d.md", snapshot).changeSet).toHaveLength(2);
    expect(planMarkdownImport(`${document}\n${document.replace("acme,power`", "acme,power-v1`")}`, "d.md", snapshot).changeSet).toBeNull();
  });

  it("preserves meaningful indentation in the documentation body", () => {
    const plan = planMarkdownImport(document.replace("说明正文。", "    缩进代码"), "d.md", firstAcmePredecessor().first);
    expect(plan.changeSet?.[0]).toMatchObject({ content: { documentation: "    缩进代码" } });
  });

  it("reports independent content budget errors for one entry together", () => {
    const input = document.replace("输入电流", "名".repeat(129)).replace("| 单位 | mA |", `| 单位 | ${"u".repeat(33)} |`).replace("| 简述 | 输入电流限制 |", `| 简述 | ${"述".repeat(513)} |`);
    const plan = planMarkdownImport(input, "d.md", firstAcmePredecessor().first);
    expect(plan.changeSet).toBeNull();
    expect(plan.entries[0]?.diagnostics.map((item) => item.field)).toEqual(expect.arrayContaining(["显示名", "单位", "简述"]));
  });

  it.each([
    { type: "integer", example: "2", expected: 2 },
    { type: "number", example: "2.5", expected: 2.5 },
    { type: "string", example: "启用", expected: "启用" },
    { type: "boolean", example: "true", expected: true },
  ])("imports $type scalar examples", ({ type, example, expected }) => {
    const input = `# Driver \`acme,power\`\n## \`scalar\` 参数\n| 字段 | 值 |\n| --- | --- |\n| 类型 | ${type} |\n| 示例 | ${example} |`;
    const plan = planMarkdownImport(input, "d.md", firstAcmePredecessor().first);
    expect(plan.changeSet?.[0]).toMatchObject({ content: { valueSchema: { type }, examples: [expected] } });
  });

  it("plans the downloadable examples without requiring an example subject in the catalog or importing instructions", () => {
    const plan = planMarkdownImport(DEFINITION_IMPORT_TEMPLATE, "template.md", firstAcmePredecessor().first);
    expect(plan.entries).toHaveLength(7);
    expect(plan.entries.every((entry) => entry.outcome === "create")).toBe(true);
    expect(plan.changeSet).toMatchObject([{ op: "create-subject-with-definitions", definitions: [
      { content: { supportsDtsHotReload: true, valueSchema: { type: "integer" }, examples: [3000000], dtsExamples: ["current-limit =\n    <0x2dc6c0>; /* 3000000 uA */"] } },
      { content: { valueSchema: { type: "number" } } },
      { content: { valueSchema: { type: "string" } } },
      { content: { valueSchema: { type: "boolean" } } },
      { content: { valueSchema: { type: "null" } } },
      { content: { valueSchema: { type: "array", items: { type: "array", items: { type: "integer" } } } } },
      { content: { documentation: "调节配置的字段含义见类型说明。" } },
    ] }]);
  });

  it("ignores only leading quoted instructions and preserves quotes inside definition documentation", () => {
    const guide = "> # 填写说明\n> ```markdown\n> # Driver `example,ignored`\n> ## `ignored` 不导入的示例\n> ```\n\n";
    const original = planMarkdownImport(document, "plain.md", firstAcmePredecessor().first);
    const guided = planMarkdownImport(guide + document, "guided.md", firstAcmePredecessor().first);
    expect(guided.changeSet).toEqual(original.changeSet);
    const quotedBody = document.replace("说明正文。", "> 正文引用必须保留。\n\n说明正文。");
    expect(planMarkdownImport(guide + quotedBody, "quoted.md", firstAcmePredecessor().first).changeSet?.[0])
      .toMatchObject({ content: { documentation: "> 正文引用必须保留。\n\n说明正文。" } });
    const bad = planMarkdownImport(guide + document.replace("| 类型 | integer |", "| 默认值 | 3 |"), "bad.md", firstAcmePredecessor().first);
    expect(bad.changeSet).toBeNull();
    expect(bad.entries[0]?.diagnostics).toContainEqual(expect.objectContaining({ field: "默认值", line: 12 }));
  });

  it("accepts the guide's complete revision, other-subject and existing-subject examples", () => {
    const guide = DEFINITION_IMPORT_GUIDE.replace(/^> ?/gmu, "");
    const examples = [...guide.matchAll(/```markdown\n([\s\S]*?)\n```/gu)];
    expect(examples).toHaveLength(4);
    for (const [, example] of examples) {
      const input = example.replaceAll("example,charger", "acme,power")
        .replaceAll("current-limit", "iin_max").replaceAll("电流限制", "Input current limit");
      const plan = planMarkdownImport(input, "guide-example.md", firstAcmePredecessor().first);
      expect(plan.entries.every((entry) => entry.outcome === "create" || entry.outcome === "revise")).toBe(true);
      expect(plan.changeSet).not.toBeNull();
    }
  });

  it("builds nested arrays, mixed and null schemas and parses their examples", () => {
    const input = `# Driver \`acme,power\`
## \`nested\` 嵌套数组
| 字段 | 值 |
| --- | --- |
| 类型 | array<array<integer>> |
| 最少项数 | 1 |
| 最多项数 | 2 |
| 示例 | [[1,2]] |
## \`mixed\` 混合
| 字段 | 值 |
| --- | --- |
| 类型 | mixed |
| 类型说明 | mixed |
| 示例 | {"x":1} |
## \`empty\` 空值
| 字段 | 值 |
| --- | --- |
| 类型 | null |
| 示例 | null |`;
    const plan = planMarkdownImport(input, "d.md", firstAcmePredecessor().first);
    expect(plan.changeSet).toMatchObject([
      { content: { valueSchema: { type: "array", minItems: 1, maxItems: 2, items: { type: "array", items: { type: "integer" } } }, examples: [[[1, 2]]] } },
      { content: { valueSchema: { description: "mixed" }, examples: [{ x: 1 }] } },
      { content: { valueSchema: { type: "null" }, examples: [null] } },
    ]);
  });

  it("reports content limits and unsupported fields at their rows", () => {
    const input = `# Driver \`acme,power\`
## \`bad\` ${"名".repeat(129)}
| 字段 | 值 |
| --- | --- |
| 类型 | array<array<array<array<array<string>>>>> |
| 最少项数 | 4097 |
| 最多项数 | -1 |
| 单位 | ${"u".repeat(33)} |
| 简述 | ${"述".repeat(513)} |
| 默认值 | 1 |
| 枚举 | a |
| 正则 | .* |
${Array.from({ length: 9 }, () => "| 示例 | [] |").join("\n")}

${"文".repeat(8193)}
## \`mixed-bad\` 混合
| 字段 | 值 |
| --- | --- |
| 类型 | mixed |`;
    const plan = planMarkdownImport(input, "d.md", firstAcmePredecessor().first);
    const diagnostics = plan.entries[0]!.diagnostics;
    expect(plan.changeSet).toBeNull();
    expect(diagnostics.map((item) => item.field)).toEqual(expect.arrayContaining([
      "显示名", "正文", "类型", "最少项数", "最多项数", "单位", "简述", "默认值", "枚举", "正则", "示例",
    ]));
    expect(diagnostics.find((item) => item.field === "单位")?.message).toBe("单位须为 1 至 32 个字符，且不能包含控制字符。");
    expect(diagnostics.find((item) => item.field === "默认值")?.message).toBe("暂不支持该字段；如需说明，请写入定义正文。");
    expect(plan.entries[1]!.diagnostics.map((item) => item.field)).toContain("类型说明");
  });

  it.each(["-1", "4097", "1.5"])("rejects invalid array item count %s", (bound) => {
    const input = `# Driver \`acme,power\`\n## \`array\` 数组\n| 字段 | 值 |\n| --- | --- |\n| 类型 | array<string> |\n| 最多项数 | ${bound} |`;
    expect(planMarkdownImport(input, "d.md", firstAcmePredecessor().first).entries[0]!.diagnostics)
      .toEqual(expect.arrayContaining([expect.objectContaining({ field: "最多项数" })]));
  });

  it.each(["Hz", "%", "u".repeat(32)])("accepts Builder-supported unit %s", (unit) => {
    const input = `# Driver \`acme,power\`\n## \`unit\` 单位\n| 字段 | 值 |\n| --- | --- |\n| 类型 | integer |\n| 单位 | ${unit} |`;
    expect(planMarkdownImport(input, "d.md", firstAcmePredecessor().first).changeSet?.[0])
      .toMatchObject({ content: { unit } });
  });

  it.each(["", "u\u007f"])("reports the Builder rule for an invalid unit", (unit) => {
    const input = `# Driver \`acme,power\`\n## \`unit\` 单位\n| 字段 | 值 |\n| --- | --- |\n| 类型 | integer |\n| 单位 | ${unit} |`;
    expect(planMarkdownImport(input, "d.md", firstAcmePredecessor().first).entries[0]!.diagnostics)
      .toEqual(expect.arrayContaining([expect.objectContaining({ field: "单位", line: 6, message: "单位须为 1 至 32 个字符，且不能包含控制字符。" })]));
  });

  it("rejects non-finite JSON numbers inside mixed examples", () => {
    const input = `# Driver \`acme,power\`\n## \`mixed-number\` 混合\n| 字段 | 值 |\n| --- | --- |\n| 类型 | mixed |\n| 类型说明 | mixed |\n| 示例 | {"value":1e999} |`;
    expect(planMarkdownImport(input, "d.md", firstAcmePredecessor().first).entries[0]!.diagnostics)
      .toEqual(expect.arrayContaining([expect.objectContaining({ field: "示例" })]));
  });

  it("accepts the depth, item-count and example limits and nested mixed", () => {
    const input = `# Driver \`acme,power\`\n## \`limits\` 上限\n| 字段 | 值 |\n| --- | --- |\n| 类型 | array<array<array<array<mixed>>>> |\n| 类型说明 | mixed |\n| 最少项数 | 0 |\n| 最多项数 | 4096 |\n${Array.from({ length: 8 }, () => "| 示例 | [] |").join("\n")}`;
    const plan = planMarkdownImport(input, "d.md", firstAcmePredecessor().first);
    expect(plan.entries[0]?.outcome).toBe("create");
    expect(plan.changeSet?.[0]).toMatchObject({ content: { valueSchema: { type: "array", minItems: 0, maxItems: 4096,
      items: { type: "array", items: { type: "array", items: { type: "array", items: { description: "mixed" } } } } }, examples: Array.from({ length: 8 }, () => []) } });
  });

  it.each([["array<string>", "string-list"], ["mixed", "mixed"], ["null", "empty"]] as const)(
    "matches the single-definition editor schema for %s", (type, valueType) => {
      const input = `# Driver \`acme,power\`\n## \`comparison\` 名称\n| 字段 | 值 |\n| --- | --- |\n| 类型 | ${type} |${type === "mixed" ? "\n| 类型说明 | mixed |" : ""}`;
      const plan = planMarkdownImport(input, "d.md", firstAcmePredecessor().first);
      const editor = buildCreateDefinitionChangeSet({ ...emptyPublicationDraft(), mode: "create-definition", subjectId: "csub_acme_power", propertyKey: "comparison", displayName: "名称", valueType });
      const change = editor[0];
      if (!change || change.op !== "create-definition") throw new Error("expected definition change");
      expect(plan.changeSet?.[0]).toMatchObject({ content: { valueSchema: change.content.valueSchema } });
    },
  );

  it("matches the editor's nonnegative integer array schema", () => {
    const input = `# Driver \`acme,power\`\n## \`comparison\` 名称\n| 字段 | 值 |\n| --- | --- |\n| 类型 | array<integer> |\n| 最小值 | 0 |`;
    const plan = planMarkdownImport(input, "d.md", firstAcmePredecessor().first);
    const change = buildCreateDefinitionChangeSet({ ...emptyPublicationDraft(), mode: "create-definition", subjectId: "csub_acme_power", propertyKey: "comparison", displayName: "名称", valueType: "u32-array" })[0];
    if (!change || change.op !== "create-definition") throw new Error("expected definition change");
    expect(plan.changeSet?.[0]).toMatchObject({ content: { valueSchema: change.content.valueSchema } });
  });
});
