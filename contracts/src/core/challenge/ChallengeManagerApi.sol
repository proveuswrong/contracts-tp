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

struct EvidenceRef {
    string uriOrCid;
    bytes32 contentHash;
}

struct EvidenceItem {
    uint256 claimId;
    uint256 challengeId;
    address submittedBy;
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
    event QueueRefunded(uint256 indexed claimId);
    event DisputeUpdated(uint256 indexed disputeId, uint256 indexed challengeId, AccuracyDispute data);
    event EvidenceAdded(uint256 indexed itemId, uint256 indexed challengeId, EvidenceItem data);

    function cancellationWindowSeconds() external pure returns (uint256);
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
    function cancelChallenge(uint256 challengeId) external;
    function activateChallenge(uint256 challengeId) external;
    function collectRefund(uint256 challengeId) external;
    function refundAvailable(uint256 challengeId) external view returns (bool);
    function syncDispute(uint256 challengeId) external;
    function resolveTimeout(uint256 challengeId) external;
    function challengeCount() external view returns (uint256);
    function evidenceCount() external view returns (uint256);
    function challenge(uint256 challengeId) external view returns (Challenge memory);
    function dispute(uint256 disputeId) external view returns (AccuracyDispute memory);
    function evidenceItem(uint256 itemId) external view returns (EvidenceItem memory);
    function queue(uint256 claimId) external view returns (ChallengeQueue memory);
}
