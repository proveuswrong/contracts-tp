// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {uncappedSafeguards} from "../release/UncappedSafeguards.sol";
import {IProtocolControls} from "../../src/core/interfaces/IProtocolControls.sol";
import {PoolFixture} from "./PoolFixture.sol";
import {PoolRegistry} from "../../src/truthpost/PoolRegistry.sol";
import {ReputationLedger} from "../../src/truthpost/ReputationLedger.sol";
import {IClaimRegistry, RevisionInput, Claim} from "../../src/truthpost/ClaimRegistryApi.sol";
import {ClaimRegistry} from "../../src/truthpost/ClaimRegistry.sol";
import {MockArbitrator} from "../../src/dev/MockArbitrator.sol";
import {ChallengeManager} from "../../src/core/challenge/ChallengeManager.sol";
import {AdjudicationOutcome} from "../../src/core/challenge/IChallengeSubject.sol";
import {IChallengeManager, ReasonType, EvidenceRef, filingCost} from "../../src/core/challenge/ChallengeManagerApi.sol";
import {IPoolBudgetCredit} from "../../src/core/interfaces/IPoolBudgetCredit.sol";
import {IItemLifecycleListener, AssessmentTarget} from "../../src/core/interfaces/ICurationSubject.sol";

abstract contract AccuracyFixture is PoolFixture, IItemLifecycleListener, IPoolBudgetCredit {
    PoolRegistry internal pools;
    ReputationLedger internal ledger;
    MockArbitrator internal court;
    IClaimRegistry internal claims;
    IChallengeManager internal manager;
    uint256 internal poolId;
    uint256 internal constant ARBITRATION_FEE = 9;
    uint256 internal constant BOND = 1000;
    uint256 internal constant FAILED = uint256(AdjudicationOutcome.ChallengeFailed);
    uint256 internal constant REFUSED = uint256(AdjudicationOutcome.Unchallenged);
    uint256 internal constant DEBUNKED = uint256(AdjudicationOutcome.Debunked);
    address internal constant CHALLENGER = address(0xc1);
    mapping(uint256 => uint32) internal notifiedRevision;
    mapping(uint256 => bool) internal exited;
    mapping(uint256 => mapping(Inflow => uint256)) internal inflows;

    function setUp() public {
        pools = new PoolRegistry();
        court = new MockArbitrator(ARBITRATION_FEE);
        poolId = pools.createPool(config(address(court)));
        IProtocolControls controls = uncappedSafeguards(address(0));
        uint256 nonce = vm.getNonce(address(this));
        address expectedClaims = vm.computeCreateAddress(address(this), nonce + 1);
        address expectedManager = vm.computeCreateAddress(address(this), nonce + 2);
        ledger = new ReputationLedger(address(pools), expectedClaims);
        claims = IClaimRegistry(
            address(new ClaimRegistry(address(pools), address(ledger), expectedManager, address(this), controls))
        );
        manager =
            IChallengeManager(address(new ChallengeManager(address(pools), address(claims), address(this), controls)));
        assertEq(address(claims), expectedClaims);
        assertEq(address(manager), expectedManager);
    }

    function onRevisionAwaitingAssessment(uint256 pool, uint256 id) external {
        assertEq(msg.sender, address(claims));
        (AssessmentTarget memory target, bool eligible) = claims.assessmentTarget(pool, id);
        assertTrue(eligible);
        notifiedRevision[id] = target.revision;
    }

    function onItemResumedOrdinaryEligibility(uint256 pool, uint256 id) external view {
        assertEq(msg.sender, address(claims));
        (AssessmentTarget memory target, bool eligible) = claims.assessmentTarget(pool, id);
        assertTrue(eligible);
        assertEq(target.revision, notifiedRevision[id]);
    }

    function onItemExitedByClosureOrWithdrawal(uint256 pool, uint256 id) external {
        assertEq(msg.sender, address(claims));
        (, bool eligible) = claims.assessmentTarget(pool, id);
        assertFalse(eligible || exited[id]);
        exited[id] = true;
    }

    function credit(uint256 pool, Inflow inflow) external payable {
        assertEq(msg.sender, address(manager));
        inflows[pool][inflow] += msg.value;
    }

    function content() internal view returns (RevisionInput memory r) {
        r.articleBodyCid = "body";
        r.claimManifestCid = "manifest";
        r.initialEvidenceCids = new string[](1);
        r.initialEvidenceCids[0] = "source";
        r.claimTemplateVersion = pools.pool(poolId).config.claimTemplate.version;
        r.evidencePolicyVersion = pools.pool(poolId).config.evidencePolicy.version;
    }

    function publish() internal returns (uint256) {
        return claims.createClaim{value: BOND}(poolId, content());
    }

    function readClaim(uint256 id) internal view returns (Claim memory c) {
        (c,) = claims.claim(id);
    }

    function integral(uint256 id) internal view returns (uint256 value) {
        (value,) = claims.confidence(id);
    }

    function evidenceRef() internal pure returns (EvidenceRef memory) {
        return EvidenceRef("counter", sha256("counter"));
    }

    function price(uint256 id) internal view returns (uint256) {
        return filingCost(manager.quoteChallenge(id));
    }

    function file(uint256 id, address challenger, ReasonType reason) internal returns (uint256) {
        uint256 payment = price(id);
        EvidenceRef memory evidence = evidenceRef();
        vm.deal(challenger, payment);
        vm.prank(challenger);
        return manager.fileChallenge{value: payment}(id, reason, "The experiment ran twice", evidence);
    }

    function ruleOn(uint256 challengeId, uint256 ruling) internal {
        uint256 externalId = manager.dispute(challengeId).externalDisputeId;
        court.advancePhase(externalId);
        court.advancePhase(externalId);
        court.giveRuling(externalId, ruling, 0);
        court.executeRuling(externalId);
    }
}
