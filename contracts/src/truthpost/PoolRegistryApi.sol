// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {PolicyRef, ChallengeParams, RelevanceParams} from "../core/PoolTypes.sol";
import {IPoolParams} from "../core/interfaces/IPoolParams.sol";

enum PoolStatus {
    Active,
    Deprecated
}

struct ReputationParams {
    uint16 authorReputationDecayBpsPerEpoch;
    uint64 authorReputationDecayEpochSeconds;
    uint16 authorBustSlashBps;
    uint128 authorChallengeFailedRepReward;
}

struct PoolConfig {
    string slug;
    string name;
    string topicDescription;
    bytes32 packageHash;
    PolicyRef claimTemplate;
    PolicyRef evidencePolicy;
    PolicyRef relevancePolicy;
    uint64 withdrawalCooldownSeconds;
    uint64 protocolGracePeriodSeconds;
    ChallengeParams challenge;
    RelevanceParams relevance;
    ReputationParams reputation;
    uint256 minAuthorBondWei;
}

struct Pool {
    PoolConfig config;
    address createdBy;
    uint256 createdAt;
    PoolStatus status;
    uint256 successorPoolId;
}

interface IPoolRegistry is IPoolParams {
    error UnknownPool();
    error NotPoolCreator();
    error InvalidPoolConfig();

    event PoolCreated(uint256 indexed poolId, address indexed createdBy, uint256 createdAt, PoolConfig config);
    event PoolDiscoveryChanged(uint256 indexed poolId, PoolStatus status, uint256 successorPoolId);

    function createPool(PoolConfig calldata config) external returns (uint256 poolId);
    function deprecatePool(uint256 poolId) external;
    function setSuccessor(uint256 poolId, uint256 successorPoolId) external;
    function poolCount() external view returns (uint256);
    function pool(uint256 poolId) external view returns (Pool memory);
    function reputationParams(uint256 poolId) external view returns (ReputationParams memory);
}
