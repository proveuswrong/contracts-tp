# Open questions

Specification gaps that the pinned sources do not settle. Each one names the path it blocks and
the interface that isolates it. Nothing here is settled by this implementation: where the lead
recorded an interim ruling the row points to it in `reconciliation.md`, and the question stays open for the author.

Source abbreviations and line citations (`L`) are defined in `reconciliation.md`, which also
argues why each item is open. "Proposed" in the last column means the owning builder has not yet confirmed that their code isolates the path that way.

| Id | Question | Source | Blocked path | Isolated behind |
|---|---|---|---|---|
| O-1 | What is each party's "share" in a DDR timeout? Only the challenger pays a DDR fee; no author payment exists | BP L1344-1366 vs BP L912, L945, FP L225-227; CP L108-114 is public-goods-only (SQ L65) | Timeout resolution branch selection | `IDisputeAdapter.paidShares` (`contracts/src/core/challenge/IArbitrator.sol`); only the development `MockArbitrator` answers it |
| O-2 | Who implements accuracy appeal crowdfunding with Kleros v1, which has no side crowdfunding, and with what reward logic? | BP L933, L1368-1372; issue #181 | Accuracy appeals beyond a plain arbitrator appeal | Proposed: the challenge manager holds no appeal code; appeals stay on the court side of the adapter |
| O-3 | From when does "the next cadence" or "the existing cadence" count after a failed attempt (ordinary replacement, appeal retry)? | BP L783, L984-985, L1000; FP L423 | Due time of a replacement round or appeal retry | Proposed: one next-attempt-time function in the round engine and one in the appeal engine |
| O-4 | What happens when an appeal jury cannot be drawn (no backed seat, randomness unavailable, iteration cap reached)? | FP L513 ("exceptional cancellation outcomes"), FP L423 | Appeal attempt after a failed draft | Proposed: a distinct draw-failed attempt outcome, treated as a fee-free failed attempt that keeps reservations, positions and the hold |
| O-5 | How is a leak proof constructed and validated? Under on-chain inclusion order, a front-runner can copy an honest reveal from the mempool and register it first | FP L333-341, L513; BP L1395 | Leak report acceptance | Proposed: one qualifying-report predicate in the round engine; interim lead ruling in `reconciliation.md` |
| O-6 | What is "stake finalization" (curator stake `Pending -> Active`)? | BP L805, L952 | Curator stake status | Proposed: stake ledger status function |
| O-7 | Auto-exit after more than three missed rounds in 30 days (SHOULD): what counts as missed, which window, and what happens to locks? | BP L1004, L806 | Curator auto-exit | Nothing to isolate: the path is absent; interim lead ruling in `reconciliation.md` |
| O-8 | When does the evidence window close? ERC-792 exposes no evidence phase | BP L419 | Evidence acceptance for an active dispute | Proposed: `IDisputeAdapter.disputePhase`; evidence is accepted while the phase is `Evidence` |
| O-9 | Which licence does this project use? (A decision for the user) | Team brief; the workshop is GPL-3.0 | Any reuse of workshop code | Current files are MIT; no workshop code is copied |
| O-10 | How is reputation decay rounded and represented? | BP L1159-1161, FP L541, FP L513 | Reputation decay arithmetic | `ReputationLedger._decayed` (`contracts/src/truthpost/ReputationLedger.sol`) |
| O-11 | Bond adjustments mature in seconds, but confidence accrues per block: which block switches the accrual rate? | BP L860-866, Claim fields `lastConfidenceAccrualBlock` | Confidence accrual across a bond change | Proposed: `ClaimRegistry._applyMatureAdjustment`, applied lazily at the first claim-touching transaction at or after maturity, without backdating |
| O-12 | How is an arbitrator ruling of 0 (refusal to arbitrate) handled? | BP L1334 (`numberOfRulings = 2`) | Ruling mapping | Proposed: `ChallengeManager.rule`; refusal maps to no outcome, so only the timeout path resolves the challenge |
| O-13 | A queued challenge escrows the arbitration fee at filing: what happens if the arbitration cost has changed by activation? | BP L923, L927 | Activation of a queued challenge | Proposed: `ChallengeManager._createDispute`, which reverts with a named error on a shortfall and refunds any excess |
| O-14 | A challenge filed during a withdrawal cooldown then fails. FP restores the pre-challenge state (`WithdrawPending`); BP cancels the withdrawal and returns to `Live`. Which applies, and if FP, does the cooldown resume or restart? | FP L227, L238, L158 vs BP L739, L741, L929 | Claim state after a failed challenge that was filed during cooldown | Proposed: `ClaimRegistry._restoreAfterDefense`; interim lead ruling in `reconciliation.md` |
