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

    struct Queue {
        WaitingDeposit[] deposits;
        uint256 oldest;
    }

    /// @notice A deposit past `MAX_DEPOSITS` joins the newest one, which then waits as long as it does.
    function add(Queue storage queue, uint256 amount, uint256 countsFrom) internal {
        uint256 length = queue.deposits.length;
        if (length - queue.oldest == MAX_DEPOSITS) {
            WaitingDeposit storage newest = queue.deposits[length - 1];
            newest.amount += uint192(amount);
            newest.countsFrom = uint64(countsFrom);
        } else {
            queue.deposits.push(WaitingDeposit(uint192(amount), uint64(countsFrom)));
        }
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
