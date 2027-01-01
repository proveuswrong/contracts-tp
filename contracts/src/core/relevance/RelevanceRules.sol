// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceParams} from "../PoolTypes.sol";
import {taxOn} from "../interfaces/ICuratorTax.sol";

/// @notice Fixed rules shared by the round engine, the scheduler and the appeal module.
library RelevanceRules {
    uint256 internal constant QUORUM_NUMERATOR = 2;
    uint256 internal constant QUORUM_DENOMINATOR = 3;
    uint256 internal constant DRAFT_VISIT_MULTIPLE = 3;
    uint256 internal constant MAX_FAILED_DRAWS = 4;
    uint256 internal constant DRAW_STEPS_PER_CALL = 100;
    /// @notice Representation bounds (docs/open-questions.md, O-15): stake and seat totals keep coherence
    /// arithmetic exact; any timestamp up to the horizon plus one duration sequence fits `uint64`.
    uint256 internal constant MAX_POOL_STAKE = type(uint96).max;
    uint256 internal constant MAX_ROUND_SEATS = 4096;
    uint64 internal constant TIMESTAMP_HORIZON = type(uint48).max;
    uint64 internal constant MAX_DURATION_SECONDS = type(uint64).max - TIMESTAMP_HORIZON;

    function min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }

    /// @notice Whether enough of the drawn weight was revealed (RL-20), in seats since every seat weighs `L`.
    function meetsQuorum(uint256 validSeats, uint256 drawnSeats) internal pure returns (bool) {
        return drawnSeats > 0 && QUORUM_DENOMINATOR * validSeats >= QUORUM_NUMERATOR * drawnSeats;
    }

    error SeatFeesUnrepresentable();
    error ReservationUnrepresentable();

    /// @notice The ETH fee owed for `seats` seats; every reservation, issuance and seat fee derives from it.
    /// Reverts with `SeatFeesUnrepresentable` when it exceeds `uint256`.
    function seatFeesWei(RelevanceParams memory params, uint256 seats) internal pure returns (uint256 fee) {
        bool fits;
        (fits, fee) = trySeatFeesWei(params, seats);
        if (!fits) revert SeatFeesUnrepresentable();
    }

    /// @notice `seatFeesWei` without the revert: `fits` is false when the fee exceeds `uint256`.
    function trySeatFeesWei(RelevanceParams memory params, uint256 seats)
        internal
        pure
        returns (bool fits, uint256 fee)
    {
        unchecked {
            fee = seats * params.ethFeePerSeatWei;
        }
        fits = seats == 0 || fee / seats == params.ethFeePerSeatWei;
    }

    /// @notice The token weight of `seats` seats, used for drawn-seat totals, grades, leak penalties and coherent totals.
    function seatWeight(uint256 seats, uint256 seatSize) internal pure returns (uint256) {
        return seats * seatSize;
    }

    /// @notice The seat fees of a full round, the tax on them and the price of its randomness.
    function ordinaryReservationWei(RelevanceParams memory params, uint256 randomnessWei)
        internal
        pure
        returns (uint256 reservation)
    {
        bool fits;
        (fits, reservation) = _tryOrdinaryReservationWei(params, randomnessWei);
        if (!fits) revert ReservationUnrepresentable();
    }

    function _tryOrdinaryReservationWei(RelevanceParams memory params, uint256 randomnessWei)
        private
        pure
        returns (bool fits, uint256 reservation)
    {
        (bool feesFit, uint256 seatFees) = trySeatFeesWei(params, params.roundTargetSize);
        unchecked {
            uint256 taxedFees = seatFees + taxOn(seatFees);
            reservation = taxedFees + randomnessWei;
            fits = feesFit && taxedFees >= seatFees && reservation >= taxedFees;
        }
    }

    /// @notice Whether each duration sequence added to one anchor (randomness deadline; commit, reveal, proof;
    /// appeal admission, funding, then cadence) fits `MAX_DURATION_SECONDS`, the reservation fits `uint256`, a
    /// round has at most `MAX_ROUND_SEATS` and one seat fits the pool stake bound, so a ticket can exist.
    function representable(RelevanceParams memory params) internal pure returns (bool) {
        uint256 roundSequence =
            uint256(params.commitWindowSeconds) + params.revealWindowSeconds + params.proofWindowSeconds;
        uint256 appealSequence =
            uint256(params.appealAdmissionSeconds) + params.appealFundingSeconds + params.cadenceSeconds;
        (bool reservationFits,) = _tryOrdinaryReservationWei(params, params.maxRandomnessFeeWei);
        return params.randomnessDeadlineSeconds <= MAX_DURATION_SECONDS && roundSequence <= MAX_DURATION_SECONDS
            && appealSequence <= MAX_DURATION_SECONDS && reservationFits && params.seatSize <= MAX_POOL_STAKE
            && params.roundTargetSize <= MAX_ROUND_SEATS;
    }

    /// @notice Next ordinary eligibility after a hold ends; provisionally also the retry after a failure, a rule
    /// the specification leaves open (docs/open-questions.md, O-3).
    function oneCadenceAfter(uint64 anchor, uint64 cadenceSeconds) internal pure returns (uint64) {
        return anchor + cadenceSeconds;
    }
}
