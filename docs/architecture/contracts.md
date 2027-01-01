# Contracts

Part of the [architecture map](../../ARCHITECTURE.md).

`contracts/src/core/PullPayment.sol` is the capped transfer to a receiving address. A third-party
trigger calls the receiver with a fixed gas operand and reverts before calling when that gas
cannot be forwarded, so each receiver's gas use is bounded and a caller cannot fake a rejection.

## Deployment

`contracts/script/Deploy.s.sol` predicts and checks local creation addresses so
modules can refer to one another without a setup step. It emits a deployment record
for the client library's deployment parser, identifying the instance and its development adapters.
`contracts/script/NewsPool.sol` builds the local news pool from `fixtures/news-profiles.json`,
with pinned policy identifiers and commit/reveal durations from `fixtures/policy-refs.json` for development and
`fixtures/reference/policy-refs.json` for the reference profile, which people vote in and which therefore gives
them a day for each step. The reference uses illustrative parameters, not validated economics. Development shortens
selected windows, the voting windows in its own relevance policy, without changing stake, penalties or fees.
`contracts/script/DeployTestNetwork.s.sol` uses the same wiring with Kleros and Chainlink in place of the
mock arbitrator and block-hash randomness, and registers the page Kleros shows jurors. Its record names the fast pool's court as
arbitrator; each pool's configuration names its own.

Every module is deployed as code and a `PermanentAddress` that runs it. The pair is recorded in the
`ReleaseDirectory` when it is created, before either exists, because the addresses are predicted. Modules
refer to one another only by permanent address, so a release never has to rewire them. Each permanent address also
asks `Safeguards` whether a stop is in force, and modules reach it as `IProtocolControls` for time,
counted blocks and admission of new money and rounds. The pool registry and the reputation ledger have no
deadlines and use the block's own time. The utility token,
the randomness source and the court are not behind the directory in the local deployment.

## Accuracy

The news pool registry fixes three policy references and pool economics. At creation it checks
ordinary reservations and deadline sequences against the arithmetic limits in `RelevanceRules`.
The claim registry owns revision history, bond-time and eligibility through `ICurationSubject`;
the reputation ledger tracks only pool-author pairs. `contracts/src/core/challenge` sees a pinned target through
`IChallengeSubject`, not the news profile. It owns queue escrow, pull credits, provider callbacks
and dispute records. External adapters report phases separately from the binary arbitrator
callback. `contracts/src/court` holds the adapter to Kleros v2 (AC-15); it serves one challenge manager,
stores nothing and has no owner, so nobody but the court can influence its rulings. The adapter names
`KlerosCaseFile`, a contract without state that turns a dispute into the text jurors see. It escapes what
the parties wrote, so that it stays text inside the page Kleros builds (AC-20). Anyone can drive phases and verdicts in the development mock; it is not a real court. Only the claim registry records reputation outcomes.
The ledger applies calendar decay on read and at each update, without a background job.
The claim registry retains immutable revisions, deposits and confidence snapshots. It sends
publication, eligibility resumption and terminal-exit notifications to the scheduler and reads scores
by current revision. Restoring ordinary eligibility after a defense preserves the existing due time.
A challenge pauses a pending withdrawal; the wait that was left resumes once every
challenge has failed or been cancelled (AC-7).
Every evidence item names its claim revision. Evidence the author adds before a challenge belongs to
every later dispute on that revision; readers derive this from the records, because repeating the items when
a dispute opens would let an author make challenges too expensive to open (AC-17).

The challenge manager credits authors and challengers instead of calling them during settlement; debunking
marks an entire queue refundable at once, with individual collection independent of closure.

## Relevance

`contracts/src/core/relevance` knows items only through `ICurationSubject` and pools through
`IPoolParams`. `CuratorStakeLedger` accounts for the utility tokens it keeps in `StakeVault`: deposits, per-round seat locks, the pool's
accrue-only token balance, curators' rewards, and the escrows for lost stake and leak penalties; it checkpoints seat tickets per
block so a draft reads the snapshot set. Leak reports are sealed and can be
registered only before reveals begin (RL-8). A leak penalty is confiscated into a per-(round, curator)
escrow when the first qualifying proof is included and paid, once the proof window has closed, to the
reporter of the earliest registration with an accepted proof; a sealed registration is unique per
(round, accused curator, seal), so one filed against the wrong curator never blocks the right one. `PoolBudgetLedger` holds only ETH: each pool's jury-service budget, fee
reservations per jury, earned fees and the recipients' entitlements, paid to each recipient's
current receiving address by anyone. `SponsorFund` tracks which part of a pool's budget its sponsors can
take back, in shares, so that one step charges a round to all of them (RL-21). `CuratorStakeLedger` walks the tickets of a draw and locks the seats it finds. It keeps new deposits waiting, in `WaitingStake`, before they give tickets (RL-24). `RelevanceEngine` runs every jury, ordinary or appeal, from
draft to issuance and committee settlement, and calls the appeal module at each issuance.
Issuance fixes each fee's recipient and amount; permissionless settlement of a listed drafted
curator moves the fee for all of its seats into the recipient's entitlement, so no loop over a
whole jury is needed. A failed ordinary round keeps its scheduling slot until every drafted
curator is settled. `OrdinaryRoundScheduler`
is the item registry's lifecycle listener and owns ordinary-round exclusivity, the due order
and appeal-hold resumption. A held item stays queued under a key that never exceeds its true
eligibility (the later of one cadence after it was last seen held and the appeal module's
bound; once the hold has ended, the later of its key and `t_clear + cadence`), so rounds start in `(nextRelevanceRoundAt, itemId)` order without a wake call.
`MedianVote` turns a round's reveals into its score when the ruling is issued, and centres the sums that
penalties read on it (RL-19). `RelevanceRules` is the single definition of the quorum test, of "one cadence after an
anchor" (hold resumption, ordinary replacement, appeal retry) and of which pool parameters
are representable.
Representation, timing and liveness choices are in `docs/decisions/relevance.md`.

## Appeals

`contracts/src/core/appeals/IAppealChains.sol` is the appeal module's seam. The relevance engine
reports to it every valid issuance and every jury abandoned after repeated failed draws, which cancels
the level and makes its contributions refundable (RL-16); the scheduler reports terminal exits. The module opens shared
appeal juries through `IAppealJuryProvider`. It is the single source of each revision's adopted score
and its origin, of the ordinary-round hold, and of each committee's coherence reference. It holds
backer ETH, separate from the pool budget, and pays it to each backer's current receiving address.
Window closures, funding outcomes and chain finality are functions of recorded state and time.
`AppealChains.sol` implements it without an owner. `AppealMath.sol` computes the
inverse-distance payouts exactly in big integers; terms beyond the O-15 bounds make a ruling
unappealable. Payouts are claimed per contribution, so no call has to visit all of a position's backers. The
representation choices are in `docs/decisions/appeals.md`.
