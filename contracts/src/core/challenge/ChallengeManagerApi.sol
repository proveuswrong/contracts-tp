// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IArbitrable, DisputePhase} from "./IArbitrator.sol";
import {AdjudicationOutcome, AdjudicationSource} from "./IChallengeSubject.sol";

enum ReasonType {
    Debunking,
    NonFalsifiable,
    ScopeViolation,
    TemplateViolation
}

enum ChallengeStatus {
    Queued,
    Active,
    Cancelled,
    Refunded,
    Finalized
}

struct ChallengeQuote {
    uint256 bondAtChallengeOpenWei;
    uint256 counterStakeWei;
    uint256 challengeTaxWei;
    uint256 arbitrationFeeWei;
}

function filingCost(ChallengeQuote memory q) pure returns (uint256) {
    return q.counterStakeWei + q.challengeTaxWei + q.arbitrationFeeWei;
}

uint256 constant CANCELLATION_WINDOW = 24 hours;
/// @dev How long a queue head may wait for its dispute after its cancellation window.
uint256 constant ACTIVATION_PERIOD = 30 days;

/// @dev Stands for every submitter when listing evidence.
address constant ANYONE = address(0);

struct EvidenceRef {
    string uriOrCid;
    bytes32 contentHash;
}

/// @notice `challengeId` is zero for evidence the author added while the claim was unchallenged. Such an item belongs
/// to every later challenge of the same claim and `revision`: those whose `counterEvidenceId` is above the item's ID.
struct EvidenceItem {
    uint256 claimId;
    uint256 challengeId;
    address submittedBy;
    uint32 revision;
    uint256 submittedAt;
    EvidenceRef evidence;
}

struct Challenge {
    uint256 claimId;
    uint256 poolId;
    address challenger;
    ReasonType reasonType;
    string challengedProposition;
    uint32 challengedRevision;
    string challengedManifestCid;
    ChallengeQuote quote;
    uint256 counterEvidenceId;
    uint256 queuePosition;
    ChallengeStatus status;
    uint256 queuedAt;
    uint256 activatedAt;
    uint256 cancellationWindowEndsAt;
    uint256 linkedDisputeId;
    AdjudicationOutcome outcome;
    AdjudicationSource source;
}

struct AccuracyDispute {
    uint256 claimId;
    uint256 challengeId;
    bytes32 ddrProviderId;
    address arbitrator;
    uint256 externalDisputeId;
    uint256 metaEvidenceId;
    DisputePhase phase;
    uint256 currentRound;
    uint256 appealDeadline;
    AdjudicationOutcome finalRuling;
    uint256 finalizedAt;
}

struct FeeTopUp {
    address payer;
    uint256 amountWei;
}

struct ChallengeQueue {
    uint256 activeChallengeId;
    uint256 queuedChallengeCount;
    uint256 firstQueuedChallengeId;
}

interface IAccuracyCredits {
    error NothingToWithdraw();
    error TransferFailed();
    error ReentrantCall();

    event AccuracyCredit(address indexed recipient, uint256 amountWei);
    event AccuracyWithdrawal(address indexed recipient, address indexed receiver, uint256 amountWei);

    function creditOf(address account) external view returns (uint256);
    function withdrawCredit(address payable receiver) external;
}

interface IChallengeManager is IArbitrable, IAccuracyCredits {
    error InvalidChallenge();
    error InvalidPayment();
    error InvalidEvidence();
    error EvidenceClosed();
    error WrongStatus();
    error WrongWindow();
    error NotParty();
    error NoDispute();
    error InvalidRuling();
    error ArbitrationFeeShortfall();

    event ChallengeUpdated(uint256 indexed challengeId, uint256 indexed claimId, Challenge data);
    event QueueUpdated(uint256 indexed claimId, ChallengeQueue queue);
    event ArbitrationFeeToppedUp(uint256 indexed challengeId, address indexed payer, uint256 amountWei);
    /// @notice Every queued challenge of the claim with an id up to `throughId` is refundable.
    event QueueRefunded(uint256 indexed claimId, uint256 throughId);
    event DisputeUpdated(uint256 indexed disputeId, uint256 indexed challengeId, AccuracyDispute data);
    event EvidenceAdded(uint256 indexed itemId, uint256 indexed challengeId, EvidenceItem data);

    function cancellationWindowSeconds() external pure returns (uint256);
    function activationPeriodSeconds() external pure returns (uint256);
    function quoteChallenge(uint256 claimId) external view returns (ChallengeQuote memory);
    function fileChallenge(
        uint256 claimId,
        ReasonType reasonType,
        string calldata challengedProposition,
        EvidenceRef calldata counterEvidence
    ) external payable returns (uint256 challengeId);
    function creditBondReturn(address author) external payable;
    function submitPreChallengeEvidence(uint256 claimId, EvidenceRef calldata evidence)
        external
        returns (uint256 itemId);
    function submitEvidence(uint256 challengeId, EvidenceRef calldata evidence) external returns (uint256 itemId);
    /// @notice Cancels the queue head while no challenge is active. Its challenger may during the window; anyone may
    /// once the window has ended with the arbitration fee short. Escrow returns to the challenger, a top-up to its payer.
    function cancelChallenge(uint256 challengeId) external;
    /// @notice Ends the claim's whole queue with full refunds once the activation period has passed since its head's
    /// cancellation window and no dispute is open, as happens when the court refuses it. Callable by anyone; never asks
    /// the court.
    function cancelQueue(uint256 claimId) external;
    /// @notice Anyone may cover the queue head's fee shortfall, paying at least `requiredTopUpWei`.
    /// The payment replaces an earlier top-up, which returns to its payer, as does any part the court does not charge.
    function topUpArbitrationFee(uint256 challengeId) external payable;
    /// @notice Smallest top-up that covers a queued challenge's fee at the court's current price; zero when none is
    /// missing or the challenge is not queued. Payable only once the challenge heads the queue.
    function requiredTopUpWei(uint256 challengeId) external view returns (uint256);
    function feeTopUp(uint256 challengeId) external view returns (FeeTopUp memory);
    function activateChallenge(uint256 challengeId) external;
    /// @notice Refunds a challenge whose queue ended. Like `refundAvailable`, reverts `InvalidChallenge` if never filed.
    function collectRefund(uint256 challengeId) external;
    function refundAvailable(uint256 challengeId) external view returns (bool);
    function syncDispute(uint256 challengeId) external;
    function resolveTimeout(uint256 challengeId) external;
    function challengeCount() external view returns (uint256);
    function evidenceCount() external view returns (uint256);
    function challenge(uint256 challengeId) external view returns (Challenge memory);
    function dispute(uint256 disputeId) external view returns (AccuracyDispute memory);
    function evidenceItem(uint256 itemId) external view returns (EvidenceItem memory);
    /// @notice The newest `limit` items submitted to a challenge, newest first, by one submitter or by `ANYONE`.
    function latestEvidence(uint256 challengeId, address submitter, uint256 limit)
        external
        view
        returns (uint256[] memory itemIds);
    /// @notice The newest `limit` items the author added to a revision while it was unchallenged, newest first.
    function latestPreChallengeEvidence(uint256 claimId, uint32 revision, uint256 limit)
        external
        view
        returns (uint256[] memory itemIds);
    /// @notice The challenge `court` decides in one of its disputes, or zero if it decides none.
    function challengeOf(address court, uint256 externalDisputeId) external view returns (uint256 challengeId);
    function queue(uint256 claimId) external view returns (ChallengeQueue memory);
}
