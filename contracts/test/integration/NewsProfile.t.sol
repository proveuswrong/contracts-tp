// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {PoolRegistry} from "../../src/truthpost/PoolRegistry.sol";
import {PoolConfig} from "../../src/truthpost/PoolRegistryApi.sol";
import {newsPool, Profile} from "../../script/NewsPool.sol";

contract NewsProfileTest is Test {
    function test_persistedNewsProfileUsesRawRewardAndTokenUnitsAndPolicyWindows() public {
        string memory profiles = vm.readFile("../fixtures/news-profiles.json");
        string memory policy = vm.readFile("../fixtures/policy-refs.json");
        PoolRegistry registry = new PoolRegistry();
        uint256 poolId = registry.createPool(newsPool(Profile.Development, address(this)));
        PoolConfig memory actual = registry.pool(poolId).config;
        assertEq(
            actual.reputation.authorChallengeFailedRepReward,
            vm.parseJsonUint(profiles, ".parameters.authorChallengeFailedRepRewardUnits.reference")
        );
        assertEq(actual.relevance.seatSize, vm.parseJsonUint(profiles, ".parameters.seatSize.reference"));
        assertEq(actual.relevance.commitWindowSeconds, vm.parseJsonUint(policy, ".relevancePolicy.commitWindowSeconds"));
        assertEq(actual.relevance.revealWindowSeconds, vm.parseJsonUint(policy, ".relevancePolicy.revealWindowSeconds"));
        assertEq(
            actual.withdrawalCooldownSeconds,
            vm.parseJsonUint(profiles, ".parameters.withdrawalCooldownSeconds.development")
        );
    }

    function test_developmentShortensDeadlinesButPreservesPinnedPolicyAndEconomics() public view {
        PoolConfig memory referencePool = newsPool(Profile.Reference, address(this));
        PoolConfig memory development = newsPool(Profile.Development, address(this));

        assertLt(development.challenge.ddrTimeoutSeconds, referencePool.challenge.ddrTimeoutSeconds);
        assertLt(development.withdrawalCooldownSeconds, referencePool.withdrawalCooldownSeconds);
        assertLt(development.protocolGracePeriodSeconds, referencePool.protocolGracePeriodSeconds);
        assertLt(development.relevance.cadenceSeconds, referencePool.relevance.cadenceSeconds);
        assertLt(development.relevance.proofWindowSeconds, referencePool.relevance.proofWindowSeconds);
        assertLt(development.relevance.appealAdmissionSeconds, referencePool.relevance.appealAdmissionSeconds);
        assertLt(development.relevance.appealFundingSeconds, referencePool.relevance.appealFundingSeconds);

        development.challenge.ddrTimeoutSeconds = referencePool.challenge.ddrTimeoutSeconds;
        development.withdrawalCooldownSeconds = referencePool.withdrawalCooldownSeconds;
        development.protocolGracePeriodSeconds = referencePool.protocolGracePeriodSeconds;
        development.relevance.cadenceSeconds = referencePool.relevance.cadenceSeconds;
        development.relevance.proofWindowSeconds = referencePool.relevance.proofWindowSeconds;
        development.relevance.appealAdmissionSeconds = referencePool.relevance.appealAdmissionSeconds;
        development.relevance.appealFundingSeconds = referencePool.relevance.appealFundingSeconds;
        assertEq(abi.encode(development), abi.encode(referencePool));
    }
}
