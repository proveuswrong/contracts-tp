# Indexer

Part of the [architecture map](../../ARCHITECTURE.md).

`packages/indexer/src/projection` decodes protocol logs directly through the generated ABI types in
`@truth-post/sdk/abis`, orders them by `(blockNumber, logIndex)` with idempotent deduplication, and
folds them into deployment-scoped read datasets whose `ProjectionStore` implements `ReadModel`.
`ProjectionStore` holds each deployment's decoded logs and recorded block timestamps in process-local
memory and caches the current materialized read dataset until `recordLogs` or `resetDeployment` runs.
Historical snapshots (`getSnapshotAt(block)`) replay `projectDeploymentEvents` over recorded logs up to
each deployment's clamped snapshot block (`min(block, headBlock)`) and return `null` when an exact
timestamp for that block is unavailable from the store or its configured block-timestamp resolver. Unclaimed contested appeal payouts and refunds are
evaluated from emitted contribution and ruling logs in exact `bigint` arithmetic so replay needs no
archive-node RPC calls. `createChainFollower` polls a JSON-RPC endpoint with uncached
`eth_blockNumber`, bounded `eth_getLogs` block ranges, and cached `eth_getBlockByNumber` timestamps,
serializing concurrent syncs, recording RPC errors into store health, honoring `stopFollowing` pauses
without discarding chain-head lag tracking, and supporting deterministic `resetAndReplay()`.

`packages/indexer/src/server` serves the versioned JSON read API derived from `INDEXER_ROUTES` in
`@truth-post/sdk` (validating outgoing payloads against each route's declared schema and encoding
them with `encodeWireJson`), querying any `ReadModel` (extending `@truth-post/sdk`'s `ReadSource`
with optional follow-pause, historical snapshot and claim-listing hooks). Opt-in fault switches
(`failRequests`, `stopFollowing`, `serveStaleBlocks`) are held in per-server memory and mutated over
`POST /v1/admin/faults`; the boundary rejects fault mutations with `403` unless explicitly enabled
at server startup, and rejects `stopFollowing` or positive `serveStaleBlocks` when unsupported by
the read model. Verified claim-manifest search fetches `ClaimManifest` blobs through
`@truth-post/content`'s verify-before-use client and caches immutable verified manifests in
per-resolver memory.

`packages/indexer/src/cli.ts` (`@truth-post/indexer/cli`) is the runnable process entry point. It
parses CLI flags and environment-variable fallbacks from one option table, validates the deployment
record with `parseDeploymentConfig`, creates an optional instance state directory, wires
gateway-backed manifest search when gateways are supplied, and defaults to a live `ProjectionStore`
backed by `createChainFollower` when an RPC URL is configured (performing an initial sync before
advertising readiness, polling in the background, catching up immediately when `stopFollowing` clears,
and stopping the follower on server shutdown). Callers can override the read model through the
`createReadModel` option.
