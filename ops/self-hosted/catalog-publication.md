# Catalog publication operator handbook

> Chinese: [Chinese](catalog-publication.zh-CN.md)

Work directory for every command unless noted:

```bash
cd /srv/wiseeff/ops/self-hosted
```

### Prewarm an existing catalog after upgrade

Migration 0376 adds activation checkpoints. Migration 0377 lets the API read the installed checkpoint when previewing a shared name change. Apply both migrations and upgrade the API, manager and offline catalog tooling together before creating new candidates. Run the following command once with the upgraded manager image. Keep the pre-upgrade backup when planning a binary rollback across the first install-chain publication.

```bash
./scripts/compose --env-file .env exec -T publication-manager \
  node --import tsx scripts/catalog-publication-ops.ts prewarm-checkpoint
```

The command can restore a missing preview snapshot from a verified target. It upgrades a v1 or v2 checkpoint by writing a separate v3 checkpoint with historical spelling evidence. A cold installation, or an older proof whose missing names cannot be recovered from installed rows, needs one full history verification. This can take minutes and runs outside the publication job's activation deadline. Publication remains available during compilation. A short final transaction rechecks the current release and its verification data before saving. The command preserves the release pointer, jobs, receipts, freeze and policy.

| Status | Operator action |
| --- | --- |
| `warmed` or `already-warm` | Use normal preview and publish. |
| `prewarm-in-progress` | Another prewarm is running. Repeat the command to confirm completion. |
| `current-pins-changed` | The current release or its verified pins changed. Retry for the current release. Repeated mismatches require checking the installation and integrity. |
| `no-current-release` | Prewarm after installing the first catalog. |

For a warm ordinary definition batch, the API reports `snapshot-read` and the manager reports `activation-checkpoint-read` and `compile-append`. The manager still reads the new candidate and the complete predecessor target. A full compile is expected for operations requiring historical validation or when a compatible installation proof is missing.

For a module import that publishes new drivers, follow the API request ID through
`module-driver-publication`, `candidate-build` and `artifact-write`. The
`byteCount` at the start of the write measures the encoded successor, including
the current catalog contents. A missing compatible proof can require reading
the historical base. The successor is still stored separately on a migrated
database. After the request commits, follow its job ID in the manager logs
through activation and the receipt. These two intervals measure the time to
enqueue the import and the time to make the drivers available, respectively.

Use `./scripts/compose` rather than raw `docker compose`. Configuration sources:

| File | Used by | Contents |
| --- | --- | --- |
| `.env` | postgres, redis, minio, api, worker, web, proxy | Public runtime. Must **not** contain `WISEEFF_PUBLICATION_MANAGER_DATABASE_URL`. |
| `.env.publication-manager` | `publication-manager` only | Manager DSN and lease knobs. Copy from `.env.publication-manager.example`. |
| `CATALOG_BASELINE_READONLY_DATABASE_URL` | inspect only | Read-only LOGIN. Collector refuses `DATABASE_URL`. |

`publication_enabled` defaults to `false`. Isolated enablement is not production authorization.

Setup and upgrade write `.env.publication-manager` as an **unconfigured stub** when the private file is missing. They never copy `DATABASE_URL`. The stub is written before any Compose parse so a first-intro target that adds `publication-manager` can still `stop proxy`. Missing `WISEEFF_PUBLICATION_MANAGER_DATABASE_URL` keeps the manager health endpoint at `503 { configured: false }`. On a stack that already ran `publication-manager`, upgrade freeze fail-closes without a dedicated LOGIN. On first intro (no previous manager container and no manager DSN) apply skips freeze, does not start `publication-manager`, and does not require `configured: true`; provision LOGINs after the migrations that create `catalog_publication`. Provision dedicated LOGINs with `npx tsx scripts/catalog-publication-ops.ts provision-logins --credential-dir <0700-dir>`. Stdout is roles and file paths only; DSNs are written as `0600` files (`api.dsn`, `worker.dsn`, `manager.dsn`). Copy the manager DSN into `.env.publication-manager`. Put the API DSN in public `.env` `DATABASE_URL` and the worker DSN in `WISEEFF_WORKER_DATABASE_URL`. Do not treat “replace the account before production” as delivery. Default re-runs verify owned LOGINs and do not rotate passwords; pass `--rotate-passwords` for an auditable rotation.

## Refresh existing LOGIN privileges after schema upgrades

Migration `0257_definition_erasure_writer_runtime_grants.sql` automatically grants the exact definition-erasure routines to existing NOINHERIT LOGINs that are members of `parameter_governance_writer_role` and can already `SET ROLE` to it. It also handles API LOGINs with neither the old erasure reader nor the cleanup-list grant; `0253` alone could skip those accounts. Membership with `SET FALSE` is insufficient. Worker, manager and unrelated LOGINs receive no new capability. The migration does not change passwords, role inheritance, table DML or publication freeze. General readiness does not prove that `/api/v2/catalog/definition-erasures` is readable; verify that endpoint after upgrade.

Setup preflight and doctor parse `DATABASE_URL`: the bootstrap `wiseeff` user must have the exact expanded `POSTGRES_PASSWORD`, while the recognized API runtime LOGIN `wiseeff_api` uses its own non-empty credential. Both paths reject unexpanded `${...}` interpolation, malformed URLs, unrecognized users, and a wrong bootstrap password even if `POSTGRES_PASSWORD` appears elsewhere in the URL. URL-encoded credentials are decoded before comparison; `user` and `password` query overrides are rejected. Keep the API on `wiseeff_api`; do not revert to the bootstrap superuser to satisfy doctor. These configuration checks do not prove live authentication or database privileges; use the runtime status and current-Catalog gate for those checks.

An existing runtime LOGIN can predate a new application table. Migrations create
the table but do not replay the LOGIN provisioner's grants on public tables. For
example, missing SELECT on `public.project_parameter_value_drafts` or
`public.project_parameter_value_change_requests` makes the project draft endpoint
return 500, including for an empty project. General API readiness does not exercise
that endpoint.

After confirming the missing privilege using the API LOGIN, use the existing
provisioner to converge the established runtime grants. First verify that all
three official LOGINs already exist and belong to this deployment. Run from
`ops/self-hosted`; the bootstrap DSN stays in the container environment:

```bash
./scripts/compose --env-file .env run --rm --no-deps \
  -e WISEEFF_API_PROCESS=0 api \
  npx tsx scripts/catalog-publication-ops.ts provision-logins \
  --mode official --credential-dir /tmp/wiseeff-runtime-login-refresh
```

Do not add `--rotate-passwords`. For existing owned LOGINs, expect
`passwordsDelivered: false` and `reused` containing `wiseeff_api`, `wiseeff_worker`,
and `wiseeff_publication_manager`. The provisioner reuses the existing privilege
contract, including Catalog-core write denials; it does not publish, adopt, seed,
or grant product capabilities. Unexpected ownership or LOGIN attributes are
refused. The command can also create missing LOGINs, so verifying all three
existing LOGINs is an operator precondition, not an enforced refresh-only mode.
If they have not been verified, stop and inspect first.

Then repeat the API LOGIN privilege check and reload the project parameter page.
All project `parameter-value-drafts` requests must succeed. No service restart is
needed for these grants; Catalog content and project initialization are separate.

## 1. Deploy the manager

Same application image as api/worker/web. Compose runs `managerRunner.ts` through
`node --import tsx` with an explicit service heap limit; the manual development
entry remains `npm run publication:manager`.

```bash
./scripts/compose --env-file .env ps -a
./scripts/compose --env-file .env logs --tail=200 publication-manager
# Recreate after an upgrade. The compose wrapper infers WISEEFF_APP_TAG from the
# running api container so this does not fall back to wiseeff-app:local.
./scripts/compose --env-file .env up -d --no-deps --no-build publication-manager
curl -fsS http://127.0.0.1:8791/health/live   # from inside the manager container
```

API and log worker set `WISEEFF_API_PROCESS=1` / `LOG_WORKER_ENABLED=true` and never load `.env.publication-manager`. The manager entry requires `WISEEFF_PUBLICATION_MANAGER=1`.

### Activation deadline and retry

`WISEEFF_PUBLICATION_MANAGER_ACTIVATION_TIMEOUT_MS` defaults to 60 seconds. At that threshold the manager logs `activation-timeout` and checks for a committed activation Receipt. The current attempt has an additional grace period equal to the configured timeout, capped at 60 seconds. The effective lease covers the timeout, grace period, and a five-second settlement margin. A longer configured lease still applies.

Artifact parsing and compilation finish before the manager acquires the Catalog pointer lock. The activation transaction rechecks the Receipt, base release, authorization, fence, and artifact identity. After the watchdog fires, the manager waits for the existing attempt to commit or roll back if no Receipt confirms success. A deadline failure records `activation-timeout` and follows `WISEEFF_PUBLICATION_MANAGER_RETRY_BUDGET`, which defaults to five attempts.

For a long-running job, correlate `claimed`, `activation-timeout`, `settled`, and `activated` events by job ID. The activation Receipt confirms publication. Administrators can read `catalog_publication.publication_jobs.last_error_reason` to distinguish a deadline failure from another execution problem.

### Memory budgets for preview and publication

A shared subject rename checks the proposed name and any retained alias against
the pinned Catalog. With a verified base and sufficient name history, the API
builds the candidate from the current target. The manager reads the activation
checkpoint and one successor artifact. Follow the same job from `compile-append`
to `activated`. A subsequent `artifact-read` with multiple records followed by
`compile` means the manager used full historical validation. A missing
checkpoint or insufficient evidence for the spelling can require that fallback.

Single definition revisions from the editor, eligible spelling edits and Markdown definition imports store one complete target
and its predecessor reference. The target includes carried-forward definitions,
source files, and manifest indexes. Historical replay reconstructs the bundle
from these stored releases.

Older full artifacts also contain earlier release snapshots. Preview and
activation can read those artifacts across the Node single-string limit.
For a job already recorded as `failed-terminal` without an activation receipt,
create a fresh preview and publish it after upgrading the API and manager.

During a rolling upgrade, apply the schema migrations and upgrade the publication
manager and other artifact readers before starting API instances that write the
new format. Once a compact candidate exists, keep a compatible reader for its
activation and replay, including during an application rollback.

Both API preview and manager activation compile Catalog data. Each service defaults
to 2 GiB RAM, 3 GiB RAM plus swap, and 1536 MiB V8 old-space. The difference leaves
room for young generation, native allocations, Buffers and the TypeScript loader;
it is not a guarantee that every Catalog fits. The host must have capacity for
both services and the rest of the stack. Configure these non-secret settings in
the main `.env` used by Compose interpolation, including the manager settings:

| Service | RAM ceiling | RAM + swap ceiling | V8 old-space, MiB |
| --- | --- | --- | --- |
| API | `WISEEFF_API_MEMORY_LIMIT=2g` | `WISEEFF_API_MEMORY_SWAP_LIMIT=3g` | `WISEEFF_API_MAX_OLD_SPACE_SIZE_MB=1536` |
| Publication manager | `WISEEFF_PUBLICATION_MANAGER_MEMORY_LIMIT=2g` | `WISEEFF_PUBLICATION_MANAGER_MEMORY_SWAP_LIMIT=3g` | `WISEEFF_PUBLICATION_MANAGER_MAX_OLD_SPACE_SIZE_MB=1536` |

Defaults also apply to existing `.env` files that omit these keys. Compose passes
old-space on the Node command line, preserving other `NODE_OPTIONS` and overriding
an older `--max-old-space-size` in that variable. Keep the heap below the RAM
ceiling. `FATAL ERROR: ... JavaScript heap out of memory` is a V8 failure even when
Docker reports `OOMKilled=false`.

For a large dedicated host (for example, 125 GiB RAM with about 120 GiB
available), replace the six settings in `.env` with this higher-capacity profile:

```dotenv
WISEEFF_API_MEMORY_LIMIT=16g
WISEEFF_API_MEMORY_SWAP_LIMIT=16g
WISEEFF_API_MAX_OLD_SPACE_SIZE_MB=12288
WISEEFF_PUBLICATION_MANAGER_MEMORY_LIMIT=16g
WISEEFF_PUBLICATION_MANAGER_MEMORY_SWAP_LIMIT=16g
WISEEFF_PUBLICATION_MANAGER_MAX_OLD_SPACE_SIZE_MB=12288
```

The two services can use up to 32 GiB of RAM combined. Each has 4 GiB between
the V8 old-space limit and the container ceiling. Matching the RAM and
RAM-plus-swap ceilings keeps these services from using swap. These ceilings do
not reserve RAM up front. Keep the deployment's existing database settings
unless database measurements indicate a separate bottleneck.

For large releases on this profile, set the manager's activation threshold
to 3 minutes in `.env.publication-manager` and recreate the manager:

```dotenv
WISEEFF_PUBLICATION_MANAGER_ACTIVATION_TIMEOUT_MS=180000
```

The manager's settlement grace period and effective lease follow the rules above.
This setting applies after confirmation, when the manager activates a queued job.

Use the normal [upgrade procedure](upgrade.md) to deploy application code changes.
For a configuration-only recovery using the already running image, first update
the Compose configuration, then run the following during a short API interruption.
This example applies to the standard stack where API and manager share a tagged
image. Pin the image from this Compose project's API, rather than another stack:

```bash
free -h
wiseeff_api_cid="$(./scripts/compose --env-file .env ps -q api)"
wiseeff_app_image="$(docker inspect --format '{{.Config.Image}}' "$wiseeff_api_cid")"
# Verify this is the expected repository:tag before continuing.
printf '%s\n' "$wiseeff_app_image"
WISEEFF_APP_IMAGE="${wiseeff_app_image%:*}" \
WISEEFF_APP_TAG="${wiseeff_app_image##*:}" \
  ./scripts/compose --env-file .env up -d --no-deps --no-build \
    --force-recreate api publication-manager
```

Recreation is required: `restart` alone does not apply Compose limits or commands,
and `docker update` alone does not persist them for the next recreation. The
configuration-only command keeps the current application image; it does not
install code fixes from a newer checkout. For an image referenced by digest,
use the normal upgrade procedure instead of splitting a tagged image above.

Verify the actual recreated containers and their main-process arguments:

```bash
./scripts/compose --env-file .env ps -a -q api publication-manager |
  xargs -r docker inspect --format \
  '{{.Name}} memory={{.HostConfig.Memory}} memorySwap={{.HostConfig.MemorySwap}} command={{json .Config.Cmd}} restarts={{.RestartCount}} oom={{.State.OOMKilled}}'
./scripts/compose --env-file .env exec -T api \
  curl -fsS http://127.0.0.1:8787/health/live
./scripts/compose --env-file .env exec -T publication-manager \
  curl -fsS http://127.0.0.1:8791/health/live
./scripts/compose --env-file .env logs --since 5m --tail 100 api publication-manager
```

At defaults, inspect shows `memory=2147483648`, `memorySwap=3221225472` and
`--max-old-space-size=1536` for both services. A separate `exec ... node -e` without
that CLI flag reports the new probe's default heap, not the running service's heap.
Retry one import preview, then confirm it completes and restart counts remain
unchanged. Health alone does not establish import or publication acceptance.
With the 16 GiB profile, both ceilings should read `17179869184` and the Node
argument should be `--max-old-space-size=12288`. If the error returns, record the
failed request path, status, duration, and response request ID. The preview POST
to `/api/v2/catalog/publication-candidates` is handled by the API. If that POST
succeeds and the publication job fails after confirmation, inspect the separate
manager logs for that job ID. Check container restart counts and OOM state before
attributing a gateway response to insufficient memory.

## 2. Inspect a preexisting Catalog

```bash
cd /srv/wiseeff
CATALOG_BASELINE_READONLY_DATABASE_URL='postgres://readonly@postgres:5432/wiseeff' \
  npx tsx scripts/catalog-publication-ops.ts inspect
```

Exit `0` prints JSON+sha256. Exit `2` usage. Exit `1` read/privilege failure. Does not insert an Artifact.

## 3. Adopt (check then execute)

Does not advance `catalog_state.current`. Wrong bundle, missing history, drift, or unknown data mode is refused.

```bash
WISEEFF_PUBLICATION_MANAGER_DATABASE_URL='postgres://wiseeff_publication_manager:...@postgres:5432/wiseeff' \
  npx tsx scripts/catalog-publication-ops.ts adopt --check \
    --expected-id crel_... \
    --expected-digest sha256:... \
    --bundle /path/to/current-bundle.json \
    --actor <user-id> \
    --verification-digest sha256:... \
    --data-mode fresh

WISEEFF_PUBLICATION_MANAGER_DATABASE_URL='...' \
  npx tsx scripts/catalog-publication-ops.ts adopt --execute \
    --expected-id crel_... \
    --expected-digest sha256:... \
    --bundle /path/to/current-bundle.json \
    --actor <user-id> \
    --verification-digest sha256:... \
    --data-mode fresh \
    --evidence-kind synthetic-fixture
```

`--evidence-kind target-host` is reserved for an authorized target collection. Isolated labs use `synthetic-fixture`.

## 4. Grant and revoke real publisher capabilities

Do not use `WISEEFF_CATALOG_TEST_CAPABILITIES` (empty when `AUTH_MODE=production` or `NODE_ENV=production`).

Grant/revoke write `public.roles` / `user_role_bindings`. Use `WISEEFF_CATALOG_BOOTSTRAP_DATABASE_URL` (bootstrap superuser), not the NOINHERIT manager LOGIN.

```bash
npx tsx scripts/catalog-publication-ops.ts capabilities grant \
  --user-id <user-id> --organization-id <org-id> --capability catalog:author
npx tsx scripts/catalog-publication-ops.ts capabilities grant \
  --user-id <user-id> --organization-id <org-id> --capability catalog:publish
npx tsx scripts/catalog-publication-ops.ts capabilities status \
  --user-id <user-id> --organization-id <org-id> --capability catalog:publish
npx tsx scripts/catalog-publication-ops.ts capabilities revoke \
  --user-id <user-id> --organization-id <org-id> --capability catalog:publish
```

This binds a dedicated `catalog-capability-*` role. It does not add `catalog:publish` to the default `admin` role.

## 5. Policy status / isolated enable / managed-instance enable / disable

Run these from the **application image** (`./scripts/compose --env-file .env run --no-deps --rm api npx tsx scripts/catalog-publication-ops.ts …`) so the host does not need `npx`/`tsx`. Use `WISEEFF_CATALOG_BOOTSTRAP_DATABASE_URL` from the image env, never paste DSNs on the command line.

```bash
npx tsx scripts/catalog-publication-ops.ts policy status
```

Status reads `DATABASE_URL` (API LOGIN `SELECT` on `catalog_state`). Do not use the NOINHERIT manager LOGIN for status; that LOGIN 42501s on `catalog_state`. Freeze `set`/`clear`/`status` still use the manager DSN and `SET LOCAL ROLE catalog_publication_coordinator_role`.

Status prints non-secret identity: database OID, database name, current Release ID/digest, Artifact digest, adoption, policy revision, `publication_enabled`, `low_risk_single_actor_publish`, freeze. It is not enablement.

**Ephemeral / isolated lab only:**

```bash
npx tsx scripts/catalog-publication-ops.ts policy enable --actor <user-id> \
  --confirmation ephemeral-test-only
npx tsx scripts/catalog-publication-ops.ts policy disable --actor <user-id> \
  --confirmation ephemeral-test-only
```

Enable is refused unless `current_database()` matches the ephemeral test name pattern and the confirmation token matches. The legacy `low_risk_single_actor_publish` field and its CLI options remain available for compatibility. Approval uses the Candidate’s risk and the actor’s capabilities.

**Durable / non-ephemeral instance:** check then execute against observed identity. Do not use the ephemeral confirmation. Re-run status after any drift; do not reuse a stale check.

```bash
npx tsx scripts/catalog-publication-ops.ts policy check enable --actor <user-id> \
  --expected-database-oid <oid> \
  --expected-id <crel_...> \
  --expected-digest sha256:... \
  --expected-policy-revision <n> \
  --expected-frozen true|false \
  --expected-adopted true

npx tsx scripts/catalog-publication-ops.ts policy enable --actor <user-id> \
  --expected-database-oid <oid> \
  --expected-id <crel_...> \
  --expected-digest sha256:... \
  --expected-policy-revision <n> \
  --expected-frozen true|false \
  --expected-adopted true
```

Enable requires exact Catalog adoption (current Artifact + Receipt). It does not advance `current`, does not clear freeze, and does not require a prior online publication. Disable keeps Catalog, Artifact, Receipt, and project values. Closing publication does not restore legacy `advance` after a Receipt exists.

## 6. Freeze for upgrade / restore

`./scripts/upgrade.sh apply` sets publication freeze using the private manager DSN through `compose run --no-deps api` on the candidate image (`npx tsx scripts/catalog-publication-ops.ts freeze`). That uses image `node_modules` and Compose DNS for `postgres`. It does not `compose exec` into a manager container, and it does not require host `npx`/`pg`. A PR #827 stack with no manager, or a stopped/crashed manager, can still freeze when a dedicated LOGIN exists. Missing dedicated LOGIN fail-closes when the previous stack already ran `publication-manager`. First intro without that LOGIN skips freeze instead of aborting the upgrade that creates `catalog_publication`. After freeze, upgrade stops `publication-manager` only when a container exists. Rollback must not `up publication-manager` when the restored Compose file has no such service, and must not reuse the API previous image tag as a stand-in. Failure or timeout leaves freeze set and isolates `publication-manager`. Unfreeze is the upgrade **success commit**: it runs only after public probe and final verification, and only when this upgrade owns the freeze (an operator-owned freeze is not cleared).

Manual:

```bash
npx tsx scripts/catalog-publication-ops.ts freeze set --actor deployment-upgrade
npx tsx scripts/catalog-publication-ops.ts freeze status
npx tsx scripts/catalog-publication-ops.ts freeze clear --actor deployment-upgrade
```

Ordinary restart must not install a vendor bundle over database current. Restore uses `./scripts/upgrade.sh` recovery, not adopt, and not pointer-only rollback.

## 7. Isolated delivery acceptance

```bash
cd /srv/wiseeff
WISEEFF_CATALOG_DELIVERY_ACCEPTANCE=1 \
  WISEEFF_CATALOG_BOOTSTRAP_DATABASE_URL='postgres://wiseeff:...@127.0.0.1:55438/postgres' \
  npm run catalog:publication:delivery-accept
```

The runner builds the formal `ops/self-hosted/Dockerfile` image, provisions distinct **lab run-scoped** API/worker/manager LOGINs on an ephemeral pgvector database (it does not ALTER the cluster-global `wiseeff_api` / `wiseeff_worker` / `wiseeff_publication_manager` names), starts the stock Compose services plus the isolated overlay (`e2e/acceptance/helpers/compose.catalog-delivery.yaml`), then executes adopt → real local login → in-product publish → Receipt/current → DTS ingest → workbench save → second publish → service restart → history reread. Assertions bind this run's Candidate/Job/Receipt/Release/Definition/Binding/ProjectValue IDs. Queued/running after the wait is failure. Missing prerequisites exit non-zero. This runner is not production enablement and is not a silent skip on GitHub L1. It refuses `127.0.0.1:5432/wiseeff` and the shared g668 database name `wiseeff`.

The overlay is **network/port/topology only** (loopback ports, `host.docker.internal`, postgres profile off). Stock `api` command is `npx tsx server/index.ts`; official migrate is a setup/upgrade one-shot with `WISEEFF_CATALOG_BOOTSTRAP_DATABASE_URL`. Stock `worker` `DATABASE_URL` comes from `WISEEFF_WORKER_DATABASE_URL`. The overlay must not replace those process or privilege seams.

## 8. Target-host operator sheet (authorized writes only)

Work directory unless noted: `/srv/wiseeff/ops/self-hosted`. CLI runs inside the application image. Do not put credentials on the command line, in logs, or in tickets.

| Step | Command / page | Writes? | Success | Stop |
| --- | --- | --- | --- | --- |
| 1. Read post-upgrade state | `./scripts/collect-catalog-publication-status.sh` (or `compose ps`, image `curl` manager `/health/live`, `policy status`, `freeze status`) | No | Running image/tag, roles, current Release, policy revision, freeze; JSON `pinsForPolicyCheck` | Missing manager LOGIN on a stack that already had `publication-manager` |
| 2. Inspect source bundle / adopt check | `inspect` with `CATALOG_BASELINE_READONLY_DATABASE_URL`; `adopt --check` with expected id/digest/bundle | No | JSON identity matches the collected bundle | Drift, missing history, or missing Artifact bytes |
| 3. Adopt + ACL + capabilities | `adopt --execute`; Org Admin already has `catalog:author` / `catalog:publish` / `catalog:review-high-risk`. Grant those only for non-admin publishers | Yes | Receipt kind `adopted-preexisting`; Org Admin can author and self-approve after re-login | Do not use test capabilities; do not grant platform-admin |
| 4. Policy check / enable / disable | `policy check enable` then `policy enable` with the **fresh** status pins | Yes | `publication_enabled=true`; freeze unchanged | Stale pins, not adopted, ephemeral confirmation on a durable name |
| 5. Page business loop | `/parameter-admin/specs` create/revise/preview/publish; workbench "Submit selected" control | Yes | Receipt `effective`; official value content; history after restart | Queued/running after timeout is failure; do not POST save APIs by hand |
| 6. Abnormal stop | `policy disable`; `freeze set` if maintenance; upgrade recovery for restore | Yes | Publication closed; Catalog/values retained | Do not DROP history or re-bootstrap |

Field enablement remains **pending authorization / pending execution** until those writes are observed on the target.

## 9. Collect current-host facts (read-only)

Run this before any adopt/enable/grant. It uses `./scripts/compose run --rm --no-deps` (same identity as upgrade freeze) and never `compose exec` into the live API for Catalog ops. Stdout and the JSON report redact DSNs.

```bash
cd /srv/wiseeff/ops/self-hosted
chmod +x ./scripts/collect-catalog-publication-status.sh
./scripts/collect-catalog-publication-status.sh \
  --out ./catalog-publication-status.json
# optional:
#   --readonly-dsn-file /path/to/readonly.dsn
#   --bundle /path/to/catalog-release-bundle.json --verification-digest sha256:...
#   --user-id usr_... --organization-id org_...
```

The report includes health, LOGIN inspect, `policy status` / `freeze status`, and `pinsForPolicyCheck`. Return `catalog-publication-status.json` (mode 0600). Do not paste `.env` or DSN files. If `ops_cli_present` fails, the running image predates `scripts/catalog-publication-ops.ts` and must be upgraded before inspect/adopt/policy.
