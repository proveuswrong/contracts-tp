// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice Inflows to a pool's ETH jury-service budget from outside the relevance mechanism.
interface IPoolBudgetCredit {
    enum Inflow {
        TopUp,
        ChallengeTax,
        FailedChallengeShare,
        AppealRoundingRemainder
    }

    /// @notice Credits `msg.value` to the pool's unencumbered service budget. Open to any address.
    function credit(uint256 poolId, Inflow inflow) external payable;
}
