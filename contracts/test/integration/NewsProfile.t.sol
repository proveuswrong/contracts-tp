// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {PoolConfig} from "../../src/truthpost/PoolRegistryApi.sol";
import {newsPool, Profile} from "../../script/NewsPool.sol";

contract NewsProfileTest is Test {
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
