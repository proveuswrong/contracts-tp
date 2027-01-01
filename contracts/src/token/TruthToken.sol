// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Erc20} from "./Erc20.sol";

uint256 constant MAX_RULE_MULTIPLE = 2;

/// @notice The token curators stake. It has no owner. After the pool's first grant, new tokens appear only for a faucet
/// claim and for curator fees whose tax was paid, and the token itself limits how many.
contract TruthToken is Erc20 {
    uint256 public constant CLAIM_GRANT = ONE_TOKEN;
    uint256 public constant POOL_GRANT = ONE_TOKEN / 10;
    /// @dev The Uniswap pool gets the grants of the first claims in advance.
    uint256 public constant CLAIMS_GRANTED_IN_ADVANCE = 100;
    uint256 public constant FEE_OFFSET_WEI = 500 ether;

    address public immutable faucet;
    address public immutable curatorTax;
    address public immutable poolKeeper;

    uint256 public claims;
    uint256 public feesPaidWei;

    error NotAllowed();
    error AboveLimit();

    constructor(string memory name_, string memory symbol_, address faucet_, address curatorTax_, address poolKeeper_)
        Erc20(name_, symbol_)
    {
        faucet = faucet_;
        curatorTax = curatorTax_;
        poolKeeper = poolKeeper_;
        _create(poolKeeper_, CLAIMS_GRANTED_IN_ADVANCE * POOL_GRANT);
    }

    function createForClaim(address claimer) external {
        if (msg.sender != faucet) revert NotAllowed();
        _create(claimer, CLAIM_GRANT);
        if (++claims > CLAIMS_GRANTED_IN_ADVANCE) _create(poolKeeper, POOL_GRANT);
    }

    /// @notice Creates `amount` at `receiver` for `feesWei` of curator fees, at most `MAX_RULE_MULTIPLE` times the rule.
    function createForFees(address receiver, uint256 feesWei, uint256 amount) external {
        if (msg.sender != curatorTax) revert NotAllowed();
        if (amount > MAX_RULE_MULTIPLE * tokensByRule(feesWei)) revert AboveLimit();
        feesPaidWei += feesWei;
        _create(receiver, amount);
    }

    /// @notice One token per claim and ether of fees, divided by `FEE_OFFSET_WEI` and all fees so far in ether,
    /// `feesWei` included, so a payment gets less than one token per claim. Reverts for fees too large to compute with.
    function tokensByRule(uint256 feesWei) public view returns (uint256) {
        return claims * ONE_TOKEN * feesWei / (FEE_OFFSET_WEI + feesPaidWei + feesWei);
    }
}
