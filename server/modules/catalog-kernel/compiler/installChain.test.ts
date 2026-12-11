import { describe, expect, it } from "vitest";
import { hashContractJson } from "../../parameter-catalog-contract/chunkedSerialization";
import type { ContractJsonValue } from "../../parameter-catalog-contract";
import {
  buildCatalogInstallProof, compileCatalogInstallAppend, compileCatalogRelease,
  INSTALL_CHAIN_COMPILER, INSTALL_CHAIN_SOURCE_FORMAT, isCatalogInstallProof, type CatalogReleaseNode,
} from "./index";
import {
  refreshAuthoritativeSource, refreshReleaseAggregateDigest, reorderCatalogReleaseBundle, validCatalogReleaseBundle,
} from "./__fixtures__/catalogReleaseBundle";
import { sharedSpellingEditOf, SUBJECT_IDENTITY_CORRECTION, SUBJECT_RULES_CORRECTION, TYPED_CHANGESET_SOURCE_PATH } from "./subjectIdentity";

type MutableNode = Parameters<typeof refreshAuthoritativeSource>[0];
const copy = (node: CatalogReleaseNode) => structuredClone(node) as MutableNode;
function successor(base: CatalogReleaseNode, marked = true): MutableNode {
  const node = copy(base);
  const prior = base.manifest.release;
  const sequence = prior.sequence + 1;
  node.manifest.release = {
    ...prior, sequence, id: `crel_step_${sequence}`, version: `3.0.${sequence}`,
    predecessor: { id: prior.id, digest: prior.digest },
  };
  if (marked) node.manifest.toolchain = {
    ...node.manifest.toolchain, compiler: INSTALL_CHAIN_COMPILER, sourceFormat: INSTALL_CHAIN_SOURCE_FORMAT,
  };
  refreshReleaseAggregateDigest(node);
  return node;
}
function compile(releases: readonly CatalogReleaseNode[]) {
  const bundle = { schemaVersion: "1.0.0", targetReleaseId: releases.at(-1)!.manifest.release.id, releases };
  const result = compileCatalogRelease(reorderCatalogReleaseBundle(bundle));
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

function refreshCorrection(node: MutableNode) {
  refreshAuthoritativeSource(node);
  for (const doc of node.documents) doc.source.path = TYPED_CHANGESET_SOURCE_PATH;
  for (const doc of node.manifest.documents) doc.sourcePath = TYPED_CHANGESET_SOURCE_PATH;
  node.manifest.files[0]!.path = node.sources[0]!.path = TYPED_CHANGESET_SOURCE_PATH;
  refreshReleaseAggregateDigest(node);
}

describe("versioned installation chain", () => {
  it("retains the reload compiler contract across historical checkpoints and withdrawal", () => {
    const first = copy(validCatalogReleaseBundle().releases[0]!);
    const history = [first];
    let proof = buildCatalogInstallProof(compile(history));
    expect(proof.hasDtsHotReload).toBeUndefined();
    for (const enabled of [true, false]) {
      const base = history.at(-1)!;
      const next = successor(base);
      const revision = next.documents.find(doc => doc.kind === "definition")!.content.revision;
      revision.number++;
      revision.id = `drev_reload_${revision.number}`;
      if (enabled) revision.supportsDtsHotReload = true;
      else delete revision.supportsDtsHotReload;
      refreshAuthoritativeSource(next);
      const append = compileCatalogInstallAppend(proof, base, next);
      if (!append) throw new Error("install append rejected reload declaration");
      history.push(next);
      proof = buildCatalogInstallProof(compile(history));
      expect(append.proof).toEqual(proof);
      expect(proof.hasDtsHotReload).toBe(true);
      expect(isCatalogInstallProof(proof)).toBe(true);
    }
  });

  it("matches a full install for added drivers and remembers both spellings of a historical identity", () => {
    const first = copy(validCatalogReleaseBundle().releases[0]!);
    const original = first.documents.find(doc => doc.kind === "subject")!;
    original.content.canonicalKey = "driver:sample,legacy-key";
    refreshAuthoritativeSource(first);
    const renamed = successor(first);
    const changed = renamed.documents.find(doc => doc.kind === "subject")!;
    changed.content.selector.value = "sample,renamed";
    changed.content.canonicalKey = "driver:sample,renamed";
    changed.content.selector.provenance = { source: SUBJECT_IDENTITY_CORRECTION, reviewReference: renamed.manifest.release.id };
    refreshCorrection(renamed);
    const proof = buildCatalogInstallProof(compile([first, renamed]));
    expect(proof.driverSpellings).toEqual(expect.arrayContaining(["sample,legacy-key", original.content.selector.value, "sample,renamed"]));
    for (const name of ["sample,new", "sample,legacy-key", original.content.selector.value]) {
      const next = successor(renamed);
      const added = structuredClone(changed);
      added.content.id = "csub_newdriver";
      added.content.selector = { kind: "driver-compatible", value: name, provenance: { source: "typed-changeset" } };
      added.content.canonicalKey = `driver:${name}`;
      next.documents.push(added);
      refreshAuthoritativeSource(next);
      expect(compileCatalogInstallAppend({ ...proof, driverSpellings: undefined }, renamed, next)).toBeNull();
      const warm = compileCatalogInstallAppend(proof, renamed, next);
      const cold = compileCatalogRelease({ schemaVersion: "1.0.0", targetReleaseId: next.manifest.release.id, releases: [first, renamed, next] });
      if (name === "sample,new") {
        if (!warm || !cold.ok) throw new Error("fresh driver rejected");
        expect(warm.newDriverIds).toEqual(["csub_newdriver"]);
        expect(warm.proof).toEqual(buildCatalogInstallProof(cold.value));
        expect(warm.compiled.materializationFingerprint).toBe(cold.value.materializationFingerprint);
      } else {
        expect(warm).toBeNull();
        expect(cold.ok).toBe(false);
      }
    }
  });

  it("matches full replay across certified renames, alias retention, disable, restore and transfer", () => {
    const first = copy(validCatalogReleaseBundle().releases[0]!);
    const secondDriver = structuredClone(first.documents.find(doc => doc.kind === "subject")!);
    secondDriver.content.id = "csub_other_driver";
    secondDriver.content.canonicalKey = "driver:acme,other";
    secondDriver.content.selector.value = "acme,other";
    first.documents.push(secondDriver);
    refreshAuthoritativeSource(first);
    const history = [first];
    let proof = buildCatalogInstallProof(compile(history));
    const keptId = "cali_kept_original";
    for (const op of ["rename-keep", "rename", "disable", "restore", "transfer"]) {
      const base = history.at(-1)!;
      const next = successor(base);
      const provenance = { source: SUBJECT_IDENTITY_CORRECTION, reviewReference: next.manifest.release.id };
      const driver = next.documents.find(doc => doc.kind === "subject" && doc.content.id === "csub_acme_power");
      if (driver?.kind !== "subject") throw new Error("fixture subject missing");
      if (op === "rename-keep" || op === "rename") {
        if (op === "rename-keep") {
          const kept = structuredClone(next.documents.find(doc => doc.kind === "alias")!);
          kept.content.id = keptId;
          kept.content.normalizedSelector = driver.content.selector.value;
          kept.content.selectorProvenance = { ...provenance };
          next.documents.push(kept);
        }
        driver.content.selector.value = op === "rename-keep" ? "acme,renamed" : "acme,renamed-again";
        driver.content.canonicalKey = `driver:${driver.content.selector.value}`;
        driver.content.selector.provenance = provenance;
      } else {
        const alias = next.documents.find(doc => doc.kind === "alias" && doc.content.id === keptId);
        if (alias?.kind !== "alias") throw new Error("fixture retained alias missing");
        alias.content.selectorProvenance = provenance;
        alias.content.lifecycle = op === "disable" ? "retired" : "active";
        alias.content.tombstone = op === "disable" ? { reason: "alias-disabled",
          withdrawnByReleaseId: next.manifest.release.id, previousSelector: alias.content.normalizedSelector } : null;
        if (op === "transfer") alias.content.subjectId = secondDriver.content.id;
      }
      refreshCorrection(next);
      const edit = sharedSpellingEditOf(next);
      expect(edit).toBeDefined();
      expect(compileCatalogInstallAppend(proof, base, next)).toBeNull();
      const unrelated = { ...edit!, subjectId: "csub_unrelated" };
      expect(compileCatalogInstallAppend(proof, base, next, unrelated)).toBeNull();
      const warm = compileCatalogInstallAppend(proof, base, next, edit);
      if (!warm) throw new Error(`eligible identity correction rejected: ${op}`);
      history.push(next);
      const cold = compile(history);
      expect(warm.proof).toEqual(buildCatalogInstallProof(cold));
      expect(warm.compiled.modelReceipt).toEqual(cold.modelReceipt);
      expect(warm.compiled.materializationFingerprint).toBe(cold.materializationFingerprint);
      proof = warm.proof;
    }
  });

  it("matches a complete replay for legacy-to-v2 and v2-to-v2 changes across sequence 10", () => {
    const first = copy(validCatalogReleaseBundle().releases[0]!);
    const firstSubject = first.documents.find(doc => doc.kind === "subject")!;
    firstSubject.content.selector.provenance.source = SUBJECT_RULES_CORRECTION;
    refreshAuthoritativeSource(first);
    const history = [first];
    for (let sequence = 2; sequence < 10; sequence++) {
      const next = successor(history.at(-1)!, false);
      next.documents.find(doc => doc.kind === "subject")!.content.selector.provenance.source = "import-review";
      refreshAuthoritativeSource(next);
      history.push(next);
    }
    const legacy = compile(history);
    expect(legacy.modelReceipt).toBeUndefined();
    expect(legacy.compiledReleaseDigest).toBe(hashContractJson(legacy.model as unknown as ContractJsonValue));
    let proof = buildCatalogInstallProof(legacy);
    for (const sequence of [10, 11]) {
      const base = history.at(-1)!;
      const next = successor(base);
      const revised = next.documents.find(doc => doc.kind === "definition")!;
      revised.content.revision.number++;
      revised.content.revision.id = `drev_step_${sequence}`;
      revised.content.revision.documentation = `Revision from release ${sequence}`;
      if (sequence === 10) revised.content.revision.dtsExamples = ["iin_max = <3>;"];
      else delete revised.content.revision.dtsExamples;
      const added = structuredClone(revised);
      added.content.id = `pdef_extra_${sequence}`;
      added.content.propertyKey = `extra_${sequence}`;
      added.content.revision.matching.sourceProperty = added.content.propertyKey;
      added.content.revision.number = 1;
      added.content.revision.id = `drev_extra_${sequence}`;
      next.documents.push(added);
      refreshAuthoritativeSource(next);
      const warm = compileCatalogInstallAppend(JSON.parse(JSON.stringify(proof)), base, next);
      expect(warm).not.toBeNull();
      if (!warm) throw new Error("eligible successor rejected");
      history.push(next);
      const cold = compile(history);
      const { model, bytes, ...coldPins } = cold;
      const { model: endpoints, versionedSubjectIds, ...warmPins } = warm.compiled;
      expect(warmPins).toEqual(coldPins);
      expect(warm.proof).toEqual(buildCatalogInstallProof(cold));
      expect(isCatalogInstallProof(warm.proof)).toBe(true);
      expect(warm.proof.hasDtsExamples).toBe(true);
      expect(versionedSubjectIds).toEqual([firstSubject.content.id]);
      expect(new Set(warm.newRevisionIds)).toEqual(new Set([added.content.revision.id, revised.content.revision.id]));
      expect(endpoints.releases.map(node => node.release.id)).toEqual([base.manifest.release.id, next.manifest.release.id]);
      expect("bytes" in warm.compiled).toBe(false);
      expect("schemaVersion" in endpoints).toBe(false);
      expect(JSON.parse(bytes)).toEqual(model);
      expect(model.releases).toHaveLength(sequence);
      expect(cold.compiledReleaseDigest).toBe(hashContractJson(cold.modelReceipt as unknown as ContractJsonValue));
      expect(cold.compiledReleaseDigest).not.toBe(hashContractJson(model as unknown as ContractJsonValue));
      proof = warm.proof;
    }
    // Protect the receipt contract from accidental root framing, order or projection changes.
    expect(proof.compiledReleaseDigest).toMatchInlineSnapshot(`"sha256:0113d6184454d768bf353a76b4c4511cd2ae5c24dcbea1e945a358ae207278b3"`);
  });

  it("requires a marked aggregate, source authority, an exact pin and current validation contract", () => {
    const base = validCatalogReleaseBundle().releases[0]!;
    const proof = buildCatalogInstallProof(compile([base]));
    const unmarked = successor(base, false);
    expect(compileCatalogInstallAppend(proof, base, unmarked)).toBeNull();
    unmarked.manifest.toolchain.compiler = INSTALL_CHAIN_COMPILER;
    expect(compileCatalogInstallAppend(proof, base, unmarked)).toBeNull();
    refreshReleaseAggregateDigest(unmarked);
    const legacy = compile([base, unmarked]);
    expect(legacy.modelReceipt).toBeUndefined();
    expect(legacy.compiledReleaseDigest).toBe(hashContractJson(legacy.model as unknown as ContractJsonValue));
    unmarked.manifest.toolchain.sourceFormat = INSTALL_CHAIN_SOURCE_FORMAT;
    expect(compileCatalogInstallAppend(proof, base, unmarked)).toBeNull(); // marker not in the aggregate
    const next = successor(base);
    expect(compileCatalogInstallAppend({ ...proof, releaseId: "wrong" }, base, next)).toBeNull();
    expect(compileCatalogInstallAppend({ ...proof, sourceCompilerFingerprint: "old" }, base, next)).toBeNull();
    expect(compileCatalogInstallAppend(proof, base, {} as CatalogReleaseNode)).toBeNull();
    next.sources[0]!.bytes = "WA==";
    expect(compileCatalogInstallAppend(proof, base, next)).toBeNull();
  });

  it("requires full replay for subject changes and rejects omitted predecessor memberships", () => {
    const base = validCatalogReleaseBundle().releases[0]!;
    const proof = buildCatalogInstallProof(compile([base]));
    const changed = successor(base);
    changed.documents.find(d => d.kind === "subject")!.content.selector.provenance.source = "correction";
    refreshAuthoritativeSource(changed);
    expect(compile([base, changed]).release.id).toBe(changed.manifest.release.id);
    expect(compileCatalogInstallAppend(proof, base, changed)).toBeNull();
    const omitted = successor(base);
    omitted.documents = omitted.documents.filter(d => d.kind !== "definition");
    refreshAuthoritativeSource(omitted);
    expect(compileCatalogInstallAppend(proof, base, omitted)).toBeNull();
  });
});
