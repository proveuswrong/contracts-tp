# Decision log

Implementation decisions taken where the pinned specification leaves a choice. Each entry names
the rule it serves. An entry never fills in a missing economic rule: those are listed in
`open-questions.md` and the affected path stays blocked or behind a development-only adapter.

Sources: `BP` is the Truth Post blueprint, `FP` the foundational paper, `CP` the public-goods
companion manuscript, `SQ` its source record and open questions.

| Id | Decision | Serves | Reason |
|---|---|---|---|
| D-001 | Foundry for contracts, a pnpm workspace of TypeScript packages run directly by Node, React with Vite for the interface, Playwright for browser tests | Engineering requirements | Each is the smallest maintained tool for its job; Node runs TypeScript without a build step, so the indexer, gateways and scripts need no bundler |
| D-002 | Contracts are split into an application-neutral `core`, the `truthpost` news profile and development-only `dev` adapters | BP On-Chain Module Layout; reuse across applications | The public-goods application can reuse `core` with its own registry and policies instead of a divergent copy |
| D-003 | A relevance score is stored as an exact fraction over `REPORT_GRID * validSeats`, never as a rounded decimal | FP Relevance layer step 6: "the weighted mean retains its calculated precision" | Seat size cancels out, and the median (RL-19) is a report or the midpoint of two under an even seat count, so the fraction is exact and every later distance comparison can be exact |
| D-004 | Curator reports are integer thousandths and appeal proposals integer hundredths on chain | FP Relevance layer step 5; FP Public appeal funding | Off-grid values cannot be represented, so they cannot be silently rounded |
| D-005 | `coherenceK`, `epsilonSigma` and the appeal contribution multiplier are 18-decimal fixed-point pool parameters | BP Pool object | The specification gives them as decimals without a representation |
| D-006 | `roundRewardFloorWei` is not stored; it is derived as `roundTargetSize * ethFeePerSeatWei` | BP Flow F step 3 | The blueprint defines it as derived, and storing it would duplicate the two parameters it comes from |
| D-007 | The utility token is `TruthToken`, fixed at deployment (`decisions/token.md`); development uses a version of it that anyone can mint | BP System Overview | The specification names a dedicated utility token and leaves its issuance open |
| D-008 | Drafting randomness comes through `IRandomnessSource`; development uses block hashes, labelled as not verifiable | BP Flow F step 7 | The specification requires a verifiable source and selects none |
| D-009 | No dependency on OpenZeppelin or other contract libraries besides forge-std for tests | Supply-chain posture | The needed pieces (token transfer checks, reentrancy guard, checkpoints) are small enough to own |
| D-010 | The implementation is three repositories: contracts with the protocol documents, the indexer with the shared client and content libraries, and the webapp with the local stack, the end-to-end tests and a copy of the two libraries | Project owner's instruction | It matches the layout of the earlier contracts, subgraph and webapp repositories. The owner chose a copy over a fourth shared repository; the copy records its origin commit and digest so drift is detected |
| D-011 | The implementation is licensed under MIT in all three repositories | Project owner's instruction | It matches the licence of the earlier contracts, subgraph and webapp repositories. Workshop code is never copied here, because its licence (`reconciliation.md`, Reuse of existing code) does not permit relicensing under MIT |
