// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AppealTestBase} from "./AppealTestBase.sol";
import {
    IAppealChainsErrors,
    IssuedRuling,
    LevelRecord,
    LevelStatus,
    EntitlementKind,
    ScoreOrigin,
    AdoptedScore
} from "../../src/core/appeals/IAppealChains.sol";
import {RelevanceRules} from "../../src/core/relevance/RelevanceRules.sol";
import {RelevanceParams, WAD} from "../../src/core/PoolTypes.sol";

/// @notice Funding outcomes, admission and funding deadlines, and appeal-ruling intake.
contract AppealOutcomesTest is AppealTestBase {
    uint256 internal constant ORDINARY_SCORE = 500;
    uint256 internal constant PARTIAL = 90;
    uint256 internal constant LONG_AFTER_COMMIT = 52 weeks;
    uint256 internal constant LATE_COMMIT_DELAY = 1 hours;
    uint256 internal constant HUGE_FEE_PER_SEAT = type(uint256).max / 4;
    uint256 internal constant APPEAL_SCORE = 700;
    uint256 internal constant TARGET_BOUND_WEI = 1 << 120;
    int256 internal constant DEADLINE_NEIGHBOURHOOD = 2;
    uint128 internal constant KAPPA_THREE_QUARTERS = uint128(3 * WAD / 4);
    uint64 internal constant SINGLE_SEAT = 1;
    uint64 internal constant WIDEST_REPRESENTABLE_ORDINARY = uint64(RelevanceRules.MAX_ROUND_SEATS / 2);

    address internal immutable backer = makeAddr("backer");
    uint256 internal lastIssuedItem = ITEM;

    function _aroundDeadline(uint64 period, int256 offsetSeed) internal pure returns (uint256) {
        int256 offset = bound(offsetSeed, -DEADLINE_NEIGHBOURHOOD, DEADLINE_NEIGHBOURHOOD);
        return uint256(int256(uint256(period)) + offset);
    }

    /// Admission is open strictly before `t_issue + Delta_admit`; at that instant no proposal can be
    /// admitted and a ruling without proposals is final, with nobody recording the closure.
    function testFuzz_admissionDeadlineIsExclusive(int256 offsetFromDeadline) public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        uint256 elapsed = _aroundDeadline(ADMIT, offsetFromDeadline);
        vm.warp(block.timestamp + elapsed);
        vm.deal(backer, DEFAULT_TARGET);
        vm.prank(backer);
        if (elapsed < ADMIT) {
            appeals.fund{value: PARTIAL}(levelId, 30);
            assertEq(uint8(_status(levelId)), uint8(LevelStatus.Admitting));
        } else {
            vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.AdmissionClosed.selector, levelId));
            appeals.fund{value: PARTIAL}(levelId, 30);
            (LevelStatus status, uint64 effectiveAt) = appeals.levelStatus(levelId);
            assertEq(uint8(status), uint8(LevelStatus.FinalNoProposal));
            assertEq(effectiveAt, appeals.level(levelId).admissionClosesAt);
        }
    }

    /// Contributions to an admitted position are accepted strictly before `t_admit + Delta_fund`;
    /// at that instant the unfunded outcome is final and every contribution is refundable in full.
    function testFuzz_fundingDeadlineIsExclusive(int256 offsetFromDeadline) public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        uint256 first = _fund(backer, levelId, 30, PARTIAL);
        _toAdmissionClose(levelId);
        uint256 elapsed = _aroundDeadline(FUND_PERIOD, offsetFromDeadline);
        vm.warp(block.timestamp + elapsed);
        vm.deal(backer, PARTIAL);
        vm.prank(backer);
        if (elapsed < FUND_PERIOD) {
            appeals.fund{value: PARTIAL}(levelId, 30);
            assertEq(uint8(_status(levelId)), uint8(LevelStatus.AwaitingFundingOutcomes));
            (EntitlementKind locked,) = _owed(first);
            assertEq(uint8(locked), uint8(EntitlementKind.Locked));
        } else {
            vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.FundingClosed.selector, levelId));
            appeals.fund{value: PARTIAL}(levelId, 30);
            assertEq(uint8(_status(levelId)), uint8(LevelStatus.FinalUnfunded));
            assertEq(_collectAs(address(this), first), PARTIAL);
        }
    }

    function test_unfundedOutcomeEndsTheHoldAtTheFundingDeadline() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        _fund(backer, levelId, 30, PARTIAL);
        _toFundingClose(levelId);
        (bool held, uint64 eligibleAt) = appeals.ordinaryRoundHold(POOL, ITEM);
        assertFalse(held);
        assertEq(eligibleAt, appeals.level(levelId).fundingClosesAt + CADENCE);
        AdoptedScore memory score = appeals.adoptedScore(POOL, ITEM, REVISION);
        assertEq(uint8(score.origin), uint8(ScoreOrigin.JuryRuling));
    }

    /// Exactly one fully funded score wins by forfeiture once every funding outcome is known: its
    /// origin is procedural, its backers get their principal back, and no new window opens.
    function test_loneFullyFundedPositionWinsByForfeiture() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        uint256 winner = _fund(backer, levelId, 40, DEFAULT_TARGET);
        uint256 partialId = _fund(makeAddr("partial"), levelId, 70, PARTIAL);
        _toAdmissionClose(levelId);
        assertEq(uint8(appeals.adoptedScore(POOL, ITEM, REVISION).origin), uint8(ScoreOrigin.JuryRuling));
        _toFundingClose(levelId);
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.FinalForfeiture));
        AdoptedScore memory score = appeals.adoptedScore(POOL, ITEM, REVISION);
        assertEq(uint8(score.origin), uint8(ScoreOrigin.Forfeiture));
        assertEq(score.numerator, 40);
        assertEq(score.denominator, 100);
        assertEq(score.sourceId, appeals.contribution(winner).positionId);
        assertEq(appeals.level(levelId).nextLevelId, 0);
        (, uint256 referenceRound) = appeals.committeeReference(appeals.level(levelId).referencedRoundId);
        assertEq(referenceRound, appeals.level(levelId).referencedRoundId);
        assertEq(_collectAs(address(this), winner), DEFAULT_TARGET);
        assertEq(_collectAs(address(this), partialId), PARTIAL);
    }

    function test_forfeitureIsKnownAtAdmissionWhenNothingIsPartial() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        _fund(backer, levelId, 40, DEFAULT_TARGET);
        vm.warp(appeals.level(levelId).admissionClosesAt - 1);
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.Admitting));
        _toAdmissionClose(levelId);
        (LevelStatus status, uint64 effectiveAt) = appeals.levelStatus(levelId);
        assertEq(uint8(status), uint8(LevelStatus.FinalForfeiture));
        assertEq(effectiveAt, appeals.level(levelId).admissionClosesAt);
    }

    /// A contested jury may start before the funding deadline only if every admitted position is full.
    function test_contestWaitsForEveryFundingOutcome() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        _contest(levelId, 20, 60);
        uint256 partialId = _fund(makeAddr("partial"), levelId, 90, PARTIAL);
        _toAdmissionClose(levelId);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAppealChainsErrors.LevelNotReadyForJury.selector, levelId, LevelStatus.AwaitingFundingOutcomes
            )
        );
        appeals.commitAppealJury(levelId);
        _toFundingClose(levelId);
        appeals.commitAppealJury(levelId);
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.JuryActive));
        assertEq(_collectAs(address(this), partialId), PARTIAL);
    }

    function test_fullContestMayCommitAtAdmissionClosureButNotBefore() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        _contest(levelId, 20, 60);
        vm.expectRevert(
            abi.encodeWithSelector(IAppealChainsErrors.LevelNotReadyForJury.selector, levelId, LevelStatus.Admitting)
        );
        appeals.commitAppealJury(levelId);
        _toAdmissionClose(levelId);
        appeals.commitAppealJury(levelId);
        LevelRecord memory lvl = appeals.level(levelId);
        assertEq(lvl.plannedSeats, 2 * ORDINARY_PLANNED_SEATS);
        assertEq(lvl.poolReservedWei + lvl.potReservedWei, lvl.feeCeilingWei);
    }

    /// BP Flow F says when the jury may start, so a level is JuryActive from its actual commitment.
    function test_juryActiveTakesEffectAtCommitment() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        _contest(levelId, 20, 60);
        _toAdmissionClose(levelId);
        vm.warp(block.timestamp + LATE_COMMIT_DELAY);
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.ContestedAwaitingJury));
        appeals.commitAppealJury(levelId);
        (LevelStatus status, uint64 effectiveAt) = appeals.levelStatus(levelId);
        assertEq(uint8(status), uint8(LevelStatus.JuryActive));
        assertEq(effectiveAt, block.timestamp);
    }

    /// Acceptance is `min(x, C - F)`; the excess returns to the sender and is never locked.
    function test_partialAcceptanceReturnsTheExcess() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        _fund(backer, levelId, 30, DEFAULT_TARGET - 10);
        address late = makeAddr("late");
        vm.deal(late, 50);
        vm.prank(late);
        (uint256 positionId, uint256 contributionId, uint256 accepted) = appeals.fund{value: 50}(levelId, 30);
        assertEq(accepted, 10);
        assertEq(late.balance, 40);
        assertEq(appeals.contribution(contributionId).intervalStart, DEFAULT_TARGET - 10);
        assertEq(appeals.position(positionId).fundedWei, DEFAULT_TARGET);
        vm.prank(late);
        (, uint256 none, uint256 zero) = appeals.fund{value: 40}(levelId, 30);
        assertEq(none, 0);
        assertEq(zero, 0);
        assertEq(late.balance, 40);
        assertEq(appeals.contributionCount(), 2);
    }

    function test_oneSharedPositionPerScore() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        uint256 first = _fund(backer, levelId, 30, PARTIAL);
        uint256 second = _fund(makeAddr("other"), levelId, 30, PARTIAL);
        assertEq(appeals.contribution(first).positionId, appeals.contribution(second).positionId);
        assertEq(appeals.contribution(second).intervalStart, PARTIAL);
        assertEq(appeals.levelPositions(levelId).length, 1);
        assertEq(appeals.level(levelId).admittedCount, 1);
    }

    /// An unknown chain has no issued ruling, so it reports no outcome rather than a final score.
    function test_offGridProposalAndUnknownIdsRevert() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.ProposalOffGrid.selector, 101));
        appeals.fund(levelId, 101);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.UnknownLevel.selector, levelId + 1));
        appeals.fund(levelId + 1, 30);
        uint256 unknownChain = appeals.level(levelId).chainId + 1;
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.UnknownChain.selector, 0));
        appeals.chainFinality(0);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.UnknownChain.selector, unknownChain));
        appeals.chainFinality(unknownChain);
    }

    function _targetFor(uint256 feePerSeat, uint128 kappaWad, uint64 ordinarySeats) internal returns (uint256) {
        _setPool(POOL, feePerSeat, kappaWad);
        return
            appeals.level(_issueOrdinaryPlanned(POOL, ++lastIssuedItem, ORDINARY_SCORE, ordinarySeats))
            .positionTargetWei;
    }

    /// O-15 bounds only the position target, at most 2^120 wei, and the next level's seats, at most
    /// `MAX_ROUND_SEATS`; the fee ceiling `J_max` is not bounded on its own.
    function test_termsAreBoundedByTargetAndSeatsOnly() public {
        uint256 feeOverHalfBound = TARGET_BOUND_WEI / 2 + 2;
        uint256 feeCeilingOverBound = 2 * feeOverHalfBound;
        assertEq(_targetFor(feeOverHalfBound, KAPPA_THREE_QUARTERS, SINGLE_SEAT), feeCeilingOverBound * 3 / 4);
        uint256 halfBound = TARGET_BOUND_WEI / 2;
        assertEq(_targetFor(halfBound / 2, KAPPA_TWO, SINGLE_SEAT), TARGET_BOUND_WEI);
        assertEq(_targetFor(halfBound / 2 + 1, KAPPA_TWO, SINGLE_SEAT), 0);
        assertEq(_targetFor(1, KAPPA_TWO, WIDEST_REPRESENTABLE_ORDINARY), 4 * uint256(WIDEST_REPRESENTABLE_ORDINARY));
        assertEq(_targetFor(1, KAPPA_TWO, WIDEST_REPRESENTABLE_ORDINARY + 1), 0);
    }

    /// `C = ceil(kappa * J_max)`: one ordinary seat at 3 wei plans two appeal seats, so
    /// `J_max = 6` and `kappa * J_max = 4.5`, which rounds up to 5.
    function test_fractionalTargetRoundsUp() public {
        uint256 feePerSeat = 3;
        uint256 roundedUpTarget = 5;
        assertEq(_targetFor(feePerSeat, KAPPA_THREE_QUARTERS, SINGLE_SEAT), roundedUpTarget);
    }

    /// One ordinary seat plans two appeal seats, so a fee above half of `uint256` overflows `J_max`;
    /// the level gets no position target instead of one from the wrapped, nonzero `2 * wrapResidue`.
    function test_overflowingFeeCeilingGivesNoTerms() public {
        uint256 halfWord = type(uint256).max / 2 + 1;
        uint256 wrapResidue = 1;
        uint256 feeOverHalfWord = halfWord + wrapResidue;
        assertEq(_targetFor(feeOverHalfWord, KAPPA_THREE_QUARTERS, SINGLE_SEAT), 0);
    }

    /// Terms whose position target exceeds the representable range admit no proposal, so the
    /// ruling becomes final at admission closure.
    function test_unrepresentableTermsLeaveTheRulingUnappealable() public {
        _setPool(POOL, HUGE_FEE_PER_SEAT, KAPPA_TWO);
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        assertEq(appeals.level(levelId).positionTargetWei, 0);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.AppealTermsUnrepresentable.selector, levelId));
        appeals.fund{value: 1}(levelId, 30);
        _toAdmissionClose(levelId);
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.FinalNoProposal));
    }

    function test_levelStaysJuryActiveUntilItsAppealRuling() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        (uint256 first,) = _committedContest(levelId, 20, 60);
        LevelRecord memory committed = appeals.level(levelId);
        vm.warp(block.timestamp + LONG_AFTER_COMMIT);
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.JuryActive));
        LevelRecord memory later = appeals.level(levelId);
        assertEq(later.poolReservedWei, committed.poolReservedWei);
        assertEq(later.potReservedWei, committed.potReservedWei);
        (EntitlementKind kind,) = _owed(first);
        assertEq(uint8(kind), uint8(EntitlementKind.Locked));
        (bool held,) = appeals.ordinaryRoundHold(POOL, ITEM);
        assertTrue(held);
        IssuedRuling memory ordinary = _ruling(POOL, ITEM, REVISION, 0, ORDINARY_SCORE, ORDINARY_PLANNED_SEATS);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.OrdinaryRulingDuringHold.selector, POOL, ITEM));
        side.issue(ordinary, 0);
        uint256 nextLevelId = _issueAppeal(levelId, APPEAL_SCORE, FULL_CONTEST_FEE);
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.Adjudicated));
        (bool stillHeld, uint64 lowerBound) = appeals.ordinaryRoundHold(POOL, ITEM);
        assertTrue(stillHeld);
        assertEq(lowerBound, appeals.level(nextLevelId).admissionClosesAt + CADENCE);
    }

    function test_anUndrawnJuryRefundsItsLevelAndLeavesTheAppealedScoreFinal() public {
        uint256 firstLevel = _issueOrdinary(ORDINARY_SCORE);
        (uint256 nearest,) = _committedContest(firstLevel, 70, 20);
        uint256 lastLevel = _issueAppeal(firstLevel, APPEAL_SCORE, FULL_CONTEST_FEE);
        (uint256 low, uint256 high) = _contest(lastLevel, 20, 60);
        _toAdmissionClose(lastLevel);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.LevelNotAwaitingRuling.selector, lastLevel));
        side.abandonJury(lastLevel);
        appeals.commitAppealJury(lastLevel);
        vm.expectRevert(IAppealChainsErrors.OnlyRelevanceEngine.selector);
        appeals.onJuryUndrawn(lastLevel);
        side.abandonJury(lastLevel);
        IssuedRuling memory late = _ruling(POOL, ITEM, REVISION, lastLevel, APPEAL_SCORE, APPEAL_VALID_SEATS);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.LevelNotAwaitingRuling.selector, lastLevel));
        side.issue(late, 0);

        (LevelStatus status, uint64 effectiveAt) = appeals.levelStatus(lastLevel);
        assertEq(uint8(status), uint8(LevelStatus.CancelledUndrawn));
        assertEq(effectiveAt, block.timestamp);
        AdoptedScore memory score = appeals.adoptedScore(POOL, ITEM, REVISION);
        assertEq(uint8(score.origin), uint8(ScoreOrigin.JuryRuling));
        assertEq(score.sourceId, appeals.level(lastLevel).referencedRoundId);
        (bool held, uint64 eligibleAt) = appeals.ordinaryRoundHold(POOL, ITEM);
        assertFalse(held);
        assertEq(eligibleAt, block.timestamp + CADENCE);
        uint256 lastTarget = appeals.level(lastLevel).positionTargetWei;
        assertEq(_collectAs(address(this), low), lastTarget);
        assertEq(_collectAs(address(this), high), lastTarget);
        uint256 firstPot = 2 * appeals.level(firstLevel).positionTargetWei - FULL_CONTEST_FEE;
        assertEq(_collectAs(address(this), nearest), firstPot);
        assertEq(address(appeals).balance, 0);
    }

    function _assertFirstContribution(uint256 poolMinimum, uint256 expectedMinimum) private {
        RelevanceParams memory params = side.relevanceParams(POOL);
        params.minFirstContributionWei = poolMinimum;
        side.setParams(POOL, params);
        uint8 proposal = 30;
        uint256 levelId = _issueOrdinaryOn(POOL, ++lastIssuedItem, REVISION, ORDINARY_SCORE);
        vm.expectRevert(
            abi.encodeWithSelector(IAppealChainsErrors.FirstContributionTooSmall.selector, levelId, expectedMinimum)
        );
        appeals.fund{value: expectedMinimum - 1}(levelId, proposal);
        assertEq(appeals.level(levelId).admittedCount, 0);
        appeals.fund{value: expectedMinimum}(levelId, proposal);
        appeals.fund{value: 1}(levelId, proposal);
        assertEq(appeals.position(appeals.positionOf(levelId, proposal)).fundedWei, expectedMinimum + 1);
    }

    function test_aProposalOpensOnlyWithThePoolMinimumCappedAtHalfItsTarget() public {
        uint256 half = DEFAULT_TARGET / 2;
        _assertFirstContribution(half - 1, half - 1);
        _assertFirstContribution(half + 1, half);
    }

    function test_anUnknownLevelCannotBeReportedUndrawn() public {
        uint256 unknownLevel = _issueOrdinary(ORDINARY_SCORE) + 1;
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.LevelNotAwaitingRuling.selector, unknownLevel));
        side.abandonJury(unknownLevel);
    }

    function test_reservationAboveTheFeeCeilingRevertsTheCommitment() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        _contest(levelId, 20, 60);
        _toAdmissionClose(levelId);
        uint256 ceiling = appeals.level(levelId).feeCeilingWei;
        side.reserveBeyondBudget(ceiling + 1);
        vm.expectRevert(
            abi.encodeWithSelector(IAppealChainsErrors.PoolReservationExceedsCeiling.selector, ceiling + 1, ceiling)
        );
        appeals.commitAppealJury(levelId);
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.ContestedAwaitingJury));
    }

    function test_settleLevelWaitsForChainFinalityAndRunsOnce() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        (uint256 low, uint256 high) = _committedContest(levelId, 20, 60);
        bytes memory notSettleable = abi.encodeWithSelector(IAppealChainsErrors.LevelNotSettleable.selector, levelId);
        vm.expectRevert(notSettleable);
        appeals.settleLevel(levelId);
        uint256 second = _issueAppeal(levelId, APPEAL_SCORE, FULL_CONTEST_FEE);
        vm.expectRevert(notSettleable);
        appeals.settleLevel(levelId);
        _toAdmissionClose(second);
        appeals.settleLevel(levelId);
        assertTrue(appeals.level(levelId).settled);
        vm.expectRevert(notSettleable);
        appeals.settleLevel(levelId);
        assertEq(
            _collectAs(address(this), low) + _collectAs(address(this), high), 2 * DEFAULT_TARGET - FULL_CONTEST_FEE
        );
    }

    /// A forfeiture at a later level is the terminal score that settles the earlier adjudicated level,
    /// while the forfeiting position itself is refunded.
    function test_laterForfeitureSettlesEarlierLevel() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        (uint256 low, uint256 high) = _committedContest(levelId, 20, 60);
        uint256 second = _issueAppeal(levelId, APPEAL_SCORE, FULL_CONTEST_FEE);
        uint256 doubledTarget = appeals.level(second).positionTargetWei;
        assertEq(doubledTarget, 2 * DEFAULT_TARGET);
        uint256 lone = _fund(backer, second, 40, doubledTarget);
        _toAdmissionClose(second);
        assertEq(_collectAs(address(this), low), 150);
        assertEq(_collectAs(address(this), high), 150);
        assertEq(_collectAs(address(this), lone), doubledTarget);
        assertEq(address(appeals).balance, 0);
    }

    function test_appealRulingIntakeIsValidated() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        IssuedRuling memory early = _ruling(POOL, ITEM, REVISION, levelId, APPEAL_SCORE, 4);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.LevelNotAwaitingRuling.selector, levelId));
        side.issue(early, 0);
        _committedContest(levelId, 20, 60);
        IssuedRuling memory ruling = _ruling(POOL, ITEM, REVISION, levelId, APPEAL_SCORE, 4);
        ruling.juryId += 1;
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.RulingTargetMismatch.selector, levelId));
        side.issue(ruling, 0);
        ruling.juryId -= 1;
        uint256 reserve = appeals.level(levelId).potReservedWei;
        vm.expectRevert(
            abi.encodeWithSelector(IAppealChainsErrors.ContestFeeShareExceedsReserve.selector, reserve + 1, reserve)
        );
        side.issue(ruling, reserve + 1);
        side.issue(ruling, reserve);
        assertEq(side.contestFeeReceived(), reserve);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.LevelNotAwaitingRuling.selector, levelId));
        side.issue(ruling, 0);
    }

    function test_onlyTheRelevanceSideMayReportRulingsAndExits() public {
        IssuedRuling memory ruling = _ruling(POOL, ITEM, REVISION, 0, ORDINARY_SCORE, ORDINARY_PLANNED_SEATS);
        vm.expectRevert(IAppealChainsErrors.OnlyRelevanceEngine.selector);
        appeals.onRulingIssued(ruling, 0);
        vm.expectRevert(IAppealChainsErrors.OnlyOrdinaryRoundScheduler.selector);
        appeals.onItemExited(POOL, ITEM);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.ContestFeeShareExceedsReserve.selector, 1, 0));
        side.issue(ruling, 1);
    }
}
