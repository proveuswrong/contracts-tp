// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceFixture} from "./RelevanceFixture.sol";
import {OperationalState} from "../../src/truthpost/ClaimRegistryApi.sol";
import {AdjudicationOutcome} from "../../src/core/challenge/IChallengeSubject.sol";
import {CancelReason, Timetable} from "../../src/core/relevance/RelevanceTypes.sol";
import {CollectionResult} from "../../src/core/relevance/IPoolBudgetLedger.sol";
import {REPORT_GRID} from "../../src/core/PoolTypes.sol";

contract ServiceJourneysTest is RelevanceFixture {
    function test_endedHoldRetainsPriorityOverLaterDueItemWithoutManualWake() public {
        (uint256 first,, uint256 level) = ordinaryRuling();
        contest(level);
        vm.warp(vm.getBlockTimestamp() + config.relevance.cadenceSeconds);
        assertEq(scheduler.processDue(pool, 1), 0);
        uint256 appeal = startJury(level);
        uint256 latest = issue(appeal, APPEAL_REPORT);
        uint256 eligible = uint256(appeals.level(latest).admissionClosesAt) + config.relevance.cadenceSeconds;
        vm.warp(eligible + 1);
        uint256 second = post(pool);
        topUp(ordinaryReserve);
        assertEq(scheduler.processDue(pool, 2), 1);
        assertEq(scheduler.activeOrdinaryRound(pool, second), 0, "Later item skipped ended hold");
        assertNotEq(scheduler.activeOrdinaryRound(pool, first), 0);
    }

    function test_restoredClaimRetainsPriorityOverLaterDueItemWithoutManualWake() public {
        uint256 first = post(pool);
        uint256 challengeId = file(first, challenger);
        assertEq(scheduler.processDue(pool, 1), 0);
        vm.warp(vm.getBlockTimestamp() + 1);
        uint256 second = post(pool);
        topUp(ordinaryReserve);
        rule(challengeId, AdjudicationOutcome.ChallengeFailed);
        assertEq(uint256(current(first).operationalState), uint256(OperationalState.Live));
        assertEq(scheduler.processDue(pool, 1), 1);
        assertEq(scheduler.activeOrdinaryRound(pool, second), 0, "Later item consumed the only reservation");
        assertNotEq(scheduler.activeOrdinaryRound(pool, first), 0);
    }

    function test_exitBeforeDrawReleasesReservationForNextDueClaim() public {
        stake(curator, ordinaryLock);
        (uint256 first, uint256 cancelled) = schedule();
        uint256 second = post(pool);
        assertEq(scheduler.processDue(pool, 1), 0);
        assertEq(scheduler.activeOrdinaryRound(pool, second), 0);
        withdraw(first);
        assertEq(uint256(engine.round(cancelled).cancelReason), uint256(CancelReason.ItemExitedBeforeDraw));
        assertEq(budget.budget(pool).reservedWei, 0);
        assertEq(budget.budget(pool).unencumberedWei, ordinaryReserve);
        vm.expectRevert();
        engine.draft(cancelled);
        assertEq(scheduler.processDue(pool, 1), 1);
        draw(scheduler.activeOrdinaryRound(pool, second));
        assertEq(budget.budget(pool).reservedWei, ordinaryReserve);
        assertEq(scheduler.activeOrdinaryRound(pool, first), 0);
    }

    function test_exitAfterDrawWithNoParticipationKeepsPenaltyButCannotRetry() public {
        stake(curator, ordinaryLock);
        (uint256 item, uint256 roundId) = schedule();
        draw(roundId);
        rule(file(item, challenger), AdjudicationOutcome.Debunked);
        assertEq(budget.budget(pool).reservedWei, ordinaryReserve);
        uint256 available = budget.budget(pool).unencumberedWei;
        complete(roundId);
        assertEq(uint256(engine.round(roundId).cancelReason), uint256(CancelReason.QuorumFailed));
        assertEq(stakes.committeeEscrow(roundId), ordinaryLock);
        assertEq(budget.budget(pool).unencumberedWei, available + ordinaryReserve);
        assertEq(budget.entitlement(curator), 0);
        assertEq(appeals.levelReferencing(roundId), 0);
        vm.warp(vm.getBlockTimestamp() + config.relevance.cadenceSeconds);
        assertEq(scheduler.processDue(pool, 1), 0);
        assertTrue(scheduler.itemExited(pool, item));
    }

    function test_exitAfterDrawAllowsFirstAppealEvenAfterFinalClosure() public {
        stake(curator, ordinaryLock);
        (uint256 item, uint256 roundId) = schedule();
        draw(roundId);
        rule(file(item, challenger), AdjudicationOutcome.Debunked);
        vote(roundId, INITIAL_REPORT);
        complete(roundId);
        uint256 level = appeals.levelReferencing(roundId);
        contest(level);
        uint256 jury = startJury(level);
        assertEq(engine.round(jury).target.targetId, engine.round(roundId).target.targetId);
        assertEq(budget.entitlement(curator), ordinaryFees);
        assertEq(uint256(current(item).operationalState), uint256(OperationalState.Closed));
        assertEq(challenges.creditOf(author), 0);
    }

    function test_earliestSealedProofConsumesOnlyItsOwnLockWhileOtherClaimIsHeld() public {
        stake(curator, 2 * ordinaryLock);
        (, uint256 first) = schedule();
        uint256 held = issue(first, INITIAL_REPORT);
        contest(held);
        (, uint256 second) = schedule();
        draw(second);
        assertEq(stakes.available(pool, curator), 0);
        commitReport(second, curator, INITIAL_REPORT);
        bytes32 nonce = keccak256("prior sealed report");
        bytes32 seal = engine.leakSealHash(second, curator, backer, INITIAL_REPORT, SALT, nonce);
        vm.prank(backer);
        uint256 seq = engine.registerSealedLeak(second, curator, seal);
        reportLeak(second, curator, INITIAL_REPORT, challenger);
        Timetable memory times = engine.round(second).timetable;
        vm.warp(times.commitDeadline);
        vm.prank(curator);
        engine.reveal(second, INITIAL_REPORT, SALT);
        vm.warp(times.proofCutoff - 1);
        vm.prank(backer);
        engine.openSealedLeak(second, curator, backer, INITIAL_REPORT, SALT, nonce);
        complete(second);
        assertEq(engine.seat(second, curator).leakRegistrationSeq, seq);
        assertEq(stakes.rewardBalance(pool, backer), ordinaryLock);
        assertEq(stakes.rewardBalance(pool, challenger), 0);
        vm.prank(backer);
        stakes.claimRewards(pool);
        assertEq(token.balanceOf(backer), ordinaryLock);
        assertEq(token.balanceOf(challenger), 0);
        assertEq(stakes.roundLock(second, curator), 0);
        assertEq(stakes.roundLock(first, curator), ordinaryLock);
        assertEq(budget.entitlement(backer), ordinaryFees);
        assertEq(budget.entitlement(curator), ordinaryFees);
        assertEq(budget.entitlement(challenger), 0);
    }

    function test_coherenceRewardsAndRemainderStayIndependentOfRejectedServicePayment() public {
        uint256 oneSeat = config.relevance.seatSize;
        stake(curator, ordinaryLock - 2 * oneSeat);
        stake(backer, oneSeat);
        stake(challenger, oneSeat);
        (, uint256 roundId) = schedule();
        draw(roundId);
        commitReport(roundId, backer, 0);
        commitReport(roundId, challenger, uint16(REPORT_GRID));
        vote(roundId, 0);
        vm.prank(backer);
        engine.reveal(roundId, 0, SALT);
        vm.prank(challenger);
        engine.reveal(roundId, uint16(REPORT_GRID), SALT);
        uint256 created = token.tokensByRule(ordinaryFees);
        assertGt(created, 0);
        complete(roundId);
        assertEq(budget.totals().entitlements, ordinaryFees);
        collectAcrossRejection();
        uint256 level = appeals.levelReferencing(roundId);
        vm.warp(appeals.level(level).admissionClosesAt);
        gradeAndReward(roundId);
        uint256 smallReward = stakes.rewardBalance(pool, backer);
        uint256 largeReward = stakes.rewardBalance(pool, curator);
        assertGt(smallReward, 0);
        assertGt(largeReward, smallReward);
        assertLt(stakes.poolTokenBalance(pool), config.relevance.roundTargetSize, "Only a rounding remainder");
        assertEq(smallReward + largeReward + stakes.poolTokenBalance(pool), oneSeat + created);
        assertEq(stakes.rewardBalance(pool, challenger), 0);
        assertEq(stakes.stakeOf(pool, challenger).deposited, 0);
        vm.prank(backer);
        stakes.claimRewards(pool);
        assertEq(token.balanceOf(backer), smallReward);
        assertEq(stakes.totals().unclaimedRewards, largeReward);
        assertEq(address(budget).balance, 0);
        assertEq(token.balanceOf(vault), ordinaryLock + created - smallReward);
    }

    function collectAcrossRejection() private {
        address[] memory recipients = new address[](3);
        recipients[0] = backer;
        recipients[1] = challenger;
        recipients[2] = curator;
        vm.prank(backer);
        budget.setReceivingAddress(address(stakes));
        CollectionResult[] memory results = budget.collect(recipients);
        assertEq(uint256(results[0]), uint256(CollectionResult.TransferRejected));
        assertEq(uint256(results[1]), uint256(CollectionResult.Paid));
        assertEq(uint256(results[2]), uint256(CollectionResult.Paid));
        uint256 perSeat = config.relevance.ethFeePerSeatWei;
        assertEq(address(budget).balance, perSeat);
        assertEq(address(stakes).balance, 0);
        assertEq(budget.entitlement(backer), perSeat);
        uint256 beforePayment = backer.balance;
        vm.prank(backer);
        budget.setReceivingAddress(backer);
        budget.collect(recipients);
        assertEq(backer.balance, beforePayment + perSeat);
        assertEq(address(budget).balance, 0);
    }
}
