// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {
    IChallengeManager,
    ChallengeQueue,
    ChallengeQuote,
    Challenge,
    ChallengeStatus,
    ReasonType,
    EvidenceRef,
    EvidenceItem,
    AccuracyDispute,
    filingCost,
    FeeTopUp,
    CANCELLATION_WINDOW,
    ACTIVATION_PERIOD,
    ANYONE
} from "./ChallengeManagerApi.sol";
import {IArbitrator, IDisputeAdapter, DisputePhase} from "./IArbitrator.sol";
import {ChallengeParams, BPS} from "../PoolTypes.sol";
import {PullPayment} from "../PullPayment.sol";
import {
    IChallengeSubject,
    ChallengeTarget,
    AdjudicationOutcome,
    AdjudicationSource,
    BINARY_RULINGS
} from "./IChallengeSubject.sol";
import {Controlled, IProtocolControls} from "../interfaces/IProtocolControls.sol";
import {IPoolParams} from "../interfaces/IPoolParams.sol";
import {IPoolBudgetCredit} from "../interfaces/IPoolBudgetCredit.sol";

contract ChallengeManager is IChallengeManager, Controlled {
    IPoolParams private immutable pools;
    IChallengeSubject private immutable subject;
    IPoolBudgetCredit private immutable budget;
    mapping(address => uint256) public creditOf;
    mapping(uint256 => ChallengeQueue) private queues;
    uint256 private constant STAKE_DIVISOR = 4;
    bytes1 private constant ASCII_SPACE = 0x20;
    uint256 public challengeCount;
    uint256 public evidenceCount;
    mapping(uint256 => Challenge) private challenges;
    mapping(uint256 => EvidenceItem) private items;
    mapping(uint256 => AccuracyDispute) private disputes;
    mapping(address court => mapping(uint256 externalDisputeId => uint256 challengeId)) public challengeOf;
    mapping(uint256 => bool) private metaEmitted;
    mapping(uint256 => uint256[]) private queueHistory;
    mapping(uint256 claimId => uint256 challengeId) private refundedThrough;
    mapping(uint256 => FeeTopUp) private topUps;
    mapping(uint256 challengeId => mapping(address submitter => uint256[])) private evidenceFrom;
    mapping(uint256 claimId => mapping(uint32 revision => uint256[])) private preChallengeEvidence;
    bool private transient entered;

    constructor(address poolRegistry, address claimRegistry, address poolBudget, IProtocolControls controls_)
        Controlled(controls_)
    {
        pools = IPoolParams(poolRegistry);
        subject = IChallengeSubject(claimRegistry);
        budget = IPoolBudgetCredit(poolBudget);
    }

    modifier protected() {
        if (entered) revert ReentrantCall();
        entered = true;
        _;
        entered = false;
    }

    function _credit(address recipient, uint256 amount) private {
        if (amount == 0) return;
        creditOf[recipient] += amount;
        emit AccuracyCredit(recipient, amount);
    }

    function creditBondReturn(address author) external payable {
        if (msg.sender != address(subject)) revert NotParty();
        _credit(author, msg.value);
    }

    function withdrawCredit(address payable receiver) external protected {
        uint256 amount = creditOf[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        if (receiver == address(0)) revert TransferFailed();
        creditOf[msg.sender] = 0;
        emit AccuracyWithdrawal(msg.sender, receiver, amount);
        if (!PullPayment.tryPay(receiver, amount, false)) revert TransferFailed();
    }

    function queue(uint256 claimId) external view returns (ChallengeQueue memory) {
        return queues[claimId];
    }

    receive() external payable {
        if (msg.sender != address(subject)) revert NotParty();
    }

    function cancellationWindowSeconds() external pure returns (uint256) {
        return CANCELLATION_WINDOW;
    }

    function quoteChallenge(uint256 claimId) external view returns (ChallengeQuote memory) {
        return _quote(subject.challengeTarget(claimId));
    }

    function _quote(ChallengeTarget memory target) private view returns (ChallengeQuote memory q) {
        ChallengeParams memory params = pools.challengeParams(target.poolId);
        q.bondAtChallengeOpenWei = target.bondWei;
        uint256 proportional = target.bondWei / STAKE_DIVISOR;
        q.counterStakeWei = proportional > params.minChallengeStakeWei ? proportional : params.minChallengeStakeWei;
        q.challengeTaxWei = target.bondWei * params.challengeTaxBps / BPS;
        q.arbitrationFeeWei = _arbitrationFee(params);
    }

    function _arbitrationFee(ChallengeParams memory params) private view returns (uint256) {
        return IDisputeAdapter(params.arbitrator).arbitrationCost(params.arbitratorExtraData);
    }

    function _hasText(string calldata proposition) private pure returns (bool) {
        bytes calldata data = bytes(proposition);
        for (uint256 i; i < data.length; ++i) {
            if (data[i] > ASCII_SPACE) return true;
        }
        return false;
    }

    function fileChallenge(
        uint256 claimId,
        ReasonType reasonType,
        string calldata challengedProposition,
        EvidenceRef calldata counterEvidence
    ) external payable protected returns (uint256 id) {
        if (!_hasText(challengedProposition)) revert InvalidChallenge();
        ChallengeTarget memory target = subject.challengeTarget(claimId);
        ChallengeQuote memory q = _quote(target);
        if (msg.value != filingCost(q)) revert InvalidPayment();
        id = ++challengeCount;
        Challenge storage c = challenges[id];
        c.claimId = claimId;
        c.poolId = target.poolId;
        c.challenger = msg.sender;
        c.reasonType = reasonType;
        c.challengedProposition = challengedProposition;
        c.challengedRevision = target.revision;
        c.challengedManifestCid = target.manifestCid;
        c.quote = q;
        c.counterEvidenceId = _addEvidence(claimId, target.revision, id, counterEvidence);
        ChallengeQueue storage line = queues[claimId];
        if (line.activeChallengeId != 0 || line.queuedChallengeCount != 0) {
            queueHistory[claimId].push(id);
            c.queuePosition = queueHistory[claimId].length;
            c.queuedAt = _time();
            if (++line.queuedChallengeCount == 1) line.firstQueuedChallengeId = id;
            emit ChallengeUpdated(id, claimId, challenge(id));
            emit QueueUpdated(claimId, line);
        } else {
            subject.onChallengeOpened(claimId);
            _activate(id, c, target);
        }
    }

    function _activate(uint256 id, Challenge storage c, ChallengeTarget memory target) private {
        ChallengeQueue storage line = queues[c.claimId];
        line.activeChallengeId = id;
        c.status = ChallengeStatus.Active;
        c.activatedAt = _time();
        c.linkedDisputeId = id;
        c.queuePosition = 0;
        emit ChallengeUpdated(id, c.claimId, c);
        emit QueueUpdated(c.claimId, line);
        _budget(c.poolId, IPoolBudgetCredit.Inflow.ChallengeTax, c.quote.challengeTaxWei);
        _createDispute(id, c, target.evidencePolicyCid);
    }

    function _budget(uint256 poolId, IPoolBudgetCredit.Inflow inflow, uint256 amount) private {
        if (amount != 0) budget.credit{value: amount}(poolId, inflow);
    }

    function _createDispute(uint256 id, Challenge storage c, string memory evidencePolicyCid) private {
        ChallengeParams memory params = pools.challengeParams(c.poolId);
        IDisputeAdapter court = IDisputeAdapter(params.arbitrator);
        uint256 fee = _arbitrationFee(params);
        (uint256 fromTopUp, bool funded) = _topUpNeed(id, fee);
        if (!funded) revert ArbitrationFeeShortfall();
        _credit(c.challenger, c.quote.arbitrationFeeWei + fromTopUp - fee);
        _releaseTopUp(id, fromTopUp);
        if (!metaEmitted[c.poolId]) {
            metaEmitted[c.poolId] = true;
            emit MetaEvidence(c.poolId, evidencePolicyCid);
        }
        uint256 externalId = court.createDispute{value: fee}(BINARY_RULINGS, params.arbitratorExtraData);
        if (challengeOf[params.arbitrator][externalId] != 0) revert InvalidChallenge();
        challengeOf[params.arbitrator][externalId] = id;
        AccuracyDispute storage d = disputes[id];
        d.claimId = c.claimId;
        d.challengeId = id;
        d.arbitrator = params.arbitrator;
        d.ddrProviderId = params.ddrProviderId;
        d.externalDisputeId = externalId;
        d.metaEvidenceId = c.poolId;
        emit Dispute(IArbitrator(params.arbitrator), externalId, d.metaEvidenceId, _evidenceGroupId(id));
        _sync(d);
    }

    function _evidenceGroupId(uint256 challengeId) private pure returns (uint256) {
        return challengeId;
    }

    function _addEvidence(uint256 claimId, uint32 revision, uint256 challengeId, EvidenceRef calldata ref)
        private
        returns (uint256 id)
    {
        if (ref.contentHash == 0 || bytes(ref.uriOrCid).length == 0) revert InvalidEvidence();
        id = ++evidenceCount;
        items[id] = EvidenceItem(claimId, challengeId, msg.sender, revision, _time(), ref);
        emit EvidenceAdded(id, challengeId, items[id]);
        if (challengeId == 0) {
            preChallengeEvidence[claimId][revision].push(id);
        } else {
            evidenceFrom[challengeId][msg.sender].push(id);
            evidenceFrom[challengeId][ANYONE].push(id);
            IArbitrator court = IArbitrator(pools.challengeParams(challenges[challengeId].poolId).arbitrator);
            emit Evidence(court, _evidenceGroupId(challengeId), msg.sender, ref.uriOrCid);
        }
    }

    function submitPreChallengeEvidence(uint256 claimId, EvidenceRef calldata evidence)
        external
        protected
        returns (uint256)
    {
        uint32 revision = subject.onAuthorEvidence(claimId, msg.sender);
        return _addEvidence(claimId, revision, 0, evidence);
    }

    function submitEvidence(uint256 id, EvidenceRef calldata evidence) external protected returns (uint256) {
        Challenge storage c = challenges[id];
        if (c.challenger != address(0) && c.status == ChallengeStatus.Queued && !refundAvailable(id)) {
            return _addEvidence(c.claimId, c.challengedRevision, id, evidence);
        }
        AccuracyDispute storage d = _activeDispute(id);
        _sync(d);
        if (d.phase != DisputePhase.Evidence) revert EvidenceClosed();
        return _addEvidence(d.claimId, c.challengedRevision, id, evidence);
    }

    function syncDispute(uint256 id) external protected {
        _sync(_activeDispute(id));
    }

    function _mirror(AccuracyDispute memory d) private view returns (AccuracyDispute memory) {
        IDisputeAdapter court = IDisputeAdapter(d.arbitrator);
        (d.phase, d.currentRound) = court.disputePhase(d.externalDisputeId);
        (, d.appealDeadline) = court.appealPeriod(d.externalDisputeId);
        return d;
    }

    function _sync(AccuracyDispute storage d) private {
        _storeDispute(_mirror(d));
    }

    function _storeDispute(AccuracyDispute memory d) private {
        disputes[d.challengeId] = d;
        emit DisputeUpdated(d.challengeId, d.challengeId, d);
    }

    function _activeDispute(uint256 id) private view returns (AccuracyDispute storage d) {
        d = disputes[id];
        if (d.challengeId == 0 || challenges[id].status != ChallengeStatus.Active) revert NoDispute();
    }

    function evidenceItem(uint256 id) external view returns (EvidenceItem memory) {
        if (id == 0 || id > evidenceCount) revert InvalidEvidence();
        return items[id];
    }

    function latestEvidence(uint256 challengeId, address submitter, uint256 limit)
        external
        view
        returns (uint256[] memory)
    {
        return _latest(evidenceFrom[challengeId][submitter], limit);
    }

    function latestPreChallengeEvidence(uint256 claimId, uint32 revision, uint256 limit)
        external
        view
        returns (uint256[] memory)
    {
        return _latest(preChallengeEvidence[claimId][revision], limit);
    }

    function _latest(uint256[] storage all, uint256 limit) private view returns (uint256[] memory newest) {
        newest = new uint256[](limit < all.length ? limit : all.length);
        for (uint256 i; i < newest.length; ++i) {
            newest[i] = all[all.length - 1 - i];
        }
    }

    function dispute(uint256 id) external view returns (AccuracyDispute memory) {
        if (disputes[id].challengeId == 0) revert NoDispute();
        if (challenges[id].status == ChallengeStatus.Active) return _mirror(disputes[id]);
        return disputes[id];
    }

    function _requireFiled(uint256 id) private view {
        if (id == 0 || id > challengeCount) revert InvalidChallenge();
    }

    function challenge(uint256 id) public view returns (Challenge memory c) {
        _requireFiled(id);
        c = challenges[id];
        if (refundAvailable(id)) {
            c.status = ChallengeStatus.Refunded;
            c.queuePosition = 0;
        } else if (c.status == ChallengeStatus.Queued) {
            c.queuePosition -= _headIndex(c.claimId);
        }
    }

    function rule(uint256 externalId, uint256 ruling) external protected {
        uint256 id = challengeOf[msg.sender][externalId];
        AccuracyDispute storage d = _activeDispute(id);
        if (ruling > BINARY_RULINGS) revert InvalidRuling();
        emit Ruling(IArbitrator(msg.sender), externalId, ruling);
        AccuracyDispute memory result = _mirror(d);
        result.phase = DisputePhase.Finalized;
        result.finalRuling = AdjudicationOutcome(ruling);
        result.finalizedAt = _time();
        _storeDispute(result);
        if (result.finalRuling == AdjudicationOutcome.Unchallenged) {
            _settle(id, AdjudicationOutcome.ChallengeFailed, AdjudicationSource.Refusal);
        } else {
            _settle(id, result.finalRuling, AdjudicationSource.DDR);
        }
    }

    function _settle(uint256 id, AdjudicationOutcome outcome, AdjudicationSource source) private {
        Challenge storage c = challenges[id];
        ChallengeQueue storage line = queues[c.claimId];
        line.activeChallengeId = 0;
        c.status = ChallengeStatus.Finalized;
        c.outcome = outcome;
        c.source = source;
        ChallengeTarget memory target = subject.challengeTarget(c.claimId);
        if (target.bondWei != c.quote.bondAtChallengeOpenWei) revert InvalidPayment();
        if (line.queuedChallengeCount != 0) {
            if (outcome == AdjudicationOutcome.Debunked) {
                _refundQueue(c.claimId);
            } else {
                _openWindow(line.firstQueuedChallengeId);
            }
        }
        subject.onChallengeResolved(c.claimId, id, outcome, source, line.queuedChallengeCount != 0);
        uint256 stake = c.quote.counterStakeWei;
        if (outcome == AdjudicationOutcome.Debunked) {
            _credit(c.challenger, stake + c.quote.bondAtChallengeOpenWei);
        } else if (source != AdjudicationSource.DDR) {
            _credit(c.challenger, stake);
        } else {
            uint256 authorShare = stake * pools.challengeParams(c.poolId).counterStakeAuthorSplitBps / BPS;
            _credit(target.author, authorShare);
            _budget(c.poolId, IPoolBudgetCredit.Inflow.FailedChallengeShare, stake - authorShare);
        }
        emit ChallengeUpdated(id, c.claimId, c);
        emit QueueUpdated(c.claimId, line);
    }

    function _refundQueue(uint256 claimId) private {
        delete queues[claimId];
        refundedThrough[claimId] = challengeCount;
        emit QueueRefunded(claimId, challengeCount);
    }

    function _openWindow(uint256 id) private {
        Challenge storage c = challenges[id];
        c.cancellationWindowEndsAt = _time() + CANCELLATION_WINDOW;
        emit ChallengeUpdated(id, c.claimId, challenge(id));
    }

    function _windowEnded(Challenge storage c) private view returns (bool) {
        return _time() >= c.cancellationWindowEndsAt;
    }

    function _headIndex(uint256 claimId) private view returns (uint256) {
        return queueHistory[claimId].length - queues[claimId].queuedChallengeCount;
    }

    function _requireHead(uint256 id) private view {
        ChallengeQueue storage line = queues[challenges[id].claimId];
        if (id == 0 || line.firstQueuedChallengeId != id || line.activeChallengeId != 0) revert WrongWindow();
    }

    function _pop(uint256 id) private returns (ChallengeQueue storage line) {
        Challenge storage c = challenges[id];
        line = queues[c.claimId];
        _requireHead(id);
        --line.queuedChallengeCount;
        c.queuePosition = 0;
        line.firstQueuedChallengeId =
            line.queuedChallengeCount == 0 ? 0 : queueHistory[c.claimId][_headIndex(c.claimId)];
    }

    function cancelChallenge(uint256 id) external protected {
        Challenge storage c = challenges[id];
        if (!_windowEnded(c)) {
            if (c.challenger != msg.sender) revert NotParty();
        } else if (requiredTopUpWei(id) == 0) {
            revert WrongWindow();
        }
        ChallengeQueue storage line = _pop(id);
        _releaseTopUp(id, 0);
        _refund(id, c, ChallengeStatus.Cancelled);
        if (line.queuedChallengeCount == 0) subject.onQueueEmptied(c.claimId);
        else _openWindow(line.firstQueuedChallengeId);
        emit QueueUpdated(c.claimId, line);
    }

    function activationPeriodSeconds() external pure returns (uint256) {
        return ACTIVATION_PERIOD;
    }

    function cancelQueue(uint256 claimId) external protected {
        uint256 head = queues[claimId].firstQueuedChallengeId;
        _requireHead(head);
        if (_time() < challenges[head].cancellationWindowEndsAt + ACTIVATION_PERIOD) revert WrongWindow();
        _releaseTopUp(head, 0);
        _refundQueue(claimId);
        subject.onQueueEmptied(claimId);
        emit QueueUpdated(claimId, queues[claimId]);
    }

    function topUpArbitrationFee(uint256 id) external payable protected {
        _requireHead(id);
        uint256 required = requiredTopUpWei(id);
        if (required == 0 || msg.value < required) revert InvalidPayment();
        _releaseTopUp(id, 0);
        topUps[id] = FeeTopUp(msg.sender, msg.value);
        emit ArbitrationFeeToppedUp(id, msg.sender, msg.value);
    }

    function requiredTopUpWei(uint256 id) public view returns (uint256) {
        Challenge memory c = challenge(id);
        if (c.status != ChallengeStatus.Queued) return 0;
        ChallengeParams memory params = pools.challengeParams(c.poolId);
        uint256 fee = _arbitrationFee(params);
        (uint256 beyondEscrow, bool funded) = _topUpNeed(id, fee);
        return funded ? 0 : beyondEscrow;
    }

    function feeTopUp(uint256 id) external view returns (FeeTopUp memory) {
        _requireFiled(id);
        return topUps[id];
    }

    function _topUpNeed(uint256 id, uint256 fee) private view returns (uint256 beyondEscrow, bool funded) {
        uint256 escrowed = challenges[id].quote.arbitrationFeeWei;
        beyondEscrow = fee > escrowed ? fee - escrowed : 0;
        funded = beyondEscrow <= topUps[id].amountWei;
    }

    function _releaseTopUp(uint256 id, uint256 spent) private {
        FeeTopUp memory topUp = topUps[id];
        delete topUps[id];
        _credit(topUp.payer, topUp.amountWei - spent);
    }

    function activateChallenge(uint256 id) external protected {
        Challenge storage c = challenges[id];
        if (!_windowEnded(c)) revert WrongWindow();
        _pop(id);
        _activate(id, c, subject.challengeTarget(c.claimId));
    }

    function refundAvailable(uint256 id) public view returns (bool) {
        _requireFiled(id);
        Challenge storage c = challenges[id];
        return c.status == ChallengeStatus.Queued && id <= refundedThrough[c.claimId];
    }

    function collectRefund(uint256 id) external protected {
        if (!refundAvailable(id)) revert WrongStatus();
        _refund(id, challenges[id], ChallengeStatus.Refunded);
    }

    function _refund(uint256 id, Challenge storage c, ChallengeStatus status) private {
        c.status = status;
        c.queuePosition = 0;
        _credit(c.challenger, filingCost(c.quote));
        emit ChallengeUpdated(id, c.claimId, c);
    }

    function resolveTimeout(uint256 id) external protected {
        _activeDispute(id);
        Challenge storage c = challenges[id];
        ChallengeTarget memory target = subject.challengeTarget(c.claimId);
        if (msg.sender != target.author && msg.sender != c.challenger) revert NotParty();
        if (_time() < c.activatedAt + pools.challengeParams(c.poolId).ddrTimeoutSeconds) revert WrongWindow();
        try this.dispute(id) returns (AccuracyDispute memory latest) {
            _storeDispute(latest);
        } catch {}
        _settle(id, AdjudicationOutcome.ChallengeFailed, AdjudicationSource.Timeout);
    }
}
