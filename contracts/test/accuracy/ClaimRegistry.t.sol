// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AccuracyFixture} from "./AccuracyFixture.sol";
import {
    IClaimRegistry,
    OperationalState,
    RevisionInput,
    ConfidenceAccrualState
} from "../../src/truthpost/ClaimRegistryApi.sol";
import {IAccuracyCredits} from "../../src/core/challenge/ChallengeManagerApi.sol";

contract ClaimRegistryTest is AccuracyFixture {
    function testStructuralChecksAndOneWeiBoundary() public {
        RevisionInput memory r = content();
        vm.expectRevert(IClaimRegistry.InvalidAdjustment.selector);
        claims.createClaim(poolId, r);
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
        uint256 id = claims.createClaim{value: 1}(poolId, content());
        assertEq(readClaim(id).authorBondWei, 1);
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
        claims.initiateBondAdjustment(id, 1);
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

    function testDecreaseLockedUntilMaturityAndCannotReachZero() public {
        uint256 id = publish();
        vm.expectRevert(IClaimRegistry.InvalidAdjustment.selector);
        claims.initiateBondAdjustment(id, 0);
        vm.expectRevert(IClaimRegistry.InvalidAdjustment.selector);
        claims.initiateBondAdjustment(id, BOND + 1);
        claims.initiateBondAdjustment(id, 1);
        assertEq(manager.creditOf(address(this)), 0);
        vm.warp(readClaim(id).bondAdjustmentEffectiveAt);
        claims.initiateAmendment(id);
        assertEq(readClaim(id).authorBondWei, 1);
        assertEq(manager.creditOf(address(this)), BOND - 1);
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
        vm.expectRevert(IAccuracyCredits.TransferFailed.selector);
        manager.withdrawCredit(payable(address(this)));
        assertEq(manager.creditOf(address(this)), BOND);
        manager.withdrawCredit(payable(CHALLENGER));
        assertEq(CHALLENGER.balance, BOND);
        vm.expectRevert(IAccuracyCredits.NothingToWithdraw.selector);
        manager.withdrawCredit(payable(CHALLENGER));
    }
}
