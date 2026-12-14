import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";

import {
  S2_SCH_0137_FINGERPRINT,
  S2_SCH_CONTRACT_FINGERPRINT,
  S2_SCH_0171_FINGERPRINT,
  S2_SCH_0176_FINGERPRINT,
  S2_SCH_0179_FINGERPRINT,
  S2_SCH_0180_FINGERPRINT,
  S2_SCH_0182_FINGERPRINT,
  S2_SCH_0201_FINGERPRINT,
  S2_SCH_0218_FINGERPRINT,
  S2_SCH_0219_FINGERPRINT,
  S2_SCH_0256_FINGERPRINT,
  S2_SCH_0262_FINGERPRINT,
  S2_SCH_0291_FINGERPRINT,
  S2_SCH_0298_NATIVE_FINGERPRINT,
  S2_SCH_0304_FINGERPRINT,
  S2_SCH_0308_FINGERPRINT,
  S2_SCH_0310_FINGERPRINT,
  S2_SCH_0314_FINGERPRINT,
  S2_SCH_0318_FINGERPRINT,
  S2_SCH_0320_FINGERPRINT,
  S2_SCH_0321_FINGERPRINT,
  S2_SCH_0322_FINGERPRINT,
  S2_SCH_0323_FINGERPRINT,
  S2_SCH_0324_FINGERPRINT,
  S2_SCH_0325_FINGERPRINT,
  S2_SCH_0326_FINGERPRINT,
  S2_SCH_0330_FINGERPRINT,
  S2_SCH_0331_FINGERPRINT,
  S2_SCH_0332_FINGERPRINT,
  S2_SCH_0333_FINGERPRINT,
  S2_SCH_0334_FINGERPRINT,
  S2_SCH_0335_FINGERPRINT,
  S2_SCH_0336_FINGERPRINT,
  S2_SCH_0337_FINGERPRINT,
  S2_SCH_0338_FINGERPRINT,
  S2_SCH_0341_FINGERPRINT,
  S2_SCH_0344_FINGERPRINT,
  S2_SCH_0345_FINGERPRINT,
  S2_SCH_0351_FINGERPRINT,
  S2_SCH_0351_WITH_SUBJECT_RULES_FINGERPRINT,
  S2_SCH_0357_FINGERPRINT,
  S2_SCH_0357_WITH_SUBJECT_RULES_FINGERPRINT,
  S2_SCH_0366_FINGERPRINT,
  S2_SCH_0367_FINGERPRINT,
  S2_SCH_0369_FINGERPRINT,
  S2_SCH_0371_FINGERPRINT,
  S2_SCH_0376_FINGERPRINT,
  S2_SCH_0381_FINGERPRINT,
  S2_SCH_0383_FINGERPRINT,
  S2_SCH_0388_FINGERPRINT,
  S2_SCH_0389_FINGERPRINT,
  S2_SCH_0390_FINGERPRINT,
  S2_SCH_0391_FINGERPRINT,
  S2_SCH_0392_FINGERPRINT,
  S2_SCH_0393_FINGERPRINT,
  S2_SCH_0394_FINGERPRINT,
  S2_SCH_0395_FINGERPRINT,
  S2_SCH_0396_FINGERPRINT,
  S2_SCH_0397_FINGERPRINT,
  S2_SCH_0398_FINGERPRINT,
  S2_SCH_0400_FINGERPRINT,
  S2_SCH_0401_FINGERPRINT,
  S2_SCH_0402_FINGERPRINT,
  S2_SCH_0403_FINGERPRINT,
  S2_SCH_0404_FINGERPRINT,
  S2_SCH_0405_FINGERPRINT,
  S2_SCH_0406_FINGERPRINT,
  S2_SCH_0407_FINGERPRINT,
  S2_SCH_0408_FINGERPRINT,
  S2_SCH_LIVE_FINGERPRINT,
  assertCheckedEmptyCatalog,
  assertCheckedEmptyDatabase,
  assertRealPostgresUrl,
  cleanupLeftoverParameterCatalogDatabases,
  connectionStringFor,
  countUserDefinedObjects,
  createCheckedEmptyDatabase,
  createDisposableParameterCatalogDatabase,
  parameterCatalogRunDatabasePrefix,
  parameterCatalogWorkerDatabasePrefix,
  readCanonicalSchemaFingerprint,
  type ParameterCatalogDatabase,
} from "./index";

const CATALOG_TEST_TIMEOUT_MS = 60_000;
const CATALOG_HOOK_TIMEOUT_MS = 120_000;

async function withPostgresAdmin<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const admin = new pg.Client({ connectionString: connectionStringFor("postgres") });
  await admin.connect();
  try {
    return await fn(admin);
  } finally {
    await admin.end();
  }
}

async function databaseExists(name: string): Promise<boolean> {
  return withPostgresAdmin(async (admin) => {
    const result = await admin.query<{ exists: boolean }>(
      "select exists(select 1 from pg_database where datname = $1) as exists",
      [name],
    );
    return result.rows[0]?.exists === true;
  });
}

describe("parameter catalog database harness", { timeout: CATALOG_TEST_TIMEOUT_MS }, () => {
  it("rejects PGLite, SQLite, and in-memory URLs as catalog evidence", () => {
    expect(() => assertRealPostgresUrl("pglite://memory")).toThrow(/PGLite|in-memory|fake/i);
    expect(() => assertRealPostgresUrl("postgres://localhost/pglite")).toThrow(
      /PGLite|in-memory|fake/i,
    );
    expect(() => assertRealPostgresUrl("postgresql://127.0.0.1:5432/:memory:")).toThrow(
      /PGLite|in-memory|fake/i,
    );
    expect(() => assertRealPostgresUrl("sqlite://tmp/catalog.db")).toThrow(
      /PGLite|SQLite|in-memory|fake|postgres/i,
    );
    expect(() => assertRealPostgresUrl("memory://catalog")).toThrow(
      /PGLite|in-memory|fake|postgres/i,
    );
    expect(() => assertRealPostgresUrl("postgres://memory/catalog")).toThrow(/in-memory/i);
  });

  it("rejects shared-session style non-postgres engines", () => {
    expect(() => assertRealPostgresUrl("postgres-js://localhost/catalog")).toThrow(
      /PGLite|in-memory|fake/i,
    );
    expect(() => assertRealPostgresUrl("pg-mem://catalog")).toThrow(/PGLite|in-memory|fake/i);
  });
});

describe("disposable real-pgvector parameter catalog database", {
  timeout: CATALOG_TEST_TIMEOUT_MS,
}, () => {
  let database: ParameterCatalogDatabase | undefined;

  afterAll(async () => {
    await database?.close().catch(() => undefined);
    await cleanupLeftoverParameterCatalogDatabases();
  }, CATALOG_HOOK_TIMEOUT_MS);

  it("creates a checked-empty current-schema database on a real pgvector server", async () => {
    database = await createDisposableParameterCatalogDatabase("schema");
    expect(S2_SCH_0291_FINGERPRINT).toBe("225e57040eb9c2b1939e103f61db72cb5dc487d7286b1adb2b68b55676bd95a0");
    expect(S2_SCH_0298_NATIVE_FINGERPRINT).toBe("aefc22641fbdc54e2c21366e675deeb973b267fb9cb0c9b8c5d0aff8a0576397");
    expect(S2_SCH_0304_FINGERPRINT).toBe("6df59e65136c9b369f6b7906c43718dddff41f1022d545f1fee023fe9413ca5a");
    expect(S2_SCH_0308_FINGERPRINT).toBe("49903364f8405e6c24211f3885457ca81e065d51eedec89b5de6a47c8573f840");
    expect(S2_SCH_0310_FINGERPRINT).toBe("89c7e52fa5772733741c7bfdc184d5c372cd78b0208fc04ccc77c2403fbf515f");
    expect(S2_SCH_0314_FINGERPRINT).toBe("72506760cd47ccd5b0c27d2036703cb2fec1827d8cbec37d26bfdb56b92dd5bf");
    expect(S2_SCH_0318_FINGERPRINT).toBe("13a7665cb69a6ae39deb9e40cc2565a4f51154708e252fc6a6b4613ad5234eb5");
    expect(S2_SCH_0320_FINGERPRINT).toBe("9756c820fac3f25e60a59b921a5217897bbf126bc4756497ced453b308276918");
    expect(S2_SCH_0321_FINGERPRINT).toBe("db6dc5711969d07a73e58c9f0595fd48f57ee71770beda6b63e5dcd9c520f067");
    expect(S2_SCH_0322_FINGERPRINT).toBe("865eb41ba26de6f15326f72c2a664c4f4bccb2ee6e572501c4d22e945e48751f");
    expect(S2_SCH_0323_FINGERPRINT).toBe("1f960793cb9c513cee8b008cb8db25f7339717bebabc91959e2f59879c55f0b0");
    expect(S2_SCH_0324_FINGERPRINT).toBe("b0e9b2e7d5a7082f4fd731353bcaba226496d55dfad30509f1af41733d118aa5");
    expect(S2_SCH_0325_FINGERPRINT).toBe("c7b228e71b3302f8d27876ba6e772afab566c2946f18ff8f399ece92cbc160f2");
    expect(S2_SCH_0326_FINGERPRINT).toBe("4620e1d2052d7b2156c4f50cc5fd44ee2c09fe425953e9e79055b2305444fb43");
    expect(S2_SCH_0331_FINGERPRINT).toBe("9262af10a2c614fa73c8af50a2df24acd1896f367cb1b2df00e628119eb18f3d");
    expect(S2_SCH_0332_FINGERPRINT).toBe("de38c205ecaf327189aac0c97c973c0245e33ac26a3701146778f8b5d2e42ccd");
    expect(S2_SCH_0333_FINGERPRINT).toBe("cb1cd5d8a04f19dcf89a66a04d0af5c142b6bef71be1ad2844138e8912fcd265");
    expect(S2_SCH_0334_FINGERPRINT).toBe("1ed1e33c3658300bb2b51964e7528acfc0dd453f2c0efc2c8bc37c97650c4a62");
    expect(S2_SCH_0335_FINGERPRINT).toBe("a84757014637c5dcfab32b7b10685d969ad10774c352523698cd84020ec52d1a");
    expect(S2_SCH_0336_FINGERPRINT).toBe("df6018672d57c85b1bee5dcaa2e62e3fbd78fd7f0f20c97399057c4dbefe22ed");
    expect(S2_SCH_0337_FINGERPRINT).toBe("0eb643b1c8438c3ce184060ef0239e4caf3a17759f63cbbb1ef70a3a39defe90");
    expect(S2_SCH_0338_FINGERPRINT).toBe("91311a8fbd21e52e89c3ea854fe8f74b6d98a2ebb9c1ce12eeefe36d99436954");
    expect(S2_SCH_0341_FINGERPRINT).toBe("5147f7d02a93266d181ed47ceba1056f9a3467227874a2ab19ad58650487ec0b");
    expect(S2_SCH_0344_FINGERPRINT).toBe("bb07ddfaf7b7d5eaa31d65c7b8053120ba4b9470fb05868a803d7da314bdca0f");
    expect(S2_SCH_0345_FINGERPRINT).toBe("2f4891e9b70ac0ef2e86449afe2dd55a5b4f9532c886e81ad3d1b3a31f9c1a76");
    expect(S2_SCH_0351_FINGERPRINT).toBe("1cc2f02a9ef8ac04f3ff2431eb02aa24a711681f905f68f22b577e1501583239");
    expect(S2_SCH_0351_WITH_SUBJECT_RULES_FINGERPRINT).toBe("dfbbf1bffcba94da9f413b83f9defa6acae868b7631f5a16ffae28db869a0e9e");
    expect(S2_SCH_0357_FINGERPRINT).toBe("1636751685f8389d204e15c27b1f5543807f5e0abf5d431ade653b895514af68");
    expect(S2_SCH_0357_WITH_SUBJECT_RULES_FINGERPRINT).toBe("9306d9556e9ebd7c934cd38fe65461cc78290968a2bbc51dcc8dfa570731299c");
    expect(S2_SCH_0366_FINGERPRINT).toBe("e53750f39ab89cc4245099354082025ae60b57e1aa31d98ff637264e715e89f5");
    expect(S2_SCH_0367_FINGERPRINT).toBe("c0131d67b6d67d864437c7a66497aa02e3dc4507025d732ad712b95eb1eb6bfc");
    expect(S2_SCH_0369_FINGERPRINT).toBe("e0c64ede0ddcab825f166a3f86f65aea0382f5ee7b5918c64fd8241a316162e8");
    expect(S2_SCH_0371_FINGERPRINT).toBe("9e41deec30c6b2891da1460f8149ca34545e0c0c6d6505d98c27f9918d03dd8a");
    expect(S2_SCH_0376_FINGERPRINT).toBe("41444c6a345143bc4b81fb502cec33a0420a25e2e9ab5ab7f53b9f64c5f276db");
    expect(S2_SCH_0381_FINGERPRINT).toBe("3009b735927141c31193d8f50f2b30b7f298c39c85de98e64836d413470ba646");
    expect(S2_SCH_0383_FINGERPRINT).toBe("770be29003b27240f8f7b6c2293c68d105d15c00ad85491528f21df4fed5a89d");
    expect(S2_SCH_0388_FINGERPRINT).toBe("a72442147bbfd3c964fff3c0dcd14bbee70050af9046669b9bfe9f557ff067e4");
    expect(S2_SCH_0389_FINGERPRINT).toBe("84abc94aa9fd15d17c03aaa10bcba32d485db2ffbd00e43ea49b2d2ec30ace13");
    expect(S2_SCH_0390_FINGERPRINT).toBe("a763c227d2fa2b86f2c1e18a609668c8a6f51c8714f268fe7641ede86e51f285");
    expect(S2_SCH_0391_FINGERPRINT).toBe("2761b036520b30cdd3f472b213065905dcf7e1c35d3fb3472d51cc02991743ac");
    expect(S2_SCH_0392_FINGERPRINT).toBe("256e722d2623673346cd1ccb931a37eaa4e7cd607763c4914dc23f760ff2193b");
    expect(S2_SCH_0393_FINGERPRINT).toBe("fe6173001718f463f606620afcfc07d8239dc8aa241eecd9db239af69dd3ef95");
    expect(S2_SCH_0394_FINGERPRINT).toBe("5d568517fa81aba442e048d394ebc4b670e25de6abf4da2e37b5162b93de86fc");
    expect(S2_SCH_0395_FINGERPRINT).toBe("cd0a3266aac64b386f513c29dd0c533cabf7e995fb4b514ddb2cdf8200744703");
    expect(S2_SCH_0396_FINGERPRINT).toBe("fbea9240fd6fe40792b0fca632104c184cdf233998437142b0be2ab6a77407ca");
    expect(S2_SCH_0397_FINGERPRINT).toBe("2fcbdb969c25c10c33faf5957e4e150d31fca16bb11f2a0814ddd0a524b29bfa");
    expect(S2_SCH_0398_FINGERPRINT).toBe("76ce3bd7447ad866219f44dc0badb9bb0e0ccfce337260f188f36f5a54737255");
    expect(S2_SCH_0400_FINGERPRINT).toBe("f0c65a76604023eeada122dedafb7661237b69a11bb4daa5e599bd5ad61b23ee");
    expect(S2_SCH_0401_FINGERPRINT).toBe("7709deabf2e4cf3d9f106575ff7669aa582b47b37d52123259689ebb8496ab14");
    expect(S2_SCH_0402_FINGERPRINT).toBe("e539f3bc326b3e584dac787c52629d8de73db86ef969c00d5345466919ec9142");
    expect(S2_SCH_0403_FINGERPRINT).toBe("2f9cfc8a7333f7114820c2ee206f43f302e3d35323b09d7ef91c1d6cfb0c5eb0");
    expect(S2_SCH_0404_FINGERPRINT).toBe("69702bf979f9cd5516002c70b415bc8c9017b79633897ee089ba5379e9e202df");
    expect(S2_SCH_0405_FINGERPRINT).toBe("b1454bd22a2df2c3baf45e4a3089759a176997dc4b32e313bc029cb2e9f7ee51");
    expect(S2_SCH_0406_FINGERPRINT).toBe("83bfaee559cc3f2ed6ff011ed93d28ae7e9ec79dbbc034553a3e8d4559527359");
    expect(S2_SCH_0407_FINGERPRINT).toBe("637b608fdd3208c889b6d7c97bab9b58c1ebf9b7fc074c71c1437bd594627b61");
    expect(S2_SCH_0408_FINGERPRINT).toBe("a19c7edaafcf78083afa518da79863a24f61251eb8b5b5fb408c885c67d3f1f6");
    expect(S2_SCH_LIVE_FINGERPRINT).toBe(S2_SCH_0408_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0389_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0388_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0383_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0376_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0371_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0367_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0366_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0357_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0351_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0344_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0338_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0337_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0336_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0335_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0334_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0333_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0332_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0331_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0330_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0326_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0325_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0324_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0323_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0322_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0321_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0320_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0318_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0314_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0310_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0308_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0291_FINGERPRINT);
    expect(S2_SCH_CONTRACT_FINGERPRINT).not.toBe(S2_SCH_0137_FINGERPRINT);
    expect(S2_SCH_0171_FINGERPRINT).not.toBe(S2_SCH_CONTRACT_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0171_FINGERPRINT);
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_CONTRACT_FINGERPRINT);
    expect(S2_SCH_0182_FINGERPRINT).toBe("2ab9046e3ceb66ab9f91b1d7eb96e5d929f9b25f8b3fda0bb0c190fcac761fd5");
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0182_FINGERPRINT);
    expect(S2_SCH_0201_FINGERPRINT).toBe("abb616c58e3dfd3d7b7b95f73f5d9ae1f1c9aadbf47ee31f3513c1e2914a5682");
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0201_FINGERPRINT);
    expect(S2_SCH_0218_FINGERPRINT).toBe("b5aeee9485d4ae62070556f269ff7623e1ab9934ceb1df707a75f1bddf30487e");
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0218_FINGERPRINT);
    expect(S2_SCH_0219_FINGERPRINT).toBe("2bd66075a223cd87daf165f4ba353258edd9a845c8027bf1de140b25ae19fad6");
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0219_FINGERPRINT);
    expect(S2_SCH_0256_FINGERPRINT).toBe("348caf501d780aec9efd1bf7f740c7e946025444f711d28be3de40aaadd916e0");
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0256_FINGERPRINT);
    expect(S2_SCH_0262_FINGERPRINT).toBe("e39d15ffb9fce4500e652d9d192a8eea0ab722a9d90c20cbbc1bc1916e8a2934");
    expect(S2_SCH_LIVE_FINGERPRINT).not.toBe(S2_SCH_0262_FINGERPRINT);
    expect(new Set([S2_SCH_0176_FINGERPRINT, S2_SCH_0179_FINGERPRINT,
      S2_SCH_0180_FINGERPRINT, S2_SCH_LIVE_FINGERPRINT]).size).toBe(4);
    expect(database.schemaFingerprint).toBe(S2_SCH_LIVE_FINGERPRINT);
    expect(database.serverVersion.length).toBeGreaterThan(0);
    expect(database.pgvectorVersion).toMatch(/^\d+\.\d+/);
    expect(await readCanonicalSchemaFingerprint(database.url)).toBe(
      S2_SCH_LIVE_FINGERPRINT,
    );
    await assertCheckedEmptyCatalog(database.url);

    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      const identity = await client.query<{
        version: string;
        vector: string | null;
        pid_a: number;
      }>(`
        select
          version() as version,
          (select extversion from pg_extension where extname = 'vector') as vector,
          pg_backend_pid() as pid_a
      `);
      expect(identity.rows[0]?.version).toMatch(/PostgreSQL/);
      expect(identity.rows[0]?.vector).toBeTruthy();
    } finally {
      await client.end();
    }
  });

  it("creates a user-object-empty database and drops leftover harness databases", async () => {
    const leftover = await createCheckedEmptyDatabase("leftover");
    expect(await countUserDefinedObjects(leftover.url)).toBe(0);
    await assertCheckedEmptyDatabase(leftover.url);

    const dirty = new pg.Client({ connectionString: leftover.url });
    await dirty.connect();
    try {
      await dirty.query("create schema leftover_probe");
    } finally {
      await dirty.end();
    }
    expect(await countUserDefinedObjects(leftover.url)).toBeGreaterThan(0);
    await expect(assertCheckedEmptyDatabase(leftover.url)).rejects.toThrow(/user-defined objects/);

    const leftoverName = leftover.name;
    await leftover.abandon();
    const dropped = await cleanupLeftoverParameterCatalogDatabases();
    expect(dropped).toContain(leftoverName);
    expect(await databaseExists(leftoverName)).toBe(false);
  });

  it("reaps this worker and other-run leftovers, skipping live backends and siblings", async () => {
    expect(parameterCatalogWorkerDatabasePrefix().startsWith(parameterCatalogRunDatabasePrefix())).toBe(
      true,
    );
    const live = await createCheckedEmptyDatabase("livebk");
    expect(live.name.startsWith(parameterCatalogWorkerDatabasePrefix())).toBe(true);
    const liveClient = new pg.Client({ connectionString: live.url });
    await liveClient.connect();
    const otherRunName = `wiseeff_pcat_r9_other_probe_${randomBytes(3).toString("hex")}`;
    const suiteName = `wiseeff_pcat_privileges_${randomBytes(3).toString("hex")}`;
    const siblingName = `${parameterCatalogRunDatabasePrefix()}sibling_probe_${randomBytes(3).toString("hex")}`;
    await withPostgresAdmin(async (admin) => {
      await admin.query(`drop database if exists ${otherRunName} with (force)`);
      await admin.query(`drop database if exists ${suiteName} with (force)`);
      await admin.query(`drop database if exists ${siblingName} with (force)`);
      await admin.query(`create database ${otherRunName}`);
      await admin.query(`create database ${suiteName}`);
      await admin.query(`create database ${siblingName}`);
    });
    try {
      await live.abandon();
      const droppedWhileLive = await cleanupLeftoverParameterCatalogDatabases();
      expect(droppedWhileLive).not.toContain(live.name);
      expect(droppedWhileLive).not.toContain(siblingName);
      expect(droppedWhileLive).not.toContain(suiteName);
      expect(droppedWhileLive).toContain(otherRunName);
      expect(await databaseExists(live.name)).toBe(true);
      expect(await databaseExists(siblingName)).toBe(true);
      expect(await databaseExists(suiteName)).toBe(true);
      expect(await databaseExists(otherRunName)).toBe(false);

      await liveClient.end();
      const droppedAfterDisconnect = await cleanupLeftoverParameterCatalogDatabases();
      expect(droppedAfterDisconnect).toContain(live.name);
      expect(droppedAfterDisconnect).not.toContain(siblingName);
      expect(droppedAfterDisconnect).not.toContain(suiteName);
      expect(await databaseExists(live.name)).toBe(false);
      expect(await databaseExists(siblingName)).toBe(true);
      expect(await databaseExists(suiteName)).toBe(true);
    } finally {
      await liveClient.end().catch(() => undefined);
      await cleanupLeftoverParameterCatalogDatabases().catch(() => undefined);
      await withPostgresAdmin(async (admin) => {
        await admin.query(`drop database if exists ${otherRunName} with (force)`);
        await admin.query(`drop database if exists ${suiteName} with (force)`);
        await admin.query(`drop database if exists ${siblingName} with (force)`);
      }).catch(() => undefined);
    }
  });

  it("drops abandoned schema clones and treats later close as safe", async () => {
    const schemaDb = await createDisposableParameterCatalogDatabase("abandn");
    const name = schemaDb.name;
    await schemaDb.abandon();
    await expect(schemaDb.close()).resolves.toBeUndefined();
    await cleanupLeftoverParameterCatalogDatabases();
    expect(await databaseExists(name)).toBe(false);
    await expect(schemaDb.close()).resolves.toBeUndefined();
  });
});
