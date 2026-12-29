// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceFixture} from "./RelevanceFixture.sol";
import {PricedRandomness} from "../randomness/PricedRandomness.sol";
import {Assignment, IReleaseDirectory} from "../../src/release/IReleaseDirectory.sol";
import {PROPOSAL_GRID, REPORT_GRID} from "../../src/core/PoolTypes.sol";
import {IPoolParams} from "../../src/core/interfaces/IPoolParams.sol";
import {IProtocolControls} from "../../src/core/interfaces/IProtocolControls.sol";
import {IRandomnessSource} from "../../src/core/interfaces/IRandomnessSource.sol";
import {EntitlementKind, IAppealChainsErrors, LevelRecord, LevelStatus} from "../../src/core/appeals/IAppealChains.sol";
import {PoolBudgetLedger} from "../../src/core/relevance/PoolBudgetLedger.sol";
import {RelevanceEngine} from "../../src/core/relevance/RelevanceEngine.sol";
import {RelevanceRules} from "../../src/core/relevance/RelevanceRules.sol";
import {RoundStatus} from "../../src/core/relevance/RelevanceTypes.sol";

contract RandomnessJourneysTest is RelevanceFixture {
    uint256 private constant ODD_PRICE = 0.0003 ether + 1;
    PricedRandomness private source;

    function setUp() public override {
        super.setUp();
        vm.etch(modules.randomness, address(new PricedRandomness()).code);
        source = PricedRandomness(modules.randomness);
        source.setPrice(ODD_PRICE);
        topUp(ODD_PRICE);
    }

    function _deliverAndDraw(uint256 roundId) private {
        source.deliver(source.requestCount());
        engine.draft(roundId);
        assertEq(uint256(engine.round(roundId).status), uint256(RoundStatus.CommitOpen));
    }

    function _ordinaryRuling() private returns (uint256 level) {
        stakeSeveralRounds();
        (, uint256 roundId) = schedule();
        _deliverAndDraw(roundId);
        vote(roundId, INITIAL_REPORT);
        complete(roundId);
        level = appeals.levelReferencing(roundId);
    }

    function _missDraw(uint256 roundId) private {
        vm.warp(engine.round(roundId).timetable.randomnessDeadline);
        engine.draft(roundId);
    }

    function _assertRefund(uint256 contribution, uint256 amount) private view {
        (EntitlementKind kind, uint256 owed,) = appeals.entitlement(contribution);
        assertEq(uint256(kind), uint256(EntitlementKind.Refund));
        assertEq(owed, amount);
    }

    function test_thePoolPaysForAnOrdinaryDrawOnTopOfTheSeats() public {
        stakeSeveralRounds();
        (, uint256 roundId) = schedule();
        assertEq(address(source).balance, ODD_PRICE);
        assertEq(budget.budget(pool).unencumberedWei, 0);
        assertEq(budget.budget(pool).reservedWei, ordinaryReserve);
        vm.expectRevert(RelevanceEngine.RandomnessUnavailable.selector);
        engine.draft(roundId);
        _deliverAndDraw(roundId);
        vote(roundId, INITIAL_REPORT);
        complete(roundId);
        assertEq(budget.entitlement(curator), ordinaryReserve);
        assertEq(address(budget).balance, ordinaryReserve);
        assertEq(budget.totals().randomness, ODD_PRICE);
    }

    function test_noRoundStartsWithoutThePriceOrAboveTheCeiling() public {
        stakeSeveralRounds();
        uint256 item = post(pool);
        topUp(ordinaryReserve - 1);
        assertEq(scheduler.processDue(pool, 1), 0);
        assertEq(scheduler.activeOrdinaryRound(pool, item), 0);

        uint256 ceiling = config.relevance.maxRandomnessFeeWei;
        topUp(ordinaryReserve + ceiling - budget.budget(pool).unencumberedWei - 1);
        assertTrue(budget.budget(pool).pausedForInsufficientFunds);
        topUp(1);
        assertFalse(budget.budget(pool).pausedForInsufficientFunds);
        source.setPrice(ceiling + 1);
        vm.expectRevert(abi.encodeWithSelector(RelevanceEngine.RandomnessTooExpensive.selector, ceiling + 1, ceiling));
        scheduler.processDue(pool, 1);
        source.setPrice(ceiling);
        assertEq(scheduler.processDue(pool, 1), 1);
        assertEq(address(source).balance, ceiling);
    }

    function test_anAppealPaysForItsOwnDrawBeforeTheWinnersShare() public {
        uint256 level = _ordinaryRuling();
        (uint256 low, uint256 high) = contest(level);
        uint256 poolMoney = address(budget).balance;
        uint256 roundId = startJury(level);
        assertEq(address(source).balance, 2 * ODD_PRICE);
        assertEq(address(budget).balance, poolMoney);
        _deliverAndDraw(roundId);
        vote(roundId, uint16(HIGH * REPORT_GRID / PROPOSAL_GRID));
        complete(roundId);
        vm.warp(appeals.level(appeals.levelReferencing(roundId)).admissionClosesAt);
        LevelRecord memory terms = appeals.level(level);
        appeals.settleLevel(level);
        (, uint256 lost,) = appeals.entitlement(low);
        (, uint256 won,) = appeals.entitlement(high);
        assertEq(lost, 0);
        assertEq(won, 2 * terms.positionTargetWei - terms.feeCeilingWei - ODD_PRICE);
        appeals.collect(high);
        assertEq(address(appeals).balance, 0);
    }

    function test_anUndrawnAppealRefundsBackersLessWhatItsDrawsCost() public {
        uint256 level = _ordinaryRuling();
        (uint256 low, uint256 high) = contest(level);
        uint256 budgetBefore = budget.budget(pool).unencumberedWei;
        uint256 attempt = startJury(level);
        uint256 jury = appeals.level(level).juryId;
        _missDraw(attempt);
        source.setPrice(ODD_PRICE + 1);
        while (engine.retryAvailableAt(jury) != 0) {
            vm.warp(engine.retryAvailableAt(jury));
            _missDraw(engine.retryJury(jury));
        }
        uint256 spent = RelevanceRules.MAX_FAILED_DRAWS * (ODD_PRICE + 1) - 1;
        LevelRecord memory terms = appeals.level(level);
        assertEq(terms.randomnessWei, spent);
        uint256 refund = (2 * terms.positionTargetWei - spent) / 2;
        _assertRefund(low, refund);
        _assertRefund(high, refund);
        appeals.collect(low);
        appeals.collect(high);
        assertEq(address(appeals).balance, 0);
        assertEq(budget.budget(pool).unencumberedWei, budgetBefore + 1);
    }

    function test_anAppealThatCannotAffordAnotherDrawEndsInsteadOfLockingItsMoney() public {
        uint256 level = _ordinaryRuling();
        (uint256 low,) = contest(level);
        uint256 roundId = startJury(level);
        LevelRecord memory terms = appeals.level(level);
        uint256 spare = 2 * terms.positionTargetWei - terms.feeCeilingWei - terms.randomnessWei;
        assertTrue(appeals.affordsRandomness(level, spare));
        assertFalse(appeals.affordsRandomness(level, spare + 1));
        assertFalse(appeals.affordsRandomness(level, type(uint256).max));
        vm.prank(modules.relevanceEngine);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.RandomnessUnaffordable.selector, level));
        appeals.buyRandomness(level, IRandomnessSource(source), spare + 1);

        source.setPrice(spare);
        vm.prank(modules.relevanceEngine);
        appeals.buyRandomness(level, IRandomnessSource(source), spare);
        _missDraw(roundId);
        uint256 jury = terms.juryId;
        vm.warp(engine.retryAvailableAt(jury));
        assertEq(engine.retryJury(jury), 0);
        (LevelStatus status,) = appeals.levelStatus(level);
        assertEq(uint256(status), uint256(LevelStatus.CancelledUndrawn));
        _assertRefund(low, terms.feeCeilingWei / 2);
        assertEq(engine.retryAvailableAt(jury), 0);
    }

    function test_unknownRoundsAndLevelsHaveNoRandomness() public {
        vm.expectRevert(RelevanceEngine.UnknownRound.selector);
        engine.randomnessOf(1);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.UnknownLevel.selector, 1));
        appeals.affordsRandomness(1, 0);
    }

    function test_anAppealBuysOnlyForAnActiveJuryAndThePoolOnlyWithinAReservation() public {
        stakeSeveralRounds();
        (, uint256 roundId) = schedule();
        uint256 jury = engine.round(roundId).juryId;
        (, uint256 held) = budget.reservation(jury);
        assertEq(held, ordinaryReserve);
        vm.prank(modules.relevanceEngine);
        vm.expectRevert(PoolBudgetLedger.ExceedsReservation.selector);
        budget.buyRandomness(jury, IRandomnessSource(source), held + 1);

        _deliverAndDraw(roundId);
        vote(roundId, INITIAL_REPORT);
        complete(roundId);
        uint256 level = appeals.levelReferencing(roundId);
        contest(level);
        vm.prank(modules.relevanceEngine);
        vm.expectRevert(abi.encodeWithSelector(IAppealChainsErrors.LevelNotAwaitingRuling.selector, level));
        appeals.buyRandomness(level, IRandomnessSource(source), 0);
    }

    function test_onlyTheEngineSpendsMoneyOnRandomness() public {
        vm.expectRevert(IAppealChainsErrors.OnlyRelevanceEngine.selector);
        appeals.buyRandomness(1, IRandomnessSource(source), 0);
        vm.expectRevert(PoolBudgetLedger.NotEngine.selector);
        budget.buyRandomness(1, IRandomnessSource(source), 0);
    }

    function test_aRoundKeepsItsSourceWhenAReleaseChangesIt() public {
        stakeSeveralRounds();
        (, uint256 roundId) = schedule();
        PricedRandomness next = new PricedRandomness();
        Assignment[] memory changes = new Assignment[](1);
        changes[0] = Assignment(
            modules.relevanceEngine,
            address(
                new RelevanceEngine(
                    IPoolParams(modules.poolRegistry),
                    next,
                    stakes,
                    budget,
                    modules.ordinaryRoundScheduler,
                    appeals,
                    IProtocolControls(modules.safeguards)
                )
            )
        );
        vm.startPrank(releaseOwner);
        IReleaseDirectory(modules.releaseDirectory).announce(changes);
        source.deliver(1);
        (bool available, bytes32 value) = engine.randomnessOf(roundId);
        assertTrue(available);
        vm.warp(block.timestamp + RELEASE_WAIT);
        IReleaseDirectory(modules.releaseDirectory).applyRelease(changes);
        vm.stopPrank();
        (bool stillAvailable, bytes32 same) = engine.randomnessOf(roundId);
        assertTrue(stillAvailable);
        assertEq(same, value);
    }
}
