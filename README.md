# Truth Post

A local reference implementation of Truth Post, a news-curation protocol that keeps accuracy and
relevance apart: authors bond content-addressed claims with ether, challengers dispute them before
an external decentralized dispute resolution (DDR) provider, and drafted curators who stake a
utility token score relevance in a commit and reveal game.

This is a research prototype for local development. Running it validates nothing about the
protocol's incentives, decentralization, security or readiness for production. It uses synthetic
accounts, a test token and a mock arbitrator that is not decentralized adjudication.

## Specification

The implementation follows two repositories, each at one pinned revision:

- [manuscript-decentralized-curation](https://github.com/0xferit/manuscript-decentralized-curation/tree/1960ff081da98a731bee1cae9866a1644c87a932), the specification
- [decentralized-curation](https://github.com/0xferit/decentralized-curation/tree/e215218413c052747bc9f3a7205a094d434fa6dc), the workshop demonstration, simplified and not normative

Within the specification repository, the foundational paper governs shared mechanism rules, the
Truth Post blueprint governs news-specific rules, and the public-goods companion manuscript with
its source record governs public-goods rules only and is consulted for shared decisions. The
report on the 2023 deployment is historical context, not the target.

## Requirements

pnpm 10 and Foundry. pnpm runs every script on the Node version pinned in the workspace file.

```sh
pnpm install --frozen-lockfile
git submodule update --init
pnpm --filter @truth-post/e2e exec playwright install chromium
```

The last line downloads the browser the end-to-end tests drive; reading the application needs
only your own browser.

## Run it locally

```sh
pnpm dev
```

This starts a local chain, deploys the contracts, starts two content gateways and two indexers,
seeds a synthetic scenario of 24 claims across three pools, and serves the interface. It prints
the addresses when everything is ready and stops everything it started on Ctrl-C.

| Service | Default address |
|---|---|
| Interface | http://127.0.0.1:28570 |
| Chain | http://127.0.0.1:28545 |
| Content gateways | http://127.0.0.1:28551 and 28552 |
| Indexers | http://127.0.0.1:28561 and 28562 |

`TRUTH_POST_PORT_OFFSET` shifts every port by the same amount. `pnpm dev --reset` discards the
previous local state first, as `pnpm --filter @truth-post/stack stack:reset` does on its own; `--once` starts, seeds and exits; `--no-seed`, `--no-indexers` and
`--no-web` leave a part out.

While it runs, from another terminal:

```sh
pnpm --filter @truth-post/stack stack:time 3600        # advance local chain time by an hour
pnpm --filter @truth-post/stack stack:fault idx1 fail   # make the first indexer fail
pnpm --filter @truth-post/stack stack:fault idx1 stale 5
pnpm --filter @truth-post/stack stack:fault gw1 corrupt # make the first gateway return wrong bytes
pnpm --filter @truth-post/stack stack:fault idx1 reset  # clear the faults of one service
```

Reading needs no wallet. To act, connect an injected wallet on the local chain or, on the local
chain only, pick one of the synthetic accounts the interface offers.

## Tests

```sh
pnpm test:contracts                          # Forge: unit, integration, fuzz and invariant tests
pnpm test:ts                                 # packages, interface logic and stack tooling
pnpm --filter @truth-post/e2e test:protocol  # indexer answers against direct chain reads
pnpm test:e2e                                # browser journeys on a seeded stack
pnpm typecheck && pnpm lint
```

The last three test commands start and stop their own local stack on separate ports.

## Why these tools

- Foundry: tests, fuzzing and invariants are written in the language of the contracts, and the
  local chain and deployment script come from the same toolchain.
- A pnpm workspace of TypeScript that Node runs directly: no build step between packages, one
  lockfile, exact pins and a release-age gate on every dependency.
- React with Vite for the interface, and no router, wallet or component library: the application
  owns those few hundred lines instead of tracking three more dependencies.
- viem as the only chain library, shared by the client library, indexer and interface.
- Playwright for browser tests, because it owns the browser process it starts.

[docs/decisions.md](docs/decisions.md) has the full list with reasons.

## Documents

- [ARCHITECTURE.md](ARCHITECTURE.md): the parts, what each owns and what holds at each boundary.
- [docs/traceability.md](docs/traceability.md): every requirement of the pinned specification
  with its source, module, test and status.
- [docs/reconciliation.md](docs/reconciliation.md): each apparent gap or contradiction, classified
  as resolved by a shared decision, resolved only for public goods, or open.
- [docs/open-questions.md](docs/open-questions.md): the unresolved specification decisions and the
  paths blocked behind them.
- [docs/limitations.md](docs/limitations.md): what the implementation does not do.
