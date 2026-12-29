// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {
    IClaimRegistry,
    Claim,
    Revision,
    RevisionInput,
    OperationalState,
    ConfidenceAccrualState
} from "./ClaimRegistryApi.sol";
import {IPoolRegistry, PoolConfig} from "./PoolRegistryApi.sol";
import {Controlled, IProtocolControls} from "../core/interfaces/IProtocolControls.sol";
import {IReputationLedger} from "./ReputationLedgerApi.sol";
import {IChallengeManager, IAccuracyCredits, ChallengeQueue} from "../core/challenge/ChallengeManagerApi.sol";
import {ChallengeTarget, AdjudicationOutcome, AdjudicationSource} from "../core/challenge/IChallengeSubject.sol";
import {AssessmentTarget} from "../core/interfaces/ICurationSubject.sol";
import {IOrdinaryRoundScheduler, ScheduleState} from "../core/relevance/IOrdinaryRoundScheduler.sol";
import {AdoptedScore} from "../core/appeals/IAppealChains.sol";

contract ClaimRegistry is IClaimRegistry, Controlled {
    IPoolRegistry private immutable pools;
    IReputationLedger private immutable ledger;
    IChallengeManager private immutable manager;
    IOrdinaryRoundScheduler private immutable listener;

    uint256 public claimCount;
    mapping(uint256 => Claim) private claims;
    mapping(uint256 => mapping(uint32 => Revision)) private history;

    constructor(
        address poolRegistry,
        address reputationLedger,
        address challengeManager,
        address lifecycleListener,
        IProtocolControls controls_
    ) Controlled(controls_) {
        pools = IPoolRegistry(poolRegistry);
        ledger = IReputationLedger(reputationLedger);
        manager = IChallengeManager(challengeManager);
        listener = IOrdinaryRoundScheduler(lifecycleListener);
    }

    function _claim(uint256 id) private view returns (Claim storage c) {
        c = claims[id];
        if (c.author == address(0)) revert UnknownClaim();
    }

    function nextRelevanceRoundAt(uint256 id) external view returns (ScheduleState state, uint64 at) {
        return listener.nextRelevanceRoundAt(_claim(id).poolId, id);
    }

    function relevanceScore(uint256 id) external view returns (AdoptedScore memory) {
        Claim storage c = _claim(id);
        return listener.appeals().adoptedScore(c.poolId, id, c.currentRevision);
    }

    function _authorClaim(uint256 id, OperationalState required) private view returns (Claim storage c) {
        c = _claim(id);
        if (c.author != msg.sender) revert NotAuthor();
        if (c.operationalState != required) revert WrongState();
    }

    function claim(uint256 id) external view returns (Claim memory data, ChallengeQueue memory challenges) {
        return (_claim(id), manager.queue(id));
    }

    function revision(uint256 id, uint32 number) external view returns (Revision memory) {
        if (number == 0 || number > _claim(id).currentRevision) revert UnknownRevision();
        return history[id][number];
    }

    function assessmentTarget(uint256 poolId, uint256 id) external view returns (AssessmentTarget memory, bool) {
        Claim storage c = _claim(id);
        if (c.poolId != poolId) revert UnknownClaim();
        uint32 number = c.currentRevision;
        return (AssessmentTarget(number, history[id][number].targetId), c.operationalState == OperationalState.Live);
    }

    function _emitClaim(uint256 id, Claim storage c) private {
        c.updatedAtBlock = block.number;
        emit ClaimUpdated(id, c.poolId, c.author, c);
    }

    function _requireMinimumBond(PoolConfig memory pool, uint256 bondWei) private pure {
        if (bondWei < pool.minAuthorBondWei) revert BondTooSmall();
    }

    function createClaim(uint256 poolId, RevisionInput calldata content) external payable returns (uint256 id) {
        controls.requireBondWelcome(msg.value);
        _requireMinimumBond(pools.pool(poolId).config, msg.value);
        id = ++claimCount;
        Claim storage c = claims[id];
        c.author = msg.sender;
        c.createdAtBlock = block.number;
        c.poolId = poolId;
        c.authorBondWei = msg.value;
        _publish(id, c, content);
    }

    function _publish(uint256 id, Claim storage c, RevisionInput calldata content) private {
        PoolConfig memory p = pools.pool(c.poolId).config;
        if (
            bytes(content.articleBodyCid).length == 0 || bytes(content.claimManifestCid).length == 0
                || content.initialEvidenceCids.length == 0 || content.claimTemplateVersion != p.claimTemplate.version
                || content.evidencePolicyVersion != p.evidencePolicy.version
        ) revert InvalidRevision();
        for (uint256 i; i < content.initialEvidenceCids.length; ++i) {
            if (bytes(content.initialEvidenceCids[i]).length == 0) revert InvalidRevision();
        }
        uint32 number = ++c.currentRevision;
        Revision storage r = history[id][number];
        r.publishedAt = _time();
        r.publishedAtBlock = block.number;
        r.content = content;
        r.targetId = keccak256(abi.encode(c.poolId, id, number, content, p.relevancePolicy.version));
        c.adjudicationOutcome = AdjudicationOutcome.Unchallenged;
        c.adjudicationSource = AdjudicationSource.None;
        c.confidenceIntegral = 0;
        _resume(c);
        emit RevisionPublished(id, number, r);
        _emitClaim(id, c);
        listener.onRevisionAwaitingAssessment(c.poolId, id);
    }

    function initiateAmendment(uint256 id) external {
        Claim storage c = _authorClaim(id, OperationalState.Live);
        _leaveLive(c);
        c.operationalState = OperationalState.PendingEdit;
        _emitClaim(id, c);
    }

    function finalizeAmendment(uint256 id, RevisionInput calldata content) external {
        _publish(id, _authorClaim(id, OperationalState.PendingEdit), content);
    }

    function initiateWithdrawal(uint256 id) external {
        Claim storage c = _authorClaim(id, OperationalState.Live);
        _leaveLive(c);
        c.operationalState = OperationalState.WithdrawPending;
        c.withdrawalAvailableAt = _time() + pools.pool(c.poolId).config.withdrawalCooldownSeconds;
        _emitClaim(id, c);
    }

    function _withdrawalDue(Claim storage c) private view returns (bool) {
        return c.operationalState == OperationalState.WithdrawPending && _time() >= c.withdrawalAvailableAt;
    }

    function completeWithdrawal(uint256 id) external {
        Claim storage c = _claim(id);
        if (!_withdrawalDue(c)) revert NotReady();
        c.operationalState = OperationalState.Withdrawn;
        c.withdrawalAvailableAt = 0;
        uint256 returned = c.authorBondWei;
        c.authorBondWei = 0;
        _emitClaim(id, c);
        manager.creditBondReturn{value: returned}(c.author);
        listener.onItemExitedByClosureOrWithdrawal(c.poolId, id);
    }

    function confidence(uint256 id) external view returns (uint256 integral, ConfidenceAccrualState state) {
        Claim storage c = _claim(id);
        OperationalState op = c.operationalState;
        if (op == OperationalState.Live) return (_integral(c), ConfidenceAccrualState.Accruing);
        return (c.confidenceIntegral, _terminal(op) ? ConfidenceAccrualState.Terminated : ConfidenceAccrualState.Paused);
    }

    function _terminal(OperationalState op) private pure returns (bool) {
        return op == OperationalState.Withdrawn || op == OperationalState.Closed;
    }

    function _integral(Claim storage c) private view returns (uint256) {
        return c.confidenceIntegral + c.authorBondWei * (controls.countedBlocks() - c.lastConfidenceAccrualBlock);
    }

    function _snapshot(Claim storage c) private {
        c.confidenceIntegral = _integral(c);
        c.lastConfidenceAccrualBlock = controls.countedBlocks();
    }

    function _resume(Claim storage c) private {
        c.operationalState = OperationalState.Live;
        c.lastConfidenceAccrualBlock = controls.countedBlocks();
    }

    function initiateBondAdjustment(uint256 id, uint256 newBondWei) external payable {
        Claim storage c = _authorClaim(id, OperationalState.Live);
        _applyMatureAdjustment(c);
        uint256 bond = c.authorBondWei;
        PoolConfig memory p = pools.pool(c.poolId).config;
        _requireMinimumBond(p, newBondWei);
        if (newBondWei == bond || c.bondAdjustmentEffectiveAt != 0) revert InvalidAdjustment();
        if (msg.value != (newBondWei > bond ? newBondWei - bond : 0)) revert InvalidAdjustment();
        if (msg.value != 0) controls.requireBondWelcome(newBondWei);
        c.pendingBondAdjustmentWei = newBondWei;
        c.bondAdjustmentEffectiveAt = _time() + p.protocolGracePeriodSeconds;
        _emitClaim(id, c);
    }

    function applyBondAdjustment(uint256 id) external {
        Claim storage c = _claim(id);
        if (c.operationalState != OperationalState.Live) revert WrongState();
        if (!_applyMatureAdjustment(c)) revert NotReady();
        _emitClaim(id, c);
    }

    function _mature(Claim storage c) private view returns (bool) {
        return c.bondAdjustmentEffectiveAt != 0 && _time() >= c.bondAdjustmentEffectiveAt;
    }

    function _clearAdjustment(Claim storage c, uint256 refund) private {
        c.pendingBondAdjustmentWei = 0;
        c.bondAdjustmentEffectiveAt = 0;
        if (refund != 0) manager.creditBondReturn{value: refund}(c.author);
    }

    function _applyMatureAdjustment(Claim storage c) private returns (bool) {
        if (!_mature(c)) return false;
        _snapshot(c);
        uint256 oldBond = c.authorBondWei;
        c.authorBondWei = c.pendingBondAdjustmentWei;
        _clearAdjustment(c, oldBond > c.authorBondWei ? oldBond - c.authorBondWei : 0);
        return true;
    }

    function _leaveLive(Claim storage c) private {
        if (_applyMatureAdjustment(c)) return;
        _snapshot(c);
        if (c.bondAdjustmentEffectiveAt == 0) return;
        uint256 pending = c.pendingBondAdjustmentWei;
        _clearAdjustment(c, pending > c.authorBondWei ? pending - c.authorBondWei : 0);
    }

    modifier onlyManager() {
        if (msg.sender != address(manager)) revert NotChallengeManager();
        _;
    }

    function challengeTarget(uint256 id) external view returns (ChallengeTarget memory) {
        Claim storage c = _claim(id);
        if (_withdrawalDue(c)) revert WithdrawalDue();
        if (_terminal(c.operationalState)) revert WrongState();
        return ChallengeTarget({
            poolId: c.poolId,
            author: c.author,
            revision: c.currentRevision,
            manifestCid: history[id][c.currentRevision].content.claimManifestCid,
            bondWei: _mature(c) ? c.pendingBondAdjustmentWei : c.authorBondWei,
            evidencePolicyCid: pools.pool(c.poolId).config.evidencePolicy.cid
        });
    }

    function onAuthorEvidence(uint256 id, address author) external onlyManager returns (uint32) {
        Claim storage c = _claim(id);
        if (c.author != author) revert NotAuthor();
        OperationalState op = c.operationalState;
        if (op != OperationalState.Live && op != OperationalState.PendingEdit && op != OperationalState.WithdrawPending)
        {
            revert WrongState();
        }
        _applyMatureAdjustment(c);
        _emitClaim(id, c);
        return c.currentRevision;
    }

    function onChallengeOpened(uint256 id) external onlyManager {
        Claim storage c = _claim(id);
        c.preChallengeOperationalState = c.operationalState;
        if (c.operationalState == OperationalState.Live) {
            _leaveLive(c);
        } else if (c.operationalState == OperationalState.WithdrawPending) {
            c.pausedWithdrawalSeconds = c.withdrawalAvailableAt - _time();
            c.withdrawalAvailableAt = 0;
        }
        c.operationalState = OperationalState.Challenged;
        _emitClaim(id, c);
    }

    function onChallengeResolved(
        uint256 id,
        uint256 challengeId,
        AdjudicationOutcome outcome,
        AdjudicationSource source,
        bool queueRemains
    ) external onlyManager {
        Claim storage c = _claim(id);
        if (c.operationalState != OperationalState.Challenged) revert WrongState();
        c.lastResolvedChallengeId = challengeId;
        c.lastResolvedRevision = c.currentRevision;
        c.lastResolvedAdjudicationOutcome = outcome;
        c.adjudicationOutcome = outcome;
        c.adjudicationSource = source;
        ledger.recordOutcome(c.poolId, c.author, challengeId, outcome, source);
        if (outcome == AdjudicationOutcome.Debunked) {
            c.operationalState = OperationalState.Closed;
            delete c.preChallengeOperationalState;
            c.pausedWithdrawalSeconds = 0;
            uint256 forfeited = c.authorBondWei;
            c.authorBondWei = 0;
            (bool delivered,) = address(manager).call{value: forfeited}("");
            if (!delivered) revert IAccuracyCredits.TransferFailed();
            listener.onItemExitedByClosureOrWithdrawal(c.poolId, id);
        } else if (!queueRemains) {
            _restoreAfterDefense(id, c);
        }
        _emitClaim(id, c);
    }

    function onQueueEmptied(uint256 id) external onlyManager {
        Claim storage c = _claim(id);
        _restoreAfterDefense(id, c);
        _emitClaim(id, c);
    }

    function _restoreAfterDefense(uint256 id, Claim storage c) private {
        OperationalState previous = c.preChallengeOperationalState;
        delete c.preChallengeOperationalState;
        if (previous == OperationalState.Live) {
            _resume(c);
            listener.onItemResumedOrdinaryEligibility(c.poolId, id);
            return;
        }
        c.operationalState = previous;
        if (previous == OperationalState.WithdrawPending) {
            c.withdrawalAvailableAt = _time() + c.pausedWithdrawalSeconds;
            c.pausedWithdrawalSeconds = 0;
        }
    }
}
