import { CATALOG_CAPABILITY_CONTRACT_REVISION } from "./types";
import { describe, expect, it } from "vitest";

import { compileCatalogRelease } from "../../catalog-kernel/compiler/index";
import { omittedPredecessorAliasBundle, validCatalogReleaseBundle } from "../../catalog-kernel/compiler/__fixtures__/catalogReleaseBundle";
import { compiledReleaseGolden } from "../../catalog-kernel/compiler/__fixtures__/compiledReleaseGolden";
import {
  CatalogReleaseVersion,
  serializeContract,
  type ContractJsonValue,
} from "../../parameter-catalog-contract/index";
import {
  FIRST_ACME_RELEASE_DIGEST,
  FIRST_ACME_RELEASE_ID,
  compileVendorCatalogSuccessor,
} from "../../../../scripts/compile-vendor-catalog-release";
import { buildCompleteSuccessor, buildSuccessorFromSnapshot } from "./completeSuccessor";
import { appendPreviewSnapshot, identitySnapshotOf } from "./identitySnapshot";
import { encodeBundleBytes, refreshSuccessorSource } from "./bundleCodec";
import {
  allocationFor,
  allocationForRevision,
  firstAcmePredecessor,
  frozenPageIdentity,
  integerContent,
  pageIntegerChange,
  vendorAllocationFor,
  vendorIntegerChange,
} from "./predecessorHarness";

describe("buildCompleteSuccessor", () => {
  it("encodes the same single-release driver candidate with a certified target or a complete legacy base", async () => {
    const first = firstAcmePredecessor().first;
    const base = refreshSuccessorSource({ ...first, documents: first.documents.map(doc => doc.kind === "subject"
      ? { ...doc, content: { ...doc.content, canonicalKey: "driver:example,legacy-key" } } : doc) });
    const bundle = { schemaVersion: "1.0.0" as const, targetReleaseId: base.manifest.release.id, releases: [base] };
    const snapshot = identitySnapshotOf(bundle, base);
    expect(snapshot.coversSubjectSpellings).toBe(false);
    const input = {
      productPath: "m2-core" as const, storageFormat: "successor-v1" as const,
      predecessorArtifact: { digest: base.manifest.release.digest, bytes: encodeBundleBytes(bundle) },
      changeSet: [{ op: "create-subject" as const, kind: "driver" as const, canonicalKey: "driver:example,standalone",
        selector: { kind: "driver-compatible" as const, value: "example,standalone" },
        nature: "physical-device" as const, cardinality: "multiple" as const }],
      frozenIdentity: { ...frozenPageIdentity([], "newdriver"), subjects: [
        { canonicalKey: "driver:example,standalone", subjectId: "csub_newdriver" },
      ] },
    };
    const cold = await buildCompleteSuccessor(input);
    const warm = await buildSuccessorFromSnapshot(input, snapshot);
    if (!cold.ok || cold.value.kind !== "successor" || !warm.ok || warm.value.kind !== "successor") {
      throw new Error(JSON.stringify([cold.ok ? null : cold.error, warm.ok ? null : warm.error]));
    }
    expect(cold.value.artifact.bundle.releases).toHaveLength(2);
    expect(warm.value.artifact.bundle.releases).toHaveLength(1);
    expect(cold.value.artifact.artifactBytes).toEqual(warm.value.artifact.artifactBytes);
    expect(cold.value.candidate).toEqual(warm.value.candidate);
  });

  it("certifies the same candidate as full history after a historical cross-kind retirement", async () => {
    const initial = firstAcmePredecessor();
    const converted = await buildCompleteSuccessor({
      productPath: "m2-core", predecessorArtifact: { digest: initial.digest, bytes: initial.bytes },
      changeSet: [{ op: "replace-subject-kind", subjectId: "csub_acme_power", replacement: { kind: "node-type", selector: "converted" } }],
      frozenIdentity: frozenPageIdentity([], "converted"),
    });
    if (!converted.ok || converted.value.kind !== "successor") throw new Error(JSON.stringify(converted));
    const artifact = converted.value.artifact;
    const convertedNode = artifact.bundle.releases.at(-1)!;
    const subjectId = convertedNode.documents.find(doc => doc.kind === "subject" && doc.content.selector.value === "converted")!.content.id;
    const renamed = await buildCompleteSuccessor({
      productPath: "m2-core", predecessorArtifact: { digest: artifact.artifactDigest, bytes: artifact.artifactBytes },
      changeSet: [{ op: "rename-subject", subjectId, selector: "renamed", keepOldAlias: false }],
      frozenIdentity: frozenPageIdentity([], "renamed", "1.2.0"),
    });
    if (!renamed.ok || renamed.value.kind !== "successor") throw new Error(JSON.stringify(renamed));
    const base = renamed.value.artifact;
    const snapshot = identitySnapshotOf(base.bundle, base.bundle.releases.at(-1)!);
    expect(snapshot.coversSubjectSpellings).toBe(true);
    const input = {
      productPath: "m2-core" as const, predecessorArtifact: { digest: base.artifactDigest, bytes: base.artifactBytes },
      changeSet: [{ op: "set-subject-alias" as const, subjectId, selector: "another", active: true }],
      frozenIdentity: frozenPageIdentity([], "aliased", "1.3.0"),
    };
    const full = await buildCompleteSuccessor(input);
    const compact = await buildSuccessorFromSnapshot(input, snapshot);
    if (!full.ok || full.value.kind !== "successor") throw new Error(JSON.stringify(full));
    if (!compact.ok || compact.value.kind !== "successor") throw new Error(JSON.stringify(compact));
    expect(compact.value.candidate).toEqual(full.value.candidate);
    expect(compact.value.artifact.bundle.releases).toEqual(full.value.artifact.bundle.releases.slice(-1));
  });

  it("publishes a driver hot-reload declaration as a semantic change and retains it across omitted edits", async () => {
    const predecessor = firstAcmePredecessor();
    const definitionId = "pdef_acme_power_iin_max";
    const content = integerContent("Input current limit", "Maximum accepted input current.");
    const input = {
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      productPath: "m2-core" as const, frozenIdentity: frozenPageIdentity([allocationForRevision("iin_max", 2)]),
    };
    const revise = (supportsDtsHotReload: boolean) => ({
      op: "revise-definition" as const, definitionId, class: "documentation" as const,
      content: { ...content, supportsDtsHotReload },
    });
    expect(await buildCompleteSuccessor({ ...input, changeSet: [revise(false)] })).toMatchObject({
      ok: true, value: { kind: "noop-revise" },
    });
    const enabled = await buildCompleteSuccessor({ ...input, changeSet: [revise(true)] });
    if (!enabled.ok || enabled.value.kind !== "successor") throw new Error(JSON.stringify(enabled));
    const { artifact, impact } = enabled.value;
    expect(impact.definitions.changed).toMatchObject([{ contentClass: "semantic" }]);
    const current = artifact.bundle.releases.at(-1)!;
    expect(current.documents.find(doc => doc.content.id === definitionId)).toMatchObject({
      content: { revision: { supportsDtsHotReload: true, number: 2 } },
    });
    const nextInput = {
      ...input,
      predecessorArtifact: { digest: current.manifest.release.digest, bytes: artifact.artifactBytes },
      frozenIdentity: frozenPageIdentity([allocationForRevision("iin_max", 3)], "next", "1.2.0"),
    };
    expect(await buildCompleteSuccessor({ ...nextInput, changeSet: [{ ...revise(false), content }] })).toMatchObject({
      ok: true, value: { kind: "noop-revise" },
    });
    const disabled = await buildCompleteSuccessor({ ...nextInput, changeSet: [revise(false)] });
    if (!disabled.ok || disabled.value.kind !== "successor") throw new Error(JSON.stringify(disabled));
    expect(disabled.value.impact.definitions.changed).toMatchObject([{ contentClass: "semantic" }]);
    expect(disabled.value.artifact.bundle.releases.at(-1)?.documents.find(doc => doc.content.id === definitionId)).toMatchObject({
      content: { revision: { supportsDtsHotReload: false, number: 3 } },
    });
    expect(compileCatalogRelease(disabled.value.artifact.bundle).ok).toBe(true);
  });

  it("refuses opt-in on a JSON configuration-model definition", async () => {
    const predecessor = firstAcmePredecessor();
    const key = "voltage";
    const subjectId = "csub_json_config";
    const result = await buildCompleteSuccessor({
      productPath: "m2-core", predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      changeSet: [{
        op: "create-subject-with-definitions", kind: "configuration-schema", canonicalKey: "example/policy",
        selector: { kind: "configuration-schema-id", value: "example/policy" },
        definitions: [{ propertyKey: key, content: { ...integerContent("Voltage", "Limit"), supportsDtsHotReload: true } }],
      }],
      frozenIdentity: {
        ...frozenPageIdentity([{ ...allocationFor(key), subjectId }]),
        subjects: [{ canonicalKey: "example/policy", subjectId }],
      },
    });
    expect(result).toMatchObject({ ok: false, error: { detail: "dts-hot-reload-requires-dts-subject" } });
  });

  it("keeps legacy compiled bytes and bundle digests while adding a verbatim DTS revision", async () => {
    const historical = compileCatalogRelease(validCatalogReleaseBundle());
    expect(historical).toMatchObject({ ok: true, value: {
      compiledReleaseDigest: compiledReleaseGolden.compiledReleaseDigest,
      materializationFingerprint: compiledReleaseGolden.materializationFingerprint,
    } });
    const predecessor = firstAcmePredecessor();
    const source = "iin_max =\n\t<0x20>; /* mA */";
    const frozenIdentity = frozenPageIdentity([allocationForRevision("iin_max", 2)]);
    const build = (examples: string[], valueSchema = { type: "integer" as const, minimum: 0 }) => buildCompleteSuccessor({
      productPath: "m2-core", predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes }, frozenIdentity,
      changeSet: [{ op: "revise-definition", definitionId: "pdef_acme_power_iin_max", class: "documentation", content: {
        ...integerContent("Input current limit", "Maximum accepted input current."), valueSchema, dtsExamples: examples,
      } }],
    });
    const built = await build([`\r\n${source.replaceAll("\n", "\r\n")}\r\n`]);
    if (!built.ok || built.value.kind !== "successor") throw new Error(JSON.stringify(built));
    const [carried, successor] = built.value.artifact.bundle.releases;
    expect(carried?.manifest.release.digest).toBe(FIRST_ACME_RELEASE_DIGEST);
    expect(encodeBundleBytes({ ...predecessor.bundle, releases: [carried!] })).toEqual(predecessor.bytes);
    expect(successor?.documents.find((doc) => doc.content.id === "pdef_acme_power_iin_max")).toMatchObject({
      content: { revision: { number: 2, dtsExamples: [source] } },
    });
    expect(built.value.impact.definitions.changed).toMatchObject([{ contentClass: "documentation" }]);
    expect(await build([source.replace("iin_max", "another")])).toMatchObject({ ok: false, error: { detail: "dts-example-property-mismatch" } });
    expect(await build([source], { type: "integer", minimum: 33 })).toMatchObject({ ok: false, error: { detail: "dts-example-does-not-match-schema" } });
  });

  it.each([false, true])("certifies mixed definitions and DTS against the full compiler (legacy spelling: %s)", async (legacy) => {
    const predecessor = firstAcmePredecessor();
    const target = legacy ? refreshSuccessorSource({ ...predecessor.first, documents: predecessor.first.documents.map(doc =>
      doc.kind === "subject" ? { ...doc, content: { ...doc.content, canonicalKey: "driver:acme,legacy" } } : doc),
    }) : predecessor.first;
    const bundle = { ...predecessor.bundle, releases: [target] };
    const input = {
      productPath: "m2-core" as const,
      predecessorArtifact: { digest: target.manifest.release.digest, bytes: encodeBundleBytes(bundle) },
      storageFormat: "successor-v1" as const,
      frozenIdentity: frozenPageIdentity([allocationFor("voltage_limit"), allocationForRevision("iin_max", 2)]),
      changeSet: [pageIntegerChange("voltage_limit", "Voltage limit"), {
        op: "revise-definition" as const, definitionId: "pdef_acme_power_iin_max", class: "documentation" as const,
        content: { ...integerContent("Input current limit", "Maximum accepted input current."), dtsExamples: ["iin_max = <32>;"] },
      }],
    };
    const full = await buildCompleteSuccessor(input);
    const snapshot = identitySnapshotOf(bundle, target);
    expect(snapshot.coversSubjectSpellings).toBe(!legacy);
    if (legacy) {
      // A later target whose spelling now matches cannot certify older spellings.
      expect(appendPreviewSnapshot(snapshot, predecessor.first).coversSubjectSpellings).toBe(false);
      expect(await buildSuccessorFromSnapshot({ ...input,
        changeSet: [{ op: "rename-subject", subjectId: "csub_acme_power", selector: "acme,renamed", keepOldAlias: false }],
      }, snapshot)).toMatchObject({ ok: false, error: { kind: "invalid-input" } });
    }
    expect(snapshot.hasDtsExamples).toBe(false);
    const compact = await buildSuccessorFromSnapshot(input, snapshot);
    if (!full.ok || full.value.kind !== "successor" || !compact.ok || compact.value.kind !== "successor") {
      throw new Error(JSON.stringify([full.ok, compact.ok, full.ok ? null : full.error, compact.ok ? null : compact.error]));
    }
    expect(compact.value.candidate).toEqual(full.value.candidate);
    expect(compact.value.capabilityContract).toEqual(full.value.capabilityContract);
    expect(compact.value.impact).toEqual(full.value.impact);
    expect(compact.value.artifact.artifactBytes).toEqual(full.value.artifact.artifactBytes);
  });

  it("replays the old release and retains the previous compatible as an alias after a rename", async () => {
    const predecessor = firstAcmePredecessor();
    const result = await buildCompleteSuccessor({
      productPath: "m2-core",
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      changeSet: [{
        op: "rename-subject", subjectId: "csub_acme_power",
        selector: "acme,power-corrected", keepOldAlias: true,
      }],
      frozenIdentity: frozenPageIdentity([], "renamed"),
    });
    expect(result.ok, result.ok ? undefined : JSON.stringify(result.error)).toBe(true);
    if (!result.ok || result.value.kind !== "successor") return;
    expect(result.value.capabilityContract.revision).toBe("catalog-capability/v7");
    const [previous, successor] = result.value.artifact.bundle.releases;
    expect(previous).toEqual(predecessor.first);
    expect(successor?.documents).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "subject", content: expect.objectContaining({
        id: "csub_acme_power", canonicalKey: "driver:acme,power-corrected",
        selector: expect.objectContaining({ value: "acme,power-corrected" }),
      }) }),
      expect.objectContaining({ kind: "alias", content: expect.objectContaining({
        subjectId: "csub_acme_power", normalizedSelector: "acme,power", lifecycle: "active",
      }) }),
    ]));
    expect(result.value.impact.definitions.changed).toEqual([]);
  });

  it("publishes and corrects equal node names under distinct drivers while retaining legacy artifacts", async () => {
    const predecessor = firstAcmePredecessor();
    const result = await buildCompleteSuccessor({ productPath: "m2-core",
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      changeSet: [
        { op: "create-subject", kind: "driver", canonicalKey: "driver:vendor,other", selector: { kind: "driver-compatible", value: "vendor,other" }, nature: "physical-device", cardinality: "multiple" },
        { op: "create-subject", kind: "node-type", canonicalKey: "node-type:battery1", selector: { kind: "node-type-name", value: "battery1" }, ownerSubjectId: "csub_acme_power" },
        { op: "create-subject", kind: "node-type", canonicalKey: "node-type:battery1", selector: { kind: "node-type-name", value: "battery1" }, ownerSubjectId: "csub_other" },
      ],
      frozenIdentity: { ...frozenPageIdentity([], "owned_scopes"), subjects: [
        { canonicalKey: "driver:vendor,other", subjectId: "csub_other" },
        { canonicalKey: "node-type:battery1", subjectId: "csub_battery_a", ownerSubjectId: "csub_acme_power" },
        { canonicalKey: "node-type:battery1", subjectId: "csub_battery_b", ownerSubjectId: "csub_other" },
      ] },
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "successor") return;
    expect(result.value.capabilityContract.revision).toBe("catalog-capability/v6");
    expect(compileCatalogRelease(result.value.artifact.bundle).ok).toBe(true);
    expect(compileCatalogRelease(predecessor.bundle)).toEqual({ ok: true, value: predecessor.compiled });
    let artifact = result.value.artifact;
    for (const [subjectId, version] of [["csub_battery_a", "1.2.0"], ["csub_battery_b", "1.3.0"]] as const) {
      const changed = await buildCompleteSuccessor({
        productPath: "m2-core",
        predecessorArtifact: { digest: artifact.artifactDigest, bytes: artifact.artifactBytes },
        changeSet: [{ op: "rename-subject", subjectId, selector: "battery-corrected", keepOldAlias: true }],
        frozenIdentity: frozenPageIdentity([], subjectId, version),
      });
      if (!changed.ok || changed.value.kind !== "successor") throw new Error(JSON.stringify(changed));
      artifact = changed.value.artifact;
    }
    const renamed = artifact.bundle.releases.at(-1)?.documents.filter(doc =>
      doc.kind === "subject" && doc.content.selector.value === "battery-corrected");
    expect(renamed?.map(doc => doc.content.id)).toEqual(["csub_battery_a", "csub_battery_b"]);
  });

  it("publishes a standalone subject without inventing definitions and marks its new capability", async () => {
    const predecessor = firstAcmePredecessor();
    const result = await buildCompleteSuccessor({
      productPath: "m2-core",
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      changeSet: [{
        op: "create-subject",
        kind: "driver",
        canonicalKey: "driver:acme,declaration-only",
        selector: { kind: "driver-compatible", value: "acme,declaration-only" },
        nature: "physical-device",
        cardinality: "multiple",
      }],
      frozenIdentity: {
        ...frozenPageIdentity([], "standalone"),
        subjects: [{ canonicalKey: "driver:acme,declaration-only", subjectId: "csub_declaration_only" }],
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "successor") return;
    const compiled = compileCatalogRelease(result.value.artifact.bundle);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.value.counts.subjects).toBe(predecessor.compiled.counts.subjects + 1);
    expect(compiled.value.counts.definitions).toBe(predecessor.compiled.counts.definitions);
    expect(result.value.impact.definitions.added).toEqual([]);
    expect(result.value.impact.subjects.added).toEqual(["csub_declaration_only"]);
    expect(result.value.capabilityContract.revision).toBe("catalog-capability/v5");
  });

  it("adds one definition under the existing acme subject and keeps predecessor identities", async () => {
    const predecessor = firstAcmePredecessor();
    expect(predecessor.compiled.release.id).toBe(FIRST_ACME_RELEASE_ID);
    expect(predecessor.digest).toBe(FIRST_ACME_RELEASE_DIGEST);

    const change = pageIntegerChange("iin_min", "Input current minimum");
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      changeSet: [change],
      frozenIdentity: frozenPageIdentity([allocationFor("iin_min")]),
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "successor") return;

    const recompiled = compileCatalogRelease(result.value.artifact.bundle);
    expect(recompiled.ok).toBe(true);
    if (!recompiled.ok) return;
    expect(result.value.artifact.artifactDigest).toBe(recompiled.value.aggregateDigest);
    expect(recompiled.value.counts.definitions).toBe(predecessor.compiled.counts.definitions + 1);
    expect(recompiled.value.predecessor).toEqual({
      id: predecessor.compiled.release.id,
      digest: predecessor.digest,
    });

    const { artifact } = result.value;
    const target = artifact.bundle.releases.find(
      (release) => release.manifest.release.id === artifact.targetReleaseId,
    );
    expect(target).toBeDefined();
    if (!target) return;
    const added = target.documents.find(
      (document) => document.kind === "definition" && document.content.id === "pdef_acme_power_iin_min",
    );
    expect(added?.kind).toBe("definition");
    if (added?.kind !== "definition") return;
    expect(added.content.revision.id).toBe("drev_acme_power_iin_min_1");
    expect(added.content.revision.number).toBe(1);
    expect(added.content.propertyKey).toBe("iin_min");

    const predecessorDefinitions = predecessor.first.documents.filter(
      (document) => document.kind === "definition",
    );
    for (const previous of predecessorDefinitions) {
      const current = target.documents.find(
        (document) => document.kind === "definition" && document.content.id === previous.content.id,
      );
      expect(current?.kind).toBe("definition");
      if (current?.kind !== "definition" || previous.kind !== "definition") continue;
      expect(current.content).toEqual(previous.content);
    }

    expect(result.value.impact.definitions.added).toEqual([
      {
        definitionId: "pdef_acme_power_iin_min",
        subjectId: "csub_acme_power",
        propertyKey: "iin_min",
        revisionId: "drev_acme_power_iin_min_1",
      },
    ]);
    expect(result.value.impact.definitions.changed).toEqual([]);
    expect(result.value.impact.existingContractsTighten).toBe(false);
    expect(result.value.impact.matcher.fallbackImpact).toBe(false);
    expect(result.value.impact.matcher.existingMatchRulesChanged).toBe(false);
    expect("riskClass" in result.value.candidate).toBe(false);
    expect(result.value.capabilityContract.revision).toBe(CATALOG_CAPABILITY_CONTRACT_REVISION);
  });

  it("fails closed for missing predecessor bytes and digest mismatch without persisting", async () => {
    const predecessor = firstAcmePredecessor();
    const missing = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest },
      changeSet: [pageIntegerChange("iin_min", "Input current minimum")],
      frozenIdentity: frozenPageIdentity([allocationFor("iin_min")]),
    });
    expect(missing).toEqual({ ok: false, error: { kind: "artifact-missing" } });

    const mismatch = await buildCompleteSuccessor({
      predecessorArtifact: {
        digest: `sha256:${"a".repeat(64)}`,
        bytes: predecessor.bytes,
      },
      changeSet: [pageIntegerChange("iin_min", "Input current minimum")],
      frozenIdentity: frozenPageIdentity([allocationFor("iin_min")]),
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.error.kind).toBe("artifact-digest-mismatch");
    }
  });

  it("rejects structural, empty, and whitespace property keys via S0-ID", async () => {
    const predecessor = firstAcmePredecessor();
    const identity = frozenPageIdentity([allocationFor("status")]);
    for (const propertyKey of ["status", "", " iin_min"] as const) {
      const result = await buildCompleteSuccessor({
        predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
        changeSet: [
          {
            op: "create-definition",
            subjectId: "csub_acme_power",
            propertyKey,
            content: integerContent("Bad key", "Rejected."),
          },
        ],
        frozenIdentity: identity,
      });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error.kind).toBe("invalid-property-key");
      if (result.error.kind === "invalid-property-key") {
        expect(["structural-property", "empty", "surrounding-whitespace"]).toContain(
          result.error.reason,
        );
      }
    }
  });

  it("rejects duplicate natural keys in the ChangeSet and against the predecessor", async () => {
    const predecessor = firstAcmePredecessor();
    const duplicateInSet = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      changeSet: [
        pageIntegerChange("iin_min", "Input current minimum"),
        pageIntegerChange("iin_min", "Input current minimum copy"),
      ],
      frozenIdentity: frozenPageIdentity([allocationFor("iin_min")]),
    });
    expect(duplicateInSet.ok).toBe(false);
    if (!duplicateInSet.ok) {
      expect(duplicateInSet.error).toMatchObject({
        kind: "conflict",
        reason: "duplicate-natural-key",
        subjectId: "csub_acme_power",
        propertyKey: "iin_min",
      });
    }

    const againstPredecessor = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      changeSet: [pageIntegerChange("iin_max", "Input current limit")],
      frozenIdentity: frozenPageIdentity([allocationFor("iin_max")]),
    });
    expect(againstPredecessor.ok).toBe(false);
    if (!againstPredecessor.ok) {
      expect(againstPredecessor.error).toMatchObject({
        kind: "conflict",
        reason: "duplicate-natural-key",
        propertyKey: "iin_max",
      });
    }
  });

  it("rejects unsupported schema tags without dropping unknown fields", async () => {
    const predecessor = firstAcmePredecessor();
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      changeSet: [
        {
          op: "create-definition",
          subjectId: "csub_acme_power",
          propertyKey: "iin_min",
          content: {
            displayName: "Pattern",
            documentation: "Vendor pattern shape.",
            valueSchema: { type: "string", pattern: "^[0-9]+$" },
          } as never,
        },
      ],
      frozenIdentity: frozenPageIdentity([allocationFor("iin_min")]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("unsupported-catalog-capability");
    }
  });

  it("keeps every vendor and acme member when the predecessor is the vendor successor", async () => {
    const vendor = compileVendorCatalogSuccessor();
    const bytes = new TextEncoder().encode(
      serializeContract(vendor.bundle as unknown as ContractJsonValue),
    );
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: vendor.compiled.aggregateDigest, bytes },
      changeSet: [vendorIntegerChange("iin_min", "Input current minimum")],
      frozenIdentity: {
        ...frozenPageIdentity([vendorAllocationFor("iin_min")], "vendor"),
        releaseVersion: CatalogReleaseVersion("1.2.0"),
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "successor") return;
    const predecessorIds = new Set(
      vendor.bundle.releases
        .find((release) => release.manifest.release.id === vendor.bundle.targetReleaseId)
        ?.documents.map((document) => `${document.kind}:${document.content.id}`) ?? [],
    );
    const { artifact } = result.value;
    const successorIds = new Set(
      artifact.bundle.releases
        .find((release) => release.manifest.release.id === artifact.targetReleaseId)
        ?.documents.map((document) => `${document.kind}:${document.content.id}`) ?? [],
    );
    for (const id of predecessorIds) {
      expect(successorIds.has(id)).toBe(true);
    }
    expect(successorIds.size).toBe(predecessorIds.size + 1);
  });

  it("carries the retired acme subject and alias forward with their tombstones", async () => {
    const vendor = compileVendorCatalogSuccessor();
    const bytes = new TextEncoder().encode(
      serializeContract(vendor.bundle as unknown as ContractJsonValue),
    );
    const predecessorTarget = vendor.bundle.releases.find(
      (release) => release.manifest.release.id === vendor.bundle.targetReleaseId,
    );
    if (!predecessorTarget) throw new Error("vendor successor target missing");
    const retiredAcme = predecessorTarget.documents.find(
      (document) => document.kind === "subject" && document.content.id === "csub_acme_power",
    );
    expect(retiredAcme?.kind).toBe("subject");
    if (retiredAcme?.kind !== "subject") return;
    expect(retiredAcme.content.lifecycle).toBe("retired");

    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: vendor.compiled.aggregateDigest, bytes },
      changeSet: [vendorIntegerChange("iin_min", "Input current minimum")],
      frozenIdentity: {
        ...frozenPageIdentity([vendorAllocationFor("iin_min")], "vendor"),
        releaseVersion: CatalogReleaseVersion("1.2.0"),
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "successor") return;
    const { artifact } = result.value;
    const successorTarget = artifact.bundle.releases.find(
      (release) => release.manifest.release.id === artifact.targetReleaseId,
    );
    if (!successorTarget) throw new Error("built successor target missing");
    const carriedSubject = successorTarget.documents.find(
      (document) => document.kind === "subject" && document.content.id === "csub_acme_power",
    );
    const carriedAlias = successorTarget.documents.find(
      (document) => document.kind === "alias" && document.content.id === "cali_acme_power_v1",
    );
    expect(carriedSubject?.kind).toBe("subject");
    expect(carriedAlias?.kind).toBe("alias");
    if (carriedSubject?.kind !== "subject" || carriedAlias?.kind !== "alias") return;
    expect(carriedSubject.content.lifecycle).toBe("retired");
    expect(carriedAlias.content.lifecycle).toBe("retired");
    expect(carriedSubject.content.tombstone).toEqual(retiredAcme.content.tombstone);
    expect(carriedSubject.content.tombstone?.successorId).toBeUndefined();
  });

  it("refuses to mint a definition under the retired acme subject", async () => {
    const vendor = compileVendorCatalogSuccessor();
    const bytes = new TextEncoder().encode(
      serializeContract(vendor.bundle as unknown as ContractJsonValue),
    );
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: vendor.compiled.aggregateDigest, bytes },
      changeSet: [pageIntegerChange("iin_min", "Input current minimum")],
      frozenIdentity: {
        ...frozenPageIdentity([allocationFor("iin_min")], "vendor"),
        releaseVersion: CatalogReleaseVersion("1.2.0"),
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toEqual({ kind: "subject-not-active", subjectId: "csub_acme_power" });
    }
  });

  it.each([
    ["revise-definition", false],
    ["revise-definition", true],
    ["retire-definition", false],
    ["restore-definition", false],
  ] as const)("refuses %s under a retired owner, including unchanged content=%s", async (op, unchanged) => {
    const vendor = compileVendorCatalogSuccessor();
    const target = vendor.bundle.releases.find((release) => release.manifest.release.id === vendor.bundle.targetReleaseId)!;
    const definition = target.documents.find((document) => document.kind === "definition" && document.content.id === "pdef_acme_power_iin_max");
    if (definition?.kind !== "definition") throw new Error("acme definition missing");
    const revision = definition.content.revision;
    const result = await buildCompleteSuccessor({
      predecessorArtifact: {
        digest: vendor.compiled.aggregateDigest,
        bytes: new TextEncoder().encode(serializeContract(vendor.bundle as unknown as ContractJsonValue)),
      },
      productPath: "m2-core",
      changeSet: [{
        op,
        definitionId: definition.content.id,
        class: "documentation",
        content: {
          displayName: revision.displayName,
          documentation: unchanged ? revision.documentation : `${revision.documentation} Updated.`,
          valueSchema: revision.valueSchema as ReturnType<typeof integerContent>["valueSchema"],
          ...(revision.unit !== undefined ? { unit: revision.unit } : {}),
        },
      }],
      frozenIdentity: {
        ...frozenPageIdentity([allocationForRevision("iin_max", revision.number + 1)], "retired-owner"),
        releaseVersion: CatalogReleaseVersion("1.2.0"),
      },
    });
    expect(result).toEqual({ ok: false, error: { kind: "subject-not-active", subjectId: "csub_acme_power" } });
  });

  it("rejects M2 ops on the default M1 product path", async () => {
    const predecessor = firstAcmePredecessor();
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      changeSet: [
        {
          op: "revise-definition",
          definitionId: "pdef_acme_power_iin_max",
          class: "documentation",
          content: integerContent("Input current limit", "Changed docs."),
        },
      ],
      frozenIdentity: frozenPageIdentity([]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toEqual({ kind: "unsupported-change-op", op: "revise-definition" });
    }
  });

  it("removes explicitly cleared optional content in a new revision without changing history", async () => {
    const predecessor = firstAcmePredecessor();
    const populated = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      productPath: "m2-core",
      changeSet: [{
        op: "revise-definition",
        definitionId: "pdef_acme_power_iin_max",
        class: "documentation",
        content: {
          ...integerContent("Input current limit", "Maximum accepted input current."),
          description: "Optional current description",
          examples: [100, 200],
        },
      }],
      frozenIdentity: frozenPageIdentity([allocationForRevision("iin_max", 2)], "populated"),
    });
    expect(populated.ok).toBe(true);
    if (!populated.ok || populated.value.kind !== "successor") return;
    const populatedArtifact = populated.value.artifact;
    const result = await buildCompleteSuccessor({
      predecessorArtifact: {
        digest: populatedArtifact.artifactDigest,
        bytes: new TextEncoder().encode(serializeContract(populatedArtifact.bundle as unknown as ContractJsonValue)),
      },
      productPath: "m2-core",
      changeSet: [{
        op: "revise-definition",
        definitionId: "pdef_acme_power_iin_max",
        class: "semantic",
        content: {
          displayName: "Input current limit",
          documentation: "Maximum accepted input current.",
          unit: null,
          examples: null,
          description: null,
          valueSchema: { type: "integer", minimum: 0 },
        },
      }],
      frozenIdentity: frozenPageIdentity([allocationForRevision("iin_max", 3)], "cleared", "1.2.0"),
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "successor") return;
    const { artifact } = result.value;
    const historical = artifact.bundle.releases.find((release) => release.manifest.release.id === predecessor.first.manifest.release.id);
    expect(historical).toEqual(predecessor.first);
    expect(artifact.bundle.releases.find((release) => release.manifest.release.id === populatedArtifact.targetReleaseId))
      .toEqual(populatedArtifact.bundle.releases.find((release) => release.manifest.release.id === populatedArtifact.targetReleaseId));
    const target = artifact.bundle.releases.find((release) => release.manifest.release.id === artifact.targetReleaseId);
    const definition = target?.documents.find((document) => document.kind === "definition" && document.content.id === "pdef_acme_power_iin_max");
    expect(definition?.kind).toBe("definition");
    if (definition?.kind !== "definition") return;
    expect(definition.content.revision).toMatchObject({ id: "drev_acme_power_iin_max_3", number: 3 });
    expect(definition.content.revision).not.toHaveProperty("unit");
    expect(definition.content.revision).not.toHaveProperty("examples");
    expect(definition.content.revision).not.toHaveProperty("description");
    const otherDefinitions = target?.documents.filter((document) => document.kind === "definition" && document.content.id !== "pdef_acme_power_iin_max");
    expect(otherDefinitions).toEqual(predecessor.first.documents.filter((document) => document.kind === "definition" && document.content.id !== "pdef_acme_power_iin_max"));
    const noop = await buildCompleteSuccessor({
      predecessorArtifact: {
        digest: artifact.artifactDigest,
        bytes: new TextEncoder().encode(serializeContract(artifact.bundle as unknown as ContractJsonValue)),
      },
      productPath: "m2-core",
      changeSet: [{
        op: "revise-definition",
        definitionId: "pdef_acme_power_iin_max",
        class: "semantic",
        content: {
          displayName: "Input current limit",
          documentation: "Maximum accepted input current.",
          valueSchema: { type: "integer", minimum: 0 },
          unit: null, examples: null, description: null,
        },
      }],
      frozenIdentity: frozenPageIdentity([], "noop-clear", "1.3.0"),
    });
    expect(noop.ok && noop.value.kind).toBe("noop-revise");
  });

  it("returns a typed no-op revise after verifying the predecessor", async () => {
    const predecessor = firstAcmePredecessor();
    const existing = predecessor.first.documents.find(
      (document) => document.kind === "definition" && document.content.id === "pdef_acme_power_iin_max",
    );
    if (existing?.kind !== "definition") throw new Error("fixture definition missing");
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      productPath: "m2-core",
      changeSet: [
        {
          op: "revise-definition",
          definitionId: "pdef_acme_power_iin_max",
          class: "documentation",
          content: {
            displayName: existing.content.revision.displayName,
            documentation: existing.content.revision.documentation,
            unit: "mA",
            valueSchema: { type: "integer", minimum: 0 },
          },
        },
      ],
      frozenIdentity: frozenPageIdentity([]),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      kind: "noop-revise",
      definitionId: "pdef_acme_power_iin_max",
      revisionId: existing.content.revision.id,
    });
  });

  it("rejects any productPath other than m1 or m2-core", async () => {
    const predecessor = firstAcmePredecessor();
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      changeSet: [pageIntegerChange("iin_min", "Input current minimum")],
      frozenIdentity: frozenPageIdentity([allocationFor("iin_min")], "path"),
      // @ts-expect-error Deliberately invalid input exercises runtime validation.
      productPath: "m2",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toEqual({
        kind: "invalid-input",
        reason: "productPath must be m1 or m2-core",
      });
    }
  });

  it("passes nested propertyKey to S0-ID without string coercion", async () => {
    const predecessor = firstAcmePredecessor();
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      productPath: "m2-core",
      changeSet: [
        {
          op: "create-subject-with-definitions",
          kind: "driver",
          canonicalKey: "driver:acme,aux",
          selector: { kind: "driver-compatible", value: "acme,aux" },
          nature: "physical-device",
          cardinality: "multiple",
          definitions: [
            {
              propertyKey: 123 as unknown as string,
              content: integerContent("Nested", "Nested current."),
            },
          ],
        },
      ],
      frozenIdentity: {
        ...frozenPageIdentity(
          [
            {
              subjectId: "csub_acme_aux",
              propertyKey: "123",
              definitionId: "pdef_acme_aux_123",
              revisionId: "drev_acme_aux_123_1",
            },
          ],
          "nested",
        ),
        subjects: [{ canonicalKey: "driver:acme,aux", subjectId: "csub_acme_aux" }],
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatchObject({
        kind: "invalid-property-key",
        reason: "not-string",
      });
    }
  });

  it("mints exactly one documentation revision and keeps other identities", async () => {
    const predecessor = firstAcmePredecessor();
    const existing = predecessor.first.documents.find(
      (document) => document.kind === "definition" && document.content.id === "pdef_acme_power_iin_max",
    );
    if (existing?.kind !== "definition") throw new Error("fixture definition missing");
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      productPath: "m2-core",
      changeSet: [
        {
          op: "revise-definition",
          definitionId: "pdef_acme_power_iin_max",
          class: "documentation",
          content: {
            displayName: existing.content.revision.displayName,
            documentation: "Updated documentation for the current limit.",
            unit: "mA",
            valueSchema: { type: "integer", minimum: 0 },
          },
        },
      ],
      frozenIdentity: frozenPageIdentity(
        [
          {
            subjectId: "csub_acme_power",
            propertyKey: "iin_max",
            definitionId: "pdef_acme_power_iin_max",
            revisionId: "drev_acme_power_iin_max_2",
          },
        ],
        "docs",
      ),
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "successor") return;
    const { artifact } = result.value;
    const target = artifact.bundle.releases.find(
      (release) => release.manifest.release.id === artifact.targetReleaseId,
    );
    expect(target).toBeDefined();
    if (!target) return;
    const revised = target.documents.find(
      (document) => document.kind === "definition" && document.content.id === "pdef_acme_power_iin_max",
    );
    expect(revised?.kind).toBe("definition");
    if (revised?.kind !== "definition") return;
    expect(revised.content.id).toBe("pdef_acme_power_iin_max");
    expect(revised.content.revision.id).toBe("drev_acme_power_iin_max_2");
    expect(revised.content.revision.number).toBe(2);
    expect(revised.content.revision.documentation).toBe(
      "Updated documentation for the current limit.",
    );
    const predecessorIds = predecessor.first.documents
      .map((document) => `${document.kind}:${document.content.id}`)
      .sort();
    const successorIds = target.documents
      .map((document) => `${document.kind}:${document.content.id}`)
      .sort();
    expect(successorIds).toEqual(predecessorIds);
    expect(result.value.impact.definitions.added).toEqual([]);
    expect(result.value.impact.definitions.changed).toEqual([
      {
        definitionId: "pdef_acme_power_iin_max",
        subjectId: "csub_acme_power",
        propertyKey: "iin_max",
        revisionId: "drev_acme_power_iin_max_2",
        previousRevisionId: "drev_acme_power_iin_max_1",
        contentClass: "documentation",
        requestedClass: "documentation",
      },
    ]);
  });

  it("confirms documentation class from persisted content and records the client intent", async () => {
    const predecessor = firstAcmePredecessor();
    const existing = predecessor.first.documents.find(
      (document) => document.kind === "definition" && document.content.id === "pdef_acme_power_iin_max",
    );
    if (existing?.kind !== "definition") throw new Error("fixture definition missing");
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      productPath: "m2-core",
      changeSet: [
        {
          op: "revise-definition",
          definitionId: "pdef_acme_power_iin_max",
          class: "documentation",
          content: {
            displayName: existing.content.revision.displayName,
            documentation: "Updated documentation for the current limit.",
            unit: "mA",
            valueSchema: { type: "integer", minimum: 0 },
          },
        },
      ],
      frozenIdentity: frozenPageIdentity(
        [
          {
            subjectId: "csub_acme_power",
            propertyKey: "iin_max",
            definitionId: "pdef_acme_power_iin_max",
            revisionId: "drev_acme_power_iin_max_2",
          },
        ],
        "docs-class",
      ),
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "successor") return;
    expect(result.value.impact.definitions.changed).toEqual([
      {
        definitionId: "pdef_acme_power_iin_max",
        subjectId: "csub_acme_power",
        propertyKey: "iin_max",
        revisionId: "drev_acme_power_iin_max_2",
        previousRevisionId: "drev_acme_power_iin_max_1",
        contentClass: "documentation",
        requestedClass: "documentation",
      },
    ]);
  });

  it("does not confirm a documentation class when unit or schema actually change", async () => {
    const predecessor = firstAcmePredecessor();
    const existing = predecessor.first.documents.find(
      (document) => document.kind === "definition" && document.content.id === "pdef_acme_power_iin_max",
    );
    if (existing?.kind !== "definition") throw new Error("fixture definition missing");
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      productPath: "m2-core",
      changeSet: [
        {
          op: "revise-definition",
          definitionId: "pdef_acme_power_iin_max",
          class: "documentation",
          content: {
            displayName: existing.content.revision.displayName,
            documentation: existing.content.revision.documentation,
            unit: "mV",
            valueSchema: { type: "integer", minimum: 0, maximum: 5000 },
          },
        },
      ],
      frozenIdentity: frozenPageIdentity(
        [
          {
            subjectId: "csub_acme_power",
            propertyKey: "iin_max",
            definitionId: "pdef_acme_power_iin_max",
            revisionId: "drev_acme_power_iin_max_2",
          },
        ],
        "fake-doc",
      ),
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "successor") return;
    expect(result.value.impact.definitions.changed[0]).toMatchObject({
      contentClass: "semantic",
      requestedClass: "documentation",
    });
    expect(result.value.impact.existingContractsTighten).toBe(true);
  });

  it("rejects nested create-subject definitions that carry a published subjectId", async () => {
    const predecessor = firstAcmePredecessor();
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      productPath: "m2-core",
      changeSet: [
        {
          op: "create-subject-with-definitions",
          kind: "driver",
          canonicalKey: "driver:acme,aux",
          selector: { kind: "driver-compatible", value: "acme,aux" },
          nature: "physical-device",
          cardinality: "multiple",
          definitions: [
            {
              subjectId: "csub_acme_power",
              propertyKey: "vbat",
              content: integerContent("Aux battery", "Auxiliary battery voltage."),
            } as never,
          ],
        },
      ],
      frozenIdentity: {
        ...frozenPageIdentity(
          [
            {
              subjectId: "csub_acme_aux",
              propertyKey: "vbat",
              definitionId: "pdef_acme_aux_vbat",
              revisionId: "drev_acme_aux_vbat_1",
            },
          ],
          "nested-id",
        ),
        subjects: [{ canonicalKey: "driver:acme,aux", subjectId: "csub_acme_aux" }],
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatchObject({
        kind: "unsupported-catalog-capability",
        detail: "unknown-field",
      });
    }
  });

  it("rejects a driver without a closed nature/cardinality and a node-type with a new family", async () => {
    const predecessor = firstAcmePredecessor();
    const missingNature = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      productPath: "m2-core",
      changeSet: [
        {
          op: "create-subject-with-definitions",
          kind: "driver",
          canonicalKey: "driver:acme,aux",
          selector: { kind: "driver-compatible", value: "acme,aux" },
          definitions: [
            {
              propertyKey: "vbat",
              content: integerContent("Aux battery", "Auxiliary battery voltage."),
            },
          ],
        },
      ],
      frozenIdentity: {
        ...frozenPageIdentity(
          [
            {
              subjectId: "csub_acme_aux",
              propertyKey: "vbat",
              definitionId: "pdef_acme_aux_vbat",
              revisionId: "drev_acme_aux_vbat_1",
            },
          ],
          "no-nat",
        ),
        subjects: [{ canonicalKey: "driver:acme,aux", subjectId: "csub_acme_aux" }],
      },
    });
    expect(missingNature.ok).toBe(false);
    if (!missingNature.ok) {
      expect(missingNature.error).toMatchObject({
        kind: "invalid-input",
        reason: "driver nature and cardinality are required",
      });
    }

    const nodeFamily = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      productPath: "m2-core",
      changeSet: [
        {
          op: "create-subject-with-definitions",
          kind: "node-type",
          canonicalKey: "node-type:aux-node",
          selector: { kind: "node-type-name", value: "aux-node" },
          family: "invented",
          definitions: [
            {
              propertyKey: "status",
              content: integerContent("Status", "Node status."),
            },
          ],
        } as never,
      ],
      frozenIdentity: {
        ...frozenPageIdentity(
          [
            {
              subjectId: "csub_aux_node",
              propertyKey: "status",
              definitionId: "pdef_aux_node_status",
              revisionId: "drev_aux_node_status_1",
            },
          ],
          "fam",
        ),
        subjects: [{ canonicalKey: "node-type:aux-node", subjectId: "csub_aux_node" }],
      },
    });
    expect(nodeFamily.ok).toBe(false);
    if (!nodeFamily.ok) {
      expect(nodeFamily.error.kind).toBe("unsupported-catalog-capability");
    }
  });

  it("rejects selector and canonical-key reuse without last-wins", async () => {
    const predecessor = firstAcmePredecessor();
    const selectorReuse = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      productPath: "m2-core",
      changeSet: [
        {
          op: "create-subject-with-definitions",
          kind: "driver",
          canonicalKey: "driver:acme,other",
          selector: { kind: "driver-compatible", value: "acme,power" },
          nature: "physical-device",
          cardinality: "multiple",
          definitions: [
            {
              propertyKey: "vbat",
              content: integerContent("Other battery", "Colliding selector."),
            },
          ],
        },
      ],
      frozenIdentity: {
        ...frozenPageIdentity(
          [
            {
              subjectId: "csub_acme_other",
              propertyKey: "vbat",
              definitionId: "pdef_acme_other_vbat",
              revisionId: "drev_acme_other_vbat_1",
            },
          ],
          "sel",
        ),
        subjects: [{ canonicalKey: "driver:acme,other", subjectId: "csub_acme_other" }],
      },
    });
    expect(selectorReuse.ok).toBe(false);
    if (!selectorReuse.ok) {
      expect(selectorReuse.error).toMatchObject({
        kind: "conflict",
        reason: "duplicate-selector",
      });
    }

    const keyReuse = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      productPath: "m2-core",
      changeSet: [
        {
          op: "create-subject-with-definitions",
          kind: "driver",
          canonicalKey: "driver:acme,power",
          selector: { kind: "driver-compatible", value: "acme,aux" },
          nature: "physical-device",
          cardinality: "multiple",
          definitions: [
            {
              propertyKey: "vbat",
              content: integerContent("Power alias", "Colliding canonical key."),
            },
          ],
        },
      ],
      frozenIdentity: {
        ...frozenPageIdentity(
          [
            {
              subjectId: "csub_acme_dup",
              propertyKey: "vbat",
              definitionId: "pdef_acme_dup_vbat",
              revisionId: "drev_acme_dup_vbat_1",
            },
          ],
          "key",
        ),
        subjects: [{ canonicalKey: "driver:acme,power", subjectId: "csub_acme_dup" }],
      },
    });
    expect(keyReuse.ok).toBe(false);
    if (!keyReuse.ok) {
      expect(keyReuse.error).toMatchObject({
        kind: "conflict",
        reason: "duplicate-canonical-key",
      });
    }
  });

  it("reports matcher and fallback impact for a new driver without a riskClass field", async () => {
    const predecessor = firstAcmePredecessor();
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      productPath: "m2-core",
      changeSet: [
        {
          op: "create-subject-with-definitions",
          kind: "driver",
          canonicalKey: "driver:acme,aux",
          selector: { kind: "driver-compatible", value: "acme,aux" },
          nature: "physical-device",
          cardinality: "multiple",
          definitions: [
            {
              propertyKey: "vbat",
              content: integerContent("Aux battery", "Auxiliary battery voltage."),
            },
          ],
        },
      ],
      frozenIdentity: {
        ...frozenPageIdentity(
          [
            {
              subjectId: "csub_acme_aux",
              propertyKey: "vbat",
              definitionId: "pdef_acme_aux_vbat",
              revisionId: "drev_acme_aux_vbat_1",
            },
          ],
          "drv",
        ),
        subjects: [{ canonicalKey: "driver:acme,aux", subjectId: "csub_acme_aux" }],
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "successor") return;
    expect(result.value.impact.matcher.fallbackImpact).toBe(true);
    expect(result.value.impact.selectors.added).toContain("acme,aux");
    expect(result.value.impact.subjects.added).toContain("csub_acme_aux");
    expect("riskClass" in result.value.candidate).toBe(false);
    expect("riskClass" in result.value.candidate.identityAllocation).toBe(false);
    expect(result.value.candidate.identityAllocation.impactSummary).toEqual({
      addedDefinitionCount: 1,
      changedDefinitionCount: 0,
      addedSubjectCount: 1,
      addedSubjectIds: ["csub_acme_aux"],
    });
    expect(result.value.candidate.identityAllocation.subjects).toEqual([
      { canonicalKey: "driver:acme,aux", subjectId: "csub_acme_aux" },
    ]);
  });

  it("renames a configuration-schema subject and carries its two integer definitions through m2-core", async () => {
    const predecessor = firstAcmePredecessor();
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      productPath: "m2-core",
      changeSet: [
        {
          op: "create-subject-with-definitions",
          kind: "configuration-schema",
          canonicalKey: "wiseeff.power-config",
          selector: { kind: "configuration-schema-id", value: "wiseeff.power-config" },
          definitions: [
            {
              propertyKey: "charger.cv.limitMv",
              content: {
                displayName: "Charge voltage limit",
                documentation:
                  "恒压阶段的充电电压上限。用于控制电池进入恒压补电时的目标电压，决定补电效率与热负荷上限。",
                unit: "mV",
                valueSchema: { type: "integer", minimum: 4200, maximum: 4500 },
                examples: [4300],
              },
            },
            {
              propertyKey: "battery.thermal.targetTempC",
              content: {
                displayName: "Battery thermal target",
                documentation:
                  "电池热管理目标温度。用于充电与放电过程中的热约束，避免过热降额过晚。",
                unit: "°C",
                valueSchema: { type: "integer", minimum: 30, maximum: 42 },
                examples: [36],
              },
            },
          ],
        },
      ],
      frozenIdentity: {
        ...frozenPageIdentity(
          [
            {
              subjectId: "csub_wiseeff_power_config",
              propertyKey: "charger.cv.limitMv",
              definitionId: "pdef_power_config_cv_limit",
              revisionId: "drev_power_config_cv_limit_1",
            },
            {
              subjectId: "csub_wiseeff_power_config",
              propertyKey: "battery.thermal.targetTempC",
              definitionId: "pdef_power_config_thermal_target",
              revisionId: "drev_power_config_thermal_target_1",
            },
          ],
          "cfg-schema",
        ),
        subjects: [
          { canonicalKey: "wiseeff.power-config", subjectId: "csub_wiseeff_power_config" },
        ],
      },
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok || result.value.kind !== "successor") return;
    const { artifact } = result.value;
    const target = artifact.bundle.releases.find(
      (release) => release.manifest.release.id === artifact.targetReleaseId,
    );
    expect(target).toBeDefined();
    if (!target) return;
    const subject = target.documents.find(
      (document) => document.kind === "subject" && document.content.id === "csub_wiseeff_power_config",
    );
    expect(subject).toMatchObject({
      kind: "subject",
      content: {
        id: "csub_wiseeff_power_config",
        kind: "configuration-schema",
        canonicalKey: "wiseeff.power-config",
        selector: { kind: "configuration-schema-id", value: "wiseeff.power-config" },
      },
    });
    const keys = target.documents
      .filter(
        (document) =>
          document.kind === "definition" && document.content.subjectId === "csub_wiseeff_power_config",
      )
      .map((document) => document.kind === "definition" && document.content.propertyKey);
    expect(keys.sort()).toEqual(["battery.thermal.targetTempC", "charger.cv.limitMv"]);
    const predecessorSubjects = predecessor.first.documents.filter(
      (document) => document.kind === "subject",
    );
    for (const previous of predecessorSubjects) {
      const current = target.documents.find(
        (document) => document.kind === "subject" && document.content.id === previous.content.id,
      );
      expect(current?.content).toEqual(previous.content);
    }
    const renamed = await buildCompleteSuccessor({
      productPath: "m2-core",
      predecessorArtifact: { digest: artifact.artifactDigest, bytes: artifact.artifactBytes },
      changeSet: [{ op: "rename-subject", subjectId: "csub_wiseeff_power_config",
        selector: "wiseeff/charging/power-configuration", keepOldAlias: true }],
      frozenIdentity: frozenPageIdentity([], "cfg-renamed", "1.2.0"),
    });
    if (!renamed.ok || renamed.value.kind !== "successor") throw new Error(JSON.stringify(renamed));
    expect(renamed.value.impact.definitions.changed).toEqual([]);
    expect(renamed.value.artifact.bundle.releases.at(-1)?.documents).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "alias", content: expect.objectContaining({
        normalizedSelector: "wiseeff.power-config", subjectId: "csub_wiseeff_power_config",
      }) }),
    ]));
  });

  it("admits 1024 change-set ops on v4 and refuses 1025", async () => {
    const predecessor = firstAcmePredecessor();
    const atLimit = Array.from({ length: 1024 }, (_, index) =>
      pageIntegerChange(`page_${index}`, `Page ${index}`),
    );
    const admitted = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      changeSet: atLimit,
      frozenIdentity: frozenPageIdentity(
        atLimit.map((change) => allocationFor(change.propertyKey)),
        "budget-1024",
      ),
    });
    expect(admitted.ok, JSON.stringify(admitted)).toBe(true);

    const overLimit = Array.from({ length: 1025 }, (_, index) =>
      pageIntegerChange(`over_${index}`, `Over ${index}`),
    );
    const refused = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      changeSet: overLimit,
      frozenIdentity: frozenPageIdentity(
        overLimit.map((change) => allocationFor(change.propertyKey)),
        "budget-1025",
      ),
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error).toMatchObject({
        kind: "unsupported-catalog-capability",
        detail: "resource-budget-exceeded",
        path: "changeSet",
      });
    }
  });

  it("rejects an incomplete predecessor membership as predecessor-incomplete, not retirement", async () => {
    const bundle = omittedPredecessorAliasBundle();
    const bytes = new TextEncoder().encode(
      serializeContract(bundle as unknown as ContractJsonValue),
    );
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: `sha256:${"c".repeat(64)}`, bytes },
      changeSet: [pageIntegerChange("iin_min", "Input current minimum")],
      frozenIdentity: frozenPageIdentity([allocationFor("iin_min")], "omit"),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("predecessor-incomplete");
      if (result.error.kind === "predecessor-incomplete" && "kind" in result.error.cause) {
        expect(result.error.cause.kind).toBe("invalid-release");
        if (result.error.cause.kind === "invalid-release") {
          expect(
            result.error.cause.violations.some(
              (violation) => violation.code === "membership-omitted",
            ),
          ).toBe(true);
        }
      }
    }
  });

  it("rejects persist on a statement-scoped Queryable without Database.transaction", async () => {
    const predecessor = firstAcmePredecessor();
    const result = await buildCompleteSuccessor({
      predecessorArtifact: { digest: predecessor.digest, bytes: predecessor.bytes },
      changeSet: [pageIntegerChange("iin_min", "Input current minimum")],
      frozenIdentity: frozenPageIdentity([allocationFor("iin_min")], "pool"),
      persist: {
        db: {
          query: async () => ({ rows: [], rowCount: 0 }),
        } as never,
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatchObject({
        kind: "invalid-input",
        reason: "persist requires a session-bound Database.transaction()",
      });
    }
  });
});
