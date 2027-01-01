// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceFixture} from "./RelevanceFixture.sol";
import {PoolBudgetLedger} from "../../src/core/relevance/PoolBudgetLedger.sol";
import {SponsorFund} from "../../src/core/relevance/SponsorFund.sol";
import {EthTotals} from "../../src/core/relevance/IPoolBudgetLedger.sol";
import {IPoolBudgetCredit} from "../../src/core/interfaces/IPoolBudgetCredit.sol";

contract SponsorWithdrawalsTest is RelevanceFixture {
    enum Action {
        Sponsor,
        EarnFees,
        Reserve,
        SpendAndRelease,
        Leave
    }

    uint256 internal constant ROUND = 1;
    uint256 internal constant NOTICE = 7 days;
    uint256 internal constant WINDOW = 7 days;
    uint256 internal nextJury = 1;

    function sponsor(address who, uint256 amount) internal {
        vm.deal(who, amount);
        vm.prank(who);
        budget.credit{value: amount}(POOL, IPoolBudgetCredit.Inflow.TopUp);
    }

    function earnFees(uint256 amount) internal {
        vm.deal(address(this), amount);
        budget.credit{value: amount}(POOL, IPoolBudgetCredit.Inflow.ChallengeTax);
    }

    function reserve(uint256 amount) internal returns (uint256 jury) {
        jury = nextJury++;
        vm.prank(address(engine));
        assertTrue(budget.reserveOrdinary(POOL, jury, amount));
    }

    function spend(uint256 jury, uint256 amount) internal {
        vm.prank(address(engine));
        budget.earnFromReservation(jury, ROUND, amount);
    }

    function release(uint256 jury) internal {
        vm.prank(address(engine));
        budget.releaseReservation(jury);
    }

    function giveNotice(address who) internal {
        uint256 shares = budget.sponsorship(POOL, who).shares;
        vm.prank(who);
        budget.giveSponsorNotice(POOL, shares);
    }

    function withdraw(address who) internal returns (uint256) {
        vm.prank(who);
        return budget.withdrawSponsorship(POOL, who);
    }

    function leave(address who) internal returns (uint256) {
        giveNotice(who);
        skip(NOTICE);
        return withdraw(who);
    }

    function checkConservation() internal view {
        EthTotals memory e = budget.totals();
        assertEq(address(budget).balance, e.received - e.paid - e.randomness);
        assertEq(e.unencumbered, budget.budget(POOL).unencumberedWei);
        (uint256 free, uint256 reserved,) = budget.sponsorFund(POOL);
        assertLe(free, e.unencumbered);
        assertLe(reserved, e.reserved);
    }

    function test_RoundsSpendFeesFirstThenCostEverySponsorTheSameProportion() public {
        sponsor(alice, 3 ether);
        sponsor(bob, 1 ether);
        earnFees(1 ether);
        spend(reserve(1 ether), 1 ether);
        assertEq(budget.sponsorship(POOL, alice).withdrawableWei, 3 ether);

        spend(reserve(2 ether), 2 ether);
        assertEq(budget.sponsorship(POOL, alice).withdrawableWei, 1.5 ether);
        assertEq(budget.sponsorship(POOL, bob).withdrawableWei, 0.5 ether);

        earnFees(5 ether);
        assertEq(leave(alice), 1.5 ether);
        assertEq(leave(bob), 0.5 ether);
        assertEq(budget.budget(POOL).unencumberedWei, 5 ether);
        checkConservation();
    }

    function test_EtherUnderNoticeKeepsPayingRounds() public {
        sponsor(alice, 2 ether);
        giveNotice(alice);
        spend(reserve(1 ether), 1 ether);
        skip(NOTICE);
        assertEq(withdraw(alice), 1 ether);
        assertEq(alice.balance, 1 ether);
    }

    function test_ANoticeWorksFromTheFullWeekUntilItLapsesAndOnlyOnce() public {
        sponsor(alice, 2 ether);
        vm.startPrank(alice);
        vm.expectRevert(SponsorFund.NoticeNotWithdrawable.selector);
        budget.withdrawSponsorship(POOL, alice);

        uint256 half = budget.sponsorship(POOL, alice).shares / 2;
        budget.giveSponsorNotice(POOL, half);
        assertEq(budget.sponsorNoticeSeconds(), NOTICE);
        skip(NOTICE - 1);
        vm.expectRevert(SponsorFund.NoticeNotWithdrawable.selector);
        budget.withdrawSponsorship(POOL, alice);
        skip(WINDOW + 1);
        vm.expectRevert(SponsorFund.NoticeNotWithdrawable.selector);
        budget.withdrawSponsorship(POOL, alice);

        budget.giveSponsorNotice(POOL, half);
        skip(NOTICE + WINDOW - 1);
        assertEq(budget.withdrawSponsorship(POOL, alice), 1 ether);
        vm.expectRevert(SponsorFund.NoticeNotWithdrawable.selector);
        budget.withdrawSponsorship(POOL, alice);
        vm.stopPrank();
    }

    function test_ACancelledNoticeAndForeignSharesPayNothing() public {
        sponsor(alice, 1 ether);
        giveNotice(alice);
        vm.prank(alice);
        budget.giveSponsorNotice(POOL, 0);
        skip(NOTICE);
        vm.expectRevert(SponsorFund.NoticeNotWithdrawable.selector);
        withdraw(alice);
        vm.prank(bob);
        vm.expectRevert(SponsorFund.ExceedsShares.selector);
        budget.giveSponsorNotice(POOL, 1);
    }

    function test_AReceiverThatRefusesEtherLosesNothing() public {
        sponsor(alice, 1 ether);
        giveNotice(alice);
        skip(NOTICE);
        vm.prank(alice);
        vm.expectRevert(PoolBudgetLedger.WithdrawalRejected.selector);
        budget.withdrawSponsorship(POOL, address(engine));
        assertEq(withdraw(alice), 1 ether);
    }

    function test_ALateSponsorGainsNothingFromAReleasedReservation() public {
        sponsor(alice, 2 ether);
        uint256 jury = reserve(1 ether);
        sponsor(bob, 2 ether);
        release(jury);
        assertEq(budget.sponsorship(POOL, alice).withdrawableWei, 2 ether);
        assertEq(budget.sponsorship(POOL, bob).withdrawableWei, 2 ether);
    }

    function test_ALeavingSponsorKeepsItsPartOfAReservation() public {
        sponsor(alice, 2 ether);
        uint256 jury = reserve(1 ether);
        assertEq(leave(alice), 1 ether);
        sponsor(bob, 3 ether);
        spend(jury, 0.5 ether);
        release(jury);
        assertEq(budget.sponsorship(POOL, alice).withdrawableWei, 0.875 ether);
        assertEq(budget.sponsorship(POOL, bob).withdrawableWei, 2.625 ether);
        checkConservation();
    }

    function test_LeavingAlmostNothingBehindCannotTakeFromALaterPayment() public {
        sponsor(alice, 1 ether);
        uint256 jury = reserve(0.5 ether);
        uint256 shares = budget.sponsorship(POOL, alice).shares;
        vm.startPrank(alice);
        budget.giveSponsorNotice(POOL, shares - 1);
        skip(NOTICE);
        budget.withdrawSponsorship(POOL, alice);
        vm.stopPrank();
        uint256 reserved = 0.5 ether;
        uint256 roundingWei = 2;
        sponsor(bob, reserved);
        release(jury);
        assertApproxEqAbs(budget.sponsorship(POOL, bob).withdrawableWei, reserved, roundingWei);
    }

    function test_EachSponsorKeepsItsPartHoweverOftenTheFundIsNearlySpent() public {
        uint256 cycles = 60;
        uint256 left = 0.001 ether;
        uint256 rounding = 1e6;
        address[3] memory sponsors = [alice, bob, carol];
        uint256[3] memory expected;
        for (uint256 i; i < cycles; ++i) {
            uint256 payer = i % sponsors.length;
            sponsor(sponsors[payer], 1 ether);
            expected[payer] += 1 ether;
            uint256 total = budget.budget(POOL).unencumberedWei;
            spend(reserve(total - left), total - left);
            for (uint256 k; k < sponsors.length; ++k) {
                expected[k] = expected[k] * left / total;
                assertApproxEqAbs(budget.sponsorship(POOL, sponsors[k]).withdrawableWei, expected[k], rounding);
            }
        }
        checkConservation();
    }

    function test_AFormerSponsorPaysAgainCheaplyAfterManyEmptiedFunds() public {
        sponsor(alice, 1 ether);
        uint256 cycles = 300;
        for (uint256 i; i < cycles; ++i) {
            spend(reserve(1 ether), 1 ether);
            sponsor(bob, 1 ether);
        }
        uint256 gasLimit = 400_000;
        hoax(alice, 1 ether);
        budget.credit{value: 1 ether, gas: gasLimit}(POOL, IPoolBudgetCredit.Inflow.TopUp);
        assertEq(budget.sponsorship(POOL, alice).withdrawableWei, 1 ether);
    }

    function test_SponsorsCanPayAgainAfterTheWholeFundWasSpent() public {
        sponsor(alice, 1 ether);
        spend(reserve(1 ether), 1 ether);
        sponsor(bob, 2 ether);
        assertEq(budget.sponsorship(POOL, alice).withdrawableWei, 0);
        assertEq(budget.sponsorship(POOL, bob).withdrawableWei, 2 ether);
    }

    function testFuzz_SponsorsTogetherNeverTakeFeesOrMoreThanAllPaid(uint256 seed) public {
        address[3] memory sponsors = [alice, bob, carol];
        uint256 steps = 24;
        uint256 paidIn;
        uint256 fees;
        uint256 spent;
        uint256 takenOut;
        uint256 openJury;
        for (uint256 i; i < steps; ++i) {
            address who = sponsors[uint256(keccak256(abi.encode(seed, i, "sponsor"))) % sponsors.length];
            uint256 amount = bound(uint256(keccak256(abi.encode(seed, i, "amount"))), 1, 10 ether);
            Action action = Action(uint256(keccak256(abi.encode(seed, i, "action"))) % (uint256(type(Action).max) + 1));
            if (action == Action.Sponsor) {
                sponsor(who, amount);
                paidIn += amount;
            } else if (action == Action.EarnFees) {
                earnFees(amount);
                fees += amount;
            } else if (action == Action.Reserve && openJury == 0) {
                uint256 free = budget.budget(POOL).unencumberedWei;
                if (free > 0) openJury = reserve(bound(amount, 1, free));
            } else if (action == Action.SpendAndRelease && openJury != 0) {
                (, uint256 held) = budget.reservation(openJury);
                uint256 cost = bound(amount, 0, held);
                spend(openJury, cost);
                spent += cost;
                release(openJury);
                openJury = 0;
            } else if (action == Action.Leave && budget.sponsorship(POOL, who).withdrawableWei > 0) {
                takenOut += leave(who);
            }
            checkConservation();
            (uint256 free_, uint256 reserved_,) = budget.sponsorFund(POOL);
            assertLe(takenOut + free_ + reserved_, paidIn);
        }
        assertEq(address(budget).balance + takenOut, paidIn + fees);
        assertGe(paidIn + fees, spent + takenOut);
    }
}
