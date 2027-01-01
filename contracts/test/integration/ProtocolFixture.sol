// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {ReleaseTerms} from "../../src/release/IReleaseDirectory.sol";
import {noCaps} from "../../src/release/ISafeguards.sol";
import {Addresses, DeploymentTerms, MOCK_ARBITRATION_FEE, Wiring} from "../../script/Wiring.sol";
import {Profile, newsPool} from "../../script/NewsPool.sol";
import {BPS} from "../../src/core/PoolTypes.sol";
import {IPoolRegistry, PoolConfig} from "../../src/truthpost/PoolRegistryApi.sol";
import {IClaimRegistry, Claim, RevisionInput} from "../../src/truthpost/ClaimRegistryApi.sol";
import {IReputationLedger} from "../../src/truthpost/ReputationLedgerApi.sol";
import {AdjudicationOutcome} from "../../src/core/challenge/IChallengeSubject.sol";
import {IChallengeManager, filingCost, EvidenceRef, ReasonType} from "../../src/core/challenge/ChallengeManagerApi.sol";
import {BlockhashRandomness} from "../../src/dev/BlockhashRandomness.sol";
import {MockArbitrator} from "../../src/dev/MockArbitrator.sol";
import {IPoolBudgetCredit} from "../../src/core/interfaces/IPoolBudgetCredit.sol";

abstract contract ProtocolFixture is Test, Wiring {
    uint256 internal constant BOND = 0.2 ether;
    uint256 internal constant RELEASE_WAIT = 2 days;
    uint256 internal constant RELEASE_POWER = 3650 days;
    uint256 private constant ACTOR_FUNDS = 100 ether;
    Addresses internal modules;
    IPoolRegistry internal pools;
    IClaimRegistry internal claims;
    IReputationLedger internal reputation;
    IChallengeManager internal challenges;
    MockArbitrator internal court;
    PoolConfig internal config;
    uint256 internal pool;
    address internal author;
    address internal challenger;
    address internal backer;
    address internal releaseOwner;
    address internal releaseGuardian;

    function setUp() public virtual {
        releaseOwner = makeAddr("release owner");
        releaseGuardian = makeAddr("release guardian");
        court = new MockArbitrator(MOCK_ARBITRATION_FEE);
        modules = deployProtocol(address(this), address(new BlockhashRandomness()), deploymentTerms());
        pools = IPoolRegistry(modules.poolRegistry);
        claims = IClaimRegistry(modules.claimRegistry);
        reputation = IReputationLedger(modules.reputationLedger);
        challenges = IChallengeManager(modules.challengeManager);
        config = newsPool(Profile.Development, address(court));
        pool = pools.createPool(config);
        author = makeAddr("publisher");
        challenger = makeAddr("challenger");
        backer = makeAddr("backer");
        vm.deal(author, ACTOR_FUNDS);
        vm.deal(challenger, ACTOR_FUNDS);
        vm.deal(backer, ACTOR_FUNDS);
    }

    uint256 internal constant STAKE_WAIT = 7 days;

    function deploymentTerms() internal view returns (DeploymentTerms memory) {
        return DeploymentTerms(
            ReleaseTerms(releaseOwner, releaseGuardian, RELEASE_WAIT, block.timestamp + RELEASE_POWER),
            noCaps(),
            STAKE_WAIT
        );
    }

    function article(string memory manifest) internal view returns (RevisionInput memory content) {
        content.claimManifestCid = manifest;
        content.articleBodyCid = string.concat(manifest, ":body");
        content.initialEvidenceCids = new string[](1);
        content.initialEvidenceCids[0] = string.concat(manifest, ":evidence");
        content.revisionHistoryCid = string.concat(manifest, ":history");
        content.claimTemplateVersion = config.claimTemplate.version;
        content.evidencePolicyVersion = config.evidencePolicy.version;
    }

    function post(uint256 poolId) internal returns (uint256) {
        RevisionInput memory content = article("report");
        vm.prank(author);
        return claims.createClaim{value: BOND}(poolId, content);
    }

    function amend(uint256 item, string memory manifest) internal {
        RevisionInput memory content = article(manifest);
        vm.startPrank(author);
        claims.initiateAmendment(item);
        claims.finalizeAmendment(item, content);
        vm.stopPrank();
    }

    function current(uint256 item) internal view returns (Claim memory c) {
        (c,) = claims.claim(item);
    }

    function withdraw(uint256 item) internal {
        vm.prank(author);
        claims.initiateWithdrawal(item);
        vm.warp(current(item).withdrawalAvailableAt);
        vm.prank(author);
        claims.completeWithdrawal(item);
    }

    function topUp(uint256 amount) internal {
        IPoolBudgetCredit(modules.poolBudgetLedger).credit{value: amount}(pool, IPoolBudgetCredit.Inflow.TopUp);
    }

    function meritsReward(uint256 counterStake) internal view returns (uint256) {
        return counterStake * config.challenge.counterStakeAuthorSplitBps / BPS;
    }

    function file(uint256 item, address party) internal returns (uint256) {
        uint256 payment = filingCost(challenges.quoteChallenge(item));
        EvidenceRef memory evidence = EvidenceRef("timetable", sha256("dates"));
        vm.prank(party);
        return
            challenges.fileChallenge{value: payment}(
                item, ReasonType.Debunking, "The station opened on Monday.", evidence
            );
    }

    function rule(uint256 challengeId, AdjudicationOutcome outcome) internal {
        uint256 disputeId = challenges.dispute(challenges.challenge(challengeId).linkedDisputeId).externalDisputeId;
        court.advancePhase(disputeId);
        court.advancePhase(disputeId);
        court.giveRuling(disputeId, uint256(outcome), 0);
        court.executeRuling(disputeId);
    }
}
