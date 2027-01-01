# Reconciliation with the public-goods work

Truth Post and the public-goods curation application implement the same Decentralized Curation
framework. This document classifies each gap or apparent contradiction in the Truth Post
specification against the newer shared and public-goods decisions. It cites the sources and does
not restate them. Genuinely open items are tracked in `open-questions.md` by their `O-` identifier.

## Sources

All manuscript references are at revision `1960ff0` and are cited by line (`L`):

- BP: the [Truth Post blueprint](https://github.com/0xferit/manuscript-decentralized-curation/blob/1960ff081da98a731bee1cae9866a1644c87a932/projects/truth-post/blueprint.md), which governs news rules
- FP: the [foundational paper](https://github.com/0xferit/manuscript-decentralized-curation/blob/1960ff081da98a731bee1cae9866a1644c87a932/paper.qmd), which governs shared rules
- CP: the [public-goods companion paper](https://github.com/0xferit/manuscript-decentralized-curation/blob/1960ff081da98a731bee1cae9866a1644c87a932/projects/rpgf/companion-paper/manuscript.md), which governs public-goods rules
- SQ: the companion's [source and open-questions record](https://github.com/0xferit/manuscript-decentralized-curation/blob/1960ff081da98a731bee1cae9866a1644c87a932/projects/rpgf/companion-paper/source-and-open-questions.md)
- IR: the [Truth Post implementation report](https://github.com/0xferit/manuscript-decentralized-curation/blob/1960ff081da98a731bee1cae9866a1644c87a932/projects/truth-post/implementation-report.md)
- WS: the [workshop repository](https://github.com/0xferit/decentralized-curation/tree/e215218413c052747bc9f3a7205a094d434fa6dc)
- `#n`: an issue or pull request in the [manuscript repository](https://github.com/0xferit/manuscript-decentralized-curation)
- AC-n and RL-n: implemented rulings in `docs/decisions/accuracy.md` and `docs/decisions/relevance.md`

## Classes

- RS: resolved by a newer shared mechanism decision (FP text or a closed shared issue)
- RB: resolved by the blueprint itself once read in full; listed because a builder raised it
- AUTHOR: decided by the specification's author for this implementation; the pinned text does not say it
- PG: resolved only for the public-goods application, so not importable
- OPEN: genuinely open; see `open-questions.md`
- CONFLICT: FP and BP disagree; the lead's ruling is recorded here and the conflict is flagged for the author

## Classification

### Challenge settlement and court-adapter boundaries

| Gap | Class | Basis and applicability |
|---|---|---|
| Timeout "paid their share" when only the challenger pays a DDR fee | AUTHOR | BP L1344-1366 vs BP L912, L945, FP L225-227. The author never owes a fee, so a party with no payment due has met its obligation (the reading of CP L108-114, adopted by the author for news) and no timeout debunks. This departs from BP L1349; implemented as AC-14 |
| Counter-stake split (FP L227, L551) vs the timeout refund (BP L1352) | RB | FP has no timeout concept and leaves DDR process to the court (FP L226); BP L1352 carves timeouts out of the challenger-loss rule |
| Reputation reward on a timeout `ChallengeFailed` or with a queue remaining | RB | FP L541, BP L930, L1160, L1352-1354; implemented as accuracy decision AC-4 |
| Court boundary and intervention authority | RS | Kleros-like court adapter (#181); no exceptional-intervention power (#183). Both are shared decisions recorded for the companion, and they agree with BP L1324-1372 |
| Accuracy appeal crowdfunding | AUTHOR | BP L1368-1372 forbids a Truth Post appeal layer and assumes Kleros v1, which leaves crowdfunding to the arbitrable contract. The author chose Kleros v2, whose court runs it; implemented as AC-15 |
| Ruling 0 (refusal to arbitrate, or a tie) | AUTHOR | BP L1334 defines two rulings only. The challenge fails and nobody is punished; implemented as AC-10 |
| Evidence window end | AUTHOR | BP L419 names the court's evidence phase, which returns after an appeal; implemented as AC-16 |
| `Evidence` keyed by dispute (BP L1336) | RB | ERC-1497 keys `Evidence` by evidence group, and `Dispute` links the group (BP L1337); implemented as AC-12 |
| Pre-challenge author evidence in a later dispute | AUTHOR | BP L404 allows it but gives it no group. It belongs to every later dispute on the same revision; implemented as AC-17 |
| Arbitration cost drift for queued challenges | AUTHOR | BP L923 and L927 assign no shortfall. The author chose an open top-up with cancellation as the fallback, an exception to the "MUST activate" of BP L927; implemented as AC-11 |
| One MetaEvidence per pool | RB | BP L1338 |
| Queue cancellation window | RB | BP L927, L929-930 |
| Zero author bond | RB | A claim is "bonded" (BP L11, L164; FP L156, L223) and BP L77 sets no minimum; lead ruling implemented as AC-5; the author later set a minimum (AC-19) |
| Failed challenge during a withdrawal cooldown | AUTHOR | FP L227, L238 vs BP L739, L741, L929. FP restores the prior state but does not say what that means for a cooldown; the author resumes the wait that was left. This departs from BP; implemented as AC-7 |
| Challenge at or after the cooldown deadline | RB | BP L735, L738, L1014, L1109; implemented as AC-7 |

### Revision-pinned assessments and dispute targets

| Gap | Class | Basis and applicability |
|---|---|---|
| Challenge target pinning | RS | FP L224-225 pins the revision, manifest and bond at filing; BP L450 agrees |
| Relevance round target pinning | RB | BP L516 |
| Two-asset rule (ETH fees, utility-token coherence) | RS | FP L278, L291; #141 |
| Coherence graded against the chain-final ruling | RS | FP L293-307; #160, #162. This is shared mechanism, so it applies to news |

### Appeals versus ordinary reassessment

| Gap | Class | Basis and applicability |
|---|---|---|
| `appealWindowSeconds` (BP L244) vs the admission and funding windows | RS | `appealWindowSeconds` is the admission duration; the funding duration is a separate parameter (FP L370-377) |
| Pool parameters missing from BP | RS | Proof window (FP L327), contribution multiplier above one half (FP L385), ETH budget per seat (FP L278, L289), randomness deadline (BP L985) |
| A jury's score | AUTHOR | FP step 6 and BP L1003 take the weighted mean. The author chose the weighted median, also as the centre of dispersion and penalties; implemented as RL-19 |
| Quorum | AUTHOR | FP step 6 requires four fifths of the drawn weight. The author chose two thirds; implemented as RL-20 |
| Appeal retries | RS | No retry cap; terms and reservations are kept (FP L341, L423) |
| Ordinary resumption after an appeal hold | RS | One full cadence after the last hold ends, with no catch-up backlog (FP L421; RL-13). This is shared scheduling text, so it applies to news |
| Retry and replacement anchor | OPEN (O-3) | FP L423 "existing cadence"; BP L783, L984-985, L1000 |
| Zero-funded proposals delaying the appeal jury | AUTHOR | FP L370-381 admits them. The author requires a minimum first contribution; implemented as AP-11 |
| Finality-time credits without a transaction | OPEN (O-19) | FP L415 vs L462, L307 |
| Appeal jury draw failure | AUTHOR | FP L513 lists exceptional cancellation outcomes as open work. A bounded number of failed draws cancels the level and refunds its backers; implemented as RL-16. FP L423's unlimited retry concerns failed quorums and is kept |
| Representation bounds on stake, seats, timestamps, durations and appeal targets | OPEN (O-15) | FP L513 leaves numerical representation open; the limits and their consequences are listed in `open-questions.md` |
| Immediate ordinary retry | RB | None for news (BP L783, L984, L1012) |
| Scheduler order | RB | BP L970-971; an unfunded head item pauses the pool instead of being skipped (RL-11) |
| Fresh nomination for changed work | PG | CP L157; news reassesses the pinned revision under BP |

### Curator eligibility, incentives and settlement

| Gap | Class | Basis and applicability |
|---|---|---|
| Leak-proof construction and the mempool front-running hazard | AUTHOR | FP L333-341, L513; BP L1395. The author closes registration when reveals begin and requires a seal; implemented as RL-8. #209 makes the leak proof reveal-independent, and BP sets the news leak multiplier |
| Self-report of a leak (reporter is the accused curator) | RB | No identity exclusion is imposed, and a coalition, including one actor with two addresses, keeps the transferred tokens and fee (BP L1235; FP L341). A self-report is the single-address case: its net leak penalty is zero and its earlier registration outranks a later honest report. FP L333 requires independent possession only in the sense of not learning the opening from public data. Recorded as a limitation |
| Leak penalty enforcement moment | OPEN (O-16) | FP L341 acknowledges the withdrawal window before enforcement without fixing when enforcement happens |
| Stake finalization (`Pending -> Active`) | AUTHOR | BP L805, L952. A deposit waits before it gives tickets (RL-24) |
| Auto-exit after missed rounds | AUTHOR | BP L1004 is a SHOULD. The author leaves absent curators in place; missed rounds forfeit their locks and emit events (RL-10) |
| Legacy reward fields | RB | BP L238, L601; the round reward floor is derived (`decisions.md`, D-006) |
| Exact numerical comparisons | RS | FP L268, L302, L318, L457, L488 define the floors; integer forms exist (`decisions.md`, D-003) |
| Reputation decay arithmetic | OPEN (O-10) | BP L1159-1161; FP L541, L513 |
| Equal seats and point scores | PG | WS-only simplification; FP L250-266 defines stake-weighted seats |

### Deadlines, forfeiture, cancellation and liveness

| Gap | Class | Basis and applicability |
|---|---|---|
| Commit and reveal windows in the policy document (BP L332-333) vs on-chain enforcement | RS | Lead ruling: on-chain pool parameters are canonical, and the content linter checks the policy document against them |
| Bond adjustment timing vs per-block confidence | OPEN (O-11) | BP L853-866 |
| Terminal-exit appeal continuation | RS | FP L401-417; BP L1006-1039 applies it to news |
| Pool utility-token balance | RB | Accrue-only: no spending rule exists (BP L1065; FP L305, L323, L325). Lead ruling: accepted, and reported to the user |

### Asset-specific accounting and immutable execution

| Gap | Class | Basis and applicability |
|---|---|---|
| No owner, pause or upgrade | RS | FP L189; #183. The implementation departs from it until the power to release code ends (REL-1) |
| Gas cap per transfer in permissionless collection | RS | FP L509 requires batch payouts to settle independently and a rejected transfer to stay reserved. Implemented as RL-6 |
| Receiving-address resolution at payment | RS | FP L499-511: direct-call authorization; signed updates are optional |
| Wallet fixed at accrual | PG | CP L177 contradicts FP L507, so it stays public-goods-only |
| Funding allocation: proportional shares, caps, holdback, accrual | PG | CP L163-177; news has no beneficiary funding |
| Joint credit and recusal | PG | CP L79 |
| Licence of this project | AUTHOR | D-011 in `decisions.md` |

## Transfers from the public-goods work

These newer decisions came out of the public-goods work, and each one applies to Truth Post because
it changed shared mechanism text, not companion-only text:

- A court adapter with a Kleros-like boundary, and no exceptional-intervention power (#181, #183). The news challenge manager talks to the court through one adapter interface and has no administrative escape hatch.
- Coherence graded against the chain-final ruling (#160, #162). Curator settlement in news rounds waits for appeal-chain finality.
- The two-asset rule and the fix for dispersion padding (#141). This governs the ETH and utility-token ledgers in every pool.
- A reveal-independent leak proof (#209). Its review noted that FP leaves the leak multiplier undefined; BP fixes it for news.
- From the workshop's practice of persisting a sealed value locally before transmitting it ([WS architecture map](https://github.com/0xferit/decentralized-curation/blob/e215218413c052747bc9f3a7205a094d434fa6dc/ARCHITECTURE.md)): the web client stores the commit salt before sending the commit transaction. Only the practice transfers, not the code.

## Not imported

These stay out of Truth Post, each for the reason given:

- Funding allocation (proportional shares, caps, holdback, accrual; CP L163-177): news has no beneficiaries, and FP L244-246 leaves allocation to the application.
- Nomination attribution, joint credit, recusal and fresh nomination for changed work (CP L79, L157): these are public-goods eligibility rules.
- The companion's court-timeout cashflow table (CP L108-114): SQ L65 labels it an application rule, and its default for an unpaid challenger contradicts BP L1352. Only its reading of an obligation that never fell due is adopted, by author decision (AC-14).
- The wallet fixed at accrual (CP L177): it contradicts the shared rule at FP L507.
- The workshop's point scores, equal seats and fixed leak bounty fraction ([WS game constants](https://github.com/0xferit/decentralized-curation/blob/e215218413c052747bc9f3a7205a094d434fa6dc/public/core.js#L5-L10)): these are teaching simplifications that are not normative and conflict with stake-weighted seats (FP L250-266) and the news leak rule.

## Reuse of existing code

Nothing is reusable verbatim.

- [contracts-tp](https://github.com/proveuswrong/contracts-tp) (MIT, Prove Us Wrong 2022): this is the accuracy-only minimum viable product. It has admin-set challenge tax, treasury and dispute parameters, a publishing lock and permissionless categories, and no challenge queue or revision pinning (IR "What Is Implemented On-Chain" and "What Is Missing Relative To The Thesis"). Its appeal default-win logic is unreachable for `Debunked` (IR "Historical appeal-resolution bug and source repair"). Several payouts ignore a failed `send` after clearing the accounting, which breaks the retry rule at FP L509 (IR "ETH transfer reliability"). Its ERC-792 and ERC-1497 wiring and its appeal crowdfunding in the arbitrable contract are a pattern reference only.
- [subgraph-tp](https://github.com/proveuswrong/subgraph-tp) and [webapp-tp](https://github.com/proveuswrong/webapp-tp): these index and render the minimum viable product's events and model, which this implementation does not share. Their LICENSE files are MIT. However, the subgraph's package manifest declares `UNLICENSED` and the web application's declares no licence, so the licence would need confirming before any reuse.
- WS: a GPL-3.0 off-chain JavaScript game on a Cloudflare worker. It is not normative; D-011 in `decisions.md` covers reuse of its code.
