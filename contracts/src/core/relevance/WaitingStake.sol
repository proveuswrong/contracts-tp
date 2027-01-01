// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice A stake deposit that gives no tickets before `countsFrom`.
struct WaitingDeposit {
    uint192 amount;
    uint64 countsFrom;
}

/// @notice One curator's waiting deposits, oldest first. Each was added with a `countsFrom` no earlier than the one
/// before it.
library WaitingStake {
    /// @dev Bounds what a withdrawal, an exit or a leak penalty has to go through.
    uint256 internal constant MAX_DEPOSITS = 16;

    error DepositTooLarge();

    struct Queue {
        WaitingDeposit[] deposits;
        uint256 oldest;
    }

    /// @notice A deposit that counts from the same time as the newest one joins it. So does one past `MAX_DEPOSITS`,
    /// and both then wait as long as it does.
    function add(Queue storage queue, uint256 amount, uint256 countsFrom) internal {
        if (amount > type(uint192).max) revert DepositTooLarge();
        uint256 length = queue.deposits.length;
        uint256 waiting = length - queue.oldest;
        if (waiting > 0) {
            WaitingDeposit storage newest = queue.deposits[length - 1];
            if (waiting == MAX_DEPOSITS || newest.countsFrom == countsFrom) {
                newest.amount += uint192(amount);
                newest.countsFrom = uint64(countsFrom);
                return;
            }
        }
        queue.deposits.push(WaitingDeposit(uint192(amount), uint64(countsFrom)));
    }

    /// @notice Removes up to `maxDeposits` of the oldest deposits that count by `time`.
    function takeDue(Queue storage queue, uint256 time, uint256 maxDeposits) internal returns (uint256 amount) {
        uint256 i = queue.oldest;
        for (uint256 taken; taken < maxDeposits && i < queue.deposits.length; ++taken) {
            WaitingDeposit storage next = queue.deposits[i];
            if (next.countsFrom > time) break;
            amount += next.amount;
            delete queue.deposits[i++];
        }
        queue.oldest = i;
    }

    /// @notice Removes `amount`, which the queue must hold, from the newest deposits.
    function takeNewest(Queue storage queue, uint256 amount) internal {
        while (amount > 0) {
            WaitingDeposit storage newest = queue.deposits[queue.deposits.length - 1];
            if (newest.amount > amount) {
                newest.amount -= uint192(amount);
                return;
            }
            amount -= newest.amount;
            queue.deposits.pop();
        }
    }

    function list(Queue storage queue) internal view returns (WaitingDeposit[] memory waiting) {
        uint256 oldest = queue.oldest;
        waiting = new WaitingDeposit[](queue.deposits.length - oldest);
        for (uint256 i; i < waiting.length; ++i) {
            waiting[i] = queue.deposits[oldest + i];
        }
    }
}
