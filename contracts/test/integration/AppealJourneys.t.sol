// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceFixture} from "./RelevanceFixture.sol";
import {OperationalState} from "../../src/truthpost/ClaimRegistryApi.sol";
import {AdjudicationOutcome} from "../../src/core/challenge/IChallengeSubject.sol";
import {
    LevelRecord,
    LevelStatus,
    ScoreOrigin,
    EntitlementKind,
    AdoptedScore
} from "../../src/core/appeals/IAppealChains.sol";
import {RoundStatus} from "../../src/core/relevance/RelevanceTypes.sol";

contract AppealJourneysTest is RelevanceFixture {
    function test_amendmentDoesNotRetargetJuryOrForfeitureAndWaitsFullCadence() public {
        (uint256 item, uint256 original, uint256 level) = ordinaryRuling();
        LevelRecord memory terms = appeals.level(level);
        uint32 revision = current(item).currentRevision;
        (uint256 low, uint256 high) = contest(level);
        amend(item, "new edition");
        uint32 edited = current(item).currentRevision;
        assertNotEq(revision, edited);
        assertEq(appeals.level(level).fundingClosesAt, terms.fundingClosesAt);
        assertEq(address(appeals).balance, 2 * terms.positionTargetWei);
        assertNoAssessment(item, edited);
        uint256 next = startJury(level);
        assertEq(engine.round(next).target.targetId, claims.revision(item, revision).targetId);
        uint256 later = issue(next, APPEAL_REPORT);
        assertNoAssessment(item, edited);
        assertEq(appeals.adoptedScore(pool, item, revision).sourceId, next);
        assertEntitlement(low, EntitlementKind.Locked, 0);
        assertEntitlement(high, EntitlementKind.Locked, 0);
        assertEq(budget.entitlement(curator), ordinaryFees + terms.feeCeilingWei);
        LevelRecord memory further = appeals.level(later);
        uint256 unopposed = fund(later, LOW, backer, further.positionTargetWei);
        vm.warp(further.admissionClosesAt);
        assertEntitlement(unopposed, EntitlementKind.Refund, further.positionTargetWei);
        assertEntitlement(low, EntitlementKind.Payout, 2 * terms.positionTargetWei - terms.feeCeilingWei);
        assertEntitlement(high, EntitlementKind.Payout, 0);
        assertNoAssessment(item, edited);
        AdoptedScore memory historical = appeals.adoptedScore(pool, item, revision);
        assertEq(uint256(historical.origin), uint256(ScoreOrigin.Forfeiture));
        assertEq(historical.numerator, LOW);
        settleAgainstLastJury(original, next);
        resumeAfterCadence(item, further.admissionClosesAt, edited);
    }

    function settleAgainstLastJury(uint256 original, uint256 next) private {
        (bool finality, uint256 referenceRound) = appeals.committeeReference(original);
        assertTrue(finality);
        assertEq(referenceRound, next);
        uint256 created = stakes.committeeEscrow(original);
        assertGt(created, 0);
        assertEq(stakes.committeeEscrow(next), 0);
        gradeAndReward(original);
        gradeAndReward(next);
        assertEq(stakes.poolTokenBalance(pool), ordinaryLock + created);
        assertEq(stakes.stakeOf(pool, curator).locked, 0);
    }

    function test_debunkCancelsUnprotectedFundingButPreservesServiceFee() public {
        (uint256 item,, uint256 level) = ordinaryRuling();
        uint256 target = appeals.level(level).positionTargetWei;
        uint256 full = fund(level, LOW, backer, target);
        uint256 short = fund(level, HIGH, author, target - 1);
        rule(file(item, challenger), AdjudicationOutcome.Debunked);
        (LevelStatus status,) = appeals.levelStatus(level);
        assertEq(uint256(status), uint256(LevelStatus.CancelledByExit));
        assertEq(uint256(current(item).operationalState), uint256(OperationalState.Closed));
        assertEntitlement(full, EntitlementKind.Refund, target);
        assertEntitlement(short, EntitlementKind.Refund, target - 1);
        vm.expectRevert();
        appeals.fund{value: 1}(level, HIGH);
        vm.expectRevert();
        appeals.commitAppealJury(level);
        uint256 available = budget.budget(pool).unencumberedWei;
        appeals.collect(short);
        appeals.collect(full);
        assertEq(address(appeals).balance, 0);
        assertEq(budget.budget(pool).unencumberedWei, available);
        assertEq(budget.entitlement(curator), ordinaryFees);
        assertEq(challenges.creditOf(author), 0);
    }

    function test_exitAtAdmissionDeadlineRespectsUnrecordedForfeiture() public {
        (uint256 item,, uint256 level) = ordinaryRuling();
        LevelRecord memory terms = appeals.level(level);
        uint256 id = fund(level, LOW, backer, terms.positionTargetWei);
        uint256 challenge = file(item, challenger);
        vm.warp(terms.admissionClosesAt);
        rule(challenge, AdjudicationOutcome.Debunked);
        AdoptedScore memory result = appeals.adoptedScore(pool, item, current(item).currentRevision);
        assertEq(uint256(result.origin), uint256(ScoreOrigin.Forfeiture));
        assertEq(result.numerator, LOW);
        assertEntitlement(id, EntitlementKind.Refund, terms.positionTargetWei);
    }

    function test_withdrawalKeepsContestAndRetryReservationWithoutReopeningPublication() public {
        (uint256 item,, uint256 level) = ordinaryRuling();
        (uint256 low,) = contest(level);
        uint256 subsidy = ordinaryReserve / 2;
        topUp(subsidy);
        withdraw(item);
        assertEq(challenges.creditOf(author), BOND);
        assertEntitlement(low, EntitlementKind.Locked, 0);
        uint256 first = startJury(level);
        LevelRecord memory terms = appeals.level(level);
        assertEq(terms.poolReservedWei, subsidy);
        assertEq(terms.potReservedWei, terms.feeCeilingWei - subsidy);
        draw(first);
        complete(first);
        assertEq(uint256(engine.round(first).status), uint256(RoundStatus.Cancelled));
        assertEq(budget.budget(pool).reservedWei, subsidy);
        assertEq(budget.entitlement(curator), ordinaryFees);
        topUp(terms.feeCeilingWei);
        vm.warp(engine.retryAvailableAt(terms.juryId));
        uint256 retry = engine.retryJury(terms.juryId);
        assertEq(engine.round(retry).target.targetId, engine.round(first).target.targetId);
        uint256 latest = issue(retry, APPEAL_REPORT);
        assertEq(appeals.level(level).contestFeeShareWei, terms.potReservedWei);
        assertEq(budget.budget(pool).unencumberedWei, terms.feeCeilingWei);
        vm.warp(appeals.level(latest).admissionClosesAt);
        appeals.collect(low);
        assertEq(uint256(current(item).operationalState), uint256(OperationalState.Withdrawn));
        assertEq(challenges.creditOf(author), BOND);
        assertEq(address(claims).balance, 0);
        assertEq(scheduler.processDue(pool, 1), 0);
    }

    function test_anAppealWhoseJuryIsNeverDrawnMakesItsBackersRefundableAndKeepsTheScore() public {
        (uint256 item, uint256 ordinaryRound, uint256 level) = ordinaryRuling();
        (uint256 low, uint256 high) = contest(level);
        topUp(ordinaryReserve);
        uint256 attempt = startJury(level);
        uint256 jury = appeals.level(level).juryId;
        assertEq(budget.budget(pool).unencumberedWei, 0);
        missDraw(attempt);
        while (engine.retryAvailableAt(jury) != 0) {
            assertEntitlement(low, EntitlementKind.Locked, 0);
            vm.warp(engine.retryAvailableAt(jury));
            missDraw(engine.retryJury(jury));
        }
        uint256 target = appeals.level(level).positionTargetWei;
        assertEntitlement(low, EntitlementKind.Refund, target);
        assertEntitlement(high, EntitlementKind.Refund, target);
        assertEq(budget.budget(pool).unencumberedWei, ordinaryReserve);
        AdoptedScore memory score = appeals.adoptedScore(pool, item, current(item).currentRevision);
        assertEq(score.sourceId, ordinaryRound);
        (bool isFinal,,,) = appeals.chainFinality(appeals.level(level).chainId);
        assertTrue(isFinal);
    }

    function test_priorContestAlsoProtectsLaterIncompleteFundingAtClosure() public {
        (uint256 item,, uint256 level) = ordinaryRuling();
        (uint256 earlier,) = contest(level);
        uint256 appealRound = startJury(level);
        uint256 latest = issue(appealRound, APPEAL_REPORT);
        LevelRecord memory terms = appeals.level(latest);
        uint256 unfinished = fund(latest, HIGH, author, terms.positionTargetWei - 1);
        rule(file(item, challenger), AdjudicationOutcome.Debunked);
        assertEntitlement(earlier, EntitlementKind.Locked, 0);
        assertEntitlement(unfinished, EntitlementKind.Locked, 0);
        fund(latest, HIGH, challenger, 1);
        vm.warp(terms.admissionClosesAt);
        assertEntitlement(unfinished, EntitlementKind.Refund, terms.positionTargetWei - 1);
        assertEntitlement(earlier, EntitlementKind.Payout, 0);
        assertEq(uint256(current(item).operationalState), uint256(OperationalState.Closed));
    }

    function missDraw(uint256 attempt) private {
        vm.warp(engine.round(attempt).timetable.randomnessDeadline);
        engine.draft(attempt);
    }

    function assertEntitlement(uint256 id, EntitlementKind kind, uint256 weiAmount) private view {
        (EntitlementKind actual, uint256 amount, bool paid) = appeals.entitlement(id);
        assertEq(uint256(actual), uint256(kind));
        assertEq(amount, weiAmount);
        assertFalse(paid);
    }

    function assertNoAssessment(uint256 item, uint32 revision) private view {
        assertEq(uint256(appeals.adoptedScore(pool, item, revision).origin), uint256(ScoreOrigin.None));
        assertEq(uint256(claims.relevanceScore(item).origin), uint256(ScoreOrigin.None));
    }

    function resumeAfterCadence(uint256 item, uint64 clearedAt, uint32 revision) private {
        topUp(ordinaryReserve);
        uint256 eligible = uint256(clearedAt) + config.relevance.cadenceSeconds;
        vm.warp(eligible - 1);
        scheduler.wake(pool, item);
        assertEq(scheduler.processDue(pool, 1), 0);
        vm.warp(eligible);
        scheduler.wake(pool, item);
        scheduler.processDue(pool, 1);
        uint256 next = scheduler.activeOrdinaryRound(pool, item);
        assertNotEq(next, 0);
        assertEq(engine.round(next).target.revision, revision);
        issue(next, 0);
        AdoptedScore memory zero = appeals.adoptedScore(pool, item, revision);
        assertEq(uint256(zero.origin), uint256(ScoreOrigin.JuryRuling));
        assertEq(zero.numerator, 0);
        assertGt(zero.denominator, 0);
        assertEq(abi.encode(claims.relevanceScore(item)), abi.encode(zero));
    }
}
