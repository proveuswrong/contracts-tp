# Accuracy decisions

BP denotes the news blueprint, FP the foundational paper. These choices are local implementation
details, not empirical calibration of the mechanism.

| Id | Decision | Serves | Reason |
|---|---|---|---|
| AC-1 | Pool IDs start at one. A zero successor clears the discovery hint; deprecation is one-way and never changes contract eligibility. | BP Pool, Flow A | Interfaces decide which pools to surface. A hint neither migrates a claim nor governs another pool. |
| AC-2 | The development-only mock arbitrator has no jury. Anyone can simulate a phase, a binary ruling or refusal, or a cost-free appeal from its start until strictly before its deadline. Its fixed arbitration fee stays in the mock forever. | BP dispute resolution integration; FP Accuracy layer | Simulate the external boundary with disposable local funds. No funds go to a privileged operator and Truth Post never prices an accuracy appeal. |
| AC-3 | One reputation unit is 10^18 subunits. Apply calendar epochs from Unix time zero by repeated squaring, flooring the retention factor after each square and the balance after each selected factor, in ascending bit order. Floor the retained balance after a slash. | FP Reputation; BP Author Reputation Model | Bound work after long inactivity and retain fractional history. Rounding is a representation choice, not a specified incentive. |
| AC-4 | Each failed court challenge earns the configured reward, including one followed by a queued challenge. A timeout or a refusal earns nothing. Debunking slashes. | BP Flow D step 10, Author Reputation Model and Timeout And Fallback | Neither a timeout nor a refusal is a favorable court ruling. |
| AC-5 | Interpret “bonded claim” as a positive bond, with one wei sufficient. Reject a decrease to zero. | BP lines 11, 77, 164 and Flow H | There is no configurable minimum. Zero collateral would allow exit without the withdrawal cooldown. |
| AC-6 | Use the first successful claim mutation at or after a bond adjustment deadline as its accrual block. Anyone may apply it. Quote the new price as soon as the deadline arrives. Only one adjustment may be pending. | BP Bond Adjustment and Flow C | A timestamp does not identify a historical block. Snapshot before changing rate; never backdate. A cancelled increase returns its extra deposit. |
| AC-7 | Challenge filing closes at the cooldown deadline. Anyone can complete an unchallenged withdrawal then. Only completion or final debunking notifies the scheduler of exit. A challenge cancels withdrawal; successful defense restores editing or live publication, never a cooldown. | BP lines 735–741, 929 and Flow H; O-14 | Pending author resolution of O-14, follow the news-specific transition rather than the general restoration statement in FP Accuracy layer. |
| AC-8 | Revision numbers start at one. Pin a digest of pool, claim, revision, all content references and policy versions. Keep the immutable revision data and optional history pointer. Initial evidence uses content identifiers containing hashes. Additional author evidence before a challenge has challenge ID zero; anyone can append while queued or during the adapter's evidence phase. | BP Claim, EvidenceItem and Flow B | Treat structural presence separately from admissibility and availability. Require a counter-evidence pointer at filing; further evidence never needs to be replayed at activation. |
| AC-9 | Queue order is per claim. On a failed challenge or cancellation the next head alone gets a fresh window. At its deadline anyone can activate it. On debunking all remaining rows immediately read as refunded; anyone can materialize each refund once for its challenger. | BP Flow D steps 5, 9 and 10 | No unbounded refund loop. Author and challenger payments, including bond returns, become pull credits in the challenge manager; only the credited account can send them to a chosen receiver. The pool budget and court receive funds directly. |
| AC-10 | The internal dispute ID equals its challenge ID. Scope external IDs by arbitrator and use the pool ID as the evidence-policy ID. Ruling one means failed challenge, two debunked and zero a refusal or a tie. A refusal fails the challenge at once with source `Refusal`: the counter-stake returns in full, the author keeps the bond and earns nothing, and the tax and court fee stay spent. | BP dispute resolution integration | Author decision on refusals. Nobody proved anything, so nobody is punished, and the claim does not wait out the timeout away from the feed. The cost is that a claim too vague to judge can survive, and be challenged again. |
| AC-11 | Anyone may cover a fee rise for the queue head until it activates or is cancelled. At any time after the cancellation window has ended, anyone may cancel a head whose fee is then short, with a full refund to its challenger. Escrow pays the court first; the unspent part of a top-up returns to its payer, never to the challenger. A lower fee returns the difference. | BP Flow D steps 5 and 9 | Author decision. The pinned text assigns no shortfall, and without a rule a fee rise blocks the claim and its queue indefinitely. Cancellation makes progress independent of anyone paying, at the cost of an exception to "MUST activate". One top-up is held at a time: covering a further rise replaces it and credits the earlier payer, so no refund loop exists. A challenge whose fee is short after its window can be cancelled at once, by the claim author too, even if it was funded when the window ended; there is no second window. |
| AC-12 | Use the challenge ID as the evidence group from filing, including queued submissions. Bind that group to the external dispute at activation without replaying earlier evidence. | BP lines 417–419 and 1336–1337; O-17 | The external dispute may not exist at submission. Author submissions with no challenge have no group and emit only the application evidence event. |
| AC-13 | Reject unrepresentable pools at creation. `RelevanceRules.representable` defines the largest values this implementation can represent for the ordinary fee reservation and three durations: randomness; commit through proof; appeal admission through funding plus cadence. | BP Flow A; O-15 | A pool cannot repair an overflowing reservation or deadline after funds are committed. The duration bounds allow anchor timestamps through `RelevanceRules.TIMESTAMP_HORIZON` (about 8.9 million years after the Unix epoch). These are arithmetic limits, not economic policy. |
| AC-14 | With no ruling by the pool's deadline, either party can end the challenge as failed with source `Timeout`: the counter-stake returns in full and the author keeps the bond. Timeout needs no answer from the court; snapshot its latest phase if available, otherwise keep the last recorded one. | BP Timeout And Fallback | Author decision, departing from the blueprint's debunking by forfeiture. Only the challenger ever owes a court fee, so that branch would take the author's bond whenever the court stalls. The cost is that a challenger who was right wins nothing from a stalled court. |

## Intentional Forge diagnostics

Each row identifies a diagnostic by function and operation. The challenge manager enters its
transient guard before the protected body and clears it on return. The two unguarded payment
entries accept only the immutable subject: one receives a forfeited bond, the other books an
exactly funded credit. Neither can withdraw, settle or change queue order.

| Contract and operation | Diagnostic | Why retained |
|---|---|---|
| PoolRegistry multiplier bound | unsafe-typecast | The fixed scale of 10^18 fits in the 128-bit multiplier field before division. |
| ReputationLedger constructor | missing-zero-check | Deployment must validate the predicted registry addresses together; a nonzero address alone cannot establish correct wiring. |
| ReputationLedger epoch loop | block-timestamp | Calendar epochs use chain time, not block height. |
| ReputationLedger epoch low bit | block-timestamp | Each selected bit applies a power of retention for the same elapsed epoch count. |
| ReputationLedger scale | divide-before-multiply | The remainder term restores all fractional contributions before the final floor while keeping products bounded. |
| MockArbitrator balance | locked-ether | AC-2 excludes fee recipients from the development adapter. |
| MockArbitrator executable phase | block-timestamp | A simulated appeal closes exactly at its deadline. |
| ClaimRegistry initial evidence | require-revert-in-loop | Reject the whole caller-supplied revision on any empty pointer; partial publication is not valid. |
| ClaimRegistry ClaimUpdated | reentrancy-events | Snapshot the resulting state after immutable ledger, manager or lifecycle calls, none of which pays an author or challenger directly. |
| ClaimRegistry withdrawal due | block-timestamp | Cooldown ends at the first timestamp at or beyond the deadline. |
| ClaimRegistry adjustment maturity | block-timestamp | The grace period is in seconds; AC-6 defines the corresponding accrual block. |
| ChallengeManager onChallengeOpened | reentrancy-no-eth | The guard is already set when the subject pauses the claim and may credit a cancelled increase. |
| ChallengeManager activation ChallengeUpdated | reentrancy-events | The guarded activation writes active status before announcing it and calling the court. |
| ChallengeManager activation QueueUpdated | reentrancy-events | The active head is installed before the log and cannot be replaced during the protected call. |
| ChallengeManager AccuracyCredit | reentrancy-events | Each log follows its own balance increase; a new credit during withdrawal follows the original debit log. |
| ChallengeManager MetaEvidence | reentrancy-events | The pool marker is set before emission and before the guarded dispute creation. |
| ChallengeManager createDispute | arbitrary-send-eth | Only the immutable pool court receives the fee, bounded by this challenge's escrow. |
| ChallengeManager Dispute | reentrancy-events | The external identifier is available only upon return; the guard bars synchronous adjudication. |
| ChallengeManager DisputeUpdated | reentrancy-events | Mirror the court result before reporting its stored phase; protected calls serialize updates. |
| ChallengeManager EvidenceAdded | reentrancy-events | The immutable item is stored before emission; guarded admission prevents a competing append. |
| ChallengeManager Evidence | reentrancy-events | The pool lookup is read-only; the group is fixed by the already stored challenge. |
| ChallengeManager appealPeriod | unused-return | Only the deadline is mirrored; the external court alone enforces the start of its appeal period. |
| ChallengeManager onChallengeResolved | reentrancy-no-eth | The guard and finalized status precede the subject callback; forfeited collateral returns through the subject-only receiver. |
| ChallengeManager settlement ChallengeUpdated | reentrancy-events | Report the final outcome after atomic settlement, with no call to either party's wallet. |
| ChallengeManager settlement QueueUpdated | reentrancy-events | Report the queue after resolution; protected entry prevents a head change during settlement. |
| ChallengeManager onQueueEmptied | reentrancy-no-eth | The last cancellation removes the head before the guarded callback restores the subject. |
| ChallengeManager window check | block-timestamp | The cancellation window excludes its end, which is the first instant of activation. |
| ChallengeManager cancellation QueueUpdated | reentrancy-events | Report the new head or the empty queue after subject restoration, still under the guard. |
| ChallengeManager timeout check | block-timestamp | Measure the full timeout from activation, not the earlier filing time. |
