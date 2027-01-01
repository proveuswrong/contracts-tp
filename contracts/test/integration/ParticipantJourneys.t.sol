// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceFixture} from "./RelevanceFixture.sol";
import {AdjudicationOutcome} from "../../src/core/challenge/IChallengeSubject.sol";
import {OperationalState} from "../../src/truthpost/ClaimRegistryApi.sol";
import {StakeStatus} from "../../src/core/relevance/ICuratorStakeLedger.sol";
import {CancelReason} from "../../src/core/relevance/RelevanceTypes.sol";
import {
    EntitlementKind,
    IAppealChainsErrors,
    LevelRecord,
    LevelStatus,
    ScoreOrigin
} from "../../src/core/appeals/IAppealChains.sol";

/// @notice Authors and curators who also back an appeal are ordinary backers, and scores outlive later events.
contract ParticipantJourneysTest is RelevanceFixture {
    function test_backingAnAppealLeavesUtilityStakeAndTicketsUnchanged() public {
        (,, uint256 level) = ordinaryRuling();
        uint256 available = stakes.available(pool, curator);
        uint256 tickets = stakes.ticketsAt(pool, curator, vm.getBlockNumber());
        assertGt(tickets, 0);
        uint256 target = appeals.level(level).positionTargetWei;
        vm.deal(curator, target);
        fund(level, LOW, curator, target);
        assertEq(stakes.available(pool, curator), available);
        assertEq(stakes.ticketsAt(pool, curator, vm.getBlockNumber()), tickets);
        assertEq(curator.balance, 0);
    }

    function test_authorAndDraftedCuratorBackAnAppealOnOrdinaryTerms() public {
        (uint256 item, uint256 roundId, uint256 level) = ordinaryRuling();
        bytes memory claimBefore = abi.encode(current(item));
        uint256 target = appeals.level(level).positionTargetWei;
        vm.deal(curator, target);
        uint256 low = fund(level, LOW, curator, target);
        uint256 high = fund(level, HIGH, author, target);
        _serveAppealJury(level);
        uint256 appealFee = appeals.level(level).feeCeilingWei;
        gradeAndReward(roundId);
        assertEq(budget.entitlement(curator), ordinaryReserve + appealFee);
        assertEq(curator.balance, 0);
        uint256 timesCloserToTheRuling = 5;
        assertEq(_payout(high), timesCloserToTheRuling * _payout(low));
        assertEq(_payout(high) + _payout(low) + appealFee, 2 * target);
        assertEq(abi.encode(current(item)), claimBefore);
    }

    function _serveAppealJury(uint256 level) private {
        uint256 roundId = startJury(level);
        uint256 latest = issue(roundId, APPEAL_REPORT);
        assertGt(engine.seat(roundId, curator).seats, 0);
        vm.warp(appeals.level(latest).admissionClosesAt);
    }

    function _payout(uint256 contribution) private view returns (uint256 amount) {
        (, amount,) = appeals.entitlement(contribution);
    }

    function test_leavingThePoolReleasesNoAppealContribution() public {
        (,, uint256 level) = ordinaryRuling();
        deposit(backer, ordinaryLock);
        uint256 contribution = fund(level, LOW, backer, appeals.level(level).positionTargetWei);
        vm.startPrank(backer);
        stakes.exit(pool);
        assertEq(uint256(stakes.stakeOf(pool, backer).status), uint256(StakeStatus.Exited));
        (EntitlementKind kind,,) = appeals.entitlement(contribution);
        assertEq(uint256(kind), uint256(EntitlementKind.Locked));
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.NothingToCollect.selector, contribution));
        appeals.collect(contribution);
    }

    function test_aFinalScoreSurvivesAFailedRoundAndTheAuthorsOtherDebunkedClaim() public {
        uint256 cadence = config.relevance.cadenceSeconds;
        (uint256 item,, uint256 level) = ordinaryRuling();
        bytes memory score = abi.encode(claims.relevanceScore(item));
        assertEq(uint256(claims.relevanceScore(item).origin), uint256(ScoreOrigin.JuryRuling));
        vm.warp(appeals.level(level).admissionClosesAt);
        uint256 other = post(pool);
        assertEq(uint256(claims.relevanceScore(other).origin), uint256(ScoreOrigin.None));
        rule(file(other, challenger), AdjudicationOutcome.Debunked);
        assertEq(abi.encode(claims.relevanceScore(item)), score);
        vm.warp(vm.getBlockTimestamp() + cadence);
        topUp(ordinaryReserve);
        uint256 dueItems = 2;
        scheduler.processDue(pool, dueItems);
        uint256 failing = scheduler.activeOrdinaryRound(pool, item);
        draw(failing);
        complete(failing);
        assertEq(uint256(engine.round(failing).cancelReason), uint256(CancelReason.QuorumFailed));
        vm.warp(vm.getBlockTimestamp() + cadence);
        assertEq(abi.encode(claims.relevanceScore(item)), score);
    }

    function test_aFailedAppealQuorumReopensNothingAndKeepsTheScoreAndEarnedFees() public {
        (uint256 item,, uint256 level) = ordinaryRuling();
        bytes memory score = abi.encode(claims.relevanceScore(item));
        assertEq(uint256(claims.relevanceScore(item).origin), uint256(ScoreOrigin.JuryRuling));
        contest(level);
        LevelRecord memory committed = appeals.level(level);
        uint256 failing = startJury(level);
        uint8 unproposed = HIGH + 1;
        uint256 anyPayment = 1;
        assertLt(vm.getBlockTimestamp(), committed.fundingClosesAt);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.AdmissionClosed.selector, level));
        appeals.fund{value: anyPayment}(level, unproposed);
        draw(failing);
        complete(failing);
        assertEq(uint256(engine.round(failing).cancelReason), uint256(CancelReason.QuorumFailed));
        assertEq(abi.encode(claims.relevanceScore(item)), score);
        address[] memory owners = new address[](1);
        owners[0] = curator;
        budget.collect(owners);
        assertEq(curator.balance, ordinaryReserve);
        vm.warp(committed.fundingClosesAt);
        assertEq(appeals.level(level).admissionClosesAt, committed.admissionClosesAt);
        assertEq(appeals.level(level).fundingClosesAt, committed.fundingClosesAt);
        uint8[2] memory proposals = [LOW, unproposed];
        for (uint256 i; i < proposals.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.FundingClosed.selector, level));
            appeals.fund{value: anyPayment}(level, proposals[i]);
        }
    }

    function test_anUnfundedAppealAndItsTermsStayWithTheAssessedRevision() public {
        (uint256 item,, uint256 level) = ordinaryRuling();
        uint32 assessedRevision = current(item).currentRevision;
        bytes memory score = abi.encode(claims.relevanceScore(item));
        assertEq(uint256(claims.relevanceScore(item).origin), uint256(ScoreOrigin.JuryRuling));
        uint256 contributed = appeals.level(level).minFirstContributionWei;
        uint256 partialFunding = fund(level, LOW, backer, contributed);
        LevelRecord memory opened = appeals.level(level);
        amend(item, "second revision");
        assertEq(abi.encode(appeals.level(level)), abi.encode(opened));
        vm.warp(opened.fundingClosesAt);
        (LevelStatus status,) = appeals.levelStatus(level);
        assertEq(uint256(status), uint256(LevelStatus.FinalUnfunded));
        assertEq(abi.encode(appeals.adoptedScore(pool, item, assessedRevision)), score);
        assertEq(uint256(claims.relevanceScore(item).origin), uint256(ScoreOrigin.None));
        assertEq(_payout(partialFunding), contributed);
    }

    function test_exitDuringAnAppealKeepsItsDrawnRetryDeadlinesFeeAndReturnedBond() public {
        (uint256 item,, uint256 level) = ordinaryRuling();
        (uint256 low, uint256 high) = contest(level);
        topUp(ordinaryReserve);
        uint256 failing = startJury(level);
        LevelRecord memory committed = appeals.level(level);
        draw(failing);
        complete(failing);
        assertEq(uint256(engine.round(failing).cancelReason), uint256(CancelReason.QuorumFailed));
        (LevelStatus status,) = appeals.levelStatus(level);
        assertEq(uint256(status), uint256(LevelStatus.JuryActive));
        vm.prank(author);
        claims.initiateWithdrawal(item);
        uint256 exitAt = current(item).withdrawalAvailableAt;
        assertEq(exitAt, vm.getBlockTimestamp() + config.withdrawalCooldownSeconds);
        uint256 retryAt = engine.retryAvailableAt(committed.juryId);
        vm.warp(exitAt > retryAt ? exitAt : retryAt);
        uint256 retry = engine.retryJury(committed.juryId);
        draw(retry);
        bytes memory positions = _positions(low, high);
        bytes memory reserved = abi.encode(budget.budget(pool));
        bytes memory timetable = abi.encode(engine.round(retry).timetable);
        vm.prank(author);
        claims.completeWithdrawal(item);
        assertEq(uint256(current(item).operationalState), uint256(OperationalState.Withdrawn));
        assertEq(abi.encode(engine.round(retry).timetable), timetable);
        assertEq(abi.encode(appeals.level(level)), abi.encode(committed));
        assertEq(_positions(low, high), positions);
        assertEq(abi.encode(budget.budget(pool)), reserved);
        vote(retry, APPEAL_REPORT);
        complete(retry);
        uint256 next = appeals.levelReferencing(retry);
        assertEq(
            appeals.level(next).admissionClosesAt, vm.getBlockTimestamp() + config.relevance.appealAdmissionSeconds
        );
        contest(next);
        assertNotEq(startJury(next), 0);
        assertEq(budget.entitlement(curator), ordinaryReserve + committed.feeCeilingWei);
        assertEq(challenges.creditOf(author), BOND);
        assertEq(current(item).authorBondWei, 0);
    }

    function _positions(uint256 low, uint256 high) private view returns (bytes memory) {
        uint256 lowPosition = appeals.contribution(low).positionId;
        uint256 highPosition = appeals.contribution(high).positionId;
        return abi.encode(appeals.position(lowPosition), appeals.position(highPosition));
    }
}
