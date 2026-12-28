// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ChallengeParams, RelevanceParams} from "../PoolTypes.sol";

/// @notice The pool parameters the shared mechanism reads from an application's registry; fixed at pool creation.
interface IPoolParams {
    function poolExists(uint256 poolId) external view returns (bool);

    function challengeParams(uint256 poolId) external view returns (ChallengeParams memory);

    function relevanceParams(uint256 poolId) external view returns (RelevanceParams memory);
}
