// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AccuracyFixture} from "./AccuracyFixture.sol";
import {IChallengeManager, Challenge, ReasonType} from "../../src/core/challenge/ChallengeManagerApi.sol";
import {OperationalState} from "../../src/truthpost/ClaimRegistryApi.sol";
import {DisputePhase} from "../../src/core/challenge/IArbitrator.sol";
import {AdjudicationOutcome, AdjudicationSource} from "../../src/core/challenge/IChallengeSubject.sol";

contract TimeoutTest is AccuracyFixture {
    function _deadline(uint256 id) private view returns (uint256) {
        return manager.challenge(id).activatedAt + pools.challengeParams(poolId).ddrTimeoutSeconds;
    }

    function _assertFailedWithoutPunishment(uint256 id, uint256 challengeId, AdjudicationSource source) private view {
        Challenge memory c = manager.challenge(challengeId);
        assertEq(uint256(c.outcome), FAILED);
        assertEq(uint256(c.source), uint256(source));
        assertEq(uint256(readClaim(id).adjudicationSource), uint256(source));
        assertEq(manager.creditOf(CHALLENGER), c.quote.counterStakeWei);
        assertEq(manager.creditOf(address(this)), 0);
        assertEq(inflows[poolId][Inflow.FailedChallengeShare], 0);
        assertEq(inflows[poolId][Inflow.ChallengeTax], c.quote.challengeTaxWei);
        assertEq(readClaim(id).authorBondWei, BOND);
        assertEq(ledger.reputation(poolId, address(this)).repWad, 0);
        assertEq(uint256(manager.dispute(challengeId).finalRuling), uint256(AdjudicationOutcome.Unchallenged));
    }

    function testTimeoutFailsTheChallengeWithoutPunishingEitherParty() public {
        uint256 id = publish();
        uint256 challengeId = file(id, CHALLENGER, ReasonType.NonFalsifiable);
        vm.warp(_deadline(challengeId));
        vm.prank(CHALLENGER);
        manager.resolveTimeout(challengeId);
        _assertFailedWithoutPunishment(id, challengeId, AdjudicationSource.Timeout);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Live));
        vm.expectRevert(IChallengeManager.NoDispute.selector);
        manager.resolveTimeout(challengeId);
    }

    function testRefusalFailsTheChallengeAtOnceWithoutPunishingEitherParty() public {
        uint256 id = publish();
        uint256 challengeId = file(id, CHALLENGER, ReasonType.TemplateViolation);
        ruleOn(challengeId, REFUSED);
        _assertFailedWithoutPunishment(id, challengeId, AdjudicationSource.Refusal);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Live));
        assertEq(manager.dispute(challengeId).finalizedAt, block.timestamp);
    }

    function testRefusalOpensTheNextQueuedChallengesWindow() public {
        uint256 id = publish();
        uint256 first = file(id, CHALLENGER, ReasonType.TemplateViolation);
        uint256 next = file(id, address(88), ReasonType.Debunking);
        ruleOn(first, REFUSED);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Challenged));
        assertEq(
            manager.challenge(next).cancellationWindowEndsAt, block.timestamp + manager.cancellationWindowSeconds()
        );
    }

    function testOnlyPartiesMayTriggerATimeoutAndOnlyFromTheDeadline() public {
        uint256 challengeId = file(publish(), CHALLENGER, ReasonType.TemplateViolation);
        uint256 deadline = _deadline(challengeId);
        vm.warp(deadline - 1);
        vm.expectRevert(IChallengeManager.WrongWindow.selector);
        manager.resolveTimeout(challengeId);
        vm.warp(deadline);
        vm.prank(address(99));
        vm.expectRevert(IChallengeManager.NotParty.selector);
        manager.resolveTimeout(challengeId);
        manager.resolveTimeout(challengeId);
        assertEq(uint256(manager.challenge(challengeId).source), uint256(AdjudicationSource.Timeout));
    }

    function testTimeoutSnapshotsLastCourtPhaseEvenWithoutPriorSync() public {
        uint256 challengeId = file(publish(), CHALLENGER, ReasonType.Debunking);
        uint256 externalId = manager.dispute(challengeId).externalDisputeId;
        court.advancePhase(externalId);
        court.advancePhase(externalId);
        vm.warp(_deadline(challengeId));
        manager.resolveTimeout(challengeId);
        assertEq(uint256(manager.dispute(challengeId).phase), uint256(DisputePhase.Reveal));
        assertEq(manager.dispute(challengeId).finalizedAt, 0);
    }

    function testTimeoutWorksWhileTheCourtPhaseLookupIsStalled() public {
        uint256 challengeId = file(publish(), CHALLENGER, ReasonType.Debunking);
        uint256 externalId = manager.dispute(challengeId).externalDisputeId;
        vm.warp(_deadline(challengeId));
        vm.mockCallRevert(address(court), abi.encodeCall(court.disputePhase, (externalId)), "stalled");
        manager.resolveTimeout(challengeId);
        assertEq(uint256(manager.challenge(challengeId).source), uint256(AdjudicationSource.Timeout));
        assertEq(uint256(manager.dispute(challengeId).phase), uint256(DisputePhase.Evidence));
    }

    function testTimeoutClockRestartsAtActivationNotAtFiling() public {
        uint256 id = publish();
        uint256 first = file(id, CHALLENGER, ReasonType.TemplateViolation);
        uint256 next = file(id, address(88), ReasonType.TemplateViolation);
        vm.warp(_deadline(first));
        manager.resolveTimeout(first);
        vm.warp(manager.challenge(next).cancellationWindowEndsAt);
        manager.activateChallenge(next);
        vm.expectRevert(IChallengeManager.WrongWindow.selector);
        manager.resolveTimeout(next);
        vm.warp(_deadline(next));
        manager.resolveTimeout(next);
        assertEq(readClaim(id).lastResolvedChallengeId, next);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Live));
    }
}
