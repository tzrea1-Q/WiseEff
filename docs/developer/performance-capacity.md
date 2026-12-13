# WiseEff capacity plan

[中文](../zh-CN/developer/performance-capacity.md)

With the test PostgreSQL cluster and pinned DTS tools configured, run the isolated large board case using `WISEEFF_CAPACITY_INSTANCES=3072 npm run test:server -- server/modules/parameter-files/platformOverlayHttp.integration.test.ts -t 'publishes and binds two 512' --reporter=verbose`. Select 128 or 1024 for smaller samples. Inspect the capacity-sample event for apply and three binding reads in milliseconds plus the object read count.

Run each stage against the same fixtures before and after changes. Keep the authorization, provenance, approval, history and rollback checks. Revert an affected slice if the result sets or isolation guarantees change.

1. Availability. Resolve dashboard roles in one read. Hold an unrelated writer lock and probe another session. Bound admission and protect authentication from pool starvation.
2. Project reads. Check plans immediately after import and after ANALYZE. Bound first-page data and load comparisons on demand. Verify filters and edits across revisions.
3. Library. Compare 1,000 and 10,000 definitions, empty and populated project filters, permission changes and release drift. Reuse immutable indexes without reusing stale authorization.
4. Revisions. Measure evidence, bindings and commit separately at 128, 1,024 and 3,072 instances. Check partial failures and idempotent retries.
5. Versions. Count object reads with 1,032 members. Cache-only checks read no source. Target one full load per release. Reject stale gate tokens and preserve strict validation.
6. Capacity. Combine 100 populated projects × 3,000 current instances with 10,000 definitions and historical revisions. Exercise 1, 10 and 30 readers with two writers on a staging replica. Record p50/p95/p99, failures, queue drain, memory, locks and object reads.

Targets under mixed traffic are p95 below 300 ms for /me and one second for core first-page requests, fewer than 1 MiB of uncompressed first-page data and zero erroneous sign-outs. Track job acknowledgment separately from completion. Small fixture tests cannot establish production capacity.

## Second iteration and acceptance

1. First-page reads. Return at most 200 bindings with the nodes needed to display the page. Resolve current once and pin subsequent pages to that revision. Compare concatenated pages with the complete result. Cover revoked access, foreign scope, last page, deep links and drafts. Preserve global operations when they require complete data.
2. Usage. Aggregate current bindings and values by organization, project and definition. Reconcile backfill against source rows. Test insert, value change, retirement, rollback, concurrency and restricted projects. Keep project evidence validation and visibility checks.
3. Revision transactions. Time files, nodes, evidence, bindings and commit separately. Repeat the 1,032-file, 3,072-instance case. Verify source, history, rollback and replay. Keep authorization, version and validation checks under lock.
4. Mixed load. Rehearse one project before building 100. Assert 3,000 current bindings per project and 10,000 definitions. Separate setup and workload timings. Only report percentiles and failure rates for actual runs. Keep the original targets for any unmet gates.

### Reproduce the populated workload

Use only an isolated PostgreSQL test cluster with the test extensions and lab role provisioning privileges. Set TEST_DATABASE_URL to its administrator URL and configure the test DTS tools. From the repository root run `node --import tsx scripts/benchmark-project-capacity.ts 1` for a rehearsal. Replace 1 with 100 for the combined run. The runner creates a disposable database and local object store. Allow time for 100 sequential revisions and multiple gigabytes of free space. Never target a deployment.

Each project rotates through 30 of 100 drivers with 100 properties each. The harness submits preview and apply, verifies the stored counts and analyzes the database. With 100 projects each definition must have 30 projects and 30 current values on the sampled library page. At each level (1, 10, 30 distinct readers), up to two additional sessions perform readiness and baseline creation while readers alternate session checks, managed pages and library reads. The test fails on HTTP errors or incorrect sampled results. Compare the mixed-load records with the targets above, including unsuccessful calls. Mixed-stage records sample pool queues, process RSS and database lock waiters every 100 ms and count object reads. Client and server share a process. This short burst with synthetic integers does not measure browser rendering, sustained throughput, long histories or production storage latency.

The usage cache retains eight pages per database pool, limited to 100 definitions per page and 15,000 project/definition pairs per page. Only organization-wide readers reuse summaries. Cold, restricted and oversized reads use the evidence query. Transactional project stamps invalidate affected projects, and catalog changes invalidate all pages. Monitor cold latency separately.
