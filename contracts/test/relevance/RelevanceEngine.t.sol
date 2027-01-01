// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {taxOn} from "../../src/core/interfaces/ICuratorTax.sol";
import {RelevanceFixture} from "./RelevanceFixture.sol";
import {RelevanceRules} from "../../src/core/relevance/RelevanceRules.sol";
import {Vm} from "forge-std/Vm.sol";
import {RelevanceEngine} from "../../src/core/relevance/RelevanceEngine.sol";
import {IRelevanceEngine} from "../../src/core/relevance/IRelevanceEngine.sol";
import {IPoolBudgetLedger} from "../../src/core/relevance/IPoolBudgetLedger.sol";
import {
    TicketOrder,
    CancelReason,
    RoundStatus,
    RoundView,
    SeatOutcome,
    Timetable
} from "../../src/core/relevance/RelevanceTypes.sol";
import {ScheduleState} from "../../src/core/relevance/IOrdinaryRoundScheduler.sol";
import {AppealJuryRequest} from "../../src/core/appeals/IAppealChains.sol";
import {AssessmentTarget} from "../../src/core/interfaces/ICurationSubject.sol";
import {IPoolBudgetCredit} from "../../src/core/interfaces/IPoolBudgetCredit.sol";
import {RelevanceParams} from "../../src/core/PoolTypes.sol";
import {IssuedRuling} from "../../src/core/appeals/IAppealChains.sol";

contract RelevanceEngineTest is RelevanceFixture {
    uint32 internal constant UNFILLED_SEATS = 2;

    function threeCuratorRound() internal returns (uint256 roundId) {
        stake(alice, L);
        stake(bob, L);
        stake(carol, L);
        fund(1 ether);
        roundId = openAndDraft();
    }

    function allCommit(uint256 roundId, uint16 a, uint16 b, uint16 c) internal {
        commitAs(roundId, alice, a);
        commitAs(roundId, bob, b);
        commitAs(roundId, carol, c);
    }

    function allSettle(uint256 roundId) internal {
        address[] memory list = new address[](3);
        list[0] = alice;
        list[1] = bob;
        list[2] = carol;
        engine.settleSeats(roundId, list);
    }

    function test_DraftFillsTargetFromSnapshotTicketsAndLocksOneSeatSizeEach() public {
        stake(alice, 2 * L);
        stake(bob, L);
        stake(carol, L + L / 2);
        fund(1 ether);
        uint256 roundId = openAndDraft();
        RoundView memory v = engine.round(roundId);
        assertEq(v.drawnSeats, TARGET);
        uint256 seats =
            engine.seat(roundId, alice).seats + engine.seat(roundId, bob).seats + engine.seat(roundId, carol).seats;
        assertEq(seats, TARGET);
        assertEq(stakes.totals().locked, TARGET * L);
        assertEq(stakes.roundLock(roundId, alice), engine.seat(roundId, alice).seats * L);
    }

    function test_DraftSizeIsCappedByTotalTickets() public {
        stake(alice, L);
        fund(1 ether);
        uint256 roundId = openAndDraft();
        assertEq(engine.round(roundId).drawnSeats, 1);
        assertEq(engine.round(roundId).plannedSeats, TARGET);
    }

    function test_DraftSeedBindsPoolItemRoundSnapshotAndRandomness() public {
        stake(alice, L);
        fund(1 ether);
        uint256 roundId = openIn(POOL, ITEM);
        uint64 snapshotBlock = engine.round(roundId).timetable.snapshotBlock;
        assertEq(snapshotBlock, block.number - 1);
        vm.roll(block.number + 1);
        bytes32 seed = keccak256(abi.encode(POOL, ITEM, roundId, snapshotBlock, blockhash(snapshotBlock + 1)));
        uint64 commitDeadline = uint64(block.timestamp) + COMMIT;
        vm.expectEmit(address(engine));
        emit IRelevanceEngine.RoundDrafted(
            roundId, seed, 1, 1, commitDeadline, commitDeadline + REVEAL, commitDeadline + REVEAL + PROOF
        );
        engine.draft(roundId);
    }

    function test_DepositsAfterSnapshotBlockDoNotBackSeats() public {
        fund(1 ether);
        vm.roll(block.number + 1);
        stake(alice, L);
        subject.post(scheduler, POOL, ITEM, 1);
        scheduler.processDue(POOL, 1);
        uint256 roundId = scheduler.activeOrdinaryRound(POOL, ITEM);
        draftNow(roundId);
        assertEq(uint8(engine.round(roundId).cancelReason), uint8(CancelReason.NoBackedSeat));
    }

    function test_DraftWithoutBackedSeatCancelsAndReleasesReservation() public {
        fund(1 ether);
        uint256 roundId = openAndDraft();
        RoundView memory v = engine.round(roundId);
        assertEq(uint8(v.status), uint8(RoundStatus.Cancelled));
        assertEq(uint8(v.cancelReason), uint8(CancelReason.NoBackedSeat));
        assertEq(budget.budget(POOL).unencumberedWei, 1 ether);
        (ScheduleState state, uint64 at) = scheduler.nextRelevanceRoundAt(POOL, ITEM);
        assertEq(uint8(state), uint8(ScheduleState.Queued));
        assertEq(at, block.timestamp + CADENCE);
    }

    function test_UnfundableTicketsAreSkippedAndAnExhaustedCapCancelsAndUnlocks() public {
        stake(alice, 3 * L);
        stake(bob, L);
        fund(1 ether);
        uint256 roundId = openIn(POOL, ITEM);
        vm.prank(alice);
        stakes.withdraw(POOL, 2 * L);
        draftNow(roundId);
        assertEq(uint8(engine.round(roundId).cancelReason), uint8(CancelReason.DraftCapExhausted));
        assertEq(stakes.totals().locked, 0);
        assertEq(uint8(engine.seat(roundId, bob).outcome), uint8(SeatOutcome.ReturnedAfterFailedRound));
    }

    function test_DraftVisitsTheLesserOfAllTicketsAndThreePerSeatThenCancels() public {
        uint256 specifiedVisitsPerSeat = 3;
        uint256 visitCap = specifiedVisitsPerSeat * TARGET;
        _expectVisitsAfterTheSoleCuratorWithdraws(POOL, visitCap + TARGET, visitCap);
        uint256 smallPool = POOL + 1;
        pools.set(smallPool, params());
        _expectVisitsAfterTheSoleCuratorWithdraws(smallPool, TARGET - 1, TARGET - 1);
    }

    function test_DraftWaitsForRandomnessOfTheBlockAfterTheSnapshot() public {
        stake(alice, L);
        fund(1 ether);
        uint256 roundId = openIn(POOL, ITEM);
        vm.expectRevert(RelevanceEngine.RandomnessUnavailable.selector);
        engine.draft(roundId);
    }

    function test_DraftAtTheRandomnessDeadlineCancels() public {
        stake(alice, L);
        fund(1 ether);
        uint256 roundId = openIn(POOL, ITEM);
        vm.warp(engine.round(roundId).timetable.randomnessDeadline);
        draftNow(roundId);
        assertEq(uint8(engine.round(roundId).cancelReason), uint8(CancelReason.RandomnessMissed));
    }

    function test_DraftedRoundCannotBeDraftedAgain() public {
        uint256 roundId = threeCuratorRound();
        vm.expectRevert(RelevanceEngine.WrongStatus.selector);
        engine.draft(roundId);
    }

    function test_TimetableFollowsTheDraftAndStatusFollowsTime() public {
        uint256 roundId = threeCuratorRound();
        RoundView memory v = engine.round(roundId);
        assertEq(v.timetable.draftedAt, block.timestamp);
        assertEq(v.timetable.commitDeadline, block.timestamp + COMMIT);
        assertEq(v.timetable.revealDeadline, block.timestamp + COMMIT + REVEAL);
        assertEq(v.timetable.proofCutoff, block.timestamp + COMMIT + REVEAL + PROOF);
        assertEq(uint8(v.status), uint8(RoundStatus.CommitOpen));
        toReveal(roundId);
        assertEq(uint8(engine.round(roundId).status), uint8(RoundStatus.RevealOpen));
        vm.warp(v.timetable.revealDeadline);
        assertEq(uint8(engine.round(roundId).status), uint8(RoundStatus.Scoring));
    }

    function test_CommitIsOncePerDraftedCuratorBeforeTheCommitDeadline() public {
        uint256 roundId = threeCuratorRound();
        vm.prank(dave);
        vm.expectRevert(RelevanceEngine.NotDrafted.selector);
        engine.commit(roundId, bytes32(uint256(1)));
        commitAs(roundId, alice, MID);
        vm.prank(alice);
        vm.expectRevert(RelevanceEngine.AlreadyCommitted.selector);
        engine.commit(roundId, bytes32(uint256(1)));
        toReveal(roundId);
        vm.prank(bob);
        vm.expectRevert(RelevanceEngine.OutsideWindow.selector);
        engine.commit(roundId, bytes32(uint256(1)));
    }

    function test_RevealOpensAtTheCommitDeadlineAndClosesAtTheRevealDeadline() public {
        uint256 roundId = threeCuratorRound();
        allCommit(roundId, MID, MID, MID);
        vm.warp(engine.round(roundId).timetable.commitDeadline - 1);
        vm.prank(alice);
        vm.expectRevert(RelevanceEngine.OutsideWindow.selector);
        engine.reveal(roundId, MID, salt(alice));
        toReveal(roundId);
        revealAs(roundId, alice, MID);
        vm.warp(engine.round(roundId).timetable.revealDeadline);
        vm.prank(bob);
        vm.expectRevert(RelevanceEngine.OutsideWindow.selector);
        engine.reveal(roundId, MID, salt(bob));
    }

    function test_RevealMustOpenTheCommitmentOnceWithinTheGrid() public {
        uint256 roundId = threeCuratorRound();
        commitAs(roundId, alice, 1001);
        commitAs(roundId, bob, MID);
        toReveal(roundId);
        vm.prank(alice);
        vm.expectRevert(RelevanceEngine.InvalidReport.selector);
        engine.reveal(roundId, 1001, salt(alice));
        vm.prank(bob);
        vm.expectRevert(RelevanceEngine.OpeningMismatch.selector);
        engine.reveal(roundId, MID + 1, salt(bob));
        revealAs(roundId, bob, MID);
        vm.prank(bob);
        vm.expectRevert(RelevanceEngine.AlreadyRevealed.selector);
        engine.reveal(roundId, MID, salt(bob));
        vm.prank(carol);
        vm.expectRevert(RelevanceEngine.NotCommitted.selector);
        engine.reveal(roundId, MID, salt(carol));
    }

    function test_RevealsAccumulateTheExactSeatWeightedAggregate() public {
        address[3] memory jurors = [alice, bob, carol];
        uint16[3] memory reports = [uint16(400), 607, 1000];
        uint256 roundId = threeCuratorRound();
        allCommit(roundId, reports[0], reports[1], reports[2]);
        toReveal(roundId);
        uint256 sum;
        uint256 squares;
        for (uint256 i; i < jurors.length; ++i) {
            revealAs(roundId, jurors[i], reports[i]);
            sum += reports[i];
            squares += uint256(reports[i]) * reports[i];
            assertEq(engine.seat(roundId, jurors[i]).reportThousandths, reports[i]);
        }
        RoundView memory v = engine.round(roundId);
        assertEq(v.aggregate.validSeats, jurors.length);
        assertEq(v.aggregate.weightedReportSum, sum);
        assertEq(v.aggregate.weightedSquareSum, squares);
    }

    function test_CompleteWaitsForTheProofCutoff() public {
        uint256 roundId = threeCuratorRound();
        vm.warp(engine.round(roundId).timetable.proofCutoff - 1);
        vm.expectRevert(RelevanceEngine.OutsideWindow.selector);
        engine.complete(roundId);
    }

    function test_QuorumFailsBelowTwoThirdsOfDrawnWeight() public {
        uint256 roundId = threeCuratorRound();
        allCommit(roundId, MID, MID, MID);
        toReveal(roundId);
        revealAs(roundId, alice, MID);
        toProofCutoff(roundId);
        engine.complete(roundId);
        assertEq(uint8(engine.round(roundId).cancelReason), uint8(CancelReason.QuorumFailed));
        assertEq(appeals.rulingCount(), 0);
        assertEq(budget.budget(POOL).reservedWei, 0);
        allSettle(roundId);
        assertEq(stakes.available(POOL, alice), L);
        assertEq(uint8(engine.seat(roundId, alice).outcome), uint8(SeatOutcome.ReturnedAfterFailedRound));
        assertEq(stakes.committeeEscrow(roundId), 2 * L);
        assertEq(budget.entitlement(alice), 0);
    }

    /// FP: a failed ordinary round keeps its scheduling slot until its failure settlement completes.
    function test_FailedRoundKeepsItsSchedulingSlotUntilEverySeatIsSettled() public {
        uint256 roundId = threeCuratorRound();
        allCommit(roundId, MID, MID, MID);
        toReveal(roundId);
        revealAs(roundId, alice, MID);
        toProofCutoff(roundId);
        engine.complete(roundId);
        engine.settleSeats(roundId, one(alice));
        engine.settleSeats(roundId, one(bob));
        assertEq(scheduler.activeOrdinaryRound(POOL, ITEM), roundId);
        vm.warp(block.timestamp + 1 hours);
        engine.settleSeats(roundId, one(carol));
        assertEq(scheduler.activeOrdinaryRound(POOL, ITEM), 0);
        (, uint64 at) = scheduler.nextRelevanceRoundAt(POOL, ITEM);
        assertEq(at, block.timestamp + CADENCE);
    }

    function test_QuorumHoldsExactlyAtTwoThirdsAndTheAbsentSeatHasNoVote() public {
        uint256 roundId = threeCuratorRound();
        allCommit(roundId, 900, 400, MID);
        toReveal(roundId);
        revealAs(roundId, alice, 900);
        revealAs(roundId, bob, 400);
        toProofCutoff(roundId);
        engine.complete(roundId);
        assertEq(uint8(engine.round(roundId).status), uint8(RoundStatus.Finalized));
        assertEq(appeals.ruling(0).weightedReportSum, 900 + 400);
    }

    function test_AnIssuedScoreIsTheMedianAndAPenaltyMeasuresDistanceFromIt() public {
        uint256 roundId = threeCuratorRound();
        allCommit(roundId, 900, 400, 500);
        toReveal(roundId);
        revealAs(roundId, alice, 900);
        revealAs(roundId, bob, 400);
        revealAs(roundId, carol, 500);
        assertEq(engine.round(roundId).aggregate.weightedReportSum, 1800);
        toProofCutoff(roundId);
        engine.complete(roundId);
        IssuedRuling memory ruling = appeals.ruling(0);
        assertEq(ruling.weightedReportSum, 3 * 500);
        assertEq(ruling.weightedSquareSum, 3 * 500 * 500 + 400 * 400 + 100 * 100);
        assertEq(engine.round(roundId).aggregate.weightedReportSum, ruling.weightedReportSum);
        assertEq(engine.round(roundId).aggregate.weightedSquareSum, ruling.weightedSquareSum);
        appeals.setCommittee(roundId, true, roundId);
        uint256 penaltyOfTheVoteFarthestFromTheMedian = 68;
        vm.expectEmit(address(engine));
        emit IRelevanceEngine.CommitteeGraded(roundId, alice, roundId, penaltyOfTheVoteFarthestFromTheMedian, false);
        assertTrue(engine.settleCommittee(roundId, type(uint256).max));
    }

    function test_IssuanceEarnsOneFeePerValidSeatAndReturnsTheRestOfTheReservation() public {
        RelevanceParams memory p = params();
        p.roundTargetSize = TARGET + UNFILLED_SEATS;
        pools.set(POOL, p);
        uint256 roundId = threeCuratorRound();
        allCommit(roundId, 400, 600, MID);
        toReveal(roundId);
        revealAs(roundId, alice, 400);
        revealAs(roundId, bob, 600);
        revealAs(roundId, carol, MID);
        toProofCutoff(roundId);
        engine.complete(roundId);
        assertEq(budget.earnedUnassigned(roundId), 3 * FEE);
        assertEq(budget.budget(POOL).reservedWei, 0);
        uint256 fees = 3 * FEE;
        assertEq(budget.budget(POOL).unencumberedWei, 1 ether - fees - taxOn(fees));
        IssuedRuling memory ruling = appeals.ruling(0);
        assertEq(ruling.juryId, engine.round(roundId).juryId);
        assertEq(ruling.levelId, 0);
        assertEq(ruling.weightedReportSum, 1500);
        assertEq(ruling.weightedSquareSum, 400 * 400 + 600 * 600 + uint256(MID) * MID);
        assertEq(ruling.validSeats, 3);
        assertEq(ruling.plannedSeats, p.roundTargetSize);
        assertEq(ruling.target.revision, 1);
        (ScheduleState state, uint64 at) = scheduler.nextRelevanceRoundAt(POOL, ITEM);
        assertEq(uint8(state), uint8(ScheduleState.Queued));
        assertEq(at, block.timestamp + CADENCE);
    }

    function test_SeatSettlementAssignsEachRevealersFeeOnceWithoutTheOthers() public {
        uint256 roundId = threeCuratorRound();
        allCommit(roundId, MID, MID, MID);
        toReveal(roundId);
        revealAs(roundId, alice, MID);
        revealAs(roundId, bob, MID);
        revealAs(roundId, carol, MID);
        toProofCutoff(roundId);
        engine.complete(roundId);
        engine.settleSeats(roundId, one(bob));
        assertEq(budget.entitlement(bob), FEE);
        assertEq(budget.entitlement(alice), 0);
        assertEq(uint8(engine.seat(roundId, bob).outcome), uint8(SeatOutcome.AwaitingChainFinality));
        assertEq(stakes.roundLock(roundId, bob), L);
        engine.settleSeats(roundId, one(bob));
        assertEq(budget.entitlement(bob), FEE);
    }

    function test_NonRevealerForfeitsItsLockToTheCommitteeWithoutWaitingForFinality() public {
        uint256 pool2 = 2;
        _fivePool(pool2);
        address[5] memory curators = _five();
        uint256 roundId = _openDraftIn(pool2);
        for (uint256 i; i < curators.length; ++i) {
            commitAs(roundId, curators[i], MID);
        }
        toReveal(roundId);
        uint256 absent = curators.length - 1;
        for (uint256 i; i < absent; ++i) {
            revealAs(roundId, curators[i], MID);
        }
        toProofCutoff(roundId);
        engine.complete(roundId);
        vm.expectEmit(address(engine));
        emit IRelevanceEngine.NonParticipation(
            pool2, curators[absent], roundId, engine.round(roundId).timetable.revealDeadline
        );
        engine.settleSeats(roundId, one(curators[absent]));
        assertEq(stakes.committeeEscrow(roundId), L);
        assertEq(stakes.stakeOf(pool2, curators[absent]).deposited, 0);
        assertEq(uint8(engine.seat(roundId, curators[absent]).outcome), uint8(SeatOutcome.NonParticipant));
    }

    function test_SettleSeatsRequiresACompletedDraftedRound() public {
        uint256 roundId = threeCuratorRound();
        vm.expectRevert(RelevanceEngine.WrongStatus.selector);
        engine.settleSeats(roundId, one(alice));
    }

    function test_MultiSeatCuratorVotesAndEarnsWithEveryDrawnSeat() public {
        stake(alice, 3 * L);
        fund(1 ether);
        uint256 roundId = openAndDraft();
        assertEq(engine.seat(roundId, alice).seats, TARGET);
        commitAs(roundId, alice, MID);
        toReveal(roundId);
        revealAs(roundId, alice, MID);
        toProofCutoff(roundId);
        engine.complete(roundId);
        assertEq(engine.round(roundId).aggregate.validSeats, TARGET);
        assertEq(engine.round(roundId).aggregate.weightedReportSum, uint256(TARGET) * MID);
        engine.settleSeats(roundId, one(alice));
        assertEq(budget.entitlement(alice), TARGET * FEE);
    }

    function test_RecordedTargetIsFixedAtOpeningDespiteAmendment() public {
        uint256 roundId = threeCuratorRound();
        subject.post(scheduler, POOL, ITEM, 2);
        assertEq(engine.round(roundId).target.revision, 1);
        assertEq(engine.round(roundId).target.targetId, keccak256(abi.encode(POOL, ITEM, uint32(1))));
    }

    function test_AProvenLeakConfiscatesUnlockedFirstAndRedirectsTheFee() public {
        stake(alice, L);
        stake(bob, L);
        stake(carol, L);
        fund(1 ether);
        uint256 roundId = openIn(POOL, ITEM);
        stake(alice, 3 * L);
        draftNow(roundId);
        allCommit(roundId, MID, MID, MID);
        reportLeak(roundId, alice, MID, reporter);
        assertEq(stakes.leakEscrow(roundId, alice), 3 * L);
        assertEq(stakes.roundLock(roundId, alice), L);
        toReveal(roundId);
        revealAs(roundId, alice, MID);
        revealAs(roundId, bob, MID);
        revealAs(roundId, carol, MID);
        toProofCutoff(roundId);
        engine.complete(roundId);
        engine.settleSeats(roundId, one(alice));
        assertEq(stakes.rewardBalance(POOL, reporter), 3 * L);
        assertEq(budget.entitlement(reporter), FEE);
        assertEq(budget.entitlement(alice), 0);
        assertEq(engine.round(roundId).aggregate.validSeats, 3);
    }

    function test_LeakPenaltyFallsBackToThisRoundsLockWithoutDebt() public {
        uint256 roundId = threeCuratorRound();
        allCommit(roundId, MID, MID, MID);
        reportLeak(roundId, alice, MID, reporter);
        assertEq(stakes.leakEscrow(roundId, alice), L);
        assertEq(stakes.stakeOf(POOL, alice).deposited, 0);
        assertEq(stakes.stakeOf(POOL, alice).lastSlashedAt, block.timestamp);
    }

    function test_TheEarlierRegistrationWinsOverAnEarlierProof() public {
        uint256 roundId = threeCuratorRound();
        allCommit(roundId, MID, MID, MID);
        bytes32 nonce = keccak256("nonce");
        bytes32 seal = engine.leakSealHash(roundId, alice, reporter, MID, salt(alice), nonce);
        vm.prank(dave);
        uint256 sealedSeq = engine.registerSealedLeak(roundId, alice, seal);
        uint256 laterSeq = reportLeak(roundId, alice, MID, bob);
        assertLt(sealedSeq, laterSeq);
        assertEq(engine.seat(roundId, alice).leakReporter, bob);
        vm.warp(engine.round(roundId).timetable.proofCutoff - 1);
        engine.openSealedLeak(roundId, alice, reporter, MID, salt(alice), nonce);
        assertEq(engine.seat(roundId, alice).leakReporter, reporter);
        assertEq(engine.seat(roundId, alice).leakRegistrationSeq, sealedSeq);
        assertEq(stakes.leakEscrow(roundId, alice), L);
    }

    function test_NoLeakReportCanBeRegisteredOnceRevealsBegin() public {
        uint256 roundId = threeCuratorRound();
        allCommit(roundId, MID, MID, MID);
        bytes32 seal = engine.leakSealHash(roundId, alice, reporter, MID, salt(alice), keccak256("nonce"));
        Timetable memory timetable = engine.round(roundId).timetable;
        uint64[2] memory laterPhases = [timetable.commitDeadline, timetable.revealDeadline];
        for (uint256 i; i < laterPhases.length; ++i) {
            vm.warp(laterPhases[i]);
            vm.expectRevert(RelevanceEngine.LeakRegistrationClosed.selector);
            engine.registerSealedLeak(roundId, alice, seal);
        }
    }

    function test_AnAcceptedProofClosesRegistrationAgainstThatCuratorOnly() public {
        uint256 roundId = threeCuratorRound();
        allCommit(roundId, MID, MID, MID);
        reportLeak(roundId, alice, MID, reporter);
        vm.expectRevert(RelevanceEngine.LeakRegistrationClosed.selector);
        engine.registerSealedLeak(roundId, alice, keccak256("seal"));
        vm.warp(engine.round(roundId).timetable.commitDeadline - 1);
        engine.registerSealedLeak(roundId, bob, keccak256("seal"));
    }

    function test_SealedProofMustArriveBeforeTheProofCutoffAndNameAReporter() public {
        uint256 roundId = threeCuratorRound();
        allCommit(roundId, MID, MID, MID);
        bytes32 nonce = keccak256("nonce");
        engine.registerSealedLeak(
            roundId, alice, engine.leakSealHash(roundId, alice, reporter, MID, salt(alice), nonce)
        );
        engine.registerSealedLeak(
            roundId, alice, engine.leakSealHash(roundId, alice, address(0), MID, salt(alice), nonce)
        );
        vm.expectRevert(RelevanceEngine.ZeroReporter.selector);
        engine.openSealedLeak(roundId, alice, address(0), MID, salt(alice), nonce);
        vm.expectRevert(RelevanceEngine.UnknownSeal.selector);
        engine.openSealedLeak(roundId, alice, dave, MID, salt(alice), nonce);
        vm.warp(engine.round(roundId).timetable.proofCutoff);
        vm.expectRevert(RelevanceEngine.OutsideWindow.selector);
        engine.openSealedLeak(roundId, alice, reporter, MID, salt(alice), nonce);
    }

    function test_ASealMisfiledUnderAnotherCuratorStillRegistersAndOpensForItsTarget() public {
        uint256 roundId = threeCuratorRound();
        allCommit(roundId, MID, MID, MID);
        bytes32 nonce = keccak256("nonce");
        bytes32 sealForBob = engine.leakSealHash(roundId, bob, reporter, MID, salt(bob), nonce);
        engine.registerSealedLeak(roundId, alice, sealForBob);
        engine.registerSealedLeak(roundId, bob, sealForBob);
        engine.openSealedLeak(roundId, bob, reporter, MID, salt(bob), nonce);
        assertEq(engine.seat(roundId, bob).leakReporter, reporter);
    }

    function test_ASealedProofOpensOnce() public {
        uint256 roundId = threeCuratorRound();
        allCommit(roundId, MID, MID, MID);
        bytes32 nonce = keccak256("nonce");
        engine.registerSealedLeak(
            roundId, alice, engine.leakSealHash(roundId, alice, reporter, MID, salt(alice), nonce)
        );
        engine.openSealedLeak(roundId, alice, reporter, MID, salt(alice), nonce);
        vm.expectRevert(RelevanceEngine.SealAlreadyOpened.selector);
        engine.openSealedLeak(roundId, alice, reporter, MID, salt(alice), nonce);
    }

    function test_LeakerWhoDoesNotRevealYieldsTokensButNoFee() public {
        uint256 pool2 = 2;
        _fivePool(pool2);
        address[5] memory curators = _five();
        address leaker = curators[0];
        address outsider = makeAddr("outsider");
        uint256 roundId = _openDraftIn(pool2);
        for (uint256 i; i < curators.length; ++i) {
            commitAs(roundId, curators[i], MID);
        }
        reportLeak(roundId, leaker, MID, outsider);
        toReveal(roundId);
        for (uint256 i = 1; i < curators.length; ++i) {
            revealAs(roundId, curators[i], MID);
        }
        toProofCutoff(roundId);
        engine.complete(roundId);
        assertEq(uint8(engine.round(roundId).status), uint8(RoundStatus.Finalized));
        engine.settleSeats(roundId, one(leaker));
        assertEq(stakes.rewardBalance(pool2, outsider), L);
        assertEq(budget.entitlement(outsider), 0);
        assertEq(stakes.poolTokenBalance(pool2), 0);
    }

    function test_RoundViewRejectsARoundThatWasNeverOpened() public {
        uint256 roundId = threeCuratorRound();
        vm.expectRevert(RelevanceEngine.UnknownRound.selector);
        engine.round(roundId + 1);
    }

    function test_CommitteeWaitsForChainFinality() public {
        uint256 roundId = _issuedRound(MID, MID, MID);
        vm.expectRevert(RelevanceEngine.ChainNotFinal.selector);
        engine.settleCommittee(roundId, 10);
    }

    function test_FivePenaltyUnitsSplitTwoTwoOneInBoundedBatches() public {
        pools.set(POOL, _withEpsilon(4e16));
        (uint256 ref, uint256 next) = _settledUniformReference();
        uint256 roundId = _issuedRoundAt(next, MID, MID, 542);
        appeals.setCommittee(roundId, true, ref);
        uint256 gradingSteps = engine.draftedCurators(roundId).length;
        uint256 partialSteps = gradingSteps + 1;
        uint256 calls;
        while (!engine.settleCommittee(roundId, 1)) {
            if (++calls == partialSteps) break;
        }
        assertEq(engine.round(roundId).committeeCursor, partialSteps);
        assertFalse(engine.round(roundId).committeeDone);
        assertTrue(engine.settleCommittee(roundId, type(uint256).max));
        assertTrue(engine.round(roundId).committeeDone);
        vm.recordLogs();
        assertTrue(engine.settleCommittee(roundId, 1));
        assertEq(vm.getRecordedLogs().length, 0);
        assertEq(stakes.rewardBalance(POOL, alice), 2);
        assertEq(stakes.rewardBalance(POOL, bob), 2);
        assertEq(stakes.poolTokenBalance(POOL), 1);
        assertEq(stakes.stakeOf(POOL, carol).deposited, L - 5);
        assertEq(stakes.totals().locked, 0);
        assertEq(uint8(engine.seat(roundId, carol).outcome), uint8(SeatOutcome.CommitteeSettled));
    }

    function test_ThreePenaltyUnitsAmongFourCoherentCuratorsAllGoToThePool() public {
        uint256 pool2 = 2;
        _fivePool(pool2, 3e16);
        address[5] memory curators = _five();
        uint256 outlier = curators.length - 1;
        uint16 outlierReport = 531;
        uint256 roundId = _openDraftIn(pool2);
        for (uint256 i; i < curators.length; ++i) {
            commitAs(roundId, curators[i], i == outlier ? outlierReport : MID);
        }
        toReveal(roundId);
        for (uint256 i; i < outlier; ++i) {
            revealAs(roundId, curators[i], MID);
        }
        revealAs(roundId, curators[outlier], outlierReport);
        toProofCutoff(roundId);
        engine.complete(roundId);
        uint256 ref = _uniformRoundIn(pool2, curators);
        appeals.setCommittee(roundId, true, ref);
        vm.expectEmit(address(engine));
        emit IRelevanceEngine.CommitteeSettled(roundId, ref, 3, 4 * L, 0, 3);
        assertTrue(engine.settleCommittee(roundId, 100));
        assertEq(stakes.poolTokenBalance(pool2), 3);
        assertEq(stakes.rewardBalance(pool2, curators[0]), 0);
        assertEq(stakes.stakeOf(pool2, curators[outlier]).deposited, 2 * L - 3);
    }

    function test_EmptyCoherentSetSendsEveryPenaltyToThePool() public {
        (uint256 ref, uint256 next) = _settledUniformReference();
        uint256 roundId = _issuedRoundAt(next, 0, 0, 1000);
        appeals.setCommittee(roundId, true, ref);
        assertTrue(engine.settleCommittee(roundId, 100));
        assertEq(stakes.poolTokenBalance(POOL), 3 * L);
        assertEq(stakes.totals().deposited, 0);
    }

    /// FP coherence: reports [0, 1000] of weight 1 give mu = sigma = 500 and rho = 20/13 at K = 0.65, so
    /// p = 7/13 and floor(p w) = 0 for both incoherent curators.
    function test_PartialPenaltyBelowOneUnitFloorsToZero() public {
        uint256 pool3 = 3;
        RelevanceParams memory p = params();
        p.seatSize = 1;
        p.roundTargetSize = 2;
        p.coherenceKWad = 0.65e18;
        p.epsilonSigmaWad = 1;
        pools.set(pool3, p);
        address[2] memory curators = [alice, bob];
        for (uint256 i; i < curators.length; ++i) {
            stakeIn(pool3, curators[i], 1);
        }
        budget.credit{value: 1 ether}(pool3, IPoolBudgetCredit.Inflow.TopUp);
        uint256 roundId = _openDraftIn(pool3);
        commitAs(roundId, alice, 0);
        commitAs(roundId, bob, 1000);
        toReveal(roundId);
        revealAs(roundId, alice, 0);
        revealAs(roundId, bob, 1000);
        toProofCutoff(roundId);
        engine.complete(roundId);
        appeals.setCommittee(roundId, true, roundId);
        vm.recordLogs();
        assertTrue(engine.settleCommittee(roundId, 100));
        assertEq(_incoherentZeroGrades(vm.getRecordedLogs()), curators.length);
        assertEq(stakes.poolTokenBalance(pool3), 0);
        assertEq(stakes.available(pool3, alice), 1);
        assertEq(stakes.available(pool3, bob), 1);
    }

    function test_CommitteeInsideTheTerminalBandRecoversTheWholeLock() public {
        (uint256 ref, uint256 next) = _settledUniformReference();
        uint256 roundId = _issuedRoundAt(next, MID, MID, MID + 1);
        appeals.setCommittee(roundId, true, ref);
        assertTrue(engine.settleCommittee(roundId, 100));
        assertEq(stakes.available(POOL, carol), L);
        assertEq(stakes.poolTokenBalance(POOL), 0);
        assertEq(stakes.rewardBalance(POOL, alice), 0);
        assertEq(stakes.rewardBalance(POOL, bob), 0);
        assertEq(stakes.rewardBalance(POOL, carol), 0);
    }

    function test_AppealJuryReservesUpToItsCeilingAndRetriesAfterAFailedDraw() public {
        fund(FEE);
        AppealJuryRequest memory request = AppealJuryRequest(POOL, ITEM, AssessmentTarget(1, keccak256("t")), 1, 6);
        (uint256 juryId, uint256 reserved) = appeals.openJury(engine, request);
        assertEq(reserved, FEE);
        uint256 roundId = engine.currentAttempt(juryId);
        vm.roll(block.number + 1);
        engine.draft(roundId);
        assertEq(uint8(engine.round(roundId).cancelReason), uint8(CancelReason.NoBackedSeat));
        (, uint256 stillReserved) = budget.reservation(juryId);
        assertEq(stillReserved, FEE);
        assertEq(engine.retryAvailableAt(juryId), block.timestamp + CADENCE);
        vm.expectRevert(RelevanceEngine.NotRetryable.selector);
        engine.retryJury(juryId);
        vm.warp(block.timestamp + CADENCE);
        uint256 retry = engine.retryJury(juryId);
        assertEq(engine.currentAttempt(juryId), retry);
        assertEq(engine.round(retry).juryId, juryId);
        assertEq(engine.retryAvailableAt(juryId), 0);
    }

    function test_AnAppealJuryIsAbandonedAfterItsFourthFailedDrawNotCountingQuorumFailures() public {
        stake(alice, L);
        fund(FEE);
        vm.roll(block.number + 1);
        uint256 levelId = 1;
        (uint256 juryId,) =
            appeals.openJury(engine, AppealJuryRequest(POOL, ITEM, AssessmentTarget(1, keccak256("t")), levelId, 6));
        uint256 withoutQuorum = engine.currentAttempt(juryId);
        vm.roll(block.number + 1);
        engine.draft(withoutQuorum);
        toProofCutoff(withoutQuorum);
        engine.complete(withoutQuorum);
        assertEq(uint8(engine.round(withoutQuorum).cancelReason), uint8(CancelReason.QuorumFailed));
        CancelReason[4] memory failures = [
            CancelReason.DraftCapExhausted,
            CancelReason.RandomnessMissed,
            CancelReason.DraftCapExhausted,
            CancelReason.DraftCapExhausted
        ];
        for (uint256 i; i < failures.length; ++i) {
            assertEq(appeals.undrawnLevelCount(), 0);
            vm.warp(engine.retryAvailableAt(juryId));
            uint256 attempt = engine.retryJury(juryId);
            vm.roll(block.number + 1);
            if (failures[i] == CancelReason.RandomnessMissed) {
                vm.warp(engine.round(attempt).timetable.randomnessDeadline);
            }
            engine.draft(attempt);
            assertEq(uint8(engine.round(attempt).cancelReason), uint8(failures[i]));
        }
        assertEq(appeals.undrawnLevelCount(), 1);
        assertEq(appeals.undrawnLevels(0), levelId);
        assertEq(budget.budget(POOL).unencumberedWei, FEE);
        assertEq(engine.retryAvailableAt(juryId), 0);
        vm.warp(block.timestamp + CADENCE);
        vm.expectRevert(RelevanceEngine.NotRetryable.selector);
        engine.retryJury(juryId);
    }

    function test_AppealIssuanceTakesThePoolShareFirstAndTheRestFromTheContest() public {
        stake(alice, L);
        stake(bob, L);
        fund(FEE);
        vm.roll(block.number + 1);
        AppealJuryRequest memory request = AppealJuryRequest(POOL, ITEM, AssessmentTarget(1, keccak256("t")), 1, 2);
        (uint256 juryId,) = appeals.openJury(engine, request);
        uint256 roundId = engine.currentAttempt(juryId);
        vm.roll(block.number + 1);
        engine.draft(roundId);
        commitAs(roundId, alice, MID);
        commitAs(roundId, bob, MID);
        toReveal(roundId);
        revealAs(roundId, alice, MID);
        revealAs(roundId, bob, MID);
        toProofCutoff(roundId);
        vm.expectEmit(address(budget));
        emit IPoolBudgetLedger.ReservationEarned(POOL, juryId, roundId, FEE);
        vm.expectEmit(address(budget));
        emit IPoolBudgetLedger.ContestFeeShareReceived(roundId, FEE);
        engine.complete(roundId);
        assertEq(appeals.contestShares(0), FEE);
        assertEq(budget.earnedUnassigned(roundId), 2 * FEE);
        assertEq(budget.budget(POOL).unencumberedWei, 0);
    }

    function test_AppealIssuanceRevertsWhenTheContestShareIsNotPaidInFull() public {
        stake(alice, L);
        fund(1);
        vm.roll(block.number + 1);
        AppealJuryRequest memory request = AppealJuryRequest(POOL, ITEM, AssessmentTarget(1, keccak256("t")), 1, 1);
        (uint256 juryId,) = appeals.openJury(engine, request);
        uint256 roundId = engine.currentAttempt(juryId);
        vm.roll(block.number + 1);
        engine.draft(roundId);
        commitAs(roundId, alice, MID);
        toReveal(roundId);
        revealAs(roundId, alice, MID);
        toProofCutoff(roundId);
        appeals.setUnderpay(1);
        vm.expectRevert(RelevanceEngine.ContestFeeShareMismatch.selector);
        engine.complete(roundId);
    }

    function test_OrdinaryJuryIsNotRetryable() public {
        fund(1 ether);
        uint256 roundId = openAndDraft();
        uint256 juryId = engine.round(roundId).juryId;
        vm.warp(block.timestamp + CADENCE);
        vm.expectRevert(RelevanceEngine.NotRetryable.selector);
        engine.retryJury(juryId);
    }

    function test_OnlyWiredSiblingsOpenOrCancelJuries() public {
        AssessmentTarget memory target = AssessmentTarget(1, keccak256("t"));
        vm.expectRevert(RelevanceEngine.NotScheduler.selector);
        engine.openOrdinaryRound(POOL, ITEM, target);
        vm.expectRevert(RelevanceEngine.NotScheduler.selector);
        engine.cancelScheduledOrdinaryRound(1);
        vm.expectRevert(RelevanceEngine.NotAppeals.selector);
        engine.openAppealJury(AppealJuryRequest(POOL, ITEM, target, 1, 1));
    }

    function test_ExitCancelsAnUndraftedRoundButADraftedOneContinues() public {
        stake(alice, L);
        fund(1 ether);
        uint256 scheduled = openIn(POOL, ITEM);
        subject.exit(scheduler, POOL, ITEM);
        assertEq(uint8(engine.round(scheduled).cancelReason), uint8(CancelReason.ItemExitedBeforeDraw));
        assertEq(budget.budget(POOL).unencumberedWei, 1 ether);
        assertEq(appeals.exits(), 1);

        uint256 other = ITEM + 1;
        uint256 drafted = openIn(POOL, other);
        vm.roll(block.number + 1);
        engine.draft(drafted);
        subject.exit(scheduler, POOL, other);
        commitAs(drafted, alice, MID);
        toReveal(drafted);
        revealAs(drafted, alice, MID);
        toProofCutoff(drafted);
        engine.complete(drafted);
        assertEq(appeals.rulingCount(), 1);
        (ScheduleState state,) = scheduler.nextRelevanceRoundAt(POOL, other);
        assertEq(uint8(state), uint8(ScheduleState.Exited));
    }

    /// A uniform MID round whose committee has settled (so its locks are free), and the item's next round,
    /// opened but not drafted.
    function _settledUniformReference() internal returns (uint256 ref, uint256 next) {
        stake(alice, L);
        stake(bob, L);
        stake(carol, L);
        fund(1 ether);
        ref = _issuedRoundAt(openAndDraft(), MID, MID, MID);
        appeals.setCommittee(ref, true, ref);
        assertTrue(engine.settleCommittee(ref, 100));
        next = scheduler.activeOrdinaryRound(POOL, ITEM);
    }

    function _issuedRound(uint16 a, uint16 b, uint16 c) internal returns (uint256 roundId) {
        stake(alice, L);
        stake(bob, L);
        stake(carol, L);
        fund(1 ether);
        roundId = _issuedRoundAt(openAndDraft(), a, b, c);
    }

    function _issuedRoundAt(uint256 roundId, uint16 a, uint16 b, uint16 c) internal returns (uint256) {
        if (engine.round(roundId).status == RoundStatus.Scheduled) draftNow(roundId);
        allCommit(roundId, a, b, c);
        toReveal(roundId);
        revealAs(roundId, alice, a);
        revealAs(roundId, bob, b);
        revealAs(roundId, carol, c);
        toProofCutoff(roundId);
        engine.complete(roundId);
        if (scheduler.activeOrdinaryRound(POOL, ITEM) == 0) {
            vm.warp(block.timestamp + CADENCE);
            scheduler.processDue(POOL, 1);
        }
        return roundId;
    }

    function _withEpsilon(uint128 epsilon) internal pure returns (RelevanceParams memory p) {
        p = params();
        p.epsilonSigmaWad = epsilon;
    }

    function _fivePool(uint256 poolId) internal {
        _fivePool(poolId, params().epsilonSigmaWad);
    }

    /// Five curators with one seat each in a pool whose round drafts all five.
    function _fivePool(uint256 poolId, uint128 epsilon) internal {
        RelevanceParams memory p = _withEpsilon(epsilon);
        address[5] memory curators = _five();
        p.roundTargetSize = uint32(curators.length);
        pools.set(poolId, p);
        for (uint256 i; i < curators.length; ++i) {
            stakeIn(poolId, curators[i], L);
        }
        budget.credit{value: 1 ether}(poolId, IPoolBudgetCredit.Inflow.TopUp);
    }

    function _incoherentZeroGrades(Vm.Log[] memory logs) internal pure returns (uint256 count) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != IRelevanceEngine.CommitteeGraded.selector) continue;
            (, uint256 assessed, bool coherent) = abi.decode(logs[i].data, (uint256, uint256, bool));
            if (assessed == 0 && !coherent) ++count;
        }
    }

    function _five() internal view returns (address[5] memory) {
        return [alice, bob, carol, dave, reporter];
    }

    function _expectVisitsAfterTheSoleCuratorWithdraws(uint256 poolId, uint256 tickets, uint256 visits) internal {
        stakeIn(poolId, alice, tickets * L);
        budget.credit{value: 1 ether}(poolId, IPoolBudgetCredit.Inflow.TopUp);
        uint256 roundId = openIn(poolId, ITEM);
        vm.prank(alice);
        stakes.withdraw(poolId, tickets * L);
        vm.roll(block.number + 1);
        uint256 snapshotBlock = engine.round(roundId).timetable.snapshotBlock;
        (, bytes32 value) = engine.randomnessOf(roundId);
        bytes32 seed = keccak256(abi.encode(poolId, ITEM, roundId, snapshotBlock, value));
        TicketOrder memory order = TicketOrder(seed, tickets, snapshotBlock);
        uint256 seats = tickets < TARGET ? tickets : TARGET;
        vm.expectCall(address(stakes), abi.encodeCall(stakes.drawSeats, (poolId, roundId, order, 0, visits, seats)));
        engine.draft(roundId);
        assertEq(uint8(engine.round(roundId).cancelReason), uint8(CancelReason.DraftCapExhausted));
    }

    function _openDraftIn(uint256 poolId) internal returns (uint256 roundId) {
        roundId = openIn(poolId, ITEM);
        draftNow(roundId);
    }

    /// A finalized round in `poolId` where every curator reported MID. Each curator first deposits one more
    /// seat, since an earlier round in the pool may still hold its locks.
    function _uniformRoundIn(uint256 poolId, address[5] memory curators) internal returns (uint256 roundId) {
        for (uint256 i; i < curators.length; ++i) {
            stakeIn(poolId, curators[i], L);
        }
        roundId = openIn(poolId, ITEM + 1);
        draftNow(roundId);
        for (uint256 i; i < curators.length; ++i) {
            if (engine.seat(roundId, curators[i]).seats > 0) commitAs(roundId, curators[i], MID);
        }
        toReveal(roundId);
        for (uint256 i; i < curators.length; ++i) {
            if (engine.seat(roundId, curators[i]).seats > 0) revealAs(roundId, curators[i], MID);
        }
        toProofCutoff(roundId);
        engine.complete(roundId);
    }
}
