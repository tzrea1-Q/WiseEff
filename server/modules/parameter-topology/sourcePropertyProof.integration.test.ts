import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createEphemeralTestDatabase } from "../../testing/testDatabase";
import { createPostgresDatabase, getRootPostgresPool } from "../../shared/database/client";
import type { Queryable } from "../../shared/database/client";
import { makeTestAuthContext } from "../../testing/authContext";
import { createLocalObjectStore } from "../logs/objectStore";
import { loadExactSourceRevisionForProof, lockExactSourceRevisionsForProof } from "../parameter-files/sourceVersion";
import { ingestConfigRevision } from "./ingestService";
import { prepareDtsReviewProof, proveExactDtsProperty, type ExactDtsSourceIdentity } from "./sourcePropertyProof";
import type { ConfigRevisionManifest } from "./types";
import { prepareDtsSources } from "../dts/cppSources";
import { resolveDtsConfigSetAsync } from "../dts/configSetResolver";
import { createDtsToolchainRunner } from "../parameter-files/dtsToolchain";
import { dtsSourceCapacity } from "../../../src/domain/dts/sourceCapacity";

describe("exact DTS source value proof before pin creation", () => {
  let database: Awaited<ReturnType<typeof createEphemeralTestDatabase>>;
  let db: ReturnType<typeof createPostgresDatabase>;
  let directory: string;
  let storage: ReturnType<typeof createLocalObjectStore>;
  let identity: ExactDtsSourceIdentity;
  let pathIdentity: ExactDtsSourceIdentity;
  const organizationId = "org-source-proof", projectId = "project-source-proof", configSetId = "set-source-proof", userId = "user-source-proof";
  const overlay = "/* 🧪 */\n&{/other} { limit = <7>; };\n&charger { /delete-property/ limit; limit = <7>; };\n";

  beforeAll(async () => {
    database = await createEphemeralTestDatabase("exactsourceproof");
    db = createPostgresDatabase(database.url);
    directory = await mkdtemp(join(tmpdir(), "wiseeff-exact-source-proof-"));
    storage = createLocalObjectStore(directory);
    await db.query(`insert into organizations(id,name) values ($1,'Source proof')`, [organizationId]);
    await db.query(`insert into users(id,organization_id,name,title,is_active) values ($1,$2,'Source author','Admin',true)`, [userId,organizationId]);
    await db.query(`insert into projects(id,organization_id,name,code,status) values ($1,$2,'Source proof','SP','initialized')`, [projectId,organizationId]);
    await db.query(`insert into dts_config_set(id,organization_id,project_id,name) values ($1,$2,$3,'Source proof')`, [configSetId,organizationId,projectId]);
    const manifest: ConfigRevisionManifest = { organizationId,projectId,configSetId,entryFile: "board.dts",includeSearchPaths: [],overlayOrder: ["change.dtso"],members: [] };
    for (const [index, file] of [
      { name: "board.dts",content: '/dts-v1/;\n/include/ "base.dtsi";\n/include/ "extra.dtsi";\n/include/ "extra.dtsi";\n',role: "base" as const },
      { name: "base.dtsi",content: "/ { charger: device@0 { limit = <5>; }; other: other { limit = <5>; }; };\n",role: "include" as const },
      { name: "change.dtso",content: overlay,role: "overlay" as const },
      { name: "extra.dtsi",content: '/ { plain { limit = <1 2>; }; };\n',role: "include" as const },
    ].entries()) {
      const fileId = `file-proof-${index}`, fileVersionId = `version-proof-${index}`;
      const object = await storage.put({ organizationId,fileName: file.name,contentType: "text/plain",bytes: Buffer.from(file.content) });
      await db.query(`insert into project_parameter_files(id,organization_id,project_id,file_name,format,config_set_id,config_set_role,config_set_sort_order)
        values ($1,$2,$3,$4,'dts',$5,$6,$7)`, [fileId,organizationId,projectId,file.name,configSetId,file.role,index]);
      await db.query(`insert into project_parameter_file_versions(id,file_id,version_number,storage_key,checksum,size_bytes,parsed_index,origin,created_by_user_id)
        values ($1,$2,1,$3,$4,$5,'{}'::jsonb,'upload',$6)`, [fileVersionId,fileId,object.storageKey,object.checksumSha256,object.fileSizeBytes,userId]);
      await db.query(`update project_parameter_files set current_version_id=$2 where id=$1`, [fileId,fileVersionId]);
      manifest.members.push({ fileId,fileVersionId,fileName: file.name,sourceName: file.name,content: file.content,role: file.role,sortOrder: index });
    }
    const auth = makeTestAuthContext({ userId,organizationId,permissions: ["parameter:view","parameter:edit","parameter:review","admin:access"] });
    const revision = await ingestConfigRevision(db,manifest,auth);
    expect(revision.status).toBe("resolved");
    const rows = (await db.query<{ logicalNodeId: string; nodeOccurrenceId: string; propertyOccurrenceId: string }>(
      `select logical.logical_node_id as "logicalNodeId",effect.node_occurrence_id as "nodeOccurrenceId",effect.property_occurrence_id as "propertyOccurrenceId"
       from dts_occurrence_effects effect join dts_logical_node_revisions logical on logical.id=effect.logical_node_revision_id
       where effect.config_revision_id=$1 and logical.node_locator='/device@0' and effect.property_name='limit'
       order by effect.source_order desc`, [revision.id],
    )).rows;
    identity = { organizationId,projectId,configSetId,configRevisionId: revision.id,fileId: "file-proof-2",fileVersionId: "version-proof-2",propertyName: "limit",...rows[0]! };
    const pathRow=(await db.query<{logicalNodeId:string;nodeOccurrenceId:string;propertyOccurrenceId:string}>(
      `select logical.logical_node_id as "logicalNodeId",effect.node_occurrence_id as "nodeOccurrenceId",effect.property_occurrence_id as "propertyOccurrenceId"
       from dts_occurrence_effects effect join dts_logical_node_revisions logical on logical.id=effect.logical_node_revision_id
       where effect.config_revision_id=$1 and logical.node_locator='/other' and effect.property_name='limit' order by effect.source_order desc`,[revision.id])).rows[0]!;
    pathIdentity={...identity,...pathRow};
    await db.query(`insert into project_parameter_files(id,organization_id,project_id,file_name,format,config_set_id,config_set_role,config_set_sort_order)
      values ('file-proof-unused',$1,$2,'unused.dtsi','dts',$3,'include',4)`, [organizationId,projectId,configSetId]);
    await db.query(`insert into project_parameter_file_versions(id,file_id,version_number,storage_key,checksum,size_bytes,parsed_index,origin,created_by_user_id)
      select 'version-proof-unused','file-proof-unused',1,storage_key,checksum,size_bytes,parsed_index,origin,created_by_user_id
      from project_parameter_file_versions where id='version-proof-3'`);
  }, 60_000);

  afterAll(async () => {
    await db?.close(); await database?.drop();
    if (directory) await rm(directory,{ recursive: true,force: true });
  });

  it("proves the full delete and alias overlay chain without confusing a same-valued sibling or requiring a pin", async () => {
    const proof = await db.transaction(async (tx) => {
      await lockExactSourceRevisionsForProof(tx,[identity]);
      return proveExactDtsProperty(tx,storage,identity);
    });
    expect(proof).toMatchObject({ sourceName: "change.dtso",nodeLocator: "/device@0",fileVersionId: "version-proof-2",sourceSpan: { start: overlay.lastIndexOf("<7>"),end: overlay.lastIndexOf("<7>") + 3 },
      value: { kind: "cells",bits: 32,groups: [[{ kind: "integer",raw: "7",value: "7" }]] } });
  });

  it("proves the actual native path target and exact original property occurrence",async()=>{
    const proof=await db.transaction(async tx=>{
      await lockExactSourceRevisionsForProof(tx,[pathIdentity]);
      return proveExactDtsProperty(tx,storage,pathIdentity);
    });
    expect(proof).toMatchObject({nodeLocator:"/other",sourceName:"change.dtso",fileVersionId:"version-proof-2",
      sourceSpan:{start:overlay.indexOf("<7>"),end:overlay.indexOf("<7>")+3},value:{kind:"cells",groups:[[{value:"7"}]]}});
    expect(overlay.slice(proof.sourceSpan.start,proof.sourceSpan.end)).toBe("<7>");
  });

  it("reads each immutable member once for a review batch and checks each occurrence and transaction", async () => {
    const boundedRead = vi.spyOn(storage, "getBounded");
    const invalid = { code: "CONFLICT", details: { reason: "source-proof-invalid" } };
    try {
      await expect(prepareDtsReviewProof(db, storage, identity)).rejects.toMatchObject(invalid);
      const prepared = await db.transaction(async tx => {
        const prepared = await prepareDtsReviewProof(tx, storage, identity);
        const options = { purpose: "review-evidence" as const, prepared };
        for (const input of [identity, pathIdentity, identity]) {
          const proof = await proveExactDtsProperty(tx, storage, input, options);
          expect(proof.propertyOccurrenceId).toBe(input.propertyOccurrenceId);
        }
        for (const mismatch of [
          { organizationId: "foreign-organization" }, { projectId: "foreign-project" },
          { configSetId: "foreign-set" }, { configRevisionId: "foreign-revision" },
          { fileId: "missing-file" }, { fileVersionId: "missing-version" },
          { propertyOccurrenceId: pathIdentity.propertyOccurrenceId },
        ]) {
          await expect(proveExactDtsProperty(tx, storage, { ...identity, ...mismatch }, options)).rejects.toMatchObject(invalid);
        }
        await expect(proveExactDtsProperty(tx, { ...storage }, identity, options)).rejects.toMatchObject(invalid);
        expect(boundedRead).toHaveBeenCalledTimes(4);
        return prepared;
      });
      await expect(db.transaction(tx => proveExactDtsProperty(tx, storage, identity, {
        purpose: "review-evidence", prepared,
      }))).rejects.toMatchObject(invalid);
      expect(boundedRead).toHaveBeenCalledTimes(4);
    } finally {
      boundedRead.mockRestore();
    }
  });

  it("proves expanded macro values against original occurrences and refuses a stale compiler receipt", async () => {
    const cppSet = "set-native-cpp-proof";
    await db.query("insert into dts_config_set(id,organization_id,project_id,name) values($1,$2,$3,'Native CPP')", [cppSet, organizationId, projectId]);
    const manifest: ConfigRevisionManifest = { organizationId, projectId, configSetId: cppSet, entryFile: "cpp-board.dts", includeSearchPaths: [], overlayOrder: [], members: [],
      defines: { ENABLED: "1" }, declaredBuildInputs: { includeSearchPaths: [], defines: { ENABLED: "1" } } };
    const source = '\uFEFF// 🧪 exact source\r\n#include "cpp-defs.h"\r\n/dts-v1/;\r\n/ { target {\r\n#if ENABLED\r\n limit = <BIT(3)>;\r\n#else\r\n limit = <0>;\r\n#endif\r\n}; };\r\n';
    for (const [index, file] of [{ name: "cpp-board.dts", content: source, role: "base" as const },
      { name: "cpp-defs.h", content: "#define BIT(x) (1U << (x))\n", role: "include" as const }].entries()) {
      const fileId = `cpp-file-${index}`, fileVersionId = `cpp-version-${index}`;
      const object = await storage.put({ organizationId, fileName: file.name, contentType: "text/plain", bytes: Buffer.from(file.content) });
      await db.query("insert into project_parameter_files(id,organization_id,project_id,file_name,format,config_set_id,config_set_role,config_set_sort_order) values($1,$2,$3,$4,'dts',$5,$6,$7)",
        [fileId, organizationId, projectId, file.name, cppSet, file.role, index]);
      await db.query("insert into project_parameter_file_versions(id,file_id,version_number,storage_key,checksum,size_bytes,parsed_index,origin,created_by_user_id) values($1,$2,1,$3,$4,$5,'{}'::jsonb,'upload',$6)",
        [fileVersionId, fileId, object.storageKey, object.checksumSha256, object.fileSizeBytes, userId]);
      await db.query("update project_parameter_files set current_version_id=$2 where id=$1", [fileId, fileVersionId]);
      manifest.members.push({ fileId, fileVersionId, fileName: file.name, content: file.content, role: file.role, sortOrder: index });
    }
    const input = { entryFile: manifest.entryFile, includeSearchPaths: ["."], overlayOrder: manifest.overlayOrder, defines: manifest.defines,
      files: new Map(manifest.members.map(member => [member.fileName, { content: member.content, fileVersionId: `provisional-${member.fileName}` }])) };
    const preparedSources = (await prepareDtsSources(input))!;
    const document = preparedSources.documents.get("cpp-board.dts")!;
    const node = document.document.topLevel[0]!.children.find(child => child.kind === "node" && child.name === "target");
    if (!node || node.kind !== "node") throw new Error("Prepared CPP target is missing");
    const property = node.children.find(child => child.kind === "property" && child.name === "limit");
    if (!property || property.kind !== "property") throw new Error("Prepared CPP value is missing");
    const snapshot = () => JSON.stringify({ ...preparedSources, documents: [...preparedSources.documents], originalDocuments: [...preparedSources.originalDocuments], origin: document.originForSpan(property.span) });
    const frozen = snapshot();
    expect((await resolveDtsConfigSetAsync({ ...input, preparedSources })).diagnostics).toEqual([]);
    expect((await createDtsToolchainRunner().validate({ ...input, preparedSources }, { mode: "release" })).ok).toBe(true);
    const auth = makeTestAuthContext({ userId, organizationId });
    const stale = await ingestConfigRevision(db, manifest, auth, { preparedSources: { ...preparedSources, receipt: { ...preparedSources.receipt, inputDigest: `sha256:${"0".repeat(64)}` } } });
    expect(stale.status).toBe("invalid");
    const revision = await ingestConfigRevision(db, manifest, auth, { preparedSources });
    expect(revision.status).toBe("resolved");
    expect(revision.preprocessing).toMatchObject({ schemaVersion: "dts-cpp/v1", compilerVersion: "14.2.0", defines: { ENABLED: "1" } });
    expect(revision.declaredBuildInputs).toEqual(manifest.declaredBuildInputs);
    const row = (await db.query<{ logicalNodeId: string; nodeOccurrenceId: string; propertyOccurrenceId: string }>(
      `select logical.logical_node_id as "logicalNodeId",effect.node_occurrence_id as "nodeOccurrenceId",effect.property_occurrence_id as "propertyOccurrenceId"
       from dts_occurrence_effects effect join dts_logical_node_revisions logical on logical.id=effect.logical_node_revision_id
       where effect.config_revision_id=$1 and logical.node_locator='/target' and effect.property_name='limit'`, [revision.id])).rows[0]!;
    const cppIdentity = { organizationId, projectId, configSetId: cppSet, configRevisionId: revision.id, fileId: "cpp-file-0", fileVersionId: "cpp-version-0", propertyName: "limit", ...row };
    const proof = await db.transaction(tx => proveExactDtsProperty(tx, storage, cppIdentity));
    expect(proof).toMatchObject({ sourceName: "cpp-board.dts", sourceSpan: { start: source.indexOf("<BIT"), end: source.indexOf("<BIT") + "<BIT(3)>".length },
      fileVersionId: "cpp-version-0", value: { kind: "cells", groups: [[{ value: "8" }]] } });
    const resolvedAgain = await resolveDtsConfigSetAsync({ ...input, preparedSources,
      files: new Map(manifest.members.map(member => [member.fileName, { content: member.content, fileVersionId: member.fileVersionId }])) });
    expect(resolvedAgain.effective.nodesByLocator.get("/target")?.properties.get("limit")?.sourceChain.at(-1)?.origin?.fileVersionId).toBe("cpp-version-0");
    expect(snapshot()).toBe(frozen);
    expect((await db.query<{ raw_text: string; ast_json: unknown }>("select raw_text,ast_json from dts_property_occurrences where id=$1", [row.propertyOccurrenceId])).rows[0])
      .toMatchObject({ raw_text: "<BIT(3)>", ast_json: { kind: "cells", groups: [[{ value: "8" }]] } });
    await expect(db.transaction(async tx => {
      await tx.query("update dts_config_revisions set preprocessing=jsonb_set(preprocessing,'{outputDigest}',to_jsonb($2::text)) where id=$1", [revision.id, `sha256:${"0".repeat(64)}`]);
      return proveExactDtsProperty(tx, storage, cppIdentity);
    })).rejects.toMatchObject({ code: "CONFLICT", details: { reason: "source-proof-invalid" } });
    await expect(db.transaction(async tx => {
      await tx.query("update dts_property_occurrences set raw_text='<BIT(4)>' where id=$1", [row.propertyOccurrenceId]);
      return proveExactDtsProperty(tx, storage, cppIdentity);
    })).rejects.toMatchObject({ code: "CONFLICT", details: { reason: "source-proof-invalid" } });
    await expect(db.transaction(async tx => {
      await tx.query("update dts_property_occurrences set ast_json=jsonb_set(ast_json,'{groups,0,0,value}','\"9\"'::jsonb) where id=$1", [row.propertyOccurrenceId]);
      return proveExactDtsProperty(tx, storage, cppIdentity);
    })).rejects.toMatchObject({ code: "CONFLICT", details: { reason: "source-proof-invalid" } });
  });

  it("refuses an unpinned property row whose value differs from the immutable object", async () => {
    await expect(db.transaction(async (tx) => {
      await lockExactSourceRevisionsForProof(tx,[identity]);
      await tx.query(`update dts_property_occurrences set raw_text='<9>' where id=$1`, [identity.propertyOccurrenceId]);
      return proveExactDtsProperty(tx,storage,identity);
    })).rejects.toMatchObject({ code: "CONFLICT",details: { reason: "source-proof-invalid" } });
    const proof = await db.transaction(async (tx) => {
      await lockExactSourceRevisionsForProof(tx,[identity]);
      return proveExactDtsProperty(tx,storage,identity);
    });
    expect(proof.value).toMatchObject({ kind: "cells",groups: [[{ value: "7" }]] });
  });

  it("allows needs-mapping evidence proof without enabling Binding or write proof", async () => {
    await db.transaction(async (tx) => {
      await lockExactSourceRevisionsForProof(tx,[identity]);
      await tx.query("update dts_config_revisions set status='needs_mapping' where id=$1", [identity.configRevisionId]);
      await expect(proveExactDtsProperty(tx,storage,identity)).rejects.toMatchObject({
        code: "CONFLICT", details: { reason: "source-proof-invalid" },
      });
      const proof = await proveExactDtsProperty(tx,storage,identity,{ purpose: "review-evidence" });
      expect(proof.value).toMatchObject({ kind: "cells",groups: [[{ value: "7" }]] });
      await tx.query("update dts_config_revisions set status='resolved' where id=$1", [identity.configRevisionId]);
    });
  });

  it("reuses one original occurrence for repeated includes and preserves non-scalar cells", async () => {
    const rows = (await db.query<{ logicalNodeId: string; nodeOccurrenceId: string; propertyOccurrenceId: string }>(
      `select logical.logical_node_id as "logicalNodeId",effect.node_occurrence_id as "nodeOccurrenceId",effect.property_occurrence_id as "propertyOccurrenceId"
       from dts_occurrence_effects effect join dts_logical_node_revisions logical on logical.id=effect.logical_node_revision_id
       where effect.config_revision_id=$1 and logical.node_locator='/plain' and effect.property_name='limit' order by effect.source_order`, [identity.configRevisionId],
    )).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]!.propertyOccurrenceId).toBe(rows[1]!.propertyOccurrenceId);
    const repeated = { ...identity,...rows[1]!,fileId: "file-proof-3",fileVersionId: "version-proof-3" };
    const proof = await db.transaction(async (tx) => {
      await lockExactSourceRevisionsForProof(tx,[repeated]);
      return proveExactDtsProperty(tx,storage,repeated);
    });
    expect(proof.value).toMatchObject({ kind: "cells",groups: [[{ value: "1" },{ value: "2" }]] });
  });

  it.each([
    ["missing object", (tx: Queryable) => tx.query(`update project_parameter_file_versions set storage_key='missing-proof-object' where id=$1`,[identity.fileVersionId])],
    ["changed checksum", (tx: Queryable) => tx.query(`update project_parameter_file_versions set checksum=repeat('a',64) where id=$1`,[identity.fileVersionId])],
    ["changed length", (tx: Queryable) => tx.query(`update project_parameter_file_versions set size_bytes=size_bytes+1 where id=$1`,[identity.fileVersionId])],
    ["changed original span", (tx: Queryable) => tx.query(`update dts_property_occurrences set start_offset=start_offset+1 where id=$1`,[identity.propertyOccurrenceId])],
    ["missing delete effect", (tx: Queryable) => tx.query(`update dts_occurrence_effects set property_name='different-property' where config_revision_id=$1 and effect_kind='delete'`,[identity.configRevisionId])],
    ["tied effect order", (tx: Queryable) => tx.query(`update dts_occurrence_effects set source_order=0 where config_revision_id=$1`,[identity.configRevisionId])],
    ["invalid include path metadata", (tx: Queryable) => tx.query(`update dts_config_revisions set include_search_paths='[42]'::jsonb where id=$1`,[identity.configRevisionId])],
    ["invalid overlay path metadata", (tx: Queryable) => tx.query(`update dts_config_revisions set overlay_order='[42]'::jsonb where id=$1`,[identity.configRevisionId])],
  ] as const)("refuses %s and rolls back all attempted changes", async (_label,mutate) => {
    await expect(db.transaction(async (tx) => {
      await lockExactSourceRevisionsForProof(tx,[identity]);
      const mutation = await mutate(tx);
      expect(mutation.rowCount).toBeGreaterThan(0);
      return proveExactDtsProperty(tx,storage,identity);
    })).rejects.toMatchObject({ code: "CONFLICT",details: { reason: "source-proof-invalid" } });
  });

  it("rejects an invalid persisted manifest before reading any source object", async () => {
    const boundedRead = vi.spyOn(storage, "getBounded");
    try {
      await expect(db.transaction(async (tx) => {
        await lockExactSourceRevisionsForProof(tx,[identity]);
        await tx.query(`update dts_config_revisions set overlay_order='[42]'::jsonb where id=$1`, [identity.configRevisionId]);
        return proveExactDtsProperty(tx,storage,identity);
      })).rejects.toMatchObject({ code: "CONFLICT",details: { reason: "source-proof-invalid" } });
      expect(boundedRead).not.toHaveBeenCalled();
    } finally {
      boundedRead.mockRestore();
    }
  });

  it("refuses a foreign project even when every occurrence ID is real", async () => {
    await expect(db.transaction(async (tx) => {
      await lockExactSourceRevisionsForProof(tx,[identity]);
      return proveExactDtsProperty(tx,storage,{ ...identity,projectId: "foreign-project" });
    })).rejects.toMatchObject({ code: "CONFLICT",details: { reason: "source-proof-invalid" } });
  });

  it("rejects control characters in include roots at the shared pre-pin reader", async () => {
    const boundedRead = vi.spyOn(storage, "getBounded");
    try {
      await expect(db.transaction(async (tx) => {
        await tx.query(`update dts_config_revisions set include_search_paths=$2::jsonb where id=$1`,
          [identity.configRevisionId,JSON.stringify([".\u0001"])]);
        return loadExactSourceRevisionForProof(tx,storage,identity);
      })).rejects.toMatchObject({ code: "CONFLICT",details: { reason: "source-proof-invalid" } });
      expect(boundedRead).not.toHaveBeenCalled();
    } finally { boundedRead.mockRestore(); }
  });

  it.each(["validated", "compiled", "pending_approval"])("proves exact source after the legitimate %s transition", async (status) => {
    const rollback = new Error("rollback proof probe");
    await expect(db.transaction(async (tx) => {
      await lockExactSourceRevisionsForProof(tx,[identity]);
      await tx.query(`update dts_config_revisions set status=$2 where id=$1`, [identity.configRevisionId,status]);
      expect((await proveExactDtsProperty(tx,storage,identity)).value).toMatchObject({ kind: "cells",groups: [[{ value: "7" }]] });
      throw rollback;
    })).rejects.toBe(rollback);
  });

  it.each(["draft", "resolving", "needs_mapping", "invalid", "validation_failed"])("refuses pre-pin proof in %s state", async (status) => {
    await expect(db.transaction(async (tx) => {
      await lockExactSourceRevisionsForProof(tx,[identity]);
      await tx.query(`update dts_config_revisions set status=$2 where id=$1`, [identity.configRevisionId,status]);
      return proveExactDtsProperty(tx,storage,identity);
    })).rejects.toMatchObject({ code: "CONFLICT",details: { reason: "source-proof-invalid" } });
  });

  it("allows a real unpinned delete and then refuses its incomplete source chain", async () => {
    await expect(db.transaction(async (tx) => {
      await lockExactSourceRevisionsForProof(tx,[identity]);
      const removed = await tx.query(`delete from dts_occurrence_effects where config_revision_id=$1 and effect_kind='delete' returning id`, [identity.configRevisionId]);
      expect(removed.rowCount).toBe(1);
      return proveExactDtsProperty(tx,storage,identity);
    })).rejects.toMatchObject({ code: "CONFLICT",details: { reason: "source-proof-invalid" } });
  });

  it("refuses a malformed non-target member even when resolution never visits that member", async () => {
    const object = await storage.put({ organizationId,fileName: "unused.dtsi",contentType: "text/plain",bytes: Buffer.from("/ { broken {") });
    await expect(db.transaction(async (tx) => {
      await tx.query(`update project_parameter_file_versions set storage_key=$1,checksum=$2,size_bytes=$3 where id='version-proof-unused'`,
        [object.storageKey,object.checksumSha256,object.fileSizeBytes]);
      await tx.query(`insert into dts_config_revision_members(id,config_revision_id,file_id,file_version_id,role,sort_order,source_name)
        values ('invalid-non-target-proof-member',$1,'file-proof-unused','version-proof-unused','include',4,'unused.dtsi')`, [identity.configRevisionId]);
      await lockExactSourceRevisionsForProof(tx,[identity]);
      return proveExactDtsProperty(tx,storage,identity);
    })).rejects.toMatchObject({ code: "CONFLICT",details: { reason: "source-proof-invalid" } });
  });

  it.each([
    ["missing entry", "entry_file", "missing.dts"],
    ["non-base entry", "entry_file", "base.dtsi"],
    ["missing overlay", "overlay_order", ["missing.dtso"]],
    ["non-overlay member", "overlay_order", ["board.dts"]],
    ["duplicate overlay", "overlay_order", ["change.dtso","change.dtso"]],
    ["escaping include", "include_search_paths", ["../outside"]],
    ["malformed includes", "include_search_paths", [42]],
  ] as const)("rejects %s in the shared reader before object access", async (_label,column,value) => {
    const boundedRead = vi.spyOn(storage,"getBounded");
    try {
      await expect(db.transaction(async (tx) => {
        if (column === "entry_file") {
          await tx.query("update dts_config_revisions set entry_file=$2 where id=$1",[identity.configRevisionId,value]);
        } else if (column === "overlay_order") {
          await tx.query("update dts_config_revisions set overlay_order=$2::jsonb where id=$1",[identity.configRevisionId,JSON.stringify(value)]);
        } else {
          await tx.query("update dts_config_revisions set include_search_paths=$2::jsonb where id=$1",[identity.configRevisionId,JSON.stringify(value)]);
        }
        return loadExactSourceRevisionForProof(tx,storage,identity);
      })).rejects.toMatchObject({ code: "CONFLICT",details: { reason: "source-proof-invalid" } });
      expect(boundedRead).not.toHaveBeenCalled();
    } finally { boundedRead.mockRestore(); }
  });

  it.each([[],["."]])("preserves the stored include roots %j while resolving the same historical source", async (...paths) => {
    const includeSearchPaths = paths as string[];
    const rollback = new Error("rollback include compatibility probe");
    await expect(db.transaction(async (tx) => {
      await tx.query(`update dts_config_revisions set include_search_paths=$2::jsonb where id=$1`,
        [identity.configRevisionId,JSON.stringify(includeSearchPaths)]);
      const source = await loadExactSourceRevisionForProof(tx,storage,identity);
      expect(source.revision.includeSearchPaths).toEqual(includeSearchPaths);
      expect(source.members.find((member) => member.fileVersionId === identity.fileVersionId)?.content).toBe(overlay);
      expect((await proveExactDtsProperty(tx,storage,identity)).value).toMatchObject({ kind: "cells",groups: [[{ value: "7" }]] });
      expect((await tx.query<{include_search_paths:string[]}>(`select include_search_paths from dts_config_revisions where id=$1`,[identity.configRevisionId])).rows[0]?.include_search_paths).toEqual(includeSearchPaths);
      throw rollback;
    })).rejects.toBe(rollback);
  });

  it("reports the explicit proof limit when repeated includes exceed the syntax visit budget", async () => {
    // Duplicate overlays are now refused as malformed manifests. Repeated includes
    // remain legal, so exercise the unchanged resolver budget with a valid manifest.
    const object = await storage.put({ organizationId,fileName: "large-board.dts",contentType: "text/plain",
      bytes: Buffer.from('/dts-v1/;\n' + '/include/ "extra.dtsi";\n'.repeat(100)) });
    // Two shallow include levels keep parsing small while retaining 35,000
    // repeated expansions; this tests the visit budget, not parser throughput.
    const includes = await storage.put({ organizationId,fileName: "many-includes.dtsi",contentType: "text/plain",
      bytes: Buffer.from('/include/ "base.dtsi";\n'.repeat(350)) });
    await expect(db.transaction(async (tx) => {
      await lockExactSourceRevisionsForProof(tx,[identity]);
      await tx.query(`update project_parameter_file_versions set storage_key=$1,checksum=$2,size_bytes=$3 where id='version-proof-0'`,
        [object.storageKey,object.checksumSha256,object.fileSizeBytes]);
      await tx.query(`update project_parameter_file_versions set storage_key=$1,checksum=$2,size_bytes=$3 where id='version-proof-3'`,
        [includes.storageKey,includes.checksumSha256,includes.fileSizeBytes]);
      return proveExactDtsProperty(tx,storage,identity);
    })).rejects.toMatchObject({ code: "CONFLICT",details: { reason: "source-proof-limit" } });
  });

  it("bounds manifest locator metadata before normalization", async () => {
    await expect(db.transaction(async (tx) => {
      await lockExactSourceRevisionsForProof(tx,[identity]);
      await tx.query(`update dts_config_revisions set include_search_paths=jsonb_build_array(repeat('x',8*1024*1024)) where id=$1`, [identity.configRevisionId]);
      return proveExactDtsProperty(tx,storage,identity);
    })).rejects.toMatchObject({ code: "CONFLICT",details: { reason: "source-proof-limit" } });
  });

  it("locks two full revisions independently and counts every over-limit member before reading objects", async () => {
    const rollback = new Error("roll back revision capacity fixture");
    const { maxFiles } = dtsSourceCapacity;
    await expect(db.transaction(async tx => {
      // Four members were created by the base fixture. The last two additions exceed the SQL fetch limit.
      const extras = maxFiles - 4;
      // Keep bulk fixture trigger queries in their declared join order; every provenance check stays active.
      await tx.query("set local jit = off");
      await tx.query("set local join_collapse_limit = 1");
      await tx.query("set local from_collapse_limit = 1");
      await tx.query(`insert into project_parameter_files(id,organization_id,project_id,file_name,format,config_set_id,config_set_role)
        select 'capacity-file-'||i,$1,$2,'part-'||i||'.dtsi','dts',$3,'include' from generate_series(1,$4::int) i`,
        [organizationId,projectId,configSetId,extras + 2]);
      await tx.query(`insert into project_parameter_file_versions(id,file_id,version_number,storage_key,checksum,size_bytes,parsed_index,origin,created_by_user_id)
        select 'capacity-version-'||i,'capacity-file-'||i,1,v.storage_key,v.checksum,v.size_bytes,v.parsed_index,v.origin,v.created_by_user_id
        from project_parameter_file_versions v cross join generate_series(1,$1::int) i where v.id='version-proof-3'`, [extras + 2]);
      const add = (from: number, to: number) => tx.query(`insert into dts_config_revision_members(id,config_revision_id,file_id,file_version_id,source_name,role,sort_order)
        select 'capacity-member-'||i,$1,'capacity-file-'||i,'capacity-version-'||i,'part-'||i||'.dtsi','include',i+4
        from generate_series($2::int,$3::int) i`, [identity.configRevisionId,from,to]);
      await add(1, extras);
      await tx.query(`insert into dts_config_revisions(id,organization_id,project_id,config_set_id,revision_number,status,entry_file)
        values ('capacity-next',$1,$2,$3,2,'resolved','board.dts')`, [organizationId,projectId,configSetId]);
      await tx.query(`insert into dts_config_revision_members(id,config_revision_id,file_id,file_version_id,source_name,role,sort_order)
        select 'next-'||id,'capacity-next',file_id,file_version_id,source_name,role,sort_order from dts_config_revision_members where config_revision_id=$1`,
        [identity.configRevisionId]);
      await tx.query("set local join_collapse_limit = default");
      await tx.query("set local from_collapse_limit = default");
      await tx.query("set local jit = default");
      await lockExactSourceRevisionsForProof(tx,[identity,{...identity,configRevisionId:"capacity-next"}]);
      await expect(lockExactSourceRevisionsForProof(tx,[{ ...identity, projectId:"different-project" }, identity]))
        .rejects.toMatchObject({ code:"CONFLICT", details:{ reason:"source-proof-invalid" } });
      expect((await loadExactSourceRevisionForProof(tx,storage,identity)).members).toHaveLength(maxFiles);
      await add(extras + 1, extras + 2);
      const error = { code:"CONFLICT", message:expect.stringContaining(`${maxFiles + 2} 个文件`), details:{reason:"source-proof-limit"} };
      await expect(lockExactSourceRevisionsForProof(tx,[identity])).rejects.toMatchObject(error);
      await expect(loadExactSourceRevisionForProof(tx,storage,identity)).rejects.toMatchObject(error);
      throw rollback;
    })).rejects.toBe(rollback);
  });

  it("fences unpinned version metadata, member aliases and inserted effects through real PostgreSQL locks", async () => {
    const other = await getRootPostgresPool(db)!.connect();
    try {
      await db.transaction(async (tx) => {
        await lockExactSourceRevisionsForProof(tx,[identity]);
        for (const mutate of [
          () => other.query(`update project_parameter_file_versions set checksum=repeat('a',64) where id=$1`, [identity.fileVersionId]),
          () => other.query(`update dts_config_revision_members set source_name='other.dtso' where config_revision_id=$1 and file_id=$2`, [identity.configRevisionId,identity.fileId]),
          () => other.query(`insert into dts_config_revision_members(id,config_revision_id,file_id,file_version_id,role,sort_order,source_name)
              values ('competing-proof-member',$1,'file-proof-unused','version-proof-unused','include',4,'unused.dtsi')`, [identity.configRevisionId]),
          () => other.query(`insert into dts_occurrence_effects(id,config_revision_id,logical_node_revision_id,property_name,effect_kind,node_occurrence_id,property_occurrence_id,source_order)
              select 'competing-proof-effect',config_revision_id,logical_node_revision_id,property_name,effect_kind,node_occurrence_id,property_occurrence_id,source_order+100
              from dts_occurrence_effects where property_occurrence_id=$1`, [identity.propertyOccurrenceId]),
        ]) {
          await other.query("begin");
          try {
            await other.query("set local lock_timeout='100ms'");
            await expect(mutate()).rejects.toMatchObject({ code: "55P03" });
          } finally { await other.query("rollback"); }
        }
        expect((await proveExactDtsProperty(tx,storage,identity)).value).toMatchObject({ kind: "cells",groups: [[{ value: "7" }]] });
      });
      await other.query("begin");
      try {
        await other.query(`update project_parameter_file_versions set size_bytes=size_bytes where id=$1`, [identity.fileVersionId]);
        await expect(db.transaction((tx) => lockExactSourceRevisionsForProof(tx,[identity])))
          .rejects.toMatchObject({ code: "CONFLICT",details: { reason: "source-proof-busy" } });
      } finally { await other.query("rollback"); }
      await other.query("begin");
      try {
        await other.query(`insert into dts_config_revision_members(id,config_revision_id,file_id,file_version_id,role,sort_order,source_name)
          values ('inflight-proof-member',$1,'file-proof-unused','version-proof-unused','include',4,'unused.dtsi')`, [identity.configRevisionId]);
        await expect(db.transaction((tx) => lockExactSourceRevisionsForProof(tx,[identity])))
          .rejects.toMatchObject({ code: "CONFLICT",details: { reason: "source-proof-busy" } });
      } finally { await other.query("rollback"); }
    } finally { other.release(); }
  });
});
