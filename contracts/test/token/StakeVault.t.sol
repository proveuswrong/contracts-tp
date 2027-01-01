// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {ITransferToken} from "../../src/core/relevance/ITransferToken.sol";
import {WaitingStake} from "../../src/core/relevance/WaitingStake.sol";
import {TestUtilityToken} from "../../src/dev/TestUtilityToken.sol";
import {StakeVault} from "../../src/token/StakeVault.sol";

contract StakeVaultTest is Test {
    uint256 internal constant UNIT = 1e18;
    TestUtilityToken internal token;
    StakeVault internal vault;
    address internal first = makeAddr("first version");
    address internal second = makeAddr("second version");
    address internal fake = makeAddr("fake version");
    address internal receiver = makeAddr("receiver");

    function setUp() public {
        token = new TestUtilityToken(address(this));
        vault = new StakeVault(ITransferToken(address(token)));
        uint256 someDay = 20_833;
        vm.warp(someDay * 1 days + 1 hours);
    }

    function deposit(address version, uint256 amount) internal {
        token.mint(address(vault), amount);
        vm.prank(version);
        vault.deposit(amount);
    }

    function share(uint256 amount) internal {
        vm.deal(address(this), amount);
        vault.share{value: amount}();
    }

    function test_TokensBookedToOneVersionCannotBeBookedOrTakenByAnother() public {
        deposit(first, UNIT);
        vm.expectRevert(StakeVault.TokensNotReceived.selector);
        vm.prank(fake);
        vault.deposit(1);
        vm.expectRevert(StakeVault.ExceedsHeld.selector);
        vm.prank(fake);
        vault.withdraw(receiver, 1);
        assertEq(vault.held(first), UNIT);
    }

    function test_ADepositTooLargeForTheListIsRefused() public {
        uint256 tooLarge = uint256(type(uint192).max) + 1;
        token.mint(address(vault), tooLarge);
        vm.expectRevert(WaitingStake.DepositTooLarge.selector);
        vm.prank(first);
        vault.deposit(tooLarge);
    }

    function test_TokensCountSevenDaysAfterTheEndOfTheirDay() public {
        deposit(first, UNIT);
        uint256 endOfDay = block.timestamp + 23 hours;
        vm.warp(endOfDay - 1);
        deposit(first, UNIT);
        assertEq(vault.waitingDeposits(first).length, 1);
        vm.warp(endOfDay + 7 days - 1);
        vault.count(first);
        assertEq(vault.counted(first), 0);
        vm.warp(endOfDay + 7 days);
        vault.count(first);
        assertEq(vault.counted(first), 2 * UNIT);
    }

    function test_DailyDepositsNeverKeepOlderOnesFromCounting() public {
        uint256 numberOfDays = 30;
        for (uint256 i; i < numberOfDays; ++i) {
            deposit(first, UNIT);
            vm.warp(block.timestamp + 1 days);
        }
        vault.count(first);
        assertEq(vault.counted(first), (numberOfDays - 7) * UNIT);
    }

    function test_AWithdrawalTakesTokensThatDoNotCountFirst() public {
        deposit(first, 2 * UNIT);
        vm.warp(block.timestamp + 8 days);
        deposit(first, UNIT);
        vm.startPrank(first);
        vault.withdraw(receiver, UNIT + UNIT / 2);
        vm.stopPrank();
        assertEq(vault.counted(first), 2 * UNIT - UNIT / 2);
        assertEq(vault.held(first), 2 * UNIT - UNIT / 2);
        assertEq(vault.totalCounted(), vault.counted(first));
        assertEq(token.balanceOf(receiver), UNIT + UNIT / 2);
    }

    function test_EtherIsSharedByWhatCountsWhenItArrives() public {
        vm.deal(address(this), 1 ether);
        vm.expectRevert(StakeVault.NothingCounts.selector);
        vault.share{value: 1 ether}();
        deposit(first, 3 * UNIT);
        deposit(second, UNIT);
        vm.warp(block.timestamp + 8 days);
        vault.count(first);
        vault.count(second);
        deposit(fake, 100 * UNIT);
        share(1 ether);
        vm.prank(first);
        vault.withdraw(receiver, 3 * UNIT);
        share(1 ether);
        assertEq(vault.owed(first), 0.75 ether);
        assertEq(vault.owed(second), 1.25 ether);
        assertEq(vault.owed(fake), 0);
        vm.prank(first);
        vault.collect(receiver);
        assertEq(receiver.balance, 0.75 ether);
        vm.expectRevert(StakeVault.NothingOwed.selector);
        vm.prank(first);
        vault.collect(receiver);
    }

    function test_ARejectedPaymentStaysOwed() public {
        deposit(first, UNIT);
        vm.warp(block.timestamp + 8 days);
        vault.count(first);
        share(1 ether);
        vm.startPrank(first);
        vm.expectRevert(StakeVault.PaymentRejected.selector);
        vault.collect(address(token));
        assertEq(vault.owed(first), 1 ether);
        vault.collect(receiver);
        assertEq(receiver.balance, 1 ether);
    }

    function test_TokensThatStartCountingEarnNothingFromEarlierEther() public {
        deposit(first, UNIT);
        vm.warp(block.timestamp + 1 days);
        deposit(first, 9 * UNIT);
        vm.warp(block.timestamp + 7 days);
        vault.count(first);
        assertEq(vault.counted(first), UNIT);
        share(1 ether);
        vm.warp(block.timestamp + 1 days);
        vault.count(first);
        assertEq(vault.counted(first), 10 * UNIT);
        assertEq(vault.owed(first), 1 ether);
    }

    function testFuzz_TheVaultNeverOwesMoreEtherThanItHas(uint96 a, uint96 b, uint96 amount, uint96 taken) public {
        a = uint96(bound(a, 1, type(uint96).max));
        deposit(first, a);
        deposit(second, b);
        vm.warp(block.timestamp + 8 days);
        vault.count(first);
        vault.count(second);
        share(amount);
        vm.prank(first);
        vault.withdraw(receiver, bound(taken, 0, a));
        if (vault.totalCounted() > 0) share(amount);
        assertLe(vault.owed(first) + vault.owed(second), address(vault).balance);
    }
}
