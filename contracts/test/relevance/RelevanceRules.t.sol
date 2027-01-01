// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {RelevanceParams} from "../../src/core/PoolTypes.sol";
import {RelevanceRules} from "../../src/core/relevance/RelevanceRules.sol";

contract RelevanceRulesTest is Test {
    uint32 internal constant TARGET = 3;
    uint64 internal constant MAX = RelevanceRules.MAX_DURATION_SECONDS;

    /// The largest representable parameters: every sequence at the bound, split across its durations.
    function largest() internal pure returns (RelevanceParams memory p) {
        p.roundTargetSize = TARGET;
        p.seatSize = RelevanceRules.MAX_POOL_STAKE;
        p.ethFeePerSeatWei = type(uint256).max / TARGET;
        p.maxRandomnessFeeWei = uint128(type(uint256).max % TARGET);
        p.cadenceSeconds = MAX - 2;
        p.randomnessDeadlineSeconds = MAX;
        p.commitWindowSeconds = MAX - 2;
        p.revealWindowSeconds = 1;
        p.proofWindowSeconds = 1;
        p.appealAdmissionSeconds = 1;
        p.appealFundingSeconds = 1;
    }

    function test_LargestParametersAreRepresentableAndFitAtTheHorizon() public pure {
        RelevanceParams memory p = largest();
        assertTrue(RelevanceRules.representable(p));
        uint64 clearedAt = RelevanceRules.TIMESTAMP_HORIZON + p.appealAdmissionSeconds + p.appealFundingSeconds;
        assertEq(RelevanceRules.oneCadenceAfter(clearedAt, p.cadenceSeconds), type(uint64).max);
        assertEq(RelevanceRules.ordinaryReservationWei(p, p.maxRandomnessFeeWei), type(uint256).max);
    }

    function test_OneUnitPastAnyBoundIsRejected() public pure {
        RelevanceParams memory p = largest();
        p.cadenceSeconds += 1;
        assertFalse(RelevanceRules.representable(p));
        p = largest();
        p.randomnessDeadlineSeconds = MAX + 1;
        assertFalse(RelevanceRules.representable(p));
        p = largest();
        p.proofWindowSeconds = 2;
        assertFalse(RelevanceRules.representable(p));
        p = largest();
        p.appealFundingSeconds = 2;
        assertFalse(RelevanceRules.representable(p));
        p = largest();
        p.ethFeePerSeatWei += 1;
        assertFalse(RelevanceRules.representable(p));
        p = largest();
        p.maxRandomnessFeeWei += 1;
        assertFalse(RelevanceRules.representable(p));
        p = largest();
        p.seatSize += 1;
        assertFalse(RelevanceRules.representable(p));
    }

    function test_ARoundTargetHasAtMostMaxRoundSeats() public pure {
        RelevanceParams memory p = largest();
        p.ethFeePerSeatWei = 1;
        p.roundTargetSize = uint32(RelevanceRules.MAX_ROUND_SEATS);
        assertTrue(RelevanceRules.representable(p));
        p.roundTargetSize += 1;
        assertFalse(RelevanceRules.representable(p));
    }

    function test_EmptyRoundTargetAdmitsAnyFee() public pure {
        RelevanceParams memory p = largest();
        p.roundTargetSize = 0;
        p.ethFeePerSeatWei = type(uint256).max;
        assertTrue(RelevanceRules.representable(p));
    }
}
