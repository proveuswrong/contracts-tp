// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ProtocolFixture} from "./ProtocolFixture.sol";
import {IClaimRegistry, RevisionInput} from "../../src/truthpost/ClaimRegistryApi.sol";
import {AdjudicationOutcome} from "../../src/core/challenge/IChallengeSubject.sol";
import {ICuratorStakeLedger} from "../../src/core/relevance/ICuratorStakeLedger.sol";
import {IOrdinaryRoundScheduler} from "../../src/core/relevance/IOrdinaryRoundScheduler.sol";
import {IPoolBudgetCredit} from "../../src/core/interfaces/IPoolBudgetCredit.sol";
import {IPoolBudgetLedger} from "../../src/core/relevance/IPoolBudgetLedger.sol";
import {SponsorFund} from "../../src/core/relevance/SponsorFund.sol";
import {IProtocolControls} from "../../src/core/interfaces/IProtocolControls.sol";
import {TestUtilityToken} from "../../src/dev/TestUtilityToken.sol";
import {IReleaseDirectory} from "../../src/release/IReleaseDirectory.sol";
import {DepositCaps, ISafeguards, NO_CAP, noCaps} from "../../src/release/ISafeguards.sol";
import {PermanentAddress} from "../../src/release/PermanentAddress.sol";

contract SafeguardJourneysTest is ProtocolFixture {
    uint256 private constant STOP = 7 days;
    uint256 private constant STAKE = 1 ether;
    ISafeguards private safeguards;
    IReleaseDirectory private directory;

    function setUp() public override {
        super.setUp();
        safeguards = ISafeguards(modules.safeguards);
        directory = IReleaseDirectory(modules.releaseDirectory);
    }

    function _confidence(uint256 item) private view returns (uint256 value) {
        (value,) = claims.confidence(item);
    }

    function _stop() private {
        vm.prank(releaseGuardian);
        safeguards.stop();
    }

    function _stakeAs(address curator) private {
        _prepareStake(curator, STAKE);
        vm.prank(curator);
        ICuratorStakeLedger(modules.stakeLedger).deposit(pool, STAKE);
    }

    function _prepareStake(address curator, uint256 amount) private {
        TestUtilityToken token = TestUtilityToken(modules.utilityToken);
        token.mint(curator, amount);
        vm.prank(curator);
        token.approve(modules.stakeLedger, amount);
    }

    function _expectStakeRefused(address curator, bytes4 reason) private {
        uint256 amount = 1;
        _prepareStake(curator, amount);
        vm.prank(curator);
        vm.expectRevert(reason);
        ICuratorStakeLedger(modules.stakeLedger).deposit(pool, amount);
    }

    function test_aStopFreezesEverythingButReadsAndExtendsDeadlines() public {
        uint256 leaving = post(pool);
        uint256 disputed = post(pool);
        uint256 challengeId = file(disputed, challenger);
        uint256 disputeId = challenges.dispute(challengeId).externalDisputeId;
        court.advancePhase(disputeId);
        court.advancePhase(disputeId);
        court.giveRuling(disputeId, uint256(AdjudicationOutcome.ChallengeFailed), 0);
        uint256 live = post(pool);
        uint256 ready = post(pool);
        vm.prank(author);
        claims.initiateWithdrawal(ready);
        vm.warp(block.timestamp + 1);
        vm.prank(author);
        claims.initiateWithdrawal(leaving);
        uint256 due = current(leaving).withdrawalAvailableAt;
        vm.warp(due - 1);
        vm.roll(block.number + 10);
        uint256 confidence = _confidence(live);

        _stop();
        vm.warp(block.timestamp + STOP - 1);
        vm.roll(block.number + 100);
        assertEq(safeguards.time(), due - 1);
        assertEq(_confidence(live), confidence);
        assertEq(current(leaving).author, author);
        uint256 missing = claims.claimCount() + 1;
        vm.expectRevert(IClaimRegistry.UnknownClaim.selector);
        claims.claim(missing);

        vm.expectRevert(PermanentAddress.Stopped.selector);
        claims.completeWithdrawal(ready);
        vm.expectRevert(PermanentAddress.Stopped.selector);
        court.executeRuling(disputeId);
        RevisionInput memory content = article("late");
        vm.prank(author);
        vm.expectRevert(PermanentAddress.Stopped.selector);
        claims.createClaim{value: BOND}(pool, content);

        vm.warp(block.timestamp + 1);
        assertFalse(safeguards.stopped());
        assertEq(safeguards.time(), due - 1);
        court.executeRuling(disputeId);
        assertEq(_confidence(live), confidence);
        safeguards.settleStop();
        vm.roll(block.number + 1);
        assertEq(_confidence(live), confidence + BOND);
        claims.completeWithdrawal(ready);
        vm.expectRevert(IClaimRegistry.NotReady.selector);
        claims.completeWithdrawal(leaving);
        vm.warp(block.timestamp + 1);
        claims.completeWithdrawal(leaving);
    }

    function test_theOwnerRemovesAStolenGuardianAndEndsItsStopAtOnce() public {
        _stop();
        vm.warp(block.timestamp + STOP - 1);
        _stop();
        vm.warp(block.timestamp + STOP - 1);
        assertTrue(safeguards.stopped());
        vm.prank(releaseGuardian);
        vm.expectRevert(ISafeguards.NotAllowed.selector);
        safeguards.endStop();

        address replacement = makeAddr("replacement guardian");
        vm.startPrank(releaseOwner);
        directory.setGuardian(replacement);
        safeguards.endStop();
        vm.stopPrank();
        assertFalse(safeguards.stopped());
        post(pool);

        vm.prank(releaseGuardian);
        vm.expectRevert(ISafeguards.NotAllowed.selector);
        safeguards.stop();
        vm.prank(replacement);
        safeguards.stop();
        assertTrue(safeguards.stopped());
    }

    function test_nobodyCanSettleAStopThatStillRuns() public {
        vm.expectRevert(ISafeguards.NotStopped.selector);
        safeguards.settleStop();
        _stop();
        vm.expectRevert(ISafeguards.NotStopped.selector);
        safeguards.settleStop();
        assertTrue(safeguards.stopped());
    }

    function test_aSecondStopAfterAnExpiredOneSkipsOnlyTheStoppedTime() public {
        uint256 before = safeguards.time();
        _stop();
        uint256 running = 1 days;
        vm.warp(block.timestamp + STOP + running);
        _stop();
        vm.warp(block.timestamp + 1 days);
        assertEq(safeguards.time(), before + running);
        vm.prank(releaseOwner);
        safeguards.endStop();
        vm.warp(block.timestamp + 1);
        assertEq(safeguards.time(), before + running + 1);
    }

    function test_strangersControlNothingAndOnlyARunningStopCanEnd() public {
        vm.expectRevert(ISafeguards.NotAllowed.selector);
        safeguards.pause();
        vm.expectRevert(ISafeguards.NotAllowed.selector);
        safeguards.stop();
        vm.prank(releaseOwner);
        vm.expectRevert(ISafeguards.NotStopped.selector);
        safeguards.endStop();
    }

    function test_onlyTheOwnerReplacesTheGuardian() public {
        vm.prank(releaseGuardian);
        vm.expectRevert(IReleaseDirectory.NotAllowed.selector);
        directory.setGuardian(releaseGuardian);
    }

    function test_nothingOutlivesTheEndDateAndAStopDoesNotMoveIt() public {
        uint256 end = directory.endsAt();
        uint256 stoppedFor = 2 days;
        uint256 later = end + 30 days;
        vm.warp(end - stoppedFor);
        vm.prank(releaseOwner);
        safeguards.setCaps(DepositCaps(0, 0, 0));
        vm.prank(releaseGuardian);
        safeguards.pause();
        vm.expectEmit(modules.safeguards);
        emit ISafeguards.StopStarted(block.timestamp, block.number, end);
        _stop();
        vm.warp(end - 1);
        assertTrue(safeguards.stopped());
        vm.warp(end);
        assertEq(directory.endsAt(), end);
        assertFalse(safeguards.stopped());
        assertFalse(safeguards.paused());
        assertEq(safeguards.time(), end - stoppedFor);
        post(pool);
        topUp(1);
        _stakeAs(backer);
        vm.warp(later);
        assertEq(safeguards.time(), later - stoppedFor);
        vm.startPrank(releaseOwner);
        vm.expectRevert(ISafeguards.PowerIsOver.selector);
        safeguards.stop();
        vm.expectRevert(ISafeguards.PowerIsOver.selector);
        safeguards.pause();
        vm.expectRevert(ISafeguards.PowerIsOver.selector);
        safeguards.setCaps(DepositCaps(0, 0, 0));
        vm.expectRevert(IReleaseDirectory.PowerIsOver.selector);
        directory.setGuardian(releaseOwner);
        vm.stopPrank();
        safeguards.settleStop();
        assertEq(safeguards.time(), later - stoppedFor);
    }

    function test_givingThePowerUpEndsAStop() public {
        _stop();
        vm.warp(block.timestamp + 1 days);
        uint256 frozen = safeguards.time();
        vm.prank(releaseOwner);
        directory.endPower();
        assertFalse(safeguards.stopped());
        vm.warp(block.timestamp + 1 days);
        assertEq(safeguards.time(), frozen + 1 days);
    }

    function test_aPauseRefusesNewMoneyAndRoundsButNotChallengesOrExits() public {
        uint256 item = post(pool);
        uint256 leaving = post(pool);
        _stakeAs(backer);
        IPoolBudgetLedger sponsored = IPoolBudgetLedger(modules.poolBudgetLedger);
        uint256 topUp = 1 ether;
        hoax(backer, topUp);
        sponsored.credit{value: topUp}(pool, IPoolBudgetCredit.Inflow.TopUp);
        vm.prank(releaseGuardian);
        safeguards.pause();

        RevisionInput memory content = article("late");
        uint256 increase = 1;
        vm.startPrank(author);
        vm.expectRevert(IProtocolControls.Paused.selector);
        claims.createClaim{value: BOND}(pool, content);
        vm.expectRevert(IProtocolControls.Paused.selector);
        claims.initiateBondAdjustment{value: increase}(item, BOND + increase);
        vm.stopPrank();
        vm.expectRevert(IProtocolControls.Paused.selector);
        this.sponsor(IPoolBudgetCredit.Inflow.ChallengeTax);
        vm.expectRevert(IProtocolControls.Paused.selector);
        IOrdinaryRoundScheduler(modules.ordinaryRoundScheduler).processDue(pool, 1);
        _expectStakeRefused(backer, IProtocolControls.Paused.selector);
        vm.prank(backer);
        ICuratorStakeLedger(modules.stakeLedger).withdraw(pool, STAKE);

        rule(file(item, challenger), AdjudicationOutcome.ChallengeFailed);
        withdraw(leaving);
        vm.startPrank(backer);
        sponsored.giveSponsorNotice(pool, sponsored.sponsorship(pool, backer).shares);
        skip(SponsorFund.NOTICE_SECONDS);
        assertEq(sponsored.withdrawSponsorship(pool, backer), topUp);
        vm.stopPrank();

        vm.prank(releaseGuardian);
        vm.expectRevert(ISafeguards.NotAllowed.selector);
        safeguards.unpause();
        vm.prank(releaseOwner);
        safeguards.unpause();
        post(pool);
    }

    function sponsor(IPoolBudgetCredit.Inflow inflow) external {
        IPoolBudgetCredit(modules.poolBudgetLedger).credit{value: 1}(pool, inflow);
    }

    function test_capsRefuseNewMoneyButNeverAChallenge() public {
        uint256 item = post(pool);
        _setCaps(DepositCaps(BOND, NO_CAP, STAKE));
        RevisionInput memory content = article("over the cap");
        vm.prank(author);
        vm.expectRevert(IProtocolControls.DepositCapReached.selector);
        claims.createClaim{value: BOND}(pool, content);
        vm.expectRevert(IProtocolControls.DepositCapReached.selector);
        this.sponsor(IPoolBudgetCredit.Inflow.TopUp);
        file(item, challenger);

        _stakeAs(backer);
        _expectStakeRefused(makeAddr("second curator"), IProtocolControls.DepositCapReached.selector);

        _setCaps(DepositCaps(NO_CAP, BOND - 1, NO_CAP));
        vm.prank(author);
        vm.expectRevert(IProtocolControls.BondCapExceeded.selector);
        claims.createClaim{value: BOND}(pool, content);
        vm.prank(releaseGuardian);
        vm.expectRevert(ISafeguards.NotAllowed.selector);
        safeguards.setCaps(noCaps());
    }

    function _setCaps(DepositCaps memory caps) private {
        vm.prank(releaseOwner);
        safeguards.setCaps(caps);
    }
}
