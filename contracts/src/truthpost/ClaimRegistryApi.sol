// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ICurationSubject} from "../core/interfaces/ICurationSubject.sol";
import {IChallengeSubject, AdjudicationOutcome, AdjudicationSource} from "../core/challenge/IChallengeSubject.sol";
import {ChallengeQueue} from "../core/challenge/ChallengeManagerApi.sol";
import {ScheduleState} from "../core/relevance/IOrdinaryRoundScheduler.sol";
import {AdoptedScore} from "../core/appeals/IAppealChains.sol";

enum OperationalState {
    Draft,
    Live,
    PendingEdit,
    WithdrawPending,
    Challenged,
    Closed,
    Withdrawn
}

enum ConfidenceAccrualState {
    Accruing,
    Paused,
    Terminated
}

struct RevisionInput {
    string articleBodyCid;
    string claimManifestCid;
    string[] initialEvidenceCids;
    string revisionHistoryCid;
    uint32 claimTemplateVersion;
    uint32 evidencePolicyVersion;
}

struct Revision {
    RevisionInput content;
    bytes32 targetId;
    uint256 publishedAt;
    uint256 publishedAtBlock;
}

/// @notice While a challenge interrupts a withdrawal, `withdrawalAvailableAt` is zero and `pausedWithdrawalSeconds`
/// holds the wait left, which resumes once every challenge has failed or been cancelled.
struct Claim {
    uint256 poolId;
    address author;
    uint32 currentRevision;
    uint256 authorBondWei;
    uint256 pendingBondAdjustmentWei;
    uint256 bondAdjustmentEffectiveAt;
    uint256 withdrawalAvailableAt;
    uint256 pausedWithdrawalSeconds;
    OperationalState operationalState;
    OperationalState preChallengeOperationalState;
    AdjudicationOutcome adjudicationOutcome;
    AdjudicationSource adjudicationSource;
    AdjudicationOutcome lastResolvedAdjudicationOutcome;
    uint256 lastResolvedChallengeId;
    uint32 lastResolvedRevision;
    uint256 confidenceIntegral;
    uint256 lastConfidenceAccrualBlock;
    uint256 createdAtBlock;
    uint256 updatedAtBlock;
}

interface IClaimRegistry is ICurationSubject, IChallengeSubject {
    error UnknownClaim();
    error UnknownRevision();
    error NotAuthor();
    error NotChallengeManager();
    error InvalidRevision();
    error WrongState();
    error InvalidAdjustment();
    /// @notice A new claim, or an adjusted bond, is below the pool's `minAuthorBondWei`.
    error BondTooSmall();
    error NotReady();
    error WithdrawalDue();

    event ClaimUpdated(uint256 indexed claimId, uint256 indexed poolId, address indexed author, Claim data);
    event RevisionPublished(uint256 indexed claimId, uint32 indexed revisionNumber, Revision data);

    function createClaim(uint256 poolId, RevisionInput calldata content) external payable returns (uint256 claimId);
    function initiateAmendment(uint256 claimId) external;
    function finalizeAmendment(uint256 claimId, RevisionInput calldata content) external;
    function initiateWithdrawal(uint256 claimId) external;
    function completeWithdrawal(uint256 claimId) external;
    function initiateBondAdjustment(uint256 claimId, uint256 newBondWei) external payable;
    function applyBondAdjustment(uint256 claimId) external;
    function claimCount() external view returns (uint256);
    function claim(uint256 claimId) external view returns (Claim memory data, ChallengeQueue memory challenges);
    function revision(uint256 claimId, uint32 revisionNumber) external view returns (Revision memory);
    function confidence(uint256 claimId) external view returns (uint256 integral, ConfidenceAccrualState state);
    function nextRelevanceRoundAt(uint256 claimId) external view returns (ScheduleState state, uint64 at);
    function relevanceScore(uint256 claimId) external view returns (AdoptedScore memory);
}
