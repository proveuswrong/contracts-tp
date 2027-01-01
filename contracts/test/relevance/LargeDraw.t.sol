// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Vm} from "forge-std/Vm.sol";
import {RelevanceFixture} from "./RelevanceFixture.sol";
import {RelevanceParams} from "../../src/core/PoolTypes.sol";
import {RelevanceEngine} from "../../src/core/relevance/RelevanceEngine.sol";
import {RelevanceRules} from "../../src/core/relevance/RelevanceRules.sol";
import {IRelevanceEngine} from "../../src/core/relevance/IRelevanceEngine.sol";
import {CancelReason, RoundStatus, RoundView} from "../../src/core/relevance/RelevanceTypes.sol";

contract LargeDrawTest is RelevanceFixture {
    uint256 internal constant STEPS = RelevanceRules.DRAW_STEPS_PER_CALL;
    uint32 internal constant SEATS = 240;
    uint256 internal constant ARBITRUM_CALL_GAS = 32_000_000;
    uint256 internal constant FIRST_CURATOR = 0x10000;

    function curator(uint256 i) internal pure returns (address) {
        return address(uint160(FIRST_CURATOR + i));
    }

    function openLarge(uint256 curators, uint256 seatsEach, uint32 planned) internal returns (uint256 roundId) {
        RelevanceParams memory p = params();
        p.roundTargetSize = planned;
        pools.set(POOL, p);
        for (uint256 i; i < curators; ++i) {
            stake(curator(i), seatsEach * L);
        }
        uint256 topUp = 1000 ether;
        vm.deal(address(this), topUp);
        fund(topUp);
        roundId = openIn(POOL, ITEM);
        vm.roll(block.number + 1);
    }

    function drawToTheEnd(uint256 roundId) internal returns (uint256 calls, uint256 dearestCall) {
        while (engine.round(roundId).status == RoundStatus.Scheduled) {
            vm.cool(address(engine));
            vm.cool(address(stakes));
            uint256 before = gasleft();
            engine.draft(roundId);
            uint256 used = before - gasleft();
            if (used > dearestCall) dearestCall = used;
            ++calls;
        }
    }

    function ceilDiv(uint256 a, uint256 b) internal pure returns (uint256) {
        return (a + b - 1) / b;
    }

    function ticketsVisited(Vm.Log[] memory logs) internal pure returns (uint256 visited) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != IRelevanceEngine.RoundDrafted.selector) continue;
            (,, visited,,,) = abi.decode(logs[i].data, (bytes32, uint64, uint256, uint64, uint64, uint64));
        }
    }

    function test_ALargeJuryIsDrawnOverSeveralCallsWithoutRepeatingATicket() public {
        uint256 roundId = openLarge(SEATS + STEPS, 1, SEATS);
        vm.expectEmit(address(engine));
        emit IRelevanceEngine.DrawContinues(roundId, STEPS, uint64(STEPS));
        engine.draft(roundId);
        assertEq(uint8(engine.round(roundId).status), uint8(RoundStatus.Scheduled));
        vm.expectRevert(RelevanceEngine.WrongStatus.selector);
        engine.commit(roundId, keccak256("early"));

        vm.recordLogs();
        (uint256 calls, uint256 dearestCall) = drawToTheEnd(roundId);
        assertEq(ticketsVisited(vm.getRecordedLogs()), SEATS);
        assertLt(dearestCall, ARBITRUM_CALL_GAS);
        assertEq(calls, (SEATS - 1) / STEPS);
        assertEq(engine.round(roundId).drawnSeats, SEATS);
        address[] memory drafted = engine.draftedCurators(roundId);
        assertEq(drafted.length, SEATS);
        for (uint256 i; i < drafted.length; ++i) {
            assertEq(engine.seat(roundId, drafted[i]).seats, 1);
            assertEq(stakes.stakeOf(POOL, drafted[i]).locked, L);
        }
        vm.expectRevert(RelevanceEngine.WrongStatus.selector);
        engine.draft(roundId);
    }

    function test_LeavingBetweenCallsChangesNoSeatAlreadyDrawn() public {
        uint256 curators = SEATS + STEPS;
        uint256 roundId = openLarge(curators, 1, SEATS);
        engine.draft(roundId);
        address[] memory first = engine.draftedCurators(roundId);
        assertEq(first.length, STEPS);
        address leaver;
        for (uint256 i; leaver == address(0); ++i) {
            if (engine.seat(roundId, curator(i)).seats == 0) leaver = curator(i);
        }
        vm.prank(leaver);
        stakes.exit(POOL);
        drawToTheEnd(roundId);
        address[] memory all = engine.draftedCurators(roundId);
        assertEq(all.length, SEATS);
        for (uint256 i; i < first.length; ++i) {
            assertEq(all[i], first[i]);
        }
        assertEq(engine.seat(roundId, leaver).seats, 0);
    }

    function test_AStartedDrawOutlivesItsRandomnessAndItsItem() public {
        uint256 roundId = openLarge(SEATS, 1, SEATS);
        engine.draft(roundId);
        uint256 beyondBlockhashes = 300;
        vm.roll(block.number + beyondBlockhashes);
        skip(RANDOMNESS_DEADLINE);
        subject.exit(scheduler, POOL, ITEM);
        drawToTheEnd(roundId);
        assertEq(engine.round(roundId).drawnSeats, SEATS);
    }

    function test_AFailedLargeDrawReturnsEveryLockBeforeItIsCancelled() public {
        uint256 curators = 2 * SEATS;
        uint256 roundId = openLarge(curators, 1, SEATS);
        uint256 staying = SEATS - 1;
        for (uint256 i = staying; i < curators; ++i) {
            vm.prank(curator(i));
            stakes.exit(POOL);
        }
        (uint256 calls, uint256 dearestCall) = drawToTheEnd(roundId);
        RoundView memory r = engine.round(roundId);
        assertEq(uint8(r.cancelReason), uint8(CancelReason.DraftCapExhausted));
        uint256 callsThatVisit = ceilDiv(curators, STEPS);
        uint256 callsThatReturn = ceilDiv(staying, STEPS);
        assertEq(calls, callsThatVisit + callsThatReturn - 1, "the last visit already returns locks");
        assertLt(dearestCall, ARBITRUM_CALL_GAS);
        assertEq(stakes.totals().locked, 0);
        assertEq(budget.budget(POOL).reservedWei, 0);
    }
}
