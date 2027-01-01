// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ITransferToken} from "../relevance/ITransferToken.sol";

/// @notice Keeps tokens for contracts that account for stakes, as `StakeVault` describes.
interface IStakeVault {
    function token() external view returns (ITransferToken);
    function deposit(uint256 amount) external;
    function withdraw(address to, uint256 amount) external;
    function held(address account) external view returns (uint256);
}
