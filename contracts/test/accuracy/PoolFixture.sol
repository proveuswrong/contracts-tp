// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {PoolConfig, ReputationParams} from "../../src/truthpost/PoolRegistryApi.sol";
import {PolicyRef, ChallengeParams, RelevanceParams, WAD} from "../../src/core/PoolTypes.sol";

abstract contract PoolFixture is Test {
    uint256 internal constant MIN_BOND = 3;

    function config(address arbitrator) internal pure returns (PoolConfig memory p) {
        p.slug = "science";
        p.name = "Science";
        p.topicDescription = "Experiments";
        p.packageHash = sha256("bundle");
        p.claimTemplate = PolicyRef(3, sha256("template"), "template");
        p.evidencePolicy = PolicyRef(2, sha256("evidence"), "evidence");
        p.relevancePolicy = PolicyRef(7, sha256("rubric"), "rubric");
        p.withdrawalCooldownSeconds = 3 days;
        p.protocolGracePeriodSeconds = 2 days;
        p.challenge = ChallengeParams(101, 200, 7500, 42 days, arbitrator, hex"abcd", sha256("provider"));
        p.relevance = RelevanceParams(
            10, 5, 1 days, 2 hours, 1 hours, 3 hours, 60, uint128(WAD), 1, 3, 7, 1 days, 2 days, uint128(WAD), 1, 1
        );
        p.minAuthorBondWei = MIN_BOND;
        p.reputation = ReputationParams(1000, 5 days, 2500, 2);
    }
}
