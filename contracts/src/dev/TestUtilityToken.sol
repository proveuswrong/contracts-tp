// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {TruthToken} from "../token/TruthToken.sol";

/// @notice The token for development and test networks. Anyone may mint, and every whole token minted counts as a faucet
/// claim, so that curators earn new tokens as they would with a faucet.
contract TestUtilityToken is TruthToken {
    constructor(address curatorTax)
        TruthToken("Test Utility Token (development only)", "TEST-UTIL", address(0), curatorTax, address(0))
    {}

    function mint(address to, uint256 amount) external {
        claims += amount / CLAIM_GRANT;
        _create(to, amount);
    }
}
