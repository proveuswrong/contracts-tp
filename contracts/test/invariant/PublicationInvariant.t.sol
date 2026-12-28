// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {StatefulProtocol} from "./StatefulProtocol.sol";
import {ProtocolFixture} from "../integration/ProtocolFixture.sol";
import {MockArbitrator} from "../../src/dev/MockArbitrator.sol";
import {WAD} from "../../src/core/PoolTypes.sol";
import {AdjudicationOutcome} from "../../src/core/challenge/IChallengeSubject.sol";
import {
    Challenge,
    ChallengeQueue,
    ChallengeStatus,
    filingCost,
    EvidenceRef,
    ReasonType,
    IChallengeManager
} from "../../src/core/challenge/ChallengeManagerApi.sol";
import {Claim, OperationalState, Revision, ConfidenceAccrualState} from "../../src/truthpost/ClaimRegistryApi.sol";

contract PublicationInvariant is ProtocolFixture, StatefulProtocol {
    struct Filing {
        uint32 revision;
        string manifest;
        uint256 bond;
    }

    enum Action {
        Amend,
        File,
        Queue,
        Adjust,
        Defend,
        Debunk,
        Cancel,
        Withdraw,
        Collect,
        Reprice
    }

    uint256 private constant FEE_LEVELS = 3;
    uint256 private baseFee;
    uint256 private item;
    uint256 private otherPool;
    uint256 private independent;
    uint256 private totalServiceInflow;
    uint256 private totalCourtFees;
    uint256 private defenses;
    mapping(uint256 => Filing) private filing;
    mapping(uint256 => uint256) private frozen;
    mapping(uint256 => OperationalState) private terminal;

    function setUp() public override {
        super.setUp();
        targetSteps();
        baseFee = courtFee();
        vm.prank(backer);
        otherPool = pools.createPool(config);
        independent = post(otherPool);
        pools.setSuccessor(pool, otherPool);
        uint256 historical = post(pool);
        vm.roll(vm.getBlockNumber() + 1);
        withdraw(historical);
        rememberExit(historical);
        item = post(pool);
        vm.prank(author);
        claims.initiateAmendment(item);
        filePinned(challenger);
        filePinned(backer);
    }

    function act(uint8 operation, uint16 magnitude) external override {
        Action action = Action(operation % (uint8(type(Action).max) + 1));
        advanceTime(magnitude);
        Claim memory c = current(item);
        if (action == Action.Reprice) {
            uint256 fee = baseFee * (1 + magnitude % FEE_LEVELS);
            vm.etch(address(court), address(new MockArbitrator(fee)).code);
        } else if (action == Action.Collect) {
            collect(magnitude % BINARY_CHOICES == 0 ? author : challenger);
        } else if (c.operationalState == OperationalState.Challenged) {
            disputeAction(action);
        } else if (c.operationalState == OperationalState.PendingEdit) {
            if (action == Action.File) {
                filePinned(challenger);
            } else {
                vm.prank(author);
                claims.finalizeAmendment(item, article(vm.toString(magnitude)));
            }
        } else if (c.operationalState == OperationalState.WithdrawPending) {
            if (vm.getBlockTimestamp() >= c.withdrawalAvailableAt) {
                vm.expectRevert();
                challenges.quoteChallenge(item);
                vm.prank(author);
                claims.completeWithdrawal(item);
                rememberExit(item);
            } else if (action == Action.File) {
                filePinned(challenger);
            }
        } else if (terminal[item] != OperationalState.Draft) {
            item = post(pool);
        } else if (action == Action.Adjust) {
            vm.prank(author);
            claims.initiateBondAdjustment(item, c.authorBondWei / 2);
            filePinned(challenger);
        } else if (action == Action.Amend) {
            vm.prank(author);
            claims.initiateAmendment(item);
        } else if (action == Action.Withdraw) {
            vm.prank(author);
            claims.initiateWithdrawal(item);
        } else {
            filePinned(challenger);
        }
    }

    function advanceTime(uint16 elapsed) private {
        (uint256 beforeValue, ConfidenceAccrualState state) = claims.confidence(item);
        uint256 growth = state == ConfidenceAccrualState.Accruing ? current(item).authorBondWei : 0;
        vm.roll(vm.getBlockNumber() + 1);
        vm.warp(vm.getBlockTimestamp() + elapsed);
        (uint256 afterValue,) = claims.confidence(item);
        assertEq(afterValue, beforeValue + growth, "Incorrect bond-block accrual");
    }

    function filePinned(address party) private {
        Claim memory c = current(item);
        Revision memory revision = claims.revision(item, c.currentRevision);
        uint256 payment = filingCost(challenges.quoteChallenge(item));
        EvidenceRef memory evidence = EvidenceRef("evidence", sha256("record"));
        vm.prank(party);
        vm.expectRevert();
        challenges.fileChallenge{value: payment}(item, ReasonType.Debunking, "", evidence);
        uint256 id = file(item, party);
        filing[id] = Filing(c.currentRevision, revision.content.claimManifestCid, c.authorBondWei);
        if (c.operationalState != OperationalState.Challenged) activated(id);
    }

    function activated(uint256 id) private {
        Challenge memory active = challenges.challenge(id);
        totalServiceInflow += active.quote.challengeTaxWei;
        totalCourtFees += courtFee();
    }

    function courtFee() private view returns (uint256) {
        return court.arbitrationCost(config.challenge.arbitratorExtraData);
    }

    function settleHead(uint256 id, Action action) private {
        uint256 required = challenges.requiredTopUpWei(id);
        if (required != 0) {
            vm.expectRevert(IChallengeManager.ArbitrationFeeShortfall.selector);
            challenges.activateChallenge(id);
            if (action == Action.Cancel) {
                challenges.cancelChallenge(id);
                return;
            }
            vm.prank(author);
            challenges.topUpArbitrationFee{value: required + 1}(id);
        }
        vm.prank(challenges.challenge(id).challenger);
        vm.expectRevert(IChallengeManager.WrongWindow.selector);
        challenges.cancelChallenge(id);
        challenges.activateChallenge(id);
        activated(id);
    }

    function disputeAction(Action action) private {
        ChallengeQueue memory q = challenges.queue(item);
        vm.prank(author);
        vm.expectRevert();
        claims.initiateAmendment(item);
        vm.expectRevert();
        claims.applyBondAdjustment(item);
        if (q.activeChallengeId == 0) {
            Challenge memory head = challenges.challenge(q.firstQueuedChallengeId);
            if (vm.getBlockTimestamp() >= head.cancellationWindowEndsAt) {
                settleHead(q.firstQueuedChallengeId, action);
            } else if (action == Action.Queue && challenges.requiredTopUpWei(q.firstQueuedChallengeId) != 0) {
                uint256 required = challenges.requiredTopUpWei(q.firstQueuedChallengeId);
                vm.prank(author);
                challenges.topUpArbitrationFee{value: required}(q.firstQueuedChallengeId);
            } else if (action == Action.Cancel) {
                vm.prank(head.challenger);
                challenges.cancelChallenge(q.firstQueuedChallengeId);
            }
        } else if (action == Action.Queue && q.queuedChallengeCount == 0) {
            filePinned(backer);
        } else if (action == Action.Debunk) {
            rule(q.activeChallengeId, AdjudicationOutcome.Debunked);
            if (q.queuedChallengeCount != 0) challenges.collectRefund(q.firstQueuedChallengeId);
            rememberExit(item);
        } else {
            uint256 counter = challenges.challenge(q.activeChallengeId).quote.counterStakeWei;
            rule(q.activeChallengeId, AdjudicationOutcome.ChallengeFailed);
            totalServiceInflow += counter - meritsReward(counter);
            ++defenses;
        }
    }

    function rememberExit(uint256 id) private {
        terminal[id] = current(id).operationalState;
        (frozen[id],) = claims.confidence(id);
    }

    function collect(address party) private {
        if (challenges.creditOf(party) != 0) {
            vm.prank(party);
            challenges.withdrawCredit(payable(party));
        }
    }

    function invariant_challengePinsAndEscrowReconcileWithActiveAndQueuedClaims() public view {
        checkHandler();
        uint256 active;
        uint256 queued;
        uint256 escrow;
        ChallengeQueue memory queue = challenges.queue(item);
        uint256 count = challenges.challengeCount();
        for (uint256 id = 1; id <= count; ++id) {
            Challenge memory c = challenges.challenge(id);
            assertGt(bytes(c.challengedProposition).length, 0);
            Filing storage pinned = filing[id];
            assertEq(c.challengedRevision, pinned.revision);
            assertEq(c.challengedManifestCid, pinned.manifest);
            assertEq(c.quote.bondAtChallengeOpenWei, pinned.bond);
            if (c.status == ChallengeStatus.Active) {
                ++active;
                assertEq(c.claimId, item);
                assertEq(queue.activeChallengeId, id);
                escrow += c.quote.counterStakeWei;
            } else if (c.status == ChallengeStatus.Queued) {
                ++queued;
                assertEq(c.claimId, item);
                escrow += filingCost(c.quote);
            }
            escrow += challenges.feeTopUp(id).amountWei;
        }
        assertEq(active, queue.activeChallengeId == 0 ? 0 : 1);
        assertEq(queued, queue.queuedChallengeCount);
        if (active + queued != 0) {
            uint256 pinned = active != 0 ? queue.activeChallengeId : queue.firstQueuedChallengeId;
            assertEq(current(item).authorBondWei, challenges.challenge(pinned).quote.bondAtChallengeOpenWei);
            assertEq(uint256(current(item).operationalState), uint256(OperationalState.Challenged));
        }
        uint256 credits = challenges.creditOf(author) + challenges.creditOf(backer) + challenges.creditOf(challenger);
        assertEq(address(challenges).balance, escrow + credits);
        assertEq(address(court).balance, totalCourtFees);
        assertEq(modules.poolBudgetLedger.balance, totalServiceInflow);
    }

    function invariant_historyAndReputationRemainScopedToClaimAndPool() public view {
        checkHandler();
        assertEq(pools.pool(otherPool).createdBy, backer);
        assertEq(abi.encode(pools.pool(pool).config), abi.encode(config));
        assertEq(reputation.reputation(otherPool, author).repWad, 0);
        assertEq(reputation.reputation(pool, backer).repWad, 0);
        assertLe(
            reputation.reputation(pool, author).repWad,
            defenses * config.reputation.authorChallengeFailedRepReward * WAD
        );
        uint256 bonded;
        uint256 count = claims.claimCount();
        for (uint256 id = 1; id <= count; ++id) {
            Claim memory c = current(id);
            Revision memory revision = claims.revision(id, c.currentRevision);
            assertEq(revision.content.claimTemplateVersion, config.claimTemplate.version);
            assertEq(revision.content.evidencePolicyVersion, config.evidencePolicy.version);
            (uint256 confidence, ConfidenceAccrualState state) = claims.confidence(id);
            if (terminal[id] != OperationalState.Draft) {
                assertEq(uint256(c.operationalState), uint256(terminal[id]));
                assertEq(uint256(state), uint256(ConfidenceAccrualState.Terminated));
                assertEq(confidence, frozen[id]);
                assertEq(c.authorBondWei, 0);
            } else {
                assertEq(c.authorBondWei, BOND);
                bonded += c.authorBondWei;
                bool live = c.operationalState == OperationalState.Live;
                assertEq(
                    uint256(state), uint256(live ? ConfidenceAccrualState.Accruing : ConfidenceAccrualState.Paused)
                );
            }
        }
        assertEq(address(claims).balance, bonded);
        (uint256 independentConfidence,) = claims.confidence(independent);
        assertEq(independentConfidence, BOND * (vm.getBlockNumber() - current(independent).createdAtBlock));
    }
}
