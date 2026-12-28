# Shared library and content

Part of the [architecture map](../../ARCHITECTURE.md).

## Content

`packages/content` owns deterministic RFC 8785 canonical JSON, Web Crypto SHA-256 hashing,
IPFS CIDv1 (raw codec, sha2-256 multihash, lowercase base32), single-source schemas and validators for the policy stack and claim documents, the
default news pool policy bundle, non-blocking semantic linting, verified multi-gateway
fetch/publish (`@truth-post/content`), and the local HTTP content gateway
(`@truth-post/content/gateway`). The root export is browser-safe and consumed by `apps/web`,
`packages/indexer`, `packages/sdk` and `scripts`. Each local gateway stores blobs in its configured
filesystem directory (identified by a store identifier it persists there) and holds opt-in fault switches in
per-process memory. At its boundary,
every stored blob is keyed strictly by the CID of its bytes, publish redundancy groups receipts
sharing any resolved endpoint, `storeId`, or `gatewayId` into one independent pin, and semantic lint
warnings never block publication.

## Off-chain read path

`packages/sdk` (`@truth-post/sdk`, browser-safe root export plus `@truth-post/sdk/node` for file
loading) owns deployment-keyed read-model types, `DeploymentConfig` validation, protocol constants
(news-pool defaults synced into `packages/sdk/src/generated-news-profiles.json` by
`packages/sdk/scripts/sync-news-profiles.ts` from the shared profile and policy fixtures),
exact-fraction arithmetic, the single feed eligibility, confidence percentile and ranking
implementation, the versioned indexer HTTP API contract (`INDEXER_ROUTES`) with a bigint-preserving
wire codec, typed HTTP and in-memory `ReadSource` implementations (including a reference fixture
dataset), and multi-source failover with provenance (fresh indexers first, direct-chain fallback
unless indexer-only, then stale indexers labelled stale).
