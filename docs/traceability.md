# Requirements traceability

Each row of [the matrix](traceability.csv) indexes one obligation in the
[pinned manuscript revision](../README.md#specification) or build brief. Requirement text
identifies what to check at the cited line; it does not define the protocol. Repeated guarantees
across sources or sections are separate checks, not distinct features or tests.

- `BP-0970-a`: Truth Post blueprint (BP), line 970, first obligation. The foundational paper (FP)
  uses the same scheme. Suffixes distinguish obligations on one line and never change on sorting.
- `USER-0001-a`: build brief, stable group number and obligation suffix, not a line number.
- `level`: MUST and SHOULD include prohibitions. MAY identifies permitted behavior; RULE covers
  formulas, schemas, reference defaults and other rules without an uppercase keyword.
- `classification`: specified, conflicting, underspecified or open. This describes the source,
  not whether code works. Notes reference source lines (`BP:323`, `FP:541`), implementation
  [decisions](decisions.md) (`D-`), [accuracy choices](decisions/accuracy.md) (`AC-`),
  [appeal choices](decisions/appeals.md) (`AP-`), [relevance choices](decisions/relevance.md)
  (`RL-`), [release choices](decisions/releases.md) (`REL-`) and [open questions](open-questions.md) (`O-`). External adjudication, verifiable
  randomness and production independence
  are outside this local mock deployment; beneficiary funding is outside the news profile.
- `status`: planned means no implementation verified yet. Implemented means code inspected;
  tested additionally requires an independently run passing case sensitive to this obligation.
  Blocked means a decision prevents conformance; any test listed there covers only
  a provisional behavior. Not-applicable records a scope exclusion.
  A module name is a target until replaced with an implementation path. Test references give
  the file and case name; a mock-provider case checks only the local adapter boundary.
  The implementation is three repositories and this matrix lists only the modules and tests kept
  in this one. A cell entry `see indexer` or `see webapp` means that repository holds further
  evidence for the obligation: its evidence index lists the modules and tests under the same
  identifier.
  Cases on planned or implemented rows cover part of a rule, such as refunds but not jury fees.

Run `node docs/traceability.mjs` after edits to validate identifiers and refresh the table.

## Coverage

| Status | specified | conflicting | underspecified | open | Total |
| --- | --- | --- | --- | --- | --- |
| planned | 1 | 0 | 0 | 0 | 1 |
| implemented | 93 | 0 | 5 | 0 | 98 |
| tested | 1723 | 14 | 7 | 1 | 1745 |
| blocked | 8 | 0 | 7 | 7 | 22 |
| not-applicable | 74 | 3 | 0 | 0 | 77 |
| Total | 1899 | 17 | 19 | 8 | 1943 |
