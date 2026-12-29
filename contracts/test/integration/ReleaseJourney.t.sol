// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ProtocolFixture} from "./ProtocolFixture.sol";
import {Assignment, IReleaseDirectory} from "../../src/release/IReleaseDirectory.sol";
import {IProtocolControls} from "../../src/core/interfaces/IProtocolControls.sol";
import {ClaimRegistry} from "../../src/truthpost/ClaimRegistry.sol";
import {OperationalState} from "../../src/truthpost/ClaimRegistryApi.sol";
import {AdjudicationOutcome} from "../../src/core/challenge/IChallengeSubject.sol";

contract CountingClaimRegistry is ClaimRegistry {
    mapping(uint256 claimId => uint256) public visits;

    constructor(address pools, address reputation, address challenges, address scheduler, IProtocolControls controls_)
        ClaimRegistry(pools, reputation, challenges, scheduler, controls_)
    {}

    function visit(uint256 claimId) external {
        ++visits[claimId];
    }
}

contract ReleaseJourneyTest is ProtocolFixture {
    function test_aDisputeAndAWithdrawalFinishUnderCodeReleasedMeanwhile() public {
        uint256 item = post(pool);
        uint256 challengeId = file(item, challenger);

        Assignment[] memory changes = new Assignment[](1);
        address code = address(
            new CountingClaimRegistry(
                modules.poolRegistry,
                modules.reputationLedger,
                modules.challengeManager,
                modules.ordinaryRoundScheduler,
                IProtocolControls(modules.safeguards)
            )
        );
        changes[0] = Assignment(modules.claimRegistry, code);
        IReleaseDirectory directory = IReleaseDirectory(modules.releaseDirectory);
        vm.prank(releaseOwner);
        directory.announce(changes);
        vm.warp(block.timestamp + RELEASE_WAIT);
        vm.prank(releaseOwner);
        directory.applyRelease(changes);

        CountingClaimRegistry released = CountingClaimRegistry(payable(modules.claimRegistry));
        released.visit(item);
        assertEq(released.visits(item), 1);
        assertEq(uint8(current(item).operationalState), uint8(OperationalState.Challenged));

        rule(challengeId, AdjudicationOutcome.ChallengeFailed);
        assertEq(uint8(current(item).operationalState), uint8(OperationalState.Live));
        uint256 earlier = challenges.creditOf(author);
        withdraw(item);
        assertEq(challenges.creditOf(author) - earlier, BOND);
    }
}
