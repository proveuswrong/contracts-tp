// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceFixture} from "./RelevanceFixture.sol";
import {RoundStatus} from "../../src/core/relevance/RelevanceTypes.sol";
import {TokenTotals} from "../../src/core/relevance/ICuratorStakeLedger.sol";
import {EthTotals} from "../../src/core/relevance/IPoolBudgetLedger.sol";

contract ConservationTest is RelevanceFixture {
    uint16 internal constant MAX_REPORT = 1000;
    uint256 internal constant BUDGET = 1 ether;
    uint256 internal constant MAX_EXTRA_SEATS = 2;
    uint256 internal constant CURATORS = 3;

    function assertConserved() internal view {
        TokenTotals memory t = stakes.totals();
        uint256 unlocked = t.deposited - t.locked;
        uint256 held = t.locked + unlocked + t.poolBalances + t.unclaimedRewards + t.committeeEscrows + t.leakEscrows;
        assertEq(t.received, held + t.paidOut, "tokens in = locks + unlocked + pool + owed + escrows + paid out");
        assertEq(token.balanceOf(address(stakes)), held, "token balance backs every held token");
        EthTotals memory e = budget.totals();
        uint256 owed = e.unencumbered + e.reserved + e.earnedUnassigned + e.entitlements;
        assertEq(e.received, owed + e.paid, "ETH in = unencumbered + reserved + earned unpaid + paid");
        assertEq(address(budget).balance, owed, "ETH balance backs every unpaid wei");
    }

    function curators() internal view returns (address[CURATORS] memory) {
        return [alice, bob, carol];
    }

    function testFuzz_EveryRoundOutcomeConservesTokensAndEth(
        uint16[CURATORS] memory reports,
        uint8 revealMask,
        bool leak,
        uint8[CURATORS] memory extraSeats
    ) public {
        address[CURATORS] memory list = curators();
        for (uint256 i; i < list.length; ++i) {
            stake(list[i], L * (1 + extraSeats[i] % (MAX_EXTRA_SEATS + 1)));
        }
        fund(BUDGET);
        assertConserved();
        uint256 roundId = openAndDraft();
        assertConserved();
        for (uint256 i; i < list.length; ++i) {
            reports[i] = reports[i] % (MAX_REPORT + 1);
            if (engine.seat(roundId, list[i]).seats > 0) commitAs(roundId, list[i], reports[i]);
        }
        uint256 leaked;
        if (leak && engine.seat(roundId, list[leaked]).seats > 0) {
            vm.prank(reporter);
            engine.reportLeakOpenly(roundId, list[leaked], reports[leaked], salt(list[leaked]));
            assertConserved();
        }
        toReveal(roundId);
        for (uint256 i; i < list.length; ++i) {
            bool reveals = revealMask & (1 << i) != 0;
            if (reveals && engine.seat(roundId, list[i]).seats > 0) revealAs(roundId, list[i], reports[i]);
        }
        toProofCutoff(roundId);
        engine.complete(roundId);
        assertConserved();
        engine.settleSeats(roundId, engine.draftedCurators(roundId));
        assertConserved();
        if (engine.round(roundId).status == RoundStatus.Finalized) {
            appeals.setCommittee(roundId, true, roundId);
            assertTrue(engine.settleCommittee(roundId, type(uint256).max));
            assertConserved();
        }
        address[] memory owners = new address[](list.length + 1);
        for (uint256 i; i < list.length; ++i) {
            owners[i] = list[i];
        }
        owners[list.length] = reporter;
        budget.collect(owners);
        assertConserved();
        for (uint256 i; i < owners.length; ++i) {
            vm.startPrank(owners[i]);
            if (stakes.rewardBalance(POOL, owners[i]) > 0) stakes.claimRewards(POOL);
            uint256 free = stakes.available(POOL, owners[i]);
            if (free > 0) stakes.withdraw(POOL, free);
            vm.stopPrank();
        }
        assertConserved();
    }
}
