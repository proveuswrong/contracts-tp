// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice Lazy Fisher-Yates shuffle (Durstenfeld, https://doi.org/10.1145/364520.364540) over `[0, total)`. Displaced indices
/// live in transient storage under `shuffle`, so no permutation is ever materialized. A later transaction repeats the
/// earlier steps, which costs far less than storing them.
library TicketShuffle {
    /// @notice The index at `position`. Callers ask for every position in turn, from zero.
    function next(bytes32 shuffle, bytes32 seed, uint256 position, uint256 total) internal returns (uint256 index) {
        uint256 chosen = position + uint256(_hash(seed, position)) % (total - position);
        index = _read(shuffle, chosen);
        uint256 displacement = _read(shuffle, position) ^ chosen;
        bytes32 slot = _hash(shuffle, chosen);
        assembly ("memory-safe") {
            tstore(slot, displacement)
        }
    }

    function _read(bytes32 shuffle, uint256 position) private view returns (uint256 index) {
        bytes32 slot = _hash(shuffle, position);
        uint256 displacement;
        assembly ("memory-safe") {
            displacement := tload(slot)
        }
        index = position ^ displacement;
    }

    /// @dev `keccak256(abi.encode(key, position))` in scratch space: a large draw would pay more for memory than for hashes.
    function _hash(bytes32 key, uint256 position) private pure returns (bytes32 hash) {
        assembly ("memory-safe") {
            mstore(0x00, key)
            mstore(0x20, position)
            hash := keccak256(0x00, 0x40)
        }
    }
}
