// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {taxOn} from "../../src/core/interfaces/ICuratorTax.sol";
import {RelevanceFixture} from "./RelevanceFixture.sol";
import {StakeStatus} from "../../src/core/relevance/ICuratorStakeLedger.sol";
import {IRelevanceEngine} from "../../src/core/relevance/IRelevanceEngine.sol";
import {IPoolBudgetLedger} from "../../src/core/relevance/IPoolBudgetLedger.sol";
import {RelevanceEngine} from "../../src/core/relevance/RelevanceEngine.sol";
import {RelevanceRules} from "../../src/core/relevance/RelevanceRules.sol";
import {
    CancelReason,
    RoundKind,
    RoundStatus,
    SeatOutcome,
    Timetable
} from "../../src/core/relevance/RelevanceTypes.sol";
import {AppealJuryRequest} from "../../src/core/appeals/IAppealChains.sol";
import {AssessmentTarget} from "../../src/core/interfaces/ICurationSubject.sol";
import {IPoolBudgetCredit} from "../../src/core/interfaces/IPoolBudgetCredit.sol";
import {RelevanceParams, REPORT_GRID} from "../../src/core/PoolTypes.sol";

/// @notice Who a round pays and penalizes, for ordinary and appeal juries alike.
contract RoundAccountingTest is RelevanceFixture {
    uint32 internal constant JURY_SEATS = 5;
    uint16 internal constant OUTLIER_REPORT = 590;
    uint256 internal constant OUTLIER_PENALTY = 80;
    uint16 internal constant DISTANT_REPORT = 1000;
    uint256 internal constant ABSENT_SEATS = 1;
    uint256 internal constant OUTLYING_SEATS = 1;
    uint256 internal constant REVEALED_SEATS = JURY_SEATS - ABSENT_SEATS;
    uint256 internal constant COHERENT_CURATORS = REVEALED_SEATS - OUTLYING_SEATS;
    uint256 internal constant ALL_STEPS = 100;
    uint256 internal constant POOL_BUDGET = 1 ether;
    uint256 internal constant REVEALED_FEES = REVEALED_SEATS * FEE;
    uint256 internal constant SUBSIDIZED_POOL = POOL + 1;
    address internal immutable absent = makeAddr("absent");
    address internal immutable outlier = dave;

    function setUp() public override {
        super.setUp();
        RelevanceParams memory p = params();
        p.roundTargetSize = JURY_SEATS;
        pools.set(POOL, p);
        fund(POOL_BUDGET);
    }

    function jurors() internal view returns (address[JURY_SEATS] memory) {
        return [alice, bob, carol, outlier, absent];
    }

    function stakeOneSeatEach() internal {
        for (uint256 i; i < JURY_SEATS; ++i) {
            stake(jurors()[i], L);
        }
    }

    function openAppeal(uint256 plannedSeats) internal returns (uint256 juryId, uint256 roundId) {
        (juryId, roundId,) = openAppealIn(POOL, plannedSeats);
    }

    function openAppealIn(uint256 poolId, uint256 plannedSeats)
        internal
        returns (uint256 juryId, uint256 roundId, uint256 reserved)
    {
        vm.roll(block.number + 1);
        AssessmentTarget memory target = AssessmentTarget(1, keccak256("target"));
        (juryId, reserved) = appeals.openJury(engine, AppealJuryRequest(poolId, ITEM, target, 1, plannedSeats));
        roundId = engine.currentAttempt(juryId);
    }

    function report(address juror) internal view returns (uint16) {
        return juror == outlier ? OUTLIER_REPORT : MID;
    }

    function commitAll(uint256 roundId) internal {
        for (uint256 i; i < JURY_SEATS; ++i) {
            commitAs(roundId, jurors()[i], report(jurors()[i]));
        }
    }

    function revealFirst(uint256 roundId, uint256 count) internal {
        toReveal(roundId);
        for (uint256 i; i < count; ++i) {
            revealAs(roundId, jurors()[i], report(jurors()[i]));
        }
    }

    function finishWithOneAbsence(uint256 roundId) internal {
        commitAll(roundId);
        revealFirst(roundId, REVEALED_SEATS);
        toProofCutoff(roundId);
        engine.complete(roundId);
        engine.settleSeats(roundId, engine.draftedCurators(roundId));
        appeals.setCommittee(roundId, true, roundId);
    }

    function test_OnlyAnOrdinaryRoundPaysTheTaxAndItsNewTokensGoToCoherentCurators() public {
        uint256 claims = 250_000;
        token.mint(address(this), claims * token.CLAIM_GRANT());
        uint256 fees = JURY_SEATS * FEE;
        uint256 tax = taxOn(fees);
        uint256 newTokens = token.tokensByRule(fees);
        assertGt(newTokens, 0);
        stakeOneSeatEach();
        uint256 roundId = openAndDraft();
        commitAll(roundId);
        reportLeak(roundId, alice, MID, reporter);
        revealFirst(roundId, JURY_SEATS);
        toProofCutoff(roundId);
        vm.expectEmit(address(budget));
        emit IPoolBudgetLedger.CuratorTaxPaid(POOL, engine.round(roundId).juryId, fees, tax, newTokens);
        engine.complete(roundId);
        assertEq(address(curatorTax).balance, tax);
        uint256 appealRound = issueUnanimousAppeal(MID);
        assertEq(address(curatorTax).balance, tax);
        assertEq(stakes.committeeEscrow(appealRound), 0);
        appeals.setCommittee(roundId, true, roundId);
        assertEq(stakes.committeeEscrow(roundId), newTokens);
        engine.settleCommittee(roundId, ALL_STEPS);
        uint256 leakedSeats = 1;
        uint256 sharing = JURY_SEATS - OUTLYING_SEATS - leakedSeats;
        assertEq(stakes.rewardBalance(POOL, bob), (newTokens + OUTLIER_PENALTY) / sharing);
        assertEq(stakes.rewardBalance(POOL, alice), 0);
        assertEq(stakes.rewardBalance(POOL, outlier), 0);
    }

    function test_AnAbsentSeatEarnsNothingAndItsStakeGoesToTheCoherentCurators() public {
        stakeOneSeatEach();
        uint256 roundId = openAndDraft();
        stake(absent, L);
        assertEq(budget.budget(POOL).reservedWei, JURY_SEATS * FEE + taxOn(JURY_SEATS * FEE));
        finishWithOneAbsence(roundId);
        assertEq(budget.earnedUnassigned(roundId), 0);
        assertEq(budget.entitlement(absent), 0);
        assertEq(budget.totals().entitlements, REVEALED_FEES);
        assertEq(budget.budget(POOL).unencumberedWei, POOL_BUDGET - REVEALED_FEES - taxOn(REVEALED_FEES));
        assertEq(engine.round(roundId).timetable.completedAt, block.timestamp);
        assertEq(stakes.committeeEscrow(roundId), L);
        assertEq(stakes.available(POOL, absent), L);
        expectOutlierSettlement(roundId);
        assertEq(stakes.poolTokenBalance(POOL), (L + OUTLIER_PENALTY) % COHERENT_CURATORS);
    }

    function expectOutlierSettlement(uint256 roundId) internal {
        uint256 lost = L + OUTLIER_PENALTY;
        uint256 share = lost / COHERENT_CURATORS;
        vm.expectEmit(address(engine));
        emit IRelevanceEngine.CommitteeSettled(
            roundId, roundId, lost, COHERENT_CURATORS * L, COHERENT_CURATORS * share, lost % COHERENT_CURATORS
        );
        assertTrue(engine.settleCommittee(roundId, ALL_STEPS));
        assertEq(stakes.rewardBalance(POOL, alice), share);
        assertEq(stakes.stakeOf(POOL, alice).deposited, L);
        assertEq(stakes.stakeOf(POOL, outlier).deposited, L - OUTLIER_PENALTY);
        assertEq(uint8(stakes.stakeOf(POOL, alice).status), uint8(StakeStatus.Active));
        assertEq(uint8(stakes.stakeOf(POOL, outlier).status), uint8(StakeStatus.Active));
    }

    function test_AnAppealJuryKeepsTheOrdinaryRateDeadlinesAndPenalties() public {
        stakeOneSeatEach();
        (uint256 juryId, uint256 roundId) = openAppeal(JURY_SEATS);
        (, uint256 reserved) = budget.reservation(juryId);
        assertEq(reserved, JURY_SEATS * FEE);
        draftNow(roundId);
        Timetable memory times = engine.round(roundId).timetable;
        assertEq(uint8(engine.round(roundId).kind), uint8(RoundKind.Appeal));
        assertEq(times.commitDeadline - times.draftedAt, COMMIT);
        assertEq(times.revealDeadline - times.commitDeadline, REVEAL);
        assertEq(times.proofCutoff - times.revealDeadline, PROOF);
        finishWithOneAbsence(roundId);
        assertEq(budget.entitlement(alice), FEE);
        assertEq(stakes.committeeEscrow(roundId), L);
        expectOutlierSettlement(roundId);
    }

    function test_AnAppealJuryRetriesAfterEveryQuorumFailureOnTheSameTerms() public {
        uint256 failures = RelevanceRules.MAX_FAILED_DRAWS + 1;
        stakeOneSeatEach();
        (uint256 juryId, uint256 roundId) = openAppeal(JURY_SEATS);
        for (uint256 i; i < failures; ++i) {
            draftNow(roundId);
            toProofCutoff(roundId);
            engine.complete(roundId);
            assertEq(uint8(engine.round(roundId).cancelReason), uint8(CancelReason.QuorumFailed));
            engine.settleSeats(roundId, engine.draftedCurators(roundId));
            stakeOneSeatEach();
            vm.roll(block.number + 1);
            vm.warp(engine.retryAvailableAt(juryId));
            roundId = engine.retryJury(juryId);
            assertEq(engine.round(roundId).plannedSeats, JURY_SEATS);
            assertEq(engine.round(roundId).timetable.randomnessDeadline, block.timestamp + RANDOMNESS_DEADLINE);
        }
        (, uint256 reserved) = budget.reservation(juryId);
        assertEq(reserved, JURY_SEATS * FEE);
    }

    function failQuorum(uint256 revealed, address leaker) internal returns (uint256 roundId) {
        stakeOneSeatEach();
        roundId = openAndDraft();
        commitAll(roundId);
        if (leaker != address(0)) reportLeak(roundId, leaker, report(leaker), reporter);
        revealFirst(roundId, revealed);
        toProofCutoff(roundId);
        engine.complete(roundId);
        assertEq(uint8(engine.round(roundId).cancelReason), uint8(CancelReason.QuorumFailed));
    }

    function test_AfterAFailedQuorumThoseWhoRevealedShareTheStakeOfThoseWhoDidNot() public {
        uint256 revealed = 2;
        uint256 roundId = failQuorum(revealed, address(0));
        while (!engine.settleCommittee(roundId, 1)) {}
        uint256 lost = (JURY_SEATS - revealed) * L;
        assertEq(stakes.rewardBalance(POOL, alice), lost / revealed);
        assertEq(stakes.rewardBalance(POOL, bob), lost / revealed);
        assertEq(stakes.available(POOL, alice), L);
        assertEq(stakes.stakeOf(POOL, carol).deposited, 0);
        assertEq(stakes.poolTokenBalance(POOL), lost % revealed);
        assertEq(stakes.committeeEscrow(roundId), 0);
        assertEq(uint8(engine.seat(roundId, alice).outcome), uint8(SeatOutcome.ReturnedAfterFailedRound));
    }

    function test_AProvenLeakerSharesNothingAndTheReporterIsPaidAlsoAfterAFailedQuorum() public {
        uint256 revealed = 2;
        uint256 roundId = failQuorum(revealed, alice);
        assertTrue(engine.settleCommittee(roundId, ALL_STEPS));
        assertEq(stakes.rewardBalance(POOL, alice), 0);
        assertEq(stakes.rewardBalance(POOL, reporter), L);
        assertEq(stakes.rewardBalance(POOL, bob), (JURY_SEATS - revealed) * L);
    }

    function test_WhenNobodyRevealedThePoolKeepsTheLostStake() public {
        uint256 roundId = failQuorum(0, address(0));
        assertTrue(engine.settleCommittee(roundId, ALL_STEPS));
        assertEq(stakes.poolTokenBalance(POOL), JURY_SEATS * L);
    }

    function test_ACoherentCuratorWithAProvenLeakSharesNoPenalty() public {
        stakeOneSeatEach();
        uint256 roundId = openAndDraft();
        commitAll(roundId);
        reportLeak(roundId, alice, MID, reporter);
        revealFirst(roundId, REVEALED_SEATS);
        toProofCutoff(roundId);
        engine.complete(roundId);
        appeals.setCommittee(roundId, true, roundId);
        assertTrue(engine.settleCommittee(roundId, ALL_STEPS));
        assertEq(stakes.rewardBalance(POOL, alice), 0);
        assertEq(stakes.rewardBalance(POOL, bob), (L + OUTLIER_PENALTY) / (COHERENT_CURATORS - 1));
    }

    function test_ACancelledDrawHasNoCommitteeToSettle() public {
        uint256 roundId = openIn(POOL, ITEM);
        draftNow(roundId);
        assertEq(uint8(engine.round(roundId).status), uint8(RoundStatus.Cancelled));
        vm.expectRevert(RelevanceEngine.WrongStatus.selector);
        engine.settleCommittee(roundId, ALL_STEPS);
    }

    function test_ASecondProofAgainstOneCuratorConfiscatesNothingMore() public {
        stakeOneSeatEach();
        uint256 roundId = openAndDraft();
        stake(alice, 10 * L);
        commitAll(roundId);
        bytes32 nonce = keccak256("nonce");
        engine.registerSealedLeak(
            roundId, alice, engine.leakSealHash(roundId, alice, reporter, MID, salt(alice), nonce)
        );
        reportLeak(roundId, alice, MID, bob);
        engine.openSealedLeak(roundId, alice, reporter, MID, salt(alice), nonce);
        assertEq(stakes.leakEscrow(roundId, alice), LEAK_MULTIPLIER * L);
    }

    function test_DistancePenaltyUsesTheDrawnWeightEvenAfterALeak() public {
        stakeOneSeatEach();
        uint256 roundId = openAndDraft();
        uint256 survivingLock = L / 2;
        stake(outlier, LEAK_MULTIPLIER * L - survivingLock);
        commitAll(roundId);
        reportLeak(roundId, outlier, OUTLIER_REPORT, reporter);
        assertEq(stakes.roundLock(roundId, outlier), survivingLock);
        revealFirst(roundId, REVEALED_SEATS);
        toProofCutoff(roundId);
        engine.complete(roundId);
        appeals.setCommittee(roundId, true, roundId);
        vm.expectEmit(address(engine));
        emit IRelevanceEngine.CommitteeGraded(roundId, outlier, roundId, OUTLIER_PENALTY, false);
        engine.settleCommittee(roundId, ALL_STEPS);
        assertEq(stakes.stakeOf(POOL, outlier).deposited, 0);
        assertEq(stakes.rewardBalance(POOL, alice), (L + survivingLock) / COHERENT_CURATORS);
    }

    function test_AnExhaustedDraftReturnsEveryLockUnslashed() public {
        stake(alice, JURY_SEATS * L);
        stake(bob, L);
        uint256 roundId = openIn(POOL, ITEM);
        vm.prank(alice);
        stakes.withdraw(POOL, JURY_SEATS * L);
        draftNow(roundId);
        assertEq(uint8(engine.round(roundId).cancelReason), uint8(CancelReason.DraftCapExhausted));
        assertEq(engine.seat(roundId, bob).seats, 1);
        assertEq(stakes.available(POOL, bob), L);
        assertEq(stakes.poolTokenBalance(POOL), 0);
    }

    function test_TheSeedAloneDecidesWhoIsDrawn() public {
        RelevanceParams memory p = params();
        p.roundTargetSize = 1;
        pools.set(POOL, p);
        stakeOneSeatEach();
        bytes32 seed = keccak256("seed");
        address drawn = drawnWith(seed);
        assertEq(drawnWith(seed), drawn);
        uint256 otherSeeds = 16;
        bool changed;
        for (uint256 i; i < otherSeeds; ++i) {
            seed = keccak256(abi.encode(seed));
            changed = changed || drawnWith(seed) != drawn;
        }
        assertTrue(changed);
    }

    function drawnWith(bytes32 randomValue) internal returns (address drawn) {
        uint256 state = vm.snapshotState();
        uint256 roundId = openIn(POOL, ITEM);
        uint256 seedBlock = engine.round(roundId).timetable.snapshotBlock + 1;
        vm.roll(seedBlock + 1);
        vm.setBlockhash(seedBlock, randomValue);
        engine.draft(roundId);
        drawn = engine.draftedCurators(roundId)[0];
        assertTrue(vm.revertToState(state));
    }

    function test_AnEmptyDraftNeverMeetsQuorum() public pure {
        assertFalse(RelevanceRules.meetsQuorum(0, 0));
        assertTrue(RelevanceRules.meetsQuorum(1, 1));
    }

    function test_AFeeEarnedAtIssuanceSurvivesALaterRulingThatDiffers() public {
        stakeOneSeatEach();
        uint256 roundId = openAndDraft();
        commitAll(roundId);
        revealFirst(roundId, JURY_SEATS);
        toProofCutoff(roundId);
        engine.complete(roundId);
        uint256 laterRuling = issueUnanimousAppeal(DISTANT_REPORT);
        appeals.setCommittee(roundId, true, laterRuling);
        engine.settleSeats(roundId, engine.draftedCurators(roundId));
        assertTrue(engine.settleCommittee(roundId, ALL_STEPS));
        assertEq(stakes.stakeOf(POOL, alice).deposited, L);
        assertEq(budget.entitlement(alice), FEE);
        assertEq(budget.entitlement(outlier), FEE);
        assertEq(outlier.balance, 0);
    }

    function issueUnanimousAppeal(uint16 score) internal returns (uint256 roundId) {
        stakeOneSeatEach();
        (, roundId) = openAppeal(JURY_SEATS);
        draftNow(roundId);
        for (uint256 i; i < JURY_SEATS; ++i) {
            commitAs(roundId, jurors()[i], score);
        }
        toReveal(roundId);
        for (uint256 i; i < JURY_SEATS; ++i) {
            revealAs(roundId, jurors()[i], score);
        }
        toProofCutoff(roundId);
        engine.complete(roundId);
        assertEq(uint8(engine.round(roundId).status), uint8(RoundStatus.Finalized));
    }

    function test_ACommitmentMadeForAnotherRoundCannotBeOpened() public {
        stake(alice, L);
        uint256 roundId = openAndDraft();
        bytes32 foreign = engine.commitmentHash(roundId + 1, alice, MID, salt(alice));
        vm.prank(alice);
        engine.commit(roundId, foreign);
        toReveal(roundId);
        vm.prank(alice);
        vm.expectRevert(RelevanceEngine.OpeningMismatch.selector);
        engine.reveal(roundId, MID, salt(alice));
    }

    function test_TheBudgetGoesToTheFirstSuccessfulCallNotTheEarliestDueItem() public {
        uint256 pool = POOL + 1;
        RelevanceParams memory p = params();
        p.roundTargetSize = JURY_SEATS;
        pools.set(pool, p);
        uint256 oneJury = JURY_SEATS * FEE;
        budget.credit{value: oneJury}(pool, IPoolBudgetCredit.Inflow.TopUp);
        subject.post(scheduler, pool, ITEM, 1);
        vm.warp(block.timestamp + 1 days);
        AssessmentTarget memory target = AssessmentTarget(1, keccak256("target"));
        (, uint256 first) = appeals.openJury(engine, AppealJuryRequest(pool, ITEM + 1, target, 1, JURY_SEATS));
        (, uint256 second) = appeals.openJury(engine, AppealJuryRequest(pool, ITEM + 2, target, 2, JURY_SEATS));
        assertEq(first, oneJury);
        assertEq(second, 0);
        assertEq(scheduler.processDue(pool, 1), 0);
    }

    function test_AnAccusedCuratorMayBeItsOwnReporter() public {
        stakeOneSeatEach();
        uint256 roundId = openAndDraft();
        commitAll(roundId);
        reportLeak(roundId, alice, MID, alice);
        assertEq(engine.seat(roundId, alice).leakReporter, alice);
        assertEq(stakes.leakEscrow(roundId, alice), L);
    }

    function test_AFailedAppealQuorumKeepsPenaltiesLeaksAndReserveThenJudgesItsRetryByTheNewDraw() public {
        stakeOneSeatEach();
        (uint256 juryId, uint256 roundId) = openAppeal(JURY_SEATS);
        draftNow(roundId);
        commitAll(roundId);
        reportLeak(roundId, absent, MID, reporter);
        revealFirst(roundId, COHERENT_CURATORS);
        toProofCutoff(roundId);
        engine.complete(roundId);
        assertEq(uint8(engine.round(roundId).cancelReason), uint8(CancelReason.QuorumFailed));
        engine.settleSeats(roundId, engine.draftedCurators(roundId));
        assertEq(stakes.rewardBalance(POOL, reporter), L);
        assertEq(stakes.committeeEscrow(roundId), L);
        assertEq(stakes.available(POOL, alice), L);
        assertEq(budget.totals().entitlements, 0);
        (, uint256 reserved) = budget.reservation(juryId);
        assertEq(reserved, JURY_SEATS * FEE);
        vm.warp(engine.retryAvailableAt(juryId));
        vm.roll(block.number + 1);
        uint256 retry = engine.retryJury(juryId);
        draftNow(retry);
        assertEq(engine.round(retry).drawnSeats, COHERENT_CURATORS);
        for (uint256 i; i < COHERENT_CURATORS; ++i) {
            commitAs(retry, jurors()[i], MID);
        }
        revealFirst(retry, COHERENT_CURATORS);
        toProofCutoff(retry);
        engine.complete(retry);
        assertEq(uint8(engine.round(retry).status), uint8(RoundStatus.Finalized));
    }

    enum Failing {
        Missing,
        Late,
        Invalid,
        MissingAfterALeak
    }

    function test_AMissingLateOrInvalidRevealEarnsNothingAndForfeitsItsSurvivingLockAtOnce() public {
        for (uint256 i; i <= uint256(type(Failing).max); ++i) {
            uint256 clean = vm.snapshotState();
            _settleARoundWithOneFailing(Failing(i));
            vm.revertToState(clean);
        }
    }

    function _settleARoundWithOneFailing(Failing failing) private {
        stakeOneSeatEach();
        uint256 roundId = openAndDraft();
        commitAll(roundId);
        uint256 survivingLock = L;
        if (failing == Failing.MissingAfterALeak) {
            survivingLock = L / 2;
            stake(absent, LEAK_MULTIPLIER * L - survivingLock);
            reportLeak(roundId, absent, MID, reporter);
        }
        revealFirst(roundId, REVEALED_SEATS);
        if (failing == Failing.Invalid) {
            vm.prank(absent);
            vm.expectRevert(RelevanceEngine.OpeningMismatch.selector);
            engine.reveal(roundId, MID + 1, salt(absent));
        }
        if (failing == Failing.Late) {
            vm.warp(engine.round(roundId).timetable.revealDeadline);
            vm.prank(absent);
            vm.expectRevert(RelevanceEngine.OutsideWindow.selector);
            engine.reveal(roundId, MID, salt(absent));
        }
        toProofCutoff(roundId);
        engine.complete(roundId);
        engine.settleSeats(roundId, engine.draftedCurators(roundId));
        assertEq(budget.entitlement(absent) + budget.entitlement(reporter), 0);
        assertEq(budget.totals().entitlements, REVEALED_FEES);
        assertEq(budget.entitlement(alice), FEE);
        assertEq(stakes.committeeEscrow(roundId), survivingLock);
        assertEq(stakes.roundLock(roundId, absent), 0);
        vm.expectRevert(RelevanceEngine.ChainNotFinal.selector);
        engine.settleCommittee(roundId, ALL_STEPS);
    }

    function test_AnAppealJuryReturnsItsUnusedReserveToItsOwnPoolOnly() public {
        uint256 otherPool = POOL + 1;
        pools.set(otherPool, params());
        budget.credit{value: FEE}(otherPool, IPoolBudgetCredit.Inflow.TopUp);
        bytes memory otherBudget = abi.encode(budget.budget(otherPool));
        stakeOneSeatEach();
        (uint256 juryId, uint256 roundId) = openAppeal(JURY_SEATS);
        assertEq(budget.budget(POOL).unencumberedWei, POOL_BUDGET - JURY_SEATS * FEE);
        draftNow(roundId);
        commitAll(roundId);
        revealFirst(roundId, REVEALED_SEATS);
        toProofCutoff(roundId);
        engine.complete(roundId);
        (, uint256 reserved) = budget.reservation(juryId);
        assertEq(reserved, 0);
        assertEq(budget.budget(POOL).reservedWei, 0);
        assertEq(budget.budget(POOL).unencumberedWei, POOL_BUDGET - REVEALED_FEES);
        assertEq(abi.encode(budget.budget(otherPool)), otherBudget);
    }

    function test_ARedirectedFeeChangesNoChargeAndIsPaidOnce() public {
        uint256 clean = vm.snapshotState();
        bytes memory withoutALeak = _appealCharges(false);
        assertEq(budget.entitlement(alice), FEE);
        vm.revertToState(clean);
        bytes memory withALeak = _appealCharges(true);
        assertEq(withALeak, withoutALeak);
        assertEq(budget.entitlement(alice), 0);
        assertEq(budget.entitlement(reporter), FEE);
        assertEq(budget.totals().entitlements, JURY_SEATS * FEE);
        budget.collect(one(reporter));
        budget.collect(one(reporter));
        assertEq(reporter.balance, FEE);
        assertEq(budget.totals().entitlements, (JURY_SEATS - 1) * FEE);
        assertEq(budget.budget(SUBSIDIZED_POOL).unencumberedWei + budget.budget(SUBSIDIZED_POOL).reservedWei, 0);
    }

    function _appealCharges(bool leaked) private returns (bytes memory charges) {
        uint256 subsidy = 2 * FEE;
        pools.set(SUBSIDIZED_POOL, params());
        budget.credit{value: subsidy}(SUBSIDIZED_POOL, IPoolBudgetCredit.Inflow.TopUp);
        for (uint256 i; i < JURY_SEATS; ++i) {
            stakeIn(SUBSIDIZED_POOL, jurors()[i], L);
        }
        (, uint256 roundId, uint256 reserved) = openAppealIn(SUBSIDIZED_POOL, JURY_SEATS);
        assertEq(reserved, subsidy);
        draftNow(roundId);
        commitAll(roundId);
        if (leaked) {
            reportLeak(roundId, alice, MID, reporter);
        }
        revealFirst(roundId, JURY_SEATS);
        toProofCutoff(roundId);
        engine.complete(roundId);
        uint256 contestShare = appeals.contestShares(appeals.rulingCount() - 1);
        assertEq(contestShare, JURY_SEATS * FEE - subsidy);
        engine.settleSeats(roundId, engine.draftedCurators(roundId));
        charges = abi.encode(budget.budget(SUBSIDIZED_POOL), contestShare, budget.totals());
    }

    function test_AnUnopenedLeakReportFreezesNeitherWithdrawalsNorNewLocks() public {
        uint256 freeSeats = 2;
        stakeOneSeatEach();
        uint256 roundId = openAndDraft();
        stake(alice, freeSeats * L);
        commitAll(roundId);
        bytes32 nonce = keccak256("nonce");
        engine.registerSealedLeak(
            roundId, alice, engine.leakSealHash(roundId, alice, reporter, MID, salt(alice), nonce)
        );
        stakeOneSeatEach();
        vm.prank(alice);
        stakes.withdraw(POOL, freeSeats * L);
        assertEq(token.balanceOf(alice), freeSeats * L);
        uint256 later = openIn(POOL, ITEM + 1);
        draftNow(later);
        assertEq(stakes.roundLock(later, alice), L);
        engine.openSealedLeak(roundId, alice, reporter, MID, salt(alice), nonce);
        assertEq(stakes.leakEscrow(roundId, alice), L);
        assertEq(stakes.roundLock(roundId, alice), 0);
        assertEq(stakes.roundLock(later, alice), L);
    }

    function test_ACommitteeRewardsOnlyItsOwnPenaltiesAndRecordsWhoWasCoherent() public {
        stakeOneSeatEach();
        uint256 roundId = openAndDraft();
        stake(outlier, L);
        finishWithOneAbsence(roundId);
        assertEq(stakes.committeeEscrow(roundId), L);
        uint256 appealRound = issueUnanimousAppeal(MID);
        appeals.setCommittee(roundId, true, appealRound);
        appeals.setCommittee(appealRound, true, appealRound);
        address[] memory drafted = engine.draftedCurators(roundId);
        for (uint256 i; i < drafted.length; ++i) {
            if (drafted[i] == absent) continue;
            bool coherent = drafted[i] != outlier;
            vm.expectEmit(address(engine));
            emit IRelevanceEngine.CommitteeGraded(
                roundId, drafted[i], appealRound, coherent ? 0 : OUTLIER_PENALTY, coherent
            );
        }
        engine.settleCommittee(roundId, ALL_STEPS);
        uint256 share = (L + OUTLIER_PENALTY) / COHERENT_CURATORS;
        assertEq(stakes.rewardBalance(POOL, alice), share);
        assertEq(stakes.poolTokenBalance(POOL), (L + OUTLIER_PENALTY) % COHERENT_CURATORS);
        assertEq(stakes.stakeOf(POOL, outlier).deposited, 3 * L - OUTLIER_PENALTY);
        engine.settleCommittee(appealRound, ALL_STEPS);
        assertEq(stakes.rewardBalance(POOL, alice), share);
        assertEq(stakes.available(POOL, outlier), 3 * L - OUTLIER_PENALTY);
    }

    function test_AStakeOneUnitShortOfASeatIsNeitherDrawnNorSlashed() public {
        stake(alice, L - 1);
        uint256 roundId = openIn(POOL, ITEM);
        stake(bob, L);
        draftNow(roundId);
        assertEq(uint8(engine.round(roundId).cancelReason), uint8(CancelReason.NoBackedSeat));
        assertEq(stakes.available(POOL, alice), L - 1);
        assertEq(stakes.available(POOL, bob), L);
        assertEq(stakes.poolTokenBalance(POOL), 0);
        stake(alice, 1);
        roundId = openIn(POOL, ITEM + 1);
        draftNow(roundId);
        assertEq(engine.seat(roundId, alice).seats, 1);
        assertEq(stakes.roundLock(roundId, alice), L);
        assertEq(stakes.available(POOL, alice), 0);
    }

    function test_AnAppealJuryMayReportBothEndsAndTheMiddleOfTheScale() public {
        uint16[3] memory scores = [0, MID, uint16(REPORT_GRID)];
        for (uint256 i; i < scores.length; ++i) {
            uint256 roundId = issueUnanimousAppeal(scores[i]);
            assertEq(uint8(engine.round(roundId).kind), uint8(RoundKind.Appeal));
            assertEq(appeals.ruling(i).weightedReportSum, uint256(scores[i]) * JURY_SEATS);
        }
    }
}
