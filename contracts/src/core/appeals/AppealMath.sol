// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {RelevanceParams, WAD} from "../PoolTypes.sol";
import {RelevanceRules} from "../relevance/RelevanceRules.sol";

/// @notice Exact integer arithmetic for appeal terms and settlement. Unsigned big integers are
/// little-endian arrays of 128-bit limbs held in `uint256` words, so a limb product with a value
/// below 2^128 never overflows a word.
library AppealMath {
    error DistanceOutOfRange(uint256 distance);
    error PotOutOfRange(uint256 pot);
    error CandidateOutOfBound();
    error CapacityExceeded();

    uint256 internal constant MAX_POSITION_TARGET_WEI = 1 << 120;
    uint256 internal constant MAX_DISTANCE_BITS = 96;
    uint256 internal constant MAX_POT_BITS = 127;
    /// @notice Fully funded positions that make a level contested; two of them must cover `J_max`.
    uint16 internal constant CONTESTED_POSITION_COUNT = 2;

    uint256 private constant SEAT_MULTIPLIER = 2;

    uint256 private constant LIMB_BITS = 128;
    uint256 private constant LIMB_MASK = (1 << LIMB_BITS) - 1;
    uint256 private constant SPARE_LIMBS = 2;
    uint256 private constant MAX_CANDIDATE_CORRECTIONS = 3;

    /// @notice `J_max` is the seat fee of `plannedSeats` (`RelevanceRules.seatFeesWei`) and
    /// `C = ceil(kappa * J_max)`; both are zero when the seats exceed `MAX_ROUND_SEATS` or `J_max`
    /// is zero or unrepresentable, and `target == 0` when `C` exceeds `MAX_POSITION_TARGET_WEI` or
    /// `2C > J_max` fails.
    function positionTerms(RelevanceParams memory params, uint256 plannedSeats)
        internal
        pure
        returns (uint256 feeCeilingWei, uint256 targetWei)
    {
        bool seatsRepresentable = plannedSeats != 0 && plannedSeats <= RelevanceRules.MAX_ROUND_SEATS;
        (bool feeFits, uint256 fee) = RelevanceRules.trySeatFeesWei(params, plannedSeats);
        if (!seatsRepresentable || !feeFits || fee == 0) return (0, 0);
        feeCeilingWei = fee;
        uint256 multiplierWad = params.appealContributionMultiplierWad;
        if (multiplierWad > type(uint256).max / feeCeilingWei) return (feeCeilingWei, 0);
        uint256 scaled = multiplierWad * feeCeilingWei;
        uint256 ceiling = scaled / WAD + (scaled % WAD == 0 ? 0 : 1);
        bool contestCoversFee = CONTESTED_POSITION_COUNT * ceiling > feeCeilingWei;
        if (ceiling > MAX_POSITION_TARGET_WEI || !contestCoversFee) return (feeCeilingWei, 0);
        targetWei = ceiling;
    }

    /// @notice Seats planned for the jury that reviews a ruling of a jury with `reviewedSeats` planned seats.
    function seatsToReview(uint256 reviewedSeats) internal pure returns (uint256) {
        return SEAT_MULTIPLIER * reviewedSeats;
    }

    /// @notice Whether a pot can pay `amountWei` and still every seat of its jury.
    function affordsBesideJury(uint256 potWei, uint256 feeCeilingWei, uint256 amountWei) internal pure returns (bool) {
        return potWei >= feeCeilingWei && potWei - feeCeilingWei >= amountWei;
    }

    /// @notice Whether the smallest contest of a pool, over an ordinary ruling, can pay for `MAX_FAILED_DRAWS` draws beside
    /// every seat of its jury, or cannot be contested at all. Deeper levels have no less to spare.
    function contestCoversRandomness(RelevanceParams memory params) internal pure returns (bool) {
        (uint256 feeCeilingWei, uint256 targetWei) = positionTerms(params, seatsToReview(params.roundTargetSize));
        bool contestable = targetWei != 0;
        uint256 needed = RelevanceRules.MAX_FAILED_DRAWS * params.maxRandomnessFeeWei;
        return !contestable || affordsBesideJury(CONTESTED_POSITION_COUNT * targetWei, feeCeilingWei, needed);
    }

    /// @notice `|proposal / grid - numerator / denominator|` scaled by `grid * denominator`.
    function scaledDistance(uint256 proposal, uint256 grid, uint256 numerator, uint256 denominator)
        internal
        pure
        returns (uint256)
    {
        uint256 proposed = proposal * denominator;
        uint256 terminal = grid * numerator;
        return proposed > terminal ? proposed - terminal : terminal - proposed;
    }

    /// @notice `floor(P F_l / C) - floor(P F_{l-1} / C)` for the interval `[start, start + amount)`.
    function cumulativeShare(uint256 allocation, uint256 start, uint256 amount, uint256 target)
        internal
        pure
        returns (uint256)
    {
        return (allocation * (start + amount)) / target - (allocation * start) / target;
    }

    /// @notice Exact `P_i = floor(pot * (1/e_i) / sum_j (1/e_j))` from "Public appeal funding" in the
    /// [foundational paper](https://github.com/0xferit/manuscript-decentralized-curation/blob/1960ff081da98a731bee1cae9866a1644c87a932/paper.qmd),
    /// or all of `pot` to the single zero distance, with the remainder `pot - sum P_i`. With `sum_j 1/e_j = A/B` for `B = prod e_j`,
    /// `P_i = floor(pot B / (A e_i)) = floor(Q / e_i)` for the one-word `Q = floor(pot B / A)`, since
    /// `floor(floor(x / y) / z) = floor(x / (y z))` and `Q <= pot * min e_j < 2^223`.
    function inverseDistanceAllocations(uint256 pot, uint256[] memory distances)
        internal
        pure
        returns (uint256[] memory allocations, uint256 remainder)
    {
        if (pot >> MAX_POT_BITS != 0) revert PotOutOfRange(pot);
        uint256 count = distances.length;
        allocations = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            if (distances[i] >> MAX_DISTANCE_BITS != 0) revert DistanceOutOfRange(distances[i]);
            if (distances[i] == 0) {
                allocations[i] = pot;
                return (allocations, 0);
            }
        }
        uint256 capacity = (count * MAX_DISTANCE_BITS + MAX_POT_BITS) / LIMB_BITS + SPARE_LIMBS;
        uint256[] memory sumNumerator = new uint256[](capacity);
        uint256[] memory product = new uint256[](capacity);
        product[0] = 1;
        for (uint256 i; i < count; ++i) {
            uint256 activeLimbs = ((i + 1) * MAX_DISTANCE_BITS) / LIMB_BITS + SPARE_LIMBS;
            _accumulateReciprocal(sumNumerator, product, distances[i], _min(activeLimbs, capacity));
        }
        _mulSmall(product, product, pot);
        uint256 quotient = _wordQuotient(product, sumNumerator);
        remainder = pot;
        for (uint256 i; i < count; ++i) {
            allocations[i] = quotient / distances[i];
            remainder -= allocations[i];
        }
    }

    /// @dev `A/B + 1/e = (A e + B) / (B e)`, in place over the low `length` limbs that can be nonzero.
    function _accumulateReciprocal(uint256[] memory numerator, uint256[] memory denominator, uint256 e, uint256 length)
        private
        pure
    {
        uint256 numeratorCarry;
        uint256 denominatorCarry;
        unchecked {
            for (uint256 i; i < length; ++i) {
                uint256 oldDenominator = denominator[i];
                uint256 wideNumerator = numerator[i] * e + oldDenominator + numeratorCarry;
                uint256 wideDenominator = oldDenominator * e + denominatorCarry;
                numerator[i] = wideNumerator & LIMB_MASK;
                denominator[i] = wideDenominator & LIMB_MASK;
                numeratorCarry = wideNumerator >> LIMB_BITS;
                denominatorCarry = wideDenominator >> LIMB_BITS;
            }
        }
        if (numeratorCarry | denominatorCarry != 0) revert CapacityExceeded();
    }

    /// @dev `floor(x / y)` for a quotient below 2^256, as two 128-bit digits, each from `_digitQuotient`.
    function _wordQuotient(uint256[] memory x, uint256[] memory y) private pure returns (uint256) {
        uint256 length = x.length;
        uint256[] memory shifted = new uint256[](length);
        for (uint256 i = 1; i < length; ++i) {
            shifted[i - 1] = x[i];
        }
        uint256[] memory scratch = new uint256[](length);
        uint256 high = _digitQuotient(shifted, y, scratch);
        _mulSmall(scratch, y, high);
        _subInPlace(shifted, scratch);
        if (shifted[length - 1] != 0) revert CapacityExceeded();
        for (uint256 i = length - 1; i > 0; --i) {
            shifted[i] = shifted[i - 1];
        }
        shifted[0] = x[0];
        return (high << LIMB_BITS) | _digitQuotient(shifted, y, scratch);
    }

    /// @dev `floor(x / y)` for a quotient below 2^128, estimated from the leading 128 bits of `y`,
    /// capped at one limb so the product cannot wrap, then corrected against the exact product; the
    /// estimate is off by at most two either way.
    function _digitQuotient(uint256[] memory x, uint256[] memory y, uint256[] memory scratch)
        internal
        pure
        returns (uint256 quotient)
    {
        uint256 divisorBits = _bitLength(y);
        uint256 shift = divisorBits > LIMB_BITS ? divisorBits - LIMB_BITS : 0;
        quotient = _min(_window(x, shift) / _window(y, shift), LIMB_MASK);
        _mulSmall(scratch, y, quotient);
        uint256 corrections;
        while (_compare(scratch, x) > 0) {
            _subInPlace(scratch, y);
            --quotient;
            if (++corrections > MAX_CANDIDATE_CORRECTIONS) revert CandidateOutOfBound();
        }
        _addInPlace(scratch, y);
        while (_compare(scratch, x) <= 0) {
            _addInPlace(scratch, y);
            ++quotient;
            if (++corrections > MAX_CANDIDATE_CORRECTIONS) revert CandidateOutOfBound();
        }
    }

    function _mulSmall(uint256[] memory out, uint256[] memory a, uint256 factor) private pure {
        uint256 carry;
        uint256 length = a.length;
        unchecked {
            for (uint256 i; i < length; ++i) {
                uint256 wide = a[i] * factor + carry;
                out[i] = wide & LIMB_MASK;
                carry = wide >> LIMB_BITS;
            }
        }
        if (carry != 0) revert CapacityExceeded();
    }

    function _addInPlace(uint256[] memory a, uint256[] memory b) private pure {
        uint256 carry;
        uint256 length = a.length;
        unchecked {
            for (uint256 i; i < length; ++i) {
                uint256 sum = a[i] + b[i] + carry;
                a[i] = sum & LIMB_MASK;
                carry = sum >> LIMB_BITS;
            }
        }
        if (carry != 0) revert CapacityExceeded();
    }

    function _subInPlace(uint256[] memory a, uint256[] memory b) private pure {
        uint256 borrow;
        uint256 length = a.length;
        unchecked {
            for (uint256 i; i < length; ++i) {
                uint256 subtrahend = b[i] + borrow;
                borrow = a[i] < subtrahend ? 1 : 0;
                a[i] = (a[i] + (borrow << LIMB_BITS)) - subtrahend;
            }
        }
        assert(borrow == 0);
    }

    function _min(uint256 a, uint256 b) private pure returns (uint256) {
        return a < b ? a : b;
    }

    function _compare(uint256[] memory a, uint256[] memory b) private pure returns (int256) {
        for (uint256 i = a.length; i > 0; --i) {
            if (a[i - 1] != b[i - 1]) return a[i - 1] > b[i - 1] ? int256(1) : int256(-1);
        }
        return 0;
    }

    function _bitLength(uint256[] memory a) private pure returns (uint256) {
        for (uint256 i = a.length; i > 0; --i) {
            uint256 limb = a[i - 1];
            if (limb != 0) return (i - 1) * LIMB_BITS + _wordBitLength(limb);
        }
        return 0;
    }

    function _wordBitLength(uint256 word) private pure returns (uint256 bits) {
        for (uint256 step = LIMB_BITS; step > 0; step >>= 1) {
            if (word >> step != 0) {
                word >>= step;
                bits += step;
            }
        }
        return bits + word;
    }

    /// @dev `floor(a / 2^shift)`, which the callers guarantee fits in one word.
    function _window(uint256[] memory a, uint256 shift) private pure returns (uint256 value) {
        uint256 first = shift / LIMB_BITS;
        uint256 offset = shift % LIMB_BITS;
        uint256 length = a.length;
        uint256 secondLimbShift = LIMB_BITS - offset;
        value = a[first] >> offset;
        if (first + 1 < length) value |= a[first + 1] << secondLimbShift;
        if (first + 2 < length && offset != 0) value |= a[first + 2] << (secondLimbShift + LIMB_BITS);
    }
}
