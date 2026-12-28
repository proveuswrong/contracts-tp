// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceFixture} from "./RelevanceFixture.sol";
import {CuratorStakeLedger} from "../../src/core/relevance/CuratorStakeLedger.sol";

contract CuratorStakeLedgerTest is RelevanceFixture {
    uint256 internal constant ROUND = 1;

    function test_DepositRejectsAZeroAmountAndAnUnregisteredPool() public {
        vm.expectRevert(CuratorStakeLedger.ZeroAmount.selector);
        stakes.deposit(POOL, 0);
        vm.expectRevert(CuratorStakeLedger.UnknownPool.selector);
        stakes.deposit(UNREGISTERED_POOL, L);
    }

    function test_OnlyTheEngineMovesLockedOrEscrowedTokens() public {
        stake(alice, L);
        vm.expectRevert(CuratorStakeLedger.NotEngine.selector);
        stakes.lockSeat(POOL, ROUND, alice, L);
        vm.expectRevert(CuratorStakeLedger.NotEngine.selector);
        stakes.confiscateForLeak(POOL, ROUND, alice, L);
        vm.expectRevert(CuratorStakeLedger.NotEngine.selector);
        stakes.assignCoherenceReward(POOL, ROUND, alice, 1);
        vm.expectRevert(CuratorStakeLedger.NotEngine.selector);
        stakes.creditCommitteeRemainder(POOL, ROUND);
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
}
