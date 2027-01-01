# Truth Post contracts

The Solidity contracts of the Truth Post reference implementation, with the protocol documents.

Truth Post is a news-curation protocol that keeps accuracy and relevance apart: authors bond
content-addressed claims with ether, challengers dispute them before an external decentralized
dispute resolution (DDR) provider, and drafted curators who stake a utility token score relevance
in a commit and reveal game.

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

## The three repositories

The reference implementation is three repositories: this one (contracts and protocol documents),
the indexer (the read service and the origin of the shared client library) and the webapp (the
interface, the local stack and the end-to-end tests). The other two find a checkout of this one
through the `TRUTH_POST_CONTRACTS_DIR` environment variable, set to the `contracts` directory
here. This repository depends on neither.

## Requirements

Foundry.

```sh
git submodule update --init
cd contracts
forge build --sizes
forge test
```

The tests are unit, integration, fuzz and invariant tests; they need no network. A few more run
against the Kleros and Chainlink contracts on a copy of Arbitrum Sepolia when
`ARBITRUM_SEPOLIA_RPC_URL` names an endpoint, and are skipped otherwise.

## Deploy to a local chain

With a local chain running and one of its unlocked accounts as sender, from `contracts`:

```sh
TRUTH_POST_PROFILE=development TRUTH_POST_DEPLOYMENT_FILE=<record name>.json \
  forge script script/Deploy.s.sol:Deploy --rpc-url <url> --broadcast --unlocked --sender <account>
```

It writes a deployment record that names every contract and the development adapters in use.
The webapp repository's local stack runs this for you. The script deploys development adapters
only: a mock arbitrator, a test token and block-hash randomness.

## Deploy to the public test network

`contracts/script/DeployTestNetwork.s.sol` deploys to Arbitrum Sepolia with Chainlink randomness, a
token anyone can mint and two pools (REL-12). Without `--broadcast` it only simulates:

```sh
TRUTH_POST_DEPLOYMENT_FILE=<record name>.json TRUTH_POST_GUARDIAN=<guard address> \
  forge script script/DeployTestNetwork.s.sol:DeployTestNetwork --rpc-url <url> --sender <account>
```

The fast pool uses Kleros's development court, whose `executeRuling` succeeds even when the delivery to
our contracts fails. An estimated gas limit is then too low, because the estimate stops at the least gas
that lets the outer call succeed. Send it with an explicit limit; it can be repeated until the ruling arrives:

```sh
cast send <Kleros core> 'executeRuling(uint256)' <dispute> --gas-limit 3000000
```

Nothing here is meant for a network where money has value.

## Layout

- `contracts/src/core`: the application-neutral curation mechanism.
- `contracts/src/truthpost`: the news profile.
- `contracts/src/court`: the adapter to the Kleros v2 court.
- `contracts/src/token`: the token, its faucet, the tax that creates more of it and the vault for stakes.
- `contracts/src/dev`: development-only adapters.
- `fixtures`: the pool parameter profiles, the synthetic pool policies the deployment pins, the
  template of the page Kleros shows jurors and recorded Ethereum accounts for the faucet's tests.

## Documents

- [ARCHITECTURE.md](ARCHITECTURE.md): the parts, what each owns and what holds at each boundary.
- [docs/internal-glossary.md](docs/internal-glossary.md): what the contracts' terms mean. It is generated
  from [its source](docs/internal-glossary.source.md), and `node docs/internal-glossary.mjs --check` fails when
  it is out of date or the contracts do not declare a name that the source puts in double braces.
- [docs/traceability.md](docs/traceability.md): every requirement of the pinned specification
  with its source, status and the modules and tests kept here. The other two repositories index
  their own evidence under the same identifiers.
- [docs/reconciliation.md](docs/reconciliation.md): each apparent gap or contradiction, classified
  as resolved by a shared decision, resolved only for public goods, or open.
- [docs/open-questions.md](docs/open-questions.md): the unresolved specification decisions and the
  paths blocked behind them.
- [docs/limitations.md](docs/limitations.md): what the implementation does not do.
- [docs/decisions.md](docs/decisions.md): implementation decisions where the specification leaves
  a choice.

## Licence

[MIT](LICENSE).
