// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AccuracyFixture} from "./AccuracyFixture.sol";
import {IClaimRegistry, OperationalState} from "../../src/truthpost/ClaimRegistryApi.sol";
import {IArbitrable} from "../../src/core/challenge/IArbitrator.sol";
import {
    IChallengeManager,
    ChallengeQueue,
    ChallengeStatus,
    ReasonType
} from "../../src/core/challenge/ChallengeManagerApi.sol";

contract ChallengeQueueTest is AccuracyFixture {
    address private constant SECOND = address(0xc2);
    address private constant THIRD = address(0xc3);

    function testFifoOneWindowPerHeadAndOnlyActiveTaxCredits() public {
        uint256 id = publish();
        uint256 first = file(id, CHALLENGER, ReasonType.Debunking);
        uint256 tax = manager.challenge(first).quote.challengeTaxWei;
        uint256 next = file(id, SECOND, ReasonType.ScopeViolation);
        uint256 behind = file(id, THIRD, ReasonType.NonFalsifiable);
        (, ChallengeQueue memory projected) = claims.claim(id);
        assertEq(projected.activeChallengeId, first);
        assertEq(projected.firstQueuedChallengeId, next);
        assertEq(projected.queuedChallengeCount, 2);
        assertEq(inflows[poolId][Inflow.ChallengeTax], tax);
        assertEq(address(court).balance, ARBITRATION_FEE);
        assertEq(manager.challenge(next).cancellationWindowEndsAt, 0);
        assertEq(manager.challenge(behind).queuePosition, 2);
        vm.prank(SECOND);
        vm.expectRevert(IChallengeManager.WrongWindow.selector);
        manager.cancelChallenge(next);
        ruleOn(first, FAILED);
        uint256 end = manager.challenge(next).cancellationWindowEndsAt;
        uint256 firstWindow = end - vm.getBlockTimestamp();
        assertEq(firstWindow, 1 days);
        assertEq(manager.cancellationWindowSeconds(), firstWindow);
        assertEq(manager.challenge(behind).cancellationWindowEndsAt, 0);
        assertEq(manager.queue(id).activeChallengeId, 0);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Challenged));
        vm.expectRevert(IClaimRegistry.WrongState.selector);
        claims.initiateAmendment(id);
        vm.expectRevert(IChallengeManager.WrongWindow.selector);
        manager.activateChallenge(next);
        vm.prank(THIRD);
        vm.expectRevert(IChallengeManager.NotParty.selector);
        manager.cancelChallenge(next);
        vm.warp(end - 1);
        vm.prank(SECOND);
        manager.cancelChallenge(next);
        assertEq(manager.creditOf(SECOND), price(id));
        assertEq(manager.challenge(behind).queuePosition, 1);
        uint256 secondEnd = manager.challenge(behind).cancellationWindowEndsAt;
        assertEq(secondEnd - vm.getBlockTimestamp(), firstWindow);
        vm.warp(secondEnd);
        vm.prank(THIRD);
        vm.expectRevert(IChallengeManager.WrongWindow.selector);
        manager.cancelChallenge(behind);
        manager.activateChallenge(behind);
        assertEq(manager.queue(id).activeChallengeId, behind);
        assertEq(manager.queue(id).queuedChallengeCount, 0);
        assertEq(inflows[poolId][Inflow.ChallengeTax], tax * 2);
        assertEq(address(court).balance, ARBITRATION_FEE * 2);
        vm.expectCall(address(this), abi.encodeCall(this.onItemResumedOrdinaryEligibility, (poolId, id)), 1);
        ruleOn(behind, FAILED);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Live));
        assertEq(readClaim(id).lastResolvedChallengeId, behind);
    }

    function testOnlyLastCancellationRestoresOrdinaryEligibility() public {
        uint256 id = publish();
        uint256 first = file(id, CHALLENGER, ReasonType.Debunking);
        uint256 last = file(id, SECOND, ReasonType.ScopeViolation);
        ruleOn(first, FAILED);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Challenged));
        vm.expectCall(address(this), abi.encodeCall(this.onItemResumedOrdinaryEligibility, (poolId, id)), 1);
        vm.prank(SECOND);
        manager.cancelChallenge(last);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Live));
    }

    function testQueuedEvidenceUsesOneGroupFromFilingThroughDisputeCreation() public {
        uint256 id = publish();
        uint256 first = file(id, CHALLENGER, ReasonType.Debunking);
        uint256 cancelled = file(id, SECOND, ReasonType.TemplateViolation);
        uint256 group = manager.challengeCount() + 1;
        string memory pointer = evidenceRef().uriOrCid;
        vm.expectEmit(address(manager));
        emit IArbitrable.Evidence(court, group, THIRD, pointer);
        uint256 last = file(id, THIRD, ReasonType.ScopeViolation);
        vm.expectEmit(address(manager));
        emit IArbitrable.Evidence(court, group, address(this), pointer);
        uint256 additional = manager.submitEvidence(last, evidenceRef());
        assertEq(manager.evidenceItem(additional).challengeId, last);
        ruleOn(first, FAILED);
        vm.prank(SECOND);
        manager.cancelChallenge(cancelled);
        vm.warp(manager.challenge(last).cancellationWindowEndsAt);
        uint256 externalId = manager.dispute(first).externalDisputeId + 1;
        vm.expectEmit(address(manager));
        emit IArbitrable.Dispute(court, externalId, poolId, group);
        manager.activateChallenge(last);
        assertNotEq(externalId, group);
        assertEq(manager.dispute(last).externalDisputeId, externalId);
    }

    function testFilingDuringCancellationCannotJumpQueueOrRestartClock() public {
        uint256 id = publish();
        claims.initiateAmendment(id);
        uint256 first = file(id, CHALLENGER, ReasonType.Debunking);
        uint256 next = file(id, SECOND, ReasonType.ScopeViolation);
        ruleOn(first, FAILED);
        uint256 deadline = manager.challenge(next).cancellationWindowEndsAt;
        vm.warp(deadline - 1);
        uint256 last = file(id, THIRD, ReasonType.TemplateViolation);
        assertEq(manager.challenge(next).cancellationWindowEndsAt, deadline);
        assertEq(manager.queue(id).firstQueuedChallengeId, next);
        assertEq(manager.queue(id).queuedChallengeCount, 2);
        vm.prank(SECOND);
        manager.cancelChallenge(next);
        vm.prank(THIRD);
        manager.cancelChallenge(last);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.PendingEdit));
        assertEq(manager.queue(id).queuedChallengeCount, 0);
    }

    function testCostIncreaseBlocksActivationWithoutSpendingAnotherEscrow() public {
        uint256 id = publish();
        uint256 first = file(id, CHALLENGER, ReasonType.Debunking);
        uint256 next = file(id, SECOND, ReasonType.ScopeViolation);
        uint256 behind = file(id, THIRD, ReasonType.NonFalsifiable);
        ruleOn(first, FAILED);
        vm.warp(manager.challenge(next).cancellationWindowEndsAt);
        uint256 escrowBefore = address(manager).balance;
        uint256 creditedBefore = inflows[poolId][Inflow.ChallengeTax];
        vm.mockCall(address(court), abi.encodePacked(court.arbitrationCost.selector), abi.encode(ARBITRATION_FEE + 1));
        vm.expectRevert(IChallengeManager.ArbitrationFeeShortfall.selector);
        manager.activateChallenge(next);
        assertEq(manager.queue(id).firstQueuedChallengeId, next);
        assertEq(manager.challenge(behind).queuePosition, 2);
        assertEq(address(manager).balance, escrowBefore);
        assertEq(inflows[poolId][Inflow.ChallengeTax], creditedBefore);
        vm.clearMockedCalls();
        manager.activateChallenge(next);
        assertEq(manager.queue(id).activeChallengeId, next);
    }

    function testDebunkCreatesAllRefundsWithoutDoublePaying() public {
        uint256 id = publish();
        uint256 first = file(id, CHALLENGER, ReasonType.Debunking);
        uint256 next = file(id, SECOND, ReasonType.ScopeViolation);
        uint256 behind = file(id, THIRD, ReasonType.NonFalsifiable);
        uint256 refund = price(id);
        ruleOn(first, DEBUNKED);
        ChallengeQueue memory line = manager.queue(id);
        assertEq(line.activeChallengeId, 0);
        assertEq(line.queuedChallengeCount, 0);
        assertEq(uint256(manager.challenge(next).status), uint256(ChallengeStatus.Refunded));
        assertEq(uint256(manager.challenge(behind).status), uint256(ChallengeStatus.Refunded));
        assertEq(inflows[poolId][Inflow.ChallengeTax], manager.challenge(first).quote.challengeTaxWei);
        assertTrue(manager.refundAvailable(behind));
        manager.collectRefund(behind);
        assertFalse(manager.refundAvailable(behind));
        manager.collectRefund(next);
        vm.expectRevert(IChallengeManager.WrongStatus.selector);
        manager.collectRefund(next);
        assertEq(manager.creditOf(SECOND), refund);
        assertEq(manager.creditOf(THIRD), refund);
        assertEq(address(manager).balance, refund * 2 + manager.creditOf(CHALLENGER));
    }
}
