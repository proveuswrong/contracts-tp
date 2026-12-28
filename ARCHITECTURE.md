# Architecture

Truth Post reference implementation: bonded news claims whose accuracy is settled by external
decentralized dispute resolution (DDR) and whose relevance is scored by drafted, staked curators.
The specification revisions it implements are pinned in the README.

This file is the map. Each part's invariants, boundary guarantees and rationale are in the linked
document under `docs/architecture`.

## Parts

| Part | Location | Owns | Detail |
|---|---|---|---|
| Contracts | `contracts/src` | Canonical accounting and state for pools, claims, challenges, curator stake, relevance rounds, appeals, budgets and reputation | [contracts](docs/architecture/contracts.md) |
| Content | `packages/content` | Canonical JSON, content identifiers, the policy and manifest schemas, linting, local gateways | [shared library](docs/architecture/shared-library.md) |
| Client library | `packages/sdk` | Contract bindings, chain reads, transaction preparation, the projection of chain events into the read model, and the single definition of feed eligibility and ranking | [shared library](docs/architecture/shared-library.md) |
| Indexer | `packages/indexer` | A replaceable process that follows the chain, stores the projected read model and serves it over HTTP | [indexer](docs/architecture/indexer.md) |
| Interface | `apps/web` | The reader, author, challenger and curator product; readable without a wallet | [interface](docs/architecture/interface.md) |
| Local stack | `scripts`, `fixtures` | Orchestration of the chain, deployment, gateways, indexers and interface; the one definition of local ports and paths; synthetic fixtures and the seeded scenario | [stack](docs/architecture/stack.md) |
| End-to-end tests | `e2e` | Browser journeys and the comparison of indexer answers with direct chain reads, against the local stack | [stack](docs/architecture/stack.md) |

## What talks to what

Dependencies point one way: the interface, the indexer and the local stack depend on the client
library and on content; the client library depends on the contracts only through generated
bindings; the contracts depend on nothing off chain. Packages import one another by package name
only. The interface never imports the stack: it reads a generated runtime configuration file, so
one build can read any deployment.

State lives in the following places. The chain holds all canonical protocol state. Content gateways hold
documents addressed by the hash recorded on chain. An indexer holds a disposable projection that
can be rebuilt from chain events at any time. Browser storage holds only the reader's own local
data, such as the theme choice and a curator's encrypted ballot openings. The local stack keeps
its generated configuration and the records of the processes it supervises in its runtime
directory.

## Contracts

`contracts/src/core` is the application-neutral Decentralized Curation mechanism. It never imports
from `contracts/src/truthpost`; an application plugs in through the interfaces in
`contracts/src/core/interfaces`. `contracts/src/truthpost` is the news profile: the pool registry,
the claim registry and the reputation ledger. `contracts/src/dev` holds development-only adapters
(mock arbitrator, test token, block-hash randomness) and is never a dependency of the other two.

Within the core, `challenge` owns accuracy disputes, queue escrow and provider callbacks;
`relevance` owns curator stake, the pool jury-service budget, every jury from draft to settlement
and the ordinary-round schedule; `appeals` owns appeal funding, each revision's adopted score and
the ordinary-round hold.

Guarantees:

- All contracts are immutable: no owner, pause, upgrade or discretionary intervention. A pool's
  parameters and policy references never change after creation.
- The two assets never share a ledger. Ether funds author bonds, challenges, the pool
  jury-service budget, appeal positions and service fees. The utility token backs curator seats
  and is the only asset slashed or redistributed for coherence, non-participation and leaks.
- A relevance score belongs to one revision and is never inherited by the next.

## Shared library and content

`packages/content` maps each document to an identifier that corresponds one to one with the hash
stored on chain. Every fetched document is verified against its identifier before use, from any
gateway. `packages/sdk` holds the deployment-keyed read model, exact-fraction arithmetic, the
versioned indexer API contract, the event projection, direct chain reads, transaction preparation,
and failover across read sources that labels which source answered and whether it was stale.

Feed eligibility and ranking are computed by one function in the client library. Every source
that builds a feed calls it, so sources given the same chain state return the same feed; a stale
source can still differ, and is labelled stale. Single records fall back to direct chain reads
when no indexer is healthy; feed listings are indexer-only.

## Indexer

`packages/indexer` follows the chain, applies the client library's event projection, and serves
the result over the API contract defined in the client library. It runs as its own process. It holds no authority: any instance can be replaced or rebuilt, and
the interface treats a stale or failing one as a degraded source.

## Interface

`apps/web` is a single-page application. Reading needs no wallet and does not depend on the
action code: actions are registered as extensions of the reading pages. The endpoints come from the
runtime configuration file; reading pages then take their data through the failover reader and the
verifying content client, and each result names its source. Action panels also check their
target and quote costs against the chain directly.

## Local stack

`scripts` starts the local chain, deploys the contracts, runs two independent gateways, two
independent indexers and the interface, and seeds the synthetic scenario in `fixtures/scenario`.
It is the only part that knows local ports and paths.

## Decisions and limits

Stack choices and rulings are in `docs/decisions.md` and `docs/decisions`. Unresolved
specification questions are in `docs/open-questions.md`, the classification of gaps in
`docs/reconciliation.md`, known limits in `docs/limitations.md`, and requirement coverage in
`docs/traceability.md`.
