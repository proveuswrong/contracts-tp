// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {IArbitrable, IArbitrator, DisputePhase} from "../../src/core/challenge/IArbitrator.sol";
import {AdjudicationOutcome, BINARY_RULINGS} from "../../src/core/challenge/IChallengeSubject.sol";
import {MockArbitrator} from "../../src/dev/MockArbitrator.sol";

contract MockArbitratorTest is Test, IArbitrable {
    MockArbitrator private court;
    uint256 private constant FEE = 9;
    uint256 private constant FAILED = uint256(AdjudicationOutcome.ChallengeFailed);
    uint256 private constant DEBUNKED = uint256(AdjudicationOutcome.Debunked);
    uint256 private finalId;
    uint256 private finalRuling;
    uint256 private callbacks;

    function setUp() public {
        court = new MockArbitrator(FEE);
    }

    function rule(uint256 id, uint256 ruling) external {
        assertEq(msg.sender, address(court));
        callbacks++;
        finalId = id;
        finalRuling = ruling;
    }

    function testProviderAppealChangesRoundAndOnlyFinalRulingReachesArbitrable() public {
        uint256 id = court.createDispute{value: FEE}(BINARY_RULINGS, "");
        court.advancePhase(id);
        court.advancePhase(id);
        court.giveRuling(id, FAILED, 1 hours);
        assertEq(uint256(court.disputeStatus(id)), uint256(IArbitrator.DisputeStatus.Appealable));
        vm.expectRevert(MockArbitrator.WrongPhase.selector);
        court.executeRuling(id);
        vm.prank(address(7));
        court.appeal(id, "");
        (DisputePhase phase, uint256 round) = court.disputePhase(id);
        assertEq(uint256(phase), uint256(DisputePhase.Evidence));
        assertEq(round, 2);
        court.advancePhase(id);
        court.advancePhase(id);
        uint256 appealDuration = 1 days;
        court.giveRuling(id, DEBUNKED, appealDuration);
        (, uint256 end) = court.appealPeriod(id);
        assertEq(end, block.timestamp + appealDuration);
        vm.warp(end);
        assertEq(callbacks, 0);
        vm.expectRevert(MockArbitrator.WrongPhase.selector);
        court.appeal(id, "");
        court.executeRuling(id);
        assertEq(callbacks, 1);
        assertEq(finalId, id);
        assertEq(finalRuling, DEBUNKED);
        vm.expectRevert(MockArbitrator.WrongPhase.selector);
        court.executeRuling(id);
    }

    function testRejectMissingUnderpaidAndNonBinary() public {
        vm.expectRevert(MockArbitrator.NoDispute.selector);
        court.disputeStatus(1);
        vm.expectRevert(MockArbitrator.InvalidDispute.selector);
        court.createDispute{value: FEE - 1}(BINARY_RULINGS, "");
        vm.expectRevert(MockArbitrator.InvalidDispute.selector);
        court.createDispute{value: FEE}(BINARY_RULINGS + 1, "");
    }

    function testPaidSharesBelongToOneDispute() public {
        uint256 id = court.createDispute{value: FEE}(BINARY_RULINGS, "");
        uint256 other = court.createDispute{value: FEE}(BINARY_RULINGS, "");
        court.setPaidShares(id, true, false);
        (bool author, bool challenger) = court.paidShares(id);
        assertTrue(author && !challenger);
        (author, challenger) = court.paidShares(other);
        assertFalse(author || challenger);
    }
}
