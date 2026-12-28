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
  decisions (`D-`) and open questions (`O-`). External adjudication and production independence
  are outside this local mock deployment; beneficiary funding is outside the news profile.
- `status`: planned means no implementation verified yet. Implemented means code inspected;
  tested additionally requires an independently run passing case sensitive to this obligation.
  Blocked means a decision prevents conformance; not-applicable records a scope exclusion.
  A module name is a target until replaced with an implementation path.

Run `node docs/traceability.mjs` after edits to validate identifiers and refresh the table.

## Coverage

| Status | specified | conflicting | underspecified | open | Total |
| --- | --- | --- | --- | --- | --- |
| planned | 1853 | 0 | 7 | 0 | 1860 |
| implemented | 0 | 0 | 0 | 0 | 0 |
| tested | 0 | 0 | 0 | 0 | 0 |
| blocked | 0 | 7 | 12 | 13 | 32 |
| not-applicable | 41 | 0 | 0 | 0 | 41 |
| Total | 1894 | 7 | 19 | 13 | 1933 |
