// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AppealTestBase} from "./AppealTestBase.sol";
import {AppealChains} from "../../src/core/appeals/AppealChains.sol";
import {PullPayment} from "../../src/core/PullPayment.sol";
import {IAppealChainsErrors, IAppealChainsEvents, EntitlementKind} from "../../src/core/appeals/IAppealChains.sol";

/// @notice A backer wallet that can refuse payments, need more than the capped receiver gas, or try
/// to re-enter collection while being paid.
contract BackerWallet {
    uint256 internal constant HEAVY_RECEIVER_GAS = 2 * PullPayment.RECEIVER_CALL_GAS;

    AppealChains internal immutable appeals;
    bool public refusing;
    bool public heavy;
    uint256 public reentryTarget;
    bytes public reentryError;

    constructor(AppealChains appeals_) {
        appeals = appeals_;
    }

    function fund(uint256 levelId, uint8 proposal) external payable returns (uint256 contributionId) {
        (, contributionId,) = appeals.fund{value: msg.value}(levelId, proposal);
    }

    function setRefusing(bool refusing_) external {
        refusing = refusing_;
    }

    function setHeavy(bool heavy_) external {
        heavy = heavy_;
    }

    function collect(uint256 contributionId) external {
        appeals.collect(contributionId);
    }

    function collectMany(uint256[] calldata contributionIds) external {
        appeals.collectMany(contributionIds);
    }

    function setReentryTarget(uint256 contributionId) external {
        reentryTarget = contributionId;
    }

    function setReceivingAddress(address receiver) external {
        appeals.setReceivingAddress(receiver);
    }

    receive() external payable {
        require(!refusing, "refused");
        require(!heavy || gasleft() >= HEAVY_RECEIVER_GAS, "starved");
        if (reentryTarget != 0) {
            try appeals.collect(reentryTarget) {}
            catch (bytes memory reason) {
                reentryError = reason;
            }
        }
    }
}

/// @notice Permissionless collection to the backer's current receiving address.
contract AppealCollectionTest is AppealTestBase {
    uint256 internal constant ORDINARY_SCORE = 500;
    uint256 internal constant PARTIAL = 90;

    BackerWallet internal wallet;
    address internal immutable stranger = makeAddr("stranger");

    function setUp() public override {
        super.setUp();
        wallet = new BackerWallet(appeals);
    }

    function _walletRefund() internal returns (uint256 contributionId, uint256 other) {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        contributionId = wallet.fund{value: PARTIAL}(levelId, 30);
        other = _fund(makeAddr("other"), levelId, 70, PARTIAL);
        _toFundingClose(levelId);
    }

    /// The receiving address is resolved when the payment executes, not when the entitlement accrued,
    /// and any caller may trigger it without choosing the destination.
    function test_strangerPaysToTheCurrentReceivingAddress() public {
        (uint256 contributionId,) = _walletRefund();
        address receiver = makeAddr("receiver");
        wallet.setReceivingAddress(receiver);
        assertEq(appeals.receivingAddress(address(wallet)), receiver);
        vm.expectEmit(address(appeals));
        emit IAppealChainsEvents.EntitlementCollected(
            contributionId, address(wallet), receiver, EntitlementKind.Refund, PARTIAL
        );
        vm.prank(stranger);
        appeals.collect(contributionId);
        assertEq(receiver.balance, PARTIAL);
        assertEq(stranger.balance, 0);
        wallet.setReceivingAddress(address(wallet));
        assertEq(appeals.receivingAddress(address(wallet)), address(wallet));
    }

    function test_entitlementIsPaidOnce() public {
        (uint256 contributionId,) = _walletRefund();
        appeals.collect(contributionId);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.NothingToCollect.selector, contributionId));
        appeals.collect(contributionId);
        (,, bool collected) = appeals.entitlement(contributionId);
        assertTrue(collected);
    }

    function test_lockedEntitlementCannotBeCollected() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        uint256 contributionId = _fund(makeAddr("early"), levelId, 30, PARTIAL);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.NothingToCollect.selector, contributionId));
        appeals.collect(contributionId);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.UnknownContribution.selector, contributionId + 1));
        appeals.collect(contributionId + 1);
    }

    /// A rejecting wallet leaves only its own entitlement unpaid and reserved for retry; within a
    /// batch the other entries still settle, and already collected or unknown ids are skipped.
    function test_rejectedTransferStaysUnpaidAndDoesNotBlockTheBatch() public {
        (uint256 refused, uint256 other) = _walletRefund();
        wallet.setRefusing(true);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.TransferFailed.selector, address(wallet), PARTIAL));
        appeals.collect(refused);
        uint256[] memory batch = new uint256[](4);
        batch[0] = refused;
        batch[1] = other;
        batch[2] = other;
        batch[3] = other + 1;
        vm.expectEmit(address(appeals));
        emit IAppealChainsEvents.CollectionFailed(refused, address(wallet), PARTIAL);
        vm.prank(stranger);
        appeals.collectMany(batch);
        assertEq(appeals.contribution(other).backer.balance, PARTIAL);
        (,, bool collected) = appeals.entitlement(refused);
        assertFalse(collected);
        wallet.setRefusing(false);
        appeals.collect(refused);
        assertEq(address(wallet).balance, PARTIAL);
        assertEq(address(appeals).balance, 0);
    }

    function test_rejectionLeavesEarlierBatchTransfersStanding() public {
        (uint256 refused, uint256 other) = _walletRefund();
        wallet.setRefusing(true);
        uint256[] memory batch = new uint256[](2);
        batch[0] = other;
        batch[1] = refused;
        appeals.collectMany(batch);
        assertEq(appeals.contribution(other).backer.balance, PARTIAL);
        (,, bool otherCollected) = appeals.entitlement(other);
        assertTrue(otherCollected);
        assertEq(address(wallet).balance, 0);
    }

    /// Third-party and batch transfers are gas-capped, a batch even for the owner, so one heavy
    /// receiver cannot starve the entries after it; the owner still collects uncapped one at a time.
    function test_thirdPartyAndBatchTransfersAreCapped() public {
        (uint256 contributionId,) = _walletRefund();
        wallet.setHeavy(true);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.TransferFailed.selector, address(wallet), PARTIAL));
        vm.prank(stranger);
        appeals.collect(contributionId);
        uint256[] memory batch = new uint256[](1);
        batch[0] = contributionId;
        vm.expectEmit(address(appeals));
        emit IAppealChainsEvents.CollectionFailed(contributionId, address(wallet), PARTIAL);
        wallet.collectMany(batch);
        assertEq(address(wallet).balance, 0);
        wallet.collect(contributionId);
        assertEq(address(wallet).balance, PARTIAL);
    }

    function test_paymentCannotReenterCollection() public {
        (uint256 contributionId,) = _walletRefund();
        wallet.setReentryTarget(contributionId);
        vm.prank(address(wallet));
        appeals.collect(contributionId);
        assertEq(bytes4(wallet.reentryError()), IAppealChainsErrors.Reentrancy.selector);
        assertEq(address(wallet).balance, PARTIAL);
    }

    function test_unreturnableExcessRevertsTheContribution() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        wallet.setRefusing(true);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.TransferFailed.selector, address(wallet), PARTIAL));
        wallet.fund{value: DEFAULT_TARGET + PARTIAL}(levelId, 30);
    }
}
