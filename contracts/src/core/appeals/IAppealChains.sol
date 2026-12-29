// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IRandomnessBuyer} from "../interfaces/IRandomnessSource.sol";
import {AssessmentTarget} from "../interfaces/ICurationSubject.sol";

/// @notice A valid relevance ruling as issued by the relevance engine. Its score is the exact fraction
/// `weightedReportSum / (REPORT_GRID * validSeats)`; `levelId` is zero for an ordinary ruling.
struct IssuedRuling {
    uint256 poolId;
    uint256 itemId;
    AssessmentTarget target;
    uint256 roundId;
    uint256 juryId;
    uint256 levelId;
    uint256 weightedReportSum;
    uint64 validSeats;
    uint64 plannedSeats;
    uint256 weightedSquareSum;
}

struct AppealJuryRequest {
    uint256 poolId;
    uint256 itemId;
    AssessmentTarget target;
    uint256 levelId;
    uint256 plannedSeats;
}

enum ScoreOrigin {
    None,
    JuryRuling,
    Forfeiture
}

/// @notice `origin == None` means no adopted score; an absent score is never a zero.
/// A jury score is `numerator / denominator` with denominator `REPORT_GRID * validSeats` and
/// `sourceId` the issuing round; a forfeiture score has denominator `PROPOSAL_GRID` and `sourceId` its position.
struct AdoptedScore {
    ScoreOrigin origin;
    uint256 numerator;
    uint256 denominator;
    uint256 chainId;
    uint256 sourceId;
}

struct ChainRecord {
    uint256 poolId;
    uint256 itemId;
    AssessmentTarget target;
    uint256 originRoundId;
    uint256 latestLevelId;
    bool everContested;
}

/// @notice One admission window, opened by the issued ruling it references. `positionTargetWei` is
/// zero when the frozen terms exceed the representable range, so no proposal can be admitted.
struct LevelRecord {
    uint256 chainId;
    uint32 depth;
    uint16 admittedCount;
    uint16 fullyFundedCount;
    uint64 issuedAt;
    uint64 admissionClosesAt;
    uint64 fundingClosesAt;
    uint64 lastFullyFundedAt;
    uint64 cancelledAt;
    uint256 referencedRoundId;
    uint256 scoreNumerator;
    uint256 scoreDenominator;
    uint256 plannedSeats;
    uint256 feeCeilingWei;
    uint256 positionTargetWei;
    uint256 minFirstContributionWei;
    uint256 firstFullyFundedPositionId;
    uint64 juryCommittedAt;
    uint64 undrawnAt;
    uint256 juryId;
    uint256 poolReservedWei;
    uint256 potReservedWei;
    uint256 nextLevelId;
    uint256 contestFeeShareWei;
    bool settled;
    uint256 randomnessWei;
}

struct PositionRecord {
    uint256 levelId;
    uint8 proposalHundredths;
    uint32 contributionCount;
    uint64 fullyFundedAt;
    uint256 fundedWei;
    uint256 allocationWei;
}

/// @notice An accepted contribution occupying `[intervalStart, intervalStart + amountWei)` of its position.
struct ContributionRecord {
    uint256 positionId;
    address backer;
    bool collected;
    uint256 amountWei;
    uint256 intervalStart;
}

enum LevelStatus {
    Admitting,
    AwaitingFundingOutcomes,
    ContestedAwaitingJury,
    JuryActive,
    Adjudicated,
    FinalNoProposal,
    FinalUnfunded,
    FinalForfeiture,
    CancelledByExit,
    CancelledUndrawn
}

enum EntitlementKind {
    Locked,
    Refund,
    Payout
}

enum ExitEffect {
    NoChain,
    AlreadyFinal,
    ProtectedByContest,
    CancelledInitialProcess
}

/// @notice The relevance engine's appeal-jury primitive.
interface IAppealJuryProvider {
    /// @notice Atomically reserves `min(unencumbered pool budget, J_max)` and opens the jury.
    function openAppealJury(AppealJuryRequest calldata request)
        external
        returns (uint256 juryId, uint256 poolReservedWei);
}

/// @notice Receives the contest's share `D` of an issued appeal jury's fee.
interface IContestFeeSink {
    function receiveContestFeeShare(uint256 roundId) external payable;
}

interface IAppealChainsEvents {
    event ChainOpened(
        uint256 indexed chainId,
        uint256 indexed poolId,
        uint256 indexed itemId,
        uint32 revision,
        bytes32 targetId,
        uint256 originRoundId
    );
    event LevelOpened(
        uint256 indexed levelId,
        uint256 indexed chainId,
        uint32 depth,
        uint256 referencedRoundId,
        uint256 scoreNumerator,
        uint256 scoreDenominator,
        uint64 issuedAt,
        uint64 admissionClosesAt,
        uint64 fundingClosesAt,
        uint256 plannedSeats,
        uint256 feeCeilingWei,
        uint256 positionTargetWei
    );
    event PositionAdmitted(
        uint256 indexed positionId, uint256 indexed levelId, uint8 proposalHundredths, uint64 admittedAt
    );
    event ContributionAccepted(
        uint256 indexed contributionId,
        uint256 indexed positionId,
        address indexed backer,
        uint256 acceptedWei,
        uint256 intervalStart,
        uint256 intervalEnd,
        uint256 returnedExcessWei
    );
    event PositionFullyFunded(uint256 indexed positionId, uint256 indexed levelId, uint64 fundedAt);
    event ChainContested(uint256 indexed chainId, uint256 indexed levelId);
    event AppealJuryCommitted(
        uint256 indexed levelId,
        uint256 indexed juryId,
        uint256 includedPositions,
        uint256 grossPotWei,
        uint256 poolReservedWei,
        uint256 potReservedWei
    );
    event AppealRulingRecorded(
        uint256 indexed levelId, uint256 indexed nextLevelId, uint256 roundId, uint256 contestFeeShareWei
    );
    event RandomnessBought(uint256 indexed levelId, uint256 amountWei);
    event LevelOutcomeRecorded(uint256 indexed levelId, LevelStatus status, uint64 effectiveAt);
    event TerminalExitApplied(
        uint256 indexed poolId, uint256 indexed itemId, uint256 indexed chainId, ExitEffect effect
    );
    event LevelSettled(
        uint256 indexed levelId,
        uint256 terminalNumerator,
        uint256 terminalDenominator,
        uint256 netPotWei,
        uint256 roundingRemainderWei
    );
    event PositionAllocated(uint256 indexed positionId, uint256 allocationWei);
    event EntitlementCollected(
        uint256 indexed contributionId,
        address indexed backer,
        address receiver,
        EntitlementKind kind,
        uint256 amountWei
    );
    event CollectionFailed(uint256 indexed contributionId, address receiver, uint256 amountWei);
    event ReceivingAddressSet(address indexed recipient, address receiver);
}

interface IAppealChainsErrors {
    error OnlyRelevanceEngine();
    error OnlyOrdinaryRoundScheduler();
    error UnknownLevel(uint256 levelId);
    error UnknownChain(uint256 chainId);
    error UnknownContribution(uint256 contributionId);
    error ProposalOffGrid(uint256 proposalHundredths);
    error AdmissionClosed(uint256 levelId);
    error FundingClosed(uint256 levelId);
    error FirstContributionTooSmall(uint256 levelId, uint256 minimumWei);
    error AppealTermsUnrepresentable(uint256 levelId);
    error LevelNotReadyForJury(uint256 levelId, LevelStatus status);
    error LevelNotAwaitingRuling(uint256 levelId);
    error RulingTargetMismatch(uint256 levelId);
    error OrdinaryRulingDuringHold(uint256 poolId, uint256 itemId);
    error PoolReservationExceedsCeiling(uint256 poolReservedWei, uint256 feeCeilingWei);
    error ContestFeeShareExceedsReserve(uint256 contestFeeShareWei, uint256 potReservedWei);
    error RandomnessUnaffordable(uint256 levelId);
    error LevelNotSettleable(uint256 levelId);
    error NothingToCollect(uint256 contributionId);
    error TransferFailed(address receiver, uint256 amountWei);
    error Reentrancy();
}

/// @notice Relevance appeal chains: admission windows, score positions, funding, outcomes, shared
/// juries, chain finality, backer settlement and the ordinary-round hold. Every outcome is a function
/// of recorded state and time; no transaction needs to record a closure for it to take effect.
interface IAppealChains is IAppealChainsEvents, IAppealChainsErrors, IRandomnessBuyer {
    function onRulingIssued(IssuedRuling calldata ruling, uint256 contestFeeShareWei) external;

    /// @notice The relevance engine reports that the level's jury exhausted its draws or cannot pay for another. The level ends without a
    /// ruling, so the score it appealed stands. Contesting positions share equally, rounded
    /// down, what the level has left after paying for randomness; other contributions are refundable in full.
    function onJuryUndrawn(uint256 levelId) external;

    function onItemExited(uint256 poolId, uint256 itemId) external;

    /// @notice Whether a contested level can pay `amountWei` more for randomness and still cover its jury.
    function affordsRandomness(uint256 levelId, uint256 amountWei) external view returns (bool);

    /// @notice Admits the position for `proposalHundredths` if absent, open and paid at least the level's
    /// `minFirstContributionWei`, then accepts
    /// `min(msg.value, C - F)`, returning the excess to the caller in the same call. A zero
    /// acceptance records no contribution and returns `contributionId == 0`.
    function fund(uint256 levelId, uint8 proposalHundredths)
        external
        payable
        returns (uint256 positionId, uint256 contributionId, uint256 acceptedWei);

    function commitAppealJury(uint256 levelId) external returns (uint256 juryId);

    function settleLevel(uint256 levelId) external;

    function recordOutcome(uint256 levelId) external;

    function collect(uint256 contributionId) external;

    function collectMany(uint256[] calldata contributionIds) external;

    function setReceivingAddress(address receiver) external;

    function receivingAddress(address recipient) external view returns (address);

    function chain(uint256 chainId) external view returns (ChainRecord memory);

    function level(uint256 levelId) external view returns (LevelRecord memory);

    function position(uint256 positionId) external view returns (PositionRecord memory);

    function contribution(uint256 contributionId) external view returns (ContributionRecord memory);

    function levelPositions(uint256 levelId) external view returns (uint256[] memory positionIds);

    function positionOf(uint256 levelId, uint8 proposalHundredths) external view returns (uint256 positionId);

    function levelReferencing(uint256 roundId) external view returns (uint256 levelId);

    function latestChainOf(uint256 poolId, uint256 itemId) external view returns (uint256 chainId);

    function levelStatus(uint256 levelId) external view returns (LevelStatus status, uint64 effectiveAt);

    function chainFinality(uint256 chainId)
        external
        view
        returns (bool isFinal, uint64 finalAt, uint256 terminalNumerator, uint256 terminalDenominator);

    /// @notice `held` is true at time `t` only while the item's latest chain is not final, so a
    /// deadline-only ending shows here with no transaction. Once it is final, `eligibleAt` is the
    /// clearing instant plus one cadence. While held, it is the latest admission closure plus one
    /// cadence, which can already be past. That is a lower bound for every ending except a terminal
    /// exit, after which the item has no ordinary rounds.
    function ordinaryRoundHold(uint256 poolId, uint256 itemId) external view returns (bool held, uint64 eligibleAt);

    function committeeReference(uint256 roundId) external view returns (bool chainFinal, uint256 referenceRoundId);

    function adoptedScore(uint256 poolId, uint256 itemId, uint32 revision) external view returns (AdoptedScore memory);

    function entitlement(uint256 contributionId)
        external
        view
        returns (EntitlementKind kind, uint256 amountWei, bool collected);
}
