// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AppealTestBase} from "./AppealTestBase.sol";
import {
    IAppealChainsErrors,
    IAppealChainsEvents,
    IssuedRuling,
    LevelStatus,
    ExitEffect,
    ScoreOrigin,
    AdoptedScore
} from "../../src/core/appeals/IAppealChains.sol";
import {REPORT_GRID} from "../../src/core/PoolTypes.sol";

/// @notice Terminal exits, adopted scores per pinned revision, the ordinary-round hold and committee references.
contract AppealExitAndScoresTest is AppealTestBase {
    uint256 internal constant ORDINARY_SCORE = 523;
    uint256 internal constant APPEAL_SCORE = 700;
    uint256 internal constant PARTIAL = 90;
    uint32 internal constant NEWER_REVISION = 2;

    function _expectExit(uint256 chainId, ExitEffect effect) internal {
        vm.expectEmit(address(appeals));
        emit IAppealChainsEvents.TerminalExitApplied(POOL, ITEM, chainId, effect);
        side.exit(POOL, ITEM);
    }

    /// An exit while the initial process is open and was never contested cancels it at once: the
    /// referenced ruling is terminal, nothing wins by forfeiture and every contribution, including a
    /// lone fully funded position, is refundable in full.
    function test_exitCancelsUncontestedInitialProcess() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        uint256 full = _fund(makeAddr("full"), levelId, 40, DEFAULT_TARGET);
        uint256 partialId = _fund(makeAddr("partial"), levelId, 70, PARTIAL);
        _expectExit(1, ExitEffect.CancelledInitialProcess);
        (LevelStatus status, uint64 effectiveAt) = appeals.levelStatus(levelId);
        assertEq(uint8(status), uint8(LevelStatus.CancelledByExit));
        assertEq(effectiveAt, block.timestamp);
        AdoptedScore memory score = appeals.adoptedScore(POOL, ITEM, REVISION);
        assertEq(uint8(score.origin), uint8(ScoreOrigin.JuryRuling));
        assertEq(score.numerator, ORDINARY_SCORE * ORDINARY_PLANNED_SEATS);
        uint256 ruling = appeals.level(levelId).referencedRoundId;
        (bool chainFinal, uint256 referenceRoundId) = appeals.committeeReference(ruling);
        assertTrue(chainFinal);
        assertEq(referenceRoundId, ruling);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.FundingClosed.selector, levelId));
        appeals.fund{value: 1}(levelId, 70);
        assertEq(_collectAs(address(this), full), DEFAULT_TARGET);
        assertEq(_collectAs(address(this), partialId), PARTIAL);
    }

    /// Once two distinct positions were fully funded anywhere in the chain, an exit leaves it running,
    /// even during a later level's admission.
    function test_exitAfterAFundedContestLeavesTheChainRunning() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        _committedContest(levelId, 20, 60);
        uint256 second = _issueAppeal(levelId, APPEAL_SCORE, FULL_CONTEST_FEE);
        _expectExit(1, ExitEffect.ProtectedByContest);
        assertEq(uint8(_status(second)), uint8(LevelStatus.Admitting));
        _fund(makeAddr("fresh"), second, 30, PARTIAL);
    }

    /// Logical finality reached at the exit's timestamp takes precedence: a forfeiture known at
    /// admission closure is not reopened or refunded again.
    function test_exitAtTheFinalityInstantFindsTheChainFinal() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        _fund(makeAddr("lone"), levelId, 40, DEFAULT_TARGET);
        _toAdmissionClose(levelId);
        _expectExit(1, ExitEffect.AlreadyFinal);
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.FinalForfeiture));
        assertEq(uint8(appeals.adoptedScore(POOL, ITEM, REVISION).origin), uint8(ScoreOrigin.Forfeiture));
    }

    /// An ordinary attempt drawn before the exit may still issue; its ruling opens its normal first
    /// appeal process, and the earlier exit is not replayed against it.
    function test_survivingOrdinaryAttemptOpensItsChainAfterTheExit() public {
        _expectExit(0, ExitEffect.NoChain);
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        vm.recordLogs();
        side.exit(POOL, ITEM);
        assertEq(vm.getRecordedLogs().length, 0);
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.Admitting));
        _fund(makeAddr("backer"), levelId, 30, PARTIAL);
    }

    /// An absent score is never a zero, and each pinned revision keeps its own adopted score.
    function test_adoptedScoreIsPerRevision() public {
        assertEq(uint8(appeals.adoptedScore(POOL, ITEM, REVISION).origin), uint8(ScoreOrigin.None));
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        AdoptedScore memory first = appeals.adoptedScore(POOL, ITEM, REVISION);
        assertEq(uint8(first.origin), uint8(ScoreOrigin.JuryRuling));
        assertEq(first.numerator, ORDINARY_SCORE * ORDINARY_PLANNED_SEATS);
        assertEq(first.denominator, REPORT_GRID * ORDINARY_PLANNED_SEATS);
        assertEq(first.sourceId, appeals.level(levelId).referencedRoundId);
        assertEq(uint8(appeals.adoptedScore(POOL, ITEM, NEWER_REVISION).origin), uint8(ScoreOrigin.None));
        _toAdmissionClose(levelId);
        _issueOrdinaryOn(POOL, ITEM, NEWER_REVISION, APPEAL_SCORE);
        assertEq(appeals.adoptedScore(POOL, ITEM, NEWER_REVISION).numerator, APPEAL_SCORE * ORDINARY_PLANNED_SEATS);
        assertEq(appeals.adoptedScore(POOL, ITEM, REVISION).numerator, first.numerator);
    }

    /// The ordinary hold lasts until the chain is final; ordinary rounds resume one cadence after the
    /// time-derived clearing instant, here the admission closure of an unappealed ruling. While held,
    /// the latest admission closure plus one cadence is already reported as a lower bound.
    function test_holdClearsAtTheClearingInstantAndReportsResumptionOneCadenceLater() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        (bool held, uint64 eligibleAt) = appeals.ordinaryRoundHold(POOL, ITEM);
        assertTrue(held);
        assertEq(eligibleAt, appeals.level(levelId).admissionClosesAt + CADENCE);
        IssuedRuling memory next = _ruling(POOL, ITEM, REVISION, 0, ORDINARY_SCORE, ORDINARY_PLANNED_SEATS);
        vm.warp(appeals.level(levelId).admissionClosesAt - 1);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.OrdinaryRulingDuringHold.selector, POOL, ITEM));
        side.issue(next, 0);
        _toAdmissionClose(levelId);
        (held, eligibleAt) = appeals.ordinaryRoundHold(POOL, ITEM);
        assertFalse(held);
        assertEq(eligibleAt, appeals.level(levelId).admissionClosesAt + CADENCE);
        side.issue(next, 0);
        assertEq(appeals.latestChainOf(POOL, ITEM), 2);
    }

    function test_committeesReferenceTheTerminalAdjudicatedRuling() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        uint256 ordinaryRound = appeals.level(levelId).referencedRoundId;
        (bool chainFinal, uint256 referenceRound) = appeals.committeeReference(ordinaryRound);
        assertFalse(chainFinal);
        assertEq(referenceRound, ordinaryRound);
        _committedContest(levelId, 20, 60);
        uint256 second = _issueAppeal(levelId, APPEAL_SCORE, FULL_CONTEST_FEE);
        uint256 appealRound = appeals.level(second).referencedRoundId;
        _toAdmissionClose(second);
        (chainFinal, referenceRound) = appeals.committeeReference(ordinaryRound);
        assertTrue(chainFinal);
        assertEq(referenceRound, appealRound);
        (, referenceRound) = appeals.committeeReference(appealRound);
        assertEq(referenceRound, appealRound);
    }
}
