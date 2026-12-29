// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {PolicyRef, ChallengeParams, RelevanceParams, WAD, BPS} from "../core/PoolTypes.sol";
import {AppealMath} from "../core/appeals/AppealMath.sol";
import {RelevanceRules} from "../core/relevance/RelevanceRules.sol";
import {IPoolRegistry, PoolConfig, Pool, PoolStatus, ReputationParams} from "./PoolRegistryApi.sol";

uint128 constant APPEAL_MULTIPLIER_LOWER_BOUND_EXCLUSIVE = uint128(WAD) / 2;

contract PoolRegistry is IPoolRegistry {
    uint256 public poolCount;
    mapping(uint256 => Pool) private pools;

    function createPool(PoolConfig calldata config) external returns (uint256 poolId) {
        _validate(config);
        poolId = ++poolCount;
        Pool storage created = pools[poolId];
        created.createdBy = msg.sender;
        created.createdAt = block.timestamp;
        created.config = config;
        emit PoolCreated(poolId, msg.sender, created.createdAt, config);
    }

    function _validate(PoolConfig calldata config) private pure {
        if (
            bytes(config.slug).length == 0 || bytes(config.name).length == 0
                || bytes(config.topicDescription).length == 0 || config.packageHash == 0
                || !_valid(config.claimTemplate) || !_valid(config.evidencePolicy) || !_valid(config.relevancePolicy)
        ) revert InvalidPoolConfig();
        ChallengeParams calldata c = config.challenge;
        ReputationParams calldata a = config.reputation;
        if (
            c.challengeTaxBps > BPS || c.counterStakeAuthorSplitBps > BPS || c.ddrTimeoutSeconds == 0
                || c.arbitrator == address(0) || c.ddrProviderId == 0 || a.authorReputationDecayEpochSeconds == 0
                || a.authorReputationDecayBpsPerEpoch > BPS || a.authorBustSlashBps > BPS
                || config.withdrawalCooldownSeconds == 0 || config.protocolGracePeriodSeconds == 0
                || config.minAuthorBondWei == 0
        ) revert InvalidPoolConfig();
        RelevanceParams calldata r = config.relevance;
        if (
            r.seatSize == 0 || r.roundTargetSize == 0 || r.ethFeePerSeatWei == 0 || r.cadenceSeconds == 0
                || r.commitWindowSeconds == 0 || r.revealWindowSeconds == 0 || r.proofWindowSeconds == 0
                || r.randomnessDeadlineSeconds == 0 || r.coherenceKWad == 0 || r.epsilonSigmaWad == 0
                || r.appealAdmissionSeconds == 0 || r.appealFundingSeconds == 0 || r.minFirstContributionWei == 0
                || r.maxRandomnessFeeWei == 0
                || r.appealContributionMultiplierWad <= APPEAL_MULTIPLIER_LOWER_BOUND_EXCLUSIVE
                || !RelevanceRules.representable(r) || !AppealMath.contestCoversRandomness(r)
        ) revert InvalidPoolConfig();
    }

    function _valid(PolicyRef calldata policy) private pure returns (bool) {
        return bytes(policy.cid).length != 0 && policy.contentHash != 0;
    }

    function poolExists(uint256 poolId) public view returns (bool) {
        return pools[poolId].createdBy != address(0);
    }

    function deprecatePool(uint256 poolId) external {
        Pool storage p = _creatorPool(poolId);
        p.status = PoolStatus.Deprecated;
        emit PoolDiscoveryChanged(poolId, p.status, p.successorPoolId);
    }

    function setSuccessor(uint256 poolId, uint256 successorPoolId) external {
        Pool storage p = _creatorPool(poolId);
        p.successorPoolId = successorPoolId;
        emit PoolDiscoveryChanged(poolId, p.status, successorPoolId);
    }

    function _creatorPool(uint256 poolId) private view returns (Pool storage p) {
        p = _pool(poolId);
        if (p.createdBy != msg.sender) revert NotPoolCreator();
    }

    function _pool(uint256 poolId) private view returns (Pool storage) {
        if (!poolExists(poolId)) revert UnknownPool();
        return pools[poolId];
    }

    function pool(uint256 poolId) external view returns (Pool memory) {
        return _pool(poolId);
    }

    function challengeParams(uint256 poolId) external view returns (ChallengeParams memory) {
        return _pool(poolId).config.challenge;
    }

    function relevanceParams(uint256 poolId) external view returns (RelevanceParams memory) {
        return _pool(poolId).config.relevance;
    }

    function reputationParams(uint256 poolId) external view returns (ReputationParams memory) {
        return _pool(poolId).config.reputation;
    }
}
