// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AssessmentTarget} from "../interfaces/ICurationSubject.sol";
import {CancelReason, RoundKind, RoundView, SeatOutcome, SeatView} from "./RelevanceTypes.sol";

/// @notice One relevance-round engine for ordinary rounds and appeal juries: draft, commit, reveal, leak
/// reports, proof-opening window, quorum, issuance and settlement. A jury is one ordinary attempt, or one
/// appeal level whose failed attempts retry under the same jury id and fee reservations.
interface IRelevanceEngine {
    event JuryOpened(
        uint256 indexed juryId,
        uint256 indexed poolId,
        uint256 indexed itemId,
        RoundKind kind,
        uint256 levelId,
        uint64 plannedSeats,
        uint256 poolReservedWei
    );
    event RoundOpened(
        uint256 indexed roundId,
        uint256 indexed juryId,
        uint256 indexed poolId,
        uint256 itemId,
        AssessmentTarget target,
        uint64 snapshotBlock,
        uint64 randomnessDeadline
    );
    event RandomnessRequested(
        uint256 indexed roundId, address indexed source, uint256 indexed requestId, uint256 priceWei
    );
    /// @notice The draw, or the return of a failed draw's locks, needs another call to `draft`.
    event DrawContinues(uint256 indexed roundId, uint256 ticketsVisited, uint64 drawnSeats);
    event RoundDrafted(
        uint256 indexed roundId,
        bytes32 seed,
        uint64 drawnSeats,
        uint256 ticketsVisited,
        uint64 commitDeadline,
        uint64 revealDeadline,
        uint64 proofCutoff
    );
    /// @notice One more seat drawn; `seats` and `lockedWeight` are the curator's running totals in the round.
    event SeatsDrawn(uint256 indexed roundId, address indexed curator, uint64 seats, uint256 lockedWeight);
    event RoundCancelled(uint256 indexed roundId, uint256 indexed juryId, CancelReason reason);
    event Committed(uint256 indexed roundId, address indexed curator, bytes32 commitment);
    event Revealed(uint256 indexed roundId, address indexed curator, uint16 reportThousandths, uint64 seats);
    event LeakRegistered(
        uint256 indexed roundId,
        address indexed accused,
        uint256 indexed registrationSeq,
        address registrant,
        bytes32 seal
    );
    event LeakProofAccepted(
        uint256 indexed roundId, address indexed accused, uint256 indexed registrationSeq, address reporter
    );
    event RulingIssued(
        uint256 indexed roundId,
        uint256 indexed juryId,
        uint64 validSeats,
        uint64 drawnSeats,
        uint256 weightedReportSum,
        uint256 weightedSquareSum,
        uint256 feeWei,
        uint256 poolFeeWei,
        uint256 contestFeeWei
    );
    event SeatSettled(
        uint256 indexed roundId,
        address indexed curator,
        SeatOutcome outcome,
        uint256 leakConfiscated,
        address feeRecipient,
        uint256 feeWei
    );
    event NonParticipation(
        uint256 indexed poolId, address indexed curator, uint256 indexed roundId, uint64 revealDeadline
    );
    event CommitteeGraded(
        uint256 indexed roundId, address indexed curator, uint256 referenceRoundId, uint256 assessed, bool coherent
    );
    event CommitteeSettled(
        uint256 indexed roundId,
        uint256 referenceRoundId,
        uint256 slashedTotal,
        uint256 coherentWeight,
        uint256 rewardedTotal,
        uint256 remainder
    );

    function openOrdinaryRound(uint256 poolId, uint256 itemId, AssessmentTarget calldata target)
        external
        returns (uint256 roundId);
    function cancelScheduledOrdinaryRound(uint256 roundId) external returns (bool cancelled);
    function retryJury(uint256 juryId) external returns (uint256 roundId);

    function draft(uint256 roundId) external;
    function commit(uint256 roundId, bytes32 commitment) external;
    function reveal(uint256 roundId, uint16 reportThousandths, bytes32 salt) external;
    function registerSealedLeak(uint256 roundId, address accused, bytes32 seal) external returns (uint256 seq);
    function openSealedLeak(
        uint256 roundId,
        address accused,
        address reporter,
        uint16 reportThousandths,
        bytes32 salt,
        bytes32 sealNonce
    ) external;
    function complete(uint256 roundId) external;
    function settleSeats(uint256 roundId, address[] calldata curators) external;
    function settleCommittee(uint256 roundId, uint256 maxCurators) external returns (bool done);

    /// @notice The random value the round's draw waits for. A round keeps the source it was opened with.
    function randomnessOf(uint256 roundId) external view returns (bool available, bytes32 value);
    function round(uint256 roundId) external view returns (RoundView memory);
    function seat(uint256 roundId, address curator) external view returns (SeatView memory);
    function draftedCurators(uint256 roundId) external view returns (address[] memory);
    function currentAttempt(uint256 juryId) external view returns (uint256 roundId);
    /// @notice When a failed appeal attempt may be retried; zero while none awaits a retry.
    function retryAvailableAt(uint256 juryId) external view returns (uint64);
    function commitmentHash(uint256 roundId, address curator, uint16 reportThousandths, bytes32 salt)
        external
        view
        returns (bytes32);
    function leakSealHash(
        uint256 roundId,
        address accused,
        address reporter,
        uint16 reportThousandths,
        bytes32 salt,
        bytes32 sealNonce
    ) external view returns (bytes32);
}
