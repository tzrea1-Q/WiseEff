import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestAuthContext } from "../../testing/authContext";
import { seedCoreGraph } from "../../testing/fixtures";
import { createInMemoryTestDatabase, isTestDatabaseAvailable, type InMemoryTestDatabase } from "../../testing/testDatabase";
import { createUserInvocation, trustedDomainAttribution } from "../auth/trustedInvocation";
import { insertConfigSet } from "./configSetRepository";
import { assertLegacySourceMutationAllowed } from "./repository";
import {
  attachConfigurationMembers, insertInitialFileVersions, insertProjectParameterFiles, insertSharedDtsiSnapshots, prepareSharedSourceBatch,
} from "./initialSourceBatch";

const scope = { organizationId: "org-1", projectId: "project-1", configSetId: "set-1" };
const attribution = trustedDomainAttribution(createUserInvocation(makeTestAuthContext({ organizationId: "org-1", userId: "user-1" })));

function composition(count: number) {
  const files = Array.from({ length: count }, (_, i) => ({ id: `file-${i}`, fileName: `${i}.dtsi`, format: "dts" as const }));
  const versions = files.map((file, i) => ({
    id: `version-${i}`, fileId: file.id, storageKey: `objects/${i}`, checksum: `checksum-${i}`, sizeBytes: 2,
  }));
  const members = versions.map((v, sortOrder) => ({
    fileId: v.fileId, versionId: v.id, role: "misc", sortOrder, previousConfigSetId: null,
  }));
  return { files, versions, members };
}

describe.skipIf(!(await isTestDatabaseAvailable()))("initial project source batches", () => {
  let db: InMemoryTestDatabase;
  beforeEach(async () => {
    db = await createInMemoryTestDatabase();
    await seedCoreGraph(db, {
      organization: { id: scope.organizationId, name: "ChargeLab" },
      users: [{ id: "user-1", name: "Riley", email: "riley@example.com" }],
      projects: [{ id: scope.projectId, name: "Aurora", code: "AUR" }, { id: "project-2", name: "Borealis", code: "BOR" }],
    });
    await insertConfigSet(db, { ...scope, id: scope.configSetId, name: "Board" });
  });
  afterEach(async () => { await db?.rollback(); });

  it("uses bounded SQL round trips while preserving immutable versions, pointers, order and user attribution", async () => {
    const { files, versions, members } = composition(512);
    const queries = vi.spyOn(db, "query");
    try {
      await prepareSharedSourceBatch(db);
      await insertProjectParameterFiles(db, scope, files);
      await insertInitialFileVersions(db, scope, attribution, versions);
      await attachConfigurationMembers(db, scope, members);
      expect(queries.mock.calls.length).toBeLessThanOrEqual(10);
    } finally {
      queries.mockRestore();
    }
    const persisted = await db.query(`
      select f.id, f.file_name, v.id as version, v.storage_key, v.checksum
      from project_parameter_files f join project_parameter_file_versions v on v.file_id=f.id and v.id=f.current_version_id
      where f.organization_id='org-1' and f.project_id='project-1' and f.config_set_id='set-1' and f.config_set_role='misc'
        and v.version_number=1 and v.size_bytes=2 and v.created_by_user_id='user-1' and v.initiator_type='user'
        and v.origin='upload' and v.parsed_index='{}'::jsonb
      order by f.config_set_sort_order`);
    expect(persisted.rows).toEqual(versions.map((v, i) => ({
      id: v.fileId, file_name: files[i]!.fileName, version: v.id, storage_key: v.storageKey, checksum: v.checksum,
    })));
  });

  it("rechecks the owning organization's locked status on every insert, including indirect version ownership", async () => {
    const { files, versions } = composition(2);
    await insertProjectParameterFiles(db, scope, [files[0]!]);
    await db.query("update organizations set status='suspended' where id=$1", [scope.organizationId]);
    await expect(db.transaction(tx => insertProjectParameterFiles(tx, scope, [files[1]!])))
      .rejects.toMatchObject({ code: "55000", message: "Organization is suspended" });
    await expect(db.transaction(tx => insertInitialFileVersions(tx, scope, attribution, [versions[0]!])))
      .rejects.toMatchObject({ code: "55000", message: "Organization is suspended" });
    await db.query("update organizations set status='active' where id=$1", [scope.organizationId]);
    await insertProjectParameterFiles(db, scope, [files[1]!]);
    await insertInitialFileVersions(db, scope, attribution, versions);
  });

  it("rolls back all rows if one project, version or membership no longer matches", async () => {
    const { files, versions, members } = composition(2);
    await insertProjectParameterFiles(db, scope, files);
    await expect(db.transaction(tx => insertInitialFileVersions(tx, { ...scope, projectId: "project-2" }, attribution, versions)))
      .rejects.toMatchObject({ code: "CONFLICT" });
    await insertInitialFileVersions(db, scope, attribution, versions);
    await expect(db.transaction(tx => insertInitialFileVersions(tx, scope, attribution, versions)))
      .rejects.toMatchObject({ code: "CONFLICT" });
    for (const bad of [{ versionId: "changed" }, { previousConfigSetId: "set-1" }]) {
      await expect(db.transaction(tx => attachConfigurationMembers(tx, scope, [members[0]!, { ...members[1]!, ...bad }])))
        .rejects.toMatchObject({ code: "CONFLICT" });
      expect((await db.query("select id from project_parameter_files where config_set_id='set-1'")).rows).toHaveLength(0);
    }
  });

  it("enforces published source provenance for every row and refuses later writes to a shared member", async () => {
    const { files, versions, members } = composition(2);
    await insertProjectParameterFiles(db, scope, files);
    await insertInitialFileVersions(db, scope, attribution, versions);
    await attachConfigurationMembers(db, scope, members);
    await db.query("insert into shared_dtsi_resources(id,organization_id,name) values('res','org-1','Common')");
    await db.query("insert into shared_dtsi_members(id,resource_id,organization_id) values('m0','res','org-1'),('m1','res','org-1')");
    await db.query(`insert into shared_dtsi_revisions(id,resource_id,organization_id,version,name,draft_revision,change_description,manifest,digest,created_by_user_id)
      values('rev','res','org-1',1,'Common',1,'Initial','{}','digest','user-1')`);
    await db.query(`insert into shared_dtsi_revision_members(revision_id,member_id,resource_id,organization_id,source_name,content,checksum,size_bytes)
      values('rev','m0','res','org-1','0.dtsi','{}','checksum-0',2),('rev','m1','res','org-1','1.dtsi','{}','checksum-1',2)`);
    await db.query(`insert into project_shared_dtsi_references(id,organization_id,project_id,config_set_id,resource_id,revision_id,created_by_user_id)
      values('ref','org-1','project-1','set-1','res','rev','user-1')`);
    const ids = new Map(versions.map(v => [v.fileId, v.id]));
    const sources = members.map((member, i) => ({ fileId: member.fileId, memberId: `m${i}` }));
    await expect(db.transaction(tx => insertSharedDtsiSnapshots(tx, "ref", "rev", sources, new Map(ids).set("file-1", "version-0"))))
      .rejects.toThrow(/provenance/);
    expect((await db.query("select file_id from project_shared_dtsi_snapshots where reference_id='ref'")).rows).toHaveLength(0);
    await insertSharedDtsiSnapshots(db, "ref", "rev", sources, ids);
    await expect(assertLegacySourceMutationAllowed(db, ["file-0", "file-1"])).rejects.toMatchObject({
      code: "CONFLICT", details: { reason: "shared-reference-readonly" },
    });
  });
});
