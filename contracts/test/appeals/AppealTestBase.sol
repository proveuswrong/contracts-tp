// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {uncappedSafeguards} from "../release/UncappedSafeguards.sol";
import {Test} from "forge-std/Test.sol";
import {ChallengeParams, RelevanceParams, WAD} from "../../src/core/PoolTypes.sol";
import {AssessmentTarget} from "../../src/core/interfaces/ICurationSubject.sol";
import {IPoolParams} from "../../src/core/interfaces/IPoolParams.sol";
import {IPoolBudgetCredit} from "../../src/core/interfaces/IPoolBudgetCredit.sol";
import {AppealChains} from "../../src/core/appeals/AppealChains.sol";
import {RelevanceRules} from "../../src/core/relevance/RelevanceRules.sol";
import {
    IAppealJuryProvider,
    IContestFeeSink,
    IssuedRuling,
    AppealJuryRequest,
    LevelRecord,
    LevelStatus,
    EntitlementKind
} from "../../src/core/appeals/IAppealChains.sol";

/// @notice Stands in for the relevance side (pool registry, relevance engine, scheduler and budget
/// ledger), which lives in other modules. Its pool budget reserves `min(B, J_max)` per jury.
contract RelevanceSideDouble is IPoolParams, IAppealJuryProvider, IContestFeeSink, IPoolBudgetCredit {
    AppealChains public appeals;
    mapping(uint256 poolId => RelevanceParams) private _params;
    mapping(uint256 poolId => uint256) public unencumberedBudget;
    mapping(uint256 juryId => uint256) public juryLevel;
    uint256 public juryCount;
    uint256 public contestFeeReceived;
    uint256 public roundingRemainderCredited;
    uint256 public reservationBeyondBudgetWei;

    function bind(AppealChains appeals_) external {
        appeals = appeals_;
    }

    function reserveBeyondBudget(uint256 extraWei) external {
        reservationBeyondBudgetWei = extraWei;
    }

    function setParams(uint256 poolId, RelevanceParams memory params) external {
        _params[poolId] = params;
    }

    function poolExists(uint256) external pure returns (bool) {
        return true;
    }

    function challengeParams(uint256) external pure returns (ChallengeParams memory params) {
        return params;
    }

    function relevanceParams(uint256 poolId) external view returns (RelevanceParams memory) {
        return _params[poolId];
    }

    function openAppealJury(AppealJuryRequest calldata request)
        external
        returns (uint256 juryId, uint256 poolReservedWei)
    {
        require(msg.sender == address(appeals), "only appeals");
        RelevanceParams memory params = _params[request.poolId];
        uint256 feeCeiling = RelevanceRules.seatFeesWei(params, request.plannedSeats);
        uint256 available = unencumberedBudget[request.poolId];
        poolReservedWei = available < feeCeiling ? available : feeCeiling;
        unencumberedBudget[request.poolId] = available - poolReservedWei;
        poolReservedWei += reservationBeyondBudgetWei;
        juryId = ++juryCount;
        juryLevel[juryId] = request.levelId;
    }

    function receiveContestFeeShare(uint256) external payable {
        contestFeeReceived += msg.value;
    }

    function credit(uint256 poolId, Inflow inflow) external payable {
        unencumberedBudget[poolId] += msg.value;
        if (inflow == Inflow.AppealRoundingRemainder) roundingRemainderCredited += msg.value;
    }

    function issue(IssuedRuling calldata ruling, uint256 contestFeeShareWei) external {
        appeals.onRulingIssued(ruling, contestFeeShareWei);
    }

    function abandonJury(uint256 levelId) external {
        appeals.onJuryUndrawn(levelId);
    }

    function exit(uint256 poolId, uint256 itemId) external {
        appeals.onItemExited(poolId, itemId);
    }
}

abstract contract AppealTestBase is Test {
    uint256 internal constant POOL = 1;
    uint256 internal constant ITEM = 7;
    uint32 internal constant REVISION = 1;
    uint64 internal constant ADMIT = 72 hours;
    uint64 internal constant FUND_PERIOD = 72 hours;
    uint64 internal constant CADENCE = 7 days;
    uint64 internal constant ORDINARY_PLANNED_SEATS = 5;
    uint256 internal constant FEE_PER_SEAT = 10;
    uint128 internal constant KAPPA_TWO = uint128(2 * WAD);
    uint256 internal constant DEFAULT_TARGET = 200;
    uint256 internal constant FULL_CONTEST_FEE = 100;
    uint64 internal constant APPEAL_VALID_SEATS = 4;

    RelevanceSideDouble internal side;
    AppealChains internal appeals;
    uint256 internal roundCount;

    function setUp() public virtual {
        side = new RelevanceSideDouble();
        appeals = new AppealChains(side, side, address(side), address(side), uncappedSafeguards(address(0)));
        side.bind(appeals);
        _setPool(POOL, FEE_PER_SEAT, KAPPA_TWO);
    }

    function _setPool(uint256 poolId, uint256 feePerSeat, uint128 kappaWad) internal {
        RelevanceParams memory params;
        params.cadenceSeconds = CADENCE;
        params.ethFeePerSeatWei = feePerSeat;
        params.appealAdmissionSeconds = ADMIT;
        params.appealFundingSeconds = FUND_PERIOD;
        params.appealContributionMultiplierWad = kappaWad;
        side.setParams(poolId, params);
    }

    function _ruling(
        uint256 poolId,
        uint256 itemId,
        uint32 revision,
        uint256 levelId,
        uint256 thousandths,
        uint64 seats
    ) internal returns (IssuedRuling memory ruling) {
        ruling.poolId = poolId;
        ruling.itemId = itemId;
        ruling.target = AssessmentTarget(revision, keccak256(abi.encode(itemId, revision)));
        ruling.roundId = ++roundCount;
        ruling.levelId = levelId;
        ruling.weightedReportSum = thousandths * seats;
        ruling.validSeats = seats;
        ruling.plannedSeats = ORDINARY_PLANNED_SEATS;
        if (levelId != 0) {
            LevelRecord memory referenced = appeals.level(levelId);
            ruling.juryId = referenced.juryId;
            ruling.plannedSeats = uint64(referenced.plannedSeats);
        }
    }

    function _issueAndResolve(IssuedRuling memory ruling, uint256 contestFeeShareWei)
        internal
        returns (uint256 levelId)
    {
        side.issue(ruling, contestFeeShareWei);
        levelId = appeals.levelReferencing(ruling.roundId);
    }

    function _issueOrdinaryPlanned(uint256 poolId, uint256 itemId, uint256 thousandths, uint64 plannedSeats)
        internal
        returns (uint256 levelId)
    {
        IssuedRuling memory ruling = _ruling(poolId, itemId, REVISION, 0, thousandths, plannedSeats);
        ruling.plannedSeats = plannedSeats;
        levelId = _issueAndResolve(ruling, 0);
    }

    function _issueOrdinaryOn(uint256 poolId, uint256 itemId, uint32 revision, uint256 thousandths)
        internal
        returns (uint256 levelId)
    {
        levelId = _issueAndResolve(_ruling(poolId, itemId, revision, 0, thousandths, ORDINARY_PLANNED_SEATS), 0);
    }

    function _issueOrdinary(uint256 thousandths) internal returns (uint256 levelId) {
        return _issueOrdinaryOn(POOL, ITEM, REVISION, thousandths);
    }

    function _issueAppeal(uint256 levelId, uint256 thousandths, uint256 contestFeeShareWei)
        internal
        returns (uint256 nextLevelId)
    {
        LevelRecord memory referenced = appeals.level(levelId);
        uint256 poolId = appeals.chain(referenced.chainId).poolId;
        uint256 itemId = appeals.chain(referenced.chainId).itemId;
        uint32 revision = appeals.chain(referenced.chainId).target.revision;
        uint64 plannedSeats = uint64(referenced.plannedSeats);
        uint64 validSeats = plannedSeats < APPEAL_VALID_SEATS ? plannedSeats : APPEAL_VALID_SEATS;
        nextLevelId =
            _issueAndResolve(_ruling(poolId, itemId, revision, levelId, thousandths, validSeats), contestFeeShareWei);
    }

    function _fund(address backer, uint256 levelId, uint8 proposal, uint256 amount)
        internal
        returns (uint256 contributionId)
    {
        vm.deal(backer, backer.balance + amount);
        vm.prank(backer);
        (, contributionId,) = appeals.fund{value: amount}(levelId, proposal);
    }

    function _contest(uint256 levelId, uint8 first, uint8 second)
        internal
        returns (uint256 firstContribution, uint256 secondContribution)
    {
        uint256 target = appeals.level(levelId).positionTargetWei;
        firstContribution = _fund(makeAddr("first backer"), levelId, first, target);
        secondContribution = _fund(makeAddr("second backer"), levelId, second, target);
    }

    function _toAdmissionClose(uint256 levelId) internal {
        vm.warp(appeals.level(levelId).admissionClosesAt);
    }

    function _toFundingClose(uint256 levelId) internal {
        vm.warp(appeals.level(levelId).fundingClosesAt);
    }

    function _status(uint256 levelId) internal view returns (LevelStatus status) {
        (status,) = appeals.levelStatus(levelId);
    }

    function _owed(uint256 contributionId) internal view returns (EntitlementKind kind, uint256 amount) {
        (kind, amount,) = appeals.entitlement(contributionId);
    }

    function _collectAs(address caller, uint256 contributionId) internal returns (uint256 received) {
        address receiver = appeals.receivingAddress(appeals.contribution(contributionId).backer);
        uint256 before = receiver.balance;
        vm.prank(caller);
        appeals.collect(contributionId);
        received = receiver.balance - before;
    }

    function _committedContest(uint256 levelId, uint8 first, uint8 second)
        internal
        returns (uint256 firstContribution, uint256 secondContribution)
    {
        (firstContribution, secondContribution) = _contest(levelId, first, second);
        _toAdmissionClose(levelId);
        appeals.commitAppealJury(levelId);
    }
}
