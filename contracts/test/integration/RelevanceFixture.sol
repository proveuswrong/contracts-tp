// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ProtocolFixture} from "./ProtocolFixture.sol";
import {IRandomnessSource} from "../../src/core/interfaces/IRandomnessSource.sol";
import {TestUtilityToken} from "../../src/dev/TestUtilityToken.sol";
import {ICuratorStakeLedger} from "../../src/core/relevance/ICuratorStakeLedger.sol";
import {IPoolBudgetLedger} from "../../src/core/relevance/IPoolBudgetLedger.sol";
import {IOrdinaryRoundScheduler} from "../../src/core/relevance/IOrdinaryRoundScheduler.sol";
import {IRelevanceEngine} from "../../src/core/relevance/IRelevanceEngine.sol";
import {RoundStatus, Timetable} from "../../src/core/relevance/RelevanceTypes.sol";
import {RelevanceRules} from "../../src/core/relevance/RelevanceRules.sol";
import {IAppealChains, LevelRecord} from "../../src/core/appeals/IAppealChains.sol";

abstract contract RelevanceFixture is ProtocolFixture {
    uint8 internal constant LOW = 20;
    uint8 internal constant HIGH = 80;
    uint16 internal constant INITIAL_REPORT = 300;
    uint16 internal constant APPEAL_REPORT = 700;
    bytes32 internal constant SALT = keccak256("fixture opening");
    uint256 private constant SEAT_CAPACITY_MULTIPLE = 8;
    uint256 private constant BLOCKS_UNTIL_HASH_VISIBLE = 1;
    TestUtilityToken internal token;
    ICuratorStakeLedger internal stakes;
    IPoolBudgetLedger internal budget;
    IOrdinaryRoundScheduler internal scheduler;
    IRelevanceEngine internal engine;
    IAppealChains internal appeals;
    address internal curator;
    uint256 internal ordinaryReserve;
    uint256 internal ordinaryFees;
    address internal vault;
    uint256 internal ordinaryLock;

    function setUp() public virtual override {
        super.setUp();
        token = TestUtilityToken(modules.utilityToken);
        stakes = ICuratorStakeLedger(modules.stakeLedger);
        budget = IPoolBudgetLedger(modules.poolBudgetLedger);
        scheduler = IOrdinaryRoundScheduler(modules.ordinaryRoundScheduler);
        engine = IRelevanceEngine(modules.relevanceEngine);
        appeals = IAppealChains(modules.appealChains);
        curator = makeAddr("curator");
        vault = modules.stakeVault;
        ordinaryFees = RelevanceRules.seatFeesWei(config.relevance, config.relevance.roundTargetSize);
        ordinaryReserve =
            RelevanceRules.ordinaryReservationWei(config.relevance, IRandomnessSource(modules.randomness).priceWei());
        ordinaryLock = RelevanceRules.seatWeight(config.relevance.roundTargetSize, config.relevance.seatSize);
    }

    function deposit(address actor, uint256 units) internal {
        token.mint(actor, units);
        vm.startPrank(actor);
        token.approve(address(stakes), units);
        stakes.deposit(pool, units);
        vm.stopPrank();
    }

    function stake(address actor, uint256 units) internal {
        deposit(actor, units);
        vm.warp(vm.getBlockTimestamp() + stakes.waitSeconds());
        stakes.activate(pool, actor, 1);
        vm.roll(vm.getBlockNumber() + 1);
    }

    function schedule() internal returns (uint256 item, uint256 roundId) {
        topUp(ordinaryReserve);
        item = post(pool);
        scheduler.processDue(pool, 1);
        roundId = scheduler.activeOrdinaryRound(pool, item);
        assertNotEq(roundId, 0, "No funded ordinary round");
    }

    function stakeSeveralRounds() internal {
        stake(curator, SEAT_CAPACITY_MULTIPLE * ordinaryLock);
    }

    function makeRandomnessVisible() internal {
        uint256 currentBlock = vm.getBlockNumber();
        vm.roll(currentBlock + BLOCKS_UNTIL_HASH_VISIBLE);
        vm.setBlockhash(currentBlock, keccak256(abi.encode(currentBlock)));
    }

    function draw(uint256 roundId) internal {
        makeRandomnessVisible();
        engine.draft(roundId);
        assertEq(uint256(engine.round(roundId).status), uint256(RoundStatus.CommitOpen));
    }

    function commitReport(uint256 roundId, address voter, uint16 report) internal {
        bytes32 commitment = engine.commitmentHash(roundId, voter, report, SALT);
        vm.prank(voter);
        engine.commit(roundId, commitment);
    }

    function reportLeak(uint256 roundId, address accused, uint16 report, address creditedTo) internal {
        bytes32 nonce = keccak256(abi.encode("nonce", creditedTo));
        engine.registerSealedLeak(
            roundId, accused, engine.leakSealHash(roundId, accused, creditedTo, report, SALT, nonce)
        );
        engine.openSealedLeak(roundId, accused, creditedTo, report, SALT, nonce);
    }

    function vote(uint256 roundId, uint16 report) internal {
        commitReport(roundId, curator, report);
        vm.warp(engine.round(roundId).timetable.commitDeadline);
        vm.prank(curator);
        engine.reveal(roundId, report, SALT);
    }

    function complete(uint256 roundId) internal {
        Timetable memory times = engine.round(roundId).timetable;
        vm.warp(times.proofCutoff);
        engine.complete(roundId);
        engine.settleSeats(roundId, engine.draftedCurators(roundId));
    }

    function gradeAndReward(uint256 roundId) internal {
        uint256 members = engine.draftedCurators(roundId).length;
        assertFalse(engine.settleCommittee(roundId, members));
        assertTrue(engine.settleCommittee(roundId, members));
    }

    function issue(uint256 roundId, uint16 report) internal returns (uint256 level) {
        draw(roundId);
        vote(roundId, report);
        complete(roundId);
        level = appeals.levelReferencing(roundId);
        assertNotEq(level, 0, "Missing admission window");
    }

    function ordinaryRuling() internal returns (uint256 item, uint256 roundId, uint256 level) {
        stakeSeveralRounds();
        (item, roundId) = schedule();
        level = issue(roundId, INITIAL_REPORT);
    }

    function fund(uint256 level, uint8 position, address participant, uint256 amount) internal returns (uint256 id) {
        vm.prank(participant);
        (, id,) = appeals.fund{value: amount}(level, position);
    }

    function contest(uint256 level) internal returns (uint256 low, uint256 high) {
        uint256 target = appeals.level(level).positionTargetWei;
        low = fund(level, LOW, backer, target);
        high = fund(level, HIGH, challenger, target);
    }

    function startJury(uint256 level) internal returns (uint256 roundId) {
        LevelRecord memory terms = appeals.level(level);
        if (vm.getBlockTimestamp() < terms.admissionClosesAt) vm.warp(terms.admissionClosesAt);
        uint256 jury = appeals.commitAppealJury(level);
        roundId = engine.currentAttempt(jury);
    }
}
