// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceFixture} from "./RelevanceFixture.sol";
import {ScheduleState} from "../../src/core/relevance/IOrdinaryRoundScheduler.sol";
import {OrdinaryRoundScheduler} from "../../src/core/relevance/OrdinaryRoundScheduler.sol";
import {RoundStatus} from "../../src/core/relevance/RelevanceTypes.sol";
import {RelevanceRules} from "../../src/core/relevance/RelevanceRules.sol";

contract OrdinaryRoundSchedulerTest is RelevanceFixture {
    uint256 internal constant OTHER = 9;
    uint256 internal constant EARLIER_ID = 8;

    function post(uint256 itemId) internal {
        subject.post(scheduler, POOL, itemId, 1);
    }

    function stateOf(uint256 itemId) internal view returns (ScheduleState state) {
        (state,) = scheduler.nextRelevanceRoundAt(POOL, itemId);
    }

    function test_DueTiesBreakByItemIdAndAnUnfundedReservationStopsTheSweep() public {
        fund(oneReservation());
        post(OTHER);
        post(EARLIER_ID);
        assertEq(scheduler.processDue(POOL, 5), 1);
        assertTrue(scheduler.activeOrdinaryRound(POOL, EARLIER_ID) != 0);
        assertEq(scheduler.activeOrdinaryRound(POOL, OTHER), 0);
        (bool exists, uint256 head,) = scheduler.dueHead(POOL);
        assertTrue(exists);
        assertEq(head, OTHER);
        assertTrue(budget.budget(POOL).pausedForInsufficientFunds);
    }

    function test_AnItemWhoseHoldEndedLaterYieldsToAnEarlierDueItem() public {
        fund(oneReservation());
        uint64 start = uint64(block.timestamp);
        uint64 otherPostedAt = start + 25;
        uint64 holdEligibleAt = otherPostedAt + 15;
        post(ITEM);
        appeals.setHold(POOL, ITEM, false, holdEligibleAt);
        vm.warp(otherPostedAt);
        post(OTHER);
        vm.warp(holdEligibleAt + 1);
        scheduler.processDue(POOL, 5);
        assertTrue(scheduler.activeOrdinaryRound(POOL, OTHER) != 0);
        assertEq(scheduler.activeOrdinaryRound(POOL, ITEM), 0);
    }

    function test_AHeldItemKeepsItsDueOrderWithoutAWake() public {
        fund(oneReservation());
        uint64 start = uint64(block.timestamp);
        post(ITEM);
        appeals.setHold(POOL, ITEM, true, 0);
        scheduler.processDue(POOL, 1);
        uint64 cleared = start + 1 days;
        appeals.setHold(POOL, ITEM, false, cleared + CADENCE);
        vm.warp(cleared + CADENCE + 1 hours);
        post(OTHER);
        vm.warp(cleared + CADENCE + 2 hours);
        scheduler.processDue(POOL, 5);
        assertTrue(scheduler.activeOrdinaryRound(POOL, ITEM) != 0);
        assertEq(scheduler.activeOrdinaryRound(POOL, OTHER), 0);
    }

    /// FP: an item due on day 7 whose appeal chain clears on day 10 resumes on day 17.
    function test_HoldEndingOnDayTenResumesOnDaySeventeen() public {
        fund(1 ether);
        stake(alice, L);
        uint256 roundId = openAndDraft();
        commitAs(roundId, alice, MID);
        toReveal(roundId);
        revealAs(roundId, alice, MID);
        toProofCutoff(roundId);
        appeals.setHold(POOL, ITEM, true, 0);
        engine.complete(roundId);
        uint64 dayZero = uint64(block.timestamp);
        vm.warp(dayZero + CADENCE);
        scheduler.processDue(POOL, 1);
        assertEq(uint8(stateOf(ITEM)), uint8(ScheduleState.AwaitingHold));
        uint64 cleared = dayZero + 10 days;
        appeals.setHold(POOL, ITEM, false, cleared + CADENCE);
        vm.warp(cleared);
        (ScheduleState state, uint64 at) = scheduler.nextRelevanceRoundAt(POOL, ITEM);
        assertEq(uint8(state), uint8(ScheduleState.Queued));
        assertEq(at, dayZero + 17 days);
        vm.warp(dayZero + 17 days - 1);
        assertEq(scheduler.processDue(POOL, 1), 0);
        vm.warp(dayZero + 17 days);
        assertEq(scheduler.processDue(POOL, 1), 1);
    }

    function test_IneligibleItemGoesDormantUntilWokenOrRevised() public {
        fund(1 ether);
        post(ITEM);
        subject.setEligible(POOL, ITEM, false);
        assertEq(scheduler.processDue(POOL, 1), 0);
        assertEq(uint8(stateOf(ITEM)), uint8(ScheduleState.Dormant));
        assertFalse(scheduler.wake(POOL, ITEM));
        post(ITEM);
        assertEq(uint8(stateOf(ITEM)), uint8(ScheduleState.Queued));
        subject.setEligible(POOL, ITEM, false);
        scheduler.processDue(POOL, 1);
        subject.setEligible(POOL, ITEM, true);
        assertTrue(scheduler.wake(POOL, ITEM));
        assertEq(scheduler.processDue(POOL, 1), 1);
    }

    function test_ResumedItemReentersAtItsKeptDueTimeAheadOfALaterItem() public {
        fund(oneReservation());
        uint64 start = uint64(block.timestamp);
        post(ITEM);
        subject.setEligible(POOL, ITEM, false);
        scheduler.processDue(POOL, 1);
        vm.warp(start + 1);
        post(OTHER);
        subject.resume(scheduler, POOL, ITEM);
        (ScheduleState state, uint64 at) = scheduler.nextRelevanceRoundAt(POOL, ITEM);
        assertEq(uint8(state), uint8(ScheduleState.Queued));
        assertEq(at, start);
        scheduler.processDue(POOL, 5);
        assertTrue(scheduler.activeOrdinaryRound(POOL, ITEM) != 0);
        assertEq(scheduler.activeOrdinaryRound(POOL, OTHER), 0);
    }

    function test_AmendmentOfAQueuedItemKeepsItsDueTime() public {
        fund(1 ether);
        stake(alice, L);
        uint256 roundId = openAndDraft();
        commitAs(roundId, alice, MID);
        toReveal(roundId);
        revealAs(roundId, alice, MID);
        toProofCutoff(roundId);
        engine.complete(roundId);
        (ScheduleState state, uint64 due) = scheduler.nextRelevanceRoundAt(POOL, ITEM);
        assertEq(uint8(state), uint8(ScheduleState.Queued));
        vm.warp(block.timestamp + 1 days);
        subject.post(scheduler, POOL, ITEM, 2);
        (, uint64 kept) = scheduler.nextRelevanceRoundAt(POOL, ITEM);
        assertEq(kept, due);
    }

    function test_FailedAttemptRequeuesOneCadenceAfterItsCompletion() public {
        fund(1 ether);
        uint256 roundId = openAndDraft();
        assertEq(uint8(engine.round(roundId).status), uint8(RoundStatus.Cancelled));
        (ScheduleState state, uint64 at) = scheduler.nextRelevanceRoundAt(POOL, ITEM);
        assertEq(uint8(state), uint8(ScheduleState.Queued));
        assertEq(at, block.timestamp + CADENCE);
    }

    function test_ExitedItemLeavesTheQueueAndIsNeverRequeued() public {
        fund(1 ether);
        post(ITEM);
        subject.exit(scheduler, POOL, ITEM);
        assertTrue(scheduler.itemExited(POOL, ITEM));
        (bool exists,,) = scheduler.dueHead(POOL);
        assertFalse(exists);
        post(ITEM);
        assertFalse(scheduler.wake(POOL, ITEM));
        assertEq(scheduler.processDue(POOL, 1), 0);
    }

    function test_OnlyTheWiredSubjectAndEngineReportLifecycleEvents() public {
        vm.expectRevert(OrdinaryRoundScheduler.NotSubject.selector);
        scheduler.onRevisionAwaitingAssessment(POOL, ITEM);
        vm.expectRevert(OrdinaryRoundScheduler.NotSubject.selector);
        scheduler.onItemExitedByClosureOrWithdrawal(POOL, ITEM);
        vm.expectRevert(OrdinaryRoundScheduler.NotSubject.selector);
        scheduler.onItemResumedOrdinaryEligibility(POOL, ITEM);
        vm.expectRevert(OrdinaryRoundScheduler.NotEngine.selector);
        scheduler.onOrdinaryRoundCompleted(POOL, ITEM, 1, true);
    }

    function test_AHeldItemDoesNotBlockTheItemsDueBehindIt() public {
        fund(oneReservation());
        post(ITEM);
        appeals.setHold(POOL, ITEM, true, 0);
        vm.warp(block.timestamp + 1);
        post(OTHER);
        assertEq(scheduler.processDue(POOL, 2), 1);
        assertNotEq(scheduler.activeOrdinaryRound(POOL, OTHER), 0);
        assertEq(uint8(stateOf(ITEM)), uint8(ScheduleState.AwaitingHold));
    }
}
