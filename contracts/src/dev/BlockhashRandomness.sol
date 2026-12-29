// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ExactlyPaidRandomness} from "../randomness/ExactlyPaidRandomness.sol";

/// @notice Development-only randomness from the hash of the block of the request. It is NOT verifiable
/// randomness: the producer of the block can bias it. A value is available only while the EVM still exposes
/// that block's hash.
contract BlockhashRandomness is ExactlyPaidRandomness {
    uint256 internal constant BLOCKHASH_HISTORY = 256;

    uint256 private _requestCount;
    mapping(uint256 requestId => uint256) private _requestedAtBlock;

    function priceWei() public pure override returns (uint256) {
        return 0;
    }

    function request() external payable exactlyPaid returns (uint256 requestId) {
        requestId = ++_requestCount;
        _requestedAtBlock[requestId] = block.number;
    }

    function randomness(uint256 requestId) external view returns (bool available, bytes32 value) {
        uint256 blockNumber = _requestedAtBlock[requestId];
        bool requested = blockNumber != 0;
        bool mined = requested && blockNumber < block.number;
        bool retained = mined && block.number - blockNumber <= BLOCKHASH_HISTORY;
        if (!retained) return (false, bytes32(0));
        value = blockhash(blockNumber);
        available = value != bytes32(0);
    }
}
