import { createHash, randomBytes } from "node:crypto";
import pg from "pg";

import { createEphemeralTestDatabase } from "../testDatabase";

/** 0137-only S2-SCH freeze. Live cloned databases also include 0138 DEFINER reachability. */
export const S2_SCH_0137_FINGERPRINT =
  "f2ad57b2af5c6e0d50841284bacf5aff927dd1dbf09039099144e20216c82453";

/**
 * Historical catalog schema fingerprint through 0158 plane-disposal allow-delete ACL.
 * 0159 only grants the disposer SECURITY DEFINER SELECT reachability and does
 * not change this schema fingerprint. The current live fixture has a separate
 * pin below because 0160/0161 add the property-delete contract.
 * 0137-only freeze is S2_SCH_0137_FINGERPRINT.
 */
export const S2_SCH_CONTRACT_FINGERPRINT =
  "7bc944915eabc1689a9976332864bae3bc602fd9c407e91ed826340dbe0f69e1";

/** 0171 historical live pin, before the forward batch draft/composition migrations. */
export const S2_SCH_0171_FINGERPRINT =
  "40db30e5fecec0de3a34e6ca34db8aaf51e70c3c57fe7154dd78b2e1f827df59";

/** Historical Catalog schema through 0178; 0177/0178 only change public tables. */
export const S2_SCH_0176_FINGERPRINT =
  "6093c85dff61c592bfa48f9d19c38fa74c737418307f70062f68a17959a186ce";

/** Historical 0179 comparison-manifest binding stage. */
export const S2_SCH_0179_FINGERPRINT =
  "79320ab6d68c846b7e75ff9e2627fe80b1abcb4d0e700fc4ca7848573580a981";

/** Historical 0180 offline capture functions, before readiness revalidation. */
export const S2_SCH_0180_FINGERPRINT =
  "1a2daa7314974e1203ea3100725f408009d2c9d69289caa4f9ea38e544ba0f3a";

/** Historical 0181 readiness-revalidation stage, retained unchanged. */
export const S2_SCH_0181_FINGERPRINT =
  "bd79fcababc6baa972d0935d1e837a5dc78195a225563d92be7a717af4e97797";

/** Historical 0182 retained-identity reader stage, retained unchanged. */
export const S2_SCH_0182_FINGERPRINT =
  "2ab9046e3ceb66ab9f91b1d7eb96e5d929f9b25f8b3fda0bb0c190fcac761fd5";

/** Historical 0201 whole-source review stage; unpublished 0190–0192 source migrations were renumbered on integration. */
export const S2_SCH_0201_FINGERPRINT =
  "abb616c58e3dfd3d7b7b95f73f5d9ae1f1c9aadbf47ee31f3513c1e2914a5682";

/**
 * Historical 0218 stage, measured with the unchanged six-category query on fresh
 * PostgreSQL. Compared with 0201: two erasure tables, 18 added attribute entries
 * (12 table columns and six index attributes), one nullable placement column,
 * five added and ten changed constraints, three indexes, three triggers, and
 * 20 added / 33 changed functions. These cover detached module placements,
 * audited erasure capabilities, source-pin provenance, archive fences/retry,
 * and the narrowly scoped immutable guards; no historical pin is replaced.
 */
export const S2_SCH_0218_FINGERPRINT =
  "b5aeee9485d4ae62070556f269ff7623e1ab9934ceb1df707a75f1bddf30487e";

/**
 * Historical 0219 private-capability stage: 32 trigger functions add the nested
 * migration-owner guard before the private erasure predicate. No other entry
 * in the six-category inventory changes from the retained 0218 pin.
 */
export const S2_SCH_0219_FINGERPRINT =
  "2bd66075a223cd87daf165f4ba353258edd9a845c8027bf1de140b25ae19fad6";

/** Retained main #1323 archive-aware erasure compatibility chain. */
export const S2_SCH_0220_COMPAT_FINGERPRINT =
  "da0aba57c65b388a140b03d8db3da6b7c61ebc70d0b92f0b2b7026751cfda412";

/**
 * Retained pre-integration 0221 stage: the unchanged six-category inventory adds only three
 * functions for direct-source receipts/mode immutability and read-only project
 * deletion preview. Relations, columns, constraints, indexes and triggers are
 * unchanged from 0219; the historical fingerprint above remains intact.
 */
export const S2_SCH_0221_FINGERPRINT =
  "d9907a04610bdcc83f0662fc3030fca1b480488858fdce4583315bd0bfd5005d";

/**
 * Retained pre-integration 0226 stage: project erasure adds one relation/primary key, while
 * member addition/removal and surviving Definition-erasure origins update
 * three constraints and nine function bodies, and add twelve functions.
 * The unchanged inventory query retains all prior schema pins above.
 */
export const S2_SCH_0226_FINGERPRINT =
  "82c8c47c82b6f4fcdbd744fa3cfcfedd74dfbd85aba811227d6d5f468c0f6e7e";

/** Retained pre-integration chain through 0228 adds only the log erasure relation,
 * its primary key/index, nine inventory attributes and six functions. All
 * preceding entries and every historical pin remain unchanged. */
export const S2_SCH_0228_FINGERPRINT =
  "60ef3ac1e6873e012fff56627136e7f1740d00482a11a73106a51a5287997e6a";

/** Retained pre-integration 0227/0230/0232 chain adds three configuration restore functions and
 * updates six source/restore/Definition-erasure bodies; all five relation,
 * attribute, constraint, index and trigger inventories above are unchanged. */
export const S2_SCH_0232_FINGERPRINT =
  "9c31755dae942bd052f9be556a106e2715c13ca09d0d36a89511eff975ee2f70";

/** 0233 adds the audited source-administration guard and extends the frozen
 * source-request guard. 0235/0236 add no Catalog inventory entries. */
export const S2_SCH_0236_FINGERPRINT =
  "413de8e2379309ca3675e8f030629d96ebc0f62d412e05660ff62872aca82864";

/** Combined main #1323 and administration chain through 0236. */
export const S2_SCH_0236_MAIN_FINGERPRINT =
  "6a450990794e80feb3ba3baf1020d810f91cfbd9608f781b46e4ccf911d9935a";

/** Retained chain through 0241; 0237 adds only zero-project replacement activation. */
export const S2_SCH_0241_FINGERPRINT =
  "cea17596201ab46874728187121ba0c5e1a4fe98e366db456fd9d2c35762d64f";

/** 0242–0245 replace one tombstone unique constraint/index (four index attributes
 * become five) and update six historical receipt/provenance functions. The
 * unchanged six-category query adds no relations, table columns, triggers or
 * functions; every earlier schema pin remains intact. */
export const S2_SCH_0245_FINGERPRINT =
  "6b373aebaeae82091d7d3e86de2a385ba1ab73786a7b14d131333c486b66db38";

/** 0251 extends the project purge function to delete project-owned deployment
 * and offline migration evidence. The other five inventory categories and
 * every historical schema pin remain unchanged. */
export const S2_SCH_0251_FINGERPRINT =
  "705cb5b5f925657a92eb852ae77d52bc850212d8cc4aef12ef9e7777188c4b70";

/** 0252 records erasure ownership in the purge INSERT and adds its organization
 * column and scoped receipt reader. 0253 only grants runtime access. */
export const S2_SCH_0253_FINGERPRINT =
  "30efc5b90c3c4e8a4a4e70744103ac63a9657d109c2efd4e873926104bdefcb6";

/** 0255 adds the root-swap receipt guard and exact-anchor restoration predicate,
 * updating three source guards. Measured on fresh PostgreSQL including 0251–0254;
 * the other five inventory categories and all historical pins remain intact. */
export const S2_SCH_0255_FINGERPRINT =
  "b91687374e810d2223f8ad7a87212032af99a5ae8dff78e9fce496d2b32d404e";

/** 0256 lets a log's uploader erase their own failed log and retry its pending
 * storage cleanup: a shared erasure-actor guard used by the lock and receipt readers,
 * plus an owner-scoped pending-cleanup listing. */
export const S2_SCH_0256_FINGERPRINT =
  "348caf501d780aec9efd1bf7f740c7e946025444f711d28be3de40aaadd916e0";

/** 0262 changes only three Catalog function definitions: the project erasure
 * actor guard, its preview caller, and source-request administration. Active
 * persisted platform administrators retain their Home identity while operating
 * on an explicit target; all earlier inventory categories and pins are intact. */
export const S2_SCH_0262_FINGERPRINT =
  "e39d15ffb9fce4500e652d9d192a8eea0ab722a9d90c20cbbc1bc1916e8a2934";

/** Combined 0262/0263 stage: the two log erasure actor/receipt functions now
 * accept a persisted active platform administrator operating on another
 * organization. Measured on fresh PostgreSQL; earlier pins remain intact. */
export const S2_SCH_0263_FINGERPRINT =
  "d4bb5881fc24a088b7ccc923366e887da97145f222ee038e3ce1131fa49de737";

/** 0275 adds organization lifecycle triggers to organization-owned Catalog
 * records. Measured on fresh PostgreSQL with the complete migration chain;
 * shared Catalog objects and every historical schema pin remain unchanged. */
export const S2_SCH_0275_FINGERPRINT =
  "644a0cf9b4632d99d0b4627bca35c4809fb374dd7cca445306cb280bf89f6db8";

/** 0276 adds the bounded, counts-only organization erasure preview capability.
 * Measured on fresh PostgreSQL through 0278; the latter's public integrity and
 * webhook column-read repairs leave the private Catalog inventory unchanged. */
export const S2_SCH_0276_FINGERPRINT =
  "b992cc5ded4403aabcafa92048bb08cea6795e55afa0888cf239821f46f0a4d9";

/** 0279 records exact Agent checkpoint ownership and replaces the erasure
 * preview's runtime and store-qualified reference seams. Measured on fresh
 * PostgreSQL; every earlier migration pin remains unchanged. */
export const S2_SCH_0279_FINGERPRINT =
  "b56e61372b4a7a0a823dbb87136669f13ac7f9cabee28ec9ad51e9dade032663";

export const S2_SCH_0285_FINGERPRINT =
  "9543f9d3582e6ed8f58b219d54afba057e3efb062b18e47f92ec5fd08c9cff60";

/** Fresh PostgreSQL through 0287 includes all four Organization erasure
 * adapters. Historical migration fingerprints remain immutable. */
export const S2_SCH_0287_FINGERPRINT =
  "bf1aabdb7b422ba0943a139971bb8c532084144ed34a063dfe0144dabc53e497";

/** Fresh PostgreSQL through 0291 adds finite provenance compaction and
 * Organization deletion replay. Earlier migration fingerprints stay fixed. */
export const S2_SCH_0291_FINGERPRINT =
  "225e57040eb9c2b1939e103f61db72cb5dc487d7286b1adb2b68b55676bd95a0";

/** Fresh PostgreSQL through 0298 with native shared-source composition; 0297 CPP
 * is not present in this measured variant. Historical pins remain unchanged. */
export const S2_SCH_0298_NATIVE_FINGERPRINT =
  "aefc22641fbdc54e2c21366e675deeb973b267fb9cb0c9b8c5d0aff8a0576397";

/** Fresh PostgreSQL through 0304 includes the exact frozen shared-reference
 * switch exception in the pinned-file guard. Earlier literal pins stay fixed. */
export const S2_SCH_0304_FINGERPRINT =
  "6df59e65136c9b369f6b7906c43718dddff41f1022d545f1fee023fe9413ca5a";

/** Fresh PostgreSQL through 0309 includes 0308's exact absence-member FK
 * projection. All earlier measured schema fingerprints remain immutable. */
export const S2_SCH_0308_FINGERPRINT =
  "49903364f8405e6c24211f3885457ca81e065d51eedec89b5de6a47c8573f840";

/** Fresh PostgreSQL through 0310 adds the exact unchanged private-conversion
 * receipt; the 0308 absence projection and all earlier pins remain unchanged. */
export const S2_SCH_0310_FINGERPRINT =
  "89c7e52fa5772733741c7bfdc184d5c372cd78b0208fc04ccc77c2403fbf515f";

/** Fresh PostgreSQL through 0314 checks historical shared composition against
 * its exact applied manifest. Every earlier measured literal remains fixed. */
export const S2_SCH_0314_FINGERPRINT =
  "72506760cd47ccd5b0c27d2036703cb2fec1827d8cbec37d26bfdb56b92dd5bf";

/** 0318 adds intent ownership to project and organization erasure inventory,
 * locking and purge functions. Historical pins above remain unchanged. */
export const S2_SCH_0318_FINGERPRINT =
  "13a7665cb69a6ae39deb9e40cc2565a4f51154708e252fc6a6b4613ad5234eb5";

/** 0320 permits shared business-module placements and retains legacy typed placements. */
export const S2_SCH_0320_FINGERPRINT =
  "9756c820fac3f25e60a59b921a5217897bbf126bc4756497ced453b308276918";


/** 0321 adds permanent Catalog child ownership and scoped selector roots. */
export const S2_SCH_0321_FINGERPRINT =
  "db6dc5711969d07a73e58c9f0595fd48f57ee71770beda6b63e5dcd9c520f067";
/** 0322 adds effective-module and registration recognition relations. */
export const S2_SCH_0322_FINGERPRINT =
  "865eb41ba26de6f15326f72c2a664c4f4bccb2ee6e572501c4d22e945e48751f";

/** 0323 adds structural child placement, cascade retirement, and owner admission guards. */
export const S2_SCH_0323_FINGERPRINT =
  "1f960793cb9c513cee8b008cb8db25f7339717bebabc91959e2f59879c55f0b0";

/** 0324 adds archived modules, display aliases and the audited migration map. */
export const S2_SCH_0324_FINGERPRINT =
  "b0e9b2e7d5a7082f4fd731353bcaba226496d55dfad30509f1af41733d118aa5";

/** 0325 permits exact unchanged retired JSON propagation with an approved DTS receipt. */
export const S2_SCH_0325_FINGERPRINT =
  "c7b228e71b3302f8d27876ba6e772afab566c2946f18ff8f399ece92cbc160f2";

/** 0326 separates managed source scope and retains independently audited suspension receipts. */
export const S2_SCH_0326_FINGERPRINT =
  "4620e1d2052d7b2156c4f50cc5fd44ee2c09fe425953e9e79055b2305444fb43";

export const S2_SCH_0330_FINGERPRINT = "c428a966478fdba35dbef9493ef887d57353b3caf38e2b2d87eb5cf5b8a033c3";
/** 0331 adds the invoker-scoped module deletion reference inventory. */
export const S2_SCH_0331_FINGERPRINT = "9262af10a2c614fa73c8af50a2df24acd1896f367cb1b2df00e628119eb18f3d";
/** 0332 defers suspension proof planning until an exact current-tip receipt exists. */
export const S2_SCH_0332_FINGERPRINT = "de38c205ecaf327189aac0c97c973c0245e33ac26a3701146778f8b5d2e42ccd";
/** 0333 adds organization child ownership and shared recognition collision guards. */
export const S2_SCH_0333_FINGERPRINT = "cb1cd5d8a04f19dcf89a66a04d0af5c142b6bef71be1ad2844138e8912fcd265";
/** 0334 adds user-import receipts to the Organization deletion inventory. */
export const S2_SCH_0334_FINGERPRINT = "1ed1e33c3658300bb2b51964e7528acfc0dd453f2c0efc2c8bc37c97650c4a62";
/** 0335 adds durable module driver publications and their Organization deletion inventory. */
export const S2_SCH_0335_FINGERPRINT = "a84757014637c5dcfab32b7b10685d969ad10774c352523698cd84020ec52d1a";
/** 0336 preserves exact DTS compatible comma spaces with no other schema changes. Measured on PostgreSQL/pgvector. */
export const S2_SCH_0336_FINGERPRINT = "df6018672d57c85b1bee5dcaa2e62e3fbd78fd7f0f20c97399057c4dbefe22ed";
/** 0337 admits multiple commas in one exact compatible literal (PostgreSQL/pgvector measured). */
export const S2_SCH_0337_FINGERPRINT = "0eb643b1c8438c3ce184060ef0239e4caf3a17759f63cbbb1ef70a3a39defe90";
/** 0338 replaces only the property-key predicate; all prior schema pins remain unchanged. */
export const S2_SCH_0338_FINGERPRINT = "91311a8fbd21e52e89c3ea854fe8f74b6d98a2ebb9c1ce12eeefe36d99436954";
/** The #1578 subject-rule and alias-scope migrations before the reviewed definition merge. */
export const S2_SCH_0341_FINGERPRINT = "5147f7d02a93266d181ed47ceba1056f9a3467227874a2ab19ad58650487ec0b";
/** 0339, 0343 and 0344 add versioned subject identities and reviewed definition merges. Measured on PostgreSQL/pgvector. */
export const S2_SCH_0344_FINGERPRINT = "bb07ddfaf7b7d5eaa31d65c7b8053120ba4b9470fb05868a803d7da314bdca0f";
/** The integrated PostgreSQL schema with shared rules, alias-scope history and reviewed definition merges. */
export const S2_SCH_0345_FINGERPRINT = "2f4891e9b70ac0ef2e86449afe2dd55a5b4f9532c886e81ad3d1b3a31f9c1a76";
/** 0351 adds JSON instance correction receipts and their integrity checks. */
export const S2_SCH_0351_FINGERPRINT = "1cc2f02a9ef8ac04f3ff2431eb02aa24a711681f905f68f22b577e1501583239";
/** 0351 measured with the #1578 subject rules and alias scope migrations. */
export const S2_SCH_0351_WITH_SUBJECT_RULES_FINGERPRINT = "dfbbf1bffcba94da9f413b83f9defa6acae868b7631f5a16ffae28db869a0e9e";
/** 0356–0357 measured before integrating shared subject rules and alias scope. */
export const S2_SCH_0357_FINGERPRINT = "1636751685f8389d204e15c27b1f5543807f5e0abf5d431ade653b895514af68";
/** 0357 measured with the #1578 subject rules and alias scope migrations. */
export const S2_SCH_0357_WITH_SUBJECT_RULES_FINGERPRINT = "9306d9556e9ebd7c934cd38fe65461cc78290968a2bbc51dcc8dfa570731299c";
/** 0366 restores the exact-row erasure exception to the lineage guard. */
export const S2_SCH_0366_FINGERPRINT = "e53750f39ab89cc4245099354082025ae60b57e1aa31d98ff637264e715e89f5";
/** 0367 restricts the erasure capability check to the migration owner. */
export const S2_SCH_0367_FINGERPRINT = "c0131d67b6d67d864437c7a66497aa02e3dc4507025d732ad712b95eb1eb6bfc";
/** 0369 indexes historical subject spellings in the canonical parameter_catalog schema. */
export const S2_SCH_0369_FINGERPRINT = "e0c64ede0ddcab825f166a3f86f65aea0382f5ee7b5918c64fd8241a316162e8";
/** 0371 adds the set-based current suspension read. */
export const S2_SCH_0371_FINGERPRINT = "9e41deec30c6b2891da1460f8149ca34545e0c0c6d6505d98c27f9918d03dd8a";
/** 0376 invalidates activation checkpoints after catalog release or materialization rewrites. */
export const S2_SCH_0376_FINGERPRINT = "41444c6a345143bc4b81fb502cec33a0420a25e2e9ab5ab7f53b9f64c5f276db";
/** 0380–0381 extend organization erasure and source revision receipts for platform versions. */
export const S2_SCH_0381_FINGERPRINT = "3009b735927141c31193d8f50f2b30b7f298c39c85de98e64836d413470ba646";
/** 0383 includes platform drafts in the organization deletion inventory and purge. */
export const S2_SCH_0383_FINGERPRINT = "770be29003b27240f8f7b6c2293c68d105d15c00ad85491528f21df4fed5a89d";
/** 0388 checks reviewed private member versions, pin changes and removal evidence. */
export const S2_SCH_0388_FINGERPRINT = "a72442147bbfd3c964fff3c0dcd14bbee70050af9046669b9bfe9f557ff067e4";
/** 0389 binds shared member identities and frozen project layers in the member addition receipt. */
export const S2_SCH_0389_FINGERPRINT = "84abc94aa9fd15d17c03aaa10bcba32d485db2ffbd00e43ea49b2d2ec30ace13";
/** 0390 verifies the platform receipt's predecessor after validation, compilation or submission for approval. */
export const S2_SCH_0390_FINGERPRINT = "a763c227d2fa2b86f2c1e18a609668c8a6f51c8714f268fe7641ede86e51f285";
/** 0391 persists shared original bytes and immutable file occurrence indexes. */
export const S2_SCH_0391_FINGERPRINT = "2761b036520b30cdd3f472b213065905dcf7e1c35d3fb3472d51cc02991743ac";
/** 0392 indexes the scoped DTS effect, value pin and revision head reads. */
export const S2_SCH_0392_FINGERPRINT = "256e722d2623673346cd1ccb931a37eaa4e7cd607763c4914dc23f760ff2193b";
/** 0393 proves carried pins against their winners and records their historical scope. */
export const S2_SCH_0393_FINGERPRINT = "fe6173001718f463f606620afcfc07d8239dc8aa241eecd9db239af69dd3ef95";
/** 0394 starts each managed DTS source proof at its immutable value pin. */
export const S2_SCH_0394_FINGERPRINT = "5d568517fa81aba442e048d394ebc4b670e25de6abf4da2e37b5162b93de86fc";
/** 0395 recognizes reviewed parameter transfers into a private DTS overlay. */
export const S2_SCH_0395_FINGERPRINT = "cd0a3266aac64b386f513c29dd0c533cabf7e995fb4b514ddb2cdf8200744703";
/** 0396 adds project-scoped adoption of DTS flag-only definition revisions. */
export const S2_SCH_0396_FINGERPRINT = "fbea9240fd6fe40792b0fca632104c184cdf233998437142b0be2ab6a77407ca";
/** 0397 distinguishes derived adoption values from historical DTS sources. */
export const S2_SCH_0397_FINGERPRINT = "2fcbdb969c25c10c33faf5957e4e150d31fca16bb11f2a0814ddd0a524b29bfa";
/** 0398 adds reviewed adoption and one source-history predicate shared with the background worker. */
export const S2_SCH_0398_FINGERPRINT = "76ce3bd7447ad866219f44dc0badb9bb0e0ccfce337260f188f36f5a54737255";
export const S2_SCH_0400_FINGERPRINT = "f0c65a76604023eeada122dedafb7661237b69a11bb4daa5e599bd5ad61b23ee";
export const S2_SCH_0401_FINGERPRINT = "7709deabf2e4cf3d9f106575ff7669aa582b47b37d52123259689ebb8496ab14";
export const S2_SCH_0402_FINGERPRINT = "e539f3bc326b3e584dac787c52629d8de73db86ef969c00d5345466919ec9142";
/** 0403 isolates platform config DELETE authorization from the invoker's write guard. */
export const S2_SCH_0403_FINGERPRINT = "2f9cfc8a7333f7114820c2ee206f43f302e3d35323b09d7ef91c1d6cfb0c5eb0";
export const S2_SCH_0404_FINGERPRINT = "69702bf979f9cd5516002c70b415bc8c9017b79633897ee089ba5379e9e202df";
export const S2_SCH_0405_FINGERPRINT = "b1454bd22a2df2c3baf45e4a3089759a176997dc4b32e313bc029cb2e9f7ee51";
export const S2_SCH_0406_FINGERPRINT = "83bfaee559cc3f2ed6ff011ed93d28ae7e9ec79dbbc034553a3e8d4559527359";
export const S2_SCH_0407_FINGERPRINT = "637b608fdd3208c889b6d7c97bab9b58c1ebf9b7fc074c71c1437bd594627b61";
export const S2_SCH_0408_FINGERPRINT = "a19c7edaafcf78083afa518da79863a24f61251eb8b5b5fb408c885c67d3f1f6";
export const S2_SCH_LIVE_FINGERPRINT = S2_SCH_0408_FINGERPRINT;

const CATALOG_DATABASE_PREFIX = "wiseeff_pcat_";
const FAKE_ENGINE_PATTERN = /pglite|postgres-js|pg-mem|sqlite|:memory:|memory:\/\//i;

const USER_OBJECT_COUNT_SQL = `
with user_namespaces as (
  select oid
  from pg_namespace
  where nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
    and nspname !~ '^pg_(temp|toast_temp)_'
), object_counts(value) as (
  values
    ((select count(*) from pg_namespace where oid in (select oid from user_namespaces) and nspname <> 'public')),
    ((select count(*) from pg_class where relnamespace in (select oid from user_namespaces))),
    ((select count(*) from pg_proc where pronamespace in (select oid from user_namespaces))),
    ((select count(*) from pg_type where typnamespace in (select oid from user_namespaces))),
    ((select count(*) from pg_operator where oprnamespace in (select oid from user_namespaces))),
    ((select count(*) from pg_collation where collnamespace in (select oid from user_namespaces))),
    ((select count(*) from pg_conversion where connamespace in (select oid from user_namespaces))),
    ((select count(*) from pg_ts_config where cfgnamespace in (select oid from user_namespaces))),
    ((select count(*) from pg_ts_dict where dictnamespace in (select oid from user_namespaces))),
    ((select count(*) from pg_ts_parser where prsnamespace in (select oid from user_namespaces))),
    ((select count(*) from pg_ts_template where tmplnamespace in (select oid from user_namespaces))),
    ((select count(*) from pg_extension where extname <> 'plpgsql')),
    ((select count(*) from pg_language where lanname not in ('internal', 'c', 'sql', 'plpgsql'))),
    ((select count(*) from pg_largeobject_metadata)),
    ((select count(*) from pg_event_trigger)),
    ((select count(*) from pg_publication)),
    ((select count(*) from pg_subscription where subdbid = (select oid from pg_database where datname = current_database()))),
    ((select count(*) from pg_foreign_data_wrapper)),
    ((select count(*) from pg_foreign_server)),
    ((select count(*) from pg_user_mapping))
)
select coalesce(sum(value), 0)::bigint as object_count from object_counts
`;

const liveCatalogDatabases = new Set<string>();
const abandonedCatalogDatabases = new Set<string>();

export type CatalogServerIdentity = {
  version: string;
  serverVersion: string;
  pgvectorVersion: string;
  pgvectorInstalled: boolean;
};

export type ParameterCatalogDatabase = {
  name: string;
  url: string;
  serverVersion: string;
  pgvectorVersion: string;
  schemaFingerprint: string | null;
  close: () => Promise<void>;
  abandon: () => Promise<void>;
};

export function resolveCatalogDatabaseUrl(): string {
  const connectionString =
    process.env.TEST_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error(
      "Parameter catalog harness requires DATABASE_URL or TEST_DATABASE_URL pointing at a real pgvector PostgreSQL server",
    );
  }
  assertRealPostgresUrl(connectionString);
  return connectionString;
}

export function assertRealPostgresUrl(connectionString: string): URL {
  const trimmed = connectionString.trim();
  if (!trimmed) {
    throw new Error(
      "Parameter catalog harness rejects empty connection strings as catalog evidence",
    );
  }
  if (FAKE_ENGINE_PATTERN.test(trimmed)) {
    throw new Error(
      "Parameter catalog harness rejects PGLite, SQLite, in-memory, and fake databases as catalog evidence",
    );
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(
      "Parameter catalog harness requires a postgres:// URL to a real PostgreSQL server",
    );
  }

  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error(
      `Parameter catalog harness rejects ${url.protocol} as catalog evidence; real PostgreSQL is required`,
    );
  }
  if (url.hostname === "memory" || url.pathname.includes("memory")) {
    throw new Error(
      "Parameter catalog harness rejects in-memory database URLs as catalog evidence",
    );
  }
  return url;
}

export function connectionStringFor(
  database: string,
  source = resolveCatalogDatabaseUrl(),
): string {
  assertSafeDatabaseName(database);
  const url = new URL(source);
  url.pathname = `/${database}`;
  return url.toString();
}

export function databaseNameFromUrl(connectionString: string): string {
  const name = new URL(connectionString).pathname.replace(/^\//, "");
  if (!name) {
    throw new Error("Parameter catalog connection string is missing a database name");
  }
  return name;
}

async function withClient<T>(
  connectionString: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({
    connectionString,
    connectionTimeoutMillis: 5_000,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function withAdminClient<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  return withClient(connectionStringFor("postgres"), fn);
}

function currentRunToken(): string {
  return (process.env.WISEEFF_TEST_RUN_TOKEN?.trim() || `p${process.pid}`).replace(
    /[^a-z0-9_]/gi,
    "",
  );
}

function currentWorkerId(): string {
  return (
    (process.env.VITEST_POOL_ID?.trim() || String(process.pid)).replace(/[^a-z0-9_]/gi, "") ||
    "0"
  );
}

export function parameterCatalogRunDatabasePrefix(): string {
  return `${CATALOG_DATABASE_PREFIX}${currentRunToken()}_`;
}

export function parameterCatalogWorkerDatabasePrefix(): string {
  return `${parameterCatalogRunDatabasePrefix()}${currentWorkerId()}_`;
}

function catalogDatabaseName(label: string): string {
  const safeLabel = label.replace(/[^a-z0-9]/gi, "").slice(0, 8).toLowerCase() || "empty";
  const rand = randomBytes(4).toString("hex");
  const name = `${parameterCatalogWorkerDatabasePrefix()}${safeLabel}_${rand}`.slice(0, 63);
  assertSafeDatabaseName(name);
  return name;
}

function assertSafeDatabaseName(name: string): void {
  if (!/^[a-z][a-z0-9_]*$/.test(name) || name.length > 63) {
    throw new Error(`Unsafe PostgreSQL database name: ${name}`);
  }
}

export async function readCatalogServerIdentity(
  connectionString: string,
  options: { requireInstalledVector?: boolean } = {},
): Promise<CatalogServerIdentity> {
  assertRealPostgresUrl(connectionString);
  return withClient(connectionString, async (client) => {
    const version = await client.query<{ version: string; server_version: string }>(
      `select version() as version, current_setting('server_version') as server_version`,
    );
    const row = version.rows[0];
    if (!row?.version.includes("PostgreSQL")) {
      throw new Error(
        "Parameter catalog harness requires a real PostgreSQL server; PGLite/fakes are not catalog evidence",
      );
    }

    const available = await client.query<{ default_version: string }>(
      `select default_version from pg_catalog.pg_available_extensions where name = 'vector'`,
    );
    const offered = available.rows[0]?.default_version;
    if (!offered) {
      throw new Error(
        "Parameter catalog harness requires pgvector to be available on the real PostgreSQL server",
      );
    }

    const installed = await client.query<{ extversion: string }>(
      `select extversion from pg_catalog.pg_extension where extname = 'vector'`,
    );
    const pgvectorInstalled = Boolean(installed.rows[0]?.extversion);
    if (options.requireInstalledVector && !pgvectorInstalled) {
      throw new Error(
        "Parameter catalog harness requires pgvector (extension vector) installed in the disposable database",
      );
    }

    return {
      version: row.version,
      serverVersion: row.server_version,
      pgvectorVersion: installed.rows[0]?.extversion ?? offered,
      pgvectorInstalled,
    };
  });
}

export async function readCanonicalSchemaFingerprint(
  connectionString: string,
): Promise<string> {
  return withClient(connectionString, async (client) => {
    const relations = await client.query<{
      relation_name: string;
      relation_kind: string;
    }>(`
      select class.relname as relation_name, class.relkind::text as relation_kind
      from pg_catalog.pg_class class
      join pg_catalog.pg_namespace namespace on namespace.oid = class.relnamespace
      where namespace.nspname = 'parameter_catalog'
        and class.relkind in ('r', 'p', 'S')
      order by class.relname
    `);
    const columns = await client.query<{
      relation_name: string;
      ordinal: number;
      column_name: string;
      data_type: string;
      not_null: boolean;
      default_expression: string | null;
    }>(`
      select
        class.relname as relation_name,
        attribute.attnum as ordinal,
        attribute.attname as column_name,
        pg_catalog.format_type(attribute.atttypid, attribute.atttypmod) as data_type,
        attribute.attnotnull as not_null,
        pg_catalog.pg_get_expr(default_value.adbin, default_value.adrelid) as default_expression
      from pg_catalog.pg_attribute attribute
      join pg_catalog.pg_class class on class.oid = attribute.attrelid
      join pg_catalog.pg_namespace namespace on namespace.oid = class.relnamespace
      left join pg_catalog.pg_attrdef default_value
        on default_value.adrelid = attribute.attrelid
       and default_value.adnum = attribute.attnum
      where namespace.nspname = 'parameter_catalog'
        and attribute.attnum > 0
        and not attribute.attisdropped
      order by class.relname, attribute.attnum
    `);
    const constraints = await client.query<{
      relation_name: string;
      constraint_name: string;
      definition: string;
    }>(`
      select
        class.relname as relation_name,
        constraint_record.conname as constraint_name,
        pg_catalog.pg_get_constraintdef(constraint_record.oid, true) as definition
      from pg_catalog.pg_constraint constraint_record
      join pg_catalog.pg_class class on class.oid = constraint_record.conrelid
      join pg_catalog.pg_namespace namespace on namespace.oid = class.relnamespace
      where namespace.nspname = 'parameter_catalog'
      order by class.relname, constraint_record.conname
    `);
    const indexes = await client.query<{
      relation_name: string;
      index_name: string;
      definition: string;
    }>(`
      select
        table_record.relname as relation_name,
        index_record.relname as index_name,
        pg_catalog.pg_get_indexdef(index_record.oid) as definition
      from pg_catalog.pg_index index_metadata
      join pg_catalog.pg_class table_record on table_record.oid = index_metadata.indrelid
      join pg_catalog.pg_class index_record on index_record.oid = index_metadata.indexrelid
      join pg_catalog.pg_namespace namespace on namespace.oid = table_record.relnamespace
      where namespace.nspname = 'parameter_catalog'
      order by table_record.relname, index_record.relname
    `);
    const triggers = await client.query<{
      relation_name: string;
      trigger_name: string;
      definition: string;
    }>(`
      select
        class.relname as relation_name,
        trigger_record.tgname as trigger_name,
        pg_catalog.pg_get_triggerdef(trigger_record.oid, true) as definition
      from pg_catalog.pg_trigger trigger_record
      join pg_catalog.pg_class class on class.oid = trigger_record.tgrelid
      join pg_catalog.pg_namespace namespace on namespace.oid = class.relnamespace
      where namespace.nspname = 'parameter_catalog'
        and not trigger_record.tgisinternal
      order by class.relname, trigger_record.tgname
    `);
    const functions = await client.query<{
      function_name: string;
      identity_arguments: string;
      definition: string;
    }>(`
      select
        procedure.proname as function_name,
        pg_catalog.pg_get_function_identity_arguments(procedure.oid) as identity_arguments,
        pg_catalog.pg_get_functiondef(procedure.oid) as definition
      from pg_catalog.pg_proc procedure
      join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
      where namespace.nspname = 'parameter_catalog'
      order by procedure.proname, pg_catalog.pg_get_function_identity_arguments(procedure.oid)
    `);

    return createHash("sha256")
      .update(
        JSON.stringify({
          relations: relations.rows,
          columns: columns.rows,
          constraints: constraints.rows,
          indexes: indexes.rows,
          triggers: triggers.rows,
          functions: functions.rows,
        }),
      )
      .digest("hex");
  });
}

export async function countUserDefinedObjects(
  connectionString: string,
): Promise<number> {
  return withClient(connectionString, async (client) => {
    const result = await client.query<{ object_count: string }>(USER_OBJECT_COUNT_SQL);
    return Number(result.rows[0]?.object_count ?? 0);
  });
}

export async function assertCheckedEmptyDatabase(
  connectionString: string,
): Promise<void> {
  const objectCount = await countUserDefinedObjects(connectionString);
  if (objectCount !== 0) {
    throw new Error(
      `Target database contains ${objectCount} user-defined objects; refusing to overwrite or merge`,
    );
  }
}

export async function assertCheckedEmptyCatalog(
  connectionString: string,
): Promise<void> {
  await withClient(connectionString, async (client) => {
    const schema = await client.query<{ exists: boolean }>(
      `select exists (
         select 1 from pg_catalog.pg_namespace where nspname = 'parameter_catalog'
       ) as exists`,
    );
    if (schema.rows[0]?.exists !== true) {
      throw new Error(
        "Checked-empty catalog assertion requires the frozen parameter_catalog schema",
      );
    }

    const rehearsal = await client.query<{ exists: boolean }>(
      `select exists (
         select 1 from pg_catalog.pg_namespace where nspname = 'wayfinder_rehearsal'
       ) as exists`,
    );
    if (rehearsal.rows[0]?.exists === true) {
      throw new Error(
        "Target database is not checked-empty: wayfinder_rehearsal leftover is present",
      );
    }

    const tables = await client.query<{ table_name: string }>(`
      select class.relname as table_name
      from pg_catalog.pg_class class
      join pg_catalog.pg_namespace namespace on namespace.oid = class.relnamespace
      where namespace.nspname = 'parameter_catalog'
        and class.relkind = 'r'
      order by class.relname
    `);
    if (tables.rows.length === 0) {
      throw new Error("Frozen parameter_catalog schema has no base tables");
    }

    for (const table of tables.rows) {
      if (!/^[a-z0-9_]+$/.test(table.table_name)) {
        throw new Error(`Unexpected catalog table name ${table.table_name}`);
      }
      // 0139 seeds the closed gate registry; that is schema, not catalog residue.
      if (table.table_name === "verification_gate_registry") {
        continue;
      }
      const count = await client.query<{ n: string }>(
        `select count(*)::bigint as n from parameter_catalog.${table.table_name}`,
      );
      if (Number(count.rows[0]?.n ?? 0) !== 0) {
        throw new Error(
          `Target catalog is not checked-empty: parameter_catalog.${table.table_name} has rows`,
        );
      }
    }

    const organizations = await client.query<{ n: string }>(`
      select case
        when to_regclass('public.organizations') is null then 0
        else (select count(*)::bigint from public.organizations where id like 'wf671-%')
      end as n
    `);
    if (Number(organizations.rows[0]?.n ?? 0) !== 0) {
      throw new Error(
        "Target database is not checked-empty: leftover wf671 fixture rows are present",
      );
    }
  });
}

async function dropCatalogDatabase(name: string): Promise<void> {
  assertSafeDatabaseName(name);
  await withAdminClient(async (admin) => {
    await admin.query(`drop database if exists ${name} with (force)`);
  });
  liveCatalogDatabases.delete(name);
  abandonedCatalogDatabases.delete(name);
}

async function dropIdleCatalogDatabaseWithAdmin(
  admin: pg.Client,
  name: string,
): Promise<boolean> {
  if (liveCatalogDatabases.has(name)) {
    return false;
  }
  assertSafeDatabaseName(name);
  const liveBackends = await admin.query<{ exists: boolean }>(
    `select exists(select 1 from pg_stat_activity where datname = $1) as exists`,
    [name],
  );
  if (liveBackends.rows[0]?.exists === true) {
    return false;
  }
  try {
    // No force: if another live worker connects between the check and the drop,
    // the drop fails and we leave their database alone.
    await admin.query(`drop database if exists ${name}`);
    abandonedCatalogDatabases.delete(name);
    return true;
  } catch {
    return false;
  }
}

async function dropIdleCatalogDatabase(name: string): Promise<boolean> {
  return withAdminClient((admin) => dropIdleCatalogDatabaseWithAdmin(admin, name));
}

const HARNESS_RUN_NAME_PATTERN = new RegExp(
  `^${CATALOG_DATABASE_PREFIX}[rp][0-9]+_`,
);

export async function cleanupLeftoverParameterCatalogDatabases(): Promise<string[]> {
  const dropped: string[] = [];
  const workerPrefix = parameterCatalogWorkerDatabasePrefix();
  const runPrefix = parameterCatalogRunDatabasePrefix();

  await withAdminClient(async (admin) => {
    const leftovers = await admin.query<{ datname: string }>(
      `select datname
       from pg_database
       where datname like $1
       order by datname`,
      [`${CATALOG_DATABASE_PREFIX}%`],
    );
    for (const row of leftovers.rows) {
      const ownWorker = row.datname.startsWith(workerPrefix);
      const otherHarnessRun =
        HARNESS_RUN_NAME_PATTERN.test(row.datname) && !row.datname.startsWith(runPrefix);
      if (!ownWorker && !otherHarnessRun) {
        continue;
      }
      if (await dropIdleCatalogDatabaseWithAdmin(admin, row.datname)) {
        dropped.push(row.datname);
      }
    }

    for (const name of [...abandonedCatalogDatabases]) {
      if (dropped.includes(name)) {
        continue;
      }
      if (await dropIdleCatalogDatabaseWithAdmin(admin, name)) {
        dropped.push(name);
      }
    }
  });

  return dropped;
}

function registerHandle(
  name: string,
  url: string,
  identity: CatalogServerIdentity,
  schemaFingerprint: string | null,
  drop: () => Promise<void>,
): ParameterCatalogDatabase {
  liveCatalogDatabases.add(name);
  let closed = false;
  const close = async () => {
    if (closed) {
      return;
    }
    closed = true;
    abandonedCatalogDatabases.delete(name);
    liveCatalogDatabases.delete(name);
    await drop();
  };
  return {
    name,
    url,
    serverVersion: identity.serverVersion,
    pgvectorVersion: identity.pgvectorVersion,
    schemaFingerprint,
    close,
    abandon: async () => {
      if (closed) {
        return;
      }
      closed = true;
      liveCatalogDatabases.delete(name);
      abandonedCatalogDatabases.add(name);
      if (!name.startsWith(CATALOG_DATABASE_PREFIX)) {
        await dropIdleCatalogDatabase(name);
      }
    },
  };
}

/**
 * Create a brand-new database with no user objects. Used to prove checked-empty
 * and leftover DROP behavior; it does not own schema or migrations.
 */
export async function createCheckedEmptyDatabase(
  label: string,
): Promise<ParameterCatalogDatabase> {
  const baseUrl = resolveCatalogDatabaseUrl();
  await readCatalogServerIdentity(baseUrl);
  await cleanupLeftoverParameterCatalogDatabases();
  const name = catalogDatabaseName(label);
  liveCatalogDatabases.add(name);
  try {
    await withAdminClient(async (admin) => {
      await admin.query(`create database ${name}`);
    });
    const url = connectionStringFor(name);
    await assertCheckedEmptyDatabase(url);
    const identity = await readCatalogServerIdentity(url, {
      requireInstalledVector: false,
    });
    return registerHandle(name, url, identity, null, () => dropCatalogDatabase(name));
  } catch (error) {
    liveCatalogDatabases.delete(name);
    await dropCatalogDatabase(name).catch(() => undefined);
    throw error;
  }
}

/**
 * Clone the migrations-fingerprinted template via the shared test helper so
 * this harness consumes the current Catalog schema without owning migrations.
 */
export async function createDisposableParameterCatalogDatabase(
  label: string,
): Promise<ParameterCatalogDatabase> {
  resolveCatalogDatabaseUrl();
  const ephemeral = await createEphemeralTestDatabase(`pc${label}`);
  const name = databaseNameFromUrl(ephemeral.url);
  liveCatalogDatabases.add(name);
  try {
    const identity = await readCatalogServerIdentity(ephemeral.url, {
      requireInstalledVector: true,
    });
    const schemaFingerprint = await readCanonicalSchemaFingerprint(ephemeral.url);
    if (schemaFingerprint !== S2_SCH_LIVE_FINGERPRINT) {
      throw new Error(
        `Live Catalog schema fingerprint mismatch: expected ${S2_SCH_LIVE_FINGERPRINT}, got ${schemaFingerprint}`,
      );
    }
    await assertCheckedEmptyCatalog(ephemeral.url);
    return registerHandle(name, ephemeral.url, identity, schemaFingerprint, async () => {
      liveCatalogDatabases.delete(name);
      abandonedCatalogDatabases.delete(name);
      await ephemeral.drop();
    });
  } catch (error) {
    liveCatalogDatabases.delete(name);
    abandonedCatalogDatabases.delete(name);
    await ephemeral.drop().catch(() => undefined);
    throw error;
  }
}
