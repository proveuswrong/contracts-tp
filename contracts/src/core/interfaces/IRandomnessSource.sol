// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

interface IRandomnessSource {
    error WrongPayment();

    /// @notice What `request` costs in the current transaction, whose gas price can matter.
    function priceWei() external view returns (uint256);
    /// @notice Takes exactly `priceWei()` for a value nobody can know yet.
    function request() external payable returns (uint256 requestId);
    function randomness(uint256 requestId) external view returns (bool available, bytes32 value);
}

interface IRandomnessBuyer {
    /// @notice Only for the relevance engine. `account` is a jury at the pool budget and a level at the appeals.
    function buyRandomness(uint256 account, IRandomnessSource source, uint256 priceWei)
        external
        returns (uint256 requestId);
}
