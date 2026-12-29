// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ProtocolFixture} from "./ProtocolFixture.sol";
import {WAD} from "../../src/core/PoolTypes.sol";
import {Claim, IClaimRegistry, OperationalState, RevisionInput} from "../../src/truthpost/ClaimRegistryApi.sol";
import {AdjudicationOutcome, AdjudicationSource} from "../../src/core/challenge/IChallengeSubject.sol";
import {Challenge, ChallengeQuote, filingCost} from "../../src/core/challenge/ChallengeManagerApi.sol";

contract PublicationTest is ProtocolFixture {
    function test_queuedEscrowIsNotServiceBudgetAndDebunkRefundsEveryUnusedComponent() public {
        uint256 item = post(pool);
        uint256 first = file(item, challenger);
        uint256 second = file(item, backer);
        ChallengeQuote memory q = challenges.challenge(first).quote;
        assertEq(modules.poolBudgetLedger.balance, q.challengeTaxWei);
        assertEq(address(court).balance, q.arbitrationFeeWei);
        assertEq(address(challenges).balance, q.counterStakeWei + filingCost(q));
        rule(first, AdjudicationOutcome.Debunked);
        challenges.collectRefund(second);
        assertEq(challenges.creditOf(backer), filingCost(q));
        assertEq(challenges.creditOf(challenger), BOND + q.counterStakeWei);
        assertEq(address(claims).balance, 0);
        assertEq(modules.poolBudgetLedger.balance, q.challengeTaxWei);
        vm.prank(backer);
        challenges.withdrawCredit(payable(backer));
        assertEq(address(challenges).balance, challenges.creditOf(challenger));
        assertEq(uint256(current(item).operationalState), uint256(OperationalState.Closed));
    }

    function test_pendingEditSurvivesQueueButNeverPublishesOverDisputedRevision() public {
        uint256 item = post(pool);
        string memory posted = claims.revision(item, current(item).currentRevision).content.claimManifestCid;
        vm.roll(block.number + 1);
        vm.prank(author);
        claims.initiateAmendment(item);
        uint256 first = file(item, challenger);
        uint256 second = file(item, backer);
        rule(first, AdjudicationOutcome.ChallengeFailed);
        RevisionInput memory update = article("correction");
        vm.prank(author);
        vm.expectRevert();
        claims.finalizeAmendment(item, update);
        Challenge memory queued = challenges.challenge(second);
        assertEq(queued.challengedManifestCid, posted);
        vm.warp(queued.cancellationWindowEndsAt);
        vm.prank(backer);
        vm.expectRevert();
        challenges.cancelChallenge(second);
        uint256 budgetBefore = modules.poolBudgetLedger.balance;
        challenges.activateChallenge(second);
        assertEq(modules.poolBudgetLedger.balance - budgetBefore, queued.quote.challengeTaxWei);
        rule(second, AdjudicationOutcome.ChallengeFailed);
        Claim memory paused = current(item);
        assertEq(uint256(paused.operationalState), uint256(OperationalState.PendingEdit));
        assertEq(paused.confidenceIntegral, BOND);
        vm.prank(author);
        claims.finalizeAmendment(item, update);
        Claim memory edited = current(item);
        assertEq(edited.currentRevision, queued.challengedRevision + 1);
        assertEq(edited.lastResolvedChallengeId, second);
        assertEq(edited.lastResolvedRevision, queued.challengedRevision);
        assertEq(edited.confidenceIntegral, 0);
        assertEq(uint256(edited.adjudicationOutcome), uint256(AdjudicationOutcome.Unchallenged));
        assertEq(challenges.challenge(second).challengedManifestCid, queued.challengedManifestCid);
    }

    function test_adjustmentCancelledOnDisputeAndFailedDefenseDoesNotBanFreshPublication() public {
        uint256 item = post(pool);
        vm.prank(author);
        claims.initiateBondAdjustment(item, BOND / 2);
        uint256 due = current(item).bondAdjustmentEffectiveAt;
        uint256 challengeId = file(item, challenger);
        vm.warp(due);
        vm.expectRevert();
        claims.applyBondAdjustment(item);
        rule(challengeId, AdjudicationOutcome.Debunked);
        Claim memory closed = current(item);
        assertEq(uint256(closed.adjudicationOutcome), uint256(AdjudicationOutcome.Debunked));
        assertEq(challenges.creditOf(challenger), BOND + challenges.challenge(challengeId).quote.counterStakeWei);
        uint256 fresh = post(pool);
        assertNotEq(fresh, item);
        assertEq(uint256(current(fresh).operationalState), uint256(OperationalState.Live));
        assertEq(uint256(current(item).operationalState), uint256(OperationalState.Closed));
        assertEq(address(claims).balance, BOND);
    }

    function test_challengePausesTheWithdrawalAndOnlyMeritsDefenseCreatesAuthorReward() public {
        uint256 item = post(pool);
        vm.prank(author);
        claims.initiateWithdrawal(item);
        uint256 oldDeadline = current(item).withdrawalAvailableAt;
        uint256 first = file(item, challenger);
        vm.warp(oldDeadline);
        rule(first, AdjudicationOutcome.ChallengeFailed);
        assertEq(uint256(current(item).operationalState), uint256(OperationalState.WithdrawPending));
        vm.expectRevert(IClaimRegistry.NotReady.selector);
        claims.completeWithdrawal(item);
        ChallengeQuote memory q = challenges.challenge(first).quote;
        uint256 reward = meritsReward(q.counterStakeWei);
        assertEq(challenges.creditOf(author), reward);
        assertEq(reputation.reputation(pool, author).repWad, config.reputation.authorChallengeFailedRepReward * WAD);
        uint256 second = file(item, challenger);
        Challenge memory active = challenges.challenge(second);
        vm.warp(active.activatedAt + config.challenge.ddrTimeoutSeconds);
        vm.prank(challenger);
        challenges.resolveTimeout(second);
        assertEq(uint256(current(item).adjudicationSource), uint256(AdjudicationSource.Timeout));
        assertEq(challenges.creditOf(challenger), q.counterStakeWei);
        assertEq(challenges.creditOf(author), reward);
        assertEq(modules.poolBudgetLedger.balance, 2 * q.challengeTaxWei + q.counterStakeWei - reward);
        vm.warp(current(item).withdrawalAvailableAt);
        claims.completeWithdrawal(item);
        assertEq(challenges.creditOf(author), BOND + reward);
        assertEq(address(claims).balance, 0);
    }
}
