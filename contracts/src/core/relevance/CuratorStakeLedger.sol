// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Controlled, IProtocolControls} from "../interfaces/IProtocolControls.sol";
import {IPoolParams} from "../interfaces/IPoolParams.sol";
import {IStakeVault} from "../interfaces/IStakeVault.sol";
import {ICuratorStakeLedger, CuratorStake, StakeStatus, TokenTotals} from "./ICuratorStakeLedger.sol";
import {ITransferToken, CheckedTransfer} from "./ITransferToken.sol";
import {SeatTicketTree} from "./SeatTicketTree.sol";
import {TicketOrder} from "./RelevanceTypes.sol";
import {TicketShuffle} from "./TicketShuffle.sol";
import {RelevanceRules} from "./RelevanceRules.sol";
import {NonReentrant} from "./NonReentrant.sol";
import {WaitingDeposit, WaitingStake} from "./WaitingStake.sol";

/// @notice Curator utility-token stakes per pool. Only the wired round engine may lock, release, confiscate or
/// assign; curators deposit, withdraw unlocked balance at any time and exit once no round lock remains.
/// The pool utility-token balance only accrues: no rule spends it, so this contract has no outflow from it.
/// A pool ticket tree holds `SeatTicketTree.CAPACITY` curators over its lifetime, counted at each one's first
/// ticket; a change that would give one more curator a ticket reverts `SlotCapacityExceeded` (O-15).
contract CuratorStakeLedger is ICuratorStakeLedger, NonReentrant, Controlled {
    using CheckedTransfer for ITransferToken;
    using SeatTicketTree for SeatTicketTree.Tree;
    using WaitingStake for WaitingStake.Queue;

    IStakeVault public immutable vault;
    ITransferToken public immutable token;
    IPoolParams public immutable pools;
    address public immutable engine;
    uint256 public immutable waitSeconds;

    struct Pool {
        uint256 deposited;
        uint256 balance;
        uint256 nextSlot;
        SeatTicketTree.Tree tickets;
        mapping(uint256 slot => address curator) curatorOfSlot;
        mapping(address curator => uint256 slot) slotOf;
        mapping(address curator => CuratorStake stake) stakes;
        mapping(address curator => uint256 amount) rewards;
        mapping(address curator => WaitingStake.Queue) waiting;
    }

    mapping(uint256 poolId => Pool) private _pools;
    mapping(uint256 roundId => mapping(address curator => uint256 amount)) private _roundLocks;
    mapping(uint256 roundId => mapping(address curator => uint256 amount)) private _leakEscrows;
    mapping(uint256 roundId => uint256 amount) private _committeeEscrows;
    uint256 private _nextStakeId;
    TokenTotals private _totals;

    error NotEngine();
    error UnknownPool();
    error ZeroAmount();
    error NotActive();
    error NothingToActivate();
    error WaitTooLong();
    error ExceedsUnlocked();
    error LocksOutstanding();
    error PoolStakeBoundExceeded();
    error ExceedsCommitteeEscrow();

    modifier onlyEngine() {
        if (msg.sender != engine) revert NotEngine();
        _;
    }

    constructor(
        IStakeVault vault_,
        IPoolParams pools_,
        address engine_,
        uint256 waitSeconds_,
        IProtocolControls controls_
    ) Controlled(controls_) {
        if (waitSeconds_ > RelevanceRules.MAX_DURATION_SECONDS) revert WaitTooLong();
        vault = vault_;
        token = vault_.token();
        pools = pools_;
        engine = engine_;
        waitSeconds = waitSeconds_;
    }

    function deposit(uint256 poolId, uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (!pools.poolExists(poolId)) revert UnknownPool();
        Pool storage pool = _pools[poolId];
        if (pool.deposited + amount > RelevanceRules.MAX_POOL_STAKE) revert PoolStakeBoundExceeded();
        CuratorStake storage stake = pool.stakes[msg.sender];
        if (stake.status != StakeStatus.Active) {
            stake.stakeId = ++_nextStakeId;
            stake.status = StakeStatus.Active;
            stake.joinedAt = uint64(_time());
            stake.lastSlashedAt = 0;
        }
        token.pull(msg.sender, address(vault), amount);
        _receive(amount);
        controls.requireStakeWelcome(_totals.received - _totals.paidOut);
        uint256 countsFrom = _time() + waitSeconds;
        pool.waiting[msg.sender].add(amount, countsFrom);
        stake.waiting += amount;
        _setDeposited(poolId, msg.sender, stake.deposited + amount);
        emit StakeDeposited(poolId, msg.sender, stake.stakeId, amount, stake.deposited, countsFrom);
    }

    function activate(uint256 poolId, address curator, uint256 maxDeposits) external nonReentrant {
        Pool storage pool = _pools[poolId];
        CuratorStake storage stake = pool.stakes[curator];
        uint256 amount = pool.waiting[curator].takeDue(_time(), maxDeposits);
        if (amount == 0) revert NothingToActivate();
        stake.waiting -= amount;
        _updateTickets(poolId, curator);
        emit StakeActivated(poolId, curator, stake.stakeId, amount);
    }

    function withdraw(uint256 poolId, uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        CuratorStake storage stake = _activeStake(poolId, msg.sender);
        if (amount > _unlocked(stake)) revert ExceedsUnlocked();
        _takeWaiting(poolId, msg.sender, RelevanceRules.min(amount, stake.waiting));
        _setDeposited(poolId, msg.sender, stake.deposited - amount);
        _payOut(msg.sender, amount);
        emit StakeWithdrawn(poolId, msg.sender, stake.stakeId, amount, stake.deposited);
    }

    function exit(uint256 poolId) external nonReentrant {
        CuratorStake storage stake = _activeStake(poolId, msg.sender);
        if (stake.locked != 0) revert LocksOutstanding();
        uint256 amount = stake.deposited;
        _takeWaiting(poolId, msg.sender, stake.waiting);
        _setDeposited(poolId, msg.sender, 0);
        stake.status = StakeStatus.Exited;
        if (amount > 0) {
            _payOut(msg.sender, amount);
            emit StakeWithdrawn(poolId, msg.sender, stake.stakeId, amount, 0);
        }
        emit StakeExited(poolId, msg.sender, stake.stakeId);
    }

    function claimRewards(uint256 poolId) external nonReentrant {
        Pool storage pool = _pools[poolId];
        uint256 amount = pool.rewards[msg.sender];
        if (amount == 0) revert ZeroAmount();
        pool.rewards[msg.sender] = 0;
        _totals.unclaimedRewards -= amount;
        _payOut(msg.sender, amount);
        emit RewardsClaimed(poolId, msg.sender, amount);
    }

    function drawSeats(
        uint256 poolId,
        uint256 roundId,
        TicketOrder calldata order,
        uint256 visited,
        uint256 stop,
        uint256 seats
    ) external onlyEngine returns (address[] memory owners, uint256 visitedAfter) {
        uint256 seatSize = pools.relevanceParams(poolId).seatSize;
        bytes32 shuffle = keccak256(abi.encode(roundId, visited));
        for (uint256 i; i < visited; ++i) {
            TicketShuffle.next(shuffle, order.seed, i, order.totalTickets);
        }
        owners = new address[](RelevanceRules.min(seats, stop - visited));
        uint256 found;
        for (visitedAfter = visited; visitedAfter < stop && found < seats; ++visitedAfter) {
            uint256 ticket = TicketShuffle.next(shuffle, order.seed, visitedAfter, order.totalTickets);
            address curator = ticketOwnerAt(poolId, ticket, order.snapshotBlock);
            if (_lockSeat(poolId, roundId, curator, seatSize)) owners[found++] = curator;
        }
        assembly ("memory-safe") {
            mstore(owners, found)
        }
    }

    function releaseLock(uint256 poolId, uint256 roundId, address curator)
        external
        onlyEngine
        returns (uint256 amount)
    {
        amount = _takeRoundLock(poolId, roundId, curator);
        emit LockReleased(poolId, roundId, curator, amount);
    }

    /// @notice FP Leak reports: debits unlocked deposit first, then this round's lock, never another round's lock,
    /// against the single balance state at this call; any shortfall is waived.
    function confiscateForLeak(uint256 poolId, uint256 roundId, address curator, uint256 requested)
        external
        onlyEngine
        returns (uint256 confiscated)
    {
        CuratorStake storage stake = _pools[poolId].stakes[curator];
        uint256 fromUnlocked = RelevanceRules.min(requested, _unlocked(stake));
        uint256 fromRoundLock = RelevanceRules.min(requested - fromUnlocked, _roundLocks[roundId][curator]);
        _debitRoundLock(poolId, roundId, curator, fromRoundLock);
        confiscated = fromUnlocked + fromRoundLock;
        _slash(poolId, curator, confiscated);
        _leakEscrows[roundId][curator] += confiscated;
        _totals.leakEscrows += confiscated;
        emit LeakPenaltyConfiscated(poolId, roundId, curator, fromUnlocked, fromRoundLock);
    }

    function payLeakPenalty(uint256 poolId, uint256 roundId, address curator, address reporter)
        external
        onlyEngine
        returns (uint256 paid)
    {
        paid = _leakEscrows[roundId][curator];
        _leakEscrows[roundId][curator] = 0;
        _totals.leakEscrows -= paid;
        _credit(poolId, reporter, paid);
        emit LeakPenaltyPaid(poolId, roundId, curator, reporter, paid);
    }

    /// @notice Takes what is left of an absent curator's round lock into the committee escrow.
    function forfeitLock(uint256 poolId, uint256 roundId, address curator)
        external
        onlyEngine
        returns (uint256 amount)
    {
        amount = _takeRoundLock(poolId, roundId, curator);
        _slash(poolId, curator, amount);
        _escrowForCommittee(roundId, amount);
        emit LockForfeited(poolId, roundId, curator, amount);
    }

    /// @notice Takes `delta_i = min(r_i, assessed)` from the surviving round lock into the committee escrow and
    /// returns the rest of the lock to unlocked deposit.
    function collectCoherencePenalty(uint256 poolId, uint256 roundId, address curator, uint256 assessed)
        external
        onlyEngine
        returns (uint256 slashed)
    {
        uint256 lock = _takeRoundLock(poolId, roundId, curator);
        slashed = RelevanceRules.min(lock, assessed);
        _slash(poolId, curator, slashed);
        _escrowForCommittee(roundId, slashed);
        emit CoherencePenaltyCollected(poolId, roundId, curator, slashed, lock - slashed);
    }

    function addNewTokens(uint256 poolId, uint256 roundId, uint256 amount) external onlyEngine {
        _receive(amount);
        _escrowForCommittee(roundId, amount);
        emit NewTokensAdded(poolId, roundId, amount);
    }

    function assignCommitteeShare(uint256 poolId, uint256 roundId, address curator, uint256 amount)
        external
        onlyEngine
    {
        if (amount > _committeeEscrows[roundId]) revert ExceedsCommitteeEscrow();
        _committeeEscrows[roundId] -= amount;
        _totals.committeeEscrows -= amount;
        _credit(poolId, curator, amount);
        emit CommitteeShareAssigned(poolId, roundId, curator, amount);
    }

    function creditCommitteeRemainder(uint256 poolId, uint256 roundId) external onlyEngine returns (uint256 amount) {
        amount = _committeeEscrows[roundId];
        _committeeEscrows[roundId] = 0;
        _totals.committeeEscrows -= amount;
        _toPoolBalance(poolId, amount);
        emit CommitteeRemainderCredited(poolId, roundId, amount);
    }

    function totals() external view returns (TokenTotals memory) {
        return _totals;
    }

    function stakeOf(uint256 poolId, address curator) external view returns (CuratorStake memory) {
        return _pools[poolId].stakes[curator];
    }

    function waitingDeposits(uint256 poolId, address curator) external view returns (WaitingDeposit[] memory) {
        return _pools[poolId].waiting[curator].list();
    }

    function available(uint256 poolId, address curator) external view returns (uint256) {
        return _unlocked(_pools[poolId].stakes[curator]);
    }

    function roundLock(uint256 roundId, address curator) external view returns (uint256) {
        return _roundLocks[roundId][curator];
    }

    function rewardBalance(uint256 poolId, address curator) external view returns (uint256) {
        return _pools[poolId].rewards[curator];
    }

    function poolTokenBalance(uint256 poolId) external view returns (uint256) {
        return _pools[poolId].balance;
    }

    function committeeEscrow(uint256 roundId) external view returns (uint256) {
        return _committeeEscrows[roundId];
    }

    function leakEscrow(uint256 roundId, address curator) external view returns (uint256) {
        return _leakEscrows[roundId][curator];
    }

    function ticketsAt(uint256 poolId, address curator, uint256 blockNumber) external view returns (uint256) {
        Pool storage pool = _pools[poolId];
        uint256 slot = pool.slotOf[curator];
        return slot == 0 ? 0 : pool.tickets.slotAt(slot, blockNumber);
    }

    function totalTicketsAt(uint256 poolId, uint256 blockNumber) external view returns (uint256) {
        return _pools[poolId].tickets.totalAt(blockNumber);
    }

    /// @notice The curator holding zero-based `ticket` among the pool's tickets as of `blockNumber`; tickets are
    /// ordered by the curator's first ticket in the pool. Callers keep `ticket` below `totalTicketsAt`.
    function ticketOwnerAt(uint256 poolId, uint256 ticket, uint256 blockNumber) public view returns (address) {
        Pool storage pool = _pools[poolId];
        return pool.curatorOfSlot[pool.tickets.findSlot(ticket, blockNumber)];
    }

    function _activeStake(uint256 poolId, address curator) private view returns (CuratorStake storage stake) {
        stake = _pools[poolId].stakes[curator];
        if (stake.status != StakeStatus.Active) revert NotActive();
    }

    function _takeRoundLock(uint256 poolId, uint256 roundId, address curator) private returns (uint256 amount) {
        amount = _roundLocks[roundId][curator];
        _debitRoundLock(poolId, roundId, curator, amount);
    }

    function _debitRoundLock(uint256 poolId, uint256 roundId, address curator, uint256 amount) private {
        _roundLocks[roundId][curator] -= amount;
        _pools[poolId].stakes[curator].locked -= amount;
        _totals.locked -= amount;
    }

    function _slash(uint256 poolId, address curator, uint256 amount) private {
        if (amount == 0) return;
        CuratorStake storage stake = _pools[poolId].stakes[curator];
        stake.lastSlashedAt = uint64(_time());
        uint256 unlockedAfter = _unlocked(stake) - amount;
        if (stake.waiting > unlockedAfter) _takeWaiting(poolId, curator, stake.waiting - unlockedAfter);
        _setDeposited(poolId, curator, stake.deposited - amount);
    }

    function _setDeposited(uint256 poolId, address curator, uint256 deposited) private {
        Pool storage pool = _pools[poolId];
        CuratorStake storage stake = pool.stakes[curator];
        pool.deposited = pool.deposited + deposited - stake.deposited;
        _totals.deposited = _totals.deposited + deposited - stake.deposited;
        stake.deposited = deposited;
        _updateTickets(poolId, curator);
    }

    function _takeWaiting(uint256 poolId, address curator, uint256 amount) private {
        Pool storage pool = _pools[poolId];
        pool.waiting[curator].takeNewest(amount);
        pool.stakes[curator].waiting -= amount;
    }

    function _updateTickets(uint256 poolId, address curator) private {
        Pool storage pool = _pools[poolId];
        CuratorStake storage stake = pool.stakes[curator];
        uint256 tickets = (stake.deposited - stake.waiting) / pools.relevanceParams(poolId).seatSize;
        uint256 slot = pool.slotOf[curator];
        if (slot == 0) {
            if (tickets == 0) return;
            slot = ++pool.nextSlot;
            pool.slotOf[curator] = slot;
            pool.curatorOfSlot[slot] = curator;
        }
        if (tickets != pool.tickets.slotAt(slot, block.number)) {
            pool.tickets.set(slot, tickets);
            emit TicketsChanged(poolId, curator, tickets, pool.tickets.totalAt(block.number));
        }
    }

    function _lockSeat(uint256 poolId, uint256 roundId, address curator, uint256 seatSize) private returns (bool) {
        CuratorStake storage stake = _pools[poolId].stakes[curator];
        bool fundable = stake.status == StakeStatus.Active && _unlocked(stake) >= stake.waiting + seatSize;
        if (!fundable) return false;
        stake.locked += seatSize;
        _roundLocks[roundId][curator] += seatSize;
        _totals.locked += seatSize;
        emit SeatLocked(poolId, roundId, curator, seatSize);
        return true;
    }

    function _credit(uint256 poolId, address curator, uint256 amount) private {
        _pools[poolId].rewards[curator] += amount;
        _totals.unclaimedRewards += amount;
    }

    function _receive(uint256 amount) private {
        vault.deposit(amount);
        _totals.received += amount;
    }

    function _escrowForCommittee(uint256 roundId, uint256 amount) private {
        _committeeEscrows[roundId] += amount;
        _totals.committeeEscrows += amount;
    }

    function _toPoolBalance(uint256 poolId, uint256 amount) private {
        _pools[poolId].balance += amount;
        _totals.poolBalances += amount;
    }

    function _payOut(address to, uint256 amount) private {
        _totals.paidOut += amount;
        vault.withdraw(to, amount);
    }

    function _unlocked(CuratorStake storage stake) private view returns (uint256) {
        return stake.deposited - stake.locked;
    }
}
