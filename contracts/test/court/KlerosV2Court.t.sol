// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {AccuracyFixture} from "../accuracy/AccuracyFixture.sol";
import {KlerosCoreDouble} from "./KlerosCoreDouble.sol";
import {KlerosV2Court} from "../../src/court/KlerosV2Court.sol";
import {IArbitrableV2, IKlerosCore} from "../../src/court/IKlerosV2.sol";
import {AccuracyDispute, ReasonType} from "../../src/core/challenge/ChallengeManagerApi.sol";
import {DisputePhase} from "../../src/core/challenge/IArbitrator.sol";
import {AdjudicationSource, BINARY_RULINGS} from "../../src/core/challenge/IChallengeSubject.sol";
import {Claim, OperationalState} from "../../src/truthpost/ClaimRegistryApi.sol";

contract KlerosV2CourtTest is AccuracyFixture {
    uint256 private constant TEMPLATE = 41;
    KlerosCoreDouble private core;
    KlerosV2Court private kleros;
    uint256 private klerosPool;
    uint256 private item;
    uint256 private challengeId;
    uint256 private externalId;

    function openDispute() private {
        core = new KlerosCoreDouble();
        kleros = new KlerosV2Court(address(core), TEMPLATE, address(0), address(manager));
        klerosPool = pools.createPool(config(address(kleros)));
        item = claims.createClaim{value: BOND}(klerosPool, content());
        vm.expectEmit(true, false, false, true, address(kleros));
        emit IArbitrableV2.DisputeRequest(address(core), 0, TEMPLATE);
        challengeId = file(item, CHALLENGER, ReasonType.Debunking);
        externalId = manager.dispute(challengeId).externalDisputeId;
    }

    function assertPhase(DisputePhase phase, uint256 round, uint256 appealDeadline) private view {
        AccuracyDispute memory d = manager.dispute(challengeId);
        assertEq(uint256(d.phase), uint256(phase));
        assertEq(d.currentRound, round);
        assertEq(d.appealDeadline, appealDeadline);
    }

    function testAChallengeFollowsItsKlerosDisputeFromFeeToRuling() public {
        openDispute();
        assertEq(address(core).balance, core.FEE());
        (uint256 choices, bytes memory extraData) = core.request(externalId);
        assertEq(choices, BINARY_RULINGS);
        assertEq(extraData, pools.challengeParams(klerosPool).arbitratorExtraData);
        assertPhase(DisputePhase.Evidence, 1, 0);
        core.setPeriod(externalId, IKlerosCore.Period.Commit, 0);
        assertPhase(DisputePhase.Commit, 1, 0);
        core.setPeriod(externalId, IKlerosCore.Period.Vote, 0);
        assertPhase(DisputePhase.Reveal, 1, 0);
        uint256 appealEnd = block.timestamp + 1 days;
        core.setPeriod(externalId, IKlerosCore.Period.Appeal, appealEnd);
        assertPhase(DisputePhase.Appeal, 1, appealEnd);
        core.openAppealRound(externalId);
        assertPhase(DisputePhase.Evidence, 2, 0);
        core.setPeriod(externalId, IKlerosCore.Period.Execution, 0);
        assertPhase(DisputePhase.Executable, 2, 0);
        core.executeRuling(externalId, DEBUNKED);
        assertPhase(DisputePhase.Finalized, 2, 0);
        (DisputePhase atTheCourt,) = kleros.disputePhase(externalId);
        assertEq(uint256(atTheCourt), uint256(DisputePhase.Finalized));
        Claim memory c = readClaim(item);
        assertEq(uint256(c.operationalState), uint256(OperationalState.Closed));
        assertEq(uint256(c.adjudicationSource), uint256(AdjudicationSource.DDR));
    }

    function testATieAtKlerosFailsTheChallengeAsARefusal() public {
        openDispute();
        core.executeRuling(externalId, REFUSED);
        assertEq(uint256(readClaim(item).operationalState), uint256(OperationalState.Live));
        assertEq(uint256(readClaim(item).adjudicationSource), uint256(AdjudicationSource.Refusal));
        assertEq(manager.creditOf(CHALLENGER), manager.challenge(challengeId).quote.counterStakeWei);
    }

    function testOnlyKlerosCanDeliverARuling() public {
        openDispute();
        vm.expectRevert(KlerosV2Court.NotTheCourt.selector);
        kleros.rule(externalId, DEBUNKED);
    }

    function testOnlyItsChallengeManagerCanOpenADispute() public {
        openDispute();
        uint256 fee = core.FEE();
        vm.expectRevert(KlerosV2Court.NotTheRequester.selector);
        kleros.createDispute{value: fee}(BINARY_RULINGS, "");
    }
}
