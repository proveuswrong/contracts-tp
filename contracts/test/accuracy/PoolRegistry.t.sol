// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {PoolFixture} from "./PoolFixture.sol";
import {IPoolRegistry, PoolConfig, Pool, PoolStatus} from "../../src/truthpost/PoolRegistryApi.sol";
import {PoolRegistry, APPEAL_MULTIPLIER_LOWER_BOUND_EXCLUSIVE} from "../../src/truthpost/PoolRegistry.sol";
import {BPS} from "../../src/core/PoolTypes.sol";
import {AppealMath} from "../../src/core/appeals/AppealMath.sol";
import {TAX_BPS} from "../../src/core/interfaces/ICuratorTax.sol";
import {RelevanceRules} from "../../src/core/relevance/RelevanceRules.sol";

contract PoolRegistryTest is PoolFixture {
    PoolRegistry private pools;

    function setUp() public {
        pools = new PoolRegistry();
    }

    function testFuzzDiscoveryNeverMutatesThePolicyPackage(uint16 tax, address creator) public {
        vm.assume(creator != address(0));
        PoolConfig memory p = config(address(this));
        p.challenge.challengeTaxBps = uint16(bound(tax, 0, BPS));
        uint256 successor = pools.createPool(p);
        p.relevance.appealContributionMultiplierWad = APPEAL_MULTIPLIER_LOWER_BOUND_EXCLUSIVE + 1;
        p.relevance.ethFeePerSeatWei = 1 ether;
        vm.startPrank(creator);
        uint256 id = pools.createPool(p);
        assertNotEq(id, successor);
        assertTrue(pools.poolExists(id));
        Pool memory beforeChange = pools.pool(id);
        assertEq(beforeChange.createdBy, creator);
        assertEq(beforeChange.createdAt, block.timestamp);
        assertEq(uint256(beforeChange.status), uint256(PoolStatus.Active));
        pools.setSuccessor(id, successor);
        pools.deprecatePool(id);
        vm.stopPrank();
        Pool memory afterChange = pools.pool(id);
        assertEq(afterChange.successorPoolId, successor);
        assertEq(uint256(afterChange.status), uint256(PoolStatus.Deprecated));
        assertEq(abi.encode(afterChange.config), abi.encode(p));
        assertEq(abi.encode(pools.challengeParams(id)), abi.encode(p.challenge));
        assertEq(abi.encode(pools.relevanceParams(id)), abi.encode(p.relevance));
        assertEq(abi.encode(pools.reputationParams(id)), abi.encode(p.reputation));
    }

    function testCreatorOnlyAndUnknownPool() public {
        vm.expectRevert(IPoolRegistry.UnknownPool.selector);
        pools.pool(1);
        uint256 id = pools.createPool(config(address(this)));
        vm.startPrank(address(23));
        vm.expectRevert(IPoolRegistry.NotPoolCreator.selector);
        pools.deprecatePool(id);
        vm.expectRevert(IPoolRegistry.NotPoolCreator.selector);
        pools.setSuccessor(id, 0);
    }

    function testRejectFirstUnrepresentableOrdinaryBudget() public {
        PoolConfig memory p = config(address(this));
        p.relevance.roundTargetSize = 2;
        p.relevance.ethFeePerSeatWei = type(uint256).max / (BPS + TAX_BPS) * BPS / p.relevance.roundTargetSize;
        p.relevance.maxRandomnessFeeWei =
            uint128(type(uint256).max - RelevanceRules.ordinaryReservationWei(p.relevance, 0));
        uint256 poolId = pools.createPool(p);
        assertEq(pools.relevanceParams(poolId).ethFeePerSeatWei, p.relevance.ethFeePerSeatWei);
        ++p.relevance.maxRandomnessFeeWei;
        _invalid(p);
        p.relevance.roundTargetSize = 0;
        _invalid(p);
    }

    function testRejectOverflowingRelevanceTimetables() public {
        PoolConfig memory p = config(address(this));
        p.relevance.cadenceSeconds =
            RelevanceRules.MAX_DURATION_SECONDS - p.relevance.appealAdmissionSeconds - p.relevance.appealFundingSeconds;
        uint256 poolId = pools.createPool(p);
        assertEq(pools.relevanceParams(poolId).cadenceSeconds, p.relevance.cadenceSeconds);
        ++p.relevance.cadenceSeconds;
        _invalid(p);
        p = config(address(this));
        p.relevance.appealFundingSeconds = type(uint64).max;
        _invalid(p);
        p = config(address(this));
        p.relevance.proofWindowSeconds = type(uint64).max;
        _invalid(p);
        p = config(address(this));
        p.relevance.randomnessDeadlineSeconds = type(uint64).max;
        _invalid(p);
    }

    function testRejectInvalidBoundaryParameters() public {
        PoolConfig memory p = config(address(this));
        p.relevance.appealContributionMultiplierWad = APPEAL_MULTIPLIER_LOWER_BOUND_EXCLUSIVE;
        _invalid(p);
        p = config(address(this));
        p.challenge.challengeTaxBps = uint16(BPS + 1);
        _invalid(p);
        p = config(address(this));
        p.relevance.seatSize = 0;
        _invalid(p);
        p = config(address(this));
        p.relevance.ethFeePerSeatWei = 0;
        _invalid(p);
        p = config(address(this));
        p.relevance.proofWindowSeconds = 0;
        _invalid(p);
        p = config(address(this));
        p.reputation.authorBustSlashBps = uint16(BPS + 1);
        _invalid(p);
        p = config(address(this));
        p.evidencePolicy.cid = "";
        _invalid(p);
    }

    function _invalid(PoolConfig memory p) private {
        vm.expectRevert(IPoolRegistry.InvalidPoolConfig.selector);
        pools.createPool(p);
    }

    function testRejectZeroCoherenceDispersionAppealDurationsAndMinimums() public {
        PoolConfig memory p = config(address(this));
        p.relevance.epsilonSigmaWad = 0;
        _invalid(p);
        p = config(address(this));
        p.relevance.coherenceKWad = 0;
        _invalid(p);
        p = config(address(this));
        p.relevance.appealAdmissionSeconds = 0;
        _invalid(p);
        p = config(address(this));
        p.relevance.appealFundingSeconds = 0;
        _invalid(p);
        p = config(address(this));
        p.relevance.minFirstContributionWei = 0;
        _invalid(p);
        p = config(address(this));
        p.minAuthorBondWei = 0;
        _invalid(p);
    }

    function testTheRandomnessCeilingIsWhatAnAppealCanPayUntilItsLastDraw() public {
        PoolConfig memory p = config(address(this));
        p.relevance.maxRandomnessFeeWei = 0;
        _invalid(p);
        uint256 appealSeatFees = AppealMath.seatsToReview(p.relevance.roundTargetSize) * p.relevance.ethFeePerSeatWei;
        uint256 leftFromTwoContributions = AppealMath.CONTESTED_POSITION_COUNT * appealSeatFees - appealSeatFees;
        p.relevance.maxRandomnessFeeWei = uint128(leftFromTwoContributions / RelevanceRules.MAX_FAILED_DRAWS);
        pools.createPool(p);
        ++p.relevance.maxRandomnessFeeWei;
        _invalid(p);
    }
}
