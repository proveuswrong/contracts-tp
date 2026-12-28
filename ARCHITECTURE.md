# Architecture

Truth Post reference implementation: bonded news claims whose accuracy is settled by external
decentralized dispute resolution (DDR) and whose relevance is scored by drafted, staked curators.
The specification revisions it implements are pinned in the README.

## Layers

| Layer | Location | Owns |
|---|---|---|
| Contracts | `contracts/src` | Canonical accounting and state for pools, claims, challenges, curator stake, relevance rounds, appeals, budgets and reputation |
| Content | `packages/content` | Canonical JSON, content identifiers, the policy and manifest schemas, linting, local gateways |
| Client library | `packages/sdk` | Contract bindings, chain reads, and the single definition of feed eligibility and ranking |
| Indexer | `packages/indexer` | A replaceable read model rebuilt from chain events, served over HTTP |
| Interface | `apps/web` | The reader, author, challenger and curator product; readable without a wallet |
| Local stack | `scripts`, `fixtures` | Orchestration of the chain, deployment, gateways, indexers and interface; the one definition of local ports and paths, exported for the browser tests; synthetic fixtures |
| Browser tests | `e2e` | End-to-end journeys against the local stack |

## Contracts

`contracts/src/core` is the application-neutral Decentralized Curation mechanism. It never imports
from `contracts/src/truthpost`; an application plugs in through the interfaces in
`contracts/src/core/interfaces`. `contracts/src/truthpost` is the news profile. `contracts/src/dev`
holds development-only adapters (mock arbitrator, test token, block-hash randomness) and is never a
dependency of the other two.

All contracts are immutable: no owner, pause, upgrade or discretionary intervention. A pool's
parameters and policy references never change after creation.

The two assets never share a ledger. Ether funds author bonds, challenges, the pool jury-service
budget, appeal positions and service fees. The utility token backs curator seats and is the only
asset slashed or redistributed for coherence, non-participation and leaks.

`contracts/src/core/PullPayment.sol` is the capped transfer to a receiving address. A third-party
trigger calls the receiver with a fixed gas operand and reverts before calling when that gas
cannot be forwarded, so each receiver's gas use is bounded and a caller cannot fake a rejection.

### Deployment

`contracts/script/Deploy.s.sol` predicts and checks local creation addresses so immutable
modules can refer to one another without a privileged setup step. It emits a deployment record
for `packages/sdk/src/deployment.ts` identifying the instance and its development adapters.
`contracts/script/NewsPool.sol` builds the local news pool from `fixtures/news-profiles.json`,
with pinned policy identifiers and commit/reveal durations from `fixtures/policy-refs.json`.
The reference profile uses illustrative parameters, not validated economics. Development shortens
selected windows without changing the policy package, stake, penalties or fees.

### Accuracy

The news pool registry fixes three policy references and pool economics. At creation it checks
ordinary reservations and deadline sequences against the arithmetic limits in `RelevanceRules`.
The claim registry owns revision history, bond-time and eligibility through `ICurationSubject`;
the reputation ledger tracks only pool-author pairs. `contracts/src/core/challenge` sees a pinned target through
`IChallengeSubject`, not the news profile. It owns queue escrow, pull credits, provider callbacks
and dispute records. External adapters report phases and timeout funding shares separately from
the binary arbitrator callback. Anyone can drive phases and verdicts in the development mock;
it simulates payment flags, not a real court. Only the claim registry records reputation outcomes.
The ledger applies calendar decay on read and at each update, without a background job.
The claim registry retains immutable revisions, deposits and confidence snapshots. It sends
publication, eligibility resumption and terminal-exit notifications to the scheduler and reads scores
by current revision. Restoring ordinary eligibility after a defense preserves the existing due time.
The challenge manager credits authors and challengers instead of calling them during settlement; debunking
marks an entire queue refundable at once, with individual collection independent of closure.

### Relevance

`contracts/src/core/relevance` knows items only through `ICurationSubject` and pools through
`IPoolParams`. `CuratorStakeLedger` holds utility-token deposits, per-round seat locks, the pool's
accrue-only token balance, coherence rewards and leak escrows; it checkpoints seat tickets per
block so a draft reads the snapshot set. A leak penalty is confiscated into a per-(round, curator)
escrow when the first qualifying proof is included and paid, once the proof window has closed, to the
reporter of the earliest registration with an accepted proof; a sealed registration is unique per
(round, accused curator, seal), so one filed against the wrong curator never blocks the right one. `PoolBudgetLedger` holds only ETH: each pool's jury-service budget, fee
reservations per jury, earned fees and the recipients' entitlements, paid to each recipient's
current receiving address by anyone. `RelevanceEngine` runs every jury, ordinary or appeal, from
draft to issuance and committee settlement, and calls the appeal module at each issuance.
Issuance fixes each fee's recipient and amount; permissionless settlement of a listed drafted
curator moves the fee for all of its seats into the recipient's entitlement, so no loop over a
whole jury is needed. A failed ordinary round keeps its scheduling slot until every drafted
curator is settled. `OrdinaryRoundScheduler`
is the item registry's lifecycle listener and owns ordinary-round exclusivity, the due order
and appeal-hold resumption. A held item stays queued under a key that never exceeds its true
eligibility (the later of one cadence after it was last seen held and the appeal module's
bound; once the hold has ended, the later of its key and `t_clear + cadence`), so rounds start in `(nextRelevanceRoundAt, itemId)` order without a wake call.
`RelevanceRules` is the single definition of the quorum test, of "one cadence after an
anchor" (hold resumption, ordinary replacement, appeal retry) and of which pool parameters
are representable.
Representation, timing and liveness choices are in `docs/decisions/relevance.md`.

### Appeals

`contracts/src/core/appeals/IAppealChains.sol` is the appeal module's seam. The relevance engine
reports every valid issuance to it, and the scheduler reports terminal exits. The module opens shared
appeal juries through `IAppealJuryProvider`. It is the single source of each revision's adopted score
and its origin, of the ordinary-round hold, and of each committee's coherence reference. It holds
backer ETH, separate from the pool budget, and pays it to each backer's current receiving address.
Window closures, funding outcomes and chain finality are functions of recorded state and time.
`AppealChains.sol` implements it immutably and without an owner. `AppealMath.sol` computes the
inverse-distance payouts exactly in big integers; terms beyond the O-15 bounds make a ruling
unappealable. Payouts are claimed per contribution, so no call has to visit all of a position's backers. The
representation choices are in `docs/decisions/appeals.md`.

## Content

`packages/content` owns deterministic RFC 8785 canonical JSON, Web Crypto SHA-256 hashing,
IPFS CIDv1 (raw codec, sha2-256 multihash, lowercase base32) mapped 1-to-1 with on-chain `bytes32`
content hashes, single-source schemas and validators for the policy stack and claim documents, the
default news pool policy bundle, non-blocking semantic linting, verified multi-gateway
fetch/publish (`@truth-post/content`), and the local HTTP content gateway
(`@truth-post/content/gateway`). The root export is browser-safe and consumed by `apps/web`,
`packages/indexer`, `packages/sdk` and `scripts`. Each local gateway stores blobs in its configured
filesystem directory (identified by a persisted `.store-id` file) and holds opt-in fault switches in
per-process memory. At its boundary, every fetched blob is verified against its CID before use,
every stored blob is keyed strictly by the CID of its bytes, publish redundancy groups receipts
sharing any resolved endpoint, `storeId`, or `gatewayId` into one independent pin, and semantic lint
warnings never block publication.

## Indexer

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

## Interface

`apps/web` is a Vite single-page application. Its development and preview servers serve
`/runtime-config.json` from the file named by `TRUTH_POST_RUNTIME_CONFIG`, which the local stack
generates, so one build reads any deployment and the app never imports the stack's own code.
`apps/web/src/router` owns browser history: it matches the patterns in `apps/web/src/routes.ts`
and is the only code that touches `window.history`. `apps/web/src/shell/theme.ts` owns the
reader's light, dark or system theme choice: it alone reads and writes it in local storage and sets
the document root's theme.
`apps/web/src/shell/ShellContext.tsx` loads the deployment record once:
`useRead` goes through `readWithFailover` over the configured indexers, and `useContent` through
the content client over the configured gateways, and each result names the source that answered.
`apps/web/src/App.tsx` composes them: no page renders until that record has loaded and validated;
otherwise the reader sees why and how the stack provides it. Feeds are indexer-only: with no
indexer answering, the page says so instead of assembling a partial chain view. Documents are
fetched by the identifiers on the chain record; one that cannot be fetched and verified is
reported in place and never hides that record.

`apps/web/src/actions/index.ts` registers wallet and transaction providers, author and curator
routes, and claim, challenge, round and appeal panels via `ActionExtension`. Panels receive page data
and check targets on chain. Reading requires no wallet. A shared dialog shows signer, network,
costs and consequences before upload or signature and tracks receipts across navigation.
Reading pages and actions both build on `apps/web/src/ui`, the shared accessible primitives; its
`ToastProvider` owns the transient notifications and their expiry.
Article bodies fetched from gateways are untrusted: `apps/web/src/format/markdown.ts` parses a
small Markdown subset into a tree that React renders as elements, never as HTML, and keeps only
http, https and mailto links.

`packages/sdk/scripts/generate-abis.ts` checks source hashes against Foundry build metadata,
then emits shared application binary interfaces and enum ordinals in `@truth-post/sdk/abis`.

The browser-safe `@truth-post/sdk` entry point exposes `packages/sdk/src/write` for live
contract quotes, typed call preparation and receipt decoding. Decoders accept events only from
the configured emitter: a mined transaction can still report a rejected payment. Mock arbitrator
calls and test-token minting require a development profile, the local chain identifier and
the corresponding adapter. Ordinary token approval does not require a faucet.

The ballot form verifies new and recovered openings against the network, engine and
curator locally. Commitment and leak hashes use
encoding generated from `contracts/src/core/relevance/RelevanceHashes.sol`. The library
simulates the reviewed destination, value and data on the configured network before submission.

`apps/web/src/wallet` checks the signing account and network independently of reading. It uses
injected wallets or, only on a verified loopback development chain, the node's unlocked synthetic
accounts; no private keys enter the application.

`apps/web/src/actions` derives available actions from claim, queue, jury and appeal states plus
chain time. It checks filing quotes against client-library pricing before review; the contracts
remain authoritative at inclusion. Publication stages a manifest, body, evidence and revision
history locally, verifies the reviewed bytes before upload, and requires at least one matching
gateway receipt per document before signing. Before requesting a commitment signature, it stores
the encrypted opening in IndexedDB by deployment, round, signer and commitment. The browser key lives alongside the
ciphertext and is usable by same-origin code; recovery after storage loss needs a separate
[passphrase-protected backup](docs/decisions/actions.md).

## Off-chain read path

The interface reads from an indexer when one is healthy and falls back to direct chain reads plus
content manifests when none is. Feed eligibility and ranking are computed by one function in the
client library, which both the indexer and the fallback path call. Content is fetched from any
configured gateway and verified against its identifier before use.

`packages/sdk` (`@truth-post/sdk`, browser-safe root export plus `@truth-post/sdk/node` for file
loading) owns deployment-keyed read-model types, `DeploymentConfig` validation, protocol constants
(news-pool defaults synced into `packages/sdk/src/generated-news-profiles.json` by
`packages/sdk/scripts/sync-news-profiles.ts` from the shared profile and policy fixtures),
exact-fraction arithmetic, the single feed eligibility, confidence percentile and ranking
implementation, the versioned indexer HTTP API contract (`INDEXER_ROUTES`) with a bigint-preserving
wire codec, typed HTTP and in-memory `ReadSource` implementations (including a reference fixture
dataset), and multi-source failover with provenance (fresh indexers first, direct-chain fallback
unless indexer-only, then stale indexers labelled stale).

## Local stack

`scripts/stack-config.ts` (exported as `@truth-post/stack/config`) is the single definition of
local loopback service ports and `.dev/` runtime paths (including the explicit reset allowlist), and
re-exports deterministic Anvil test accounts derived in `scripts/synthetic-accounts.ts`. Only
`scripts` and `e2e` import this module; gateways and indexers receive endpoints via CLI flags, and
`apps/web` reads the generated runtime configuration file so the interface remains independent of
the stack. `scripts/lib/` owns child-process supervision (in-memory ownership of detached process
groups with per-process records in a caller-supplied state directory; duplicate starts are rejected
within one supervisor instance, and live records from prior runs block startup without being
signalled; process groups are stopped with `SIGTERM`, escalating to `SIGKILL` if they outlive the
grace period, on `stop`, `stopAll`, unexpected child exit, and `SIGINT`/`SIGTERM`/`SIGHUP` or
synchronous `exit` (`SIGKILL`) once `installSignalHandlers` is registered), port readiness probes,
Anvil JSON-RPC time travel, atomic runtime-config generation validated through `@truth-post/sdk`'s
`parseDeploymentConfig`, pool policy-fixture hashing, and reusable service launchers
(`scripts/lib/services.ts`, exported as `@truth-post/stack/services`) for Anvil, Foundry contract
deployment, SDK ABI generation, independent content gateways, independent indexers, Vite web app
serving `/runtime-config.json`, and allowlist-bounded `.dev/` state resets.
`fixtures/pools/` holds the synthetic pool policy documents (`truth-post-news`,
`civic-infrastructure`, `legacy-wire`); `scripts/lib/policy-fixtures.ts` derives each pool's
`pool-package.json` and `fixtures/policy-refs.json` (consumed by Foundry deployment) from those
documents via `@truth-post/content` so content identifiers and hashes stay single-sourced.
`scripts/seed` pins `fixtures/scenario` on both gateways and drives claims, rounds and appeals
via SDK transactions; only local Anvil time advances out of band. Contract views verify the
state-keyed manifest of pool, claim, challenge, round, level and contribution identifiers
before atomic publication and on repeat runs.
