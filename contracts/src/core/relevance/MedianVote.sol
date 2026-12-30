// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {REPORT_GRID} from "../PoolTypes.sol";
import {RevealAggregate} from "./RelevanceTypes.sol";

/// @notice Exact seat-weighted median of a round's reveals, from the number of seats behind each possible report.
/// When half the seats lie on each side of a gap, the median is the midpoint of the two reports beside it. The
/// scan takes at most one step per possible report, however many votes there are.
library MedianVote {
    function emptyTally() internal pure returns (uint256[] memory seatsAt) {
        return new uint256[](REPORT_GRID + 1);
    }

    /// @notice The aggregate the same number of seats would have if its mean were the median `m`: the report sum
    /// `N m` and the square sum `sum n (k - m)^2 + N m^2`. A score read from it is `m`, and a dispersion read
    /// from it is measured around `m`.
    /// @dev Works on `2m`, an integer; `N` is even whenever `2m` is odd, so no division rounds.
    function centred(uint256[] memory seatsAt, RevealAggregate memory reveals)
        internal
        pure
        returns (RevealAggregate memory result)
    {
        uint256 seats = reveals.validSeats;
        uint256 twiceMedian = _twiceMedian(seatsAt, seats);
        result.validSeats = reveals.validSeats;
        result.weightedReportSum = seats * twiceMedian / 2;
        result.weightedSquareSum =
            reveals.weightedSquareSum + seats * twiceMedian * twiceMedian / 2 - twiceMedian * reveals.weightedReportSum;
    }

    function _twiceMedian(uint256[] memory seatsAt, uint256 seats) private pure returns (uint256) {
        uint256 lower;
        uint256 seen = seatsAt[0];
        while (2 * seen < seats) seen += seatsAt[++lower];
        uint256 upper = lower;
        if (2 * seen == seats) {
            while (seatsAt[++upper] == 0) {}
        }
        return lower + upper;
    }
}
