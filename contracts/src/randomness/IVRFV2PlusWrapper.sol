// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice The part of Chainlink's direct funding contract used here, documented at
/// https://docs.chain.link/vrf/v2-5/overview/direct-funding.
interface IVRFV2PlusWrapper {
    function calculateRequestPriceNative(uint32 callbackGasLimit, uint32 numWords) external view returns (uint256);
    function requestRandomWordsInNative(
        uint32 callbackGasLimit,
        uint16 requestConfirmations,
        uint32 numWords,
        bytes calldata extraArgs
    ) external payable returns (uint256 requestId);
}
