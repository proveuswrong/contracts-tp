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

## Classes

- RS: resolved by a newer shared mechanism decision (FP text or a closed shared issue)
- RB: resolved by the blueprint itself once read in full; listed because a builder raised it
- PG: resolved only for the public-goods application, so not importable
- OPEN: genuinely open; see `open-questions.md`
- CONFLICT: FP and BP disagree; the lead's ruling is recorded here and the conflict is flagged for the author

## Classification

### Challenge settlement and court-adapter boundaries

| Gap | Class | Basis and applicability |
|---|---|---|
| Timeout "paid their share" when only the challenger pays a DDR fee | OPEN (O-1) | BP L1344-1366 vs BP L912, L945, FP L225-227. CP L108-114 settles timeouts for public goods only (SQ L65), and its refund rules contradict BP L1352 |
| Counter-stake split (FP L227, L551) vs the timeout refund (BP L1352) | RB | FP has no timeout concept and leaves DDR process to the court (FP L226); BP L1352 carves timeouts out of the challenger-loss rule |
| Reputation reward on a timeout `ChallengeFailed` | RB | None: FP L541 and BP L1160 grant it on a final ruling, and a timeout is not a ruling (BP L1352). A timeout `Debunked` applies all effects (BP L1354) |
| Reputation reward when a queued challenge remains | RB | Due on every final `ChallengeFailed` ruling (BP L1160, FP L541); BP L930 is silent on it rather than denying it |
| Court boundary and intervention authority | RS | Kleros-like court adapter (#181); no exceptional-intervention power (#183). Both are shared decisions recorded for the companion, and they agree with BP L1324-1372 |
| Accuracy appeal crowdfunding | OPEN (O-2) | BP L1368-1372 forbids a Truth Post appeal layer; Kleros v1 has no side crowdfunding |
| Ruling 0 (refusal to arbitrate) | OPEN (O-12) | BP L1334 defines two rulings only |
| Evidence window end | OPEN (O-8) | BP L419 |
| `Evidence` keyed by dispute (BP L1336) | RB | ERC-1497 keys `Evidence` by evidence group, and `Dispute` links the group (BP L1337), so each challenge has a group from filing and queued-challenge evidence is emitted on it |
| Pre-challenge author evidence in a later dispute | OPEN (O-17) | BP L404 allows it but gives it no group |
| Arbitration cost drift for queued challenges | OPEN (O-13) | BP L923, L927. Lead ruling: revert activation on a shortfall with no top-up, because every remedy adds a rule and contradicts the blueprint's "MUST activate". The path is live only with a fixed-price adapter, and the development mock is fixed-price |
| One MetaEvidence per pool | RB | BP L1338 |
| Queue cancellation window | RB | BP L927, L929-930 |
| Zero author bond | RB | A claim is "bonded" (BP L11, L164; FP L156, L223); BP L77 sets no minimum. Lead ruling: positive bond required, 1 wei allowed, no configurable minimum |
| Failed challenge during a withdrawal cooldown | CONFLICT (O-14) | FP L227 and L238 restore `WithdrawPending`; BP L739, L741, L929 return to `Live`. Lead ruling: follow BP, which is complete, whereas FP is silent on what restoring a cooldown means |
| Challenge at or after the cooldown deadline | RB | Rejected: challenges are allowed "during cooldown" (BP L738), and cooldown end triggers the bond return (BP L735, L1109). Terminal exit keys on the completed withdrawal (BP L1014) |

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
| Appeal retries | RS | No retry cap; terms and reservations are kept (FP L341, L423) |
| Ordinary resumption after an appeal hold | RS | One full cadence after the last hold ends, with no catch-up backlog (FP L421). This is shared scheduling text, so it applies to news |
| Retry and replacement anchor | OPEN (O-3) | FP L423 "existing cadence"; BP L783, L984-985, L1000 |
| Appeal jury draw failure | OPEN (O-4) | FP L513 lists exceptional cancellation outcomes as open work |
| Representation bounds on appeal targets, stake totals and seats | OPEN (O-15) | FP L513 leaves numerical representation open. The stake bound is about 7.9e10 whole tokens at 18 decimals, so it could bind a high-supply utility token |
| Immediate ordinary retry | RB | None for news (BP L783, L984, L1012) |
| Scheduler order | RB | BP L970-971; the funding reservation is a pool constant, so funding cannot reorder |
| Fresh nomination for changed work | PG | CP L157; news reassesses the pinned revision under BP |

### Curator eligibility, incentives and settlement

| Gap | Class | Basis and applicability |
|---|---|---|
| Leak-proof construction and the mempool front-running hazard | OPEN (O-5) | FP L333-341, L513; BP L1395. Lead ruling: implement FP literally and leave the deadline change to the author. #209 makes the leak proof reveal-independent, and BP sets the news leak multiplier |
| Leak penalty enforcement moment | OPEN (O-16) | FP L341 acknowledges the withdrawal window before enforcement without fixing when enforcement happens |
| Stake finalization (`Pending -> Active`) | OPEN (O-6) | BP L805, L952 |
| Auto-exit after missed rounds | OPEN (O-7) | BP L1004 is a SHOULD. Lead ruling: not implemented; non-participation events are emitted |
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
| No owner, pause or upgrade | RS | FP L189; #183 |
| Gas cap per transfer in permissionless collection | RS | FP L509 requires that batch payouts settle independently and that a rejected transfer stay reserved, so a cap is faithful for batches. Recommended: leave a recipient-triggered single collection uncapped, because otherwise a contract recipient with an expensive receive is never paid |
| Receiving-address resolution at payment | RS | FP L499-511: direct-call authorization; signed updates are optional |
| Wallet fixed at accrual | PG | CP L177 contradicts FP L507, so it stays public-goods-only |
| Funding allocation: proportional shares, caps, holdback, accrual | PG | CP L163-177; news has no beneficiary funding |
| Joint credit and recusal | PG | CP L79 |
| Licence of this project | OPEN (O-9) | A decision for the user |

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
- The companion's court-timeout cashflow table (CP L108-114): SQ L65 labels it an application rule, and it contradicts BP L1352.
- The wallet fixed at accrual (CP L177): it contradicts the shared rule at FP L507.
- The workshop's point scores, equal seats and fixed leak bounty fraction ([WS game constants](https://github.com/0xferit/decentralized-curation/blob/e215218413c052747bc9f3a7205a094d434fa6dc/public/core.js#L5-L10)): these are teaching simplifications that are not normative and conflict with stake-weighted seats (FP L250-266) and the news leak rule.

## Reuse of existing code

Nothing is reusable verbatim.

- [contracts-tp](https://github.com/proveuswrong/contracts-tp) (MIT, Prove Us Wrong 2022): this is the accuracy-only minimum viable product. It has admin-set challenge tax, treasury and dispute parameters, a publishing lock and permissionless categories, and no challenge queue or revision pinning (IR "What Is Implemented On-Chain" and "What Is Missing Relative To The Thesis"). Its appeal default-win logic is unreachable for `Debunked` (IR "Historical appeal-resolution bug and source repair"). Several payouts ignore a failed `send` after clearing the accounting, which breaks the retry rule at FP L509 (IR "ETH transfer reliability"). Its ERC-792 and ERC-1497 wiring and its appeal crowdfunding in the arbitrable contract are a pattern reference only, relevant to O-2.
- [subgraph-tp](https://github.com/proveuswrong/subgraph-tp) and [webapp-tp](https://github.com/proveuswrong/webapp-tp): these index and render the minimum viable product's events and model, which this implementation does not share. Their LICENSE files are MIT. However, the subgraph's package manifest declares `UNLICENSED` and the web application's declares no licence, so the licence would need confirming before any reuse.
- WS: a GPL-3.0 off-chain JavaScript game on a Cloudflare worker. It is not normative and is incompatible with this project's MIT files unless the user decides otherwise (O-9).
