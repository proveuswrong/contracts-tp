// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Controlled, IProtocolControls} from "../interfaces/IProtocolControls.sol";
import {IPoolParams} from "../interfaces/IPoolParams.sol";
import {ICurationSubject, AssessmentTarget} from "../interfaces/ICurationSubject.sol";
import {IAppealChains} from "../appeals/IAppealChains.sol";
import {IRelevanceEngine} from "./IRelevanceEngine.sol";
import {IOrdinaryRoundScheduler, ScheduleState} from "./IOrdinaryRoundScheduler.sol";
import {ItemDueQueue} from "./ItemDueQueue.sol";
import {RelevanceRules} from "./RelevanceRules.sol";
import {NonReentrant} from "./NonReentrant.sol";

/// @notice Ordinary-round schedule per pool. A posted item is due at once; after any completed attempt it is
/// queued one cadence later unless it has exited. An item still held by an appeal when examined is re-keyed to
/// the later of one cadence after now and the appeal module's bound, and an ended hold moves its key to the later
/// of the key and `t_clear + cadence`, so keys
/// never exceed true eligibility and rounds start in due order without a wake. Anyone may start due rounds;
/// only the wired subject reports lifecycle events and only the wired engine reports completion.
contract OrdinaryRoundScheduler is IOrdinaryRoundScheduler, NonReentrant, Controlled {
    using ItemDueQueue for ItemDueQueue.Queue;

    IPoolParams public immutable pools;
    ICurationSubject public immutable subject;
    IRelevanceEngine public immutable engine;
    IAppealChains public immutable appeals;

    struct Entry {
        ScheduleState state;
        uint256 activeRoundId;
    }

    mapping(uint256 poolId => ItemDueQueue.Queue) private _queues;
    mapping(uint256 poolId => mapping(uint256 itemId => Entry)) private _entries;

    error NotSubject();
    error NotEngine();

    modifier onlySubject() {
        if (msg.sender != address(subject)) revert NotSubject();
        _;
    }

    constructor(
        IPoolParams pools_,
        ICurationSubject subject_,
        IRelevanceEngine engine_,
        IAppealChains appeals_,
        IProtocolControls controls_
    ) Controlled(controls_) {
        pools = pools_;
        subject = subject_;
        engine = engine_;
        appeals = appeals_;
    }

    /// @notice A new item is due now; a dormant item returns to the queue at its kept due time. An amendment
    /// of a tracked item keeps its schedule: the next attempt records the revision current when it opens.
    function onRevisionAwaitingAssessment(uint256 poolId, uint256 itemId) external onlySubject {
        Entry storage entry = _entries[poolId][itemId];
        if (entry.state == ScheduleState.Untracked) _queue(poolId, itemId, uint64(_time()));
        else if (entry.state == ScheduleState.Dormant) _requeueAtKeptDue(poolId, itemId);
    }

    /// @notice Bars fresh rounds, cancels an attempt that has not drafted and forwards the exit to the appeal
    /// module; a drafted attempt continues to completion.
    function onItemExitedByClosureOrWithdrawal(uint256 poolId, uint256 itemId) external nonReentrant onlySubject {
        Entry storage entry = _entries[poolId][itemId];
        if (entry.state == ScheduleState.Exited) return;
        _queues[poolId].remove(itemId);
        if (entry.activeRoundId != 0 && engine.cancelScheduledOrdinaryRound(entry.activeRoundId)) {
            entry.activeRoundId = 0;
        }
        _setState(poolId, itemId, entry, ScheduleState.Exited);
        appeals.onItemExited(poolId, itemId);
    }

    /// @notice Examines up to `maxItems` due items in `(dueAt, itemId)` order and opens a round for each
    /// eligible, unheld one; an item whose ended hold makes it eligible later than its key is first re-keyed
    /// there. Stops at the first reservation the pool budget cannot fund.
    function processDue(uint256 poolId, uint256 maxItems) external nonReentrant returns (uint256 started) {
        controls.requireRoundsWelcome();
        ItemDueQueue.Queue storage queue = _queues[poolId];
        for (uint256 examined; examined < maxItems; ++examined) {
            (bool exists, uint256 itemId, uint64 dueAt) = queue.head();
            if (!exists || dueAt > _time()) break;
            Entry storage entry = _entries[poolId][itemId];
            (AssessmentTarget memory target, bool eligible) = subject.assessmentTarget(poolId, itemId);
            if (!eligible) {
                queue.remove(itemId);
                _setState(poolId, itemId, entry, ScheduleState.Dormant);
                continue;
            }
            (bool held, uint64 eligibleAt) = appeals.ordinaryRoundHold(poolId, itemId);
            if (held) {
                uint64 cadence = pools.relevanceParams(poolId).cadenceSeconds;
                uint64 earliest = RelevanceRules.oneCadenceAfter(uint64(_time()), cadence);
                _queue(poolId, itemId, eligibleAt > earliest ? eligibleAt : earliest);
                _setState(poolId, itemId, entry, ScheduleState.AwaitingHold);
                continue;
            }
            if (_dueAfterHold(dueAt, eligibleAt) != dueAt) {
                _queue(poolId, itemId, _dueAfterHold(dueAt, eligibleAt));
                continue;
            }
            uint256 roundId = engine.openOrdinaryRound(poolId, itemId, target);
            if (roundId == 0) break;
            queue.remove(itemId);
            entry.activeRoundId = roundId;
            _setState(poolId, itemId, entry, ScheduleState.RoundActive);
            emit OrdinaryRoundStarted(poolId, itemId, roundId);
            ++started;
        }
    }

    /// @notice Re-queues a dormant item that is eligible again at its kept due time; returns false otherwise.
    function wake(uint256 poolId, uint256 itemId) external nonReentrant returns (bool queued) {
        Entry storage entry = _entries[poolId][itemId];
        if (entry.state != ScheduleState.Dormant) return false;
        (, bool eligible) = subject.assessmentTarget(poolId, itemId);
        if (!eligible) return false;
        _requeueAtKeptDue(poolId, itemId);
        return true;
    }

    /// @notice A dormant item that returned to ordinary eligibility without a new revision re-enters the queue
    /// at its kept due time; its cadence and recorded target are unchanged.
    function onItemResumedOrdinaryEligibility(uint256 poolId, uint256 itemId) external onlySubject {
        Entry storage entry = _entries[poolId][itemId];
        if (entry.state == ScheduleState.Dormant) _requeueAtKeptDue(poolId, itemId);
    }

    /// @notice Queues the item one cadence after this callback, unless it has exited: the engine calls at issuance,
    /// at a draft failure, or after a quorum failure at the last drafted seat's settlement (open question O-3).
    function onOrdinaryRoundCompleted(uint256 poolId, uint256 itemId, uint256 roundId, bool) external {
        if (msg.sender != address(engine)) revert NotEngine();
        Entry storage entry = _entries[poolId][itemId];
        if (entry.activeRoundId != roundId) return;
        entry.activeRoundId = 0;
        if (entry.state == ScheduleState.Exited) return;
        uint64 cadence = pools.relevanceParams(poolId).cadenceSeconds;
        _queue(poolId, itemId, RelevanceRules.oneCadenceAfter(uint64(_time()), cadence));
    }

    /// @notice The kept due time; for a queued item whose appeal hold has ended, the later of it and
    /// `t_clear + cadence`.
    function nextRelevanceRoundAt(uint256 poolId, uint256 itemId)
        external
        view
        returns (ScheduleState state, uint64 at)
    {
        Entry storage entry = _entries[poolId][itemId];
        state = entry.state;
        at = _queues[poolId].keptDueAt(itemId);
        if (state == ScheduleState.Queued || state == ScheduleState.AwaitingHold) {
            (bool held, uint64 eligibleAt) = appeals.ordinaryRoundHold(poolId, itemId);
            if (!held) (state, at) = (ScheduleState.Queued, _dueAfterHold(at, eligibleAt));
        }
    }

    function activeOrdinaryRound(uint256 poolId, uint256 itemId) external view returns (uint256) {
        return _entries[poolId][itemId].activeRoundId;
    }

    function itemExited(uint256 poolId, uint256 itemId) external view returns (bool) {
        return _entries[poolId][itemId].state == ScheduleState.Exited;
    }

    function dueHead(uint256 poolId) external view returns (bool exists, uint256 itemId, uint64 at) {
        return _queues[poolId].head();
    }

    function _dueAfterHold(uint64 key, uint64 eligibleAt) private pure returns (uint64) {
        return eligibleAt > key ? eligibleAt : key;
    }

    function _requeueAtKeptDue(uint256 poolId, uint256 itemId) private {
        _queue(poolId, itemId, _queues[poolId].keptDueAt(itemId));
    }

    function _queue(uint256 poolId, uint256 itemId, uint64 dueAt) private {
        _queues[poolId].put(itemId, dueAt);
        _setState(poolId, itemId, _entries[poolId][itemId], ScheduleState.Queued);
        emit ItemQueued(poolId, itemId, dueAt);
    }

    function _setState(uint256 poolId, uint256 itemId, Entry storage entry, ScheduleState state) private {
        entry.state = state;
        emit ItemStateChanged(poolId, itemId, state);
    }
}
