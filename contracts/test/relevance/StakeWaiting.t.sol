// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceFixture} from "./RelevanceFixture.sol";
import {CuratorStakeLedger} from "../../src/core/relevance/CuratorStakeLedger.sol";
import {ICuratorStakeLedger} from "../../src/core/relevance/ICuratorStakeLedger.sol";
import {RoundStatus} from "../../src/core/relevance/RelevanceTypes.sol";
import {ITransferToken} from "../../src/core/relevance/ITransferToken.sol";
import {RelevanceRules} from "../../src/core/relevance/RelevanceRules.sol";
import {WaitingDeposit, WaitingStake} from "../../src/core/relevance/WaitingStake.sol";

contract StakeWaitingTest is RelevanceFixture {
    uint256 internal constant WAIT = 7 days;
    uint256 internal constant EVERY_DEPOSIT = WaitingStake.MAX_DEPOSITS;

    function stakeWaitSeconds() internal pure override returns (uint256) {
        return WAIT;
    }

    function activate(address curator) internal {
        stakes.activate(POOL, curator, EVERY_DEPOSIT);
    }

    function tickets(address curator) internal view returns (uint256) {
        return stakes.ticketsAt(POOL, curator, block.number);
    }

    function test_ADepositGivesNoTicketUntilItHasWaited() public {
        stake(alice, 2 * L);
        uint256 countsFrom = block.timestamp + WAIT;
        assertEq(tickets(alice), 0);
        vm.warp(countsFrom - 1);
        vm.expectRevert(CuratorStakeLedger.NothingToActivate.selector);
        activate(alice);
        vm.warp(countsFrom);
        vm.expectEmit(address(stakes));
        emit ICuratorStakeLedger.StakeActivated(POOL, alice, stakes.stakeOf(POOL, alice).stakeId, 2 * L);
        vm.prank(bob);
        activate(alice);
        assertEq(tickets(alice), 2);
        assertEq(stakes.stakeOf(POOL, alice).waiting, 0);
    }

    function test_EachDepositWaitsOnItsOwn() public {
        stake(alice, L);
        vm.warp(block.timestamp + 1 days);
        stake(alice, 3 * L);
        WaitingDeposit[] memory waiting = stakes.waitingDeposits(POOL, alice);
        assertEq(waiting.length, 2);
        assertEq(waiting[1].countsFrom - waiting[0].countsFrom, 1 days);
        vm.warp(waiting[0].countsFrom);
        activate(alice);
        assertEq(tickets(alice), 1);
        assertEq(stakes.stakeOf(POOL, alice).waiting, 3 * L);
        vm.warp(waiting[1].countsFrom);
        activate(alice);
        assertEq(tickets(alice), 4);
        assertEq(stakes.waitingDeposits(POOL, alice).length, 0);
    }

    function test_ActivationStopsAtItsNumberOfDeposits() public {
        stake(alice, L);
        stake(alice, L);
        vm.warp(block.timestamp + WAIT);
        stakes.activate(POOL, alice, 1);
        assertEq(tickets(alice), 1);
        stakes.activate(POOL, alice, 1);
        assertEq(tickets(alice), 2);
    }

    function test_ManySmallDepositsCannotMakeALeakPenaltyTooExpensive() public {
        stake(alice, TARGET * L);
        vm.warp(block.timestamp + WAIT);
        activate(alice);
        fund(1 ether);
        uint256 roundId = openAndDraft();
        uint256 deposits = 10 * WaitingStake.MAX_DEPOSITS;
        for (uint256 i; i < deposits; ++i) {
            vm.warp(block.timestamp + 1);
            stake(alice, 1);
        }
        WaitingDeposit[] memory waiting = stakes.waitingDeposits(POOL, alice);
        assertEq(waiting.length, WaitingStake.MAX_DEPOSITS);
        assertEq(waiting[waiting.length - 1].countsFrom, block.timestamp + WAIT);
        commitAs(roundId, alice, MID);
        reportLeak(roundId, alice, MID, reporter);
        assertEq(stakes.stakeOf(POOL, alice).deposited, 0);
        assertEq(stakes.leakEscrow(roundId, alice), TARGET * L + deposits);
    }

    function test_AWaitLongerThanAnyDurationIsRefused() public {
        ITransferToken sameToken = stakes.token();
        vm.expectRevert(CuratorStakeLedger.WaitTooLong.selector);
        new CuratorStakeLedger(sameToken, pools, address(engine), RelevanceRules.MAX_DURATION_SECONDS + 1, controls);
    }

    function test_AWithdrawalTakesTheNewestWaitingStakeFirst() public {
        stake(alice, 2 * L);
        vm.warp(block.timestamp + WAIT);
        activate(alice);
        stake(alice, L);
        uint256 olderCountsFrom = block.timestamp + WAIT;
        vm.warp(block.timestamp + 1 days);
        stake(alice, 2 * L);
        vm.startPrank(alice);
        stakes.withdraw(POOL, 2 * L + L / 2);
        assertEq(tickets(alice), 2);
        assertEq(stakes.waitingDeposits(POOL, alice).length, 1);
        assertEq(stakes.waitingDeposits(POOL, alice)[0].countsFrom, olderCountsFrom);
        assertEq(stakes.stakeOf(POOL, alice).waiting, L / 2);
        stakes.withdraw(POOL, L);
        vm.stopPrank();
        assertEq(tickets(alice), 1);
        assertEq(stakes.stakeOf(POOL, alice).waiting, 0);
        assertEq(stakes.waitingDeposits(POOL, alice).length, 0);
        assertEq(token.balanceOf(alice), 3 * L + L / 2);
    }

    function test_AnExitReturnsWaitingStakeAndARejoinWaitsAgain() public {
        stake(alice, 2 * L);
        vm.prank(alice);
        stakes.exit(POOL);
        assertEq(token.balanceOf(alice), 2 * L);
        vm.warp(block.timestamp + WAIT);
        stake(alice, L);
        vm.expectRevert(CuratorStakeLedger.NothingToActivate.selector);
        activate(alice);
        vm.warp(block.timestamp + WAIT);
        activate(alice);
        assertEq(tickets(alice), 1);
    }

    function test_WaitingStakeBacksNoSeat() public {
        stake(alice, L);
        vm.warp(block.timestamp + WAIT);
        activate(alice);
        fund(1 ether);
        uint256 roundId = openIn(POOL, ITEM);
        vm.prank(alice);
        stakes.withdraw(POOL, L);
        stake(alice, TARGET * L);
        draftNow(roundId);
        assertEq(uint8(engine.round(roundId).status), uint8(RoundStatus.Cancelled));
        assertEq(stakes.stakeOf(POOL, alice).locked, 0);
    }

    function test_ALeakPenaltyAlsoTakesWaitingStake() public {
        stake(alice, TARGET * L);
        vm.warp(block.timestamp + WAIT);
        activate(alice);
        fund(1 ether);
        uint256 roundId = openAndDraft();
        uint256 penalty = LEAK_MULTIPLIER * TARGET * L;
        stake(alice, penalty + L);
        commitAs(roundId, alice, MID);
        reportLeak(roundId, alice, MID, reporter);
        assertEq(stakes.stakeOf(POOL, alice).waiting, L);
        assertEq(stakes.roundLock(roundId, alice), TARGET * L);
        assertEq(stakes.leakEscrow(roundId, alice), penalty);
    }
}
