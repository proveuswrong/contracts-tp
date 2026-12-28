# Indexer

Part of the [architecture map](../../ARCHITECTURE.md).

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
record with `parseDeploymentConfig`, creates an optional instance state directory, probes live
chain head via JSON-RPC `eth_blockNumber` for lag reporting, wires gateway-backed manifest search
when gateways are supplied, and exposes a `createReadModel` hook (defaulting to an empty
deployment-scoped in-memory `ReadModel` until the chain-following projection plugs in).
