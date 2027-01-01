// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AssessmentTarget} from "../interfaces/ICurationSubject.sol";

enum RoundKind {
    Ordinary,
    Appeal
}

/// @notice Blueprint Relevance Round State Model. `CommitOpen`, `RevealOpen` and `Scoring` follow from the
/// frozen timetable of a drafted round; `Scoring` includes the fixed proof-opening window.
enum RoundStatus {
    None,
    Scheduled,
    CommitOpen,
    RevealOpen,
    Scoring,
    Finalized,
    Cancelled
}

enum CancelReason {
    None,
    NoBackedSeat,
    DraftCapExhausted,
    RandomnessMissed,
    QuorumFailed,
    ItemExitedBeforeDraw
}

/// @notice Per-curator outcome of a completed round, before committee settlement at chain finality.
enum SeatOutcome {
    Unsettled,
    NonParticipant,
    ReturnedAfterFailedRound,
    AwaitingChainFinality,
    CommitteeSettled
}

/// @notice Exact aggregate of a round's valid reveals in seat units; seat size cancels out of every ratio.
/// The score is `weightedReportSum / (REPORT_GRID * validSeats)`: issuing the ruling replaces the sums of the reveals by
/// those centred on their median (`MedianVote.centred`).
struct RevealAggregate {
    uint64 validSeats;
    uint256 weightedReportSum;
    uint256 weightedSquareSum;
}

struct Timetable {
    uint64 createdAt;
    uint64 snapshotBlock;
    uint64 randomnessDeadline;
    uint64 draftedAt;
    uint64 commitDeadline;
    uint64 revealDeadline;
    uint64 proofCutoff;
    uint64 completedAt;
}

/// @notice A shuffle of the tickets `[0, totalTickets)` there were at `snapshotBlock`, fixed by `seed`.
struct TicketOrder {
    bytes32 seed;
    uint256 totalTickets;
    uint256 snapshotBlock;
}

struct RoundView {
    uint256 poolId;
    uint256 itemId;
    uint256 juryId;
    RoundKind kind;
    uint256 levelId;
    AssessmentTarget target;
    RoundStatus status;
    CancelReason cancelReason;
    Timetable timetable;
    uint64 plannedSeats;
    uint64 drawnSeats;
    uint256 seatSize;
    uint256 feePerSeatWei;
    RevealAggregate aggregate;
    /// Committee settlement progress out of two passes over the drafted curators.
    uint256 committeeCursor;
    bool committeeDone;
}

struct SeatView {
    uint64 seats;
    bytes32 commitment;
    bool revealed;
    uint16 reportThousandths;
    SeatOutcome outcome;
    address leakReporter;
    uint256 leakRegistrationSeq;
}
