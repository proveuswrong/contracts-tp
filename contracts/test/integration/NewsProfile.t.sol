// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {PoolRegistry} from "../../src/truthpost/PoolRegistry.sol";
import {PoolConfig} from "../../src/truthpost/PoolRegistryApi.sol";
import {CourtChoice, newsPool, Profile, TestNetworkPool, testNetworkPool} from "../../script/NewsPool.sol";

contract NewsProfileTest is Test {
    uint256 private constant AMOUNT_SCALE = 100;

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

    function test_developmentShortensWaitsButPreservesEconomicsAndTheOtherPolicies() public view {
        PoolConfig memory referencePool = newsPool(Profile.Reference, address(this));
        PoolConfig memory development = newsPool(Profile.Development, address(this));

        assertLt(development.challenge.ddrTimeoutSeconds, referencePool.challenge.ddrTimeoutSeconds);
        assertLt(development.withdrawalCooldownSeconds, referencePool.withdrawalCooldownSeconds);
        assertLt(development.protocolGracePeriodSeconds, referencePool.protocolGracePeriodSeconds);
        assertLt(development.relevance.cadenceSeconds, referencePool.relevance.cadenceSeconds);
        assertLt(development.relevance.commitWindowSeconds, referencePool.relevance.commitWindowSeconds);
        assertLt(development.relevance.revealWindowSeconds, referencePool.relevance.revealWindowSeconds);
        assertLt(development.relevance.proofWindowSeconds, referencePool.relevance.proofWindowSeconds);
        assertLt(development.relevance.appealAdmissionSeconds, referencePool.relevance.appealAdmissionSeconds);
        assertLt(development.relevance.appealFundingSeconds, referencePool.relevance.appealFundingSeconds);

        development.challenge.ddrTimeoutSeconds = referencePool.challenge.ddrTimeoutSeconds;
        development.withdrawalCooldownSeconds = referencePool.withdrawalCooldownSeconds;
        development.protocolGracePeriodSeconds = referencePool.protocolGracePeriodSeconds;
        development.relevance.cadenceSeconds = referencePool.relevance.cadenceSeconds;
        development.relevance.commitWindowSeconds = referencePool.relevance.commitWindowSeconds;
        development.relevance.revealWindowSeconds = referencePool.relevance.revealWindowSeconds;
        assertNotEq(development.relevancePolicy.contentHash, referencePool.relevancePolicy.contentHash);
        assertNotEq(development.packageHash, referencePool.packageHash);
        development.relevancePolicy = referencePool.relevancePolicy;
        development.packageHash = referencePool.packageHash;
        development.relevance.proofWindowSeconds = referencePool.relevance.proofWindowSeconds;
        development.relevance.appealAdmissionSeconds = referencePool.relevance.appealAdmissionSeconds;
        development.relevance.appealFundingSeconds = referencePool.relevance.appealFundingSeconds;
        assertEq(abi.encode(development), abi.encode(referencePool));
    }

    /// Default Truth Post News Pool table of the blueprint and the provisional defaults of the foundational paper.
    function test_referenceProfileCarriesTheSpecifiedDefaults() public view {
        PoolConfig memory p = newsPool(Profile.Reference, address(this));
        assertEq(p.withdrawalCooldownSeconds, 7 days);
        assertEq(p.protocolGracePeriodSeconds, 604_800);
        assertEq(p.challenge.ddrTimeoutSeconds, 365 days);
        assertEq(p.minAuthorBondWei, 0.1 ether);
        assertEq(p.challenge.minChallengeStakeWei, 0.0125 ether);
        assertEq(p.challenge.challengeTaxBps, 50);
        assertEq(p.challenge.counterStakeAuthorSplitBps, 8000);
        assertEq(p.relevance.seatSize, 0.1e18);
        assertEq(p.relevance.roundTargetSize, 15);
        assertEq(p.relevance.cadenceSeconds, 1 weeks);
        assertEq(p.relevance.coherenceKWad, 1.25e18);
        assertEq(p.relevance.epsilonSigmaWad, 0.02e18);
        assertEq(p.relevance.leakSlashMultiplier, 3);
        assertEq(p.relevance.ethFeePerSeatWei, 0.005 ether);
        assertEq(p.relevance.commitWindowSeconds, 24 hours);
        assertEq(p.relevance.revealWindowSeconds, 24 hours);
        assertEq(p.relevance.proofWindowSeconds, 48 hours);
        assertEq(p.relevance.appealAdmissionSeconds, 72 hours);
        assertEq(p.relevance.appealFundingSeconds, 72 hours);
        assertEq(p.relevance.appealContributionMultiplierWad, 2e18);
        assertEq(p.relevance.minFirstContributionWei, 0.01 ether);
        assertEq(p.reputation.authorReputationDecayBpsPerEpoch, 100);
        assertEq(p.reputation.authorReputationDecayEpochSeconds, 30 days);
        assertEq(p.reputation.authorBustSlashBps, 5000);
    }

    function test_testNetworkPoolsShrinkOnlyAmountsWaitsAndTheFastJury() public {
        PoolRegistry registry = new PoolRegistry();
        CourtChoice memory choice = CourtChoice(address(this), "court", keccak256("provider"));
        PoolConfig memory fast = testNetworkPool(TestNetworkPool.Fast, choice);
        PoolConfig memory paced = testNetworkPool(TestNetworkPool.KlerosPace, choice);
        registry.createPool(fast);
        registry.createPool(paced);
        PoolConfig memory standard = newsPool(Profile.Reference, address(this));
        assertEq(paced.minAuthorBondWei * AMOUNT_SCALE, standard.minAuthorBondWei);
        assertEq(paced.challenge.minChallengeStakeWei * AMOUNT_SCALE, standard.challenge.minChallengeStakeWei);
        assertEq(paced.relevance.ethFeePerSeatWei * AMOUNT_SCALE, standard.relevance.ethFeePerSeatWei);
        assertEq(paced.relevance.minFirstContributionWei * AMOUNT_SCALE, standard.relevance.minFirstContributionWei);
        assertEq(paced.relevance.roundTargetSize, standard.relevance.roundTargetSize);
        assertEq(paced.withdrawalCooldownSeconds, 1 days);
        assertEq(fast.minAuthorBondWei, paced.minAuthorBondWei);
        assertEq(fast.relevance.roundTargetSize, 5);
        assertEq(fast.withdrawalCooldownSeconds, 10 minutes);
        assertEq(fast.relevance.commitWindowSeconds, 10 minutes);
        assertEq(fast.relevance.proofWindowSeconds, 5 minutes);
        assertEq(fast.challenge.arbitratorExtraData, "court");
        assertEq(fast.relevance.coherenceKWad, standard.relevance.coherenceKWad);
        assertEq(fast.challenge.challengeTaxBps, standard.challenge.challengeTaxBps);
    }
}
