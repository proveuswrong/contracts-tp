// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AccuracyFixture} from "../accuracy/AccuracyFixture.sol";
import {KlerosV2Court} from "../../src/court/KlerosV2Court.sol";
import {PoolConfig} from "../../src/truthpost/PoolRegistryApi.sol";
import {ReasonType} from "../../src/core/challenge/ChallengeManagerApi.sol";
import {DisputePhase} from "../../src/core/challenge/IArbitrator.sol";
import {OperationalState} from "../../src/truthpost/ClaimRegistryApi.sol";

/// @notice Runs against the court deployed on Arbitrum Sepolia, listed at
/// https://docs.kleros.io/reference/contracts/deployment-addresses. Skipped unless ARBITRUM_SEPOLIA_RPC_URL is set.
contract KlerosV2ForkTest is AccuracyFixture {
    address private constant KLEROS_CORE = 0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479;
    uint256 private constant GENERAL_COURT = 1;
    uint256 private constant JURORS = 3;
    uint256 private constant CLASSIC_DISPUTE_KIT = 1;
    uint256 private constant EXECUTED_DISPUTE = 280;

    function testTheDeployedCourtAcceptsADisputeAndItsAddressCanRuleOnIt() public {
        string memory url = vm.envOr("ARBITRUM_SEPOLIA_RPC_URL", string(""));
        vm.skip(bytes(url).length == 0);
        vm.createSelectFork(url);
        setUp();
        KlerosV2Court kleros = new KlerosV2Court(KLEROS_CORE, 0, address(0), address(manager));
        PoolConfig memory p = config(address(kleros));
        p.challenge.arbitratorExtraData = abi.encode(GENERAL_COURT, JURORS, CLASSIC_DISPUTE_KIT);
        uint256 item = claims.createClaim{value: BOND}(pools.createPool(p), content());
        uint256 challengeId = file(item, CHALLENGER, ReasonType.Debunking);
        uint256 externalId = manager.dispute(challengeId).externalDisputeId;
        assertGt(manager.challenge(challengeId).quote.arbitrationFeeWei, 0);
        (DisputePhase phase, uint256 round) = kleros.disputePhase(externalId);
        assertEq(uint256(phase), uint256(DisputePhase.Evidence));
        assertEq(round, 1);
        (phase,) = kleros.disputePhase(EXECUTED_DISPUTE);
        assertEq(uint256(phase), uint256(DisputePhase.Finalized));
        vm.prank(KLEROS_CORE);
        kleros.rule(externalId, DEBUNKED);
        assertEq(uint256(readClaim(item).operationalState), uint256(OperationalState.Closed));
    }
}
