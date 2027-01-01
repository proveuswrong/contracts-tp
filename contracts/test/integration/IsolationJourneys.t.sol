// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceFixture} from "./RelevanceFixture.sol";
import {Addresses} from "../../script/Wiring.sol";
import {newsPool, Profile} from "../../script/NewsPool.sol";
import {IPoolRegistry} from "../../src/truthpost/PoolRegistryApi.sol";
import {IClaimRegistry, Claim, OperationalState, RevisionInput} from "../../src/truthpost/ClaimRegistryApi.sol";
import {IPoolBudgetCredit} from "../../src/core/interfaces/IPoolBudgetCredit.sol";
import {ICuratorStakeLedger} from "../../src/core/relevance/ICuratorStakeLedger.sol";
import {IRelevanceEngine} from "../../src/core/relevance/IRelevanceEngine.sol";
import {RelevanceEngine} from "../../src/core/relevance/RelevanceEngine.sol";
import {CancelReason} from "../../src/core/relevance/RelevanceTypes.sol";
import {ScoreOrigin} from "../../src/core/appeals/IAppealChains.sol";

contract IsolationJourneysTest is RelevanceFixture {
    function test_copiedOpeningAndLateRevealFailQuorumWithoutContaminatingTheReplacement() public {
        uint256 seat = config.relevance.seatSize;
        stake(curator, seat);
        stake(backer, seat);
        stake(challenger, seat);
        (uint256 item, uint256 failed) = schedule();
        draw(failed);
        bytes32 copied = engine.commitmentHash(failed, curator, INITIAL_REPORT, SALT);
        vm.prank(backer);
        engine.commit(failed, copied);
        commitReport(failed, challenger, APPEAL_REPORT);
        vote(failed, INITIAL_REPORT);
        vm.prank(backer);
        vm.expectRevert(RelevanceEngine.OpeningMismatch.selector);
        engine.reveal(failed, INITIAL_REPORT, SALT);
        vm.warp(engine.round(failed).timetable.revealDeadline);
        vm.prank(challenger);
        vm.expectRevert(RelevanceEngine.OutsideWindow.selector);
        engine.reveal(failed, APPEAL_REPORT, SALT);
        complete(failed);
        assertEq(uint256(engine.round(failed).cancelReason), uint256(CancelReason.QuorumFailed));
        assertEq(engine.round(failed).aggregate.validSeats, 1);
        assertEq(appeals.levelReferencing(failed), 0);
        assertEq(uint256(claims.relevanceScore(item).origin), uint256(ScoreOrigin.None));
        assertEq(stakes.available(pool, curator), seat);
        assertEq(stakes.committeeEscrow(failed), 2 * seat);
        assertEq(budget.totals().entitlements, 0);
        assertEq(budget.budget(pool).unencumberedWei, ordinaryReserve);
        vm.roll(vm.getBlockNumber() + 1);
        vm.warp(vm.getBlockTimestamp() + config.relevance.cadenceSeconds);
        assertEq(scheduler.processDue(pool, 1), 1);
        uint256 replacement = scheduler.activeOrdinaryRound(pool, item);
        assertNotEq(replacement, failed);
        issue(replacement, APPEAL_REPORT);
        assertEq(engine.round(replacement).drawnSeats, 1);
        assertEq(claims.relevanceScore(item).sourceId, replacement);
        assertEq(budget.entitlement(curator), config.relevance.ethFeePerSeatWei);
        assertEq(budget.totals().entitlements, budget.entitlement(curator));
        assertEq(token.balanceOf(address(stakes)), seat + stakes.committeeEscrow(failed));
    }

    function test_oneWeiShortCannotBorrowAReservationFromAnotherPoolOrUseStakedTokens() public {
        uint256 other = pools.createPool(config);
        budget.credit{value: ordinaryReserve}(other, IPoolBudgetCredit.Inflow.TopUp);
        stake(curator, ordinaryLock);
        uint256 item = post(pool);
        topUp(ordinaryReserve - 1);
        assertEq(scheduler.processDue(pool, 1), 0);
        assertEq(scheduler.activeOrdinaryRound(pool, item), 0);
        assertTrue(budget.budget(pool).pausedForInsufficientFunds);
        assertEq(budget.totals().reserved, 0);
        assertEq(stakes.available(pool, curator), ordinaryLock);
        topUp(1);
        assertEq(scheduler.processDue(pool, 1), 1);
        assertFalse(budget.budget(pool).pausedForInsufficientFunds);
        assertEq(budget.budget(pool).reservedWei, ordinaryReserve);
        assertEq(budget.budget(pool).unencumberedWei, 0);
        assertEq(budget.budget(other).unencumberedWei, ordinaryReserve);
        assertEq(address(budget).balance, 2 * ordinaryReserve);
        assertEq(token.balanceOf(address(stakes)), ordinaryLock);
        assertEq(stakes.available(other, curator), 0);
    }

    function test_newDeploymentWithIdenticalIdsCannotReuseOldCommitmentsStakeOrScore() public {
        (uint256 original, uint256 roundId,) = ordinaryRuling();
        Addresses memory next = deployProtocol(address(this), modules.randomness, deploymentTerms());
        uint256 nextPool = IPoolRegistry(next.poolRegistry).createPool(newsPool(Profile.Development, address(court)));
        assertEq(nextPool, pool);
        IClaimRegistry nextClaims = IClaimRegistry(next.claimRegistry);
        RevisionInput memory content = claims.revision(original, current(original).currentRevision).content;
        vm.prank(author);
        uint256 nextItem = nextClaims.createClaim{value: BOND}(nextPool, content);
        assertEq(nextItem, original);
        assertEq(uint256(nextClaims.relevanceScore(nextItem).origin), uint256(ScoreOrigin.None));
        assertEq(ICuratorStakeLedger(next.stakeLedger).available(nextPool, curator), 0);
        assertNotEq(
            engine.commitmentHash(roundId, curator, INITIAL_REPORT, SALT),
            IRelevanceEngine(next.relevanceEngine).commitmentHash(roundId, curator, INITIAL_REPORT, SALT)
        );
        withdraw(original);
        (Claim memory live,) = nextClaims.claim(nextItem);
        assertEq(uint256(live.operationalState), uint256(OperationalState.Live));
        assertEq(next.claimRegistry.balance, BOND);
        assertEq(address(claims).balance, 0);
        assertEq(claims.relevanceScore(original).sourceId, roundId);
        assertEq(stakes.roundLock(roundId, curator), ordinaryLock);
    }
}
