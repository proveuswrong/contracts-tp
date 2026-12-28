// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AppealTestBase} from "./AppealTestBase.sol";
import {IPoolBudgetCredit} from "../../src/core/interfaces/IPoolBudgetCredit.sol";
import {AppealMath} from "../../src/core/appeals/AppealMath.sol";
import {
    AdoptedScore,
    EntitlementKind,
    ExitEffect,
    IAppealChainsErrors,
    IAppealChainsEvents,
    LevelRecord,
    LevelStatus
} from "../../src/core/appeals/IAppealChains.sol";
import {PROPOSAL_GRID, REPORT_GRID, RelevanceParams, WAD} from "../../src/core/PoolTypes.sol";

/// @notice What carries over between the levels of one chain, and what never does.
contract AppealLevelsTest is AppealTestBase {
    uint256 internal constant ORDINARY_SCORE = 500;
    uint256 internal constant APPEAL_SCORE = 700;
    uint256 internal constant APPEALED_LEVELS = 5;
    uint8 internal constant LOW = 20;
    uint8 internal constant HIGH = 60;
    uint8 internal constant UNPROPOSED = 90;

    address internal immutable backer = makeAddr("backer");

    function test_everyLevelReopensEqualWindowsAndRecordsOnlyItsOwnFeeShare() public {
        uint256[] memory levels = new uint256[](APPEALED_LEVELS + 1);
        levels[0] = _issueOrdinary(ORDINARY_SCORE);
        for (uint256 i; i < APPEALED_LEVELS; ++i) {
            _committedContest(levels[i], LOW, HIGH);
            levels[i + 1] = _issueAppeal(levels[i], APPEAL_SCORE, _feeShare(i));
        }
        for (uint256 i; i <= APPEALED_LEVELS; ++i) {
            LevelRecord memory level = appeals.level(levels[i]);
            assertEq(level.depth, i + 1);
            assertEq(level.admissionClosesAt - level.issuedAt, ADMIT);
            assertEq(level.fundingClosesAt - level.admissionClosesAt, FUND_PERIOD);
            assertEq(level.contestFeeShareWei, i < APPEALED_LEVELS ? _feeShare(i) : 0);
        }
        LevelRecord memory first = appeals.level(levels[0]);
        assertEq(appeals.chain(first.chainId).originRoundId, first.referencedRoundId);
    }

    function _feeShare(uint256 levelIndex) private pure returns (uint256) {
        return FULL_CONTEST_FEE - levelIndex;
    }

    function test_anAppealedRulingStaysEffectiveUntilItsReplacementIsIssued() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        bytes32 before = _scoreHash();
        _contest(levelId, LOW, HIGH);
        _toAdmissionClose(levelId);
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.ContestedAwaitingJury));
        assertEq(_scoreHash(), before);
        appeals.commitAppealJury(levelId);
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.JuryActive));
        assertEq(_scoreHash(), before);
        _issueAppeal(levelId, APPEAL_SCORE, FULL_CONTEST_FEE);
        assertEq(_adopted().numerator, APPEAL_SCORE * APPEAL_VALID_SEATS);
    }

    function _adopted() private view returns (AdoptedScore memory) {
        return appeals.adoptedScore(POOL, ITEM, REVISION);
    }

    function _scoreHash() private view returns (bytes32) {
        return keccak256(abi.encode(_adopted()));
    }

    function test_aProtectedChainAdoptsTheScoreItsJuryIssuesAfterTheExit() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        _committedContest(levelId, LOW, HIGH);
        side.exit(POOL, ITEM);
        assertEq(_adopted().numerator, ORDINARY_SCORE * ORDINARY_PLANNED_SEATS);
        _issueAppeal(levelId, APPEAL_SCORE, FULL_CONTEST_FEE);
        assertEq(_adopted().numerator, APPEAL_SCORE * APPEAL_VALID_SEATS);
    }

    function test_aWaitingJuryNeverReopensAdmissionOrFunding() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        _committedContest(levelId, LOW, HIGH);
        _toFundingClose(levelId);
        bytes memory closed = abi.encodeWithSelector(IAppealChainsErrors.FundingClosed.selector, levelId);
        uint8[2] memory proposals = [LOW, UNPROPOSED];
        for (uint256 i; i < proposals.length; ++i) {
            vm.expectRevert(closed);
            appeals.fund{value: 1}(levelId, proposals[i]);
        }
    }

    function test_onlyTheAcceptedPartOfAnOverpaymentIsCredited() public {
        uint256 excess = 50;
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        uint256 contributionId = _fund(backer, levelId, LOW, DEFAULT_TARGET + excess);
        assertEq(backer.balance, excess);
        assertEq(appeals.contribution(contributionId).amountWei, DEFAULT_TARGET);
        _toAdmissionClose(levelId);
        assertEq(_collectAs(backer, contributionId), DEFAULT_TARGET);
        assertEq(address(appeals).balance, 0);
    }

    function test_repeatContributionsKeepSeparateIntervalsAndTheSharedDeadlines() public {
        uint256 firstAmount = 50;
        uint256 secondAmount = 70;
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        LevelRecord memory opened = appeals.level(levelId);
        uint256 first = _fund(backer, levelId, LOW, firstAmount);
        vm.warp(block.timestamp + 1 hours);
        uint256 second = _fund(backer, levelId, LOW, secondAmount);
        assertNotEq(first, second);
        assertEq(appeals.contribution(first).amountWei, firstAmount);
        assertEq(appeals.contribution(second).amountWei, secondAmount);
        assertEq(appeals.contribution(second).intervalStart, firstAmount);
        assertEq(appeals.position(appeals.positionOf(levelId, LOW)).proposalHundredths, LOW);
        assertEq(appeals.level(levelId).admissionClosesAt, opened.admissionClosesAt);
        assertEq(appeals.level(levelId).fundingClosesAt, opened.fundingClosesAt);
    }

    function test_aReceiverMayTriggerEveryPaymentUntilTheBackerReplacesIt() public {
        uint256 amount = 40;
        uint256 twoRefunds = 2 * amount;
        address receiver = makeAddr("receiver");
        vm.prank(backer);
        appeals.setReceivingAddress(receiver);
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        uint256 first = _fund(backer, levelId, LOW, amount);
        uint256 second = _fund(backer, levelId, LOW, amount);
        uint256 third = _fund(backer, levelId, HIGH, amount);
        _toFundingClose(levelId);
        vm.startPrank(receiver);
        appeals.collect(first);
        appeals.collect(second);
        appeals.setReceivingAddress(address(this));
        vm.stopPrank();
        assertEq(receiver.balance, twoRefunds);
        assertEq(appeals.receivingAddress(backer), receiver);
        address replacement = makeAddr("replacement");
        vm.prank(backer);
        appeals.setReceivingAddress(replacement);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.NothingToCollect.selector, first));
        appeals.collect(first);
        assertEq(replacement.balance, 0);
        (EntitlementKind kind, uint256 owed) = _owed(third);
        assertEq(uint8(kind), uint8(EntitlementKind.Refund));
        assertEq(owed, amount);
        assertEq(_collectAs(address(this), third), amount);
        assertEq(replacement.balance, amount);
        assertEq(receiver.balance, twoRefunds);
    }

    function test_holdsAndExitsApplyToOneItemOfOnePool() public {
        uint256 otherPool = POOL + 1;
        _setPool(otherPool, FEE_PER_SEAT, KAPPA_TWO);
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        (bool held,) = appeals.ordinaryRoundHold(otherPool, ITEM);
        assertFalse(held);
        uint256 otherLevel = _issueOrdinaryOn(otherPool, ITEM, REVISION, ORDINARY_SCORE);
        uint256 otherChain = appeals.level(otherLevel).chainId;
        vm.expectEmit(address(appeals));
        emit IAppealChainsEvents.TerminalExitApplied(otherPool, ITEM, otherChain, ExitEffect.CancelledInitialProcess);
        side.exit(otherPool, ITEM);
        assertEq(uint8(_status(otherLevel)), uint8(LevelStatus.CancelledByExit));
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.Admitting));
    }

    /// `C = kappa J_max` with `kappa = 1/2` makes two full positions cover the maximum fee exactly, leaving no pot.
    function test_termsThatWouldLeaveNoPotAreUnrepresentable() public pure {
        uint256 seats = 10;
        RelevanceParams memory params;
        params.ethFeePerSeatWei = FEE_PER_SEAT;
        params.appealContributionMultiplierWad = uint128(WAD / 2);
        (uint256 fee, uint256 target) = AppealMath.positionTerms(params, seats);
        assertEq(fee, seats * FEE_PER_SEAT);
        assertEq(target, 0);
        ++params.appealContributionMultiplierWad;
        (fee, target) = AppealMath.positionTerms(params, seats);
        assertEq(target, fee / 2 + 1);
    }

    function test_aLaterLevelThatFailsToFundPaysTheEarlierPotAndEndsOnlyItsOwnHold() public {
        address receiver = makeAddr("receiver");
        uint256 partialFunding = DEFAULT_TARGET / 2;
        uint256 otherItem = ITEM + 1;
        uint256 pot = 2 * DEFAULT_TARGET - FULL_CONTEST_FEE;
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        (uint256 low, uint256 high) = _committedContest(levelId, LOW, HIGH);
        uint256 later = _issueAppeal(levelId, uint256(HIGH) * REPORT_GRID / PROPOSAL_GRID, FULL_CONTEST_FEE);
        uint256 unfunded = _fund(backer, later, UNPROPOSED, partialFunding);
        _toAdmissionClose(later);
        vm.warp(block.timestamp + 1 hours);
        _issueOrdinaryOn(POOL, otherItem, REVISION, ORDINARY_SCORE);
        uint256 feesBefore = side.contestFeeReceived();
        _toFundingClose(later);
        assertEq(uint8(_status(later)), uint8(LevelStatus.FinalUnfunded));
        (bool held,) = appeals.ordinaryRoundHold(POOL, ITEM);
        assertFalse(held);
        (held,) = appeals.ordinaryRoundHold(POOL, otherItem);
        assertTrue(held);
        assertEq(_collectAs(backer, unfunded), partialFunding);
        vm.prank(appeals.contribution(high).backer);
        appeals.setReceivingAddress(receiver);
        (EntitlementKind kind,) = _owed(high);
        assertEq(uint8(kind), uint8(EntitlementKind.Payout));
        assertEq(_collectAs(address(this), high), pot);
        assertEq(receiver.balance, pot);
        (, uint256 owedToTheLoser) = _owed(low);
        assertEq(owedToTheLoser, 0);
        assertEq(side.contestFeeReceived(), feesBefore);
        assertEq(address(appeals).balance, 0);
    }

    function test_anOpenLevelIgnoresLaterPoolRulesProposersTimesAndDonations() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        LevelRecord memory opened = appeals.level(levelId);
        RelevanceParams memory later = side.relevanceParams(POOL);
        later.ethFeePerSeatWei *= 2;
        later.appealContributionMultiplierWad *= 2;
        later.appealAdmissionSeconds /= 2;
        later.appealFundingSeconds /= 2;
        side.setParams(POOL, later);
        side.credit{value: DEFAULT_TARGET}(POOL, IPoolBudgetCredit.Inflow.TopUp);
        _fund(backer, levelId, HIGH, DEFAULT_TARGET + 1);
        vm.warp(opened.admissionClosesAt - 1);
        _fund(makeAddr("late proposer"), levelId, LOW, 1);
        vm.warp(opened.fundingClosesAt - 1);
        _fund(makeAddr("last backer"), levelId, LOW, DEFAULT_TARGET - 1);
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.ContestedAwaitingJury));
        LevelRecord memory funded = appeals.level(levelId);
        assertEq(funded.positionTargetWei, DEFAULT_TARGET);
        assertEq(funded.feeCeilingWei, opened.feeCeilingWei);
        assertEq(funded.plannedSeats, opened.plannedSeats);
        assertEq(funded.admissionClosesAt, opened.admissionClosesAt);
        assertEq(funded.fundingClosesAt, opened.fundingClosesAt);
    }

    function test_onlyAnAdmittedPositionFundsAtTheAdmissionCutoff() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        _fund(backer, levelId, LOW, 1);
        _toAdmissionClose(levelId);
        _fund(backer, levelId, LOW, DEFAULT_TARGET - 1);
        assertEq(appeals.position(appeals.positionOf(levelId, LOW)).fundedWei, DEFAULT_TARGET);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.AdmissionClosed.selector, levelId));
        appeals.fund{value: 1}(levelId, HIGH);
    }

    function test_aPositionRecordsItsScoreAndRulingBeforeAnyEther() public {
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        (uint256 positionId, uint256 contributionId, uint256 accepted) = appeals.fund(levelId, LOW);
        assertEq(contributionId + accepted, 0);
        assertEq(appeals.position(positionId).proposalHundredths, LOW);
        assertEq(appeals.position(positionId).fundedWei, 0);
        assertEq(appeals.level(appeals.position(positionId).levelId).referencedRoundId, roundCount);
        (uint256 funded,,) = appeals.fund{value: 1}(levelId, LOW);
        assertEq(funded, positionId);
    }

    function test_theIssuedScoreContestsOnlyWithItsOwnFunding() public {
        uint8 issuedOnTheGrid = uint8(ORDINARY_SCORE * PROPOSAL_GRID / REPORT_GRID);
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        assertEq(appeals.positionOf(levelId, issuedOnTheGrid), 0);
        _fund(backer, levelId, LOW, DEFAULT_TARGET);
        uint256 withoutTheIssuedScore = vm.snapshotState();
        _toAdmissionClose(levelId);
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.FinalForfeiture));
        vm.revertToState(withoutTheIssuedScore);
        _fund(backer, levelId, issuedOnTheGrid, DEFAULT_TARGET);
        _toAdmissionClose(levelId);
        assertEq(uint8(_status(levelId)), uint8(LevelStatus.ContestedAwaitingJury));
    }

    function test_collectionOrderNeverChangesAPayout() public {
        uint256 parts = 4;
        uint256 levelId = _issueOrdinary(ORDINARY_SCORE);
        uint256[] memory ids = new uint256[](2 * parts);
        for (uint256 i; i < parts; ++i) {
            ids[2 * i] = _fund(makeAddr(vm.toString(i)), levelId, LOW, DEFAULT_TARGET / parts);
            ids[2 * i + 1] = _fund(makeAddr(vm.toString(i)), levelId, HIGH, DEFAULT_TARGET / parts);
        }
        _toAdmissionClose(levelId);
        appeals.commitAppealJury(levelId);
        _toAdmissionClose(_issueAppeal(levelId, APPEAL_SCORE, FULL_CONTEST_FEE));
        uint256[] memory payouts = new uint256[](ids.length);
        uint256 total;
        uint256 uncollected = vm.snapshotState();
        for (uint256 i; i < ids.length; ++i) {
            payouts[i] = _collectAs(address(this), ids[i]);
            total += payouts[i];
        }
        assertEq(total + side.roundingRemainderCredited(), 2 * DEFAULT_TARGET - FULL_CONTEST_FEE);
        vm.revertToState(uncollected);
        for (uint256 i = ids.length; i > 0; --i) {
            assertEq(_collectAs(address(this), ids[i - 1]), payouts[i - 1]);
        }
    }
}
