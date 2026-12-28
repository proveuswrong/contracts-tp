// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {stdMath} from "forge-std/StdMath.sol";
import {AppealTestBase} from "./AppealTestBase.sol";
import {AppealMath} from "../../src/core/appeals/AppealMath.sol";
import {IPoolBudgetCredit} from "../../src/core/interfaces/IPoolBudgetCredit.sol";
import {PROPOSAL_GRID, REPORT_GRID, WAD} from "../../src/core/PoolTypes.sol";

/// @notice Exactness of the payout arithmetic and conservation of backer ETH.
contract AppealInvariantsTest is AppealTestBase {
    uint256 internal constant MAX_FUZZ_POSITIONS = 5;
    uint256 internal constant MAX_SPLITS = 3;
    uint256 internal constant DIVISION_LIMBS = 4;
    uint256 internal constant MAX_FEE_PER_SEAT = 1e15;
    uint256 internal constant MAX_KAPPA_WAD = 4 * WAD;
    uint256 internal constant MAX_BUDGET = 1e18;
    uint256 internal constant ORACLE_THREE_DISTANCE_BITS = 64;
    uint256 internal constant MIN_PROPERTY_POSITIONS = 2;
    uint256 internal constant MAX_PROPERTY_POSITIONS = 8;
    /// @dev [EIP-7825](https://eips.ethereum.org/EIPS/eip-7825) caps a transaction at 2^24 gas.
    uint256 internal constant TRANSACTION_GAS_CAP = 1 << 24;
    uint256 internal constant TRANSACTION_BASE_GAS = 21_000;
    uint256 internal constant MAX_CALLDATA_GAS_PER_BYTE = 16;
    uint256 internal constant COLLECT_CALLDATA_BYTES = 4 + 32;
    uint256 internal constant COLLECT_INTRINSIC_GAS =
        TRANSACTION_BASE_GAS + MAX_CALLDATA_GAS_PER_BYTE * COLLECT_CALLDATA_BYTES;
    uint64 internal constant SINGLE_SEAT = 1;
    uint256 internal constant SMALLEST_FEE = 1;
    /// @dev Coprime to the grid, so successive strides from any start give distinct scores below 1.00.
    uint256 internal constant PROPOSAL_STRIDE = 17;
    uint256 internal constant TERMINAL_THOUSANDTHS = 333;

    function _distance(uint256 seed, uint256 bits) internal pure returns (uint256) {
        return bound(seed, 1, (1 << bits) - 1);
    }

    function _pot(uint256 seed) internal pure returns (uint256) {
        return bound(seed, 0, (1 << AppealMath.MAX_POT_BITS) - 1);
    }

    /// For two positions `P_1 = floor(pot e_2 / (e_1 + e_2))`, which fits one word over the full
    /// representable range.
    function testFuzz_twoPositionAllocationsAreExact(uint256 potSeed, uint256 e1Seed, uint256 e2Seed) public pure {
        uint256 pot = _pot(potSeed);
        uint256[] memory distances = new uint256[](2);
        distances[0] = _distance(e1Seed, AppealMath.MAX_DISTANCE_BITS);
        distances[1] = _distance(e2Seed, AppealMath.MAX_DISTANCE_BITS);
        (uint256[] memory allocations, uint256 remainder) = AppealMath.inverseDistanceAllocations(pot, distances);
        uint256 total = distances[0] + distances[1];
        assertEq(allocations[0], pot * distances[1] / total);
        assertEq(allocations[1], pot * distances[0] / total);
        assertEq(remainder, pot - allocations[0] - allocations[1]);
    }

    /// For three positions `P_1 = floor(pot e_2 e_3 / (e_2 e_3 + e_1 e_3 + e_1 e_2))`, checked where
    /// the products still fit one word.
    function testFuzz_threePositionAllocationsAreExact(uint256 potSeed, uint256[3] memory seeds) public pure {
        uint256 pot = _pot(potSeed);
        uint256[] memory e = new uint256[](seeds.length);
        for (uint256 i; i < seeds.length; ++i) {
            e[i] = _distance(seeds[i], ORACLE_THREE_DISTANCE_BITS);
        }
        (uint256[] memory allocations, uint256 remainder) = AppealMath.inverseDistanceAllocations(pot, e);
        uint256 divisor = e[1] * e[2] + e[0] * e[2] + e[0] * e[1];
        assertEq(allocations[0], pot * (e[1] * e[2]) / divisor);
        assertEq(allocations[1], pot * (e[0] * e[2]) / divisor);
        assertEq(allocations[2], pot * (e[0] * e[1]) / divisor);
        assertEq(remainder + allocations[0] + allocations[1] + allocations[2], pot);
    }

    /// Over the full range and two to `MAX_PROPERTY_POSITIONS` positions, allocations never exceed the pot, lose less than one wei
    /// per position, and never pay a farther position more than a nearer one.
    function testFuzz_allocationsAreBoundedAndMonotone(uint256 potSeed, uint256[] memory seeds) public pure {
        vm.assume(seeds.length >= MIN_PROPERTY_POSITIONS);
        uint256 count = seeds.length > MAX_PROPERTY_POSITIONS ? MAX_PROPERTY_POSITIONS : seeds.length;
        uint256 pot = _pot(potSeed);
        uint256[] memory e = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            e[i] = _distance(seeds[i], AppealMath.MAX_DISTANCE_BITS);
        }
        (uint256[] memory allocations, uint256 remainder) = AppealMath.inverseDistanceAllocations(pot, e);
        uint256 sum;
        for (uint256 i; i < count; ++i) {
            sum += allocations[i];
            for (uint256 j; j < count; ++j) {
                if (e[i] < e[j]) assertGe(allocations[i], allocations[j]);
            }
        }
        assertEq(sum + remainder, pot);
        assertLt(remainder, count);
    }

    struct Scenario {
        uint256 levelId;
        uint256 target;
        uint256[] positionContributions;
        uint256 partialContribution;
        uint256 partialAmount;
    }

    function _fundSplit(uint256 levelId, uint8 proposal, uint256 target, uint256 seed)
        internal
        returns (uint256[] memory ids)
    {
        uint256 splits = bound(seed, 1, target < MAX_SPLITS ? target : MAX_SPLITS);
        ids = new uint256[](splits);
        uint256 left = target;
        for (uint256 s; s < splits; ++s) {
            uint256 laterSplits = splits - 1 - s;
            uint256 amount =
                laterSplits == 0 ? left : bound(uint256(keccak256(abi.encode(seed, s))), 1, left - laterSplits);
            ids[s] = _fund(makeAddr(string(abi.encode(proposal, s))), levelId, proposal, amount);
            left -= amount;
        }
    }

    /// Every wei of a contested level ends up in exactly one place: `m C = D + sum P_i + dust`, each
    /// position's contributions telescope to its allocation, and a partial position is refunded exactly.
    function testFuzz_contestedLevelConservesEth(
        uint256 feeSeed,
        uint256 kappaSeed,
        uint256 budgetSeed,
        uint256 positionsSeed,
        uint256 terminalSeed,
        uint256 feeShareSeed
    ) public {
        uint256 fee = bound(feeSeed, SMALLEST_FEE, MAX_FEE_PER_SEAT);
        uint128 kappa = uint128(bound(kappaSeed, WAD / AppealMath.CONTESTED_POSITION_COUNT + 1, MAX_KAPPA_WAD));
        _setPool(POOL, fee, kappa);
        side.credit{value: bound(budgetSeed, 0, MAX_BUDGET)}(POOL, IPoolBudgetCredit.Inflow.TopUp);
        uint256 levelId = _issueOrdinary(REPORT_GRID / 2);
        uint256 target = appeals.level(levelId).positionTargetWei;
        uint256 count = bound(positionsSeed, AppealMath.CONTESTED_POSITION_COUNT, MAX_FUZZ_POSITIONS);
        uint256[][] memory ids = new uint256[][](count);
        for (uint256 p; p < count; ++p) {
            uint8 proposal = uint8((positionsSeed % PROPOSAL_GRID + p * PROPOSAL_STRIDE) % PROPOSAL_GRID);
            ids[p] = _fundSplit(levelId, proposal, target, uint256(keccak256(abi.encode(positionsSeed, p, "split"))));
        }
        uint256 partialAmount = target - 1;
        uint256 partialId =
            partialAmount == 0 ? 0 : _fund(makeAddr("partial"), levelId, uint8(PROPOSAL_GRID), partialAmount);
        _toFundingClose(levelId);
        appeals.commitAppealJury(levelId);
        uint256 feeShare = bound(feeShareSeed, 0, appeals.level(levelId).potReservedWei);
        uint256 creditedBefore = side.roundingRemainderCredited();
        uint256 next = _issueAppeal(levelId, bound(terminalSeed, 0, REPORT_GRID), feeShare);
        _toAdmissionClose(next);

        uint256 paidOut;
        for (uint256 p; p < count; ++p) {
            uint256 positionPaid;
            for (uint256 c; c < ids[p].length; ++c) {
                positionPaid += _collectAs(address(this), ids[p][c]);
            }
            uint256 positionId = appeals.contribution(ids[p][0]).positionId;
            assertEq(positionPaid, appeals.position(positionId).allocationWei);
            paidOut += positionPaid;
        }
        if (partialId != 0) assertEq(_collectAs(address(this), partialId), partialAmount);
        uint256 dust = side.roundingRemainderCredited() - creditedBefore;
        assertEq(count * target, feeShare + paidOut + dust);
        assertLt(dust, count);
        assertEq(address(appeals).balance, 0);
    }

    /// @dev y = (B/2 + 1) B^2 - 1 and x = B y - 1 for B = 2^128: the leading-limb estimate is B + 1,
    /// two above the true digit B - 1.
    function test_digitEstimateAboveOneLimbStaysExact() public pure {
        uint256 limb = type(uint128).max;
        uint256 halfBase = 1 << 127;
        uint256[] memory y = new uint256[](DIVISION_LIMBS);
        (y[0], y[1], y[2]) = (limb, limb, halfBase);
        uint256[] memory x = new uint256[](DIVISION_LIMBS);
        (x[0], x[1], x[2], x[3]) = (limb, limb - 1, limb, halfBase);
        assertEq(AppealMath._digitQuotient(x, y, new uint256[](DIVISION_LIMBS)), limb);
    }

    function test_settlingEveryGridPositionFitsOneTransaction() public {
        _setPool(POOL, SMALLEST_FEE, KAPPA_TWO);
        uint256 levelId = _issueOrdinaryPlanned(POOL, ITEM, REPORT_GRID / 2, SINGLE_SEAT);
        uint256 target = appeals.level(levelId).positionTargetWei;
        uint256 first;
        for (uint256 k; k <= PROPOSAL_GRID; ++k) {
            uint256 id = _fund(makeAddr(string(abi.encode(k))), levelId, uint8(k), target);
            if (k == 0) first = id;
        }
        _toAdmissionClose(levelId);
        appeals.commitAppealJury(levelId);
        _toAdmissionClose(_issueAppeal(levelId, TERMINAL_THOUSANDTHS, appeals.level(levelId).potReservedWei));
        uint256 gasBefore = gasleft();
        appeals.collect(first);
        uint256 used = gasBefore - gasleft();
        assertLt(used + COLLECT_INTRINSIC_GAS, TRANSACTION_GAS_CAP);
        assertTrue(appeals.level(levelId).settled);
        (,, bool collected) = appeals.entitlement(first);
        assertTrue(collected);
        emit log_named_uint("settlement and first collection gas", used);
    }

    receive() external payable {}

    function testFuzz_adjacentSplitsPayTheirCombinedShare(uint256[4] memory seeds) public pure {
        uint256 target = bound(seeds[0], 2, AppealMath.MAX_POSITION_TARGET_WEI);
        uint256 allocation = _pot(seeds[1]);
        uint256 amount = bound(seeds[2], 2, target);
        uint256 start = target - amount;
        uint256 first = bound(seeds[3], 1, amount - 1);
        uint256 split = AppealMath.cumulativeShare(allocation, start, first, target)
            + AppealMath.cumulativeShare(allocation, start + first, amount - first, target);
        assertEq(split, AppealMath.cumulativeShare(allocation, start, amount, target));
        assertEq(split + AppealMath.cumulativeShare(allocation, 0, start, target), allocation);
    }

    function test_theLargestShareKeepsItsExactFloor() public pure {
        uint256 target = AppealMath.MAX_POSITION_TARGET_WEI;
        uint256 allocation = (1 << AppealMath.MAX_POT_BITS) - 1;
        uint256 perWeiRoundedUp = (allocation + 1) / target;
        assertEq(AppealMath.cumulativeShare(allocation, 0, 1, target), perWeiRoundedUp - 1);
        assertEq(AppealMath.cumulativeShare(allocation, target - 1, 1, target), perWeiRoundedUp);
        assertEq(AppealMath.cumulativeShare(allocation, 0, target, target), allocation);
    }

    function testFuzz_payoutsTimesDistanceAgreeWithOrWithoutAThirdPosition(uint256 potSeed, uint256[3] memory seeds)
        public
        pure
    {
        uint256 pot = _pot(potSeed);
        for (uint256 count = 2; count <= seeds.length; ++count) {
            uint256[] memory e = new uint256[](count);
            for (uint256 i; i < count; ++i) {
                e[i] = _distance(seeds[i], AppealMath.MAX_DISTANCE_BITS);
            }
            (uint256[] memory allocations,) = AppealMath.inverseDistanceAllocations(pot, e);
            uint256 larger = e[0] > e[1] ? e[0] : e[1];
            assertLt(stdMath.delta(allocations[0] * e[0], allocations[1] * e[1]), larger);
        }
    }

    function test_unequalSharesMayRoundToZeroOrToTheSameInteger() public pure {
        uint256[] memory distances = new uint256[](2);
        (distances[0], distances[1]) = (2, 3);
        uint256[2] memory pots = [uint256(1), 3];
        for (uint256 i; i < pots.length; ++i) {
            (uint256[] memory allocations, uint256 remainder) =
                AppealMath.inverseDistanceAllocations(pots[i], distances);
            assertEq(allocations[0], i);
            assertEq(allocations[1], i);
            assertEq(remainder, 1);
        }
    }
}
