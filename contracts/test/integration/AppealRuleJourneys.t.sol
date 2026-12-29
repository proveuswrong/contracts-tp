// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceFixture} from "./RelevanceFixture.sol";
import {AdjudicationOutcome} from "../../src/core/challenge/IChallengeSubject.sol";
import {OperationalState, RevisionInput} from "../../src/truthpost/ClaimRegistryApi.sol";
import {RelevanceEngine} from "../../src/core/relevance/RelevanceEngine.sol";
import {CancelReason} from "../../src/core/relevance/RelevanceTypes.sol";
import {EntitlementKind, IAppealChainsErrors, LevelRecord, LevelStatus} from "../../src/core/appeals/IAppealChains.sol";

/// @notice What exits, failed juries, fees and later rounds change around an appeal, and what they never change.
contract AppealRuleJourneysTest is RelevanceFixture {
    uint256 private constant MAX_DUE_ITEMS = 10;
    uint256 private constant LONG_WAIT = 60 days;
    uint256 private constant FAILED_ATTEMPTS = 2;
    uint256 private constant MOST_UNOPPOSED_POSITIONS = 1;
    uint256 private constant MOST_PARTIAL_POSITIONS = 2;
    uint256 private constant ONE_WEI = 1;
    uint16 private constant LATER_REPORT = 0;

    enum Field {
        None,
        Manifest,
        Body,
        Evidence,
        History,
        ClaimTemplate,
        EvidencePolicy,
        RelevancePolicy
    }

    function test_exitBeforeAContestRefundsAllFundingAndTouchesNoOtherProceeding() public {
        uint256 home = pool;
        pool = pools.createPool(config);
        uint256 foreignLevel = _contestWithRunningJury();
        uint256 foreignPool = pool;
        pool = home;
        uint256 otherLevel = _contestWithRunningJury();
        bytes32 foreignState = _levelPositionsAndReservation(foreignPool, foreignLevel);
        bytes32 otherState = _levelPositionsAndReservation(pool, otherLevel);
        for (uint256 full; full <= MOST_UNOPPOSED_POSITIONS; ++full) {
            for (uint256 short; short <= MOST_PARTIAL_POSITIONS; ++short) {
                _exitWith(full, short);
                assertEq(_levelPositionsAndReservation(pool, otherLevel), otherState);
            }
        }
        assertEq(_levelPositionsAndReservation(foreignPool, foreignLevel), foreignState);
        assertEq(uint256(_status(otherLevel)), uint256(LevelStatus.JuryActive));
    }

    function _contestWithRunningJury() private returns (uint256 level) {
        stakeSeveralRounds();
        (, level) = _ruledItem();
        contest(level);
        topUp(ordinaryReserve / 2);
        startJury(level);
    }

    function _exitWith(uint256 full, uint256 short) private {
        (uint256 item, uint256 level) = _ruledItem();
        uint256 target = appeals.level(level).positionTargetWei;
        bytes memory score = abi.encode(claims.relevanceScore(item));
        uint256 heldForOthers = address(appeals).balance;
        uint256[] memory contributions = new uint256[](full + short);
        uint256[] memory funded = new uint256[](contributions.length);
        for (uint256 i; i < contributions.length; ++i) {
            funded[i] = i < full ? target : target - ONE_WEI;
            contributions[i] = fund(level, uint8(LOW + i), backer, funded[i]);
        }
        uint256 challengeId = file(item, challenger);
        bytes memory poolBudget = abi.encode(budget.budget(pool));
        rule(challengeId, AdjudicationOutcome.Debunked);
        assertEq(uint256(_status(level)), uint256(LevelStatus.CancelledByExit));
        assertEq(abi.encode(claims.relevanceScore(item)), score);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.FundingClosed.selector, level));
        appeals.fund{value: ONE_WEI}(level, LOW);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAppealChainsErrors.LevelNotReadyForJury.selector, level, LevelStatus.CancelledByExit
            )
        );
        appeals.commitAppealJury(level);
        for (uint256 i; i < contributions.length; ++i) {
            _expectRefund(contributions[i], funded[i]);
        }
        assertEq(address(appeals).balance, heldForOthers);
        assertEq(abi.encode(budget.budget(pool)), poolBudget);
        (bool held,) = appeals.ordinaryRoundHold(pool, item);
        assertFalse(held);
        vm.warp(vm.getBlockTimestamp() + config.relevance.cadenceSeconds);
        topUp(ordinaryReserve);
        assertFalse(scheduler.wake(pool, item));
        assertEq(scheduler.processDue(pool, MAX_DUE_ITEMS), 0);
        assertGe(budget.budget(pool).unencumberedWei, ordinaryReserve);
    }

    function _expectRefund(uint256 contribution, uint256 amount) private {
        _expectEntitlement(contribution, EntitlementKind.Refund, amount);
        appeals.collect(contribution);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.NothingToCollect.selector, contribution));
        appeals.collect(contribution);
    }

    function test_aDrawnAttemptThatFailsAfterTheExitWaitsOutItsProofsAndOnlyActiveItemsRetry() public {
        (uint256 exited,, uint256 level) = ordinaryRuling();
        _toNextOrdinaryRound(level);
        uint256 active = post(pool);
        uint256 failing = _openRound(exited);
        uint256 alsoFailing = _openRound(active);
        draw(failing);
        draw(alsoFailing);
        bytes memory score = abi.encode(claims.relevanceScore(exited));
        rule(file(exited, challenger), AdjudicationOutcome.Debunked);
        vm.warp(engine.round(failing).timetable.proofCutoff - 1);
        vm.expectRevert(RelevanceEngine.OutsideWindow.selector);
        engine.complete(failing);
        complete(failing);
        complete(alsoFailing);
        assertEq(uint256(engine.round(failing).cancelReason), uint256(CancelReason.QuorumFailed));
        assertEq(appeals.levelReferencing(failing), 0);
        assertEq(abi.encode(claims.relevanceScore(exited)), score);
        assertEq(budget.entitlement(curator), ordinaryReserve);
        vm.warp(vm.getBlockTimestamp() + config.relevance.cadenceSeconds);
        assertEq(scheduler.processDue(pool, MAX_DUE_ITEMS), 1);
        assertNotEq(scheduler.activeOrdinaryRound(pool, active), 0);
        assertEq(scheduler.activeOrdinaryRound(pool, exited), 0);
    }

    function test_anAttemptDrawnBeforeTheExitStartsOneChainThatEndsByTheCommonRules() public {
        stakeSeveralRounds();
        (uint256 item, uint256 roundId) = schedule();
        draw(roundId);
        bytes32 target = engine.round(roundId).target.targetId;
        rule(file(item, challenger), AdjudicationOutcome.Debunked);
        vote(roundId, INITIAL_REPORT);
        complete(roundId);
        uint256 level = appeals.levelReferencing(roundId);
        (uint256 low, uint256 high) = contest(level);
        uint256 jury = startJury(level);
        assertEq(engine.round(jury).target.targetId, target);
        uint256 latest = issue(jury, APPEAL_REPORT);
        uint256 pot = address(appeals).balance;
        uint256 lone = fund(latest, LOW, backer, appeals.level(latest).positionTargetWei);
        vm.warp(appeals.level(latest).admissionClosesAt);
        assertEq(uint256(_status(latest)), uint256(LevelStatus.FinalForfeiture));
        LevelRecord memory terms = appeals.level(level);
        _expectEntitlement(lone, EntitlementKind.Refund, appeals.level(latest).positionTargetWei);
        _expectEntitlement(low, EntitlementKind.Payout, pot);
        _expectEntitlement(high, EntitlementKind.Payout, 0);
        topUp(ordinaryReserve);
        vm.warp(vm.getBlockTimestamp() + LONG_WAIT);
        assertFalse(scheduler.wake(pool, item));
        assertEq(scheduler.processDue(pool, MAX_DUE_ITEMS), 0);
        assertEq(appeals.latestChainOf(pool, item), terms.chainId);
        assertEq(uint256(current(item).operationalState), uint256(OperationalState.Closed));
    }

    function test_aLaterRoundNeverReopensASettlementOrLosesItsScoreToOne() public {
        (uint256 item, uint256 first, uint256 level) = ordinaryRuling();
        (uint256 low, uint256 high) = contest(level);
        uint256 jury = startJury(level);
        uint256 latest = issue(jury, APPEAL_REPORT);
        uint256 pot = address(appeals).balance;
        vm.warp(appeals.level(latest).admissionClosesAt);
        assertApproxEqAbs(_payout(low) + _payout(high), pot, ONE_WEI);
        assertGt(_payout(high), _payout(low));
        bytes memory owed = abi.encode(_payout(low), _payout(high));
        uint256 unsettled = vm.snapshotState();
        appeals.collect(low);
        _settleAfterALaterRound(item, latest, [first, jury], [low, high], owed);
        vm.revertToState(unsettled);
        amend(item, "second revision");
        _settleAfterALaterRound(item, latest, [first, jury], [low, high], owed);
    }

    function _settleAfterALaterRound(
        uint256 item,
        uint256 latest,
        uint256[2] memory rounds,
        uint256[2] memory contributions,
        bytes memory owed
    ) private {
        _toNextOrdinaryRound(latest);
        uint256 newLevel = issue(_openRound(item), LATER_REPORT);
        bytes memory score = abi.encode(claims.relevanceScore(item));
        assertEq(claims.relevanceScore(item).chainId, appeals.level(newLevel).chainId);
        assertEq(abi.encode(_payout(contributions[0]), _payout(contributions[1])), owed);
        (bool isFinal, uint256 referenceRound) = appeals.committeeReference(rounds[0]);
        assertTrue(isFinal);
        assertEq(referenceRound, rounds[1]);
        (,, bool alreadyCollected) = appeals.entitlement(contributions[0]);
        if (!alreadyCollected) appeals.collect(contributions[0]);
        appeals.collect(contributions[1]);
        gradeAndReward(rounds[0]);
        assertEq(abi.encode(_payout(contributions[0]), _payout(contributions[1])), owed);
        assertEq(abi.encode(claims.relevanceScore(item)), score);
        (bool held,) = appeals.ordinaryRoundHold(pool, item);
        assertTrue(held);
    }

    function test_everyLevelReservesAfreshAndEarnedFeesOutliveALaterLevelThatFailsToFund() public {
        (,, uint256 level) = ordinaryRuling();
        (uint256 low, uint256 high) = contest(level);
        topUp(ordinaryReserve);
        uint256 next = issue(startJury(level), APPEAL_REPORT);
        uint256 pot = address(appeals).balance;
        LevelRecord memory first = appeals.level(level);
        assertEq(first.poolReservedWei, ordinaryReserve);
        _collectFees(ordinaryReserve + first.feeCeilingWei);
        _expectEntitlement(low, EntitlementKind.Locked, 0);
        _expectEntitlement(high, EntitlementKind.Locked, 0);
        contest(next);
        uint256 secondJury = startJury(next);
        LevelRecord memory second = appeals.level(next);
        (, uint256 leftFromTheFirst) = budget.reservation(first.juryId);
        assertEq(leftFromTheFirst, 0);
        assertEq(second.poolReservedWei, 0);
        assertEq(second.potReservedWei, second.feeCeilingWei);
        uint256 unfunded = issue(secondJury, APPEAL_REPORT);
        assertEq(abi.encode(appeals.level(level)), abi.encode(first));
        fund(unfunded, LOW, backer, appeals.level(unfunded).minFirstContributionWei);
        vm.warp(appeals.level(unfunded).fundingClosesAt);
        assertEq(uint256(_status(unfunded)), uint256(LevelStatus.FinalUnfunded));
        assertApproxEqAbs(_payout(low) + _payout(high), pot, ONE_WEI);
        appeals.collect(low);
        assertEq(appeals.level(level).contestFeeShareWei, first.contestFeeShareWei);
        _collectFees(second.feeCeilingWei);
    }

    function _collectFees(uint256 expected) private {
        uint256 before = curator.balance;
        address[] memory owners = new address[](1);
        owners[0] = curator;
        budget.collect(owners);
        assertEq(curator.balance - before, expected);
    }

    function test_failedAppealJuriesSpendReleaseAndChangeNothingThatTheLevelRecorded() public {
        (uint256 item,, uint256 level) = ordinaryRuling();
        LevelRecord memory opened = appeals.level(level);
        contest(level);
        uint256 duplicate = fund(level, LOW, author, ONE_WEI);
        assertEq(duplicate, 0);
        uint256 subsidy = ordinaryReserve / 2;
        topUp(subsidy);
        uint256 attempt = startJury(level);
        bytes32 recorded = _levelPositionsAndReservation(pool, level);
        uint256 competitor = post(pool);
        uint256 plannedSeats = engine.round(attempt).plannedSeats;
        for (uint256 i; i < FAILED_ATTEMPTS; ++i) {
            draw(attempt);
            complete(attempt);
            assertEq(uint256(engine.round(attempt).cancelReason), uint256(CancelReason.QuorumFailed));
            vm.warp(vm.getBlockTimestamp() + LONG_WAIT);
            assertEq(_levelPositionsAndReservation(pool, level), recorded);
            assertEq(uint256(_status(level)), uint256(LevelStatus.JuryActive));
            assertEq(scheduler.processDue(pool, MAX_DUE_ITEMS), 0);
            attempt = engine.retryJury(appeals.level(level).juryId);
            assertEq(engine.round(attempt).plannedSeats, plannedSeats);
        }
        assertEq(scheduler.activeOrdinaryRound(pool, competitor), 0);
        (bool held,) = appeals.ordinaryRoundHold(pool, item);
        assertTrue(held);
        assertEq(appeals.level(level).admissionClosesAt, opened.admissionClosesAt);
        assertEq(appeals.level(level).fundingClosesAt, opened.fundingClosesAt);
        assertEq(appeals.level(level).positionTargetWei, opened.positionTargetWei);
        topUp(opened.feeCeilingWei);
        issue(attempt, APPEAL_REPORT);
        assertEq(appeals.level(level).contestFeeShareWei, opened.feeCeilingWei - subsidy);
    }

    function test_reservedEarnedAndContributedEtherNeverFundsAnotherRound() public {
        (,, uint256 level) = ordinaryRuling();
        contest(level);
        uint256 subsidy = ordinaryReserve / 2;
        topUp(subsidy);
        startJury(level);
        bytes32 committed = _levelPositionsAndReservation(pool, level);
        uint256 item = post(pool);
        topUp(ordinaryReserve - ONE_WEI);
        assertGt(address(budget).balance, ordinaryReserve);
        assertEq(scheduler.processDue(pool, MAX_DUE_ITEMS), 0);
        topUp(ONE_WEI);
        assertEq(scheduler.processDue(pool, MAX_DUE_ITEMS), 1);
        assertNotEq(scheduler.activeOrdinaryRound(pool, item), 0);
        assertEq(budget.budget(pool).unencumberedWei, 0);
        assertEq(budget.budget(pool).reservedWei, subsidy + ordinaryReserve);
        assertEq(budget.entitlement(curator), ordinaryReserve);
        assertEq(_levelPositionsAndReservation(pool, level), committed);
    }

    function test_roundsThatCannotBeFundedOrDrawNobodyKeepOnlyTheirOwnRevisionsScore() public {
        (uint256 item, uint256 roundId, uint256 level) = ordinaryRuling();
        bytes memory score = abi.encode(claims.relevanceScore(item));
        _toNextOrdinaryRound(level);
        gradeAndReward(roundId);
        vm.prank(curator);
        stakes.exit(pool);
        vm.roll(vm.getBlockNumber() + 1);
        assertEq(scheduler.processDue(pool, MAX_DUE_ITEMS), 0);
        assertEq(abi.encode(claims.relevanceScore(item)), score);
        _drawNobody(item);
        assertEq(abi.encode(claims.relevanceScore(item)), score);
        amend(item, "second revision");
        bytes memory unassessed = abi.encode(claims.relevanceScore(item));
        assertEq(claims.relevanceScore(item).denominator, 0);
        vm.warp(vm.getBlockTimestamp() + config.relevance.cadenceSeconds);
        _drawNobody(item);
        assertEq(abi.encode(claims.relevanceScore(item)), unassessed);
    }

    function _drawNobody(uint256 item) private {
        uint256 roundId = _openRound(item);
        bytes memory tokens = abi.encode(stakes.totals());
        makeRandomnessVisible();
        engine.draft(roundId);
        assertEq(uint256(engine.round(roundId).cancelReason), uint256(CancelReason.NoBackedSeat));
        assertEq(abi.encode(stakes.totals()), tokens);
        assertEq(appeals.levelReferencing(roundId), 0);
        assertEq(budget.budget(pool).reservedWei, 0);
    }

    function test_roundsAfterAHoldOrAFailureMeetEveryOrdinaryConditionAgain() public {
        (uint256 item,, uint256 level) = ordinaryRuling();
        uint256 cadence = config.relevance.cadenceSeconds;
        uint256 afterHold = _opensOnlyWhenDueFundedAndEligible(item, _nextOrdinaryRoundAt(level));
        draw(afterHold);
        complete(afterHold);
        assertEq(uint256(engine.round(afterHold).cancelReason), uint256(CancelReason.QuorumFailed));
        post(pool);
        assertEq(scheduler.processDue(pool, MAX_DUE_ITEMS), 1);
        _opensOnlyWhenDueFundedAndEligible(item, vm.getBlockTimestamp() + cadence);
    }

    function _opensOnlyWhenDueFundedAndEligible(uint256 item, uint256 dueAt) private returns (uint256 roundId) {
        uint256 underfunded = vm.snapshotState();
        topUp(ordinaryReserve);
        vm.warp(dueAt - 1);
        scheduler.processDue(pool, MAX_DUE_ITEMS);
        assertEq(scheduler.activeOrdinaryRound(pool, item), 0);
        vm.revertToState(underfunded);
        vm.warp(dueAt);
        assertLt(budget.budget(pool).unencumberedWei, ordinaryReserve);
        scheduler.processDue(pool, MAX_DUE_ITEMS);
        assertEq(scheduler.activeOrdinaryRound(pool, item), 0);
        uint256 challengeId = file(item, challenger);
        topUp(ordinaryReserve);
        scheduler.processDue(pool, MAX_DUE_ITEMS);
        assertEq(scheduler.activeOrdinaryRound(pool, item), 0);
        rule(challengeId, AdjudicationOutcome.ChallengeFailed);
        scheduler.processDue(pool, MAX_DUE_ITEMS);
        roundId = scheduler.activeOrdinaryRound(pool, item);
        assertNotEq(roundId, 0);
    }

    function test_aRoundPinsEveryContentReferenceAndPolicyVersionBeforeAnyReport() public {
        uint256 fields = uint256(type(Field).max) + 1;
        bytes32[] memory targets = new bytes32[](fields);
        for (uint256 i; i < fields; ++i) {
            uint256 clean = vm.snapshotState();
            targets[i] = _pinnedTarget(Field(i));
            vm.revertToState(clean);
            for (uint256 j; j < i; ++j) {
                assertNotEq(targets[i], targets[j]);
            }
        }
    }

    function _pinnedTarget(Field changed) private returns (bytes32 target) {
        if (changed == Field.ClaimTemplate) ++config.claimTemplate.version;
        if (changed == Field.EvidencePolicy) ++config.evidencePolicy.version;
        if (changed == Field.RelevancePolicy) ++config.relevancePolicy.version;
        pool = pools.createPool(config);
        RevisionInput memory content = article("report");
        if (changed == Field.Manifest) content.claimManifestCid = "other manifest";
        if (changed == Field.Body) content.articleBodyCid = "other body";
        if (changed == Field.History) content.revisionHistoryCid = "other history";
        if (changed == Field.Evidence) content.initialEvidenceCids[0] = "other evidence";
        vm.prank(author);
        uint256 item = claims.createClaim{value: BOND}(pool, content);
        stakeSeveralRounds();
        uint256 roundId = _openRound(item);
        target = engine.round(roundId).target.targetId;
        amend(item, "later edition");
        draw(roundId);
        assertEq(engine.round(roundId).target.targetId, target);
        vote(roundId, INITIAL_REPORT);
        complete(roundId);
        uint256 level = appeals.levelReferencing(roundId);
        contest(level);
        assertEq(engine.round(startJury(level)).target.targetId, target);
    }

    function _ruledItem() private returns (uint256 item, uint256 level) {
        item = post(pool);
        level = issue(_openRound(item), INITIAL_REPORT);
    }

    function _openRound(uint256 item) private returns (uint256 roundId) {
        topUp(ordinaryReserve);
        scheduler.processDue(pool, MAX_DUE_ITEMS);
        roundId = scheduler.activeOrdinaryRound(pool, item);
        assertNotEq(roundId, 0);
    }

    function _toNextOrdinaryRound(uint256 level) private {
        vm.warp(_nextOrdinaryRoundAt(level));
    }

    function _nextOrdinaryRoundAt(uint256 level) private view returns (uint256) {
        return uint256(appeals.level(level).admissionClosesAt) + config.relevance.cadenceSeconds;
    }

    function _status(uint256 level) private view returns (LevelStatus status) {
        (status,) = appeals.levelStatus(level);
    }

    function _levelPositionsAndReservation(uint256 poolId, uint256 level) private view returns (bytes32) {
        uint256[] memory positions = appeals.levelPositions(level);
        bytes memory state = abi.encode(poolId, appeals.level(level));
        for (uint256 i; i < positions.length; ++i) {
            state = abi.encode(state, appeals.position(positions[i]));
        }
        (uint256 reservedFrom, uint256 reserved) = budget.reservation(appeals.level(level).juryId);
        return keccak256(abi.encode(state, reservedFrom, reserved));
    }

    function _payout(uint256 contribution) private view returns (uint256 amount) {
        EntitlementKind kind;
        (kind, amount,) = appeals.entitlement(contribution);
        assertEq(uint256(kind), uint256(EntitlementKind.Payout));
    }

    function _expectEntitlement(uint256 contribution, EntitlementKind kind, uint256 amount) private view {
        (EntitlementKind actual, uint256 owed,) = appeals.entitlement(contribution);
        assertEq(uint256(actual), uint256(kind));
        assertEq(owed, amount);
    }
}
