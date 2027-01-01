// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {taxOn} from "../../src/core/interfaces/ICuratorTax.sol";
import {ITransferToken} from "../../src/core/relevance/ITransferToken.sol";
import {Assignment, ReleaseTerms} from "../../src/release/IReleaseDirectory.sol";
import {ReleaseDirectory} from "../../src/release/ReleaseDirectory.sol";
import {CuratorTax} from "../../src/token/CuratorTax.sol";
import {DevelopmentFund} from "../../src/token/DevelopmentFund.sol";
import {StakeVault} from "../../src/token/StakeVault.sol";
import {TruthToken} from "../../src/token/TruthToken.sol";

contract CuratorTaxTest is Test {
    uint256 internal constant FEES = 1 ether;
    uint256 internal constant TAX = 0.05 ether;
    uint256 internal constant CLAIMS = 501;
    uint256 internal constant TWO_DEPLOYMENTS_LATER = 2;
    uint256 internal constant RULE = 10_000;
    TruthToken internal token;
    StakeVault internal vault;
    CuratorTax internal tax;
    DevelopmentFund internal fund;
    ReleaseDirectory internal releases;
    address internal owner = makeAddr("owner");
    address internal version = makeAddr("version");
    address internal faucet = makeAddr("faucet");
    address internal poolKeeper = makeAddr("pool keeper");
    address internal curator = makeAddr("curator");

    function setUp() public {
        releases =
            new ReleaseDirectory(ReleaseTerms(owner, owner, 2 days, block.timestamp + 540 days), new Assignment[](0));
        fund = new DevelopmentFund(owner);
        address taxAt = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + TWO_DEPLOYMENTS_LATER);
        token = new TruthToken("Token", "TKN", faucet, taxAt, poolKeeper);
        vault = new StakeVault(ITransferToken(address(token)));
        tax = new CuratorTax(token, vault, releases, address(fund), version);
        assertEq(address(tax), taxAt);
        vm.startPrank(faucet);
        for (uint256 i; i < CLAIMS; ++i) {
            token.createForClaim(curator);
        }
        vm.stopPrank();
        vm.deal(version, 100 ether);
    }

    function pay() internal returns (uint256 tokens) {
        vm.prank(version);
        tokens = tax.payFor{value: TAX}(FEES);
    }

    function test_TheTaxIsFivePercentRoundedUpForAnyFee() public pure {
        assertEq(taxOn(0.075 ether), 0.00375 ether);
        assertEq(taxOn(0), 0);
        assertEq(taxOn(1), 1);
        assertEq(taxOn(20), 1);
        assertEq(taxOn(21), 2);
        assertEq(taxOn(type(uint256).max), type(uint256).max / 20 + 1);
    }

    function test_ClaimsCreateOneTokenAndThePoolsPartAfterTheFirstHundred() public view {
        assertEq(token.balanceOf(curator), CLAIMS * 1e18);
        assertEq(token.balanceOf(poolKeeper), CLAIMS * 0.1e18);
        assertEq(token.claims(), CLAIMS);
    }

    function test_OnlyTheFaucetAndTheTaxCreateTokens() public {
        vm.expectRevert(TruthToken.NotAllowed.selector);
        token.createForClaim(curator);
        vm.expectRevert(TruthToken.NotAllowed.selector);
        token.createForFees(curator, FEES, 0);
    }

    function test_ThePoolGetsTheFirstHundredGrantsInAdvanceAndNoSooner() public {
        TruthToken fresh = new TruthToken("Token", "TKN", address(this), address(0), poolKeeper);
        uint256 grantedInAdvance = 100;
        uint256 before = fresh.balanceOf(poolKeeper);
        assertEq(before, 10e18);
        for (uint256 i; i < grantedInAdvance; ++i) {
            fresh.createForClaim(curator);
        }
        assertEq(fresh.balanceOf(poolKeeper), before);
        fresh.createForClaim(curator);
        assertEq(fresh.balanceOf(poolKeeper), before + 0.1e18);
    }

    function test_CuratorsGetTokensByClaimsAndFewerAsFeesAddUp() public {
        assertEq(pay(), 1e18);
        assertEq(token.balanceOf(address(vault)), 1e18);
        assertEq(token.feesPaidWei(), FEES);
        assertEq(pay(), CLAIMS * 1e18 / 502);
    }

    function testFuzz_NoPaymentGetsMoreThanOneTokenPerClaim(uint128 feesWei) public view {
        assertLe(token.tokensByRule(feesWei), CLAIMS * 1e18);
    }

    function test_OnlyAllowedAddressesPayAndOnlyTheExactTax() public {
        vm.deal(address(this), 1 ether);
        vm.expectRevert(CuratorTax.NotAllowed.selector);
        tax.payFor{value: TAX}(FEES);
        vm.startPrank(version);
        vm.expectRevert(CuratorTax.WrongTax.selector);
        tax.payFor{value: TAX - 1}(FEES);
        vm.stopPrank();
        vm.startPrank(owner);
        tax.setPayer(address(this), true);
        tax.setPayer(version, false);
        vm.stopPrank();
        tax.payFor{value: TAX}(FEES);
        vm.prank(version);
        vm.expectRevert(CuratorTax.NotAllowed.selector);
        tax.payFor{value: TAX}(FEES);
    }

    function test_TheOwnerMovesTheRateUpToTwiceTheRule() public {
        vm.expectRevert(CuratorTax.NotAllowed.selector);
        tax.setRate(0);
        vm.startPrank(owner);
        vm.expectRevert(CuratorTax.RateTooHigh.selector);
        tax.setRate(2 * RULE + 1);
        tax.setRate(2 * RULE);
        vm.stopPrank();
        assertEq(pay(), 2e18);
        vm.prank(owner);
        tax.setRate(0);
        assertEq(pay(), 0);
    }

    function test_OnlyTheOwnerInPowerNamesPayers() public {
        vm.expectRevert(CuratorTax.NotAllowed.selector);
        tax.setPayer(address(this), true);
        vm.startPrank(owner);
        releases.endPower();
        vm.expectRevert(CuratorTax.NotAllowed.selector);
        tax.setPayer(address(this), true);
    }

    function test_TaxForTheVaultWaitsUntilStakeCounts() public {
        vm.prank(owner);
        releases.endPower();
        vm.expectRevert(CuratorTax.NothingToForward.selector);
        tax.forwardToVault();
        pay();
        vm.expectRevert(StakeVault.NothingCounts.selector);
        tax.forwardToVault();
        assertEq(tax.sharedWei(), TAX);
        assertEq(address(tax).balance, TAX);
    }

    function test_TheTokenItselfRefusesMoreThanTwiceTheRule() public {
        vm.startPrank(address(tax));
        vm.expectRevert(TruthToken.AboveLimit.selector);
        token.createForFees(curator, FEES, 2e18 + 1);
        token.createForFees(curator, FEES, 2e18);
    }

    function test_TheTaxGoesToTheFundUntilThePowerEndsAndThenToAllStakes() public {
        pay();
        tax.forwardToFund();
        assertEq(address(fund).balance, TAX);
        vm.expectRevert(CuratorTax.NothingToForward.selector);
        tax.forwardToFund();

        pay();
        vm.prank(curator);
        token.transfer(address(vault), 1e18);
        vm.prank(version);
        vault.deposit(1e18);
        vm.warp(block.timestamp + 8 days);
        vault.count(version);
        vm.prank(owner);
        releases.endPower();
        address anyone = makeAddr("anyone");
        vm.deal(anyone, TAX);
        vm.prank(anyone);
        tax.payFor{value: TAX}(FEES);
        tax.forwardToVault();
        assertApproxEqAbs(vault.owed(version), TAX, 1);
        assertLe(vault.owed(version), address(vault).balance);
        tax.forwardToFund();
        assertEq(address(fund).balance, 2 * TAX);
        vm.prank(owner);
        vm.expectRevert(CuratorTax.NotAllowed.selector);
        tax.setRate(0);
    }

    function test_TheFundPaysOnlyWhatWasAnnouncedAWeekBefore() public {
        vm.deal(address(fund), 1 ether);
        address builder = makeAddr("builder");
        vm.expectRevert(DevelopmentFund.NotOwner.selector);
        fund.announce(builder, 1 ether, "work");
        vm.startPrank(owner);
        uint256 first = fund.announce(builder, 0.4 ether, "work");
        uint256 dropped = fund.announce(builder, 0.6 ether, "more work");
        vm.stopPrank();
        vm.expectRevert(DevelopmentFund.NotOwner.selector);
        fund.pay(first);
        vm.expectRevert(DevelopmentFund.NotOwner.selector);
        fund.cancel(dropped);
        vm.startPrank(owner);
        vm.warp(block.timestamp + 7 days - 1);
        vm.expectRevert(DevelopmentFund.StillWaiting.selector);
        fund.pay(first);
        vm.warp(block.timestamp + 1);
        fund.pay(first);
        assertEq(builder.balance, 0.4 ether);
        vm.expectRevert(DevelopmentFund.NotAnnounced.selector);
        fund.pay(first);
        uint256 refused = fund.announce(address(token), 0.1 ether, "cannot arrive");
        vm.warp(block.timestamp + 7 days);
        vm.expectRevert(DevelopmentFund.PaymentRejected.selector);
        fund.pay(refused);
        vm.expectRevert(DevelopmentFund.PaymentRejected.selector);
        fund.pay(refused);
        vm.expectRevert(DevelopmentFund.PurposeMissing.selector);
        fund.announce(builder, 1, "");
        fund.cancel(dropped);
        vm.expectRevert(DevelopmentFund.NotAnnounced.selector);
        fund.pay(dropped);
    }
}
