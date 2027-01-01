// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {StatefulProtocol} from "./StatefulProtocol.sol";
import {RelevanceFixture} from "../integration/RelevanceFixture.sol";
import {REPORT_GRID} from "../../src/core/PoolTypes.sol";
import {AdjudicationOutcome} from "../../src/core/challenge/IChallengeSubject.sol";
import {ChallengeQuote} from "../../src/core/challenge/ChallengeManagerApi.sol";
import {TokenTotals, CuratorStake} from "../../src/core/relevance/ICuratorStakeLedger.sol";
import {EthTotals, PoolRewardBudget} from "../../src/core/relevance/IPoolBudgetLedger.sol";
import {ScheduleState} from "../../src/core/relevance/IOrdinaryRoundScheduler.sol";
import {RoundView, SeatView, RoundStatus} from "../../src/core/relevance/RelevanceTypes.sol";
import {LevelRecord, ScoreOrigin} from "../../src/core/appeals/IAppealChains.sol";

contract RelevanceInvariant is RelevanceFixture, StatefulProtocol {
    enum Stage {
        Draw,
        Commit,
        Reveal,
        Complete,
        Assign,
        Fund,
        OpenJury,
        Finalize,
        Reward,
        Collect,
        Resume
    }

    uint256 private constant STAKE_MULTIPLE = 12;
    uint256 private item;
    uint256 private ordinary;
    uint256 private attempt;
    uint256 private level;
    uint256 private low;
    uint256 private high;
    uint256 private eligible;
    uint256 private challengeId;
    uint256 private paidCourtFees;
    uint16 private report;
    uint32 private assessed;
    bytes32 private target;
    bool private leak;
    Stage private stage;

    function setUp() public override {
        super.setUp();
        targetSteps();
        stake(curator, STAKE_MULTIPLE * ordinaryLock);
        (item, ordinary) = schedule();
        beginCycle();
    }

    function beginCycle() private {
        attempt = ordinary;
        assessed = current(item).currentRevision;
        target = claims.revision(item, assessed).targetId;
        stage = Stage.Draw;
        topUp(ordinaryReserve);
    }

    function act(uint8 operation, uint16 magnitude) external override {
        bool alternative = operation % BINARY_CHOICES != 0;
        if (stage == Stage.Draw) {
            draw(attempt);
            stage = Stage.Commit;
        } else if (stage == Stage.Commit) {
            report = magnitude % (uint16(REPORT_GRID) + 1);
            commitReport(attempt, curator, report);
            leak = alternative;
            if (leak) {
                reportLeak(attempt, curator, report, backer);
            }
            stage = Stage.Reveal;
        } else if (stage == Stage.Reveal) {
            if (alternative) amend(item, vm.toString(magnitude));
            vm.warp(engine.round(attempt).timetable.commitDeadline);
            vm.prank(curator);
            vm.expectRevert();
            engine.reveal(attempt, report, bytes32(0));
            vm.prank(curator);
            engine.reveal(attempt, report, SALT);
            stage = Stage.Complete;
        } else if (stage == Stage.Complete) {
            if (attempt != ordinary && alternative) {
                challengeId = file(item, challenger);
                paidCourtFees += challenges.challenge(challengeId).quote.arbitrationFeeWei;
            }
            uint256 cutoff = engine.round(attempt).timetable.proofCutoff;
            vm.warp(cutoff - 1);
            vm.expectRevert();
            engine.complete(attempt);
            vm.warp(cutoff);
            engine.complete(attempt);
            stage = Stage.Assign;
        } else if (stage == Stage.Assign) {
            assignFees();
        } else if (stage == Stage.Fund) {
            level = appeals.levelReferencing(ordinary);
            uint256 deposited = stakes.stakeOf(pool, curator).deposited;
            (low, high) = contest(level);
            assertEq(stakes.stakeOf(pool, curator).deposited, deposited);
            stage = Stage.OpenJury;
        } else if (stage == Stage.OpenJury) {
            if (alternative) amend(item, vm.toString(magnitude));
            attempt = startJury(level);
            stage = Stage.Draw;
        } else if (stage == Stage.Finalize) {
            finalizeChain();
        } else if (stage == Stage.Reward) {
            assertTrue(engine.settleCommittee(ordinary, 1));
            assertTrue(engine.settleCommittee(attempt, 1));
            stage = Stage.Collect;
        } else if (stage == Stage.Collect) {
            collectEntitlements();
            stage = Stage.Resume;
        } else {
            restart();
        }
        if (stage != Stage.Resume) {
            scheduler.wake(pool, item);
            assertEq(scheduler.processDue(pool, 1), 0, "Second ordinary round admitted");
        }
    }

    function assignFees() private {
        RoundView memory draft = engine.round(attempt);
        uint256 reporterBefore = stakes.rewardBalance(pool, backer);
        address recipient = leak ? backer : curator;
        uint256 feeBefore = budget.entitlement(recipient);
        engine.settleSeats(attempt, engine.draftedCurators(attempt));
        SeatView memory seat = engine.seat(attempt, curator);
        assertEq(seat.leakReporter, leak ? backer : address(0));
        assertEq(budget.entitlement(recipient) - feeBefore, draft.drawnSeats * draft.feePerSeatWei);
        uint256 requested = uint256(draft.drawnSeats) * draft.seatSize * config.relevance.leakSlashMultiplier;
        assertEq(stakes.rewardBalance(pool, backer) - reporterBefore, leak ? requested : 0);
        RoundView memory result = engine.round(attempt);
        assertEq(result.aggregate.validSeats, draft.drawnSeats);
        assertEq(result.aggregate.weightedReportSum, uint256(draft.drawnSeats) * report);
        stage = attempt == ordinary ? Stage.Fund : Stage.Finalize;
    }

    function finalizeChain() private {
        uint256 latest = appeals.levelReferencing(attempt);
        uint256 cutoff = appeals.level(latest).admissionClosesAt;
        vm.warp(cutoff);
        appeals.settleLevel(level);
        if (challengeId != 0) {
            rule(challengeId, AdjudicationOutcome.ChallengeFailed);
            delete challengeId;
        }
        assertFalse(engine.settleCommittee(ordinary, 1));
        assertFalse(engine.settleCommittee(attempt, 1));
        eligible = cutoff + config.relevance.cadenceSeconds;
        stage = Stage.Reward;
    }

    function collectEntitlements() private {
        uint256[] memory ids = new uint256[](2);
        ids[0] = high;
        ids[1] = low;
        address[] memory owners = new address[](2);
        owners[0] = curator;
        owners[1] = backer;
        uint256 stakeBalance = token.balanceOf(vault);
        appeals.collectMany(ids);
        budget.collect(owners);
        assertEq(token.balanceOf(vault), stakeBalance);
        uint256 rewards = stakes.rewardBalance(pool, backer);
        if (rewards != 0) {
            uint256 balance = token.balanceOf(backer);
            vm.prank(backer);
            stakes.claimRewards(pool);
            assertEq(token.balanceOf(backer) - balance, rewards);
        }
        assertEq(address(appeals).balance, 0);
        assertEq(budget.totals().entitlements, 0);
        delete level;
    }

    function restart() private {
        vm.warp(eligible - 1);
        scheduler.wake(pool, item);
        assertEq(scheduler.processDue(pool, 1), 0, "Hold ended less than one cadence ago");
        vm.warp(eligible);
        uint256 deposited = stakes.stakeOf(pool, curator).deposited;
        uint256 refill = STAKE_MULTIPLE * ordinaryLock - deposited;
        if (refill != 0) stake(curator, refill);
        PoolRewardBudget memory funds = budget.budget(pool);
        if (funds.unencumberedWei < ordinaryReserve) topUp(ordinaryReserve - funds.unencumberedWei);
        scheduler.wake(pool, item);
        scheduler.processDue(pool, 1);
        ordinary = scheduler.activeOrdinaryRound(pool, item);
        assertNotEq(ordinary, 0);
        beginCycle();
    }

    function invariant_singleReservationAndRevisionSurviveEveryPhase() public view {
        checkHandler();
        RoundView memory origin = engine.round(ordinary);
        RoundView memory r = engine.round(attempt);
        assertEq(origin.target.targetId, target);
        assertEq(r.target.targetId, target);
        assertEq(r.target.revision, assessed);
        uint32 revision = current(item).currentRevision;
        if (revision != assessed) {
            assertEq(uint256(appeals.adoptedScore(pool, item, revision).origin), uint256(ScoreOrigin.None));
        }
        bool running = origin.status != RoundStatus.Finalized;
        assertEq(scheduler.activeOrdinaryRound(pool, item), running ? ordinary : 0);
        (ScheduleState expected, uint64 due) = scheduler.nextRelevanceRoundAt(pool, item);
        (ScheduleState actual, uint64 scheduled) = claims.nextRelevanceRoundAt(item);
        assertEq(uint256(actual), uint256(expected));
        assertEq(scheduled, due);
        (, uint256 reservation) = budget.reservation(origin.juryId);
        assertEq(reservation, running ? ordinaryReserve : 0);
        SeatView memory seat = engine.seat(attempt, curator);
        if (seat.revealed) {
            assertEq(seat.commitment, engine.commitmentHash(attempt, curator, seat.reportThousandths, SALT));
        }
        if (level != 0) {
            LevelRecord memory terms = appeals.level(level);
            assertEq(appeals.chain(terms.chainId).target.targetId, target);
        }
    }

    function invariant_etherAndUtilityCustodyAlwaysMatchSeparateObligations() public view {
        checkHandler();
        EthTotals memory eth = budget.totals();
        PoolRewardBudget memory funds = budget.budget(pool);
        uint256 owed = budget.entitlement(curator) + budget.entitlement(backer);
        assertEq(eth.entitlements, owed);
        assertEq(eth.unencumbered, funds.unencumberedWei);
        assertEq(eth.reserved, funds.reservedWei);
        RoundView memory r = engine.round(attempt);
        uint256 unassigned = stage == Stage.Assign ? r.aggregate.validSeats * r.feePerSeatWei : 0;
        assertEq(eth.earnedUnassigned, unassigned);
        assertEq(budget.earnedUnassigned(attempt), unassigned);
        assertEq(address(budget).balance, funds.unencumberedWei + funds.reservedWei + eth.earnedUnassigned + owed);
        assertEq(eth.received, address(budget).balance + eth.paid + eth.tax);
        assertEq(address(claims).balance, current(item).authorBondWei);
        uint256 escrow;
        if (challengeId != 0) {
            ChallengeQuote memory q = challenges.challenge(challengeId).quote;
            escrow = q.counterStakeWei;
        }
        assertEq(address(challenges).balance, escrow + challenges.creditOf(author));
        assertEq(address(court).balance, paidCourtFees);
        assertEq(address(stakes).balance, 0);
        assertEq(address(engine).balance, 0);
        assertEq(address(appeals).balance, outstandingAppealCapital());
        reconcileTokens();
    }

    function reconcileTokens() private view {
        TokenTotals memory t = stakes.totals();
        CuratorStake memory position = stakes.stakeOf(pool, curator);
        uint256 locks = stakes.roundLock(ordinary, curator);
        uint256 penalties = stakes.committeeEscrow(ordinary);
        if (attempt != ordinary) {
            locks += stakes.roundLock(attempt, curator);
            penalties += stakes.committeeEscrow(attempt);
        }
        assertEq(t.committeeEscrows, penalties);
        assertEq(t.locked, locks);
        assertEq(position.locked, locks);
        assertEq(position.deposited, stakes.available(pool, curator) + locks);
        assertEq(t.deposited, position.deposited);
        assertEq(t.poolBalances, stakes.poolTokenBalance(pool));
        assertEq(t.unclaimedRewards, stakes.rewardBalance(pool, curator) + stakes.rewardBalance(pool, backer));
        uint256 held = token.balanceOf(vault);
        assertEq(t.leakEscrows, stakes.leakEscrow(attempt, curator));
        assertEq(held, position.deposited + t.poolBalances + t.unclaimedRewards + t.committeeEscrows + t.leakEscrows);
        assertEq(t.received, held + t.paidOut);
        uint256 created = token.totalSupply() - token.balanceOf(token.poolKeeper());
        assertEq(created, held + token.balanceOf(curator) + token.balanceOf(backer));
    }

    function outstandingAppealCapital() private view returns (uint256) {
        if (level == 0) return 0;
        LevelRecord memory terms = appeals.level(level);
        if (terms.settled) {
            (, uint256 first,) = appeals.entitlement(low);
            (, uint256 second,) = appeals.entitlement(high);
            return first + second;
        }
        return appeals.contribution(low).amountWei + appeals.contribution(high).amountWei - terms.contestFeeShareWei;
    }
}
