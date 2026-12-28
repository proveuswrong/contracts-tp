// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IRandomnessSource} from "../core/interfaces/IRandomnessSource.sol";

/// @notice Development-only randomness from block hashes. It is NOT verifiable randomness: the producer of
/// the block can bias it. A value is available only while the EVM still exposes that block's hash.
contract BlockhashRandomness is IRandomnessSource {
    uint256 internal constant BLOCKHASH_HISTORY = 256;

    function randomness(uint256 blockNumber) external view returns (bool available, bytes32 value) {
        bool mined = blockNumber < block.number;
        bool retained = mined && block.number - blockNumber <= BLOCKHASH_HISTORY;
        if (!retained) return (false, bytes32(0));
        value = blockhash(blockNumber);
        available = value != bytes32(0);
    }
}
