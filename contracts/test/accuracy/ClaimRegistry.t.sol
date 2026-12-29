// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AccuracyFixture} from "./AccuracyFixture.sol";
import {
    Claim,
    IClaimRegistry,
    OperationalState,
    Revision,
    RevisionInput,
    ConfidenceAccrualState
} from "../../src/truthpost/ClaimRegistryApi.sol";
import {IPoolRegistry, PoolConfig} from "../../src/truthpost/PoolRegistryApi.sol";
import {IAccuracyCredits, ReasonType} from "../../src/core/challenge/ChallengeManagerApi.sol";
import {AssessmentTarget} from "../../src/core/interfaces/ICurationSubject.sol";
import {AdjudicationOutcome, AdjudicationSource} from "../../src/core/challenge/IChallengeSubject.sol";

contract ClaimRegistryTest is AccuracyFixture {
    function testStructuralChecksAndTheMinimumBond() public {
        RevisionInput memory r = content();
        vm.expectRevert(IClaimRegistry.BondTooSmall.selector);
        claims.createClaim{value: MIN_BOND - 1}(poolId, r);
        uint256 unknownPool = poolId + 1;
        vm.expectRevert(IPoolRegistry.UnknownPool.selector);
        claims.createClaim(unknownPool, r);
        string memory validBody = r.articleBodyCid;
        r.articleBodyCid = "";
        _invalidRevision(r);
        r.articleBodyCid = validBody;
        r.claimManifestCid = "";
        _invalidRevision(r);
        r = content();
        r.claimTemplateVersion++;
        _invalidRevision(r);
        r = content();
        r.evidencePolicyVersion++;
        _invalidRevision(r);
        r = content();
        r.initialEvidenceCids[0] = "";
        _invalidRevision(r);
        delete r.initialEvidenceCids;
        _invalidRevision(r);
        uint256 id = claims.createClaim{value: MIN_BOND}(poolId, content());
        assertEq(readClaim(id).authorBondWei, MIN_BOND);
        vm.deal(CHALLENGER, MIN_BOND);
        r = content();
        vm.prank(CHALLENGER);
        id = claims.createClaim{value: MIN_BOND}(poolId, r);
        Claim memory byAStranger = readClaim(id);
        assertEq(byAStranger.author, CHALLENGER);
        assertEq(uint256(byAStranger.operationalState), uint256(OperationalState.Live));
        assertEq(uint256(byAStranger.adjudicationOutcome), uint256(AdjudicationOutcome.Unchallenged));
        assertEq(uint256(byAStranger.adjudicationSource), uint256(AdjudicationSource.None));
    }

    function _invalidRevision(RevisionInput memory r) private {
        vm.expectRevert(IClaimRegistry.InvalidRevision.selector);
        claims.createClaim{value: BOND}(poolId, r);
    }

    function testSameBlobAcrossPoolsAndAmendmentHistory() public {
        uint256 id = publish();
        uint256 otherPool = pools.createPool(config(address(court)));
        uint256 other = claims.createClaim{value: BOND}(otherPool, content());
        assertNotEq(id, other);
        assertEq(notifiedRevision[id], 1);
        assertEq(readClaim(other).poolId, otherPool);
        bytes32 initialTarget = claims.revision(id, 1).targetId;
        assertNotEq(initialTarget, bytes32(0));
        uint256 liveBlocks = 7;
        uint256 editingBlocks = 2;
        vm.roll(vm.getBlockNumber() + liveBlocks);
        claims.initiateAmendment(id);
        (, bool eligible) = claims.assessmentTarget(poolId, id);
        assertFalse(eligible);
        vm.roll(vm.getBlockNumber() + editingBlocks);
        assertEq(integral(id), BOND * liveBlocks);
        RevisionInput memory amended = content();
        amended.claimManifestCid = "amended";
        amended.revisionHistoryCid = "history";
        claims.finalizeAmendment(id, amended);
        assertEq(notifiedRevision[id], 2);
        assertEq(integral(id), 0);
        assertEq(integral(other), BOND * (liveBlocks + editingBlocks));
        assertEq(claims.revision(id, 1).targetId, initialTarget);
        assertNotEq(claims.revision(id, 2).targetId, initialTarget);
        assertEq(abi.encode(claims.revision(id, 2).content), abi.encode(amended));
        assertEq(abi.encode(claims.revision(other, 1).content), abi.encode(content()));
    }

    function testUnknownClaimWrongPoolAndRevision() public {
        uint256 id = publish();
        vm.expectRevert(IClaimRegistry.UnknownClaim.selector);
        claims.claim(id + 1);
        vm.expectRevert(IClaimRegistry.UnknownClaim.selector);
        claims.nextRelevanceRoundAt(id + 1);
        vm.expectRevert(IClaimRegistry.UnknownClaim.selector);
        claims.relevanceScore(id + 1);
        vm.expectRevert(IClaimRegistry.UnknownClaim.selector);
        claims.assessmentTarget(poolId + 1, id);
        vm.expectRevert(IClaimRegistry.UnknownRevision.selector);
        claims.revision(id, 2);
    }

    function testNoOutOfOrderAuthorActionsOrForgedChallengeNotifications() public {
        uint256 id = publish();
        vm.prank(CHALLENGER);
        vm.expectRevert(IClaimRegistry.NotAuthor.selector);
        claims.initiateWithdrawal(id);
        vm.expectRevert(IClaimRegistry.NotChallengeManager.selector);
        claims.onChallengeOpened(id);
        RevisionInput memory r = content();
        vm.expectRevert(IClaimRegistry.WrongState.selector);
        claims.finalizeAmendment(id, r);
        claims.initiateAmendment(id);
        vm.expectRevert(IClaimRegistry.WrongState.selector);
        claims.initiateWithdrawal(id);
        vm.expectRevert(IClaimRegistry.WrongState.selector);
        claims.initiateBondAdjustment(id, MIN_BOND);
    }

    function testFuzzEffectiveBlockSplitsIntegral(uint96 delta, uint32 oldBlocks, uint32 newBlocks) public {
        vm.assume(delta > 0 && oldBlocks > 0 && newBlocks > 0);
        uint256 id = publish();
        uint256 increased = BOND + delta;
        vm.deal(address(this), delta);
        claims.initiateBondAdjustment{value: delta}(id, increased);
        uint256 deadline = readClaim(id).bondAdjustmentEffectiveAt;
        assertEq(deadline, block.timestamp + pools.pool(poolId).config.protocolGracePeriodSeconds);
        vm.warp(deadline - 1);
        vm.expectRevert(IClaimRegistry.NotReady.selector);
        claims.applyBondAdjustment(id);
        vm.roll(vm.getBlockNumber() + oldBlocks);
        vm.warp(deadline);
        vm.prank(CHALLENGER);
        claims.applyBondAdjustment(id);
        vm.roll(vm.getBlockNumber() + newBlocks);
        assertEq(integral(id), BOND * oldBlocks + increased * newBlocks);
        assertEq(address(claims).balance, increased);
    }

    function testDecreaseLockedUntilMaturityAndNotBelowTheMinimum() public {
        uint256 id = publish();
        vm.expectRevert(IClaimRegistry.BondTooSmall.selector);
        claims.initiateBondAdjustment(id, MIN_BOND - 1);
        vm.expectRevert(IClaimRegistry.InvalidAdjustment.selector);
        claims.initiateBondAdjustment(id, BOND + 1);
        claims.initiateBondAdjustment(id, MIN_BOND);
        assertEq(manager.creditOf(address(this)), 0);
        vm.warp(readClaim(id).bondAdjustmentEffectiveAt);
        claims.initiateAmendment(id);
        assertEq(readClaim(id).authorBondWei, MIN_BOND);
        assertEq(manager.creditOf(address(this)), BOND - MIN_BOND);
    }

    function testPendingIncreaseRefundOnEditAndWithdrawal() public {
        uint256 id = publish();
        claims.initiateBondAdjustment{value: 1}(id, BOND + 1);
        claims.initiateAmendment(id);
        assertEq(readClaim(id).bondAdjustmentEffectiveAt, 0);
        assertEq(manager.creditOf(address(this)), 1);
        claims.finalizeAmendment(id, content());
        claims.initiateBondAdjustment{value: 1}(id, BOND + 1);
        claims.initiateWithdrawal(id);
        assertEq(readClaim(id).pendingBondAdjustmentWei, 0);
        assertEq(manager.creditOf(address(this)), 2);
    }

    function testCompleteWithdrawalFreezesHistoryAndCreditsEvenIfAuthorRejectsPayment() public {
        uint256 id = publish();
        uint256 liveBlocks = 4;
        vm.roll(vm.getBlockNumber() + liveBlocks);
        claims.initiateWithdrawal(id);
        uint256 deadline = readClaim(id).withdrawalAvailableAt;
        assertEq(deadline, block.timestamp + pools.pool(poolId).config.withdrawalCooldownSeconds);
        vm.warp(deadline - 1);
        vm.expectRevert(IClaimRegistry.NotReady.selector);
        claims.completeWithdrawal(id);
        assertFalse(exited[id]);
        vm.warp(deadline);
        vm.prank(CHALLENGER);
        claims.completeWithdrawal(id);
        assertTrue(exited[id]);
        uint256 blocksSinceWithdrawal = 1_000_000;
        vm.roll(vm.getBlockNumber() + blocksSinceWithdrawal);
        (uint256 value, ConfidenceAccrualState state) = claims.confidence(id);
        assertEq(value, BOND * liveBlocks);
        assertEq(uint256(state), uint256(ConfidenceAccrualState.Terminated));
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Withdrawn));
        assertEq(readClaim(id).authorBondWei, 0);
        assertEq(ledger.reputation(poolId, address(this)).repWad, 0);
        vm.expectRevert(IAccuracyCredits.TransferFailed.selector);
        manager.withdrawCredit(payable(address(this)));
        assertEq(manager.creditOf(address(this)), BOND);
        manager.withdrawCredit(payable(CHALLENGER));
        assertEq(CHALLENGER.balance, BOND);
        vm.expectRevert(IAccuracyCredits.NothingToWithdraw.selector);
        manager.withdrawCredit(payable(CHALLENGER));
    }

    function testTargetIdentifiesPoolClaimContentAndPolicyVersions() public {
        PoolConfig memory p = config(address(court));
        RevisionInput memory r = content();
        bytes32 base = _targetInFreshPool(p, r);
        assertEq(_targetInFreshPool(p, r), base);
        r.claimManifestCid = "other manifest";
        assertNotEq(_targetInFreshPool(p, r), base);
        r = content();
        r.articleBodyCid = "other body";
        assertNotEq(_targetInFreshPool(p, r), base);
        r = content();
        r.initialEvidenceCids[0] = "other source";
        assertNotEq(_targetInFreshPool(p, r), base);
        r = content();
        ++p.relevancePolicy.version;
        assertNotEq(_targetInFreshPool(p, r), base);
        p = config(address(court));
        r.claimTemplateVersion = ++p.claimTemplate.version;
        assertNotEq(_targetInFreshPool(p, r), base);
        p = config(address(court));
        r = content();
        r.evidencePolicyVersion = ++p.evidencePolicy.version;
        assertNotEq(_targetInFreshPool(p, r), base);
        p = config(address(court));
        r = content();
        uint256 beforeAnotherPool = vm.snapshotState();
        pools.createPool(p);
        assertNotEq(_targetInFreshPool(p, r), base);
        vm.revertToState(beforeAnotherPool);
        publish();
        assertNotEq(_targetInFreshPool(p, r), base);
    }

    function _targetInFreshPool(PoolConfig memory p, RevisionInput memory r) private returns (bytes32 target) {
        uint256 snapshot = vm.snapshotState();
        uint256 id = claims.createClaim{value: BOND}(pools.createPool(p), r);
        target = claims.revision(id, 1).targetId;
        vm.revertToState(snapshot);
    }

    function testRevisionsKeepTheirContentTimesAndTargetAcrossAmendmentAndEvidence() public {
        uint256 publishedAt = 1000;
        uint256 publishedAtBlock = 100;
        vm.warp(publishedAt);
        vm.roll(publishedAtBlock);
        uint256 id = publish();
        Revision memory first = claims.revision(id, 1);
        assertEq(first.publishedAt, publishedAt);
        assertEq(first.publishedAtBlock, publishedAtBlock);
        uint256 amendedAtBlock = 2 * publishedAtBlock;
        vm.warp(2 * publishedAt);
        vm.roll(amendedAtBlock);
        manager.submitPreChallengeEvidence(id, evidenceRef());
        assertEq(readClaim(id).currentRevision, 1);
        assertEq(readClaim(id).updatedAtBlock, amendedAtBlock);
        assertEq(abi.encode(claims.revision(id, 1)), abi.encode(first));
        claims.initiateAmendment(id);
        RevisionInput memory amended = content();
        amended.claimManifestCid = "amended";
        claims.finalizeAmendment(id, amended);
        assertEq(abi.encode(claims.revision(id, 1)), abi.encode(first));
        assertEq(claims.revision(id, 2).publishedAtBlock, amendedAtBlock);
        assertEq(readClaim(id).createdAtBlock, publishedAtBlock);
    }

    function testOnlyTheAuthorStartsABondChangeAndOnlyWhileLive() public {
        uint256 id = publish();
        vm.prank(CHALLENGER);
        vm.expectRevert(IClaimRegistry.NotAuthor.selector);
        claims.initiateBondAdjustment(id, BOND - 1);
        uint256 withdrawn = publish();
        claims.initiateWithdrawal(withdrawn);
        _bondIsFrozen(withdrawn);
        vm.warp(readClaim(withdrawn).withdrawalAvailableAt);
        claims.completeWithdrawal(withdrawn);
        _bondIsFrozen(withdrawn);
        uint256 challengeId = file(id, CHALLENGER, ReasonType.Debunking);
        _bondIsFrozen(id);
        ruleOn(challengeId, DEBUNKED);
        _bondIsFrozen(id);
    }

    function _bondIsFrozen(uint256 id) private {
        vm.expectRevert(IClaimRegistry.WrongState.selector);
        claims.initiateBondAdjustment(id, BOND - 1);
        vm.expectRevert(IClaimRegistry.WrongState.selector);
        claims.applyBondAdjustment(id);
    }

    function testABondedClaimNeverExpiresAndStaysChallengeable() public {
        uint256 blocks = 1e9;
        uint256 farFuture = vm.getBlockTimestamp() + 1000 * 365 days;
        uint256 id = publish();
        vm.roll(vm.getBlockNumber() + blocks);
        vm.warp(farFuture);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Live));
        assertEq(integral(id), BOND * blocks);
        file(id, CHALLENGER, ReasonType.Debunking);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Challenged));
    }

    function testEarnedReputationNeverReplacesTheBondNorProtectsAClaim() public {
        ruleOn(file(publish(), CHALLENGER, ReasonType.Debunking), FAILED);
        assertGt(ledger.reputation(poolId, address(this)).repWad, 0);
        RevisionInput memory r = content();
        vm.expectRevert(IClaimRegistry.BondTooSmall.selector);
        claims.createClaim(poolId, r);
        uint256 id = publish();
        ruleOn(file(id, CHALLENGER, ReasonType.Debunking), DEBUNKED);
        assertEq(uint256(readClaim(id).adjudicationOutcome), DEBUNKED);
    }

    function testALiveClaimKeepsItsPoolRulesAfterDeprecationAndASuccessor() public {
        PoolConfig memory other = config(address(court));
        other.claimTemplate.version++;
        other.evidencePolicy.version++;
        other.withdrawalCooldownSeconds++;
        uint256 successor = pools.createPool(other);
        uint256 id = publish();
        (AssessmentTarget memory target,) = claims.assessmentTarget(poolId, id);
        uint256 cooldown = pools.pool(poolId).config.withdrawalCooldownSeconds;
        pools.setSuccessor(poolId, successor);
        pools.deprecatePool(poolId);
        (AssessmentTarget memory afterwards,) = claims.assessmentTarget(poolId, id);
        assertEq(abi.encode(afterwards), abi.encode(target));
        assertEq(readClaim(id).poolId, poolId);
        claims.initiateAmendment(id);
        claims.finalizeAmendment(id, content());
        claims.initiateWithdrawal(id);
        assertEq(readClaim(id).withdrawalAvailableAt, block.timestamp + cooldown);
    }
}
