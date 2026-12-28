// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {REPORT_GRID, WAD} from "../PoolTypes.sol";
import {RevealAggregate} from "./RelevanceTypes.sol";

/// @notice Exact integer evaluation of the coherence band and distance penalty against a reference ruling.
/// With seat counts `n`, reports `k` in thousandths and reference aggregate `(N, A, B)`, the normalized
/// distance is `|kN - A| / sqrt(NB - A^2)` (seat size cancels), and the floored dispersion branch is
/// `|kN - A| * 1e18 / (1000 N epsilon)`. Callers guarantee `N < 2^32` and weights below `2^96`, which keeps
/// every product inside 512 bits and every quotient inside 256.
library CoherenceMath {
    uint256 internal constant WAD_SQUARED = WAD * WAD;
    uint256 internal constant FULL_SLASH_RATIO = 2;

    struct Assessment {
        bool coherent;
        uint256 assessed;
    }

    /// @return result `coherent` iff `|v - mu*| <= K max(sigma*, epsilon)`; `assessed = min(w, floor(p w))`.
    function assess(
        uint256 weight,
        uint16 reportThousandths,
        RevealAggregate memory ref,
        uint256 coherenceKWad,
        uint256 epsilonSigmaWad
    ) internal pure returns (Assessment memory result) {
        uint256 seats = ref.validSeats;
        uint256 scaledReport = uint256(reportThousandths) * seats;
        uint256 distance = scaledReport > ref.weightedReportSum
            ? scaledReport - ref.weightedReportSum
            : ref.weightedReportSum - scaledReport;
        uint256 dispersionNumerator = seats * ref.weightedSquareSum - ref.weightedReportSum * ref.weightedReportSum;
        uint256 floorScale = REPORT_GRID * seats * epsilonSigmaWad;

        if (_lessThan512(dispersionNumerator, WAD_SQUARED, floorScale, floorScale)) {
            return
                _assessAgainstFloor(
                    weight, distance * WAD_SQUARED, REPORT_GRID * seats * coherenceKWad, epsilonSigmaWad
                );
        }
        return _assessAgainstDispersion(weight, distance * WAD, coherenceKWad, dispersionNumerator);
    }

    /// Ratio `rho = scaledDistance / (kScale * epsilon)`.
    function _assessAgainstFloor(uint256 weight, uint256 scaledDistance, uint256 kScale, uint256 epsilonWad)
        private
        pure
        returns (Assessment memory)
    {
        if (!_lessThan512(kScale, epsilonWad, scaledDistance, 1)) return Assessment(true, 0);
        if (!_lessThan512(scaledDistance, 1, kScale * FULL_SLASH_RATIO, epsilonWad)) return Assessment(false, weight);
        uint256 bandWidth = kScale * epsilonWad;
        return Assessment(false, mulDiv(weight, scaledDistance, bandWidth) - weight);
    }

    /// Ratio `rho = scaledDistance / (K sqrt(dispersionNumerator))`, compared on squares.
    function _assessAgainstDispersion(
        uint256 weight,
        uint256 scaledDistance,
        uint256 coherenceKWad,
        uint256 dispersionNumerator
    ) private pure returns (Assessment memory) {
        uint256 kSquared = coherenceKWad * coherenceKWad;
        uint256 distanceSquared = scaledDistance * scaledDistance;
        if (!_lessThan512(kSquared, dispersionNumerator, distanceSquared, 1)) return Assessment(true, 0);
        if (!_lessThan512(distanceSquared, 1, kSquared, dispersionNumerator * FULL_SLASH_RATIO * FULL_SLASH_RATIO)) {
            return Assessment(false, weight);
        }
        uint256 bandWidthSquared = kSquared * dispersionNumerator;
        uint256 scaledWeight = sqrt(mulDiv(weight * weight, distanceSquared, bandWidthSquared));
        return Assessment(false, scaledWeight - weight);
    }

    /// @dev `a * b < c * d` over full 512-bit products.
    function _lessThan512(uint256 a, uint256 b, uint256 c, uint256 d) private pure returns (bool) {
        (uint256 leftHigh, uint256 leftLow) = mul512(a, b);
        (uint256 rightHigh, uint256 rightLow) = mul512(c, d);
        return leftHigh < rightHigh || (leftHigh == rightHigh && leftLow < rightLow);
    }

    function mul512(uint256 a, uint256 b) internal pure returns (uint256 high, uint256 low) {
        assembly ("memory-safe") {
            let mm := mulmod(a, b, not(0))
            low := mul(a, b)
            high := sub(sub(mm, low), lt(mm, low))
        }
    }

    /// @notice `floor(a * b / denominator)` with a 512-bit intermediate; reverts if `denominator` is zero or the result
    /// exceeds 256 bits.
    /// @dev Full-precision multiply-divide after https://xn--2-umb.com/21/muldiv/ (Remco Bloemen, MIT).
    function mulDiv(uint256 a, uint256 b, uint256 denominator) internal pure returns (uint256 result) {
        (uint256 high, uint256 low) = mul512(a, b);
        if (high == 0) return low / denominator;
        require(denominator > high, "mulDiv overflow");
        assembly ("memory-safe") {
            let remainder := mulmod(a, b, denominator)
            high := sub(high, gt(remainder, low))
            low := sub(low, remainder)
            let twos := and(denominator, sub(0, denominator))
            denominator := div(denominator, twos)
            low := div(low, twos)
            twos := add(div(sub(0, twos), twos), 1)
            low := or(low, mul(high, twos))
            let inverse := xor(mul(3, denominator), 2)
            inverse := mul(inverse, sub(2, mul(denominator, inverse)))
            inverse := mul(inverse, sub(2, mul(denominator, inverse)))
            inverse := mul(inverse, sub(2, mul(denominator, inverse)))
            inverse := mul(inverse, sub(2, mul(denominator, inverse)))
            inverse := mul(inverse, sub(2, mul(denominator, inverse)))
            inverse := mul(inverse, sub(2, mul(denominator, inverse)))
            result := mul(low, inverse)
        }
    }

    /// @notice Integer square root, `floor(sqrt(x))`.
    function sqrt(uint256 x) internal pure returns (uint256 root) {
        root = x;
        uint256 next = x / 2 + (x & 1);
        while (next < root) {
            root = next;
            next = (x / next + next) / 2;
        }
    }
}
