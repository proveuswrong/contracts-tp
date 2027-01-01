# Limitations

What running this implementation does not establish. It demonstrates that the specified state
transitions execute; it does not show validated incentives, decentralization, security or
production readiness. Source abbreviations (FP, BP) and line citations (`L`) are defined in
`reconciliation.md`, and decision ids (AC-n, RL-n) in its Sources section.

## Economics and incentives

- Pool funding is voluntary. No protocol mechanism rewards sponsors, so ordinary relevance rounds
  pause when no one funds the budget (BP L1087, L1089; RL-11). Sponsors can also leave after giving
  notice (RL-21), so a full budget today does not promise rounds later.
- Stake splitting is not defended against beyond the aggregate deterrence of escalation and graduated
  slashing; more stake simply means more seats, weight and risk (BP L1252).
- A timely, valid reveal shows participation, not research effort or accuracy, and the eligibility rule
  does not establish truthful incentives (FP L287).
- Fee and stake parameters have not been calibrated jointly, including against low-value utility tokens
  and coordinated reports, so no calibration claim is made (FP L287).
- The per-item workload behind the reference ETH fee is a planning assumption, not a measured duration;
  the code adds no timer or effort check for it (FP L289; BP L116).
- Reference defaults are unvalidated: the simulation parameters are assumed or swept (FP L734-742),
  and the relevance and reputation parameters await calibration (BP L116, L118).
- Competitive pool selection is an untested, conditional hypothesis, not a correction mechanism this
  implementation relies on or demonstrates (FP L961; BP L786, L793).

## Deterrence and adjudication

- Leak reports change ownership between addresses but do not penalize a coalition: a leaker and a
  cooperating reporter, possibly one actor or the accused itself, keep their combined tokens and fee,
  and an early self-report pre-empts any later honest report (BP L1235; `reconciliation.md`).
- No leak report can be registered once reveals begin (RL-8). The contract checks that a
  matching seal was registered before reveals began, not who knew the opening then or how.
- Capture resistance of the external court is conditional on its token market and an attacker's
  budget; nothing here is a protocol-level guarantee against capture (BP L1328).
- Appeals do not guarantee correction: neither sufficient funding nor a larger jury does, an unopposed
  proposal can prevail by forfeiture regardless of merits, and the admission window does not establish
  truthful reporting or independent judgment (FP L515).

- Accuracy disputes depend on what Kleros can do to its court, listed as the costs of AC-15.

## Development adapters

The local stack runs on development stand-ins, never production components: a mock arbitrator that
anyone can drive and that is not decentralized adjudication (AC-2), an open-mint test token and a
block-hash randomness source that a block producer can bias (RL-15). That source keeps a value only for
`BLOCKHASH_HISTORY` blocks, so a draw that a longer emergency stop interrupts cannot be made. Anyone can
cancel that attempt from its deadline on. An outcome produced through these stand-ins is not evidence
about how a real court or randomness source would behave.

## Randomness

`ChainlinkRandomness` depends on a service outside the protocol. A value that arrives after the round's
deadline is not used, and its price is not returned. While Chainlink refuses requests or charges more than a
pool's ceiling, no round of that pool opens. A contested appeal then waits with its backers' money until requests
succeed again or a release replaces the source, unless its pot can no longer cover the jury and another draw, and it ends undrawn (RL-18).

## The size of an appeal jury

Each appeal doubles the jury, up to `RelevanceRules.MAX_ROUND_SEATS`. A ruling whose appeal would need a larger one is final
(AP-4). [Arbitrum](https://docs.arbitrum.io/run-a-node/arbos-releases/arbos51) allows a call 32 million gas. With that many
curators of one seat each, the dearest call that draws the largest jury took 21 million gas, the dearest call of a draw that fails
28 million, and issuing the score 21 million. A longer stake history raises the first two slightly.

Someone has to send every call of a large draw (RL-22). Until a curator's own seats are locked they can withdraw and so
escape them, once the random value is public. A draw over several calls gives them a little more time for that.

## The power to change code

Until the release directory's power ends (REL-1), its owner can replace any module's code after the
waiting period, and so could take or lock everything the modules hold. A waiting period shorter
than a pool's withdrawal cooldown leaves an author who disagrees with an announced release no time to get out
before it applies. Code released before the end can also contain a new privileged function that
survives it. Only reading each release protects against that.

No automatic check compares a release with the one before it. Someone must check that it keeps the layout of
existing records, and that records made before a new list was added still show where that list is read, for
example a dispute's evidence in the case file (REL-5).

The owner or the guardian can also stop every module again and again until that power ends (REL-9), and
so keep everyone's money locked that long. The court does not stop: its evidence, voting and appeal
periods keep running while nobody can act here.

## The token

No deployment includes the faucet, `TokenLaunch` or the Uniswap pool yet, so only development tokens exist. The pool keeper's
tests against Uniswap need a network and are skipped unless `ARBITRUM_SEPOLIA_RPC_URL` names one.

The Uniswap pool starts with tokens only, so nobody can sell before someone has bought. Every batch after the first needs Uniswap's price record
of the last `PoolKeeper.AVERAGE_SECONDS`. Someone who trades very often can push older prices out of it and delay batches, until anyone pays
for a longer record and that has filled. While the pool holds few tokens, little ether lifts the price far. Whoever keeps it there longer
than that makes the next batch start as high, and risks that others sell to them meanwhile. Nothing else in the protocol reads the pool's price, which is easy to move.

The faucet counts accounts, not people: an owner of many old accounts can claim for each, and the work hardly slows a
graphics card down (TOK-9). Wallets that are contracts cannot claim, since they do not sign or count transactions as the
faucet reads them. An account's count also rises with each delegation it signs (EIP-7702), not only with transactions.
Claims need proofs of old blocks, which only archive nodes give; they can refuse to, but cannot forge one.

Once the release power ends, the tax waits in `CuratorTax` until someone forwards it to the stake vault, which is possible only
while tokens count there. The vault then owes each stake ledger its part. `CuratorStakeLedger` cannot
collect it or divide it among curators yet: a release has to add that before the power ends, or the ether stays in the
vault (TOK-5, TOK-7).

Whoever fills a jury with their own accounts and pays for its round gets the new tokens for little more than the tax. Early on the tax goes to a fund the
author controls, so the author could do this almost for free; the fund's payments are public in advance
(TOK-6), but nothing links them to a jury.

## Reading without an indexer

When no indexer answers, a claim detail is read from the chain directly. Its round and appeal
summaries (settlements, slashing and reward totals, appeal positions and contributions) have one
derivation, the event projection that indexers also run, so the fallback and an indexer agree on them
by construction rather than by independent check; they are cross-checked against contract views
only where views exist. The fallback replays every log since deployment for each claim read, so its
cost grows with the length of the chain.

## Implementation limits

These are recorded once in `open-questions.md`:

- lifetime curator capacity per pool (O-15)
- finality-time credits that materialize only at the first settlement or collection (O-19)
