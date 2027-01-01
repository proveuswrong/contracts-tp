// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {BPS} from "../PoolTypes.sol";

uint256 constant TAX_BPS = 500;

function taxOn(uint256 feesWei) pure returns (uint256) {
    uint256 wholeParts = feesWei / BPS * TAX_BPS;
    uint256 restRoundedUp = (feesWei % BPS * TAX_BPS + BPS - 1) / BPS;
    return wholeParts + restRoundedUp;
}

/// @notice Takes the tax on curator fees, on top of them, and creates the curators' new tokens for it.
interface ICuratorTax {
    /// @notice Takes exactly `taxOn(feesWei)` and creates the new tokens in the stake vault, booked to nobody yet.
    function payFor(uint256 feesWei) external payable returns (uint256 tokens);
}
