// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice Provisional reading of the paper's leak-report rule (O-5): register strictly before the reveal deadline
/// and the first included disclosure, prove strictly before the proof cutoff, earliest registration wins. A
/// reveal seen in the mempool can therefore be front-run.
library ProvisionalLeakRule {
    function mayRegister(uint256 nowTs, uint64 revealDeadline, bool openingDisclosed) internal pure returns (bool) {
        return nowTs < revealDeadline && !openingDisclosed;
    }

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
