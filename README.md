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

## Layout

[ARCHITECTURE.md](ARCHITECTURE.md) maps the parts. [docs/decisions.md](docs/decisions.md) records
the implementation decisions taken where the specification leaves a choice.

## Requirements

pnpm 10 and Foundry. pnpm runs every script on the Node version pinned in the workspace file.

```sh
pnpm install --frozen-lockfile
git submodule update --init
cd contracts && forge build
```
