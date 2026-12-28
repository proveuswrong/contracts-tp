// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AppealTestBase} from "./AppealTestBase.sol";
import {IPoolBudgetCredit} from "../../src/core/interfaces/IPoolBudgetCredit.sol";
import {LevelStatus, EntitlementKind, LevelRecord} from "../../src/core/appeals/IAppealChains.sol";
import {WAD} from "../../src/core/PoolTypes.sol";

/// @notice The paper's worked examples of public appeal funding, as executable documentation.
contract AppealPaperExamplesTest is AppealTestBase {
    uint256 internal constant SMALL_POOL = 2;
    uint256 internal constant ONE_WEI_POOL = 3;
    uint256 internal constant UNIT_KAPPA_POOL = 4;
    uint256 internal constant BUDGET_POOL = 5;
    uint256 internal constant SMALL_FEE = 5;
    uint256 internal constant ONE_WEI = 1;
    uint128 internal constant KAPPA_ONE = uint128(WAD);
    uint64 internal constant SINGLE_SEAT = 1;
    uint256 internal constant ORDINARY_HALF = 500;
    uint256 internal constant PAPER_FEE_PER_SEAT = 0.01 ether;
    uint256 internal constant PAPER_BUDGET = 0.1 ether;
    uint256 internal constant PAPER_JURY_FEE = 0.1 ether;

    function _pay(uint256 contributionId) internal returns (uint256) {
        return _collectAs(address(this), contributionId);
    }

    function _paySettling(uint256 contributionId, uint256 poolId, uint256 remainderWei)
        internal
        returns (uint256 paid)
    {
        vm.expectCall(
            address(side),
            remainderWei,
            abi.encodeCall(IPoolBudgetCredit.credit, (poolId, IPoolBudgetCredit.Inflow.AppealRoundingRemainder))
        );
        paid = _pay(contributionId);
        assertEq(side.roundingRemainderCredited(), remainderWei);
    }

    /// Three positions 0.20, 0.60 and 0.90, final 0.70, pot 500: weights 2:10:5 give 58, 294 and 147,
    /// and the remaining wei is credited to the pool budget.
    function test_threePositionsShareFiveHundredByInverseDistance() public {
        uint256 levelId = _issueOrdinary(ORDINARY_HALF);
        uint256 low = _fund(makeAddr("low"), levelId, 20, DEFAULT_TARGET);
        uint256 mid = _fund(makeAddr("mid"), levelId, 60, DEFAULT_TARGET);
        uint256 high = _fund(makeAddr("high"), levelId, 90, DEFAULT_TARGET);
        _toAdmissionClose(levelId);
        appeals.commitAppealJury(levelId);
        uint256 next = _issueAppeal(levelId, 700, 100);
        _toAdmissionClose(next);
        assertEq(_paySettling(low, POOL, ONE_WEI), 58);
        assertEq(_pay(mid), 294);
        assertEq(_pay(high), 147);
        assertEq(side.roundingRemainderCredited(), ONE_WEI);
    }

    function _smallContest() internal returns (uint256 levelId, uint256 eighty, uint256 twenty) {
        _setPool(SMALL_POOL, SMALL_FEE, KAPPA_TWO);
        levelId = _issueOrdinaryOn(SMALL_POOL, ITEM, REVISION, ORDINARY_HALF);
        uint256 target = appeals.level(levelId).positionTargetWei;
        assertEq(target, 100);
        eighty = _fund(makeAddr("eighty"), levelId, 80, target);
        twenty = _fund(makeAddr("twenty"), levelId, 20, target);
        _toAdmissionClose(levelId);
        appeals.commitAppealJury(levelId);
    }

    /// The 0.80/0.20 example with C = 100: a 20-wei contest fee and final 0.70 leaves 180 shared 150/30.
    function test_twoPositionsWithContestFee() public {
        (uint256 levelId, uint256 eighty, uint256 twenty) = _smallContest();
        _toAdmissionClose(_issueAppeal(levelId, 700, 20));
        assertEq(_pay(eighty), 150);
        assertEq(_pay(twenty), 30);
    }

    /// Without a contest fee the whole 200 is shared 166/33, and one wei goes to the pool budget.
    function test_twoPositionsWithoutContestFee() public {
        (uint256 levelId, uint256 eighty, uint256 twenty) = _smallContest();
        _toAdmissionClose(_issueAppeal(levelId, 700, 0));
        assertEq(_paySettling(eighty, SMALL_POOL, ONE_WEI), 166);
        assertEq(_pay(twenty), 33);
        assertEq(side.roundingRemainderCredited(), ONE_WEI);
    }

    /// An intermediate 0.70 that is appealed and replaced by a final 0.30 pays by 0.30, not 0.70,
    /// and nothing is claimable while the later level is open.
    function test_intermediateRulingIsNeverTheReference() public {
        (uint256 levelId, uint256 eighty, uint256 twenty) = _smallContest();
        uint256 second = _issueAppeal(levelId, 700, 20);
        _committedContest(second, 10, 50);
        (EntitlementKind kind,) = _owed(eighty);
        assertEq(uint8(kind), uint8(EntitlementKind.Locked));
        _toAdmissionClose(_issueAppeal(second, 300, 0));
        assertEq(_pay(eighty), 30);
        assertEq(_pay(twenty), 150);
    }

    function test_exactMatchTakesWholePot() public {
        uint256 levelId = _issueOrdinary(ORDINARY_HALF);
        (uint256 exact, uint256 other) = _committedContest(levelId, 20, 60);
        _toAdmissionClose(_issueAppeal(levelId, 200, 100));
        assertEq(_pay(exact), 300);
        assertEq(_pay(other), 0);
        assertEq(side.roundingRemainderCredited(), 0);
    }

    function _manyOneWei(uint256 levelId, uint8 proposal, uint256 count) internal returns (uint256[] memory ids) {
        ids = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            ids[i] = _fund(makeAddr(string(abi.encode("backer", i))), levelId, proposal, ONE_WEI);
        }
    }

    /// Four 1-wei contributions to a position allocated 2 wei: the cumulative rule pays 0, 1, 0, 1.
    function test_fourOneWeiContributionsShareTwoWei() public {
        _setPool(ONE_WEI_POOL, ONE_WEI, KAPPA_TWO);
        uint256 levelId = _issueOrdinaryPlanned(ONE_WEI_POOL, ITEM, ORDINARY_HALF, SINGLE_SEAT);
        assertEq(appeals.level(levelId).positionTargetWei, 4);
        uint256[] memory ids = _manyOneWei(levelId, 30, 4);
        _fund(makeAddr("opponent"), levelId, 60, 4);
        _toAdmissionClose(levelId);
        appeals.commitAppealJury(levelId);
        _toAdmissionClose(_issueAppeal(levelId, 900, 2));
        uint256[4] memory expected = [uint256(0), 1, 0, 1];
        for (uint256 i; i < ids.length; ++i) {
            assertEq(_pay(ids[i]), expected[i]);
        }
    }

    /// Ten 1-wei contributions to a position allocated 3 wei: the 4th, 7th and 10th receive 1 wei.
    function test_tenOneWeiContributionsShareThreeWei() public {
        _setPool(UNIT_KAPPA_POOL, ONE_WEI, KAPPA_ONE);
        uint256 levelId = _issueOrdinaryOn(UNIT_KAPPA_POOL, ITEM, REVISION, ORDINARY_HALF);
        assertEq(appeals.level(levelId).positionTargetWei, 10);
        uint256[] memory ids = _manyOneWei(levelId, 0, 10);
        _fund(makeAddr("opponent"), levelId, 40, 10);
        _toAdmissionClose(levelId);
        appeals.commitAppealJury(levelId);
        _toAdmissionClose(_issueAppeal(levelId, 500, 2));
        uint256[10] memory expected = [uint256(0), 0, 0, 1, 0, 0, 1, 0, 0, 1];
        for (uint256 i; i < ids.length; ++i) {
            assertEq(_pay(ids[i]), expected[i]);
        }
    }

    /// Two appeals on a 0.1 ETH budget. Given the ledger's reservations (the whole budget to the first
    /// commitment, nothing to the second), the first pot keeps 0.4 ETH and the second pays the 0.1 ETH
    /// fee and keeps 0.3 ETH. The ledger's reservation order is the relevance module's to test.
    function test_potPaysTheFeeThePoolReservationLeaves() public {
        _setPool(BUDGET_POOL, PAPER_FEE_PER_SEAT, KAPPA_TWO);
        side.credit{value: PAPER_BUDGET}(BUDGET_POOL, IPoolBudgetCredit.Inflow.TopUp);
        uint256 first = _issueOrdinaryOn(BUDGET_POOL, 11, REVISION, ORDINARY_HALF);
        uint256 second = _issueOrdinaryOn(BUDGET_POOL, 12, REVISION, ORDINARY_HALF);
        (uint256 a1, uint256 a2) = _contest(first, 20, 60);
        (uint256 b1, uint256 b2) = _contest(second, 20, 60);
        _toAdmissionClose(second);
        appeals.commitAppealJury(first);
        appeals.commitAppealJury(second);
        LevelRecord memory firstLevel = appeals.level(first);
        LevelRecord memory secondLevel = appeals.level(second);
        assertEq(firstLevel.poolReservedWei, PAPER_BUDGET);
        assertEq(firstLevel.potReservedWei, 0);
        assertEq(secondLevel.poolReservedWei, 0);
        assertEq(secondLevel.potReservedWei, PAPER_JURY_FEE);
        _issueAppeal(first, 400, 0);
        _toAdmissionClose(_issueAppeal(second, 400, PAPER_JURY_FEE));
        assertEq(_pay(a1) + _pay(a2), 0.4 ether);
        assertEq(_pay(b1) + _pay(b2), 0.3 ether);
        assertEq(uint8(_status(first)), uint8(LevelStatus.Adjudicated));
    }

    receive() external payable {}
}
