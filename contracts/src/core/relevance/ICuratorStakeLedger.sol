// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {TicketOrder} from "./RelevanceTypes.sol";
import {WaitingDeposit} from "./WaitingStake.sol";

enum StakeStatus {
    None,
    Active,
    Exited
}

/// @param waiting The part of `deposited` that gives no tickets and backs no seat yet.
struct CuratorStake {
    uint256 stakeId;
    uint256 deposited;
    uint256 locked;
    StakeStatus status;
    uint64 joinedAt;
    uint64 lastSlashedAt;
    uint256 waiting;
}

/// @notice Token conservation:
/// `received == deposited + poolBalances + unclaimedRewards + committeeEscrows + leakEscrows + paidOut`.
struct TokenTotals {
    uint256 received;
    uint256 deposited;
    uint256 locked;
    uint256 poolBalances;
    uint256 unclaimedRewards;
    uint256 committeeEscrows;
    uint256 leakEscrows;
    uint256 paidOut;
}

/// @notice Utility-token curator deposits, per-round seat locks, the pool utility-token balance and
/// coherence rewards. Holds no ETH. `deposited` includes `locked` and `waiting`; tickets are
/// `(deposited - waiting) / seatSize`.
interface ICuratorStakeLedger {
    event StakeDeposited(
        uint256 indexed poolId,
        address indexed curator,
        uint256 stakeId,
        uint256 amount,
        uint256 depositedAfter,
        uint256 countsFrom
    );
    event StakeActivated(uint256 indexed poolId, address indexed curator, uint256 stakeId, uint256 amount);
    event StakeWithdrawn(
        uint256 indexed poolId, address indexed curator, uint256 stakeId, uint256 amount, uint256 depositedAfter
    );
    event StakeExited(uint256 indexed poolId, address indexed curator, uint256 stakeId);
    event TicketsChanged(uint256 indexed poolId, address indexed curator, uint256 tickets, uint256 poolTickets);
    event SeatLocked(uint256 indexed poolId, uint256 indexed roundId, address indexed curator, uint256 amount);
    event LockReleased(uint256 indexed poolId, uint256 indexed roundId, address indexed curator, uint256 amount);
    event LeakPenaltyConfiscated(
        uint256 indexed poolId,
        uint256 indexed roundId,
        address indexed curator,
        uint256 fromUnlocked,
        uint256 fromRoundLock
    );
    event LeakPenaltyPaid(
        uint256 indexed poolId, uint256 indexed roundId, address indexed curator, address reporter, uint256 amount
    );
    event LockForfeited(uint256 indexed poolId, uint256 indexed roundId, address indexed curator, uint256 amount);
    event NewTokensAdded(uint256 indexed poolId, uint256 indexed roundId, uint256 amount);
    event CoherencePenaltyCollected(
        uint256 indexed poolId, uint256 indexed roundId, address indexed curator, uint256 slashed, uint256 returned
    );
    event CommitteeShareAssigned(
        uint256 indexed poolId, uint256 indexed roundId, address indexed curator, uint256 amount
    );
    event CommitteeRemainderCredited(uint256 indexed poolId, uint256 indexed roundId, uint256 amount);
    event RewardsClaimed(uint256 indexed poolId, address indexed curator, uint256 amount);

    /// @notice The deposit waits `waitSeconds` and then counts once someone calls `activate`. With
    /// `WaitingStake.MAX_DEPOSITS` already waiting, the newest of them waits again together with this one.
    function deposit(uint256 poolId, uint256 amount) external;
    /// @notice Lets up to `maxDeposits` deposits of `curator` that have waited long enough count towards its tickets.
    /// Anyone may call it.
    function activate(uint256 poolId, address curator, uint256 maxDeposits) external;
    /// @notice Takes waiting stake first, the newest deposit before older ones.
    function withdraw(uint256 poolId, uint256 amount) external;
    function exit(uint256 poolId) external;
    function claimRewards(uint256 poolId) external;

    function totals() external view returns (TokenTotals memory);
    function stakeOf(uint256 poolId, address curator) external view returns (CuratorStake memory);
    function waitSeconds() external view returns (uint256);
    /// @return The deposits that do not count yet, oldest first.
    function waitingDeposits(uint256 poolId, address curator) external view returns (WaitingDeposit[] memory);
    /// @notice What the curator can withdraw.
    function available(uint256 poolId, address curator) external view returns (uint256);
    function roundLock(uint256 roundId, address curator) external view returns (uint256);
    function rewardBalance(uint256 poolId, address curator) external view returns (uint256);
    function poolTokenBalance(uint256 poolId) external view returns (uint256);
    function committeeEscrow(uint256 roundId) external view returns (uint256);
    function leakEscrow(uint256 roundId, address curator) external view returns (uint256);
    function ticketsAt(uint256 poolId, address curator, uint256 blockNumber) external view returns (uint256);
    function totalTicketsAt(uint256 poolId, uint256 blockNumber) external view returns (uint256);
    function ticketOwnerAt(uint256 poolId, uint256 ticket, uint256 blockNumber) external view returns (address);

    /// @notice Visits the tickets of `order` from position `visited` on, up to `stop` or until `seats` are found, and locks
    /// a seat for each owner who can cover one more. Only the round engine calls it, and passes the position it got last
    /// (zero at first) with `visited <= stop <= order.totalTickets`.
    /// @return owners The owner of each seat, in order.
    /// @return visitedAfter The position to go on from.
    function drawSeats(
        uint256 poolId,
        uint256 roundId,
        TicketOrder calldata order,
        uint256 visited,
        uint256 stop,
        uint256 seats
    ) external returns (address[] memory owners, uint256 visitedAfter);
    function releaseLock(uint256 poolId, uint256 roundId, address curator) external returns (uint256);
    function confiscateForLeak(uint256 poolId, uint256 roundId, address curator, uint256 requested)
        external
        returns (uint256 confiscated);
    function payLeakPenalty(uint256 poolId, uint256 roundId, address curator, address reporter)
        external
        returns (uint256 paid);
    function forfeitLock(uint256 poolId, uint256 roundId, address curator) external returns (uint256);
    function collectCoherencePenalty(uint256 poolId, uint256 roundId, address curator, uint256 assessed)
        external
        returns (uint256 slashed);
    /// @notice Adds `amount` of new tokens, just created in the vault, to what the round's committee shares.
    function addNewTokens(uint256 poolId, uint256 roundId, uint256 amount) external;
    function assignCommitteeShare(uint256 poolId, uint256 roundId, address curator, uint256 amount) external;
    function creditCommitteeRemainder(uint256 poolId, uint256 roundId) external returns (uint256);
}
