// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AccuracyFixture} from "./AccuracyFixture.sol";
import {Claim, IClaimRegistry, OperationalState, RevisionInput} from "../../src/truthpost/ClaimRegistryApi.sol";
import {
    IChallengeManager,
    IAccuracyCredits,
    Challenge,
    ChallengeQuote,
    ReasonType,
    ChallengeStatus,
    EvidenceItem,
    EvidenceRef,
    AccuracyDispute
} from "../../src/core/challenge/ChallengeManagerApi.sol";
import {AdjudicationOutcome, AdjudicationSource} from "../../src/core/challenge/IChallengeSubject.sol";
import {DisputePhase, IArbitrable, IArbitrator, ICourt} from "../../src/core/challenge/IArbitrator.sol";
import {WAD} from "../../src/core/PoolTypes.sol";

contract ChallengeManagerTest is AccuracyFixture {
    uint256 private secondWithdrawal;

    receive() external payable {
        claims.completeWithdrawal(secondWithdrawal);
        vm.expectRevert(IAccuracyCredits.ReentrantCall.selector);
        manager.withdrawCredit(payable(CHALLENGER));
    }

    function testWithdrawalEventPrecedesNewCreditFromReceiverAndNestedWithdrawalIsBlocked() public {
        uint256 first = publish();
        secondWithdrawal = publish();
        claims.initiateWithdrawal(first);
        claims.initiateWithdrawal(secondWithdrawal);
        vm.warp(readClaim(secondWithdrawal).withdrawalAvailableAt);
        claims.completeWithdrawal(first);
        vm.expectEmit(address(manager));
        emit IAccuracyCredits.AccuracyWithdrawal(address(this), address(this), BOND);
        vm.expectEmit(address(manager));
        emit IAccuracyCredits.AccuracyCredit(address(this), BOND);
        manager.withdrawCredit(payable(address(this)));
        assertTrue(exited[secondWithdrawal]);
        assertEq(manager.creditOf(address(this)), BOND);
        assertEq(address(manager).balance, BOND);
        manager.withdrawCredit(payable(CHALLENGER));
        assertEq(CHALLENGER.balance, BOND);
    }

    function testQuoteMinimumAndPinnedIncreaseAtGraceBoundary() public {
        uint256 tiny = claims.createClaim{value: MIN_BOND}(poolId, content());
        ChallengeQuote memory q = manager.quoteChallenge(tiny);
        assertEq(q.counterStakeWei, pools.challengeParams(poolId).minChallengeStakeWei);
        assertEq(q.challengeTaxWei, 0);
        uint256 id = publish();
        uint256 newBond = BOND * 2;
        claims.initiateBondAdjustment{value: newBond - BOND}(id, newBond);
        uint256 deadline = readClaim(id).bondAdjustmentEffectiveAt;
        vm.warp(deadline - 1);
        assertEq(manager.quoteChallenge(id).bondAtChallengeOpenWei, BOND);
        vm.warp(deadline);
        uint256 challengeId = file(id, CHALLENGER, ReasonType.Debunking);
        Challenge memory dispute = manager.challenge(challengeId);
        assertEq(dispute.quote.bondAtChallengeOpenWei, newBond);
        assertEq(dispute.quote.counterStakeWei, 500);
        assertEq(dispute.quote.challengeTaxWei, 40);
        assertEq(dispute.quote.arbitrationFeeWei, ARBITRATION_FEE);
        assertEq(readClaim(id).authorBondWei, newBond);
        assertEq(dispute.challengedRevision, 1);
        assertEq(dispute.challengedManifestCid, content().claimManifestCid);
        assertEq(uint256(dispute.status), uint256(ChallengeStatus.Active));
        assertEq(inflows[poolId][Inflow.ChallengeTax], dispute.quote.challengeTaxWei);
        assertEq(address(court).balance, ARBITRATION_FEE);
    }

    function testRejectMissingPropositionInvalidEvidenceAndPayment() public {
        uint256 id = publish();
        uint256 total = price(id);
        EvidenceRef memory ref = evidenceRef();
        vm.expectRevert(IChallengeManager.InvalidChallenge.selector);
        manager.fileChallenge{value: total}(id, ReasonType.Debunking, "", ref);
        vm.expectRevert(IChallengeManager.InvalidChallenge.selector);
        manager.fileChallenge{value: total}(id, ReasonType.Debunking, "  \t\n", ref);
        vm.expectRevert(IChallengeManager.InvalidPayment.selector);
        manager.fileChallenge{value: total - 1}(id, ReasonType.Debunking, "A", ref);
        ref.contentHash = 0;
        vm.expectRevert(IChallengeManager.InvalidEvidence.selector);
        manager.fileChallenge{value: total}(id, ReasonType.Debunking, "A", ref);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Live));
    }

    function testUnknownChallengeEvidenceAndForgedRule() public {
        vm.expectRevert(IChallengeManager.InvalidChallenge.selector);
        manager.challenge(1);
        vm.expectRevert(IChallengeManager.InvalidEvidence.selector);
        manager.evidenceItem(1);
        uint256 id = publish();
        uint256 challengeId = file(id, CHALLENGER, ReasonType.Debunking);
        AccuracyDispute memory d = manager.dispute(challengeId);
        vm.expectRevert(IChallengeManager.NoDispute.selector);
        manager.rule(d.externalDisputeId, DEBUNKED);
        assertEq(manager.queue(id).activeChallengeId, challengeId);
    }

    function testAnyPartyEvidenceOnlyInProviderEvidencePhase() public {
        uint256 id = publish();
        EvidenceRef memory ref = evidenceRef();
        vm.prank(CHALLENGER);
        vm.expectRevert(IClaimRegistry.NotAuthor.selector);
        manager.submitPreChallengeEvidence(id, ref);
        uint256 initial = manager.submitPreChallengeEvidence(id, ref);
        assertEq(manager.evidenceItem(initial).challengeId, 0);
        uint256 challengeId = file(id, CHALLENGER, ReasonType.ScopeViolation);
        uint256 counter = manager.challenge(challengeId).counterEvidenceId;
        assertEq(manager.evidenceItem(counter).submittedBy, CHALLENGER);
        address thirdParty = address(73);
        vm.prank(thirdParty);
        uint256 later = manager.submitEvidence(challengeId, ref);
        assertGt(later, counter);
        EvidenceItem memory item = manager.evidenceItem(later);
        assertEq(item.claimId, id);
        assertEq(item.challengeId, challengeId);
        assertEq(item.submittedBy, thirdParty);
        assertEq(item.submittedAt, block.timestamp);
        assertEq(abi.encode(item.evidence), abi.encode(ref));
        AccuracyDispute memory d = manager.dispute(challengeId);
        assertEq(d.metaEvidenceId, poolId);
        assertEq(uint256(d.phase), uint256(DisputePhase.Evidence));
        court.advancePhase(d.externalDisputeId);
        assertEq(uint256(manager.dispute(challengeId).phase), uint256(DisputePhase.Commit));
        vm.expectRevert(IChallengeManager.EvidenceClosed.selector);
        manager.submitEvidence(challengeId, ref);
        manager.syncDispute(challengeId);
        assertEq(uint256(manager.dispute(challengeId).phase), uint256(DisputePhase.Commit));
        court.advancePhase(d.externalDisputeId);
        uint256 appealWindow = 1 days;
        court.giveRuling(d.externalDisputeId, DEBUNKED, appealWindow);
        manager.syncDispute(challengeId);
        assertEq(manager.dispute(challengeId).appealDeadline, block.timestamp + appealWindow);
        court.appeal(d.externalDisputeId, "");
        manager.syncDispute(challengeId);
        assertEq(manager.dispute(challengeId).currentRound, 2);
        assertEq(manager.evidenceItem(counter).submittedBy, CHALLENGER);
    }

    function testEvidenceRecordsTheClaimRevisionItWasSubmittedOn() public {
        uint256 id = publish();
        EvidenceRef memory ref = evidenceRef();
        uint256 beforeAmendment = manager.submitPreChallengeEvidence(id, ref);
        claims.initiateAmendment(id);
        claims.finalizeAmendment(id, content());
        uint256 afterAmendment = manager.submitPreChallengeEvidence(id, ref);
        uint256 challengeId = file(id, CHALLENGER, ReasonType.Debunking);
        uint256 counter = manager.challenge(challengeId).counterEvidenceId;
        uint256 duringDispute = manager.submitEvidence(challengeId, ref);
        assertEq(manager.evidenceItem(beforeAmendment).revision, 1);
        assertEq(manager.evidenceItem(afterAmendment).revision, 2);
        assertEq(manager.evidenceItem(counter).revision, 2);
        assertEq(manager.evidenceItem(duringDispute).revision, 2);
        assertLt(afterAmendment, counter);
        vm.expectRevert(IClaimRegistry.WrongState.selector);
        manager.submitPreChallengeEvidence(id, ref);
    }

    function assertEvidenceClosed(uint256 challengeId) private {
        EvidenceRef memory ref = evidenceRef();
        vm.expectRevert(IChallengeManager.EvidenceClosed.selector);
        manager.submitEvidence(challengeId, ref);
    }

    function testEvidenceIsOpenOnlyInTheCourtsEvidencePhaseOfEachRound() public {
        uint256 challengeId = file(publish(), CHALLENGER, ReasonType.Debunking);
        uint256 externalId = manager.dispute(challengeId).externalDisputeId;
        uint256 appealWindow = 1 days;
        manager.submitEvidence(challengeId, evidenceRef());
        court.advancePhase(externalId);
        assertEvidenceClosed(challengeId);
        court.advancePhase(externalId);
        assertEvidenceClosed(challengeId);
        court.giveRuling(externalId, DEBUNKED, appealWindow);
        assertEvidenceClosed(challengeId);
        court.appeal(externalId, "");
        manager.submitEvidence(challengeId, evidenceRef());
        court.advancePhase(externalId);
        court.advancePhase(externalId);
        court.giveRuling(externalId, DEBUNKED, appealWindow);
        vm.warp(block.timestamp + appealWindow);
        assertEvidenceClosed(challengeId);
    }

    function testProviderAppealWithoutManualSyncPinsFinalRound() public {
        uint256 id = publish();
        uint256 challengeId = file(id, CHALLENGER, ReasonType.Debunking);
        uint256 externalId = manager.dispute(challengeId).externalDisputeId;
        court.advancePhase(externalId);
        court.advancePhase(externalId);
        court.giveRuling(externalId, DEBUNKED, 1 hours);
        court.appeal(externalId, "");
        ruleOn(challengeId, FAILED);
        AccuracyDispute memory finalized = manager.dispute(challengeId);
        assertEq(finalized.currentRound, 2);
        assertEq(uint256(finalized.finalRuling), FAILED);
    }

    function testCancellationOfIncreaseAndMeritsSplitPreservePausedIntegral() public {
        uint256 id = publish();
        claims.initiateBondAdjustment{value: 1}(id, BOND + 1);
        uint256 liveBlocks = 4;
        vm.roll(vm.getBlockNumber() + liveBlocks);
        uint256 challengeId = file(id, CHALLENGER, ReasonType.NonFalsifiable);
        assertEq(manager.creditOf(address(this)), 1);
        assertEq(readClaim(id).bondAdjustmentEffectiveAt, 0);
        vm.expectRevert(IClaimRegistry.WrongState.selector);
        claims.initiateAmendment(id);
        uint256 disputeBlocks = 7;
        vm.roll(vm.getBlockNumber() + disputeBlocks);
        ruleOn(challengeId, FAILED);
        Claim memory c = readClaim(id);
        assertEq(uint256(c.operationalState), uint256(OperationalState.Live));
        assertEq(c.confidenceIntegral, BOND * liveBlocks);
        assertEq(c.lastConfidenceAccrualBlock, vm.getBlockNumber());
        assertEq(uint256(c.adjudicationOutcome), FAILED);
        assertEq(uint256(c.adjudicationSource), uint256(AdjudicationSource.DDR));
        assertEq(ledger.reputation(poolId, address(this)).repWad, 2 * WAD);
        assertEq(manager.creditOf(address(this)), 188);
        assertEq(inflows[poolId][Inflow.FailedChallengeShare], 63);
        assertEq(address(claims).balance, BOND);
        vm.roll(vm.getBlockNumber() + 1);
        assertEq(integral(id), BOND * (liveBlocks + 1));
    }

    function testDefenseRestoresPendingEditThenResetsOnlyCurrentOutcome() public {
        uint256 id = publish();
        uint256 liveBlocks = 2;
        vm.roll(vm.getBlockNumber() + liveBlocks);
        claims.initiateAmendment(id);
        uint256 challengeId = file(id, CHALLENGER, ReasonType.TemplateViolation);
        RevisionInput memory r = content();
        r.claimManifestCid = "next";
        vm.expectRevert(IClaimRegistry.WrongState.selector);
        claims.finalizeAmendment(id, r);
        ruleOn(challengeId, FAILED);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.PendingEdit));
        assertEq(uint256(readClaim(id).adjudicationOutcome), FAILED);
        assertEq(uint256(readClaim(id).adjudicationSource), uint256(AdjudicationSource.DDR));
        uint256 resumedEditingBlocks = 8;
        vm.roll(vm.getBlockNumber() + resumedEditingBlocks);
        assertEq(integral(id), BOND * liveBlocks);
        claims.finalizeAmendment(id, r);
        Claim memory c = readClaim(id);
        assertEq(c.lastResolvedChallengeId, challengeId);
        assertEq(c.lastResolvedRevision, 1);
        assertEq(uint256(c.lastResolvedAdjudicationOutcome), FAILED);
        assertEq(uint256(c.adjudicationOutcome), uint256(AdjudicationOutcome.Unchallenged));
        assertEq(uint256(c.adjudicationSource), uint256(AdjudicationSource.None));
        assertEq(c.confidenceIntegral, 0);
        assertEq(manager.challenge(challengeId).challengedManifestCid, content().claimManifestCid);
    }

    function testAPausedWithdrawalResumesItsRemainingWaitOnceNoChallengeIsLeft() public {
        uint256 id = publish();
        claims.initiateWithdrawal(id);
        uint256 wait = readClaim(id).withdrawalAvailableAt - block.timestamp;
        uint256 left = 1;
        vm.warp(block.timestamp + wait - left);
        uint256 first = file(id, CHALLENGER, ReasonType.Debunking);
        uint256 queued = file(id, CHALLENGER, ReasonType.Debunking);
        assertEq(readClaim(id).withdrawalAvailableAt, 0);
        assertEq(uint256(readClaim(id).preChallengeOperationalState), uint256(OperationalState.WithdrawPending));
        vm.expectRevert(IClaimRegistry.WrongState.selector);
        claims.initiateWithdrawal(id);
        vm.warp(block.timestamp + wait);
        ruleOn(first, FAILED);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Challenged));
        vm.warp(block.timestamp + manager.cancellationWindowSeconds() - 1);
        vm.prank(CHALLENGER);
        manager.cancelChallenge(queued);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.WithdrawPending));
        assertEq(readClaim(id).withdrawalAvailableAt, block.timestamp + left);
        vm.expectRevert(IClaimRegistry.NotReady.selector);
        claims.completeWithdrawal(id);
        vm.warp(block.timestamp + left);
        vm.expectRevert(IClaimRegistry.WithdrawalDue.selector);
        manager.quoteChallenge(id);
        assertFalse(exited[id]);
        claims.completeWithdrawal(id);
        assertTrue(exited[id]);
        assertEq(readClaim(id).pausedWithdrawalSeconds, 0);
    }

    function testDebunkingEndsAPausedWithdrawal() public {
        uint256 id = publish();
        claims.initiateWithdrawal(id);
        uint256 challengeId = file(id, CHALLENGER, ReasonType.Debunking);
        assertGt(readClaim(id).pausedWithdrawalSeconds, 0);
        ruleOn(challengeId, DEBUNKED);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Closed));
        assertEq(readClaim(id).pausedWithdrawalSeconds, 0);
        assertEq(readClaim(id).withdrawalAvailableAt, 0);
    }

    function testDebunkOneClaimLeavesOtherClaimsWithIdenticalContentIndependent() public {
        uint256 id = publish();
        uint256 other = publish();
        uint256 challengeId = file(id, CHALLENGER, ReasonType.TemplateViolation);
        uint256 disputeBlocks = 7;
        vm.roll(vm.getBlockNumber() + disputeBlocks);
        ruleOn(challengeId, DEBUNKED);
        assertTrue(exited[id]);
        assertFalse(exited[other]);
        assertEq(integral(other), BOND * disputeBlocks);
        assertEq(readClaim(id).authorBondWei, 0);
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Closed));
        assertEq(uint256(readClaim(id).adjudicationSource), uint256(AdjudicationSource.DDR));
        assertEq(uint256(manager.dispute(challengeId).finalRuling), DEBUNKED);
        assertEq(manager.creditOf(CHALLENGER), BOND + manager.challenge(challengeId).quote.counterStakeWei);
        vm.expectRevert(IClaimRegistry.WrongState.selector);
        manager.quoteChallenge(id);
        vm.roll(vm.getBlockNumber() + 1);
        assertEq(integral(other), BOND * (disputeBlocks + 1));
        assertEq(readClaim(other).authorBondWei, BOND);
        uint256 fresh = publish();
        assertEq(uint256(readClaim(id).operationalState), uint256(OperationalState.Closed));
        assertEq(uint256(readClaim(fresh).adjudicationOutcome), uint256(AdjudicationOutcome.Unchallenged));
        assertEq(integral(fresh), 0);
    }

    function testEveryFiledReasonIsRecordedApartFromTheVerdictAndCanDebunk() public {
        for (uint256 i; i <= uint256(type(ReasonType).max); ++i) {
            uint256 id = publish();
            uint256 challengeId = file(id, CHALLENGER, ReasonType(i));
            assertEq(uint256(manager.challenge(challengeId).reasonType), i);
            assertEq(uint256(manager.challenge(challengeId).outcome), uint256(AdjudicationOutcome.Unchallenged));
            uint256 creditBefore = manager.creditOf(CHALLENGER);
            ruleOn(challengeId, DEBUNKED);
            assertEq(uint256(manager.challenge(challengeId).status), uint256(ChallengeStatus.Finalized));
            Challenge memory settled = manager.challenge(challengeId);
            assertEq(uint256(settled.reasonType), i);
            assertEq(uint256(settled.outcome), DEBUNKED);
            assertEq(manager.creditOf(CHALLENGER) - creditBefore, BOND + settled.quote.counterStakeWei);
            Claim memory c = readClaim(id);
            assertEq(uint256(c.operationalState), uint256(OperationalState.Closed));
            assertEq(uint256(c.adjudicationOutcome), DEBUNKED);
            assertEq(c.authorBondWei, 0);
        }
    }

    function testDisputeAndQueueRecordsCarryTheirProviderAndTimes() public {
        publish();
        uint256 id = publish();
        uint256 active = file(id, CHALLENGER, ReasonType.Debunking);
        uint256 queuedAt = 1000;
        vm.warp(queuedAt);
        uint256 queued = file(id, address(0xc2), ReasonType.Debunking);
        assertEq(manager.challenge(queued).queuedAt, queuedAt);
        assertEq(manager.challenge(active).queuedAt, 0);
        assertEq(manager.dispute(active).challengeId, active);
        assertEq(manager.dispute(active).claimId, id);
        assertEq(manager.challenge(active).linkedDisputeId, active);
        assertEq(manager.dispute(active).ddrProviderId, pools.challengeParams(poolId).ddrProviderId);
        assertEq(manager.dispute(active).finalizedAt, 0);
        uint256 finalizedAt = 2 * queuedAt;
        vm.warp(finalizedAt);
        ruleOn(active, DEBUNKED);
        assertEq(manager.dispute(active).finalizedAt, finalizedAt);
        manager.collectRefund(queued);
        assertEq(uint256(manager.challenge(queued).status), uint256(ChallengeStatus.Refunded));
    }

    function testActivationAndRulingSpeakTheArbitrationStandard() public {
        uint256 id = publish();
        IArbitrator standard = IArbitrator(address(court));
        uint256 rulingChoices = 2;
        uint256 noAppealWindow = 0;
        uint256 externalId = 1;
        uint256 challengeId = 1;
        bytes memory extraData = pools.challengeParams(poolId).arbitratorExtraData;
        vm.expectCall(address(court), ARBITRATION_FEE, abi.encodeCall(ICourt.createDispute, (rulingChoices, extraData)));
        vm.expectEmit(address(manager));
        emit IArbitrable.Evidence(standard, challengeId, CHALLENGER, evidenceRef().uriOrCid);
        vm.expectEmit(address(manager));
        emit IArbitrable.MetaEvidence(poolId, pools.pool(poolId).config.evidencePolicy.cid);
        vm.expectEmit(address(manager));
        emit IArbitrable.Dispute(standard, externalId, poolId, challengeId);
        assertEq(file(id, CHALLENGER, ReasonType.Debunking), challengeId);
        assertEq(manager.dispute(challengeId).externalDisputeId, externalId);
        court.advancePhase(externalId);
        court.advancePhase(externalId);
        court.giveRuling(externalId, FAILED, noAppealWindow);
        vm.expectEmit(address(manager));
        emit IArbitrable.Ruling(standard, externalId, FAILED);
        court.executeRuling(externalId);
    }

    function testAppealAndExecutablePhasesAreMirroredAsTheCourtReachesThem() public {
        uint256 challengeId = file(publish(), CHALLENGER, ReasonType.Debunking);
        uint256 externalId = manager.dispute(challengeId).externalDisputeId;
        uint256 appealWindow = 1 days;
        court.advancePhase(externalId);
        court.advancePhase(externalId);
        court.giveRuling(externalId, FAILED, appealWindow);
        AccuracyDispute memory appealable = manager.dispute(challengeId);
        assertEq(uint256(appealable.phase), uint256(DisputePhase.Appeal));
        vm.warp(appealable.appealDeadline);
        assertEq(uint256(manager.dispute(challengeId).phase), uint256(DisputePhase.Executable));
    }
}
