// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceFixture} from "./RelevanceFixture.sol";
import {PoolBudgetLedger} from "../../src/core/relevance/PoolBudgetLedger.sol";
import {IPoolBudgetCredit} from "../../src/core/interfaces/IPoolBudgetCredit.sol";
import {CollectionResult, IPoolBudgetLedger} from "../../src/core/relevance/IPoolBudgetLedger.sol";
import {PullPayment} from "../../src/core/PullPayment.sol";

/// Receiver that burns every unit of gas it is given.
contract GasBurner {
    receive() external payable {
        while (true) {}
    }
}

/// Receiver that tries to collect another owner's entitlement while being paid.
contract ReentrantCollector {
    PoolBudgetLedger internal immutable ledger;
    address internal immutable victim;

    constructor(PoolBudgetLedger ledger_, address victim_) {
        ledger = ledger_;
        victim = victim_;
    }

    receive() external payable {
        address[] memory owners = new address[](1);
        owners[0] = victim;
        ledger.collect(owners);
    }
}

contract PoolBudgetLedgerTest is RelevanceFixture {
    uint256 internal constant BATCH_GAS = 3_000_000;
    uint256 internal constant JURY = 1;
    uint256 internal constant ROUND = 1;
    uint256 internal constant BELOW_CAPPED_COLLECTION_GAS = PullPayment.RECEIVER_CALL_GAS;

    function test_CreditRejectsZeroValueAndAnUnregisteredPool() public {
        vm.expectRevert(PoolBudgetLedger.ZeroAmount.selector);
        budget.credit(POOL, IPoolBudgetCredit.Inflow.TopUp);
        vm.expectRevert(PoolBudgetLedger.UnknownPool.selector);
        budget.credit{value: 1}(UNREGISTERED_POOL, IPoolBudgetCredit.Inflow.TopUp);
    }

    function test_OnlyTheEngineOrAppealModuleMovesReservedOrEarnedEth() public {
        fund(1 ether);
        vm.expectRevert(PoolBudgetLedger.NotEngine.selector);
        budget.reserveOrdinary(POOL, JURY, 1);
        vm.expectRevert(PoolBudgetLedger.NotEngine.selector);
        budget.reserveUpTo(POOL, JURY, 1);
        vm.expectRevert(PoolBudgetLedger.NotEngine.selector);
        budget.payCuratorTax(JURY, 0);
        vm.expectRevert(PoolBudgetLedger.NotEngine.selector);
        budget.earnFromReservation(JURY, ROUND, 1);
        vm.expectRevert(PoolBudgetLedger.NotEngine.selector);
        budget.assignFee(ROUND, alice, alice, 1);
        vm.expectRevert(PoolBudgetLedger.NotAppeals.selector);
        budget.receiveContestFeeShare{value: 1}(ROUND);
    }

    /// One issued round paying alice, bob and carol one fee each.
    function threeEntitlements() internal {
        stake(alice, L);
        stake(bob, L);
        stake(carol, L);
        fund(1 ether);
        uint256 roundId = openAndDraft();
        address[] memory curators = new address[](3);
        curators[0] = alice;
        curators[1] = bob;
        curators[2] = carol;
        for (uint256 i; i < curators.length; ++i) {
            commitAs(roundId, curators[i], MID);
        }
        toReveal(roundId);
        for (uint256 i; i < curators.length; ++i) {
            revealAs(roundId, curators[i], MID);
        }
        toProofCutoff(roundId);
        engine.complete(roundId);
        engine.settleSeats(roundId, curators);
    }

    function test_AnOwnerInAMultiEntryBatchIsCappedSoLaterEntriesStillCollect() public {
        threeEntitlements();
        address burner = address(new GasBurner());
        vm.prank(bob);
        budget.setReceivingAddress(burner);
        address[] memory owners = new address[](3);
        owners[0] = alice;
        owners[1] = bob;
        owners[2] = carol;
        vm.prank(bob);
        CollectionResult[] memory results = budget.collect{gas: BATCH_GAS}(owners);
        assertEq(uint8(results[0]), uint8(CollectionResult.Paid));
        assertEq(uint8(results[1]), uint8(CollectionResult.TransferRejected));
        assertEq(uint8(results[2]), uint8(CollectionResult.Paid));
        assertEq(carol.balance, FEE);
        assertEq(budget.entitlement(bob), FEE);
    }

    function test_APauseClearsOnlyWhenCreditsCoverOneReservation() public {
        uint256 required = oneReservation();
        fund(required - 2);
        vm.prank(address(engine));
        assertFalse(budget.reserveOrdinary(POOL, JURY, required));
        assertTrue(budget.budget(POOL).pausedForInsufficientFunds);
        fund(1);
        assertTrue(budget.budget(POOL).pausedForInsufficientFunds);
        vm.expectEmit(address(budget));
        emit IPoolBudgetLedger.FundingPauseCleared(POOL);
        fund(1);
        assertFalse(budget.budget(POOL).pausedForInsufficientFunds);
    }

    function test_ReserveUpToTakesOnlyTheUnencumberedBudgetAndOncePerJury() public {
        uint256 available = FEE;
        fund(available);
        vm.startPrank(address(engine));
        assertEq(budget.reserveUpTo(POOL, JURY, 2 * available), available);
        vm.expectRevert(PoolBudgetLedger.ReservationExists.selector);
        budget.reserveUpTo(POOL, JURY, 0);
        vm.stopPrank();
        (uint256 poolId, uint256 amount) = budget.reservation(JURY);
        assertEq(poolId, POOL);
        assertEq(amount, available);
        assertEq(budget.budget(POOL).unencumberedWei, 0);
    }

    function test_ACappedCollectionWithTooLittleGasRevertsAndKeepsTheEntitlement() public {
        threeEntitlements();
        vm.prank(dave);
        vm.expectRevert(PullPayment.InsufficientCollectionGas.selector);
        budget.collect{gas: BELOW_CAPPED_COLLECTION_GAS}(one(alice));
        assertEq(budget.entitlement(alice), FEE);
    }

    function test_AReceiverReenteringCollectionIsRejectedAndNothingIsPaidTwice() public {
        threeEntitlements();
        address collector = address(new ReentrantCollector(budget, bob));
        vm.prank(alice);
        budget.setReceivingAddress(collector);
        vm.prank(alice);
        CollectionResult[] memory results = budget.collect(one(alice));
        assertEq(uint8(results[0]), uint8(CollectionResult.TransferRejected));
        assertEq(budget.entitlement(alice), FEE);
        assertEq(budget.entitlement(bob), FEE);
        assertEq(collector.balance, 0);
    }

    function test_AnyAccountMaySponsorAPoolRepeatedly() public {
        uint256 topUp = 1 ether;
        address[3] memory sponsors = [alice, bob, alice];
        for (uint256 i; i < sponsors.length; ++i) {
            vm.deal(sponsors[i], topUp);
            vm.prank(sponsors[i]);
            budget.credit{value: topUp}(POOL, IPoolBudgetCredit.Inflow.TopUp);
            assertEq(budget.entitlement(sponsors[i]), 0);
        }
        assertEq(budget.budget(POOL).unencumberedWei, sponsors.length * topUp);
    }

    function test_DebitTimesFollowReservationsAndIssuedFees() public {
        fund(1 ether);
        vm.startPrank(address(engine));
        uint256 reservedAt = 100;
        vm.warp(reservedAt);
        budget.reserveOrdinary(POOL, JURY, FEE);
        assertEq(budget.budget(POOL).lastDebitedAt, reservedAt);
        uint256 earnedAt = 2 * reservedAt;
        vm.warp(earnedAt);
        budget.earnFromReservation(JURY, ROUND, FEE);
        assertEq(budget.budget(POOL).lastDebitedAt, earnedAt);
    }

    function test_AReservationIsReleasedOnce() public {
        uint256 funded = 1 ether;
        fund(funded);
        vm.startPrank(address(engine));
        budget.reserveOrdinary(POOL, JURY, FEE);
        budget.reserveOrdinary(POOL, JURY + 1, FEE);
        assertEq(budget.releaseReservation(JURY), FEE);
        assertEq(budget.releaseReservation(JURY), 0);
        assertEq(budget.budget(POOL).reservedWei, FEE);
        assertEq(budget.budget(POOL).unencumberedWei, funded - FEE);
    }

    function test_AReceiverCollectsOddWeiAmountsForEveryFeeUntilReplaced() public {
        uint256 oddFee = 1 gwei + 7;
        uint256 feesEach = 2;
        address[2] memory receivers = [bob, carol];
        fund(1 ether);
        vm.prank(bob);
        budget.setReceivingAddress(address(this));
        for (uint256 i; i < receivers.length; ++i) {
            vm.prank(alice);
            budget.setReceivingAddress(receivers[i]);
            for (uint256 j; j < feesEach; ++j) {
                uint256 id = i * feesEach + j;
                vm.startPrank(address(engine));
                budget.reserveOrdinary(POOL, id, oddFee);
                budget.earnFromReservation(id, id, oddFee);
                budget.assignFee(id, alice, alice, oddFee);
                vm.stopPrank();
                vm.prank(bob);
                budget.collect(one(alice));
            }
            assertEq(receivers[i].balance, feesEach * oddFee);
        }
        assertEq(budget.entitlement(alice), 0);
        assertEq(budget.entitlement(bob), 0);
    }
}
