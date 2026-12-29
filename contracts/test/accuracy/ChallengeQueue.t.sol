// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AccuracyFixture} from "./AccuracyFixture.sol";
import {MockArbitrator} from "../../src/dev/MockArbitrator.sol";
import {IClaimRegistry, OperationalState} from "../../src/truthpost/ClaimRegistryApi.sol";
import {IArbitrable} from "../../src/core/challenge/IArbitrator.sol";
import {
    IChallengeManager,
    ChallengeQueue,
    ChallengeStatus,
    ReasonType
} from "../../src/core/challenge/ChallengeManagerApi.sol";

contract ClosedCourt {
    error Closed();

    fallback() external payable {
        revert Closed();
    }
}

contract RefusingCourt {
    error Refused();

    uint256 private immutable fee;

    constructor(uint256 fee_) {
        fee = fee_;
    }

    function arbitrationCost(bytes calldata) external view returns (uint256) {
        return fee;
    }

    function createDispute(uint256, bytes calldata) external payable returns (uint256) {
        revert Refused();
    }
}

contract ChallengeQueueTest is AccuracyFixture {
    address private constant SECOND = address(0xc2);
    address private constant THIRD = address(0xc3);
    address private constant SPONSOR = address(0xc4);
    address private constant LATER_SPONSOR = address(0xc5);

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

    function testAnyoneCoversARisenFeeAndUnusedTopUpsReturnToTheirPayers() public {
        (, uint256 next,) = queueTwoBehindAFailedChallenge();
        fund(SPONSOR);
        vm.prank(SPONSOR);
        vm.expectRevert(IChallengeManager.InvalidPayment.selector);
        manager.topUpArbitrationFee{value: 1}(next);
        reprice(ARBITRATION_FEE + 1);
        vm.warp(manager.challenge(next).cancellationWindowEndsAt);
        vm.expectRevert(IChallengeManager.ArbitrationFeeShortfall.selector);
        manager.activateChallenge(next);
        vm.prank(SPONSOR);
        manager.topUpArbitrationFee{value: 1}(next);
        assertEq(manager.requiredTopUpWei(next), 0);
        vm.expectRevert(IChallengeManager.WrongWindow.selector);
        manager.cancelChallenge(next);

        reprice(ARBITRATION_FEE + 3);
        assertEq(manager.requiredTopUpWei(next), 3);
        fund(LATER_SPONSOR);
        vm.prank(LATER_SPONSOR);
        vm.expectRevert(IChallengeManager.InvalidPayment.selector);
        manager.topUpArbitrationFee{value: 2}(next);
        vm.prank(LATER_SPONSOR);
        manager.topUpArbitrationFee{value: 5}(next);
        assertEq(manager.creditOf(SPONSOR), 1);

        uint256 courtBefore = address(court).balance;
        manager.activateChallenge(next);
        assertEq(address(court).balance - courtBefore, ARBITRATION_FEE + 3);
        assertEq(manager.creditOf(LATER_SPONSOR), 2);
        assertEq(manager.creditOf(SECOND), 0);
        assertEq(manager.feeTopUp(next).amountWei, 0);
    }

    function testAnyoneCancelsAnUnderfundedHeadOnlyOnceItsWindowEnds() public {
        (uint256 id, uint256 next, uint256 behind) = queueTwoBehindAFailedChallenge();
        uint256 escrow = price(id);
        uint256 taxBefore = inflows[poolId][Inflow.ChallengeTax];
        reprice(ARBITRATION_FEE + 1);
        uint256 end = manager.challenge(next).cancellationWindowEndsAt;
        vm.warp(end - 1);
        vm.expectRevert(IChallengeManager.NotParty.selector);
        manager.cancelChallenge(next);
        vm.warp(end);
        vm.expectRevert(IChallengeManager.WrongWindow.selector);
        manager.cancelChallenge(behind);
        manager.cancelChallenge(next);
        assertEq(uint256(manager.challenge(next).status), uint256(ChallengeStatus.Cancelled));
        assertEq(manager.creditOf(SECOND), escrow);
        assertEq(inflows[poolId][Inflow.ChallengeTax], taxBefore);
        assertEq(manager.queue(id).firstQueuedChallengeId, behind);
        assertEq(manager.challenge(behind).cancellationWindowEndsAt, end + 1 days);
        vm.warp(manager.challenge(behind).cancellationWindowEndsAt);
        manager.cancelChallenge(behind);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Live));
    }

    function testChallengerCannotCollectAnotherPayersTopUpByCancelling() public {
        (uint256 id, uint256 next, uint256 behind) = queueTwoBehindAFailedChallenge();
        uint256 escrow = price(id);
        reprice(ARBITRATION_FEE + 4);
        fund(SPONSOR);
        vm.prank(SPONSOR);
        vm.expectRevert(IChallengeManager.WrongWindow.selector);
        manager.topUpArbitrationFee{value: 4}(behind);
        vm.prank(SPONSOR);
        manager.topUpArbitrationFee{value: 4}(next);
        vm.prank(SECOND);
        manager.cancelChallenge(next);
        assertEq(manager.creditOf(SECOND), escrow);
        assertEq(manager.creditOf(SPONSOR), 4);
    }

    function testFeeReadsRejectAMissingChallenge() public {
        uint256 missing = manager.challengeCount() + 1;
        vm.expectRevert(IChallengeManager.InvalidChallenge.selector);
        manager.requiredTopUpWei(missing);
        vm.expectRevert(IChallengeManager.InvalidChallenge.selector);
        manager.feeTopUp(missing);
    }

    function queueTwoBehindAFailedChallenge() private returns (uint256 id, uint256 next, uint256 behind) {
        id = publish();
        uint256 first = file(id, CHALLENGER, ReasonType.Debunking);
        next = file(id, SECOND, ReasonType.ScopeViolation);
        behind = file(id, THIRD, ReasonType.NonFalsifiable);
        ruleOn(first, FAILED);
    }

    function reprice(uint256 fee) private {
        vm.etch(address(court), address(new MockArbitrator(fee)).code);
    }

    function fund(address payer) private {
        vm.deal(payer, 1 ether);
    }

    function testAnyoneEndsAQueueWhoseDisputeTheCourtRefusesFor30Days() public {
        (uint256 id, uint256 next, uint256 behind) = queueTwoBehindAFailedChallenge();
        uint256 escrow = price(id);
        uint256 risenFee = ARBITRATION_FEE + 1;
        reprice(risenFee);
        fund(SPONSOR);
        vm.prank(SPONSOR);
        manager.topUpArbitrationFee{value: 1}(next);
        bytes memory working = address(court).code;
        vm.etch(address(court), address(new RefusingCourt(risenFee)).code);

        uint256 refundableAt = manager.challenge(next).cancellationWindowEndsAt + 30 days;
        assertEq(manager.activationPeriodSeconds(), 30 days);
        vm.warp(refundableAt - 1);
        vm.expectRevert(IChallengeManager.WrongWindow.selector);
        manager.cancelQueue(id);
        vm.warp(refundableAt);
        vm.expectRevert(RefusingCourt.Refused.selector);
        manager.activateChallenge(next);
        vm.etch(address(court), address(new ClosedCourt()).code);
        manager.cancelQueue(id);

        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Live));
        assertEq(readClaim(id).lastResolvedChallengeId, next - 1);
        manager.collectRefund(next);
        manager.collectRefund(behind);
        assertEq(manager.creditOf(SECOND), escrow);
        assertEq(manager.creditOf(THIRD), escrow);
        assertEq(manager.creditOf(SPONSOR), 1);
        vm.expectRevert(IChallengeManager.WrongWindow.selector);
        manager.cancelQueue(id);

        vm.etch(address(court), working);
        uint256 later = file(id, CHALLENGER, ReasonType.Debunking);
        uint256 waiting = file(id, SECOND, ReasonType.ScopeViolation);
        assertFalse(manager.refundAvailable(waiting));
        assertEq(manager.challenge(waiting).queuePosition, 1);
        ruleOn(later, FAILED);
        assertEq(manager.queue(id).firstQueuedChallengeId, waiting);
    }

    function testAChallengeNeverFiledIsNotRefundable() public {
        uint256 unused = 0;
        vm.expectRevert(IChallengeManager.InvalidChallenge.selector);
        manager.refundAvailable(unused);
        vm.expectRevert(IChallengeManager.InvalidChallenge.selector);
        manager.collectRefund(unused);
    }

    function testAQueueBehindAnOpenDisputeCannotBeCancelled() public {
        uint256 id = publish();
        file(id, CHALLENGER, ReasonType.Debunking);
        file(id, SECOND, ReasonType.ScopeViolation);
        vm.warp(block.timestamp + manager.cancellationWindowSeconds() + manager.activationPeriodSeconds());
        vm.expectRevert(IChallengeManager.WrongWindow.selector);
        manager.cancelQueue(id);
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
