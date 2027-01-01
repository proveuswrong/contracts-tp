// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Controlled, IProtocolControls} from "../interfaces/IProtocolControls.sol";
import {IPoolParams} from "../interfaces/IPoolParams.sol";
import {IRandomnessBuyer, IRandomnessSource} from "../interfaces/IRandomnessSource.sol";
import {AssessmentTarget} from "../interfaces/ICurationSubject.sol";
import {RelevanceParams, REPORT_GRID} from "../PoolTypes.sol";
import {IAppealChains, IAppealJuryProvider, AppealJuryRequest, IssuedRuling} from "../appeals/IAppealChains.sol";
import {IRelevanceEngine} from "./IRelevanceEngine.sol";
import {ICuratorStakeLedger} from "./ICuratorStakeLedger.sol";
import {IPoolBudgetLedger} from "./IPoolBudgetLedger.sol";
import {IOrdinaryRoundScheduler} from "./IOrdinaryRoundScheduler.sol";
import {
    CancelReason,
    RevealAggregate,
    RoundKind,
    RoundStatus,
    RoundView,
    SeatOutcome,
    SeatView,
    TicketOrder,
    Timetable
} from "./RelevanceTypes.sol";
import {RelevanceHashes} from "./RelevanceHashes.sol";
import {RelevanceRules} from "./RelevanceRules.sol";
import {LeakRule} from "./LeakRule.sol";
import {MedianVote} from "./MedianVote.sol";
import {CoherenceMath} from "./CoherenceMath.sol";
import {NonReentrant} from "./NonReentrant.sol";

/// @notice Runs every relevance jury, ordinary or appeal, from draft to issuance and committee settlement.
/// Only the wired scheduler opens ordinary rounds or cancels one before its draft, and only the wired appeal
/// module opens appeal juries; commits and reveals come from the drafted curator itself, and every other step,
/// including the cancellation of a round whose draft or quorum fails, is permissionless. A state-changing
/// call's work is bounded by its arguments or `RelevanceRules.DRAW_STEPS_PER_CALL`, except that `draft` repeats the
/// shuffle of earlier calls and `complete` reads every drafted seat to issue a score, which `MAX_ROUND_SEATS` bounds. Windows are
/// half-open: commits in `[draftedAt, commitDeadline)`, reveals in `[commitDeadline, revealDeadline)`, proofs before
/// `proofCutoff`.
contract RelevanceEngine is IRelevanceEngine, IAppealJuryProvider, NonReentrant, Controlled {
    IPoolParams public immutable pools;
    IRandomnessSource public immutable randomness;
    ICuratorStakeLedger public immutable stakes;
    IPoolBudgetLedger public immutable budget;
    address public immutable scheduler;
    IAppealChains public immutable appeals;

    uint256 private constant ORDINARY_LEVEL = 0;

    struct Jury {
        uint256 poolId;
        uint256 itemId;
        AssessmentTarget target;
        RoundKind kind;
        uint256 levelId;
        uint64 plannedSeats;
        uint64 retryAvailableAt;
        uint8 failedDraws;
        uint256 currentRoundId;
    }

    struct Round {
        uint256 juryId;
        RoundStatus status;
        CancelReason cancelReason;
        Timetable timetable;
        uint64 drawnSeats;
        RevealAggregate aggregate;
        uint256 committeeCursor;
        uint256 sharingSeats;
        uint256 sharedTotal;
        uint256 pendingFailureSettlements;
        IRandomnessSource randomnessSource;
        uint256 randomnessRequestId;
    }

    struct Seat {
        uint64 seats;
        bool revealed;
        bool hasShare;
        uint16 report;
        SeatOutcome outcome;
        bytes32 commitment;
        uint64 bestLeakSeq;
        address leakReporter;
    }

    struct Draw {
        bytes32 seed;
        uint64 visited;
        uint64 drawnSeats;
        uint64 locksReturned;
    }

    struct SealedLeak {
        uint64 seq;
        bool opened;
    }

    uint256 private _nextJuryId;
    uint256 private _nextRoundId;
    uint64 private _inclusionSeq;
    mapping(uint256 juryId => Jury) private _juries;
    mapping(uint256 roundId => Round) private _rounds;
    mapping(uint256 roundId => mapping(address curator => Seat)) private _seats;
    mapping(uint256 roundId => address[]) private _drafted;
    mapping(uint256 roundId => Draw) private _draws;
    mapping(uint256 roundId => mapping(address accused => mapping(bytes32 seal => SealedLeak))) private _sealedLeaks;

    error NotScheduler();
    error NotAppeals();
    error UnknownRound();
    error WrongStatus();
    error OutsideWindow();
    error NotDrafted();
    error AlreadyCommitted();
    error NotCommitted();
    error AlreadyRevealed();
    error InvalidReport();
    error OpeningMismatch();
    error LeakRegistrationClosed();
    error SealAlreadyRegistered();
    error UnknownSeal();
    error SealAlreadyOpened();
    error RandomnessUnavailable();
    error RandomnessTooExpensive(uint256 priceWei, uint256 maxPriceWei);
    error NotRetryable();
    error ContestFeeShareMismatch();
    error ChainNotFinal();
    error SeatBoundExceeded();
    error ZeroReporter();

    modifier onlyScheduler() {
        if (msg.sender != scheduler) revert NotScheduler();
        _;
    }

    constructor(
        IPoolParams pools_,
        IRandomnessSource randomness_,
        ICuratorStakeLedger stakes_,
        IPoolBudgetLedger budget_,
        address scheduler_,
        IAppealChains appeals_,
        IProtocolControls controls_
    ) Controlled(controls_) {
        pools = pools_;
        randomness = randomness_;
        stakes = stakes_;
        budget = budget_;
        scheduler = scheduler_;
        appeals = appeals_;
    }

    /// @notice Opens an ordinary attempt in `Scheduled` and reserves `ordinaryReservationWei` in the
    /// same step; returns zero, reserving nothing, when the unencumbered budget cannot cover it.
    function openOrdinaryRound(uint256 poolId, uint256 itemId, AssessmentTarget calldata target)
        external
        nonReentrant
        onlyScheduler
        returns (uint256 roundId)
    {
        RelevanceParams memory params = pools.relevanceParams(poolId);
        uint256 randomnessWei = _randomnessPriceWei(params);
        uint256 juryId = ++_nextJuryId;
        uint256 reserved = RelevanceRules.ordinaryReservationWei(params, randomnessWei);
        if (!budget.reserveOrdinary(poolId, juryId, reserved)) {
            --_nextJuryId;
            return 0;
        }
        _juries[juryId] = _newJury(poolId, itemId, target, RoundKind.Ordinary, ORDINARY_LEVEL, params.roundTargetSize);
        emit JuryOpened(juryId, poolId, itemId, RoundKind.Ordinary, ORDINARY_LEVEL, params.roundTargetSize, reserved);
        roundId = _openRound(juryId, params, randomnessWei);
    }

    /// @notice Reserves `min(unencumbered, plannedSeats * ethFeePerSeatWei)` and opens the jury's first attempt.
    function openAppealJury(AppealJuryRequest calldata request)
        external
        nonReentrant
        returns (uint256 juryId, uint256 poolReservedWei)
    {
        if (msg.sender != address(appeals)) revert NotAppeals();
        RelevanceParams memory params = pools.relevanceParams(request.poolId);
        if (request.plannedSeats > RelevanceRules.MAX_ROUND_SEATS) revert SeatBoundExceeded();
        juryId = ++_nextJuryId;
        uint64 plannedSeats = uint64(request.plannedSeats);
        poolReservedWei =
            budget.reserveUpTo(request.poolId, juryId, RelevanceRules.seatFeesWei(params, request.plannedSeats));
        Jury storage jury = _juries[juryId];
        jury.poolId = request.poolId;
        jury.itemId = request.itemId;
        jury.target = request.target;
        jury.kind = RoundKind.Appeal;
        jury.levelId = request.levelId;
        jury.plannedSeats = plannedSeats;
        emit JuryOpened(
            juryId, request.poolId, request.itemId, RoundKind.Appeal, request.levelId, plannedSeats, poolReservedWei
        );
        _openRound(juryId, params, _randomnessPriceWei(params));
    }

    /// @notice Cancels an ordinary attempt that has not drafted yet and returns its reservation.
    function cancelScheduledOrdinaryRound(uint256 roundId)
        external
        nonReentrant
        onlyScheduler
        returns (bool cancelled)
    {
        if (_rounds[roundId].status != RoundStatus.Scheduled || _drawStarted(roundId)) {
            return false;
        }
        _cancel(roundId, CancelReason.ItemExitedBeforeDraw, false);
        return true;
    }

    /// @notice Opens the next attempt of an appeal jury whose last attempt failed, one cadence after the failure;
    /// the jury keeps its reservation, hold and positions (open question O-3). None opens once
    /// `MAX_FAILED_DRAWS` attempts could not be drawn. When the appeal cannot pay its jury and the pool's randomness ceiling, the jury
    /// is abandoned instead and `roundId` is zero.
    function retryJury(uint256 juryId) external nonReentrant returns (uint256 roundId) {
        Jury storage jury = _juries[juryId];
        if (jury.retryAvailableAt == 0 || _time() < jury.retryAvailableAt) revert NotRetryable();
        jury.retryAvailableAt = 0;
        RelevanceParams memory params = pools.relevanceParams(jury.poolId);
        if (!appeals.affordsRandomness(jury.levelId, params.maxRandomnessFeeWei)) {
            _abandonAppealJury(juryId, jury);
            return 0;
        }
        roundId = _openRound(juryId, params, _randomnessPriceWei(params));
    }

    /// @notice Draws seats from the snapshot ticket pool in a pseudorandom order seeded by
    /// `H(poolId, itemId, roundId, snapshotBlock, randomness)`, visiting at most
    /// `min(totalTickets, DRAFT_VISIT_MULTIPLE * n)` tickets and skipping any whose curator cannot lock one more seat.
    /// A call visits up to `DRAW_STEPS_PER_CALL` new tickets; `DrawContinues` asks for another. The first call fixes the order.
    function draft(uint256 roundId) external nonReentrant {
        Round storage r = _rounds[roundId];
        if (r.status != RoundStatus.Scheduled) revert WrongStatus();
        Jury storage jury = _juries[r.juryId];
        RelevanceParams memory params = pools.relevanceParams(jury.poolId);
        uint256 snapshotBlock = r.timetable.snapshotBlock;
        uint256 totalTickets = stakes.totalTicketsAt(jury.poolId, snapshotBlock);
        Draw storage d = _draws[roundId];
        if (!_drawStarted(roundId)) {
            if (_time() >= r.timetable.randomnessDeadline) {
                return _cancel(roundId, CancelReason.RandomnessMissed, true);
            }
            (bool available, bytes32 value) = randomnessOf(roundId);
            if (!available) revert RandomnessUnavailable();
            if (totalTickets == 0) return _cancel(roundId, CancelReason.NoBackedSeat, true);
            d.seed = keccak256(abi.encode(jury.poolId, jury.itemId, roundId, snapshotBlock, value));
        }
        uint256 needed = RelevanceRules.min(totalTickets, jury.plannedSeats);
        uint256 cap = RelevanceRules.min(totalTickets, RelevanceRules.DRAFT_VISIT_MULTIPLE * needed);
        if (d.visited < cap) {
            uint256 stop = RelevanceRules.min(cap, d.visited + RelevanceRules.DRAW_STEPS_PER_CALL);
            _drawSeats(
                roundId, d, jury.poolId, TicketOrder(d.seed, totalTickets, snapshotBlock), stop, needed, params.seatSize
            );
        }
        if (d.drawnSeats < needed) {
            if (d.visited == cap && _returnLocks(roundId, d, jury.poolId)) {
                return _cancel(roundId, CancelReason.DraftCapExhausted, true);
            }
            emit DrawContinues(roundId, d.visited, d.drawnSeats);
            return;
        }
        Timetable storage t = r.timetable;
        t.draftedAt = uint64(_time());
        t.commitDeadline = t.draftedAt + params.commitWindowSeconds;
        t.revealDeadline = t.commitDeadline + params.revealWindowSeconds;
        t.proofCutoff = t.revealDeadline + params.proofWindowSeconds;
        r.drawnSeats = d.drawnSeats;
        r.status = RoundStatus.CommitOpen;
        emit RoundDrafted(roundId, d.seed, d.drawnSeats, d.visited, t.commitDeadline, t.revealDeadline, t.proofCutoff);
    }

    function randomnessOf(uint256 roundId) public view returns (bool available, bytes32 value) {
        Round storage r = _existingRound(roundId);
        return r.randomnessSource.randomness(r.randomnessRequestId);
    }

    function commit(uint256 roundId, bytes32 commitment) external {
        if (_status(_roundInProgress(roundId)) != RoundStatus.CommitOpen) revert OutsideWindow();
        Seat storage s = _seats[roundId][msg.sender];
        if (s.seats == 0) revert NotDrafted();
        if (s.commitment != bytes32(0)) revert AlreadyCommitted();
        if (commitment == bytes32(0)) revert NotCommitted();
        s.commitment = commitment;
        emit Committed(roundId, msg.sender, commitment);
    }

    function reveal(uint256 roundId, uint16 reportThousandths, bytes32 salt) external {
        Round storage r = _roundInProgress(roundId);
        if (_status(r) != RoundStatus.RevealOpen) revert OutsideWindow();
        Seat storage s = _seats[roundId][msg.sender];
        if (s.revealed) revert AlreadyRevealed();
        _checkOpening(roundId, msg.sender, s, reportThousandths, salt);
        s.revealed = true;
        s.report = reportThousandths;
        RevealAggregate storage a = r.aggregate;
        a.validSeats += s.seats;
        a.weightedReportSum += uint256(s.seats) * reportThousandths;
        a.weightedSquareSum += uint256(s.seats) * reportThousandths * reportThousandths;
        emit Revealed(roundId, msg.sender, reportThousandths, s.seats);
    }

    /// @notice Registers a sealed leak report; `seal` is `leakSealHash(roundId, accused, reporter, ...)`, so the
    /// registrant may relay it for any reporter.
    function registerSealedLeak(uint256 roundId, address accused, bytes32 seal)
        external
        nonReentrant
        returns (uint256 seq)
    {
        Round storage r = _roundInProgress(roundId);
        Seat storage s = _seats[roundId][accused];
        if (s.seats == 0) revert NotDrafted();
        if (_status(r) != RoundStatus.CommitOpen || LeakRule.isRecorded(s.bestLeakSeq)) {
            revert LeakRegistrationClosed();
        }
        SealedLeak storage registration = _sealedLeaks[roundId][accused][seal];
        if (LeakRule.isRecorded(registration.seq)) revert SealAlreadyRegistered();
        seq = ++_inclusionSeq;
        registration.seq = uint64(seq);
        emit LeakRegistered(roundId, accused, seq, msg.sender, seal);
    }

    function openSealedLeak(
        uint256 roundId,
        address accused,
        address reporter,
        uint16 reportThousandths,
        bytes32 salt,
        bytes32 sealNonce
    ) external nonReentrant {
        Round storage r = _roundInProgress(roundId);
        if (reporter == address(0)) revert ZeroReporter();
        bytes32 seal =
            RelevanceHashes.leakSeal(address(this), roundId, accused, reporter, reportThousandths, salt, sealNonce);
        SealedLeak storage registration = _sealedLeaks[roundId][accused][seal];
        if (!LeakRule.isRecorded(registration.seq)) revert UnknownSeal();
        if (registration.opened) revert SealAlreadyOpened();
        if (!LeakRule.mayProve(_time(), r.timetable.proofCutoff)) revert OutsideWindow();
        Seat storage s = _seats[roundId][accused];
        _checkOpening(roundId, accused, s, reportThousandths, salt);
        registration.opened = true;
        _acceptProof(roundId, accused, s, registration.seq, reporter);
    }

    /// @notice At or after the proof cutoff: issues the ruling when `RelevanceRules.meetsQuorum`, else fails the attempt.
    function complete(uint256 roundId) external nonReentrant {
        Round storage r = _roundInProgress(roundId);
        if (LeakRule.mayProve(_time(), r.timetable.proofCutoff)) revert OutsideWindow();
        if (!RelevanceRules.meetsQuorum(r.aggregate.validSeats, r.drawnSeats)) {
            return _cancel(roundId, CancelReason.QuorumFailed, true);
        }
        _issue(roundId, r);
    }

    /// @notice Settles each listed curator's seat independently: pays a confiscated leak penalty to the
    /// selected reporter, takes a non-revealer's surviving lock for the committee, returns locks
    /// after a failed attempt, and assigns each timely valid revealer's fee (to the reporter if one proved a
    /// leak). Locks of revealers in an issued round stay until committee settlement.
    function settleSeats(uint256 roundId, address[] calldata curators) external nonReentrant {
        Round storage r = _rounds[roundId];
        _requireCompleted(r);
        for (uint256 i; i < curators.length; ++i) {
            _settleSeat(roundId, r, curators[i]);
        }
    }

    /// @notice Takes up to `maxCurators` steps per call, each handling one drafted curator and all of its seats. A first
    /// pass completes what they share, `S` in all: the new tokens of an ordinary round, absent curators' locks not yet
    /// taken by `settleSeats` and, once the appeal chain referencing this round is final, `delta_i = min(r_i, floor(p_i w_i))`. A second pass pays
    /// `T_i = floor(S w_i / W_H)` to each curator who revealed a coherent report and has no proved leak, whose weights
    /// sum to `W_H`. The remainder (all of `S` when `W_H = 0`) goes to the pool. A round that failed its quorum has no
    /// ruling to measure distance from, so it waits for no appeal and needs no coherence.
    function settleCommittee(uint256 roundId, uint256 maxCurators) external nonReentrant returns (bool done) {
        Round storage r = _rounds[roundId];
        _requireCompleted(r);
        uint256 referenceRoundId;
        if (r.status == RoundStatus.Finalized) {
            bool chainFinal;
            (chainFinal, referenceRoundId) = appeals.committeeReference(roundId);
            if (!chainFinal) revert ChainNotFinal();
        }
        Jury storage jury = _juries[r.juryId];
        address[] storage drafted = _drafted[roundId];
        uint256 passLength = drafted.length;
        uint256 committeeEnd = _committeeEnd(roundId);
        if (r.committeeCursor == committeeEnd) return true;
        uint256 end = maxCurators < committeeEnd - r.committeeCursor ? r.committeeCursor + maxCurators : committeeEnd;
        for (uint256 i = r.committeeCursor; i < end; ++i) {
            if (i < passLength) _grade(roundId, r, drafted[i], referenceRoundId);
            else _reward(roundId, r, jury.poolId, drafted[i - passLength]);
        }
        r.committeeCursor = end;
        if (end < committeeEnd) return false;
        _finishCommittee(roundId, r, jury.poolId, referenceRoundId);
        return true;
    }

    function _requireCompleted(Round storage r) private view {
        bool completed = r.status == RoundStatus.Finalized || r.cancelReason == CancelReason.QuorumFailed;
        if (!completed) revert WrongStatus();
    }

    function _committeeEnd(uint256 roundId) private view returns (uint256) {
        uint256 gradingSteps = _drafted[roundId].length;
        uint256 rewardSteps = gradingSteps;
        return gradingSteps + rewardSteps;
    }

    function _finishCommittee(uint256 roundId, Round storage r, uint256 poolId, uint256 referenceRoundId) private {
        uint256 remainder = stakes.creditCommitteeRemainder(poolId, roundId);
        uint256 sharingWeight = RelevanceRules.seatWeight(r.sharingSeats, pools.relevanceParams(poolId).seatSize);
        emit CommitteeSettled(
            roundId, referenceRoundId, r.sharedTotal, sharingWeight, r.sharedTotal - remainder, remainder
        );
    }

    function round(uint256 roundId) external view returns (RoundView memory v) {
        Round storage r = _existingRound(roundId);
        Jury storage jury = _juries[r.juryId];
        RelevanceParams memory params = pools.relevanceParams(jury.poolId);
        v.poolId = jury.poolId;
        v.itemId = jury.itemId;
        v.juryId = r.juryId;
        v.kind = jury.kind;
        v.levelId = jury.levelId;
        v.target = jury.target;
        v.status = _status(r);
        v.cancelReason = r.cancelReason;
        v.timetable = r.timetable;
        v.plannedSeats = jury.plannedSeats;
        v.drawnSeats = r.drawnSeats;
        v.seatSize = params.seatSize;
        v.feePerSeatWei = params.ethFeePerSeatWei;
        v.aggregate = r.aggregate;
        v.committeeCursor = r.committeeCursor;
        v.committeeDone = r.committeeCursor != 0 && r.committeeCursor == _committeeEnd(roundId);
    }

    function seat(uint256 roundId, address curator) external view returns (SeatView memory) {
        Seat storage s = _seats[roundId][curator];
        return SeatView(s.seats, s.commitment, s.revealed, s.report, s.outcome, s.leakReporter, s.bestLeakSeq);
    }

    function draftedCurators(uint256 roundId) external view returns (address[] memory) {
        return _drafted[roundId];
    }

    function currentAttempt(uint256 juryId) external view returns (uint256) {
        return _juries[juryId].currentRoundId;
    }

    function retryAvailableAt(uint256 juryId) external view returns (uint64) {
        return _juries[juryId].retryAvailableAt;
    }

    function commitmentHash(uint256 roundId, address curator, uint16 reportThousandths, bytes32 salt)
        external
        view
        returns (bytes32)
    {
        return RelevanceHashes.commitment(address(this), roundId, curator, reportThousandths, salt);
    }

    function leakSealHash(
        uint256 roundId,
        address accused,
        address reporter,
        uint16 reportThousandths,
        bytes32 salt,
        bytes32 sealNonce
    ) external view returns (bytes32) {
        return RelevanceHashes.leakSeal(address(this), roundId, accused, reporter, reportThousandths, salt, sealNonce);
    }

    function _newJury(
        uint256 poolId,
        uint256 itemId,
        AssessmentTarget calldata target,
        RoundKind kind,
        uint256 levelId,
        uint64 plannedSeats
    ) private pure returns (Jury memory jury) {
        jury.poolId = poolId;
        jury.itemId = itemId;
        jury.target = target;
        jury.kind = kind;
        jury.levelId = levelId;
        jury.plannedSeats = plannedSeats;
    }

    function _openRound(uint256 juryId, RelevanceParams memory params, uint256 randomnessWei)
        private
        returns (uint256 roundId)
    {
        roundId = ++_nextRoundId;
        Jury storage jury = _juries[juryId];
        jury.currentRoundId = roundId;
        Round storage r = _rounds[roundId];
        r.juryId = juryId;
        r.status = RoundStatus.Scheduled;
        r.timetable.createdAt = uint64(_time());
        r.timetable.snapshotBlock = uint64(block.number - 1);
        r.timetable.randomnessDeadline = r.timetable.createdAt + params.randomnessDeadlineSeconds;
        emit RoundOpened(
            roundId,
            juryId,
            jury.poolId,
            jury.itemId,
            jury.target,
            r.timetable.snapshotBlock,
            r.timetable.randomnessDeadline
        );
        _buyRandomness(roundId, r, jury, randomnessWei);
    }

    function _existingRound(uint256 roundId) private view returns (Round storage r) {
        r = _rounds[roundId];
        if (r.juryId == 0) revert UnknownRound();
    }

    function _randomnessPriceWei(RelevanceParams memory params) private view returns (uint256 priceWei) {
        priceWei = randomness.priceWei();
        if (priceWei > params.maxRandomnessFeeWei) {
            revert RandomnessTooExpensive(priceWei, params.maxRandomnessFeeWei);
        }
    }

    function _buyRandomness(uint256 roundId, Round storage r, Jury storage jury, uint256 priceWei) private {
        bool appeal = jury.kind == RoundKind.Appeal;
        IRandomnessBuyer buyer = appeal ? IRandomnessBuyer(appeals) : IRandomnessBuyer(budget);
        uint256 account = appeal ? jury.levelId : r.juryId;
        r.randomnessSource = randomness;
        r.randomnessRequestId = buyer.buyRandomness(account, randomness, priceWei);
        emit RandomnessRequested(roundId, address(randomness), r.randomnessRequestId, priceWei);
    }

    function _drawStarted(uint256 roundId) private view returns (bool) {
        return _draws[roundId].visited > 0;
    }

    function _drawSeats(
        uint256 roundId,
        Draw storage d,
        uint256 poolId,
        TicketOrder memory order,
        uint256 stop,
        uint256 needed,
        uint256 seatSize
    ) private {
        (address[] memory owners, uint256 visited) =
            stakes.drawSeats(poolId, roundId, order, d.visited, stop, needed - d.drawnSeats);
        for (uint256 i; i < owners.length; ++i) {
            Seat storage s = _seats[roundId][owners[i]];
            if (s.seats == 0) _drafted[roundId].push(owners[i]);
            ++s.seats;
            emit SeatsDrawn(roundId, owners[i], s.seats, RelevanceRules.seatWeight(s.seats, seatSize));
        }
        d.visited = uint64(visited);
        d.drawnSeats += uint64(owners.length);
    }

    function _returnLocks(uint256 roundId, Draw storage d, uint256 poolId) private returns (bool done) {
        address[] storage drafted = _drafted[roundId];
        uint256 stop = RelevanceRules.min(drafted.length, d.locksReturned + RelevanceRules.DRAW_STEPS_PER_CALL);
        for (uint256 i = d.locksReturned; i < stop; ++i) {
            stakes.releaseLock(poolId, roundId, drafted[i]);
            _seats[roundId][drafted[i]].outcome = SeatOutcome.ReturnedAfterFailedRound;
        }
        d.locksReturned = uint64(stop);
        done = stop == drafted.length;
    }

    function _cancel(uint256 roundId, CancelReason reason, bool notifyScheduler) private {
        Round storage r = _rounds[roundId];
        Jury storage jury = _juries[r.juryId];
        r.status = RoundStatus.Cancelled;
        r.cancelReason = reason;
        r.timetable.completedAt = uint64(_time());
        emit RoundCancelled(roundId, r.juryId, reason);
        if (jury.kind == RoundKind.Appeal) {
            if (reason != CancelReason.QuorumFailed && ++jury.failedDraws == RelevanceRules.MAX_FAILED_DRAWS) {
                return _abandonAppealJury(r.juryId, jury);
            }
            uint64 cadence = pools.relevanceParams(jury.poolId).cadenceSeconds;
            jury.retryAvailableAt = RelevanceRules.oneCadenceAfter(uint64(_time()), cadence);
            return;
        }
        budget.releaseReservation(r.juryId);
        if (reason == CancelReason.QuorumFailed) {
            r.pendingFailureSettlements = _drafted[roundId].length;
        } else if (notifyScheduler) {
            _notifyFailedOrdinary(roundId, jury);
        }
    }

    function _abandonAppealJury(uint256 juryId, Jury storage jury) private {
        budget.releaseReservation(juryId);
        appeals.onJuryUndrawn(jury.levelId);
    }

    function _notifyFailedOrdinary(uint256 roundId, Jury storage jury) private {
        IOrdinaryRoundScheduler(scheduler).onOrdinaryRoundCompleted(jury.poolId, jury.itemId, roundId, false);
    }

    function _centreOnMedian(uint256 roundId, Round storage r) private {
        address[] storage drafted = _drafted[roundId];
        uint256[] memory seatsAt = MedianVote.emptyTally();
        for (uint256 i; i < drafted.length; ++i) {
            Seat storage s = _seats[roundId][drafted[i]];
            if (s.revealed) seatsAt[s.report] += s.seats;
        }
        r.aggregate = MedianVote.centred(seatsAt, r.aggregate);
    }

    function _issue(uint256 roundId, Round storage r) private {
        Jury storage jury = _juries[r.juryId];
        r.status = RoundStatus.Finalized;
        r.timetable.completedAt = uint64(_time());
        _centreOnMedian(roundId, r);
        uint256 feeWei = RelevanceRules.seatFeesWei(pools.relevanceParams(jury.poolId), r.aggregate.validSeats);
        (, uint256 reservedWei) = budget.reservation(r.juryId);
        uint256 poolFeeWei = feeWei < reservedWei || jury.kind == RoundKind.Ordinary ? feeWei : reservedWei;
        uint256 contestFeeWei = feeWei - poolFeeWei;
        budget.earnFromReservation(r.juryId, roundId, poolFeeWei);
        if (jury.kind == RoundKind.Ordinary) {
            uint256 newTokens = budget.payCuratorTax(r.juryId, feeWei);
            r.sharedTotal += newTokens;
            stakes.addNewTokens(jury.poolId, roundId, newTokens);
        }
        budget.releaseReservation(r.juryId);
        emit RulingIssued(
            roundId,
            r.juryId,
            r.aggregate.validSeats,
            r.drawnSeats,
            r.aggregate.weightedReportSum,
            r.aggregate.weightedSquareSum,
            feeWei,
            poolFeeWei,
            contestFeeWei
        );
        appeals.onRulingIssued(
            IssuedRuling(
                jury.poolId,
                jury.itemId,
                jury.target,
                roundId,
                r.juryId,
                jury.levelId,
                r.aggregate.weightedReportSum,
                r.aggregate.validSeats,
                jury.plannedSeats,
                r.aggregate.weightedSquareSum
            ),
            contestFeeWei
        );
        if (budget.earnedUnassigned(roundId) != feeWei) revert ContestFeeShareMismatch();
        if (jury.kind == RoundKind.Ordinary) {
            IOrdinaryRoundScheduler(scheduler).onOrdinaryRoundCompleted(jury.poolId, jury.itemId, roundId, true);
        }
    }

    function _settleSeat(uint256 roundId, Round storage r, address curator) private {
        Seat storage s = _seats[roundId][curator];
        if (s.seats == 0 || s.outcome != SeatOutcome.Unsettled) return;
        Jury storage jury = _juries[r.juryId];
        uint256 leakPaid;
        if (LeakRule.isRecorded(s.bestLeakSeq)) {
            leakPaid = stakes.payLeakPenalty(jury.poolId, roundId, curator, s.leakReporter);
        }
        address feeRecipient;
        uint256 feeWei;
        if (!s.revealed) {
            s.outcome = SeatOutcome.NonParticipant;
            r.sharedTotal += stakes.forfeitLock(jury.poolId, roundId, curator);
            emit NonParticipation(jury.poolId, curator, roundId, r.timetable.revealDeadline);
        } else if (r.status == RoundStatus.Cancelled) {
            s.outcome = SeatOutcome.ReturnedAfterFailedRound;
            stakes.releaseLock(jury.poolId, roundId, curator);
        } else {
            s.outcome = SeatOutcome.AwaitingChainFinality;
            feeRecipient = LeakRule.isRecorded(s.bestLeakSeq) ? s.leakReporter : curator;
            feeWei = RelevanceRules.seatFeesWei(pools.relevanceParams(jury.poolId), s.seats);
            budget.assignFee(roundId, feeRecipient, curator, feeWei);
        }
        emit SeatSettled(roundId, curator, s.outcome, leakPaid, feeRecipient, feeWei);
        bool failedOrdinary = r.status == RoundStatus.Cancelled && jury.kind == RoundKind.Ordinary;
        if (failedOrdinary && --r.pendingFailureSettlements == 0) _notifyFailedOrdinary(roundId, jury);
    }

    function _grade(uint256 roundId, Round storage r, address curator, uint256 referenceRoundId) private {
        _settleSeat(roundId, r, curator);
        Seat storage s = _seats[roundId][curator];
        if (!s.revealed) return;
        bool meetsDistanceRule =
            r.status == RoundStatus.Cancelled || _collectForDistance(roundId, r, s, curator, referenceRoundId);
        if (!meetsDistanceRule || LeakRule.isRecorded(s.bestLeakSeq)) return;
        s.hasShare = true;
        r.sharingSeats += s.seats;
    }

    function _collectForDistance(
        uint256 roundId,
        Round storage r,
        Seat storage s,
        address curator,
        uint256 referenceRoundId
    ) private returns (bool coherent) {
        uint256 poolId = _juries[r.juryId].poolId;
        RelevanceParams memory params = pools.relevanceParams(poolId);
        uint256 weight = RelevanceRules.seatWeight(s.seats, params.seatSize);
        CoherenceMath.Assessment memory a = CoherenceMath.assess(
            weight, s.report, _rounds[referenceRoundId].aggregate, params.coherenceKWad, params.epsilonSigmaWad
        );
        r.sharedTotal += stakes.collectCoherencePenalty(poolId, roundId, curator, a.assessed);
        emit CommitteeGraded(roundId, curator, referenceRoundId, a.assessed, a.coherent);
        return a.coherent;
    }

    /// @dev `T_i = floor(S w_i / W_H)` with `w_i = n_i L` and `W_H = N_H L`; the seat size cancels exactly.
    function _reward(uint256 roundId, Round storage r, uint256 poolId, address curator) private {
        Seat storage s = _seats[roundId][curator];
        if (!s.revealed) return;
        if (r.status == RoundStatus.Finalized) s.outcome = SeatOutcome.CommitteeSettled;
        if (!s.hasShare) return;
        uint256 amount = r.sharedTotal * s.seats / r.sharingSeats;
        if (amount > 0) stakes.assignCommitteeShare(poolId, roundId, curator, amount);
    }

    function _acceptProof(uint256 roundId, address accused, Seat storage s, uint64 seq, address reporter) private {
        emit LeakProofAccepted(roundId, accused, seq, reporter);
        bool firstProof = !LeakRule.isRecorded(s.bestLeakSeq);
        if (LeakRule.supersedes(seq, s.bestLeakSeq)) {
            s.bestLeakSeq = seq;
            s.leakReporter = reporter;
        }
        if (!firstProof) return;
        Jury storage jury = _juries[_rounds[roundId].juryId];
        RelevanceParams memory params = pools.relevanceParams(jury.poolId);
        uint256 penalty = params.leakSlashMultiplier * RelevanceRules.seatWeight(s.seats, params.seatSize);
        stakes.confiscateForLeak(jury.poolId, roundId, accused, penalty);
    }

    function _checkOpening(uint256 roundId, address curator, Seat storage s, uint16 report, bytes32 salt) private view {
        if (s.commitment == bytes32(0)) revert NotCommitted();
        if (report > REPORT_GRID) revert InvalidReport();
        if (RelevanceHashes.commitment(address(this), roundId, curator, report, salt) != s.commitment) {
            revert OpeningMismatch();
        }
    }

    function _roundInProgress(uint256 roundId) private view returns (Round storage r) {
        r = _rounds[roundId];
        if (r.status != RoundStatus.CommitOpen) revert WrongStatus();
    }

    function _status(Round storage r) private view returns (RoundStatus) {
        if (r.status != RoundStatus.CommitOpen) return r.status;
        if (_time() < r.timetable.commitDeadline) return RoundStatus.CommitOpen;
        if (_time() < r.timetable.revealDeadline) return RoundStatus.RevealOpen;
        return RoundStatus.Scoring;
    }
}
