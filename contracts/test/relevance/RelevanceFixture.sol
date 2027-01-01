// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {openReleases, uncappedSafeguards} from "../release/UncappedSafeguards.sol";
import {IProtocolControls} from "../../src/core/interfaces/IProtocolControls.sol";
import {RelevanceRules} from "../../src/core/relevance/RelevanceRules.sol";
import {Test} from "forge-std/Test.sol";
import {ChallengeParams, RelevanceParams, WAD} from "../../src/core/PoolTypes.sol";
import {IPoolParams} from "../../src/core/interfaces/IPoolParams.sol";
import {ICurationSubject, AssessmentTarget} from "../../src/core/interfaces/ICurationSubject.sol";
import {IRandomnessSource} from "../../src/core/interfaces/IRandomnessSource.sol";
import {IAppealChains, IssuedRuling, AppealJuryRequest} from "../../src/core/appeals/IAppealChains.sol";
import {TestUtilityToken} from "../../src/dev/TestUtilityToken.sol";
import {StakeVault} from "../../src/token/StakeVault.sol";
import {CuratorTax} from "../../src/token/CuratorTax.sol";
import {ReleaseDirectory} from "../../src/release/ReleaseDirectory.sol";
import {BlockhashRandomness} from "../../src/dev/BlockhashRandomness.sol";
import {ITransferToken} from "../../src/core/relevance/ITransferToken.sol";
import {CuratorStakeLedger} from "../../src/core/relevance/CuratorStakeLedger.sol";
import {PoolBudgetLedger} from "../../src/core/relevance/PoolBudgetLedger.sol";
import {RelevanceEngine} from "../../src/core/relevance/RelevanceEngine.sol";
import {OrdinaryRoundScheduler} from "../../src/core/relevance/OrdinaryRoundScheduler.sol";
import {IRelevanceEngine} from "../../src/core/relevance/IRelevanceEngine.sol";
import {ICuratorStakeLedger} from "../../src/core/relevance/ICuratorStakeLedger.sol";
import {IPoolBudgetCredit} from "../../src/core/interfaces/IPoolBudgetCredit.sol";
import {IPoolBudgetLedger} from "../../src/core/relevance/IPoolBudgetLedger.sol";

/// Pool registry stand-in: the relevance module only reads parameters through `IPoolParams`.
contract FakePools is IPoolParams {
    mapping(uint256 => bool) public exists;
    mapping(uint256 => RelevanceParams) private _relevance;

    function set(uint256 poolId, RelevanceParams memory params) external {
        exists[poolId] = true;
        _relevance[poolId] = params;
    }

    function poolExists(uint256 poolId) external view returns (bool) {
        return exists[poolId];
    }

    function challengeParams(uint256) external pure returns (ChallengeParams memory params) {
        return params;
    }

    function relevanceParams(uint256 poolId) external view returns (RelevanceParams memory) {
        return _relevance[poolId];
    }
}

/// Item registry stand-in that drives the scheduler's lifecycle hooks.
contract FakeSubject is ICurationSubject {
    mapping(uint256 => mapping(uint256 => AssessmentTarget)) private _targets;
    mapping(uint256 => mapping(uint256 => bool)) public eligible;

    function post(OrdinaryRoundScheduler scheduler, uint256 poolId, uint256 itemId, uint32 revision) external {
        _targets[poolId][itemId] = AssessmentTarget(revision, keccak256(abi.encode(poolId, itemId, revision)));
        eligible[poolId][itemId] = true;
        scheduler.onRevisionAwaitingAssessment(poolId, itemId);
    }

    function setEligible(uint256 poolId, uint256 itemId, bool value) external {
        eligible[poolId][itemId] = value;
    }

    function resume(OrdinaryRoundScheduler scheduler, uint256 poolId, uint256 itemId) external {
        eligible[poolId][itemId] = true;
        scheduler.onItemResumedOrdinaryEligibility(poolId, itemId);
    }

    function exit(OrdinaryRoundScheduler scheduler, uint256 poolId, uint256 itemId) external {
        eligible[poolId][itemId] = false;
        scheduler.onItemExitedByClosureOrWithdrawal(poolId, itemId);
    }

    function assessmentTarget(uint256 poolId, uint256 itemId) external view returns (AssessmentTarget memory, bool) {
        return (_targets[poolId][itemId], eligible[poolId][itemId]);
    }
}

/// Appeal module stand-in exposing only the calls the relevance module makes, plus test controls.
contract FakeAppeals {
    struct Hold {
        bool held;
        uint64 eligibleAt;
    }

    IssuedRuling[] public rulings;
    uint256[] public contestShares;
    uint256[] public undrawnLevels;
    uint256 public exits;
    mapping(uint256 => mapping(uint256 => Hold)) public holds;
    mapping(uint256 => uint256) public referenceOf;
    mapping(uint256 => bool) public chainFinal;
    PoolBudgetLedger public budget;
    uint256 public underpay;

    function wire(PoolBudgetLedger budget_) external {
        budget = budget_;
    }

    receive() external payable {}

    function onRulingIssued(IssuedRuling calldata issued, uint256 contestFeeShareWei) external {
        rulings.push(issued);
        contestShares.push(contestFeeShareWei);
        if (contestFeeShareWei > 0) {
            budget.receiveContestFeeShare{value: contestFeeShareWei - underpay}(issued.roundId);
        }
    }

    function onJuryUndrawn(uint256 levelId) external {
        undrawnLevels.push(levelId);
    }

    function undrawnLevelCount() external view returns (uint256) {
        return undrawnLevels.length;
    }

    function onItemExited(uint256, uint256) external {
        ++exits;
    }

    function affordsRandomness(uint256, uint256) external pure returns (bool) {
        return true;
    }

    function buyRandomness(uint256, IRandomnessSource source, uint256 priceWei) external returns (uint256) {
        return source.request{value: priceWei}();
    }

    function setUnderpay(uint256 amount) external {
        underpay = amount;
    }

    function setHold(uint256 poolId, uint256 itemId, bool held, uint64 eligibleAt) external {
        holds[poolId][itemId] = Hold(held, eligibleAt);
    }

    function ordinaryRoundHold(uint256 poolId, uint256 itemId) external view returns (bool, uint64) {
        Hold memory h = holds[poolId][itemId];
        return (h.held, h.eligibleAt);
    }

    function setCommittee(uint256 roundId, bool final_, uint256 referenceRoundId) external {
        chainFinal[roundId] = final_;
        referenceOf[roundId] = referenceRoundId;
    }

    function committeeReference(uint256 roundId) external view returns (bool, uint256) {
        return (chainFinal[roundId], referenceOf[roundId]);
    }

    function openJury(RelevanceEngine engine, AppealJuryRequest calldata request)
        external
        returns (uint256 juryId, uint256 reserved)
    {
        return engine.openAppealJury(request);
    }

    function ruling(uint256 index) external view returns (IssuedRuling memory) {
        return rulings[index];
    }

    function rulingCount() external view returns (uint256) {
        return rulings.length;
    }
}

abstract contract RelevanceFixture is Test {
    uint256 internal constant POOL = 1;
    uint256 internal constant UNREGISTERED_POOL = 999;
    uint256 internal constant ITEM = 7;
    uint256 internal constant L = 100;
    uint32 internal constant TARGET = 3;
    uint64 internal constant CADENCE = 7 days;
    uint64 internal constant COMMIT = 1 days;
    uint64 internal constant REVEAL = 1 days;
    uint64 internal constant PROOF = 1 days;
    uint64 internal constant RANDOMNESS_DEADLINE = 1 hours;
    uint16 internal constant LEAK_MULTIPLIER = 3;
    uint256 internal constant FEE = 1e15;
    uint128 internal constant EPSILON = 5e16;
    uint16 internal constant MID = 500;

    FakePools internal pools;
    FakeSubject internal subject;
    FakeAppeals internal appeals;
    IProtocolControls internal controls;
    TestUtilityToken internal token;
    CuratorTax internal curatorTax;
    StakeVault internal vault;
    BlockhashRandomness internal randomness;
    CuratorStakeLedger internal stakes;
    PoolBudgetLedger internal budget;
    RelevanceEngine internal engine;
    OrdinaryRoundScheduler internal scheduler;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal dave = makeAddr("dave");
    address internal reporter = makeAddr("reporter");

    function params() internal pure returns (RelevanceParams memory p) {
        p.seatSize = L;
        p.roundTargetSize = TARGET;
        p.cadenceSeconds = CADENCE;
        p.commitWindowSeconds = COMMIT;
        p.revealWindowSeconds = REVEAL;
        p.proofWindowSeconds = PROOF;
        p.randomnessDeadlineSeconds = RANDOMNESS_DEADLINE;
        p.coherenceKWad = uint128(WAD);
        p.epsilonSigmaWad = EPSILON;
        p.leakSlashMultiplier = LEAK_MULTIPLIER;
        p.ethFeePerSeatWei = FEE;
    }

    uint256 internal constant TAX_DEPLOY_INDEX = 2;
    uint256 internal constant BUDGET_DEPLOY_INDEX = 4;
    uint256 internal constant ENGINE_DEPLOY_INDEX = 2;
    uint256 internal constant SCHEDULER_DEPLOY_INDEX = 3;

    function setUp() public virtual {
        pools = new FakePools();
        pools.set(POOL, params());
        subject = new FakeSubject();
        appeals = new FakeAppeals();
        randomness = new BlockhashRandomness();
        controls = uncappedSafeguards();
        ReleaseDirectory releases = openReleases();
        uint256 tokenNonce = vm.getNonce(address(this));
        token = new TestUtilityToken(vm.computeCreateAddress(address(this), tokenNonce + TAX_DEPLOY_INDEX));
        vault = new StakeVault(ITransferToken(address(token)));
        address budgetAt = vm.computeCreateAddress(address(this), tokenNonce + BUDGET_DEPLOY_INDEX);
        curatorTax = new CuratorTax(token, vault, releases, makeAddr("fund"), budgetAt);
        uint256 nonce = vm.getNonce(address(this));
        address engineAt = vm.computeCreateAddress(address(this), nonce + ENGINE_DEPLOY_INDEX);
        address schedulerAt = vm.computeCreateAddress(address(this), nonce + SCHEDULER_DEPLOY_INDEX);
        stakes = new CuratorStakeLedger(vault, pools, engineAt, stakeWaitSeconds(), controls);
        budget = new PoolBudgetLedger(pools, engineAt, address(appeals), address(0), curatorTax, controls);
        engine = new RelevanceEngine(
            pools,
            IRandomnessSource(address(randomness)),
            stakes,
            budget,
            schedulerAt,
            IAppealChains(address(appeals)),
            controls
        );
        scheduler = new OrdinaryRoundScheduler(pools, subject, engine, IAppealChains(address(appeals)), controls);
        assertEq(address(curatorTax), token.curatorTax(), "tax deployment index");
        assertEq(address(budget), budgetAt, "budget deployment index");
        assertEq(address(engine), engineAt, "engine deployment index");
        assertEq(address(scheduler), schedulerAt, "scheduler deployment index");
        appeals.wire(budget);
        vm.deal(address(appeals), 100 ether);
    }

    function stakeWaitSeconds() internal pure virtual returns (uint256) {
        return 0;
    }

    function stake(address curator, uint256 amount) internal {
        stakeIn(POOL, curator, amount);
    }

    function stakeIn(uint256 poolId, address curator, uint256 amount) internal {
        token.mint(curator, amount);
        vm.startPrank(curator);
        token.approve(address(stakes), amount);
        stakes.deposit(poolId, amount);
        vm.stopPrank();
        if (stakeWaitSeconds() == 0) stakes.activate(poolId, curator, 1);
    }

    function oneReservation() internal view returns (uint256) {
        return RelevanceRules.ordinaryReservationWei(params(), randomness.priceWei());
    }

    function fund(uint256 amount) internal {
        budget.credit{value: amount}(POOL, IPoolBudgetCredit.Inflow.TopUp);
    }

    /// Posts `itemId` in a later block than the stakes and opens its round.
    function openIn(uint256 poolId, uint256 itemId) internal returns (uint256 roundId) {
        vm.roll(block.number + 1);
        subject.post(scheduler, poolId, itemId, 1);
        scheduler.processDue(poolId, 1);
        roundId = scheduler.activeOrdinaryRound(poolId, itemId);
    }

    function draftNow(uint256 roundId) internal {
        vm.roll(block.number + 1);
        engine.draft(roundId);
    }

    function openAndDraft() internal returns (uint256 roundId) {
        roundId = openIn(POOL, ITEM);
        draftNow(roundId);
    }

    function salt(address curator) internal pure returns (bytes32) {
        return keccak256(abi.encode("salt", curator));
    }

    function commitAs(uint256 roundId, address curator, uint16 report) internal {
        bytes32 commitment = engine.commitmentHash(roundId, curator, report, salt(curator));
        vm.prank(curator);
        engine.commit(roundId, commitment);
    }

    function revealAs(uint256 roundId, address curator, uint16 report) internal {
        vm.prank(curator);
        engine.reveal(roundId, report, salt(curator));
    }

    function reportLeak(uint256 roundId, address accused, uint16 report, address creditedTo)
        internal
        returns (uint256 seq)
    {
        bytes32 nonce = keccak256(abi.encode("nonce", creditedTo));
        bytes32 seal = engine.leakSealHash(roundId, accused, creditedTo, report, salt(accused), nonce);
        seq = engine.registerSealedLeak(roundId, accused, seal);
        engine.openSealedLeak(roundId, accused, creditedTo, report, salt(accused), nonce);
    }

    function toReveal(uint256 roundId) internal {
        vm.warp(engine.round(roundId).timetable.commitDeadline);
    }

    function toProofCutoff(uint256 roundId) internal {
        vm.warp(engine.round(roundId).timetable.proofCutoff);
    }

    function one(address a) internal pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = a;
    }
}
