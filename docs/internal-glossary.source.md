# Internal glossary

These terms describe the accounts, records and actions of the contracts, for engineering and review. Names in code style are taken from the Solidity sources and keep their spelling. The webapp repository has the glossary of the words people read on the website. Where the two differ, the website's word is given here.

To change a term, edit `docs/internal-glossary.source.md` and run `node docs/internal-glossary.mjs`.

## Actors

| Term | Meaning |
|---|---|
| Pool | One set of rules with its own curators, budget and claims, as {{Pool}}. The website says newspaper. |
| Pool creator | The account recorded in {{Pool.createdBy}}. It can call {{deprecatePool}} and {{setSuccessor}} to advise readers, and it cannot change the pool's rules. The website says founder, and calls a deprecated pool no longer recommended. |
| Author | The account recorded in {{Claim.author}}. Only it can amend a claim, or start a bond adjustment or a withdrawal. Once due, anyone can carry those two out. The website says revise for amend. |
| Challenger | The account recorded in {{Challenge.challenger}}. It pays the counter-stake, the tax and the arbitration fee quoted at filing, which the website calls challenger's bond, challenge tax and court fee. If the fee has risen by the time the challenge is next in the queue, anyone can top it up. |
| Curator | An account with an active {{CuratorStake}} in a pool. Each pool keeps its own stakes. |
| Drafted curator | A curator with at least one seat in a round, listed by {{draftedCurators}}. The website says drawn. |
| Registrant, reporter | Whoever sends {{registerSealedLeak}}, and the account bound into the seal. They can differ. The reporter of the earliest registered report that is proved is paid. |
| Backer | The account recorded in {{ContributionRecord.backer}}. |
| Owner, guardian | The keys first set by {{ReleaseTerms}}. The owner can replace code and, with {{setGuardian}}, the guardian. Both can pause and stop. These powers end for good at {{ReleaseTerms.endsAt}}, or earlier with {{endPower}}. The website calls them the operator. |

## Claims and challenges

| Term | Meaning |
|---|---|
| Item | What the core mechanism scores. The round scheduler reaches it through {{ICurationSubject}}, and challenges through {{IChallengeSubject}}. In the news profile an item is a claim, and the two share their identifier. |
| Claim manifest | The document behind {{RevisionInput.claimManifestCid}}: headline, summary, timeframe and propositions. The website says claim text, and statements for its propositions. |
| Revision | One published {{RevisionInput}}, kept for good. {{Revision.targetId}} hashes it together with its pool, claim, number and policy versions. |
| Assessment target | The revision a round scores, as {{AssessmentTarget}}. It is fixed when the jury opens. |
| Operational state | {{OperationalState}}: what can be done with a claim now. |
| Adjudication outcome and source | {{AdjudicationOutcome}} says how the last challenge to the current revision ended, and {{AdjudicationSource}} what ended it: a court ruling, a timeout or a refusal. The website says court deadline for the timeout. |
| Confidence integral | The sum, over the counted blocks spent {{OperationalState.Live}}, of the bond in force at each. {{Claim.confidenceIntegral}} holds it up to the block where it was last recorded, and {{confidence}} adds the blocks since while the claim is live. It restarts at zero with each revision. |
| Counted blocks | {{countedBlocks}}: block numbers less those skipped by emergency stops. A stop skips every block until someone settles it, even after its time is over. |
| Protocol time | {{time}}: seconds since 1970 less the time spent in emergency stops. The deadlines of claims, challenges, rounds and appeals are measured with it. The court keeps its own time. |
| Escrow | The sum a challenger pays when filing, {{filingCost}}. The contracts hold it while the challenge is queued. |
| Queue head | The challenge in {{ChallengeQueue.firstQueuedChallengeId}}. Once no challenge is active, its challenger has {{=CANCELLATION_WINDOW}} to cancel it. |
| Activation | The step that opens the dispute at the court and pays the tax and the fee. The website says case for the dispute. If a queue head has still not been activated {{=ACTIVATION_PERIOD}} after its window, anyone can end the queue. |
| Refusal | The court refused to decide or its vote was tied, which arrives as the ruling {{AdjudicationOutcome.Unchallenged}}. The challenge fails and the counter-stake returns. |
| Credit | Ether owed to an author, a challenger or whoever topped up a fee, in {{creditOf}}. Only its owner can withdraw it. The website says bonds and challenge refunds, and that the owner collects them. |

## Stakes, juries and rounds

| Term | Meaning |
|---|---|
| Seat size | {{RelevanceParams.seatSize}}: the stake one seat locks, and the stake that gives one ticket. |
| Ticket | One entry in the draw. A curator has as many as whole seat sizes in the deposit, locked or not, but without its waiting stake. |
| Waiting stake | {{CuratorStake.waiting}}: deposits that have not yet waited {{waitSeconds}} or that nobody has activated since with {{activate}}. |
| Snapshot | The block before a round opened, {{Timetable.snapshotBlock}}. The draft draws from the tickets of that block. |
| Jury | One ordinary round, or one appeal level with all its attempts. It holds the reservation of fees. |
| Attempt | A round seen as one try of its jury. An appeal jury retries with {{retryJury}}, and is abandoned after {{=MAX_FAILED_DRAWS}} attempts that could not be drawn, or once a retry finds that the appeal's money cannot cover both the jury's full fees and {{RelevanceParams.maxRandomnessFeeWei}}. |
| Draft | The random draw of a jury's seats by {{draft}}, which locks each seat's stake. A large one takes several calls; {{DrawContinues}} asks for the next. |
| Report | A curator's score, {{SeatView.reportThousandths}}, from 0 to {{=REPORT_GRID}}. The website says vote. |
| Commitment | The hash from {{commitmentHash}}. It binds the chain, the engine, the round, the curator, the report and the salt. |
| Salt | The random value that hides a report behind its commitment. The website says secret. |
| Opening | A report together with its salt. |
| Valid seats | Seats whose curator revealed in time, {{RevealAggregate.validSeats}}. |
| Quorum | {{meetsQuorum}}: seats were drawn, and at least {{=QUORUM_NUMERATOR}} in {{=QUORUM_DENOMINATOR}} of them are valid. |
| Relevance ruling | A jury's issued score, announced by {{RulingIssued}}. It is the seat-weighted median of the reports. The website says score, and keeps ruling for the court. |
| Seal | The hash from {{leakSealHash}} that registers a leak report. It also binds the reporter and a nonce. |
| Proof cutoff | {{Timetable.proofCutoff}}: the end of the proof window. Before it, a registered report can be proved; from then on, the round can be completed. |
| Committee | The drafted curators of a round, whom {{settleCommittee}} settles together. In a round that issued a ruling it grades those who revealed against the reference ruling. The website says jury. |
| Reference ruling | The last ruling of the appeal chain, from {{committeeReference}}. Every round of the chain that issued a ruling is graded against it. |
| Coherent | Said of a report no further from the reference score than {{RelevanceParams.coherenceKWad}} times the dispersion, which is at least {{RelevanceParams.epsilonSigmaWad}}. |
| Non-participation | Failing to reveal. It costs what is left of the round's lock (RL-23 in `docs/decisions/relevance.md` says who gets it). |
| Cadence | {{RelevanceParams.cadenceSeconds}}: the wait before a claim's next ordinary round, and before a failed appeal jury is retried. |

## Appeals

| Term | Meaning |
|---|---|
| Chain | All appeals that follow one ordinary ruling, as {{ChainRecord}}. While it is not final it holds back the claim's ordinary rounds. |
| Level | One appeal window about one ruling, as {{LevelRecord}}. |
| Position | A score proposed at a level and the money behind it, as {{PositionRecord}}. The website says proposed score. |
| Contested | Said of a level with {{=CONTESTED_POSITION_COUNT}} or more fully funded positions. It needs a larger jury. |
| Forfeiture | The adoption of the only fully funded position, as {{ScoreOrigin.Forfeiture}}. The website says only fully funded score. |
| Terminal score | The score at which a chain becomes final, from {{chainFinality}}. Payouts are measured from it. The website says final score. |
| Adopted score | The score of a revision, from {{adoptedScore}}. {{ScoreOrigin.None}} means there is none, which is never a zero. |
| Entitlement | What a contribution can collect: {{EntitlementKind.Locked}}, {{EntitlementKind.Refund}} or {{EntitlementKind.Payout}}. |

## Budget and payments

| Term | Meaning |
|---|---|
| Service budget | A pool's ether for service fees and random values, as {{PoolRewardBudget}}. The website says budget. |
| Reservation | The part of a budget set aside for one jury, from {{reservation}}. |
| Unencumbered | The part of a budget no jury has reserved, {{PoolRewardBudget.unencumberedWei}}. |
| Sponsor | An account that topped up a budget and can take back its part of what rounds have neither spent nor reserved, as {{Sponsorship}}. |
| Notice | How long ahead a sponsor announces a withdrawal: {{=NOTICE_SECONDS}}. |
| Service fee | {{RelevanceParams.ethFeePerSeatWei}} for each valid seat of an issued round. A proved leak sends it to the reporter. The website says curator pay. |
| Curator tax | {{taxOn}} the service fees of an ordinary round, paid to {{CuratorTax}} on top of them. Not the challenge tax, which a challenger pays to the pool. |
| New tokens | What {{CuratorTax}} creates for a round's service fees. The committee shares them with the lost stake of its round. |
| Faucet claim | One grant of tokens from {{Faucet}} to the receiver an eligible Ethereum account names. Not a claim authors publish. |
| Moment | An Ethereum account at one past block, with its proof, as {{Moment}}. |
| Batch | Tokens {{PoolKeeper}} puts up for sale on Uniswap at once. |
| Receiving address | Where permissionless collection pays an account. Fees and appeals each keep their own. |
| Pool token balance | Lost stake that was not shared among curators, from {{poolTokenBalance}}. No rule spends them. The website says kept tokens. |
