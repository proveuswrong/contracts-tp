// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {WAD, BPS} from "../core/PoolTypes.sol";
import {AdjudicationOutcome, AdjudicationSource} from "../core/challenge/IChallengeSubject.sol";
import {IPoolRegistry, ReputationParams} from "./PoolRegistryApi.sol";
import {IReputationLedger, AuthorReputationBalance} from "./ReputationLedgerApi.sol";

contract ReputationLedger is IReputationLedger {
    IPoolRegistry private immutable pools;
    address private immutable claims;
    mapping(uint256 => mapping(address => AuthorReputationBalance)) private balances;

    constructor(address poolRegistry, address claimRegistry) {
        pools = IPoolRegistry(poolRegistry);
        claims = claimRegistry;
    }

    function reputation(uint256 poolId, address author) external view returns (AuthorReputationBalance memory) {
        return _decayed(balances[poolId][author], pools.reputationParams(poolId));
    }

    function recordOutcome(
        uint256 poolId,
        address author,
        uint256 challengeId,
        AdjudicationOutcome outcome,
        AdjudicationSource source
    ) external {
        if (msg.sender != claims || outcome == AdjudicationOutcome.Unchallenged || source == AdjudicationSource.None) {
            revert InvalidResolution();
        }
        ReputationParams memory params = pools.reputationParams(poolId);
        AuthorReputationBalance memory balance = _decayed(balances[poolId][author], params);
        if (outcome == AdjudicationOutcome.Debunked) {
            balance.repWad = _scale(balance.repWad, _retained(params.authorBustSlashBps));
        } else if (source == AdjudicationSource.DDR) {
            balance.repWad += params.authorChallengeFailedRepReward * WAD;
        }
        balance.lastUpdatedAt = block.timestamp;
        balances[poolId][author] = balance;
        emit ReputationUpdated(poolId, author, challengeId, balance);
    }

    function _decayed(AuthorReputationBalance memory balance, ReputationParams memory params)
        private
        view
        returns (AuthorReputationBalance memory)
    {
        uint256 epoch = block.timestamp / params.authorReputationDecayEpochSeconds;
        uint256 elapsed = epoch - balance.lastDecayEpoch;
        uint256 factor = _retained(params.authorReputationDecayBpsPerEpoch);
        while (elapsed != 0 && balance.repWad != 0) {
            if (elapsed & 1 != 0) balance.repWad = _scale(balance.repWad, factor);
            factor = factor * factor / WAD;
            elapsed >>= 1;
        }
        balance.lastDecayEpoch = epoch;
        return balance;
    }

    function _retained(uint256 reductionBps) private pure returns (uint256) {
        return (BPS - reductionBps) * WAD / BPS;
    }

    function _scale(uint256 amount, uint256 factor) private pure returns (uint256) {
        return amount / WAD * factor + (amount % WAD) * factor / WAD;
    }
}
