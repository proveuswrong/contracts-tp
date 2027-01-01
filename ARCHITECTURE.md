# Architecture

Truth Post reference implementation: bonded news claims whose accuracy is settled by external
decentralized dispute resolution (DDR) and whose relevance is scored by drafted, staked curators.
The specification revisions it implements are pinned in the README.

This repository holds the contracts, the fixtures a deployment pins and the protocol documents.
This file is the map; invariants, boundary guarantees and rationale are in
[docs/architecture/contracts.md](docs/architecture/contracts.md).

## Parts

| Part | Location | Owns |
|---|---|---|
| Core mechanism | `contracts/src/core` | Challenges, curator stake, the pool jury-service budget, relevance rounds, appeals; application-neutral |
| News profile | `contracts/src/truthpost` | The pool registry, the claim registry and the reputation ledger |
| Releases | `contracts/src/release` | The permanent address of every module, which code each one runs until the power to change it ends, and the pause, emergency stop, deposit caps and protocol clock |
| Token | `contracts/src/token` | The token curators stake, the faucet that gives some to owners of old Ethereum accounts, the keeper that sells others on Uniswap, the tax on curator fees that creates new tokens, the development fund it feeds at first, and the vault that keeps the stakes of every version of the protocol. The faucet trusts nothing but the root of a tree over Ethereum's block hashes, set at its deployment (TOK-8). None of it can change, and the safeguards do not reach it: no pause or stop holds it, and the deposit caps do not count its ether |
| Court adapter | `contracts/src/court` | The connection to Kleros v2, which decides accuracy disputes and collects their appeal funds. It takes disputes from one challenge manager only and returns every ruling to it. It names `KlerosCaseFile` of the news profile, which tells Kleros what to show jurors from the pool, the challenged revision of the claim and the challenge records |
| Randomness | `contracts/src/randomness` | Verifiable random values bought from Chainlink, one per round |
| Development adapters | `contracts/src/dev` | Mock arbitrator, test token, block-hash randomness |
| Deployment | `contracts/script` | The local and the public test network deployments, and the pools built from the fixtures |
| Fixtures | `fixtures` | Pool parameter profiles, the outside contracts of the public test network, the synthetic pool policies with their pinned references, the template of the page Kleros shows jurors, and recorded pasts of Ethereum accounts for the faucet's tests |
| Protocol documents | `docs` | Requirement traceability, reconciliation of gaps, open questions, limitations and decisions |

## What talks to what

The contracts call three services outside the protocol: the court for rulings, Chainlink for the random value
each draw waits for, and Uniswap for the token's pool, whose price nothing else here reads. The core never imports from the news profile; an
application plugs in through the interfaces in `contracts/src/core/interfaces`. The development
adapters are never a dependency of the other two.

Two other repositories build on this one. The indexer repository holds the client library, which
reaches the contracts only through bindings generated from a build here. The webapp repository's
local stack runs the deployment script and writes the deployment record and regenerated policy
references into this checkout's ignored runtime directory and `fixtures`.

All canonical protocol state lives on chain. Documents live off chain, addressed by the hash a
contract records.

## Within the core

`challenge` owns accuracy disputes, queue escrow and provider callbacks. `relevance` owns curator
stake, the pool jury-service budget, every jury from draft to settlement and the ordinary-round
schedule. `appeals` owns appeal funding, each revision's adopted score and the ordinary-round
hold.

## Guarantees

- Modules can be changed early on and never after a fixed date. Each keeps its money and records at a
  permanent address; the release directory says which code it runs. Only the directory's owner changes
  code, after announcing it on chain and waiting as long as the deployment's terms say, and only until
  the owner gives that power up or its end date passes. No one can extend it. This departs from the
  blueprint, which asks for immutable contracts from the start (REL-1 in `docs/decisions/releases.md`).
  From the first live deployment on, a release leaves existing records where they are, only
  adds new ones and still finds the old ones wherever it reads (REL-5). What modules call on the unchanging
  safeguards is fixed from then on too (REL-7).
  Until then, users trust the owner with everything the modules hold.
- While that power lasts, the owner or a guardian can pause new deposits and ordinary rounds, and can stop
  every module for days at a time. A pause never blocks a challenge or an exit; a stop blocks everything
  but reads. Caps limit new deposits: the release subsystem reads the ether held from balances, while the stake
  ledger reports the stake it holds, wherever its tokens are kept. None of these outlives the power (REL-7 to
  REL-11).
- The protocol's clock stands still during a stop, so no deadline of a module passes. Outside clocks keep
  running: the court's periods, the power's end date and how long a randomness source keeps a value.
  Claims gain confidence over a second clock that counts blocks; after a stop that expired by itself, it
  stands still until anyone settles that stop (REL-10).
- No module changes a pool's parameters or policy references after creation. This and the guarantees
  below describe the code here; a release can replace it while the power above lasts, and the code in
  place when it ends stays for good.
- The two assets never share a ledger. Ether funds author bonds, challenges, the pool
  jury-service budget, appeal positions and service fees. The utility token backs curator seats
  and is the only asset slashed or redistributed for coherence, non-participation and leaks. What a
  round's curators lose for distance or absence, and the new tokens an ordinary round creates, are shared by those who revealed a coherent report and
  have no proved leak; the pool gets the rounding remainder, or all of it when nobody qualifies. An
  issued round waits for its appeals before it settles this. A round that failed its quorum does not,
  and there a report need not be coherent (RL-23).
- A risen court fee cannot lock a claim behind its queue. Anyone may top up the fee of the queue
  head, and anyone may cancel a head whose fee is short after its window. Escrow returns to the
  challenger and a top-up to its payer. Progress without a payer is why this departs from the
  blueprint's mandatory activation (AC-11 in `docs/decisions/accuracy.md`).
- A court that refuses new disputes cannot lock a bond or a queue for good. While no dispute is
  open and the activation period has passed since the queue head's cancellation window, anyone may end
  the whole queue without asking the court (AC-18).
- Every new claim carries at least its pool's minimum bond, and an author cannot reduce it below that. Each
  claim is entitled to rounds paid from the pool's budget, so nearly free claims could drain it (AC-19).
- Only a court ruling moves the bond or the counter-stake to the other side. A refusal, a tie or a
  missed court deadline fails the challenge and returns the counter-stake, whoever paid the court
  (AC-10 and AC-14 in `docs/decisions/accuracy.md`).
- Leak reports are sealed and can be registered only before reveals begin (RL-8 in
  `docs/decisions/relevance.md`).
- A new appeal proposal needs a minimum first contribution, so delaying the jury with an unfunded one ties
  up money (AP-11 in `docs/decisions/appeals.md`).
- An appeal whose jury repeatedly cannot be drawn, or whose money cannot cover the jury and another draw at
  the ceiling, ends without a ruling: the appealed score stands and its contributions are refundable. The
  contesting positions bear what its draws cost and an indivisible remainder of a few wei (RL-16 and RL-18
  in `docs/decisions/relevance.md`).
- Every round buys the random value for its draw when it opens and keeps that source across releases. The
  pool's budget pays or, for an appeal, the money raised for it. A pool sets the most a value may cost, and
  a pool whose smallest contest could not pay it for `MAX_FAILED_DRAWS` draws is refused (RL-17 and RL-18).
- After a first grant to the Uniswap pool, new `TruthToken`s appear only for a faucet claim or for curator fees whose tax was
  paid, and the token itself limits how many. `TokenLaunch` creates the token, its pool and
  the first batch in one transaction, and fails if someone opened the pool before, so its price is
  never someone else's (TOK-12). What the keeper puts into the pool
  only buyers can take out, and its trading fees can be collected only while the release power lasts (TOK-10, TOK-11). Development deployments use
  a version of the token that anyone can mint.
  An ordinary round reserves the tax with its fees and pays it only if it issues a score (TOK-1 to TOK-3 in
  `docs/decisions/token.md`). Until the release power ends, its owner says who may pay and how many tokens they get, and
  the tax feeds the development fund. Then the last rate stays, anyone may pay, and anyone can
  forward the tax to the vault once tokens count there. The vault then owes it to the addresses that keep tokens there, by
  the tokens that count (TOK-5). Our stake ledger cannot collect it yet; a release has to add that in time
  (`docs/limitations.md`).
- Stakes are kept outside the code that can change, in a vault that counts for each version only the tokens it really
  holds (TOK-7). The stake ledger still decides who may withdraw them, so the power to change code reaches them.
- Sponsors can take back what rounds have neither spent nor reserved, after giving notice. Rounds reserve a pool's own
  income first, and then cost every sponsor the same proportion (RL-21).
- New stake cannot be drawn or back a seat until it has waited for a term of the deployment and someone has
  activated it, so curators and sponsors see it coming. So that a penalty never has to go through an
  unbounded list, a curator has few separate waiting deposits, and one more restarts the newest one's wait (RL-24).
- A large jury is drawn over several calls, which anyone may send. The first fixes the random order, and
  the draw then goes on whatever the randomness deadline or the item does. Stake not yet locked for a seat stays free to move in
  between (RL-22). A jury has a largest size: no pool may ask for more, and a ruling whose appeal would need more is final.
- A jury's score is the seat-weighted median of its votes, so a minority has little hold on it. Issuing it reads
  every drafted seat, and appeals receive sums already centred on it (RL-19 in `docs/decisions/relevance.md`).
- A relevance score belongs to one revision and is never inherited by the next.

## Decisions and limits

Stack choices and rulings are in `docs/decisions.md` and `docs/decisions`. Unresolved
specification questions are in `docs/open-questions.md`, the classification of gaps in
`docs/reconciliation.md`, known limits in `docs/limitations.md`, and requirement coverage in
`docs/traceability.md`.
