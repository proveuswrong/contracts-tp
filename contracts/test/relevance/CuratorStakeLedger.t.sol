// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceFixture} from "./RelevanceFixture.sol";
import {TicketOrder} from "../../src/core/relevance/RelevanceTypes.sol";
import {CuratorStakeLedger} from "../../src/core/relevance/CuratorStakeLedger.sol";
import {CuratorStake, StakeStatus} from "../../src/core/relevance/ICuratorStakeLedger.sol";
import {RelevanceRules} from "../../src/core/relevance/RelevanceRules.sol";
import {StakeVault} from "../../src/token/StakeVault.sol";
import {ITransferToken, CheckedTransfer} from "../../src/core/relevance/ITransferToken.sol";

/// A token whose transfer calls report failure through their return value instead of reverting.
contract FalseReturningToken {
    function transfer(address, uint256) external pure returns (bool) {
        return false;
    }

    function transferFrom(address, address, uint256) external pure returns (bool) {
        return false;
    }
}

contract CuratorStakeLedgerTest is RelevanceFixture {
    uint256 internal constant ROUND = 1;

    function drawOneSeat() internal {
        stakes.drawSeats(POOL, ROUND, TicketOrder(0, 1, block.number - 1), 0, 1, 1);
    }

    function test_DepositRejectsAZeroAmountAndAnUnregisteredPool() public {
        vm.expectRevert(CuratorStakeLedger.ZeroAmount.selector);
        stakes.deposit(POOL, 0);
        vm.expectRevert(CuratorStakeLedger.UnknownPool.selector);
        stakes.deposit(UNREGISTERED_POOL, L);
    }

    function test_OnlyTheEngineMovesLockedOrEscrowedTokens() public {
        stake(alice, L);
        vm.expectRevert(CuratorStakeLedger.NotEngine.selector);
        drawOneSeat();
        vm.expectRevert(CuratorStakeLedger.NotEngine.selector);
        stakes.confiscateForLeak(POOL, ROUND, alice, L);
        vm.expectRevert(CuratorStakeLedger.NotEngine.selector);
        stakes.assignCommitteeShare(POOL, ROUND, alice, 1);
        vm.expectRevert(CuratorStakeLedger.NotEngine.selector);
        stakes.creditCommitteeRemainder(POOL, ROUND);
        vm.expectRevert(CuratorStakeLedger.NotEngine.selector);
        stakes.addNewTokens(POOL, ROUND, 0);
    }

    /// A sub-seat deposit holds no ticket, so it takes no ticket slot: slots follow first-ticket order.
    function test_SlotsAreAssignedInFirstTicketOrder() public {
        stake(alice, 1);
        stake(bob, L);
        stake(alice, L - 1);
        vm.roll(block.number + 1);
        uint256 previous = block.number - 1;
        assertEq(stakes.totalTicketsAt(POOL, previous), 2);
        assertEq(stakes.ticketOwnerAt(POOL, 0, previous), bob);
        assertEq(stakes.ticketOwnerAt(POOL, 1, previous), alice);
    }

    function test_WithdrawStopsAtTheUnlockedBalance() public {
        stake(alice, 2 * L);
        vm.roll(block.number + 1);
        vm.prank(address(engine));
        drawOneSeat();
        vm.startPrank(alice);
        vm.expectRevert(CuratorStakeLedger.ExceedsUnlocked.selector);
        stakes.withdraw(POOL, L + 1);
        stakes.withdraw(POOL, L);
        vm.stopPrank();
        assertEq(token.balanceOf(alice), L);
        assertEq(stakes.stakeOf(POOL, alice).locked, L);
    }

    function test_ExitWaitsForRoundLocksAndARejoinGetsANewStakeId() public {
        stake(alice, L);
        uint256 firstStakeId = stakes.stakeOf(POOL, alice).stakeId;
        vm.roll(block.number + 1);
        vm.prank(address(engine));
        drawOneSeat();
        vm.expectRevert(CuratorStakeLedger.LocksOutstanding.selector);
        vm.prank(alice);
        stakes.exit(POOL);
        vm.prank(address(engine));
        stakes.releaseLock(POOL, ROUND, alice);
        vm.prank(alice);
        stakes.exit(POOL);
        assertEq(token.balanceOf(alice), L);
        stake(alice, L);
        assertGt(stakes.stakeOf(POOL, alice).stakeId, firstStakeId);
    }

    function test_ADepositRevertsWhenTheTokenReportsFailureOrHasNoCode() public {
        ITransferToken[2] memory failing =
            [ITransferToken(address(new FalseReturningToken())), ITransferToken(makeAddr("codeless token"))];
        for (uint256 i; i < failing.length; ++i) {
            CuratorStakeLedger ledger =
                new CuratorStakeLedger(new StakeVault(failing[i]), pools, address(engine), 0, controls);
            vm.expectRevert(CheckedTransfer.TokenTransferFailed.selector);
            vm.prank(alice);
            ledger.deposit(POOL, L);
        }
    }

    function test_PoolStakeStopsAtItsRepresentationBound() public {
        stake(alice, RelevanceRules.MAX_POOL_STAKE - 1);
        token.mint(bob, 2);
        vm.startPrank(bob);
        token.approve(address(stakes), 2);
        vm.expectRevert(CuratorStakeLedger.PoolStakeBoundExceeded.selector);
        stakes.deposit(POOL, 2);
        stakes.deposit(POOL, 1);
        vm.stopPrank();
        assertEq(stakes.stakeOf(POOL, bob).deposited, 1);
    }

    function test_AStakeKeepsItsIdentityThroughTopUpsAndPartialWithdrawals() public {
        stake(alice, 2 * L);
        CuratorStake memory opened = stakes.stakeOf(POOL, alice);
        assertEq(opened.joinedAt, block.timestamp);
        stake(bob, L);
        assertNotEq(opened.stakeId, stakes.stakeOf(POOL, bob).stakeId);
        vm.warp(block.timestamp + 1 days);
        stake(alice, L);
        vm.prank(alice);
        stakes.withdraw(POOL, L);
        CuratorStake memory later = stakes.stakeOf(POOL, alice);
        assertEq(later.stakeId, opened.stakeId);
        assertEq(later.joinedAt, opened.joinedAt);
        assertEq(uint8(later.status), uint8(StakeStatus.Active));
        assertEq(later.deposited, 2 * L);
        assertEq(stakes.stakeOf(POOL + 1, alice).deposited, 0);
        assertEq(token.balanceOf(alice), L);
    }

    function test_EtherNeverBacksASeat() public {
        vm.deal(alice, L);
        vm.prank(alice);
        (bool accepted,) = address(stakes).call{value: L}("");
        assertFalse(accepted);
        assertEq(stakes.ticketsAt(POOL, alice, block.number), 0);
        stake(alice, L);
        assertEq(stakes.ticketsAt(POOL, alice, block.number), 1);
    }
}
