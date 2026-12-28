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
`packages/sdk/scripts/sync-news-profiles.ts` from the shared profile and policy fixtures resolved
beside `TRUTH_POST_CONTRACTS_DIR`),
exact-fraction arithmetic, the single feed eligibility, confidence percentile and ranking
implementation (emitting `feedId`, filter and ranking policy versions, and per-deployment
`generatedAt`), the versioned indexer HTTP API contract (`INDEXER_ROUTES`) with a bigint-preserving
wire codec, typed HTTP and in-memory `ReadSource` implementations (isolating each deployment's head
block and snapshot timestamp in multi-deployment datasets, with nullable `PoolRecord.health` for
direct-chain readers), and multi-source failover with provenance (fresh indexers first, direct-chain
fallback unless indexer-only, then stale indexers labelled stale, preserving source-reported
`lagBlocks` alongside head delta and exporting `provenanceAtBlock` to recompute lag and staleness
at a response's block).

The browser-safe event projection module lives in `packages/sdk/src/projection` (exported via
`@truth-post/sdk` and `@truth-post/sdk/projection`). Its pure core decodes protocol logs against the
generated ABI types in `@truth-post/sdk/abis`, orders logs deterministically by
`(blockNumber, logIndex)` with idempotent deduplication, folds events into deployment-scoped
datasets with exact `bigint` appeal-payout math, recomputes live 1-based queue positions for
non-mooted queued challenges per claim, and records per-deployment snapshot timestamps. Alongside that pure core, `readDeploymentEvents` provides the bounded `getLogs` and block-timestamp
RPC reader over a supplied viem client (used by the indexer follower and exported for browser-safe
callers).

The direct-chain fallback lives in `packages/sdk/src/chain`: given a `DeploymentConfig` and a viem
public client, it rebuilds pools and claims from contract views and event queries, with no indexer.
Every call reads at one block height (head by default, fetched uncached), so the fields of a result
agree with each other unless a reorganization replaces that block during the call. Paged reads take an id range of at most `MAX_CHAIN_PAGE` ids, and event queries run from
the deployment block in windows of `LOG_WINDOW_BLOCKS`. Derived fields follow the contracts: the
confidence integral is evaluated at the read block, and a queued relevance round time is reported
only for a live claim, because the scheduler parks items that fall due outside `Live`. Entitlement
reads take record ids from exported id functions that every read source shares, so sources yield
equal records; a
locked appeal contribution, which owes nothing yet, appears only as a payment, never as an
entitlement. Challenge, dispute and evidence records come from the challenge manager's views
rather than its events, so a dispute's phase is the arbitrator's at the read block even when no
event has recorded it. `createChainSourceHandle` offers these reads to failover as a source of kind
`chain` whose freshness is the chain head; a pool record from it has no health, which summarizes
indexed history, and reads that need an indexer reject with `IndexerRequiredError`. Its claim
details take rounds, appeal chains and the confidence percentile from the event projection, folded
over the deployment's logs up to the block the views were read at. Its tests
deploy the protocol onto a fresh anvil from the contracts directory, configurable through
`TRUTH_POST_CONTRACTS_DIR`.
