// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {PoolFixture} from "./PoolFixture.sol";
import {AdjudicationOutcome, AdjudicationSource} from "../../src/core/challenge/IChallengeSubject.sol";
import {WAD} from "../../src/core/PoolTypes.sol";
import {PoolRegistry} from "../../src/truthpost/PoolRegistry.sol";
import {IReputationLedger} from "../../src/truthpost/ReputationLedgerApi.sol";
import {ReputationLedger} from "../../src/truthpost/ReputationLedger.sol";

contract ReputationLedgerTest is PoolFixture {
    PoolRegistry private pools;
    ReputationLedger private ledger;
    uint256 private poolId;
    address private constant AUTHOR = address(0xa);

    function setUp() public {
        pools = new PoolRegistry();
        poolId = pools.createPool(config(address(this)));
        ledger = new ReputationLedger(address(pools), address(this));
    }

    function testCompoundAtCalendarBoundariesBeforeSlashAndReward() public {
        uint256 epoch = pools.reputationParams(poolId).authorReputationDecayEpochSeconds;
        vm.warp(epoch - 1);
        ledger.recordOutcome(poolId, AUTHOR, 1, AdjudicationOutcome.ChallengeFailed, AdjudicationSource.DDR);
        assertEq(ledger.reputation(poolId, AUTHOR).repWad, 2 * WAD);
        assertEq(ledger.reputation(poolId, address(this)).repWad, 0);
        vm.warp(epoch);
        assertEq(ledger.reputation(poolId, AUTHOR).repWad, 1.8e18);
        uint256 debunkedAt = epoch * 3;
        vm.warp(debunkedAt);
        ledger.recordOutcome(poolId, AUTHOR, 2, AdjudicationOutcome.Debunked, AdjudicationSource.DDR);
        assertEq(ledger.reputation(poolId, AUTHOR).repWad, 1.0935e18);
        assertEq(ledger.reputation(poolId, AUTHOR).lastUpdatedAt, debunkedAt);
        ledger.recordOutcome(poolId, AUTHOR, 3, AdjudicationOutcome.ChallengeFailed, AdjudicationSource.DDR);
        assertEq(ledger.reputation(poolId, AUTHOR).repWad, 3.0935e18);
        vm.warp(epoch * 1_000_000);
        assertEq(ledger.reputation(poolId, AUTHOR).repWad, 0);
    }

    function testOnlyACourtWinEarnsReputationAndPoolsStayApart() public {
        uint256 other = pools.createPool(config(address(this)));
        ledger.recordOutcome(poolId, AUTHOR, 1, AdjudicationOutcome.ChallengeFailed, AdjudicationSource.DDR);
        ledger.recordOutcome(poolId, AUTHOR, 2, AdjudicationOutcome.ChallengeFailed, AdjudicationSource.Timeout);
        ledger.recordOutcome(other, AUTHOR, 3, AdjudicationOutcome.ChallengeFailed, AdjudicationSource.Refusal);
        assertEq(ledger.reputation(other, AUTHOR).repWad, 0);
        ledger.recordOutcome(other, AUTHOR, 4, AdjudicationOutcome.ChallengeFailed, AdjudicationSource.DDR);
        ledger.recordOutcome(poolId, AUTHOR, 5, AdjudicationOutcome.Debunked, AdjudicationSource.DDR);
        assertEq(ledger.reputation(poolId, AUTHOR).repWad, 1.5e18);
        assertEq(ledger.reputation(other, AUTHOR).repWad, 2 * WAD);
    }

    function testOnlyClaimRegistryCanRecordResolvedOutcomes() public {
        vm.prank(AUTHOR);
        vm.expectRevert(IReputationLedger.InvalidResolution.selector);
        ledger.recordOutcome(poolId, AUTHOR, 1, AdjudicationOutcome.ChallengeFailed, AdjudicationSource.DDR);
        vm.expectRevert(IReputationLedger.InvalidResolution.selector);
        ledger.recordOutcome(poolId, AUTHOR, 1, AdjudicationOutcome.Unchallenged, AdjudicationSource.None);
    }
}
