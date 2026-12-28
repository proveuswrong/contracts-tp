// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

interface IRandomnessSource {
    function randomness(uint256 blockNumber) external view returns (bool available, bytes32 value);
}
