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
