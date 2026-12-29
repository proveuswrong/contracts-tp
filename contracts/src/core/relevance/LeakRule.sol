// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice When a registered leak report can be proved, and which proved one wins: the earliest registered.
library LeakRule {
    function mayProve(uint256 nowTs, uint64 proofCutoff) internal pure returns (bool) {
        return nowTs < proofCutoff;
    }

    /// @notice Sequences start at one: zero means no registration, or as a seat's best, no accepted proof.
    function isRecorded(uint64 seq) internal pure returns (bool) {
        return seq != 0;
    }

    function supersedes(uint64 registrationSeq, uint64 currentBestSeq) internal pure returns (bool) {
        return !isRecorded(currentBestSeq) || registrationSeq < currentBestSeq;
    }
}
