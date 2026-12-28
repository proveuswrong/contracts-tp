// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IItemLifecycleListener} from "../interfaces/ICurationSubject.sol";
import {IAppealChains} from "../appeals/IAppealChains.sol";

/// @notice Where an item stands in its pool's ordinary-round schedule. `Dormant` items are not currently
/// eligible and keep their due time until woken; `AwaitingHold` items wait for their appeal hold to clear.
enum ScheduleState {
    Untracked,
    Queued,
    Dormant,
    RoundActive,
    AwaitingHold,
    Exited
}

/// @notice Ordinary-round scheduling: per-(pool, item) exclusivity, due order `(nextRelevanceRoundAt, itemId)`,
/// the appeal hold with full-cadence resumption, and the bar on fresh rounds for exited items.
interface IOrdinaryRoundScheduler is IItemLifecycleListener {
    event ItemQueued(uint256 indexed poolId, uint256 indexed itemId, uint64 nextRelevanceRoundAt);
    event ItemStateChanged(uint256 indexed poolId, uint256 indexed itemId, ScheduleState state);
    event OrdinaryRoundStarted(uint256 indexed poolId, uint256 indexed itemId, uint256 indexed roundId);

    function processDue(uint256 poolId, uint256 maxItems) external returns (uint256 started);
    function wake(uint256 poolId, uint256 itemId) external returns (bool queued);
    function onOrdinaryRoundCompleted(uint256 poolId, uint256 itemId, uint256 roundId, bool issued) external;

    function appeals() external view returns (IAppealChains);
    function nextRelevanceRoundAt(uint256 poolId, uint256 itemId)
        external
        view
        returns (ScheduleState state, uint64 at);
    function activeOrdinaryRound(uint256 poolId, uint256 itemId) external view returns (uint256 roundId);
    function itemExited(uint256 poolId, uint256 itemId) external view returns (bool);
    function dueHead(uint256 poolId) external view returns (bool exists, uint256 itemId, uint64 at);
}
